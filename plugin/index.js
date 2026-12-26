import { createLog } from './log.js'
import { createSearch } from './search-ui.js'
const db = Object.create(null)
const results = createSearch(rpc, db, track, settings)
const history = createLog(db, Date.now, results.get)
export function playback(event) {
  history.playback(event)
}
export function nowPlaying(event) {
  history.nowPlaying(event)
}
const labels = { qqmusic: 'QQ 音乐', netease: '网易云音乐', ytmusic: 'YouTube Music' }
const hint =
  '请允许 SoraMusic 运行本机程序，并安装支持 --use-env-proxy 的 Node.js（推荐 24.5 以上）'
let migration = {},
  lists = [],
  notices = [],
  loaded = 0,
  lastRead = 0,
  lastSettings = '',
  loading = null
function settings(values) {
  const enabled = (k) => (values ? values[k] : host.setting(k)) === 'true'
  return {
    qqmusic: enabled('qqmusic'),
    netease: enabled('netease'),
    youtube: enabled('youtube'),
    onlyLocal: enabled('onlyLocal'),
    expandEditions: enabled('expandEditions'),
  }
}
async function rpc(op, args = {}, options = settings()) {
  let response
  try {
    const p = host.spawn('node', ['--use-env-proxy', host.dir + '/helper.mjs'])
    p.write(JSON.stringify({ op, args, settings: options }))
    p.closeStdin()
    const line = await p.readLine()
    await p.wait()
    if (!line) throw Error(hint)
    response = JSON.parse(line)
  } catch {
    throw Error(hint)
  }
  if (response.error) throw Error(response.error)
  return response.value
}
export async function testConnection({ settings: values }) {
  return rpc('test', { verify: true }, settings(values))
}
async function refresh(force = false, reload = false, cachedOnly = false) {
  while (loading) await loading
  const opts = settings(),
    key = JSON.stringify(opts)
  if (lastSettings !== key) {
    for (const id of Object.keys(db)) delete db[id]
    lists = []
    notices = []
    loaded = 0
  }
  if (
    !force &&
    !reload &&
    (Date.now() - loaded < 60000 ||
      (cachedOnly && key === lastSettings && Date.now() - lastRead < 15000))
  )
    return
  loading = rpc('snapshot', { force, cachedOnly }, opts).then((value) => {
    for (const id of Object.keys(db)) delete db[id]
    Object.assign(db, value.db)
    results.change(value.scope)
    if (force) results.invalidate()
    migration = value.migration || {}
    lists = value.lists
    notices = value.notices
    lastSettings = key
    lastRead = Date.now()
    loaded = cachedOnly ? 0 : lastRead
  })
  try {
    await loading
  } finally {
    loading = null
  }
}
function track(r) {
  const last = host.storage.get('last:' + r.id)
  return {
    id: r.id,
    name: r.name,
    artists: r.artist.split(' / ').map((name) => ({ name, id: '' })),
    album: { id: '', name: r.album || r.category, imageUrl: r.cover },
    duration: Math.round(r.seconds * 1000),
    description: r.editions?.length
      ? '右键查看 ' + (1 + r.editions.length) + ' 个发行版本'
      : last
        ? '最近解析：' + labels[last]
        : r.category,
  }
}
function card(g) {
  const trackCount = g.ids ? g.ids.length : g.trackCount
  const cover = g.cover || db[g.ids?.find((id) => db[id]?.cover)]?.cover || ''
  return {
    id: g.id,
    name: g.name,
    owner: g.group,
    imageUrl: cover,
    trackCount,
    subtitle: g.group + ' · ' + trackCount + ' 首',
    description: g.group + (g.fixed ? ' · 只读' : ''),
    mine: !!g.mine,
    fixed: !!g.fixed,
    saved: !g.mine,
  }
}
const guide =
  '在「设置 → 插件 → SoraMusic」授权账号或填写文件路径，保存后到「发现」页同步或导入歌单。'
let showedGuide = false
function syncWarning() {
  const warnings = notices.filter((s) => !s.endsWith('未授权'))
  if (warnings.length) return warnings.join(' ｜ ')
  if (!settings().qqmusic && !settings().netease)
    return '请先在 SoraMusic 设置中授权至少一个平台账号'
  return ''
}
function render(status) {
  const sections = []
  for (const title of new Set(lists.map((p) => p.group))) {
    sections.push({
      title,
      style: 'grid',
      playlists: lists.filter((p) => p.group === title).map(card),
    })
  }
  // YPM 3.1 hides link-only sections and renders action tabs on Discover.
  const text = status || notices.filter((s) => !s.endsWith('未授权')).join(' ｜ ')
  if (!status && !sections.length && !showedGuide) {
    showedGuide = true
    host.ui.toast(text || guide)
  }
  if (text && sections.length) sections[0].title += ' · ' + text
  return {
    title: 'SoraMusic',
    subtitle: text,
    sections,
    tabs: [
      { title: '重新同步', page: 'sync-' + Date.now() },
      { title: '导入歌单', page: 'import-' + Date.now() },
      ...(migration.lists ? [{ title: '导入旧版歌单', page: 'migrate-' + Date.now() }] : []),
      ...(migration.linked || migration.qq
        ? [
            {
              title: migration.linked ? '断开旧版 QQ' : '连接旧版 QQ',
              page: (migration.linked ? 'unlink-' : 'link-') + Date.now(),
            },
          ]
        : []),
      ...(!sections.length ? [{ title: '首次使用说明', page: 'help-' + Date.now() }] : []),
    ],
  }
}
export async function home() {
  await refresh()
  return render()
}
export async function browse({ page } = {}) {
  let status = ''
  if (page === 'sync' || page?.startsWith('sync-')) {
    await refresh(true)
    status = syncWarning() || '已刷新歌单'
    host.cache.invalidate(['home', 'library', 'playlist', 'browse/import'])
  } else if (page?.startsWith('migrate-')) {
    const plan = await rpc('migrate')
    const summary =
      '新增 ' +
      plan.lists +
      ' 个歌单、' +
      plan.added +
      ' 条曲目，保留当前目录中 ' +
      plan.conflicts +
      ' 条冲突记录。'
    if (!plan.added && !plan.lists) status = '没有需要补入的曲目。' + summary
    else if (
      await host.ui.dialog({
        title: '补入旧版歌单？',
        message: summary + '可能重新加入你已删除的歌曲。操作前会备份当前歌单。',
        confirmText: '备份并导入',
        cancelText: '取消',
      })
    ) {
      await rpc('migrate', { token: plan.token })
      lastRead = loaded = 0
      results.invalidate()
      host.cache.invalidate(['home', 'library', 'playlist'])
      status = summary
    } else status = '已取消导入'
  } else if (page?.startsWith('link-') || page?.startsWith('unlink-')) {
    const enable = page.startsWith('link-')
    if (
      await host.ui.dialog({
        title: enable ? '连接旧版 QQ 音乐登录？' : '断开旧版 QQ 音乐登录？',
        message: enable
          ? '仅在当前 QQ 插件没有登录时，只读使用原 YesPlayMusic 的 QQ 会话。不会复制凭据。新版登录或切换账号后自动停止。'
          : '不会退出原插件的账号。',
        confirmText: '确认',
        cancelText: '取消',
      })
    ) {
      status = await rpc('legacyQQ', { enable })
      results.invalidate()
      host.cache.invalidate(['home', 'library', 'playlist', 'stream'])
      await refresh(true, true)
    } else status = '已取消'
  } else if (page?.startsWith('help-')) {
    status = guide
  } else if (page === 'import' || page?.startsWith('import-')) {
    const input = host.setting('importInput').trim(),
      name = host.setting('importName').trim()
    if (!input) status = '请先在 SoraMusic 设置中填写文件路径或歌单链接'
    else if (
      await host.ui.dialog({
        title: '导入为本地歌单？',
        message: input,
        confirmText: '导入',
        cancelText: '取消',
      })
    ) {
      status = await rpc('import', { input, name })
      lastRead = loaded = 0
      results.invalidate()
      host.cache.invalidate(['home', 'library', 'playlist'])
    } else status = '已取消导入'
  } else return home()
  host.ui.toast(status)
  await refresh(false, false, true)
  return render(status)
}
export async function playlists() {
  await refresh()
  return lists.map(card)
}
export async function playlist({ id }) {
  await refresh(false, false, true)
  if (id.startsWith('editions-')) {
    const row = results.get(id.slice('editions-'.length))
    if (!row?.editions?.length) throw Error('请重新搜索以加载发行列表')
    const tracks = [row, ...row.editions].map(track)
    return {
      id,
      name: row.name + ' · 全部发行',
      description: '按专辑和时长选择，不自动跨发行切换',
      fixed: true,
      mine: false,
      trackCount: tracks.length,
      tracks,
    }
  }
  let g = lists.find((p) => p.id === id)
  if (g?.source) {
    const warning = await rpc('detail', { id })
    if (warning) host.ui.toast(warning)
    await refresh(false, true, true)
    g = lists.find((p) => p.id === id)
  }
  if (!g?.ids) throw Error('未找到歌单，请重新同步')
  return { ...card(g), tracks: g.ids.map((i) => track(db[i])) }
}
function page(list, offset = 0) {
  return {
    tracks: list.slice(offset, offset + 60).map(track),
    more: offset + 60 < list.length,
    total: list.length,
  }
}
export async function liked({ offset = 0 } = {}) {
  await refresh()
  return page(
    (lists.find((g) => g.id === 'all-liked')?.ids || []).map((id) => db[id]),
    offset,
  )
}
export async function library({ kind = 'tracks', offset = 0 } = {}) {
  await refresh()
  if (kind === 'playlists') return { playlists: lists.map(card), more: false }
  return kind === 'tracks' ? page(Object.values(db), offset) : { [kind]: [], more: false }
}
export async function search({ query = '', kind = 'tracks', offset = 0 }) {
  if (!query.trim()) return { [kind]: [], more: false }
  if (kind !== 'tracks' && kind !== 'playlists') return { [kind]: [], more: false }
  if (
    !lastSettings ||
    lastSettings !== JSON.stringify(settings()) ||
    kind === 'playlists' ||
    (!offset && Date.now() - loaded >= 60000)
  )
    await refresh(false, false, true)
  if (kind === 'tracks') return results.search(query.trim(), offset)
  const words = query.trim().toLowerCase().split(/\s+/)
  return {
    playlists: lists.filter((g) => words.every((w) => g.name.toLowerCase().includes(w))).map(card),
    more: false,
  }
}
async function edit(action, args) {
  const id = await rpc('edit', { ...args, action })
  loaded = 0
  results.invalidate()
  host.cache.invalidate(['home', 'library', 'playlist', 'browse'])
  await refresh()
  if (id) return card(lists.find((g) => g.id === id))
}
export async function createPlaylist({ name }) {
  return edit('create', { name })
}
export async function renamePlaylist({ id, name }) {
  return edit('rename', { id, name })
}
export async function deletePlaylist({ id }) {
  return edit('remove', { id })
}
export async function addToPlaylist({ id, trackIds }) {
  await refresh(false, false, true)
  const tracks = trackIds.map(results.get)
  if (tracks.some((t) => !t)) throw Error('未找到曲目，请先在本音源打开原歌单')
  return edit('add', { id, tracks })
}
export async function removeFromPlaylist({ id, trackIds }) {
  return edit('drop', { id, trackIds })
}
const inflight = new Map()
async function resolve(id, quality, row) {
  const job = history.begin(id, quality)
  let result,
    stored,
    stage = 'helper_start'
  try {
    stored = host.storage.get('ids:' + id) || {}
    const pinned = results.take(id)
    const only = pinned?.key.split(':')[0]
    const chosen = pinned
      ? { ...row, ids: { [only]: pinned.key.slice(only.length + 1) }, parts: [pinned] }
      : row
    result = await rpc('play', {
      row: chosen,
      quality,
      stored,
      verified: host.storage.get('validIds:' + id),
      only,
      rules: results.policy(),
      learnedFor: host.storage.get('learnedFor:' + id),
    })
  } catch (e) {
    history.finish(job, null, stage)
    throw e
  }
  history.finish(job, result)
  if (!result.audio?.url)
    throw Object.assign(
      new Error(
        '本曲无可用音源：' +
          result.attempts
            .map(({ source, reason }) => (labels[source] || source) + ' ' + reason)
            .join(' / '),
      ),
      { code: 'unavailable' },
    )
  if (Object.keys(result.learned).length) {
    const signature = JSON.stringify([row.name, row.artist, row.seconds, row.album])
    const validated = host.storage.get('learnedFor:' + id) === signature
    host.storage.set('ids:' + id, { ...stored, ...result.learned })
    host.storage.set('validIds:' + id, {
      ...(validated ? host.storage.get('validIds:' + id) : {}),
      ...result.learned,
    })
    host.storage.set('learnedFor:' + id, signature)
  }
  host.storage.set('last:' + id, result.source)
  return result.audio
}
export async function stream({ id, quality = 'high' }) {
  if (!results.get(id)?.ids || lastSettings !== JSON.stringify(settings()))
    await refresh(false, true, true)
  const row = results.get(id)
  if (!row?.ids) throw new Error('曲目信息已过期，请重新搜索或打开原歌单')
  const k = id + ':' + quality
  if (!inflight.has(k))
    inflight.set(
      k,
      resolve(id, quality, row).finally(() => inflight.delete(k)),
    )
  return inflight.get(k)
}
export function trackMenu({ track }) {
  return results.menu(track.id)
}
export async function menuAction({ id, track }) {
  if (!results.get(track.id) || lastSettings !== JSON.stringify(settings()))
    await refresh(false, true, true)
  return results.act(id, track.id)
}

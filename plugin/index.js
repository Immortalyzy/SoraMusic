import { createLog } from './log.js'
const db = Object.create(null)
const history = createLog(db)
export function playback(event) {
  history.playback(event)
}
export function nowPlaying(event) {
  history.nowPlaying(event)
}
const labels = { qqmusic: 'QQ 音乐', netease: '网易云音乐', ytmusic: 'YouTube Music' }
const hint =
  '请允许 SoraMusic 运行本机程序，并安装支持 --use-env-proxy 的 Node.js（推荐 24.5 以上）'
let lists = [],
  notices = [],
  loaded = 0,
  lastSettings = '',
  loading = null
function settings(values) {
  const enabled = (k) => (values ? values[k] : host.setting(k)) === 'true'
  return { qqmusic: enabled('qqmusic'), netease: enabled('netease'), youtube: enabled('youtube') }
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
  return rpc('test', {}, settings(values))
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
  if (!force && !reload && Date.now() - loaded < 60000) return
  loading = rpc('snapshot', { force, cachedOnly }, opts).then((value) => {
    for (const id of Object.keys(db)) delete db[id]
    Object.assign(db, value.db)
    lists = value.lists
    notices = value.notices
    lastSettings = key
    loaded = cachedOnly ? 0 : Date.now()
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
    duration: r.seconds * 1000,
    description: last ? '最近解析：' + labels[last] : r.category,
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
      loaded = 0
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
  await refresh()
  const rows = Object.values(db)
  const words = query.toLowerCase().trim().split(/\s+/)
  if (kind === 'playlists')
    return {
      playlists: lists
        .filter((g) => words.every((w) => g.name.toLowerCase().includes(w)))
        .map(card),
      more: false,
    }
  if (kind !== 'tracks') return { [kind]: [], more: false }
  const score = (t) =>
    words.reduce(
      (n, w) =>
        n +
        (t.name.toLowerCase() === w
          ? 8
          : t.name.toLowerCase().includes(w)
            ? 4
            : t.artist.toLowerCase().includes(w)
              ? 2
              : 0),
      0,
    )
  const hits = rows.filter((t) =>
    words.every((w) => [t.name, t.artist, t.album, t.category].join(' ').toLowerCase().includes(w)),
  )
  return page(
    hits.sort((a, b) => score(b) - score(a)),
    offset,
  )
}
async function edit(action, args) {
  const id = await rpc('edit', { ...args, action })
  loaded = 0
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
  await refresh()
  const tracks = trackIds.map((i) => db[i])
  if (tracks.some((t) => !t)) throw Error('未找到曲目，请先在本音源打开原歌单')
  return edit('add', { id, tracks })
}
export async function removeFromPlaylist({ id, trackIds }) {
  return edit('drop', { id, trackIds })
}
const inflight = new Map()
async function resolve(id, quality) {
  const job = history.begin(id, quality)
  let result,
    stored,
    stage = 'helper_start'
  try {
    stored = host.storage.get('ids:' + id) || {}
    result = await rpc('play', { row: db[id], quality, stored })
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
  if (Object.keys(result.learned).length)
    host.storage.set('ids:' + id, { ...stored, ...result.learned })
  host.storage.set('last:' + id, result.source)
  return result.audio
}
export async function stream({ id, quality = 'high' }) {
  if (!db[id]?.ids || lastSettings !== JSON.stringify(settings())) await refresh(false, true, true)
  if (!db[id]?.ids) throw new Error('曲目编号无效')
  const k = id + ':' + quality
  if (!inflight.has(k))
    inflight.set(
      k,
      resolve(id, quality).finally(() => inflight.delete(k)),
    )
  return inflight.get(k)
}
export function trackMenu() {
  return [{ id: 'source-info', title: '查看音源顺序和最近解析结果' }]
}
export function menuAction({ id, track }) {
  if (id !== 'source-info') return
  const last = host.storage.get('last:' + track.id)
  return {
    toast:
      'QQ 音乐 → 网易云音乐' +
      (settings().youtube ? ' → YouTube Music' : '') +
      ' · ' +
      (last ? '上次解析：' + labels[last] : '尚未解析'),
  }
}

// Runs inside YesPlayMusic. Search pages stay in memory, queue anchors are saved separately.
const labels = { qqmusic: 'QQ 音乐', netease: '网易云', ytmusic: 'YouTube Music', local: '本地' }
const src = (p) => p.key.split(':')[0]
const key = (a, b) => [a, b].sort().join('|')
const clock = (s) =>
  s ? Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0') : '时长未知'
const detail = (p) =>
  [labels[src(p)], p.name, p.artist, p.album, clock(p.seconds)].filter(Boolean).join(' · ')
const compact = (s) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, '')
function alternatives(r) {
  if (r.parts?.length) return r.parts
  return Object.entries(r.ids).map(([s, id]) => ({
    key: s + ':' + id,
    name: r.name,
    artist: r.artist,
    seconds: r.seconds,
    album: r.album,
  }))
}
function withParts(row, parts) {
  const ids = {}
  for (const part of parts)
    if (src(part) !== 'local') ids[src(part)] ||= part.key.slice(src(part).length + 1)
  return { ...row, ids, parts }
}
export function createSearch(rpc, db, track, settings) {
  let scope = '',
    revision = 0,
    rows = new Map(),
    pages = new Map(),
    links = new Map(),
    rules = {},
    journal = [],
    once = new Map(),
    running = new Map()
  const file = () => 'sora/search-' + scope + '.json'
  const ruleKey = () => 'version-rules:' + scope
  function invalidate() {
    revision++
    pages.clear()
    links.clear()
    running.clear()
  }
  function change(next) {
    if (!next || next === scope) return
    invalidate()
    scope = next
    once.clear()
    const saved = host.storage.get(ruleKey()) || {}
    rules = saved.rules || {}
    journal = saved.journal || []
    rows = new Map()
    try {
      const cached = JSON.parse(host.files.readText(file()) || '[]')
      for (const row of cached) rows.set(row.id, row)
    } catch {}
  }
  function persist() {
    while (rows.size > 1800) rows.delete(rows.keys().next().value)
    try {
      host.files.write(file(), JSON.stringify([...rows.values()]))
    } catch {
      host.ui.toast('搜索缓存保存失败，重启后可能需要重新搜索')
    }
  }
  function remember(row) {
    rows.delete(row.id)
    rows.set(row.id, row)
  }
  function get(id) {
    return rows.get(id) || db[id]
  }
  function show(state) {
    // Only propose explicit comparisons between nearby versions in the same search.
    const index = new Map()
    for (const row of state) {
      const title = compact(row.name)
      if (!index.has(title)) index.set(title, [])
      index.get(title).push(row)
    }
    for (const row of state) {
      const artists = row.artist.split(' / ').map(compact)
      const possible = index
        .get(compact(row.name))
        .filter(
          (b) =>
            b.id !== row.id &&
            (!row.seconds || !b.seconds || Math.abs(row.seconds - b.seconds) <= 7) &&
            b.artist.split(' / ').some((a) => artists.includes(compact(a))),
        )
      links.set(
        row.id,
        possible.slice(0, 4).map((b) => b.id),
      )
    }
    while (links.size > 1800) links.delete(links.keys().next().value)
  }
  async function run(query, offset) {
    const opts = settings(),
      tag = JSON.stringify([scope, opts, query]),
      token = revision
    const current = pages.get(tag)
    let page = current && Date.now() - current.at < 180000 ? current : null
    if (page && offset < page.shown.length) {
      return {
        tracks: page.shown.slice(offset, offset + 30).map(track),
        more: offset + 30 < page.shown.length || page.more,
      }
    }
    const out = await rpc('search', { query, offset, state: page?.state, rules }, opts)
    if (revision !== token || JSON.stringify(settings()) !== JSON.stringify(opts))
      return { tracks: [], more: false }
    if (scope !== out.scope) {
      const switched = !!scope
      change(out.scope)
      if (switched) return run(query, offset)
    }
    if (out.warnings?.length) host.ui.toast(out.warnings.join(' ｜ '))
    if (!out.state) return { tracks: [], more: false }
    const shown = out.shown || out.rows
    const flat = shown.flatMap((r) => [r, ...(r.editions || [])])
    for (const r of flat) remember(r)
    show(flat)
    persist()
    pages.set(JSON.stringify([scope, opts, query]), {
      state: out.state,
      shown,
      more: out.more,
      at: Date.now(),
    })
    while (pages.size > 3) pages.delete(pages.keys().next().value)
    // No queries, track titles, account identifiers or signed URLs in search diagnostics.
    try {
      const recent = host.storage.get('searchTimes') || []
      host.storage.set('searchTimes', [...recent.slice(-49), { ...out.stats, at: Date.now() }])
    } catch {}
    return { tracks: out.rows.map(track), more: out.more }
  }
  function search(query, offset) {
    const k = JSON.stringify([query, offset, settings()])
    if (!running.has(k))
      running.set(
        k,
        run(query, offset).finally(() => running.delete(k)),
      )
    return running.get(k)
  }
  function menu(id) {
    const r = get(id)
    const items = [{ id: 'source-info', title: '查看匹配音源与版本' }]
    if (!r) return items
    if (r.editions?.length)
      items.unshift({ id: 'editions', title: '查看全部发行（' + (r.editions.length + 1) + '）' })
    const ps = alternatives(r)
    for (const [i, p] of ps.entries()) {
      if (src(p) === 'local' || (src(p) === 'ytmusic' && !settings().youtube)) continue
      items.push({
        id: 'only:' + i,
        title:
          '下次解析仅用 ' +
          labels[src(p)] +
          (ps.some((q) => q !== p && src(q) === src(p))
            ? ' · ' + p.album + ' ' + clock(p.seconds)
            : ''),
      })
    }
    if (once.has(id)) items.push({ id: 'clear-once', title: '取消指定音源' })
    for (let i = 1; i < ps.length; i++) {
      items.push({
        id: 'split:' + i,
        title: '分开显示 ' + labels[src(ps[i])] + ' · ' + clock(ps[i].seconds),
      })
    }
    for (const other of links.get(id) || []) {
      const b = rows.get(other)
      if (b)
        items.push({
          id: 'join:' + other,
          title:
            '确认同版 · ' +
            b.artist +
            ' · ' +
            (b.album || labels[src(b.parts[0])]) +
            ' ' +
            clock(b.seconds),
        })
    }
    if (journal.some((j) => j.ids.includes(id)))
      items.push({ id: 'undo', title: '撤销这首歌的上次版本纠正' })
    return items
  }
  function commit(ids, changes) {
    const previous = []
    for (const [pair, value] of changes) {
      if (rules[pair] === value) continue
      previous.push([pair, rules[pair] || null])
      rules[pair] = value
    }
    if (previous.length)
      journal.push({ ids, previous, before: ids.map((i) => get(i)).filter(Boolean) })
    if (journal.length > 75) journal.shift()
  }
  async function act(action, id) {
    const row = get(id)
    if (!row) return { toast: '请重新搜索这首歌' }
    if (action === 'editions' && row.editions?.length)
      return { open: { kind: 'playlist', id: 'editions-' + row.id } }
    const ps = alternatives(row),
      last = host.storage.get('last:' + id)
    const value = action.slice(action.indexOf(':') + 1)
    const part = ps[Number(value)]
    if (action === 'source-info') {
      await host.ui.dialog({
        title: row.name,
        message:
          (ps.map(detail).join('\n\n') || '播放时按曲名与艺人查找') +
          '\n\n上次解析 · ' +
          (labels[last] || '尚无记录') +
          (once.has(id) ? '\n下次仅用 ' + labels[src(once.get(id))] : '') +
          '\n匹配结果不代表当前账号有播放权限。',
        confirmText: '知道了',
        cancelText: '关闭',
      })
      return
    }
    if (action === 'clear-once') {
      once.delete(id)
      return { toast: '已恢复自动切源' }
    }
    if (action.startsWith('only:') && part) {
      once.set(id, part)
      host.cache.invalidate('stream/' + id)
      return { toast: '下一次请求播放地址时仅用 ' + labels[src(part)] + '，随后恢复自动切源' }
    }
    let affected = [id]
    if (action.startsWith('join:')) {
      const other = rows.get(value)
      if (!other || !links.get(id)?.includes(value)) return { toast: '请重新搜索后再比较' }
      const second = alternatives(other)
      if (
        !(await host.ui.dialog({
          title: '确认是同一录音版本？',
          message: [detail(ps[0]), detail(second[0]), '合并后可以在这些版本之间切换音源。'].join(
            '\n\n',
          ),
          confirmText: '合并',
          cancelText: '取消',
        }))
      )
        return
      affected.push(value)
      commit(
        affected,
        ps.flatMap((p) => second.map((q) => [key(p.key, q.key), 'join'])),
      )
      remember(withParts(row, [...ps, ...second]))
      remember(withParts(other, [...second, ...ps]))
    } else if (action.startsWith('split:') && part && part !== ps[0]) {
      if (
        !(await host.ui.dialog({
          title: '将这个版本单独列出？',
          message: detail(part) + '\n\n以后不再自动切换到这个版本。',
          confirmText: '分开',
          cancelText: '取消',
        }))
      )
        return
      const rest = ps.filter((q) => q !== part)
      commit(
        affected,
        rest.map((q) => [key(part.key, q.key), 'split']),
      )
      remember(withParts(row, rest))
    } else if (action === 'undo') {
      let i = journal.length - 1
      while (i >= 0 && !journal[i].ids.includes(id)) i--
      if (i < 0) return
      const change = journal.splice(i, 1)[0]
      affected = change.ids
      for (const [k, old] of change.previous)
        if (old) rules[k] = old
        else delete rules[k]
      for (const x of affected) rows.delete(x)
      for (const original of change.before || []) remember(original)
    } else return
    host.storage.set(ruleKey(), { rules, journal })
    for (const x of affected) {
      once.delete(x)
      host.cache.invalidate('stream/' + x)
      host.storage.remove('learnedFor:' + x)
    }
    invalidate()
    persist()
    return { toast: '已保存版本纠正。重新搜索即可查看结果' }
  }
  return {
    change,
    get,
    search,
    menu,
    act,
    invalidate,
    policy: () => rules,
    take(id) {
      const p = once.get(id)
      once.delete(id)
      return p
    },
  }
}

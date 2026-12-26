import { failureCache } from './failures.mjs'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fold } from './retrieval.mjs'
import { provider } from './adapter.mjs'
import { scopeKey, searchCatalog } from './library.mjs'
import {
  asPart,
  materialize,
  uniqueGroups,
  bundleEditions,
  related,
  versions,
  looseTitle,
  text,
} from './recordings.mjs'

const exec = promisify(execFile)
export const size = 30
const pageSize = { qqmusic: 30, netease: 50, ytmusic: 20 }
export async function videos(query, limit = 20) {
  const { stdout } = await exec(
    'yt-dlp',
    [
      '--ignore-config',
      '--flat-playlist',
      '--skip-download',
      '--no-warnings',
      '-J',
      '--',
      'ytsearch' + limit + ':' + query,
    ],
    { timeout: 8500, maxBuffer: 4194304 },
  )
  return (JSON.parse(stdout).entries || [])
    .filter((v) => v && /^[\w-]{11}$/.test(v.id))
    .map((v) => {
      const artist = v.channel || v.uploader || ''
      return {
        name: v.title || '',
        id: v.id,
        duration: v.duration * 1000,
        artists: [{ name: artist.replace(/ - Topic$/i, '') }],
        album: {
          name: / - Topic$/i.test(artist) ? 'YouTube Music' : 'YouTube 视频',
          imageUrl: 'https://i.ytimg.com/vi/' + v.id + '/hqdefault.jpg',
        },
        topic: / - Topic$/i.test(artist),
      }
    })
    .sort((a, b) => Number(b.topic) - Number(a.topic))
}
async function fetchPage(s, query, offset, settings) {
  if (s === 'ytmusic') return { tracks: await videos(query), more: false }
  return provider(
    s,
    'search',
    { query, kind: 'tracks', offset },
    1750,
    s === 'qqmusic' && settings.qqmusic === true,
  )
}
function contains(row, words) {
  const raw = fold([row.name, row.artist, row.subtitle, row.album, row.category].join(' '))
  return words.every((w) => raw.includes(w))
}
function score(g, words, q, request) {
  let best = -1e4
  for (const v of g.parts) {
    const name = fold(v.name),
      artist = fold(v.artist),
      base = fold(looseTitle(v.name))
    let n = contains(v, words) ? 160 : 0
    if (q === name || q === artist + name || q === name + artist) n += 240
    if (words.includes(name)) n += 130
    else if (words.includes(base)) n += 70
    if (words.includes(artist)) n += 80
    if (
      request &&
      versions(v.name + ' ' + v.subtitle + ' ' + v.album)
        .split(',')
        .some((x) => x && request.split(',').includes(x))
    )
      n += 320
    if (v.unavailable) n -= 20
    best = Math.max(best, n)
  }
  return best + (g.local ? 50 : 0) + Math.max(0, 35 - (g.rank ?? 99))
}
const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0)
function rankGroups(groups, query, words, failures) {
  const q = fold(query),
    request = versions(query)
  for (const g of groups) {
    const recent = g.parts.every((p) => {
      const [s, id] = p.key.split(':')
      return p.unavailable || !!failures.get(s, id, p)
    })
    g.score = score(g, words, q, request) - (recent ? 110 : 0)
  }
  groups.sort((a, b) => b.score - a.score || compare(a.parts[0].key, b.parts[0].key))
  // Keep plausible editions next to the best-ranked recording.
  const sorted = [],
    used = new Set()
  const buckets = new Map()
  for (const g of groups) {
    const k = looseTitle(g.parts[0].name)
    if (!buckets.has(k)) buckets.set(k, [])
    buckets.get(k).push(g)
  }
  for (const a of groups) {
    if (used.has(a)) continue
    used.add(a)
    sorted.push(a)
    for (const b of buckets.get(looseTitle(a.parts[0].name))) {
      if (!used.has(b) && related(a.parts[0], b.parts[0])) {
        sorted.push(b)
        used.add(b)
      }
    }
  }
  return sorted
}
export async function runSearch(
  { query, offset = 0, state, rules = {} },
  settings,
  fetcher = fetchPage,
  catalog = searchCatalog,
) {
  const start = Date.now(),
    scope = scopeKey(settings)
  const yt = /^yt[:：]/i.test(query.trim()),
    term = query
      .trim()
      .replace(/^yt[:：]\s*/i, '')
      .trim()
  const words = text(term).split(/\s+/).map(fold).filter(Boolean)
  const platforms = settings.onlyLocal
    ? []
    : yt
      ? settings.youtube
        ? ['ytmusic']
        : []
      : ['qqmusic', 'netease']
  const warnings = []
  if (!words.length) return { rows: [], more: false, scope, warnings, stats: { ms: 0 } }
  if (yt && !platforms.length) warnings.push('请先启用 YouTube 并关闭仅搜索本地')
  if (!state || state.scope !== scope)
    state = {
      scope,
      emitted: [],
      pending: [],
      next: Object.fromEntries(platforms.map((s) => [s, 0])),
      fresh: true,
    }
  let { emitted, pending, next } = state
  const failures = failureCache(settings)
  const count = {},
    failed = []
  // A repeated offset is a read of the already committed prefix.
  for (let round = 0; round < 3 && emitted.length < offset + size; round++) {
    if (pending.length >= offset + size - emitted.length && !state.fresh) break
    const active = Object.keys(next)
    if (!active.length && !state.fresh) break
    const batch = Promise.allSettled(active.map((s) => fetcher(s, term, next[s], settings)))
    const local = state.fresh && !yt ? catalog(settings) : []
    const settled = await batch
    const rows = []
    for (const [i, result] of settled.entries()) {
      const s = active[i],
        cursor = next[s]
      if (result.status !== 'fulfilled') {
        failed.push(s)
        delete next[s]
        continue
      }
      const { tracks, more } = result.value
      count[s] = (count[s] || 0) + tracks.length
      if (more && tracks.length && cursor < pageSize[s] * 99)
        next[s] += s === 'qqmusic' ? pageSize[s] : tracks.length
      else delete next[s]
      for (const [n, t] of tracks.entries()) {
        const p = asPart(t, s)
        if (!p) continue
        if (t.topic) p.topic = true
        rows.push({ parts: [p], rank: cursor + n })
      }
    }
    const direct = new Set(rows.map((r) => r.parts[0].key))
    const hits = local.filter(
      (r) =>
        contains(r, words) || Object.entries(r.ids).some(([k, id]) => direct.has(k + ':' + id)),
    )
    // Retain every source ID between pages, including hidden editions.
    const unfold = (arr) => arr.flatMap(({ editions, ...g }) => [g, ...(editions || [])])
    const pinned = emitted.map(({ editions, ...g }) => g)
    const hidden = emitted.flatMap((g) => g.editions || [])
    const groups = uniqueGroups([...hits, ...hidden, ...unfold(pending), ...rows], rules, pinned)
    const ranked = rankGroups(
      groups.filter((g) => !g.fixed),
      term,
      words,
      failures,
    )
    const all = [...groups.filter((g) => g.fixed), ...ranked]
    const visible = settings.expandEditions || yt ? all : bundleEditions(all, rules)
    emitted = visible.filter((g) => g.fixed)
    pending = visible.filter((g) => !g.fixed)
    state.fresh = false
    if (failed.length || Date.now() - start > 1200 || (offset === 0 && pending.length)) break
  }
  const take = Math.max(0, offset + size - emitted.length)
  emitted.push(...pending.splice(0, take))
  const rows = emitted.slice(offset, offset + size).map(materialize)
  const more =
    rows.length > 0 &&
    (emitted.length > offset + rows.length || pending.length > 0 || Object.keys(next).length > 0)
  if (scope !== scopeKey(settings)) throw Error('账号已切换，请重新搜索')
  for (const s of failed)
    warnings.push({ qqmusic: 'QQ 音乐', netease: '网易云', ytmusic: 'YouTube' }[s] + ' 查询失败')
  return {
    rows,
    shown: emitted.map(materialize),
    more,
    scope,
    state: { scope, emitted, pending, next },
    warnings,
    stats: {
      ms: Date.now() - start,
      count,
      failed,
      returned: rows.length,
      folded: rows.reduce((n, r) => n + (r.editions?.length || 0), 0),
      merged: rows.filter((t) => t.parts.length > 1).length,
    },
  }
}

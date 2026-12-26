// Metadata is evidence for a recording, not proof of playback rights.
export const text = (s) =>
  String(s || '')
    .normalize('NFKC')
    .toLowerCase()
    .trim()
export const norm = (s) => text(s).replace(/[\s\p{P}]+/gu, '')
const strict = (s) => text(s).replace(/[\s·•‐‑–—_\-.,，。'’"“”]+/gu, '')
const generic =
  /^(?:未知(?:歌曲|歌手|艺人|专辑)|unknown(?:artist|album)?|群星|variousartists|n\/a)$/i
const artists = (r) =>
  [
    ...new Set(
      (r.credits?.length ? r.credits : r.artist.split(/\s+\/\s+/)).map(strict).filter(Boolean),
    ),
  ].sort()
const flags = [
  ['live', /(?:\blive\b|现场|現場|演唱会|演唱會|音乐会|音樂會)/i],
  ['instrumental', /伴奏|无人声|無人聲|\b(?:instrumental|karaoke|off vocal|inst)\b/i],
  ['piano', /钢琴|鋼琴|\bpiano\b/i],
  ['box', /八音盒|音乐盒|音樂盒|\bmusic box\b/i],
  ['solo', /独奏|獨奏|独唱|獨唱|\bsolo\b/i],
  ['duet', /合唱(?:版)?|\bduet\b/i],
  ['cover', /翻唱|\bcover\b/i],
  ['mix', /\b(?:remix|mix|dj|edit|radio edit)\b|混音|串烧|串燒/i],
  ['acoustic', /不插电|不插電|\bacoustic\b/i],
  ['remaster', /重制|重製|重录|重錄|\bremaster(?:ed)?\b/i],
  ['slow', /慢速|降速|降调|降調|慢放|慢版|\bslowed\b/i],
  ['fast', /加速|升调|升調|快版|sped up|nightcore/i],
  ['mandarin', /国语版|國語版|中文版/i],
  ['cantonese', /粤语版|粵語版/i],
  ['english', /英语版|英語版|英文版/i],
  ['japanese', /日语版|日語版|日文版/i],
  ['male', /男声版|男生版|男聲版/],
  ['female', /女声版|女生版|女聲版/],
  ['demo', /\bdemo\b|小样|小樣/i],
  ['new', /新版|新编版|新編版/],
]
export function versions(raw) {
  const s = text(raw)
  const list = flags.filter(([, re]) => re.test(s)).map(([tag]) => tag)
  for (const m of s.matchAll(/(?:^|[^\d])([01](?:\.\d+)?)\s*(?:x|倍速|×)(?![a-z0-9])/gi))
    list.push('speed' + Number(m[1]))
  return list.sort().join(',')
}
export const looseTitle = (s) =>
  norm(
    text(s)
      .replace(/\([^()]*\)|\[[^\]]*\]|【[^】]*】/g, '')
      .replace(/\s+(?:feat\.?|ft\.?)\s+.+$/i, ''),
  )
const details = new WeakMap()
function meta(r) {
  if (details.has(r)) return details.get(r)
  const album = strict(r.album)
  const title = strict(r.name)
  const suffix = text(r.name).replace(/^[^([【]+(?=[([【])/u, '')
  const tags = versions(
    [/^(live|solo|cover|piano|demo|mix)$/i.test(suffix) ? '' : suffix, r.subtitle, r.album]
      .filter(Boolean)
      .join(' '),
  )
  const value = { title, artists: artists(r), tags, album: generic.test(album) ? '' : album }
  details.set(r, value)
  return value
}
export const pairKey = (a, b) => [a, b].sort().join('|')
export function asPart(t, s) {
  const id = String(t.id || '')
  const names = (t.artists || []).map((a) => a.name?.trim()).filter(Boolean)
  if (!t.name || !names.length || !/^[-\w]{1,64}$/.test(id)) return null
  return {
    key: s + ':' + id,
    name: t.name.trim(),
    artist: names.join(' / '),
    credits: names,
    subtitle: t.subtitle || '',
    album: t.album?.name || '',
    seconds: (Number(t.duration) || 0) / 1000,
    cover: t.album?.imageUrl || '',
    unavailable: !!t.unavailable,
  }
}
export function parts(row) {
  if (row.parts?.length) return row.parts
  const keys = Object.entries(row.ids || {})
    .filter(([, id]) => id)
    .map(([s, id]) => s + ':' + id)
  if (!keys.length) keys.push('local:' + row.id)
  return keys.map((key) => ({
    key,
    bound: true,
    name: row.name,
    artist: row.artist,
    album: row.album || '',
    seconds: row.seconds || 0,
    subtitle: row.subtitle || '',
    cover: row.cover || '',
  }))
}
export const source = (p) => p.key.split(':')[0]
export function review(a, b, rules = {}) {
  if (a.key && a.key === b.key) return 'exact'
  const rule = rules[pairKey(a.key, b.key)]
  if (rule === 'split' || rule === 'join') return rule
  const x = meta(a),
    y = meta(b)
  if (
    !x.title ||
    generic.test(x.title) ||
    !x.artists.length ||
    [...x.artists, ...y.artists].some((v) => generic.test(v))
  )
    return 'unknown'
  if (x.tags !== y.tags) return 'version'
  if (x.title !== y.title) return 'title'
  if (!x.artists.some((v) => y.artists.includes(v))) return 'artist'
  if (!a.seconds || !b.seconds || Math.min(a.seconds, b.seconds) < 30) return 'uncertain'
  if (Math.abs(a.seconds - b.seconds) > 2) return 'duration'
  if (x.artists.join('\n') !== y.artists.join('\n')) return 'credits'
  if (
    x.tags.includes('live') &&
    (!x.album ||
      x.album !== y.album ||
      strict(a.subtitle) !== strict(b.subtitle) ||
      /^(live|现场|演唱会)$/.test(x.album))
  )
    return 'concert'
  if (x.tags.includes('mix') && strict(a.subtitle) !== strict(b.subtitle)) return 'version'
  if (source(a) === source(b) && source(a) !== 'local') return 'edition'
  if ([a, b].some((p) => source(p) === 'ytmusic' && !p.topic && !p.bound)) return 'video'
  return 'same'
}
export function related(a, b) {
  if (!looseTitle(a.name) || looseTitle(a.name) !== looseTitle(b.name)) return false
  const x = meta(a),
    y = meta(b)
  return (
    x.artists.some((v) => y.artists.includes(v)) &&
    x.tags === y.tags &&
    (!a.seconds || !b.seconds || Math.abs(a.seconds - b.seconds) <= 7)
  )
}
function score(a, b) {
  const same = meta(a).album && meta(a).album === meta(b).album
  return (same ? 100 : 0) - Math.abs((a.seconds || 0) - (b.seconds || 0))
}
// A group is admissible only when *all* of its cross-pairs agree.
function strength(a, b, rules) {
  let worst = Infinity,
    manual = false
  for (const p of a.parts)
    for (const q of b.parts) {
      const why = review(p, q, rules)
      if (why === 'join') manual = true
      else if (why !== 'same') return null
      worst = Math.min(worst, score(p, q))
    }
  return manual ? 1000 : worst
}
export function match(row, tracks, s = 'candidate', rules = {}) {
  // Text-only imports have no recording yet. Require one unique exact hit before anchoring.
  const unbound = !row.seconds && !Object.keys(row.ids || {}).length

  const group = { parts: parts(row) }
  const candidates = new Map()
  for (const t of tracks) {
    if (t.unavailable) continue
    const p = asPart(t, s)
    if (!p) continue
    if (t.topic) p.topic = true
    const rank =
      unbound && p.seconds >= 30
        ? strength(
            { parts: group.parts.map((v) => ({ ...v, seconds: p.seconds })) },
            { parts: [p] },
            rules,
          )
        : strength(group, { parts: [p] }, rules)
    if (rank !== null) candidates.set(p.key, { rank, t })
  }
  const ranked = [...candidates.values()].sort((a, b) => b.rank - a.rank)
  if (unbound && ranked.length !== 1) return
  return ranked.length === 1 || ranked[0]?.rank > ranked[1]?.rank ? ranked[0]?.t : undefined
}
// Presentation only. Alternative releases are never added to the routing IDs.
export function bundleEditions(groups, rules = {}) {
  const buckets = new Map(),
    visible = []
  for (const g of groups) {
    const title = meta(g.parts[0]).title
    if (!buckets.has(title)) buckets.set(title, [])
    const options = buckets.get(title)
    const host =
      !g.fixed &&
      options.find((top) =>
        [top, ...(top.editions || [])].every((other) => {
          let sameProvider = false
          for (const a of other.parts)
            for (const b of g.parts) {
              const verdict = review(a, b, rules)
              if (
                verdict === 'edition' &&
                source(a) !== 'ytmusic' &&
                text(a.subtitle) === text(b.subtitle)
              )
                sameProvider = true
              else if (verdict !== 'same') return false
            }
          return sameProvider
        }),
      )
    if (host) (host.editions ||= []).push(g)
    else {
      visible.push(g)
      options.push(g)
    }
  }
  return visible
}
export function materialize(g) {
  const p = g.parts[0],
    ids = {}
  for (const v of g.parts)
    if (source(v) !== 'local') ids[source(v)] ||= v.key.slice(source(v).length + 1)
  return {
    id: g.id || 'sr-' + p.key.replace(':', '-'),
    name: p.name,
    artist: p.artist,
    album: p.album,
    seconds: p.seconds,
    cover: p.cover || g.parts.find((t) => t.cover)?.cover || '',
    category: g.category || '搜索',
    ...(g.editions?.length ? { editions: g.editions.map(materialize) } : {}),
    ids,
    parts: g.parts,
  }
}
export function uniqueGroups(records, rules = {}, fixed = []) {
  // Keep previously returned anchors in place, even when the next page has a better hit.
  const groups = fixed.map((g) => ({ ...g, parts: g.parts.slice(), fixed: true }))
  const byKey = new Map()
  for (const g of groups) for (const p of g.parts) byKey.set(p.key, g)
  function append(g, p) {
    g.parts.push(p)
    byKey.set(p.key, g)
  }
  for (const row of records) {
    const ps = parts(row)
    let root = ps.map((p) => byKey.get(p.key)).find(Boolean)
    for (const p of ps) {
      const exact = byKey.get(p.key)
      if (exact) continue
      if (
        root &&
        !root.parts.some((q) => rules[pairKey(q.key, p.key)] === 'split' || source(p) === source(q))
      ) {
        append(root, p)
        continue
      }
      const g = {
        id: root ? undefined : row.id,
        parts: [],
        rank: row.rank,
        category: row.category,
        local: row.local,
      }
      append(g, p)
      groups.push(g)
      if (!root) root = g
    }
  }
  const stable = (g) => g.parts[0].key
  const buckets = new Map()
  const put = (k, g) => {
    if (!buckets.has(k)) buckets.set(k, new Set())
    buckets.get(k).add(g)
  }
  for (const g of groups) for (const p of g.parts) put(meta(p).title, g)
  for (const [pair, v] of Object.entries(rules))
    if (v === 'join') {
      for (const k of pair.split('|')) if (byKey.has(k)) put('join:' + pair, byKey.get(k))
    }
  const choices = new Map()
  function propose(a, b, value) {
    const best = choices.get(a)
    if (!best || value > best.value) choices.set(a, { value, peer: b })
    else if (value === best.value && best.peer !== b) best.peer = null
  }
  for (const bucket of buckets.values()) {
    const items = Array.from(bucket)
    for (let i = 0; i < items.length; i++)
      for (let j = i + 1; j < items.length; j++) {
        const a = items[i],
          b = items[j]
        if (a.fixed && b.fixed) continue
        const value = strength(a, b, rules)
        if (value !== null) {
          propose(a, b, value)
          propose(b, a, value)
        }
      }
  }
  for (let a of groups) {
    let b = choices.get(a)?.peer
    if (!b || choices.get(b)?.peer !== a || a.removed || b.removed) continue
    if (
      b.fixed ||
      (!a.fixed && ((b.local && !a.local) || (!!b.local === !!a.local && stable(a) > stable(b))))
    )
      [a, b] = [b, a]
    for (const p of b.parts) append(a, p)
    a.rank = Math.min(a.rank ?? Infinity, b.rank ?? Infinity)
    b.removed = true
  }
  return groups.filter((g) => !g.removed)
}

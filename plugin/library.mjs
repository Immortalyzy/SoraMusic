import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { createHash, randomUUID } from 'node:crypto'
import { store } from './paths.mjs'
export { store } from './paths.mjs'
import { provider, accountKey, probeAudio } from './adapter.mjs'

const names = { qqmusic: 'QQ 音乐', netease: '网易云音乐' }
const sources = Object.keys(names)
const hash = (s) => createHash('sha256').update(s).digest('hex').slice(0, 24)
const norm = (s) =>
  String(s || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\s+/g, '')
    .trim()
const identity = (t) =>
  norm(t.name) +
  '\n' +
  t.artist
    .split(/\s+\/\s+/u)
    .map(norm)
    .sort()
    .join('|')
const clean = (v) => (typeof v === 'string' ? v.trim() : '')
const safeCover = (s) =>
  /^https:\/\/([a-z0-9-]+\.)+(gtimg\.cn|qpic\.cn|music\.126\.net|music\.163\.com|ytimg\.com)\//i.test(
    s || '',
  )
    ? s
    : ''
const filename = (k) => path.join(store, k + '.json')
function read(k, fallback) {
  try {
    return JSON.parse(fs.readFileSync(filename(k), 'utf8'))
  } catch (e) {
    if (e.code === 'ENOENT') return fallback
    throw Error('曲库数据无法读取，请先检查备份')
  }
}
function save(k, v) {
  fs.mkdirSync(store, { recursive: true, mode: 0o700 })
  const f = filename(k),
    tmp = f + '.' + randomUUID() + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(v), { mode: 0o600 })
  fs.renameSync(tmp, f)
}
export function csv(text) {
  const rows = []
  let row = [],
    v = '',
    quoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quoted && c === '"' && text[i + 1] === '"') {
      v += '"'
      i++
      continue
    }
    if (c === '"' && (quoted || !v)) {
      quoted = !quoted
      continue
    }
    if (!quoted && (c === ',' || c === '\n' || c === '\r')) {
      row.push(v.trim())
      v = ''
      if (c !== ',') {
        if (row.some(Boolean)) rows.push(row)
        row = []
      }
    } else v += c
  }
  if (quoted) throw Error('CSV 引号不完整')
  row.push(v.trim())
  if (row.some(Boolean)) rows.push(row)
  return rows
}
function rowData(t) {
  const name = clean(t.title || t.name || t['曲名'] || t['歌名'] || t['歌曲名'])
  const artist =
    clean(t.artist || t.singer || t['艺人'] || t['歌手']) ||
    (Array.isArray(t.artists) ? t.artists.map((a) => clean(a.name || a)).join(' / ') : '')
  if (!name || !artist || name.length > 1024 || artist.length > 4096)
    throw Error('缺少有效的曲名或艺人')
  const ids = {}
  for (const [s, id] of Object.entries({
    qqmusic: t.ids?.qqmusic || t['QQ音乐'],
    netease: t.ids?.netease || t['网易云'],
    ytmusic: t.ids?.ytmusic || t.videoId || t.videoid || t.YouTubeMusic || t.youtubemusic,
  })) {
    if (/^[a-zA-Z0-9_-]{1,64}$/.test(String(id || ''))) ids[s] = String(id)
  }
  return {
    name,
    artist,
    album: clean(t.album || t['专辑']),
    seconds: Math.max(0, Math.floor(+t.seconds || 0)),
    ids,
    cover: safeCover(t.cover),
  }
}
export function parseFile(text, ext) {
  text = text.replace(/^\uFEFF/, '').trim()
  let items
  if (ext === '.csv') {
    const [keys, ...rows] = csv(text)
    if (!keys) throw Error('空 CSV')
    items = rows.map((cols) =>
      Object.fromEntries(keys.map((k, i) => [/^[a-z]+$/i.test(k) ? k.toLowerCase() : k, cols[i]])),
    )
  } else if (ext === '.json') {
    let data
    try {
      data = JSON.parse(text)
    } catch {
      throw Error('JSON 格式错误')
    }
    items = Array.isArray(data) ? data : data?.tracks
  } else if (ext === '.txt') {
    items = text
      .split(/\r?\n/)
      .filter((s) => s.trim())
      .map((line) => {
        const i = line.lastIndexOf(' - ')
        return i < 0 ? {} : { title: line.slice(0, i), artist: line.slice(i + 3) }
      })
  }
  if (!Array.isArray(items) || !items.length || items.length > 20000)
    throw Error('歌单应包含 1 至 20000 首歌曲')
  return items.map((v, i) => {
    try {
      return rowData(v)
    } catch {
      throw Error('第 ' + (i + 1) + ' 条缺少有效曲名或艺人，未导入')
    }
  })
}
const shareHosts = [
  'y.qq.com',
  'i.y.qq.com',
  'i2.y.qq.com',
  'c.y.qq.com',
  'music.163.com',
  'y.music.163.com',
  '163cn.tv',
]
export async function parseLink(input) {
  let u = new URL(input)
  for (let i = 0; i < 5; i++) {
    if (
      !shareHosts.includes(u.hostname) ||
      !['http:', 'https:'].includes(u.protocol) ||
      u.username ||
      u.password ||
      u.port
    )
      break
    u.protocol = 'https:'
    const qq = u.hostname.endsWith('qq.com')
    const url = u.hash.startsWith('#/') ? new URL(u.hash.slice(1), u.origin) : u
    const m = url.pathname.match(/\/playlist\/(\d+)(?:\.html)?\/?$/)
    const id =
      m?.[1] ||
      url.searchParams.get('disstid') ||
      url.searchParams.get('dissid') ||
      (/playlist|taoge/.test(url.pathname) && url.searchParams.get('id'))
    if (/^[1-9]\d{0,18}$/.test(id || '')) return { source: qq ? 'qqmusic' : 'netease', id }
    if (!['163cn.tv', 'c.y.qq.com', 'i.y.qq.com', 'i2.y.qq.com', 'y.qq.com'].includes(u.hostname))
      break
    const r = await probeAudio(u, { redirect: 'manual', signal: AbortSignal.timeout(3000) })
    await r.body?.cancel()
    if (!r.headers.get('location')) break
    u = new URL(r.headers.get('location'), u)
  }
  throw Error('请使用 QQ 音乐或网易云音乐的完整歌单链接')
}
export function mapTrack(t, s) {
  const title = clean(t.name),
    artist = (t.artists || [])
      .map((a) => clean(a.name))
      .filter(Boolean)
      .join(' / ')
  if (!t.id || !title) return null
  return {
    name: title,
    artist: artist || '未知艺人',
    album: clean(t.album?.name),
    seconds: Math.round(t.duration / 1000) || 0,
    ids: { [s]: String(t.id) },
    cover: safeCover(t.album?.imageUrl),
  }
}
// Stable IDs preserve the old queue, learned platform IDs and listening logs.
export function assemble(local, cloud, assigned = new Map()) {
  const db = Object.create(null),
    lists = [],
    byKey = new Map(),
    byPlatform = new Map()
  function add(t, category) {
    const matches = byKey.get(identity(t)) || []
    const exact = Object.entries(t.ids)
      .map(([s, id]) => byPlatform.get(s + ':' + id))
      .find(Boolean)
    const candidate = matches.find(
      (r) =>
        r.artist !== '未知艺人' &&
        (!r.seconds || !t.seconds || Math.abs(r.seconds - t.seconds) <= 7) &&
        !Object.entries(t.ids).some(([s, id]) => r.ids[s] && r.ids[s] !== id),
    )
    const id =
      t.id ||
      exact ||
      candidate?.id ||
      't' + hash(identity(t) + '|' + (matches.length ? JSON.stringify(t.ids) + t.seconds : ''))
    if (!db[id]) {
      db[id] = { ...t, ids: { ...t.ids }, id, category }
      matches.push(db[id])
      byKey.set(identity(t), matches)
    }
    const r = db[id]
    for (const [s, key] of Object.entries(t.ids)) {
      r.ids[s] ||= key
      byPlatform.set(s + ':' + key, id)
    }
    r.cover ||= t.cover
    r.album ||= t.album
    r.seconds ||= t.seconds
    assigned.set(t, id)
    return id
  }
  const unique = (a) => [...new Set(a)]
  for (const p of local) {
    const { tracks, ...meta } = p
    lists.push({
      ...meta,
      group: '本地歌单',
      mine: true,
      fixed: false,
      ids: unique(tracks.map((t) => add(t, p.name))),
    })
  }
  const fav = []
  for (const c of cloud) {
    const { source: s, key, likes, playlists, details } = c
    const liked = unique(likes.map((t) => add(t, '我喜欢')))
    fav.push(...liked)
    lists.push({
      id: key + '-liked',
      name: names[s] + ' · 我喜欢',
      group: '我的收藏',
      ids: liked,
      fixed: true,
    })
    for (const p of playlists) {
      if (p.fixed) continue
      const tracks = details[p.id]
      lists.push({
        id: key + '-' + p.id,
        name: p.name,
        group: names[s] + (p.saved ? ' · 收藏' : ' · 创建'),
        cover: p.cover,
        source: s,
        remoteId: p.id,
        fixed: true,
        trackCount: p.trackCount,
        ids: tracks ? unique(tracks.map((t) => add(t, p.name))) : null,
      })
    }
  }
  if (cloud.length)
    lists.unshift({
      id: 'all-liked',
      name: '全部喜欢',
      group: '我的收藏',
      ids: unique(fav),
      fixed: true,
    })
  return { db, lists }
}
const ttl = 15 * 60 * 1000
function identityKey(s, settings) {
  const id = settings[s] === true ? accountKey(s) : ''
  return id ? s + '-' + id : ''
}
function directory(p) {
  return {
    id: p.id,
    name: p.name,
    saved: p.saved,
    fixed: p.fixed,
    cover: safeCover(p.imageUrl),
    trackCount: p.trackCount,
  }
}
async function syncOne(s, settings, force, cachedOnly) {
  const key = identityKey(s, settings)
  if (!key) return { notice: names[s] + (settings[s] ? ' · 请先在原插件登录' : ' · 未授权') }
  const previous = read(key, null)
  if (cachedOnly) return previous || {}
  if (!force && previous && Date.now() - previous.at < ttl) return previous
  try {
    const account = key.slice(s.length + 1)
    const pls = await provider(s, 'playlists', {}, 9000, true, account)
    const likes = await provider(
      s,
      'likes',
      { directory: pls, known: previous?.known || [] },
      14500,
      true,
      account,
    )
    if (identityKey(s, settings) !== key) throw Error('账号变更')
    const data = {
      key,
      source: s,
      at: Date.now(),
      refreshAfter: force ? Date.now() : previous?.refreshAfter || 0,
      playlists: pls.map(directory).filter((p) => /^\d+$/.test(p.id)),
      likes: likes.map((t) => mapTrack(t, s)).filter(Boolean),
      known: s === 'netease' ? likes : [],
    }
    save(key, data)
    return data
  } catch {
    if (identityKey(s, settings) !== key) return { notice: names[s] + ' · 登录状态变更' }
    return {
      ...previous,
      notice: names[s] + (previous ? ' · 同步失败，保留缓存' : ' · 同步失败，请检查登录或网络'),
    }
  }
}
function withDetails(c) {
  const details = Object.create(null)
  for (const p of c.playlists) {
    const detail = read(c.key + '-' + p.id, null)
    if (detail) details[p.id] = detail.tracks
  }
  return { ...c, details }
}
export function scopeKey(settings) {
  return hash(
    sources.map((s) => identityKey(s, settings) || s + (settings[s] ? '-empty' : '-off')).join('/'),
  )
}
// Search raw items. Library grouping is intentionally left intact for existing queues.
export function searchCatalog(settings) {
  const local = read('local', [])
  const cloud = sources
    .map((s) => identityKey(s, settings))
    .filter(Boolean)
    .map((key) => read(key, null))
    .filter(Boolean)
    .map(withDetails)
  const assigned = new Map()
  assemble(local, cloud, assigned)
  const seen = new Set()
  const out = []
  function push(t, category) {
    const key = assigned.get(t)
    const id = !seen.has(key) ? key : undefined
    seen.add(key)
    out.push({ ...t, id, local: true, category })
  }
  for (const p of local) for (const t of p.tracks) push(t, p.name)
  for (const c of cloud) {
    for (const t of c.likes) push(t, '我喜欢')
    for (const p of c.playlists) for (const t of c.details[p.id] || []) push(t, p.name)
  }
  return out
}
export async function snapshot(settings, force = false, cachedOnly = false) {
  const data = await Promise.all(sources.map((s) => syncOne(s, settings, force, cachedOnly)))
  const cloud = data
    .filter((c) => c.key && c.key === identityKey(c.source, settings))
    .map(withDetails)
  const value = assemble(read('local', []), cloud)
  return { ...value, scope: scopeKey(settings), notices: data.map((c) => c.notice).filter(Boolean) }
}
export async function fetchPlaylist(settings, id, force) {
  const s = sources.find((v) => id.startsWith(v + '-'))
  if (!s) throw Error('未知歌单')
  const key = identityKey(s, settings)
  if (!key || !id.startsWith(key + '-')) throw Error('请重新同步账号')
  const remote = id.slice(key.length + 1)
  if (!read(key, null)?.playlists.some((p) => p.id === remote)) throw Error('歌单不存在')
  const old = read(id, null)
  if (!force && old && Date.now() - old.at < ttl && old.at >= read(key, null).refreshAfter) return
  try {
    const p = await provider(
      s,
      'playlist',
      { id: remote, known: old?.known || [] },
      18500,
      true,
      key.slice(s.length + 1),
    )
    if (identityKey(s, settings) !== key) throw Error('账号变更')
    if (!p.tracks.length && p.trackCount) throw Error('未返回歌曲')
    save(id, {
      tracks: p.tracks.map((v) => mapTrack(v, s)).filter(Boolean),
      known: s === 'netease' ? p.tracks : [],
      at: Date.now(),
    })
  } catch {
    if (!old || identityKey(s, settings) !== key) throw Error('歌单读取失败，请检查权限或网络')
    return '读取失败，已保留上次歌单'
  }
}
export async function importList(input, name, settings) {
  const source = clean(input)
  if (!source) throw Error('请先在插件设置中填写文件路径或歌单链接')
  let tracks, title
  if (/^https?:\/\//i.test(source)) {
    const link = await parseLink(source)
    const p = await provider(
      link.source,
      'playlist',
      { id: link.id },
      15000,
      settings[link.source] === true,
    )
    tracks = p.tracks.map((t) => mapTrack(t, link.source)).filter(Boolean)
    title = p.name
  } else {
    const f = source.replace(/^~[\\/]/, os.homedir() + path.sep)
    const ext = path.extname(f).toLowerCase()
    if (!path.isAbsolute(f) || !['.csv', '.json', '.txt'].includes(ext))
      throw Error('请填写 CSV、TXT、JSON 的绝对路径')
    const st = fs.lstatSync(f)
    if (!st.isFile() || st.size > 8 * 1024 * 1024) throw Error('只支持不超过 8 MB 的普通文件')
    tracks = parseFile(fs.readFileSync(f, 'utf8'), ext)
    title = path.basename(f, path.extname(f))
  }
  if (!tracks.length) throw Error('歌单为空')
  const stamp = hash(JSON.stringify([name || title, tracks.map((t) => [t.name, t.artist, t.ids])]))
  const local = read('local', [])
  if (local.some((p) => p.stamp === stamp)) return '该歌单已导入'
  local.push({ id: 'local-' + randomUUID(), name: name || title, tracks, stamp })
  save('local', local)
  return '已导入 ' + tracks.length + ' 条曲目'
}
export function edit(op, args) {
  const local = read('local', [])
  const name = clean(args.name)
  if (op === 'create') {
    if (!name) throw Error('名称不能为空')
    const p = { id: 'local-' + randomUUID(), name, tracks: [] }
    local.push(p)
    save('local', local)
    return p.id
  }
  const list = local.find((p) => p.id === args.id)
  if (!list) throw Error('平台歌单只读')
  if (op === 'rename' && name) list.name = name
  else if (op === 'remove') local.splice(local.indexOf(list), 1)
  else if (op === 'add')
    list.tracks.push(
      ...args.tracks
        .filter((t) => !list.tracks.some((x) => x.id === t.id))
        .map((t) => ({ ...rowData(t), id: t.id, ...(t.parts?.length ? { parts: t.parts } : {}) })),
    )
  else if (op === 'drop') {
    const assigned = new Map()
    assemble(local, [], assigned)
    const removed = new Set(args.trackIds)
    list.tracks = list.tracks.filter((t) => !removed.has(assigned.get(t)))
  } else throw Error('无效修改')
  save('local', local)
}

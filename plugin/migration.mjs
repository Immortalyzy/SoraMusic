import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { legacyRoot, store } from './paths.mjs'
import { legacyStatus } from './adapter.mjs'
const previous =
  legacyRoot && path.join(legacyRoot, 'plugin-data', 'musicbridge', 'files', 'sora', 'local.json')
const current = path.join(store, 'local.json')
export function migrationOptions(settings) {
  if (!legacyRoot) return {}
  return {
    lists: fs.existsSync(previous),
    linked: legacyStatus(),
    qq:
      !!settings.qqmusic &&
      fs.existsSync(path.join(legacyRoot, 'plugin-data', 'qqmusic', 'storage.json')),
  }
}
function load(file) {
  if (!fs.existsSync(file)) return ''
  if (!fs.lstatSync(file).isFile()) throw Error('请检查歌单文件类型')
  return fs.readFileSync(file, 'utf8')
}
const identity = (t) =>
  t.id ? 'id:' + t.id : 'meta:' + JSON.stringify([t.name, t.artist, t.album, t.seconds, t.ids])
function parse(s) {
  const ps = JSON.parse(s)
  if (
    !Array.isArray(ps) ||
    ps.some(
      (p) =>
        !p.id ||
        !p.name ||
        !Array.isArray(p.tracks) ||
        p.tracks.some((t) => !t.name || !t.artist || !t.ids),
    )
  )
    throw Error('歌单数据格式无效')
  return ps
}
// Preview on explicit request only. Existing titles, order, and metadata always win.
export function migrate(token) {
  if (!previous) throw Error('无法定位旧版目录')
  const old = load(previous),
    now = load(current)
  if (!old) throw Error('找不到旧版歌单')
  const revision = createHash('sha256')
    .update(JSON.stringify([old, now]))
    .digest('hex')
  if (token && token !== revision) throw Error('歌单已变化，请重新预览')
  const output = now === '' ? [] : parse(now),
    archive = parse(old)
  let lists = 0,
    added = 0,
    conflicts = 0
  for (const incoming of archive) {
    let dest = output.find((p) => p.id === incoming.id)
    if (!dest) {
      dest = { ...incoming, tracks: [] }
      output.push(dest)
      lists++
    }
    const seen = new Map(dest.tracks.map((t) => [identity(t), t]))
    for (const t of incoming.tracks) {
      const id = identity(t),
        existing = seen.get(id)
      if (existing) {
        if (JSON.stringify(existing) !== JSON.stringify(t)) conflicts++
      } else {
        dest.tracks.push(t)
        seen.set(id, t)
        added++
      }
    }
  }
  if (token && (lists || added)) {
    fs.mkdirSync(store, { recursive: true, mode: 0o700 })
    const tmp = current + '.' + randomUUID() + '.tmp'
    try {
      fs.writeFileSync(tmp, JSON.stringify(output), { flag: 'wx', mode: 0o600 })
      if (now)
        fs.writeFileSync(path.join(store, 'before-import-' + randomUUID() + '.json'), now, {
          flag: 'wx',
          mode: 0o600,
        })
      if (load(current) !== now || load(previous) !== old) throw Error('歌单已变化，请重新预览')
      fs.renameSync(tmp, current)
    } finally {
      fs.rmSync(tmp, { force: true })
    }
  }
  return { lists, added, conflicts, token: revision }
}

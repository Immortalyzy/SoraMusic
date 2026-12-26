// Separate short-lived entries keep concurrent preloads from overwriting one another.
// Store opaque filenames and expiry only. Never cache login/network errors or URLs.
import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { accountGeneration } from './adapter.mjs'
import { store } from './paths.mjs'
import { scopeKey } from './library.mjs'

const ttl = { subscription_or_region: 180000, 'no-match': 60000 }
export function failureCache(
  settings,
  { folder = path.join(store, 'recent-failures'), now = Date.now } = {},
) {
  const scope = [
    scopeKey(settings),
    ...['qqmusic', 'netease'].map((s) => (settings[s] === true ? accountGeneration(s) : null)),
  ]
  function file(source, id, row) {
    const tag = id || [
      row.name,
      row.artist,
      row.album,
      row.seconds,
      row.subtitle,
      row.parts?.map((p) => p.key),
    ]
    const hash = createHash('sha256')
      .update(JSON.stringify([scope, source, tag]))
      .digest('hex')
    return path.join(folder, hash + '.json')
  }
  function clear(source, id, row) {
    try {
      fs.rmSync(file(source, id, row), { force: true })
    } catch {}
  }
  function get(source, id, row) {
    if (source === 'ytmusic') return null
    try {
      const f = file(source, id, row)
      if (!fs.existsSync(f)) return null
      const v = JSON.parse(fs.readFileSync(f, 'utf8'))
      if (ttl[v.reason] && v.until > now() && v.until - now() <= ttl[v.reason]) return v
      clear(source, id, row)
    } catch {}
    return null
  }
  function set(source, id, row, reason) {
    if (source === 'ytmusic' || !ttl[reason] || (reason === 'no-match' && id)) return
    try {
      fs.mkdirSync(folder, { recursive: true, mode: 0o700 })
      const f = file(source, id, row),
        tmp = f + '.' + randomUUID() + '.tmp'
      fs.writeFileSync(tmp, JSON.stringify({ reason, until: now() + ttl[reason] }), { mode: 0o600 })
      fs.renameSync(tmp, f)
      for (const filename of fs.readdirSync(folder)) {
        if (!/^[\da-f]{64}\.json$/.test(filename)) continue
        const entry = path.join(folder, filename)
        if (now() - fs.statSync(entry).mtimeMs > 180000) fs.rmSync(entry, { force: true })
      }
    } catch {}
  }
  return { get, set, clear }
}

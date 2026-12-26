import { failureCache } from './failures.mjs'
import { videos } from './search.mjs'
import { parts, pairKey, source } from './recordings.mjs'
import { route, match } from './router.mjs'
import { provider, probeAudio } from './adapter.mjs'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
const exec = promisify(execFile)
const abort = (code) => {
  throw Object.assign(Error(code), { code })
}
const videoId = /^[\w-]{11}$/
const valid = (k, id) =>
  typeof id === 'string' &&
  (k === 'ytmusic'
    ? videoId.test(id)
    : k === 'netease'
      ? /^\d{1,22}$/.test(id)
      : /^[a-zA-Z0-9]{8,24}$/.test(id))
export async function resolve(
  { row, quality, verified: stored = {}, learnedFor, rules = {}, only },
  settings,
  attempts,
) {
  const anchors = parts(row)
  const retained = []
  for (const p of anchors) {
    if (!retained.some((q) => rules[pairKey(q.key, p.key)] === 'split')) retained.push(p)
  }
  const allowed = (s, id) => !retained.some((p) => rules[pairKey(p.key, s + ':' + id)] === 'split')
  const trusted = learnedFor === JSON.stringify([row.name, row.artist, row.seconds, row.album])
  // Old learned IDs predate version-aware matching. Recheck them on demand.
  for (const [s, id] of Object.entries(row.ids)) {
    if (!allowed(s, id) || !retained.some((p) => p.key === s + ':' + id)) delete row.ids[s]
  }
  row.parts = retained
  const directVideo =
    retained.length === 1 &&
    source(retained[0]) === 'ytmusic' &&
    !retained[0].topic &&
    !retained[0].bound
  for (const k of ['qqmusic', 'netease', 'ytmusic'])
    if (trusted && !row.ids[k] && valid(k, stored[k]) && allowed(k, stored[k]))
      row.ids[k] = stored[k]
  const backend = {
    failures: failureCache(settings),
    forced: !!only,
    enabled: (s) =>
      (!directVideo || s === 'ytmusic') &&
      (!only || s === only) &&
      (s !== 'ytmusic' || settings.youtube === true),
    async find(s, row) {
      if (s === 'ytmusic') {
        const candidates = await videos(row.name + ' ' + row.artist.split(' / ')[0], 6)
        return match(row, candidates, s, rules)?.id
      }
      const r = await provider(
        s,
        'search',
        { query: row.name + ' ' + row.artist.split(' / ')[0] },
        3200,
        s === 'qqmusic' && settings.qqmusic === true,
      )
      return match(row, r.tracks, s, rules)?.id
    },
    async stream(s, id) {
      if (!valid(s, id)) abort('invalid')
      if (s !== 'ytmusic')
        return provider(
          s,
          'stream',
          { id, quality: quality === 'standard' ? 'standard' : 'high' },
          6300,
          settings[s] === true,
        )
      const format =
        quality === 'standard'
          ? 'bestaudio[abr<=135]/bestaudio'
          : 'bestaudio[ext=webm][acodec=opus]/bestaudio[ext=m4a]/bestaudio'
      const { stdout } = await exec(
        'yt-dlp',
        [
          '--ignore-config',
          '--no-playlist',
          '--no-warnings',
          '-J',
          '-f',
          format,
          'https://music.youtube.com/watch?v=' + id,
        ],
        { timeout: 25000, maxBuffer: 8388608 },
      )
      const info = JSON.parse(stdout)
      const headers = {}
      for (const [k, v] of Object.entries(info.http_headers || {}))
        if (
          ['user-agent', 'referer', 'accept', 'accept-language', 'origin'].includes(k.toLowerCase())
        )
          headers[k] = v
      return {
        url: info.url,
        headers,
        type: info.ext,
        quality,
        bitRate: Math.round((info.abr || 0) * 1000),
      }
    },
    async check(s, data) {
      const u = new URL(data.url)
      const domains = {
        qqmusic: ['qqmusic.qq.com', 'qqmusic.tc.qq.com', 'aqqmusic.tc.qq.com'],
        netease: ['music.126.net', 'music.163.com'],
        ytmusic: ['googlevideo.com'],
      }
      if (
        u.protocol !== 'https:' ||
        !domains[s].some((d) => u.hostname === d || u.hostname.endsWith('.' + d))
      )
        abort('invalid')
      // The last source has no successor. Let the player open its signed URL directly.
      if (s === 'ytmusic') return
      const r = await probeAudio(u, {
        headers: { ...data.headers, Range: 'bytes=0-1023' },
        signal: AbortSignal.timeout(3200),
        redirect: 'follow',
      })
      const reader = r.body?.getReader()
      try {
        if (!r.ok) abort('http_' + r.status)
        if (!reader || /text\/|json|html/i.test(r.headers.get('content-type') || ''))
          abort('network')
        const { value } = await reader.read()
        if (!value?.length) abort('network')
      } finally {
        if (reader) await reader.cancel().catch(() => {})
      }
    },
  }
  return route(row, backend, attempts)
}

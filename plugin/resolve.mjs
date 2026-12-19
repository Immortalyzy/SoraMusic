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
export async function resolve({ row, quality, stored = {} }, settings, attempts) {
  for (const k of ['qqmusic', 'netease', 'ytmusic'])
    if (!row.ids[k] && valid(k, stored[k])) row.ids[k] = stored[k]
  const backend = {
    enabled: (s) => s !== 'ytmusic' || settings.youtube === true,
    async find(s, row) {
      if (s === 'ytmusic') {
        const query = 'ytsearch6:' + row.name + ' ' + row.artist.split(' / ')[0]
        const { stdout } = await exec(
          'yt-dlp',
          [
            '--ignore-config',
            '--flat-playlist',
            '--skip-download',
            '--no-warnings',
            '-J',
            '--',
            query,
          ],
          { timeout: 8500, maxBuffer: 4194304 },
        )
        const entries = (JSON.parse(stdout).entries || []).filter((v) => v && videoId.test(v.id))
        // Prefer automatic music releases over other exact artist/title matches.
        const topic = (v) => / - Topic$/i.test(v.channel || v.uploader || '')
        entries.sort((a, b) => Number(topic(b)) - Number(topic(a)))
        const candidates = entries.map((v) => ({
          name: v.title || '',
          id: v.id,
          duration: v.duration * 1000,
          artists: [{ name: (v.channel || v.uploader || '').replace(/ - Topic$/i, '') }],
        }))
        return match(row, candidates)?.id
      }
      const r = await provider(
        s,
        'search',
        { query: row.name + ' ' + row.artist.split(' / ')[0] },
        3200,
      )
      return match(row, r.tracks)?.id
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

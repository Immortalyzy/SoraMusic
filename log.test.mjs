import assert from 'node:assert/strict'
import { createLog } from './plugin/log.js'
import { route } from './plugin/router.mjs'
const files = new Map()
globalThis.host = { files: { write: (k, v) => files.set(k, v) }, storage: new Map() }
let now = 0
const log = createLog({ 1: { ids: {}, name: '歌曲', artist: '歌手', category: '流行' } }, () => now)
const track = { source: 'musicbridge', id: '1' }
const play = (playing = true) => log.playback({ track, playing, position: 0 })
const events = () =>
  [...files.values()].flatMap((v) =>
    v
      .trim()
      .split('\n')
      .map((x) => JSON.parse(x)),
  )
const started = () => events().filter((x) => x.event === 'started')
const other = { ...track, source: 'other' }
log.playback({ track: other, playing: true })
log.nowPlaying({ track: other })
assert.equal(files.size, 0)
play()
const job = log.begin('1', 'high')
const result = await route(
  { ids: { qqmusic: 'q', netease: 'n', ytmusic: 'y' } },
  {
    stream: async (s) => {
      if (s === 'qqmusic') throw Object.assign(Error('secret'), { code: 'unavailable' })
      return { url: 'secret' }
    },
    check: (s) => {
      if (s === 'netease') throw Object.assign(Error('secret'), { code: 'http_403' })
    },
  },
)
now = 1100
log.finish(job, result)
assert.equal(started().length, 0)
play()
now = 1500
log.nowPlaying({ track })
assert.equal(started()[0].startupMs, 1500)
assert.equal(started()[0].resolveMs, 1100)
assert.equal(started()[0].source, 'ytmusic')
assert.equal(started()[0].play, events()[0].play)
assert.deepEqual(
  started()[0].attempts.map((a) => a.reason),
  ['unavailable', 'http_403', 'ok'],
)
assert(!JSON.stringify(events()).includes('secret'))
play(false)
play()
assert.equal(events().length, 3)
host.storage.set('last:1', 'ytmusic')
log.nowPlaying({ track })
assert.equal(started()[1].startupMs, null)
assert.equal(started()[1].attribution, 'last_known')
log.playback({ track: null, playing: false })
const pref = log.begin('1', 'high')
now += 1000
log.finish(pref, result)
now += 60000
play()
now += 300
log.nowPlaying({ track })
assert.equal(started()[2].startupMs, 300)
assert.equal(started()[2].timing, 'playback_event_to_first_position')
log.playback({ track: null, playing: false })
play()
log.playback({ track: other, playing: true })
assert.equal(events().at(-1).reason, 'changed')
play()
log.finish(log.begin('1', 'high'), { attempts: [] })
assert.equal(events().at(-1).reason, 'resolution_failed')
now += 86400000
log.nowPlaying({ track })
assert.equal(files.size, 2)
host.files.write = () => {
  throw Error('disk full')
}
assert.doesNotThrow(() => log.nowPlaying({ track }))
console.log(
  'OK: routing, privacy, cold start, replay, prefetch, pause, skip, failures and rollover',
)

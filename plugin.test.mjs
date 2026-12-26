import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as app from './plugin/index.js'

test('YPM entrypoint, settings, confirmed file import and ID reuse', async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sora-ui-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const env = { ...process.env, HOME: dir, USERPROFILE: dir, APPDATA: dir, XDG_DATA_HOME: dir }
  const file = path.join(dir, 'example.txt')
  writeFileSync(file, 'First Song - Artist\nSecond Song - Artist')
  const calls = [],
    messages = []
  let confirmed = false
  globalThis.host = {
    dir: fileURLToPath(new URL('./plugin', import.meta.url)),
    setting: (k) => (k === 'importInput' ? file : k === 'onlyLocal' ? 'true' : ''),
    storage: new Map(),
    files: { write: () => {} },
    ui: { dialog: async () => confirmed, toast: (s) => messages.push(s) },
    cache: {
      invalidate: (paths) =>
        assert.ok(
          [paths]
            .flat()
            .every((p) =>
              ['browse', 'home', 'playlist', 'library', 'stream'].includes(p.split('/')[0]),
            ),
        ),
    },
    spawn(command, args) {
      assert.equal(command, 'node')
      let input = ''
      return {
        write: (s) => (input += s),
        closeStdin() {},
        wait: async () => 0,
        readLine: async () => {
          const req = JSON.parse(input)
          if (req.op === 'play') {
            calls.push(req.args.stored)
            return JSON.stringify({
              value: {
                audio: { url: 'https://example.invalid/demo' },
                source: 'qqmusic',
                learned: calls.length === 1 ? { qqmusic: 'new-id' } : {},
                attempts: [],
              },
            })
          }
          const r = spawnSync(process.execPath, args, {
            env,
            input,
            encoding: 'utf8',
            timeout: 5000,
          })
          assert.equal(r.status, 0)
          return r.stdout
        },
      }
    },
  }
  assert.match(await app.testConnection({ settings: {} }), /Node.js/)
  const empty = await app.home()
  assert.deepEqual(
    empty.tabs.map((t) => t.title),
    ['重新同步', '导入歌单', '首次使用说明'],
  )
  assert.match(messages[0], /发现/)
  await app.browse(empty.tabs[0])
  assert.match(messages.at(-1), /授权/)
  assert.equal((await app.playlists()).length, 0)
  await app.browse(empty.tabs[1])
  assert.equal((await app.playlists()).length, 0)
  confirmed = true
  await app.browse({ page: 'import' })
  const [list] = await app.playlists()
  assert.equal(list.trackCount, 2)
  assert.equal((await app.playlist(list)).tracks.length, 2)
  const { tracks } = await app.search({ query: 'first artist' })
  const { id } = tracks[0]
  host.storage.set('ids:' + id, { netease: 'existing' })
  for (let i = 0; i < 2; i++) assert.ok((await app.stream({ id })).url)
  assert.deepEqual(calls, [{ netease: 'existing' }, { netease: 'existing', qqmusic: 'new-id' }])
  assert.equal(host.storage.get('last:' + id), 'qqmusic')
  const local = await app.createPlaylist({ name: 'Local' })
  await app.addToPlaylist({ id: local.id, trackIds: [id] })
  assert.equal((await app.playlist(local)).tracks[0].id, id)
  await app.removeFromPlaylist({ id: local.id, trackIds: [id] })
  assert.equal((await app.playlist(local)).tracks.length, 0)
  await app.deletePlaylist(local)
  await app.browse({ page: 'sync' })
  assert.equal((await app.playlists()).length, 1)
})

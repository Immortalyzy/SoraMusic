import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { failureCache } from './plugin/failures.mjs'
import { route } from './plugin/router.mjs'
import { runSearch } from './plugin/search.mjs'
import { createSearch } from './plugin/search-ui.js'
import { pairKey } from './plugin/recordings.mjs'

const temp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sora-release-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}
function fixture(t) {
  const base = temp(t)
  function host(name) {
    const dir = path.join(base, name)
    const plugin = path.join(dir, 'plugins', 'musicbridge')
    fs.cpSync(fileURLToPath(new URL('./plugin', import.meta.url)), plugin, { recursive: true })
    const files = path.join(dir, 'plugin-data', 'musicbridge', 'files', 'sora')
    const local = path.join(files, 'local.json')
    const storage = path.join(dir, 'plugin-data', 'qqmusic', 'storage.json')
    function save(f, data) {
      fs.mkdirSync(path.dirname(f), { recursive: true })
      fs.writeFileSync(f, JSON.stringify(data))
    }
    function call(op, args = {}, settings = {}) {
      const r = spawnSync(process.execPath, [path.join(plugin, 'helper.mjs')], {
        input: JSON.stringify({ op, args, settings }),
        encoding: 'utf8',
        timeout: 5000,
        env: { ...process.env, HOME: base, USERPROFILE: base, XDG_DATA_HOME: base, APPDATA: base },
      })
      assert.equal(r.status, 0)
      const out = JSON.parse(r.stdout)
      if (out.error) throw Error(out.error)
      return out.value
    }
    return {
      save,
      local,
      storage,
      files,
      call,
      read: () => call('snapshot', { cachedOnly: true }).lists,
    }
  }
  return { old: host('YesPlayMusic'), go: host('YesPlayMusic-go') }
}
const song = (id, name) => ({ id, name, artist: 'Artist', ids: {}, seconds: 215, album: 'Example' })
const list = (name, tracks = []) => [{ id: 'p', name, tracks }]
test('3.2 fresh install, two roots, explicit non-destructive migration and stale preview', (t) => {
  const { old, go } = fixture(t)
  go.save(go.local, list('Current', [song('1', 'new')]))
  assert.equal(go.read()[0].name, 'Current')
  old.save(old.local, list('Legacy', [song('1', 'old'), song('2', 'second')]))
  const oldBytes = fs.readFileSync(old.local)
  assert.equal(old.read()[0].name, 'Legacy')
  assert.equal(go.read()[0].name, 'Current')
  const a = go.call('migrate')
  assert.equal(a.added, 1)
  assert.equal(a.conflicts, 1)
  go.save(go.local, list('Edited', [song('1', 'new')]))
  assert.throws(() => go.call('migrate', { token: a.token }), /变化/)
  const before = fs.readFileSync(go.local)
  const preview = go.call('migrate')
  go.call('migrate', { token: preview.token })
  assert.deepEqual(
    JSON.parse(fs.readFileSync(go.local)),
    list('Edited', [song('1', 'new'), song('2', 'second')]),
  )
  assert.equal(go.call('migrate').added, 0)
  assert.deepEqual(fs.readFileSync(old.local), oldBytes)
  assert.deepEqual(
    fs.readFileSync(
      path.join(
        go.files,
        fs.readdirSync(go.files).find((v) => v.startsWith('before-import')),
      ),
    ),
    before,
  )
})
test('no cross-account fallback, optional read-only link retires on new login or logout', (t) => {
  const { old, go } = fixture(t)
  const opts = { qqmusic: true }
  const account = (id) => ({ account: { id }, session: { musickey: 'SYNTHETIC-ONLY' } })
  const check = () => go.call('test', {}, opts)
  old.save(old.storage, account('first'))
  go.save(go.storage, { sessionEpoch: 7 })
  const a = fs.readFileSync(old.storage),
    b = fs.readFileSync(go.storage)
  assert.match(check(), /未检测到/)
  assert.throws(() => go.call('legacyQQ', { enable: true }, {}))
  go.call('legacyQQ', { enable: true }, opts)
  assert.match(check(), /旧版 QQ/)
  assert.doesNotMatch(JSON.stringify(go.call('snapshot', { cachedOnly: true }, opts)), /SYNTHETIC/)
  assert.doesNotMatch(
    fs.readFileSync(path.join(go.files, 'legacy-qq.json'), 'utf8'),
    /SYNTHETIC|first/,
  )
  assert.deepEqual(fs.readFileSync(old.storage), a)
  assert.deepEqual(fs.readFileSync(go.storage), b)
  go.save(go.storage, { sessionEpoch: 8 })
  assert.match(check(), /未检测到/)
  go.call('legacyQQ', { enable: true }, opts)
  old.save(old.storage, account('other'))
  assert.match(check(), /未检测到/)
  go.call('legacyQQ', { enable: true }, opts)
  go.save(go.storage, account('current'))
  assert.doesNotMatch(check(), /旧版 QQ/)
  go.save(go.storage, { sessionEpoch: 8 })
  assert.match(check(), /未检测到/)
})
test('cache persists across helpers, expires, separates IDs and respects explicit retry', async (t) => {
  let now = Date.now(),
    calls = 0,
    block = true
  const folder = temp(t)
  const cache = () => failureCache({}, { folder, now: () => now })
  const row = { ids: { qqmusic: 'q1', netease: 'n' } }
  const backend = {
    stream(s) {
      if (s === 'qqmusic') {
        calls++
        if (block) throw Object.assign(Error('会员'), { code: 'unavailable' })
      }
      return { url: s }
    },
    check() {},
  }
  const play = (forced) => route(row, { ...backend, failures: cache(), forced })
  assert.equal((await play()).source, 'netease')
  assert.equal((await play()).attempts[0].cached, true)
  assert.equal(calls, 1)
  row.ids.qqmusic = 'q2'
  await play()
  assert.equal(calls, 2)
  now += 180001
  await play()
  assert.equal(calls, 3)
  block = false
  assert.equal((await play(true)).source, 'qqmusic')
  assert.equal((await play()).source, 'qqmusic')
  const f = cache()
  f.set('qqmusic', null, { name: 'Demo' }, 'no-match')
  assert.ok(f.get('qqmusic', null, { name: 'Demo' }))
  assert.ok(!f.get('qqmusic', null, { name: 'Other' }))
  now += 60001
  assert.ok(!f.get('qqmusic', null, { name: 'Demo' }))
  for (const error of ['timeout', 'signIn', 'network', 'failed', 'provider_2001']) {
    f.set('netease', 'n', row, error)
    assert.equal(f.get('netease', 'n', row), null)
  }
  f.set('ytmusic', 'y', row, 'no-match')
  assert.equal(f.get('ytmusic', 'y', row), null)
})
const mock = (i, name = 'Demo', seconds = 214) => ({
  id: String(i),
  name,
  duration: 1000 * seconds,
  artists: [{ name: 'Artist' }],
  album: { name: 'Album ' + i },
})
test('only compatible reissues collapse, independent routing and explicit split are preserved', async () => {
  const fetcher = async (s) => ({
    tracks:
      s === 'netease'
        ? [mock(1), mock(2), mock(3, 'Demo (Live)'), mock(4, 'Demo', 110), mock(5, 'Demo', 216.1)]
        : [],
  })
  const run = (settings = {}, rules = {}) =>
    runSearch({ query: 'Demo', rules }, settings, fetcher, () => [])
  const r = await run()
  assert.equal(r.rows.length, 4)
  const group = r.rows.find((g) => g.editions?.length)
  assert.equal(group.parts.length, 1)
  assert.equal(group.editions[0].parts.length, 1)
  assert.notEqual(group.ids.netease, group.editions[0].ids.netease)
  assert.equal((await run({ expandEditions: true })).rows.length, 5)
  assert.equal((await run({}, { [pairKey('netease:1', 'netease:2')]: 'split' })).rows.length, 5)
  globalThis.host = {
    storage: new Map(),
    files: { readText: () => null, write() {} },
    ui: { toast() {} },
  }
  const ui = createSearch(
    async () => r,
    {},
    (x) => x,
    () => ({}),
  )
  await ui.search('Demo', 0)
  assert.ok(ui.menu(group.id).some((m) => m.id === 'editions'))
  const action = await ui.act('editions', group.id)
  assert.deepEqual(action.open, { kind: 'playlist', id: 'editions-' + group.id })
  assert.ok(ui.get(group.editions[0].id))
})
test('later pages extend an existing edition group without repeating its visible row', async () => {
  const fetcher = async (s, q, offset) =>
    s === 'qqmusic'
      ? { tracks: [] }
      : {
          tracks: offset
            ? [mock(99), mock(100, 'New')]
            : [mock(1), ...Array.from({ length: 29 }, (_, i) => mock(10 + i, 'Other ' + i))],
          more: !offset,
        }
  const run = (offset, state) => runSearch({ query: 'Demo', offset, state }, {}, fetcher, () => [])
  const first = await run(0)
  const second = await run(30, JSON.parse(JSON.stringify(first.state)))
  assert.deepEqual(
    second.rows.map((r) => r.name),
    ['New'],
  )
  assert.equal(second.shown[0].id, first.rows[0].id)
  assert.equal(second.shown[0].editions[0].ids.netease, '99')
})

test('invalid QQ login is reported without deleting or replacing session data', (t) => {
  const { go } = fixture(t)
  const state = { account: { id: 'test' }, session: { musickey: 'SYNTHETIC-ONLY' } }
  go.save(go.storage, state)
  const plugin = path.resolve(go.files, '../../../../plugins/musicbridge/helper.mjs')
  const check = (code) => {
    const stub =
      'globalThis.fetch=async()=>new Response(JSON.stringify({req_0:{code:' +
      code +
      ',data:{info:{nick:"test"}}}}))'
    const r = spawnSync(
      process.execPath,
      ['--import', 'data:text/javascript,' + encodeURIComponent(stub), plugin],
      {
        input: JSON.stringify({ op: 'test', args: { verify: true }, settings: { qqmusic: true } }),
        encoding: 'utf8',
        timeout: 5000,
      },
    )
    assert.equal(r.status, 0)
    return JSON.parse(r.stdout).value
  }
  assert.match(check(1000), /登录失效/)
  assert.match(check(0), /已检测到登录/)
  assert.deepEqual(JSON.parse(fs.readFileSync(go.storage)), state)
})

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { route, order, match } from './plugin/router.mjs'
import { playlist as qqPlaylist } from './plugin/providers/qqmusic/models.js'
import { assemble, parseFile, parseLink } from './plugin/library.mjs'
const song = (name, ids = {}, seconds = 195) => ({
  name,
  artist: 'Artist A / Artist B',
  ids,
  seconds,
})
const plugin = fileURLToPath(new URL('./plugin/', import.meta.url))

test('CSV quoting, TXT and JSON imports, malformed inputs', () => {
  const csv = '\ufeffTitle,Artist,Album,VideoId\r\n"Demo, ""Live""",Singer,"A\nB",abcdefghijk\r\n'
  const [t] = parseFile(csv, '.csv')
  assert.equal(t.name, 'Demo, "Live"')
  assert.equal(t.album, 'A\nB')
  assert.equal(t.ids.ytmusic, 'abcdefghijk')
  assert.equal(parseFile('Song - demo - Singer', '.txt')[0].name, 'Song - demo')
  assert.equal(parseFile('{"tracks":[{"曲名":"示例","歌手":"甲"}]}', '.json')[0].artist, '甲')
  assert.throws(() => parseFile('Broken line', '.txt'))
  assert.throws(() => parseFile('name,artist\n"demo,artist', '.csv'))
  assert.throws(() => parseFile('[]', '.json'))
})
test('only supported platform playlist links', async () => {
  assert.deepEqual(await parseLink('https://y.qq.com/n/ryqq/playlist/123'), {
    source: 'qqmusic',
    id: '123',
  })
  assert.deepEqual(await parseLink('https://music.163.com/#/playlist?id=456'), {
    source: 'netease',
    id: '456',
  })
  await assert.rejects(parseLink('https://music.163.com.example.org/playlist?id=456'))
  await assert.rejects(parseLink('file:///playlist?id=456'))
})
test('QQ created playlists and likes use camelCase', () => {
  const p = qqPlaylist({ dirName: 'Sample', dirId: 201, tid: 123, songNum: 234 })
  assert.equal(p.name, 'Sample')
  assert.equal(p.trackCount, 234)
  assert.ok(p.fixed)
})
test('preserve order, merge cross-site favorites, keep different versions', () => {
  const a = song('A', { qqmusic: 'Q1' }),
    b = song('B')
  const c = { ...song('A', { netease: '1' }), artist: 'Artist B / Artist A' }
  const cloud = [
    { source: 'qqmusic', key: 'one', likes: [a, b], playlists: [] },
    { source: 'netease', key: 'two', likes: [c, song('A', { netease: '2' }, 321)], playlists: [] },
  ]
  const r = assemble([{ id: 'p', name: 'local', tracks: [{ ...a, id: '12' }, b, b] }], cloud)
  assert.equal(Object.keys(r.db).length, 3)
  assert.deepEqual(r.db['12'].ids, { qqmusic: 'Q1', netease: '1' })
  assert.deepEqual(r.lists[0].ids.slice(0, 2), r.lists[1].ids)
  assert.equal(r.lists[0].ids.length, 3)
})
test('priority, unavailable sources, rejected stream, disabled fallback', async () => {
  for (let mask = 0; mask < 8; mask++) {
    const calls = []
    const r = await route(
      { ids: {} },
      {
        find: (s) => s,
        stream: async (s) => {
          calls.push(s)
          if (mask & (1 << order.indexOf(s))) return { url: s }
          throw Error('unavailable')
        },
        check: async () => {},
      },
    )
    const expected = order.find((s, i) => mask & (1 << i))
    assert.equal(r.source, expected)
    assert.deepEqual(calls, order.slice(0, expected ? order.indexOf(expected) + 1 : 3))
  }
  const r = await route(
    { ids: {} },
    {
      find: (s) => s,
      stream: (s) => ({ url: s }),
      check: (s) => {
        if (s === 'qqmusic') throw Error()
      },
    },
  )
  assert.equal(r.learned.netease, 'netease')
  const off = await route({ ids: {} }, { enabled: (s) => s !== 'ytmusic', find: () => null })
  assert.equal(off.attempts.length, 2)
  assert.ok(!match(song('Demo'), [{ name: 'Demo (Live)', artists: [{ name: 'Artist A' }] }]))
})
function isolated(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sora-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const env = { ...process.env, HOME: dir, USERPROFILE: dir, APPDATA: dir, XDG_DATA_HOME: dir }
  const data = path.join(
    dir,
    process.platform === 'darwin' ? 'Library/Application Support' : '',
    'YesPlayMusic',
    'plugin-data',
  )
  function invoke(op, args = {}, settings = {}) {
    const r = spawnSync(
      process.execPath,
      [
        '--import',
        'data:text/javascript,globalThis.fetch%3Dasync()%3D%3E%7Bthrow%20Error(%22offline%22)%7D',
        path.join(plugin, 'helper.mjs'),
      ],
      { input: JSON.stringify({ op, args, settings }), encoding: 'utf8', env, timeout: 5000 },
    )
    assert.equal(r.status, 0)
    const res = JSON.parse(r.stdout)
    if (res.error) throw Error(res.error)
    return res.value
  }
  return { dir, data, invoke }
}
test('fresh install, repeated import, local edits, cloud write rejection', (t) => {
  const { dir, invoke } = isolated(t)
  assert.equal(invoke('snapshot').lists.length, 0)
  const input = path.join(dir, 'demo.txt')
  writeFileSync(input, 'Demo - Singer\nDemo - Singer\n')
  invoke('import', { input })
  invoke('import', { input })
  const value = invoke('snapshot')
  assert.equal(value.lists.length, 1)
  assert.equal(value.lists[0].ids.length, 1)
  const id = invoke('edit', { action: 'create', name: 'new' })
  const tracks = Object.values(value.db)
  for (let i = 0; i < 2; i++) invoke('edit', { action: 'add', id, tracks })
  invoke('edit', { action: 'rename', id, name: 'edited' })
  const added = invoke('snapshot').lists[1]
  assert.equal(added.name, 'edited')
  assert.equal(added.ids.length, 1)
  invoke('edit', { action: 'drop', id, trackIds: added.ids })
  assert.equal(invoke('snapshot').lists[1].ids.length, 0)
  invoke('edit', { action: 'remove', id })
  assert.throws(() => invoke('edit', { action: 'remove', id: 'all-liked' }))
  assert.equal(invoke('snapshot').lists.length, 1)
})
test('source consent, switch, logout and same-account offline fallback', async (t) => {
  const { data, invoke } = isolated(t)
  const dir = path.join(data, 'qqmusic')
  const files = path.join(data, 'musicbridge/files/sora')
  for (const p of [dir, files]) mkdirSync(p, { recursive: true })
  const { createHash } = await import('node:crypto')
  const key = 'qqmusic-' + createHash('sha256').update('fixture-a').digest('hex').slice(0, 20)
  const file = path.join(dir, 'storage.json')
  const mock = (id) =>
    writeFileSync(file, JSON.stringify({ account: { id }, session: { musickey: 'fake' } }))
  const settings = { qqmusic: true }
  mock('fixture-a')
  writeFileSync(
    path.join(files, key + '.json'),
    JSON.stringify({ key, source: 'qqmusic', at: 0, likes: [song('Demo')], playlists: [] }),
  )
  assert.equal(invoke('snapshot').lists.length, 0)
  assert.equal(invoke('snapshot', { cachedOnly: true }, settings).lists[0].ids.length, 1)
  const stale = invoke('snapshot', { force: true }, settings)
  assert.match(stale.notices[0], /保留缓存/)
  assert.equal(stale.lists[0].ids.length, 1)
  assert.ok(!JSON.stringify(stale).includes('fake'))
  mock('fixture-b')
  assert.equal(invoke('snapshot', { cachedOnly: true }, settings).lists.length, 0)
  writeFileSync(file, '{}')
  assert.equal(invoke('snapshot', {}, settings).lists.length, 0)
  assert.equal(readFileSync(file, 'utf8'), '{}')
})

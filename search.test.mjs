import test from 'node:test'
import assert from 'node:assert/strict'
import {
  asPart,
  review,
  uniqueGroups,
  match,
  materialize,
  pairKey,
  versions,
} from './plugin/recordings.mjs'
import { runSearch } from './plugin/search.mjs'
import { createSearch } from './plugin/search-ui.js'

const a = (key, patch = {}) => ({
  name: 'Sample',
  artist: 'A / B',
  seconds: 200,
  album: 'Record',
  key,
  ...patch,
})
const q = a('qqmusic:q'),
  n = a('netease:1')
const row = (...ps) => ({ parts: ps })
const remote = (id, name = 'Sample', patch = {}) => ({
  id: String(id),
  name,
  artists: [{ name: 'A' }, { name: 'B' }],
  album: { name: 'Record' },
  duration: 200000,
  ...patch,
})
const empty = () => []
test('complete artist set, duration boundary, version conflicts and non-transitive matching', () => {
  assert.equal(review(q, { ...n, artist: 'b / A', seconds: 202, album: 'Reissue' }), 'same')
  for (const patch of [
    { artist: 'A' },
    { artist: 'Other' },
    { artist: '未知艺人' },
    { seconds: 0 },
    { seconds: 202.001 },
    { album: '0.8X' },
    { name: 'Sample (Live)' },
    { subtitle: '翻唱' },
    { album: '八音盒版' },
    { subtitle: '伴奏' },
    { album: '钢琴版' },
    { album: 'Remastered' },
  ]) {
    assert.notEqual(review(q, { ...n, ...patch }), 'same')
  }
  assert.equal(versions('合集 0.8X'), 'speed0.8')
  assert.notEqual(
    review({ ...q, subtitle: 'Live' }, { ...n, subtitle: 'Live', album: 'Other' }),
    'same',
  )
  const third = a('netease:2', { seconds: 203, album: 'Other' })
  const mid = a('qqmusic:q', { seconds: 201 })
  for (const rows of [
    [n, mid, third],
    [third, mid, n],
  ]) {
    const groups = uniqueGroups(rows.map((p) => row(p)))
    assert.equal(groups.length, 2)
    assert.deepEqual(
      groups
        .find((g) => g.parts.length === 2)
        .parts.map((p) => p.key)
        .sort(),
      ['netease:1', 'qqmusic:q'],
    )
  }
  const ambiguous = uniqueGroups([row(q), row(n), row({ ...n, key: 'netease:3' })])
  assert.equal(ambiguous.length, 3)
})
test('old video bindings, distinct videos and aliases', () => {
  const local = {
    id: '12',
    name: q.name,
    artist: q.artist,
    album: q.album,
    seconds: 200,
    ids: { netease: '1', ytmusic: 'example' },
  }
  assert.equal(uniqueGroups([local, row(q)]).length, 1)
  assert.equal(uniqueGroups([row(n), row(a('ytmusic:x'))]).length, 2)
  assert.equal(uniqueGroups([row(n), row(a('ytmusic:x', { topic: true }))]).length, 1)
  const out = uniqueGroups([local, row({ ...n, name: 'Other spellings' })])
  assert.equal(out[0].id, '12')
  assert.equal(out.length, 1)
})
test('stream fallback rejects partial artists, blocked pairs, missing data and ambiguous versions', () => {
  const r = materialize(row(q))
  const hits = [remote(1), remote(2)]
  assert.equal(match(r, hits, 'netease'), undefined)
  assert.equal(match(r, hits.slice(0, 1), 'netease')?.id, '1')
  assert.equal(
    match(r, hits.slice(0, 1), 'netease', { [pairKey(q.key, n.key)]: 'split' }),
    undefined,
  )
  for (const patch of [
    { artists: [{ name: 'A' }] },
    { duration: 0 },
    { duration: 204000 },
    { subtitle: 'Live' },
  ]) {
    assert.equal(match(r, [remote(1, 'Sample', patch)], 'netease'), undefined)
  }
  assert.equal(
    match({ ...r, ids: {}, parts: undefined, seconds: 0 }, [remote(1)], 'netease')?.id,
    '1',
  )
})
test('local mode folds traditional characters, never calls providers, video search explicit only', async () => {
  let seen = 0
  const load = async (s) => {
    seen++
    assert.equal(s, 'ytmusic')
    return { tracks: [remote(1)] }
  }
  const local = () => [{ id: '12', ids: {}, name: '音乐', artist: '李', seconds: 120, local: true }]
  const r = await runSearch({ query: '音樂' }, { onlyLocal: true }, load, local)
  assert.equal(r.rows[0].id, '12')
  await runSearch({ query: 'yt:Hello' }, { onlyLocal: true, youtube: true }, load, local)
  assert.equal(seen, 0)
  await runSearch({ query: 'yt:Hello' }, { youtube: true }, load, local)
  assert.equal(seen, 1)
})
test('a failed platform cannot remove results from another', async () => {
  const r = await runSearch(
    { query: 'Sample' },
    {},
    async (s) => {
      if (s === 'qqmusic') throw Error('private details')
      return { tracks: [remote(1)] }
    },
    empty,
  )
  assert.equal(r.rows.length, 1)
  assert.equal(r.warnings.length, 1)
  assert.ok(!JSON.stringify(r).includes('private details'))
})
test('independent 30/50 cursors and delayed matching across pages', async () => {
  const seen = []
  async function load(s, query, cursor) {
    seen.push([s, cursor])
    const page = s === 'qqmusic' ? 30 : 50
    const tracks = Array.from({ length: page }, (_, i) =>
      remote(cursor + i + 1, s + ' ' + (cursor + i)),
    )
    if ((s === 'qqmusic' && cursor === 0) || (s === 'netease' && cursor === 50))
      tracks[0] = remote(cursor + 1, 'Sample')
    return { tracks, more: !cursor }
  }
  let state,
    all = []
  for (let offset = 0; offset < 120; offset += 30) {
    const r = await runSearch({ query: 'Sample', offset, state }, {}, load, empty)
    state = JSON.parse(JSON.stringify(r.state))
    all.push(...r.rows.map((t) => t.id))
  }
  assert.deepEqual(seen, [
    ['qqmusic', 0],
    ['netease', 0],
    ['qqmusic', 30],
    ['netease', 50],
  ])
  assert.equal(new Set(all).size, 120)
  assert.equal(state.emitted[0].parts.length, 2)
  const repeat = await runSearch({ query: 'Sample', offset: 0, state }, {}, load, empty)
  assert.deepEqual(
    repeat.rows.map((t) => t.id),
    all.slice(0, 30),
  )
})
test('manual split, re-search, undo, explicit join, one-shot selection and restart', async () => {
  const files = new Map(),
    cache = []
  globalThis.host = {
    storage: new Map(),
    files: { write: (f, v) => files.set(f, v), readText: (f) => files.get(f) },
    cache: { invalidate: (k) => cache.push(k) },
    ui: { toast() {}, dialog: async () => true },
  }
  host.storage.remove = host.storage.delete.bind(host.storage)
  let partial = false
  const opts = {}
  const rpc = (_, args) =>
    runSearch(
      args,
      opts,
      async (s) => ({
        tracks: [
          s === 'netease'
            ? remote(1, 'Sample', partial ? { artists: [{ name: 'A' }] } : {})
            : remote('q'),
        ],
      }),
      empty,
    )
  const build = () =>
    createSearch(
      rpc,
      {},
      (x) => x,
      () => opts,
    )
  let ui = build()
  const search = async () => (await ui.search('Sample', 0)).tracks
  let [r] = await search()
  assert.equal(r.parts.length, 2)
  await ui.act('only:1', r.id)
  assert.equal(ui.take(r.id).key, r.parts[1].key)
  assert.equal(ui.take(r.id), undefined)
  assert.ok(cache.includes('stream/' + r.id))
  const scope = (await rpc('search', { query: 'Sample' })).scope
  ui = build()
  ui.change(scope)
  assert.equal(ui.get(r.id).parts.length, 2)
  await ui.act('split:1', r.id)
  const split = await search()
  assert.equal(split.length, 2)
  await ui.act('undo', r.id)
  assert.equal((await search()).length, 1)
  partial = true
  ui.invalidate()
  const two = await search()
  assert.equal(two.length, 2)
  const menu = ui.menu(two[0].id).find((m) => m.id === 'join:' + two[1].id)
  assert.ok(menu)
  await ui.act(menu.id, two[0].id)
  assert.equal((await search()).length, 1)
  ui = build()
  ui.change(scope)
  assert.equal((await search()).length, 1)
  await ui.act('undo', two[0].id)
  assert.equal((await search()).length, 2)
  ui.change('another')
  assert.equal(ui.get(r.id), undefined)
})

import { api, fail, id, hasSession, requireAccount } from './client.js'
import * as model from './models.js'
import { t } from './i18n.js'

const PAGE = 50

const offsetOf = (value) => Math.max(0, Math.floor(Number(value) || 0))
const currentId = () => host.storage.get('account')?.id || ''

export async function search({ query = '', kind = 'tracks', offset = 0 }) {
  if (!query.trim()) return { [kind]: [], more: false }
  const types = { tracks: 1, albums: 10, artists: 100, playlists: 1000 }
  const names = { tracks: 'songs', albums: 'albums', artists: 'artists', playlists: 'playlists' }
  const counts = {
    tracks: 'songCount',
    albums: 'albumCount',
    artists: 'artistCount',
    playlists: 'playlistCount',
  }
  const mappers = {
    tracks: model.track,
    albums: model.album,
    artists: model.artist,
    playlists: (x) => model.playlist(x, currentId()),
  }
  if (!types[kind]) fail('unsupported', '不支持这种搜索类型')
  const start = offsetOf(offset)
  const j = await api('/api/cloudsearch/pc', {
    s: query.trim(),
    type: types[kind],
    limit: PAGE,
    offset: start,
    total: true,
  })
  const r = j.result || {}
  const items = r[names[kind]] || []
  // 不把 Array.map 的序号误传成 track 的 privilege 参数。
  const mapped = items.map((x) => mappers[kind](x))
  const total = r[counts[kind]]
  return {
    [kind]: mapped,
    more: typeof total === 'number' ? start + items.length < total : Boolean(r.hasMore),
    ...(typeof total === 'number' ? { total } : {}),
  }
}

export async function stream({ id: value, quality = 'high' }) {
  const levels = { hires: 'hires', lossless: 'lossless', high: 'exhigh', standard: 'standard' }
  const order = Object.keys(levels)
  const setting = typeof host.setting === 'function' ? host.setting('quality') : ''
  // 插件设置优先于宿主的默认档位；空设置保留原来的跟随行为。
  const selected = order.includes(setting) ? setting : order.includes(quality) ? quality : 'high'
  const songId = id(value)
  for (const candidate of order.slice(order.indexOf(selected))) {
    const level = levels[candidate]
    const j = await api('/api/song/enhance/player/url/v1', {
      ids: JSON.stringify([songId]),
      level,
      encodeType: 'flac',
    })
    const s = j.data?.[0]
    // 无完整音频时只向下尝试；登录失效、网络和验证错误由 api 原样报告。
    if (!s?.url || (s.freeTrialInfo && s.freeTrialInfo !== 'null')) continue
    if (!/^https?:\/\//i.test(s.url)) fail('unavailable', '网易云未返回有效的音频地址')
    return {
      url: s.url.replace(/^http:\/\//i, 'https://'),
      type: s.type || 'mp3',
      quality: s.level || level,
      bitRate: s.br || 0,
      size: s.size || 0,
    }
  }
  fail(
    'unavailable',
    hasSession()
      ? '此歌曲需要会员、单独购买，或当前地区无版权；不会以试听片段代替完整歌曲'
      : '此歌曲需要登录或相应会员权限，请先扫码登录网易云音乐',
  )
}

async function details(ids) {
  if (!ids.length) return []
  const result = []
  for (let i = 0; i < ids.length; i += 500) {
    const batch = ids.slice(i, i + 500).map(id)
    const j = await api('/api/v3/song/detail', {
      c: JSON.stringify(batch.map((value) => ({ id: value }))),
    })
    const privileges = new Map((j.privileges || []).map((x) => [String(x.id), x]))
    const songs = new Map(
      (j.songs || []).map((x) => [String(x.id), model.track(x, privileges.get(String(x.id)))]),
    )
    for (const value of batch) {
      result.push(songs.get(value) || { id: value, name: t('歌曲暂不可用'), unavailable: true })
    }
  }
  return result
}

export async function playlists() {
  const user = requireAccount()

  const result = []
  // API 最多 1000 条一页；按 more 取完，不能静默丢失后面的歌单。
  for (let offset = 0; offset < 10000; offset += 1000) {
    const j = await api('/api/user/playlist', {
      uid: user.id,
      limit: 1000,
      offset,
      includeVideo: false,
    })
    const items = j.playlist || []
    for (const x of items) {
      const mapped = model.playlist(x, user.id)
      result.push(mapped)
    }
    if (!j.more || !items.length) return result
  }
  fail('unsupported', '账号歌单数量超过插件当前支持范围')
}

// Keep the provider's membership order. Only fetch metadata for new IDs.
export async function playlist({ id: value, known = [] }) {
  const j = await api('/api/v6/playlist/detail', { id: id(value), n: 0, s: 0 })
  const p = j.playlist
  if (!p || !Array.isArray(p.trackIds) || (p.trackCount && p.trackIds.length < p.trackCount))
    fail('failed', '歌单数据不完整')
  const ids = p.trackIds.map((x) => String(x.id))
  const cache = new Map(known.filter((x) => x.name && !x.unavailable).map((x) => [x.id, x]))
  for (const v of p.tracks || []) cache.set(String(v.id), model.track(v))
  const missing = ids.filter((i) => !cache.has(i))
  for (const v of await details(missing)) cache.set(v.id, v)
  return {
    ...model.playlist(p, currentId()),
    tracks: ids.map((i) => cache.get(i)),
    trackCount: ids.length,
  }
}
export async function likes({ known = [], directory }) {
  const user = requireAccount()
  const list = (directory || (await playlists())).find((p) => p.fixed)
  if (list) return (await playlist({ id: list.id, known })).tracks
  const j = await api('/api/song/like/get', { uid: user.id })
  if (!Array.isArray(j.ids)) fail('failed', '喜欢列表暂不可用')
  return details(j.ids)
}

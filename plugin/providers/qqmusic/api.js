import { cgi, fail, guid, requireAccount, resourceId, session } from './client.js'
import { t } from './i18n.js'
import * as model from './models.js'

const PAGE = 30
const offsetOf = (value) => Math.max(0, Math.floor(Number(value) || 0))
const numeric = (value) => {
  const id = resourceId(value)
  if (!/^\d+$/.test(id) || !Number.isSafeInteger(Number(id)))
    fail('unavailable', '无效的 QQ 音乐资源编号')
  return Number(id)
}
const encryptedUin = () => {
  requireAccount()
  const id = session().encryptUin
  if (!id) fail('signIn', '登录缺少音乐库授权信息，请重新使用 QQ 音乐 App 扫码')
  return id
}

export async function search({ query = '', kind = 'tracks', offset = 0 }) {
  const types = { tracks: 0, artists: 1, albums: 2, playlists: 3 }
  if (!(kind in types)) fail('unsupported', '不支持这种搜索类型')
  if (!query.trim()) return { [kind]: [], more: false }
  const start = offsetOf(offset)
  const data = await cgi(
    'music.search.SearchCgiService',
    'DoSearchForQQMusicMobile',
    {
      query: query.trim(),
      search_type: types[kind],
      num_per_page: PAGE,
      page_num: Math.floor(start / PAGE) + 1,
      search_id: String(Date.now()) + '0',
      highlight: 0,
    },
    { platform: 'desktop' },
  )
  const body = data.body || data
  const item =
    body[
      { tracks: 'item_song', albums: 'item_album', artists: 'singer', playlists: 'item_songlist' }[
        kind
      ]
    ]
  const items = model.list(
    item?.items ||
      item ||
      body[{ tracks: 'song', albums: 'album', artists: 'singer', playlists: 'songlist' }[kind]]
        ?.list,
  )
  const map = {
    tracks: model.track,
    albums: model.album,
    artists: model.artist,
    playlists: model.playlist,
  }[kind]
  const total = Number(data.meta?.sum ?? data.meta?.estimate_sum ?? items.length)
  return {
    [kind]: items.map((x) => map(x)),
    total,
    more: start + items.length < total && items.length > 0,
  }
}

async function songDetail(id) {
  id = resourceId(id)
  const existing = model.songCache.get(id)
  if (existing?.file?.media_mid) return existing
  const j = await cgi(
    'music.pf_song_detail_svr',
    'get_song_detail_yqq',
    /^\d+$/.test(id) ? { song_id: numeric(id) } : { song_mid: id },
  )
  const song = j.track_info
  if (!song) fail('unavailable', '歌曲暂不可用')
  model.track(song)
  return song
}

export async function stream({ id, quality = 'high' }) {
  const choices = ['standard', 'high', 'lossless']
  const setting = typeof host.setting === 'function' ? host.setting('quality') : ''
  // 插件选择可以高于宿主默认的 high，不采用“音质上限”的限制方式。
  quality = choices.includes(setting) ? setting : choices.includes(quality) ? quality : 'high'
  const song = await songDetail(id)
  const mid = resourceId(song.mid || id),
    media = song.file?.media_mid
  const formats =
    quality === 'lossless'
      ? [
          ['F000', '.flac', 'lossless', 0],
          ['M800', '.mp3', 'high', 320000],
          ['M500', '.mp3', 'standard', 128000],
        ]
      : quality === 'standard'
        ? [['M500', '.mp3', 'standard', 128000]]
        : [
            ['M800', '.mp3', 'high', 320000],
            ['M500', '.mp3', 'standard', 128000],
          ]
  const names = formats.map(
    ([prefix, ext]) => `${prefix}${media ? resourceId(media) : mid + mid}${ext}`,
  )
  const data = await cgi('music.vkey.GetVkey', 'UrlGetVkey', {
    filename: names,
    guid: guid(),
    songmid: names.map(() => mid),
    songtype: names.map(() => song.type || 0),
    uin: session().uin || '0',
    loginflag: session().musickey ? 1 : 0,
    platform: '20',
    ctx: 0,
  })
  let unsupportedAddress = false
  // 服务端返回顺序不保证音质排序，按请求的优先级选择完整音频。
  const ordered = names.flatMap((name) =>
    model.list(data.midurlinfo).filter((item) => item.filename === name),
  )
  for (const item of ordered) {
    const pos = names.indexOf(item.filename)
    if (
      pos < 0 ||
      !item.purl ||
      Number(item.result || 0) !== 0 ||
      item.isTry ||
      item.is_try ||
      item.trial ||
      /(?:^|\/)RS02|(?:^|[?&])(?:fromtag=preview|trial=1)/i.test(item.purl)
    )
      continue
    unsupportedAddress = true
    const bases = model.list(data.sip).filter((x) => /^https?:\/\//.test(x))
    if (!bases.length) bases.push('https://isure.stream.qqmusic.qq.com/')
    for (const base of bases) {
      let url
      try {
        url = new URL(item.purl, base.replace(/^http:/, 'https:'))
      } catch (_) {
        continue
      }
      // aqqmusic 是官方返回的独立 CDN 名称，并非 qqmusic.tc.qq.com 的子域名。
      const official =
        url.hostname === 'aqqmusic.tc.qq.com' ||
        url.hostname.endsWith('.qqmusic.qq.com') ||
        url.hostname.endsWith('.qqmusic.tc.qq.com')
      if (
        url.protocol !== 'https:' ||
        !official ||
        url.username ||
        url.password ||
        (url.port && url.port !== '443')
      )
        continue
      if (url.pathname.split('/').pop() !== names[pos]) continue
      return {
        url: url.href,
        type: formats[pos][1].slice(1),
        quality: formats[pos][2],
        bitRate: formats[pos][3],
      }
    }
  }
  if (unsupportedAddress) fail('failed', 'QQ音乐返回了暂不支持的音频地址，请更新插件或稍后重试')
  fail(
    'unavailable',
    session().musickey
      ? '此歌曲需要会员、单独购买，或当前地区无版权；不会以试听片段代替完整歌曲'
      : '此歌曲需要登录或相应会员权限，请先扫码登录QQ音乐',
  )
}

async function allPages(fetch, field, totalField) {
  const result = []
  for (let page = 0; page < 100; page++) {
    const data = await fetch(result.length)
    const rows = model.list(field(data))
    result.push(...rows)
    const total = Number(totalField(data))
    if (!rows.length && result.length < total) fail('failed', '返回的歌曲列表不完整')
    if (!rows.length || (Number.isFinite(total) && result.length >= total)) return result
  }
  fail('unsupported', '该列表过大，暂不支持一次载入，请拆分后再打开')
}

export async function playlist({ id }) {
  const params = { disstid: numeric(id), dirid: 0, tag: 1, userinfo: 1, orderlist: 1 }
  let info
  const rows = await allPages(
    async (begin) => {
      const data = await cgi('music.srfDissInfo.DissInfo', 'CgiGetDiss', {
        ...params,
        song_begin: begin,
        song_num: 300,
        onlysonglist: begin ? 1 : 0,
      })
      const page = data.cdlist?.[0] || data
      if (!Array.isArray(page.songlist)) fail('failed', '歌单暂不可用')
      info ||= page
      return page
    },
    (j) => j.songlist,
    (j) => j.total_song_num ?? j.songnum,
  )
  return {
    ...model.playlist({ ...info, ...info?.dirinfo, id }),
    tracks: rows.map(model.track),
    trackCount: rows.length,
  }
}

export async function playlists() {
  const user = requireAccount()
  const created = await cgi('music.musicasset.PlaylistBaseRead', 'GetPlaylistByUin', {
    uin: user.id,
  })
  const result = model.list(created.v_playlist).map((x) => model.playlist(x, true))
  if (session().encryptUin) {
    const saved = await allPages(
      (offset) =>
        cgi('music.musicasset.PlaylistFavRead', 'CgiGetPlaylistFavInfo', {
          uin: encryptedUin(),
          offset,
          size: 100,
        }),
      (j) => j.v_list,
      (j) => j.total,
    )
    const ids = new Set(result.map((x) => x.id))
    for (const item of saved) {
      const p = model.playlist({ ...item, saved: true })
      if (!ids.has(p.id)) {
        result.push(p)
        ids.add(p.id)
      }
    }
  }
  return result
}

export async function likes() {
  const base = {
    disstid: 0,
    dirid: 201,
    enc_host_uin: encryptedUin(),
    tag: 1,
    userinfo: 1,
    orderlist: 1,
  }
  const rows = await allPages(
    async (begin) => {
      const result = await cgi('music.srfDissInfo.DissInfo', 'CgiGetDiss', {
        ...base,
        song_begin: begin,
        song_num: 300,
        onlysonglist: begin ? 1 : 0,
      })
      const page = result.cdlist?.[0] || result
      if (!Array.isArray(page.songlist)) fail('failed', '喜欢列表暂不可用')
      return page
    },
    (p) => p.songlist,
    (p) => p.total_song_num ?? p.songnum,
  )
  return rows.map(model.track)
}

// Same read-only check as the QQ plugin. No refresh, login or session mutation.
export async function loginStatus() {
  requireAccount()
  const data = await cgi(
    'music.UserInfo.userInfoServer',
    'GetLoginUserInfo',
    {},
    { platform: 'android' },
  )
  const info = data.info || data.userInfo || data.user
  return !!(info && (info.nick || info.nickname || info.logo || info.uin))
}

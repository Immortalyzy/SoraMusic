import fs from 'node:fs'
import path from 'node:path'
import { dataRoot, legacyRoot, store } from './paths.mjs'
export { dataRoot } from './paths.mjs'
import crypto from 'node:crypto'
import { AsyncLocalStorage } from 'node:async_hooks'
import * as qqmusic from './providers/qqmusic/api.js'
import * as netease from './providers/netease/api.js'
const scope = new AsyncLocalStorage()
const originalFetch = globalThis.fetch
const sites = { qqmusic: 'https://u.y.qq.com', netease: 'https://interfacepc.music.163.com' }
const keys = {
  qqmusic: ['session', 'guid', 'account'],
  netease: ['cookies', 'deviceId', 'account'],
}
const linkFile = path.join(store, 'legacy-qq.json')
function stateAt(root, name) {
  if (!Object.hasOwn(keys, name)) throw Error('unknown source')
  const values = new Map()
  try {
    const raw = JSON.parse(
      fs.readFileSync(path.join(root, 'plugin-data', name, 'storage.json'), 'utf8'),
    )
    for (const k of keys[name]) if (raw[k]) values.set(k, raw[k])
    values.epoch = raw.sessionEpoch || 0
  } catch (e) {
    values.epoch = e.code === 'ENOENT' ? 'missing' : null
  }
  return values
}
export function legacyStatus() {
  return !!legacyRoot && fs.existsSync(linkFile)
}
export function linkLegacyQQ(enabled) {
  if (!legacyRoot) throw Error('当前不是新版目录')
  if (!enabled) {
    fs.rmSync(linkFile, { force: true })
    return '已断开旧版 QQ 登录'
  }
  const current = stateAt(dataRoot, 'qqmusic')
  if (current.epoch === null || current.has('account') || current.has('session'))
    throw Error('请在当前 QQ 插件管理登录')
  const account = fingerprint(stateAt(legacyRoot, 'qqmusic'))
  if (!account) throw Error('旧版 QQ 登录不可用')
  // The opt-in contains an account fingerprint and the current host login generation only.
  fs.mkdirSync(store, { recursive: true, mode: 0o700 })
  fs.writeFileSync(linkFile, JSON.stringify({ account, epoch: current.epoch }), {
    mode: 0o600,
    flag: 'wx',
  })
  return '已只读连接旧版 QQ 登录'
}
function readState(name) {
  const current = stateAt(dataRoot, name)
  if (name !== 'qqmusic' || !legacyStatus()) return current
  try {
    const pin = JSON.parse(fs.readFileSync(linkFile, 'utf8'))
    if (current.epoch === null) return current
    if (current.has('account') || current.has('session') || current.epoch !== pin.epoch) {
      linkLegacyQQ(false)
      return current
    }
    const prior = stateAt(legacyRoot, name)
    if (pin.account && fingerprint(prior) === pin.account) return prior
    linkLegacyQQ(false)
  } catch {}
  return current
}
function fingerprint(values) {
  const id = values.get('account')?.id
  if (!id || !(values.get('session')?.musickey || values.get('cookies')?.MUSIC_U)) return ''
  return crypto.createHash('sha256').update(String(id)).digest('hex').slice(0, 20)
}
export const accountKey = (name) => fingerprint(readState(name))
// Invalidate short-lived failures after a login transition, even for the same account.
export function accountGeneration(name) {
  const state = readState(name)
  return [state.epoch, name === 'qqmusic' && legacyStatus()]
}
const get = () => scope.getStore()
// This adapter only runs in the helper process. Never persist or return account data.
globalThis.host = {
  t: (s) => s,
  setting: () => '',
  storage: {
    get: (k) => get().values.get(k),
    set: (k, v) => get().values.set(k, v),
    remove: (k) => get().values.delete(k),
  },
  crypto: {
    md5: (s) => crypto.createHash('md5').update(s).digest('hex'),
    aesEcbEncrypt: (k, s) => {
      const cipher = crypto.createCipheriv('aes-128-ecb', Buffer.from(k), null)
      return Buffer.concat([cipher.update(s, 'utf8'), cipher.final()]).toString('hex')
    },
  },
}
globalThis.fetch = (url, options = {}) => {
  const ctx = get()
  if (!ctx || new URL(url).origin !== sites[ctx.name]) throw Error('origin')
  return originalFetch(url, { ...options, redirect: 'error', signal: ctx.signal })
}
export function provider(name, operation, arg, timeout = 6500, access = false, expected = '') {
  const api = { qqmusic, netease }[name]
  if (
    !Object.hasOwn(keys, name) ||
    !(
      ['search', 'stream', 'playlist', 'playlists', 'likes'].includes(operation) ||
      (name === 'qqmusic' && operation === 'loginStatus')
    )
  )
    throw Error('operation')
  const values = access ? readState(name) : new Map()
  if (expected && fingerprint(values) !== expected) throw Error('account changed')
  return scope.run({ name, values, signal: AbortSignal.timeout(timeout) }, () =>
    api[operation](arg),
  )
}
export function probeAudio(url, options) {
  return originalFetch(url, options)
}

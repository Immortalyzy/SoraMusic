import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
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
export const dataRoot =
  process.platform === 'darwin'
    ? path.join(os.homedir(), 'Library/Application Support/YesPlayMusic')
    : process.platform === 'win32'
      ? path.join(process.env.APPDATA || os.homedir(), 'YesPlayMusic')
      : path.join(
          process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local/share'),
          'YesPlayMusic',
        )
function readState(name) {
  if (!Object.hasOwn(keys, name)) throw Error('unknown source')
  const values = new Map()
  try {
    const state = JSON.parse(
      fs.readFileSync(path.join(dataRoot, 'plugin-data', name, 'storage.json'), 'utf8'),
    )
    for (const k of keys[name]) if (state[k]) values.set(k, state[k])
  } catch {}
  return values
}
function fingerprint(values) {
  const id = values.get('account')?.id
  if (!id || !(values.get('session')?.musickey || values.get('cookies')?.MUSIC_U)) return ''
  return crypto.createHash('sha256').update(String(id)).digest('hex').slice(0, 20)
}
export const accountKey = (name) => fingerprint(readState(name))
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
    !['search', 'stream', 'playlist', 'playlists', 'likes'].includes(operation)
  )
    throw Error('operation')
  const values = access && operation !== 'search' ? readState(name) : new Map()
  if (expected && fingerprint(values) !== expected) throw Error('account changed')
  return scope.run({ name, values, signal: AbortSignal.timeout(timeout) }, () =>
    api[operation](arg),
  )
}
export function probeAudio(url, options) {
  return originalFetch(url, options)
}

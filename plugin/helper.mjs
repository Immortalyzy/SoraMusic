import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { snapshot, fetchPlaylist, importList, edit } from './library.mjs'
import { migrate, migrationOptions } from './migration.mjs'
import { accountKey, linkLegacyQQ, legacyStatus, provider } from './adapter.mjs'
import { runSearch } from './search.mjs'
import { resolve } from './resolve.mjs'

async function qqWarning(settings) {
  if (settings.qqmusic !== true || !accountKey('qqmusic')) return ''
  try {
    if (await provider('qqmusic', 'loginStatus', {}, 4200, true)) return ''
  } catch (e) {
    if (e.code === 'signIn') return 'QQ 登录失效或受限，请在当前 QQ 插件重新登录'
  }
  return '暂时无法验证 QQ 登录，请稍后重试'
}
async function check(settings, verify) {
  const warning = verify ? await qqWarning(settings) : ''
  const messages = ['Node.js ' + process.version]
  for (const [s, label] of [
    ['qqmusic', 'QQ 音乐'],
    ['netease', '网易云音乐'],
  ]) {
    if (s === 'qqmusic' && warning) {
      messages.push(warning)
      continue
    }
    if (settings[s] === true)
      messages.push(label + (accountKey(s) ? ' 已检测到登录信息' : ' 未检测到登录，请在原插件登录'))
  }
  if (!warning && settings.qqmusic && legacyStatus()) messages.push('正在只读使用旧版 QQ 登录')
  if (settings.youtube === true) {
    try {
      await promisify(execFile)('yt-dlp', ['--ignore-config', '--version'], { timeout: 4500 })
      messages.push('yt-dlp 可用')
    } catch {
      messages.push('未找到可用的 yt-dlp')
    }
  }
  return messages.join(' · ')
}
const send = (value) => process.stdout.write(JSON.stringify(value) + '\n', () => process.exit(0))
const attempts = []
async function run({ op, args = {}, settings = {} }) {
  if (op === 'search') return runSearch(args, settings)
  if (op === 'test') return check(settings, args.verify)
  if (op === 'play') {
    const start = Date.now()
    setTimeout(() => {
      const last = attempts.at(-1)
      if (last)
        last.ms = Math.max(
          0,
          Date.now() - start - attempts.slice(0, -1).reduce((n, a) => n + a.ms, 0),
        )
      send({ value: { attempts } })
    }, 55000).unref()
    return resolve(args, settings, attempts)
  }
  if (op === 'snapshot') {
    const [data, warning] = await Promise.all([
      snapshot(settings, args.force, args.cachedOnly),
      args.force && !args.cachedOnly ? qqWarning(settings) : '',
    ])
    if (warning) data.notices.push(warning)
    return { ...data, migration: migrationOptions(settings) }
  }
  if (op === 'migrate') return migrate(args.token)
  if (op === 'legacyQQ') {
    if (args.enable && settings.qqmusic !== true) throw Error('请先授权复用 QQ 登录')
    return linkLegacyQQ(args.enable === true)
  }
  if (op === 'detail') return fetchPlaylist(settings, args.id, args.force)
  if (op === 'import') return importList(args.input, args.name, settings)
  if (op === 'edit') return edit(args.action, args)
  throw Error('不支持的操作')
}
try {
  let body = ''
  process.stdin.setEncoding('utf8')
  for await (const chunk of process.stdin) body += chunk
  send({ value: await run(JSON.parse(body)) })
} catch (e) {
  const message =
    e.code === 'ENOENT'
      ? '未找到文件或程序'
      : /^[\u4e00-\u9fa5]/.test(e.message) && !e.code
        ? e.message
        : '操作失败，请检查文件、网络和原插件登录状态'
  send({ error: message })
}

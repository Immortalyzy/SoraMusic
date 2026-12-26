export const order = ['qqmusic', 'netease', 'ytmusic']
export { match } from './recordings.mjs'
// Only controlled codes go to disk. Exceptions may contain signed URLs.
function reason(e) {
  if (e?.name === 'TimeoutError' || e?.killed || e?.code === 'ETIMEDOUT') return 'timeout'
  if (e?.code === 'ENOENT') return 'missing_program'
  if (e?.code === 'EACCES') return 'permission'
  if (e?.code === 'failed' && /无法连接/.test(e.message)) return 'network'
  if (e?.code === 'failed' && /2001/.test(e.message)) return 'provider_2001'
  if (e?.code === 'unavailable' && /登录/.test(e.message)) return 'login_or_subscription'
  if (e?.code === 'unavailable' && /会员|版权/.test(e.message)) return 'subscription_or_region'
  if (e?.cause?.code || e?.message === 'fetch failed') return 'network'
  if (typeof e?.code === 'string' && /^http_[45]\d\d$/.test(e.code)) return e.code
  return ['unavailable', 'signIn', 'timeout', 'invalid', 'network', 'empty', 'no-match'].includes(
    e?.code,
  )
    ? e.code
    : 'failed'
}
export async function route(row, backend, attempts = []) {
  const learned = {}
  for (const source of order) {
    if (backend.enabled && !backend.enabled(source)) continue
    const start = Date.now()
    const attempt = { source, lookup: !row.ids[source], stage: 'lookup', reason: 'timeout', ms: 0 }
    attempts.push(attempt)
    let id = row.ids[source]
    try {
      const previous = backend.forced ? null : backend.failures?.get(source, id, row)
      if (previous) {
        attempt.cached = true
        attempt.reason = previous.reason
        attempt.stage = id ? 'stream' : 'lookup'
        continue
      }
      if (!id) {
        id = await backend.find(source, row)
        const stale = id && !backend.forced && backend.failures?.get(source, id, row)
        if (stale) {
          attempt.cached = true
          attempt.reason = stale.reason
          attempt.stage = 'stream'
          continue
        }
      }
      if (!id) {
        attempt.reason = 'no-match'
        backend.failures?.set(source, id, row, attempt.reason)
        continue
      }
      attempt.stage = 'stream'
      const audio = await backend.stream(source, id)
      if (!audio?.url) {
        attempt.reason = 'empty'
        continue
      }
      attempt.stage = 'probe'
      await backend.check(source, audio)
      if (!row.ids[source]) learned[source] = id
      attempt.stage = 'selected'
      attempt.reason = 'ok'
      if (source !== 'ytmusic') backend.failures?.clear(source, id, row)
      return { audio, source, attempts, learned }
    } catch (e) {
      attempt.reason = reason(e)
      if (attempt.stage === 'stream') backend.failures?.set(source, id, row, attempt.reason)
    } finally {
      attempt.ms = Math.max(0, Date.now() - start)
    }
  }
  return { attempts }
}

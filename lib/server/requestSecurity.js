import { createHash } from 'node:crypto'

const attempts = new Map()
const trustsProxy = () =>
  process.env.VERCEL === '1' ||
  process.env.VERCEL === 'true' ||
  process.env.TRUST_PROXY === 'true'

/** Local fallback; a trusted reverse proxy must overwrite forwarded IP headers. */
export function allowPasswordAttempt(req, now = Date.now()) {
  const forwarded = req.headers?.['x-forwarded-for']
  const trustProxy = trustsProxy()
  const ip =
    trustProxy && forwarded
      ? String(Array.isArray(forwarded) ? forwarded[0] : forwarded)
          .split(',')[0]
          .trim()
      : req.socket?.remoteAddress || 'unknown'
  const key = createHash('sha256').update(ip).digest('hex')
  for (const [id, value] of attempts) {
    // Fixed windows retain insertion order, so unexpired entries end the scan.
    if (value.expires > now) break
    attempts.delete(id)
  }
  const record = attempts.get(key) || { count: 0, expires: now + 60000 }
  if (record.count >= 20) return false
  // Keep memory bounded without allowing a burst of new addresses to lock out
  // every visitor. Map insertion order tracks the oldest active window.
  if (!attempts.has(key) && attempts.size >= 10000) {
    attempts.delete(attempts.keys().next().value)
  }
  record.count++
  attempts.set(key, record)
  return true
}

export function isSameOriginRequest(req) {
  const origin = req.headers?.origin
  if (!origin) return true // Non-browser clients still need the password/token.
  try {
    // 浏览器自带 Fetch Metadata：同源请求会带 Sec-Fetch-Site: same-origin。
    // 反代后 Host 常被改写为内网域名，靠它比对比对主机名更可靠。
    const fetchSite = req.headers['sec-fetch-site']
    if (fetchSite === 'same-origin' || fetchSite === 'none') return true
    // 云函数在反代（EdgeOne Pages 等）后面运行时，socket 只看到内网 http，
    // 真实域名和协议在 x-forwarded-* 里。浏览器无法伪造自定义头跨站提交，
    // 因此这里优先采用转发头，避免合法请求被误判为跨站。
    const forwardedHost = req.headers['x-forwarded-host']
    const host = String(forwardedHost || req.headers.host || '').split(',')[0].trim()
    if (typeof origin !== 'string' || typeof host !== 'string') return false
    if (!host || /[\s,/@\\?#]/.test(host)) return false
    const parsed = new URL(origin)
    if (!['http:', 'https:'].includes(parsed.protocol)) return false
    // 跨站伪造需要 Origin 与站点域名不一致；反代后协议可能被改写为内网 http，
    // 因此只比对主机名（含端口），不再要求协议完全一致。
    const originHost = parsed.host.toLowerCase()
    const requestHost = host.toLowerCase().replace(/:443$/, '')
    return originHost.replace(/:443$/, '') === requestHost
  } catch {
    return false
  }
}

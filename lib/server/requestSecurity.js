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
  if (typeof origin !== 'string') return false
  try {
    const parsed = new URL(origin)
    if (!['http:', 'https:'].includes(parsed.protocol)) return false
    // Origin 头只带 scheme + host（+ 端口），带路径/查询的一定是伪造或畸形值。
    if (parsed.pathname !== '/' || parsed.search || parsed.hash) return false

    // 浏览器自带 Fetch Metadata：同源请求会带 Sec-Fetch-Site。跨站页面无法
    // 伪造该请求头，而反代常把回源协议改写成内网 http，协议比对会误判，
    // 因此这里先认 Fetch Metadata，再退回逐项校验。
    const fetchSite = req.headers['sec-fetch-site']
    if (fetchSite === 'same-origin' || fetchSite === 'none') return true

    if (trustsProxy()) {
      const forwardedHost = req.headers['x-forwarded-host']
      if (forwardedHost !== undefined) {
        // 多值、带路径、带凭据的转发头一律拒绝，避免被伪造绕过。
        if (
          typeof forwardedHost !== 'string' ||
          !forwardedHost ||
          /[\s,/@\\?#]/.test(forwardedHost)
        ) {
          return false
        }
        const forwardedProto = req.headers['x-forwarded-proto']
        if (
          forwardedProto !== undefined &&
          (typeof forwardedProto !== 'string' ||
            !['http', 'https'].includes(forwardedProto))
        ) {
          return false
        }
        // 可信代理会改写协议（内网 http 回源），此处只比对主机名（含端口）。
        return parsed.host.toLowerCase() === forwardedHost.toLowerCase()
      }
    }

    // 直连请求：协议和主机都必须严格一致，忽略转发头防伪造。
    const host = req.headers.host
    if (typeof host !== 'string' || !host) return false
    const protocol = req.socket?.encrypted ? 'https:' : 'http:'
    return parsed.protocol === protocol && parsed.host.toLowerCase() === host.toLowerCase()
  } catch {
    return false
  }
}

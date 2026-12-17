// 临时诊断：回显请求头（定位反代后的 Host/协议）
export default function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store')
  const pick = [
    'host',
    'origin',
    'referer',
    'x-forwarded-host',
    'x-forwarded-proto',
    'x-forwarded-for',
    'sec-fetch-site',
    'eo-host',
    'eo-client-ip'
  ]
  const out = {}
  pick.forEach(k => {
    if (req.headers[k] !== undefined) out[k] = req.headers[k]
  })
  res.status(200).json({ out })
}

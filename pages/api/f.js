// 附件反代（服务端渲染模式用）：/api/f?id=<附件块ID>
// 静态导出时走 EdgeOne Functions 的 /f（functions/f.ts），SSR 时由 next.config 的 rewrite 把 /f 指到这里。
// 作用：页面里不写死 Notion 的临时签名地址，每次点击都现场换新签名再流式转发，
// 地址栏始终是自己的域名，也不会出现 Resource Expired。

export const config = { api: { responseLimit: false } }

const ID_RE = /^[0-9a-fA-F-]{32,36}$/

function toDashed(id) {
  const s = String(id).replace(/-/g, '').toLowerCase()
  if (s.length !== 32) return String(id)
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}`
}

function readSource(block) {
  const src = block && block.properties && block.properties.source
  if (Array.isArray(src) && Array.isArray(src[0])) {
    for (const candidate of src[0]) {
      if (typeof candidate === 'string' && candidate.length > 0) return candidate
    }
  }
  if (block && block.file && typeof block.file.url === 'string') return block.file.url
  return null
}

async function resolveFileUrl(rawId) {
  const blockId = toDashed(rawId)
  const res = await fetch('https://www.notion.so/api/v3/syncRecordValues', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      requests: [{ pointer: { table: 'block', id: blockId }, version: -1 }]
    })
  })
  if (!res.ok) return null
  const data = await res.json()
  const blocks = (data && data.recordMap && data.recordMap.block) || {}
  const record = blocks[blockId] || blocks[rawId] || blocks[blockId.replace(/-/g, '')]
  if (!record) return null
  const value = record.value && record.value.value ? record.value.value : record.value
  const source = readSource(value)
  if (!source) return null
  if (/^https?:\/\//.test(source) && !/^attachment:/.test(source)) {
    if (!source.includes('notion.so/signed/') && !source.includes('file.notion.so')) return source
  }
  const signed = await fetch('https://www.notion.so/api/v3/getSignedFileUrls', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      urls: [
        {
          url: source,
          permissionRecord: { table: 'block', id: blockId },
          type: 'file'
        }
      ]
    })
  })
  if (!signed.ok) return null
  const payload = await signed.json()
  return (payload && payload.signedUrls && payload.signedUrls[0]) || null
}

function fileNameFrom(source, fallback) {
  try {
    const base = decodeURIComponent(String(source).split('?')[0].split('/').filter(Boolean).pop() || '')
    const cleaned = base.replace(/^attachment:\w+:/, '')
    return cleaned && /\.[a-z0-9]{2,5}$/i.test(cleaned) ? cleaned : fallback
  } catch (e) {
    return fallback
  }
}

export default async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD')
    return res.status(405).send('method not allowed')
  }
  const rawId = String(req.query.id || '').replace(/[^0-9a-fA-F-]/g, '')
  if (!ID_RE.test(rawId)) return res.status(400).send('bad block id')

  let fileUrl = null
  try {
    fileUrl = await resolveFileUrl(rawId)
  } catch (error) {
    fileUrl = null
  }
  if (!fileUrl) return res.status(404).send('file not found')

  const headers = {}
  if (req.headers.range) headers.Range = req.headers.range
  let upstream
  try {
    upstream = await fetch(fileUrl, { headers })
  } catch (error) {
    return res.status(502).send('upstream error')
  }
  res.status(upstream.status)
  const passthrough = ['content-type', 'content-length', 'content-range', 'accept-ranges', 'etag', 'last-modified']
  passthrough.forEach(key => {
    const value = upstream.headers.get(key)
    if (value) res.setHeader(key, value)
  })
  const name = fileNameFrom(fileUrl, `${rawId}.bin`).replace(/["\r\n]/g, '')
  const disposition = req.query.download === '1' ? 'attachment' : 'inline'
  res.setHeader(
    'Content-Disposition',
    `${disposition}; filename*=UTF-8''${encodeURIComponent(name)}`
  )
  res.setHeader('Cache-Control', 'public, max-age=600')
  res.setHeader('X-Content-Type-Options', 'nosniff')

  if (req.method === 'HEAD' || !upstream.body) return res.end()
  const reader = upstream.body.getReader()
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      res.write(Buffer.from(value))
    }
  } catch (error) {
    // 客户端中断或上游断开：尽快结束响应
  }
  res.end()
}

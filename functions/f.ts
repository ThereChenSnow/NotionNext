type PagesContext = {
  request: Request
  env: Record<string, string | undefined>
}

const ID_RE = /^[0-9a-fA-F-]{32,36}$/

// Notion 里的附件块有两种写法：
//   1) attachment:<fileId>:<name>  —— 需要再换一次签名地址
//   2) https://...                 —— 外链或旧版签名地址，直接用
function readSource(block: any): string | null {
  const src = block && block.properties && block.properties.source
  if (Array.isArray(src) && Array.isArray(src[0])) {
    for (const candidate of src[0]) {
      if (typeof candidate === 'string' && candidate.length > 0) return candidate
    }
  }
  const file = block && block.file
  if (file && typeof file.url === 'string') return file.url
  return null
}

async function signedUrlFor(source: string, blockId: string) {
  const res = await fetch('https://www.notion.so/api/v3/getSignedFileUrls', {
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
  if (!res.ok) return null
  const data: any = await res.json()
  const list = (data && data.signedUrls) || []
  return Array.isArray(list) && typeof list[0] === 'string' ? list[0] : null
}

// Notion 的块 id 只认带横线的 UUID 形式，站内链接里的 id 是去掉横线的
function toDashed(id: string) {
  const s = id.replace(/-/g, '').toLowerCase()
  if (s.length !== 32) return id
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}`
}

async function resolveFileUrl(rawId: string) {
  const blockId = toDashed(rawId)
  // 公开页面接口：按块 id 直接取块记录，不需要 page id，也不需要 token
  const res = await fetch('https://www.notion.so/api/v3/syncRecordValues', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      requests: [{ pointer: { table: 'block', id: blockId }, version: -1 }]
    })
  })
  if (!res.ok) return null
  const data: any = await res.json()
  const blocks = (data && data.recordMap && data.recordMap.block) || {}
  const record = blocks[blockId] || blocks[rawId] || blocks[blockId.replace(/-/g, '')]
  if (!record) return null
  const value = record.value && record.value.value ? record.value.value : record.value
  const source = readSource(value)
  if (!source) return null
  if (/^https?:\/\//.test(source)) return source
  return await signedUrlFor(source, blockId)
}

function fileNameFrom(source: string, fallback: string) {
  try {
    const pathPart = source.split('?')[0] || ''
    const base = pathPart.split('/').filter(Boolean).pop() || ''
    const name = decodeURIComponent(base)
    return name && /\.[a-z0-9]{2,5}$/i.test(name) ? name : fallback
  } catch (error) {
    return fallback
  }
}

// /f?id=<blockId>[&download=1]
// 用自己域名反代 Notion 附件：地址栏始终是本站域名，不会跳到 file.notion.com。
export const onRequestGet = async ({ request }: PagesContext) => {
  const url = new URL(request.url)
  const id = (url.searchParams.get('id') || '').replace(/[^0-9a-fA-F-]/g, '')
  if (!ID_RE.test(id)) {
    return new Response('bad block id', { status: 400 })
  }

  let fileUrl: string | null = null
  try {
    fileUrl = await resolveFileUrl(id)
  } catch (error: any) {
    return new Response('lookup failed: ' + error.message, { status: 502 })
  }
  if (!fileUrl) {
    return new Response('file not found', { status: 404 })
  }

  // 透传 Range，PDF 阅读器才能分段加载
  const range = request.headers.get('range')
  const upstream = await fetch(fileUrl, {
    headers: range ? { range } : {},
    redirect: 'follow'
  })
  if (!upstream.ok && upstream.status !== 206) {
    return new Response('upstream error: ' + upstream.status, { status: 502 })
  }

  const headers = new Headers()
  for (const key of [
    'content-type',
    'content-length',
    'content-range',
    'accept-ranges',
    'etag',
    'last-modified'
  ]) {
    const value = upstream.headers.get(key)
    if (value) headers.set(key, value)
  }

  const dispatch = url.searchParams.get('download') === '1' ? 'attachment' : 'inline'
  const name = fileNameFrom(fileUrl, id + '.bin').replace(/["\r\n]/g, '')
  headers.set(
    'Content-Disposition',
    dispatch + "; filename*=UTF-8''" + encodeURIComponent(name)
  )
  headers.set('Cache-Control', 'public, max-age=600')

  return new Response(upstream.body, { status: upstream.status, headers })
}

export const onRequest = () =>
  new Response('method not allowed', { status: 405 })

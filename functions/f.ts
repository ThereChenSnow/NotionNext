type PagesContext = {
  request: Request
  env: Record<string, string | undefined>
}

const ID_RE = /^[0-9a-fA-F-]{32,36}$/

function pickFileUrl(value: any): string | null {
  if (!value) return null
  const body = value[value.type] || {}
  const direct =
    body.url ||
    (body.file && body.file.url) ||
    (body.external && body.external.url) ||
    (value.format && value.format.display_source)
  if (typeof direct === 'string' && /^https?:\/\//.test(direct)) return direct
  const src = value.properties && value.properties.source
  if (Array.isArray(src) && Array.isArray(src[0])) {
    for (const candidate of src[0]) {
      if (typeof candidate === 'string' && /^https?:\/\//.test(candidate)) {
        return candidate
      }
    }
  }
  return null
}

async function viaOfficialApi(id: string, token: string) {
  const res = await fetch('https://api.notion.com/v1/blocks/' + id, {
    headers: {
      Authorization: 'Bearer ' + token,
      'Notion-Version': '2022-06-28'
    }
  })
  if (!res.ok) return null
  const data: any = await res.json()
  return pickFileUrl({ type: data.type, ...data })
}

async function viaPublicPage(pageId: string, id: string) {
  const res = await fetch('https://www.notion.so/api/v3/loadPageChunk', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      pageId,
      limit: 100,
      cursor: { stack: [] },
      chunkNumber: 0,
      verticalColumns: false
    })
  })
  if (!res.ok) return null
  const data: any = await res.json()
  const blocks = (data && data.recordMap && data.recordMap.block) || {}
  const key =
    blocks[id] !== undefined
      ? id
      : Object.keys(blocks).find(
        k => k.replace(/-/g, '') === id.replace(/-/g, '')
      )
  if (!key) return null
  const entry: any = blocks[key]
  const value = entry && entry.value ? entry.value : entry
  return pickFileUrl(value)
}

function decodeFileName(raw: string, fallback: string) {
  try {
    const base = raw.split('?')[0].split('/').filter(Boolean).pop() || ''
    const name = decodeURIComponent(base)
    return name && /\.[a-z0-9]{2,5}$/i.test(name) ? name : fallback
  } catch (error) {
    return fallback
  }
}

async function resolveFileUrl(id: string, pageId: string, env: any) {
  const token = (env.NOTION_TOKEN || '').trim()
  if (token) {
    try {
      const url = await viaOfficialApi(id, token)
      if (url) return url
    } catch (error) {
      // 官方接口失败时继续走公开页面兜底
    }
  }
  if (pageId && ID_RE.test(pageId)) {
    return await viaPublicPage(pageId, id)
  }
  return null
}

// /f?id=<blockId>&p=<pageId>
// 用自己域名反代 Notion 附件：地址栏始终是本站域名，不会跳到 file.notion.com。
export const onRequestGet = async ({ request, env }: PagesContext) => {
  const url = new URL(request.url)
  const id = (url.searchParams.get('id') || '').replace(/[^0-9a-fA-F-]/g, '')
  const pageId = (url.searchParams.get('p') || '').replace(/[^0-9a-fA-F-]/g, '')

  if (!ID_RE.test(id)) {
    return new Response('bad block id', { status: 400 })
  }

  let fileUrl: string | null = null
  try {
    fileUrl = await resolveFileUrl(id, pageId, env)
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
  const passthrough = [
    'content-type',
    'content-length',
    'content-range',
    'accept-ranges',
    'etag',
    'last-modified'
  ]
  for (const key of passthrough) {
    const value = upstream.headers.get(key)
    if (value) headers.set(key, value)
  }

  const fileName = decodeFileName(fileUrl, 'file')
  const disposition =
    url.searchParams.get('download') === '1' ? 'attachment' : 'inline'
  headers.set(
    'Content-Disposition',
    disposition + '; filename="' + fileName.replace(/"/g, '') + '"'
  )
  headers.set('Cache-Control', 'public, max-age=600')

  return new Response(upstream.body, {
    status: upstream.status,
    headers
  })
}

export const onRequest = () =>
  new Response('method not allowed', { status: 405 })

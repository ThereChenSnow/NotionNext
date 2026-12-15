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
    (body.pdf && body.pdf.url) ||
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

function redirect(fileUrl: string) {
  return new Response(null, {
    status: 302,
    headers: { Location: fileUrl, 'Cache-Control': 'no-store' }
  })
}

async function viaOfficialApi(id: string, token: string) {
  const res = await fetch('https://api.notion.com/v1/blocks/' + id, {
    headers: {
      Authorization: 'Bearer ' + token,
      'Notion-Version': '2022-06-28'
    }
  })
  if (!res.ok) return { ok: false, status: res.status }
  const data: any = await res.json()
  return { ok: true, url: pickFileUrl({ type: data.type, ...data }) }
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
      : Object.keys(blocks).find(k => k.replace(/-/g, '') === id.replace(/-/g, ''))
  if (!key) return null
  const entry: any = blocks[key]
  const value = entry && entry.value ? entry.value : entry
  return pickFileUrl(value)
}

// /f?id=<blockId>&p=<pageId>
// 把 Notion 里 1 小时过期的签名附件地址换成自己域名下的固定入口：
// 每次点击时重新向 Notion 取一次最新地址，再 302 跳转。
export const onRequestGet = async ({ request, env }: PagesContext) => {
  const url = new URL(request.url)
  const id = (url.searchParams.get('id') || '').replace(/[^0-9a-fA-F-]/g, '')
  const pageId = (url.searchParams.get('p') || '').replace(/[^0-9a-fA-F-]/g, '')

  if (!ID_RE.test(id)) {
    return new Response('bad block id', { status: 400 })
  }

  const token = (env.NOTION_TOKEN || '').trim()
  if (token) {
    try {
      const result = await viaOfficialApi(id, token)
      if (result.ok) {
        if (result.url) return redirect(result.url)
        return new Response('this block has no file url', { status: 404 })
      }
    } catch (error) {
      // 官方接口异常时继续走公开页面兜底
    }
  }

  if (pageId && ID_RE.test(pageId)) {
    try {
      const fileUrl = await viaPublicPage(pageId, id)
      if (fileUrl) return redirect(fileUrl)
      return new Response('file not found in page', { status: 404 })
    } catch (error: any) {
      return new Response('lookup failed: ' + error.message, { status: 502 })
    }
  }

  return new Response('lookup failed: missing page id', { status: 404 })
}

export const onRequest = () =>
  new Response('method not allowed', { status: 405 })

type PagesContext = {
  request: Request
  env: Record<string, string | undefined>
}

// EdgeOne Pages Function: /f?id=<notion block id>
// 把 Notion 里 1 小时过期的签名文件地址，换成自己域名下的固定入口：
// 每次访问时用 NOTION_TOKEN 重新取一次最新签名地址，再 302 跳转过去。
export const onRequestGet = async ({ request, env }: PagesContext) => {
  const url = new URL(request.url)
  const raw = url.searchParams.get('id') || url.searchParams.get('b') || ''
  const id = raw.replace(/[^0-9a-fA-F-]/g, '')

  if (!/^[0-9a-fA-F-]{32,36}$/.test(id)) {
    return new Response('bad block id', { status: 400 })
  }

  const token = (env.NOTION_TOKEN || env.NOTION_TOKEN_SECRET || '').trim()
  if (!token) {
    return new Response('NOTION_TOKEN missing', { status: 500 })
  }

  // 诊断：确认边缘运行时是否把 Authorization 头透传给子请求
  if (url.searchParams.get('echo')) {
    try {
      const r = await fetch('https://httpbin.org/headers', {
        headers: { Authorization: 'Bearer ' + token }
      })
      const text = await r.text()
      return new Response(
        'status=' + r.status + ' tokenLen=' + token.length + '\n' + text.slice(0, 400),
        { headers: { 'content-type': 'text/plain; charset=utf-8' } }
      )
    } catch (error: any) {
      return new Response('echo failed: ' + error.message, { status: 500 })
    }
  }

  const res = await fetch('https://api.notion.com/v1/blocks/' + id, {
    headers: {
      Authorization: 'Bearer ' + token,
      'Notion-Version': '2022-06-28'
    }
  })

  if (!res.ok) {
    const shape = token.startsWith('secret_')
      ? 'secret'
      : token.startsWith('ntn_')
        ? 'ntn'
        : 'other'
    return new Response(
      'notion api error: ' + res.status + ' (tokenLen=' + token.length + ', prefix=' + shape + ')',
      { status: 502 }
    )
  }

  const data: any = await res.json()
  const body: any = (data && data[data.type]) || {}
  const fileUrl =
    body.url ||
    (body.file && body.file.url) ||
    (body.external && body.external.url)

  if (!fileUrl) {
    return new Response('this block has no file url', { status: 404 })
  }

  return new Response(null, {
    status: 302,
    headers: {
      Location: fileUrl,
      'Cache-Control': 'no-store'
    }
  })
}

export const onRequest = () =>
  new Response('method not allowed', { status: 405 })

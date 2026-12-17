// 把正文里的 Notion 附件链接改写成站内反代 /f?id=<blockId>。
// 原因：构建时写进 HTML 的 file.notion.com 签名链接一小时后就失效，
// 用户点开只会看到 "Resource Expired"；改写成反代后每次点击都现签。

const PROXY_FILE_TYPES = new Set(['file', 'pdf', 'video', 'audio'])

export function proxyNotionFileLinks(blockMap) {
  if (!blockMap?.block) return blockMap
  Object.keys(blockMap.block).forEach(key => {
    const entry = blockMap.block[key]
    const block = entry?.value || entry
    if (!block || !PROXY_FILE_TYPES.has(block.type)) return
    const blockId = String(block.id || key).replace(/-/g, '')
    if (!/^[a-f0-9]{32}$/i.test(blockId)) return
    const target = `/f?id=${blockId}`

    // properties.source: [["<signed url>"]] 或 [["attachment:<fileId>:<name>"]]
    if (Array.isArray(block.properties?.source)) {
      const source = block.properties.source
      if (Array.isArray(source[0])) source[0][0] = target
      else source[0] = target
    }
    if (block.file && typeof block.file === 'object') {
      block.file.url = target
    }
    if (blockMap.signed_urls) {
      blockMap.signed_urls[block.id || key] = target
    }
  })
  return blockMap
}

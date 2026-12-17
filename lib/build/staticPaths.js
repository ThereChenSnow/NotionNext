import BLOG from '@/blog.config'
import pLimit from 'p-limit'
import { getOrSetDataWithCache } from '@/lib/cache/cache_manager'
import { fetchGlobalAllData } from '@/lib/db/SiteDataApi'
import { fetchNotionPageBlocks } from '@/lib/db/notion/getPostBlocks'
import { getPriorityPages, prefetchAllBlockMaps } from '@/lib/build/prefetch'
import { isExport } from '@/lib/utils/buildMode'

const inProcessAllPagesPromises = new Map()

// 嵌套子页面：递归深度与并发上限，避免构建时间失控
const CHILD_PAGE_MAX_DEPTH = 3
const CHILD_PAGE_CONCURRENCY = 4

function readChildPageTitle(block) {
  const title = block?.properties?.title
  if (!Array.isArray(title)) return ''
  return title
    .map(part => (Array.isArray(part) ? part[0] : part))
    .filter(Boolean)
    .join('')
    .trim()
}

/**
 * 收集所有页面正文里嵌套的 child_page 子页面（递归若干层）。
 * 返回可直接放进 allPages 的轻量条目，供静态导出时生成 /<uuid> 路径，
 * 让 Notion 里嵌套的子页面在博客上能被直接访问。
 */
export async function collectChildPagePaths(allPages = []) {
  const limit = pLimit(CHILD_PAGE_CONCURRENCY)
  const collected = new Set()
  const fetched = new Set()
  const results = []

  const walk = async (pageId, parent) => {
    if (!pageId || fetched.has(pageId)) return
    fetched.add(pageId)
    let recordMap = null
    try {
      recordMap = await limit(() =>
        fetchNotionPageBlocks(pageId, 'child-page-paths', {
          cacheVersion: parent?.lastEditedDate
        })
      )
    } catch (error) {
      console.warn(
        `[ChildPages] 读取页面 ${pageId} 的块失败: ${error.message}`
      )
      return
    }
    const blocks = recordMap?.block || {}
    // 新版 Notion 接口里，父页面正文中的子页面块是 type=page（老接口是 child_page），
    // 只认 child_page 会漏掉绝大多数嵌套页面。
    const selfId = String(pageId || '').replace(/-/g, '')
    const children = Object.values(blocks).filter(item => {
      const value = item?.value
      if (!value?.id) return false
      const id = String(value.id).replace(/-/g, '')
      if (id === selfId) return false
      if (value.type === 'child_page') return true
      return (
        value.type === 'page' &&
        String(value.parent_id || '').replace(/-/g, '') === selfId
      )
    })
    for (const child of children) {
      const value = child.value
      const id = value.id
      if (collected.has(id)) continue
      collected.add(id)
      const base = {
        id,
        title: readChildPageTitle(value) || 'Sub page',
        type: 'Post',
        status: 'Published',
        publishDate: parent?.publishDate ?? 0,
        lastEditedDate: value.last_edited_time
          ? Date.parse(value.last_edited_time)
          : 0,
        parentId: parent?.id,
        isChildPage: true
      }
      // 同时生成「无横线」和「带横线」两种地址，Notion 里两种写法都会出现
      const variants = [id.replace(/-/g, ''), id]
      variants.forEach(slug => {
        results.push({ ...base, slug })
      })
      if ((parent?.depth ?? 1) < CHILD_PAGE_MAX_DEPTH) {
        await walk(id, {
          id,
          publishDate: parent?.publishDate ?? 0,
          lastEditedDate: value.last_edited_time
            ? Date.parse(value.last_edited_time)
            : 0,
          depth: (parent?.depth ?? 1) + 1
        })
      }
    }
  }

  for (const page of allPages) {
    await walk(page?.id, {
      id: page?.id,
      publishDate: page?.publishDate,
      lastEditedDate: page?.lastEditedDate,
      depth: 1
    })
  }

  if (results.length) {
    console.log(`[ChildPages] 共收集到 ${results.length} 个嵌套子页面`)
  }
  return results
}

function getStaticPathsCacheKey({ pageId = BLOG.NOTION_PAGE_ID, locale }) {
  const safePageId = String(pageId || BLOG.NOTION_PAGE_ID).replace(
    /[^a-z0-9,_:-]/gi,
    '_'
  )
  const safeLocale = String(locale || 'default').replace(/[^a-z0-9_-]/gi, '_')
  return `build_static_paths_all_pages_${safeLocale}_${safePageId}`
}

export function getSharedAllPages({
  from = 'slug-paths',
  pageId = BLOG.NOTION_PAGE_ID,
  locale
} = {}) {
  const cacheKey = getStaticPathsCacheKey({ pageId, locale })

  if (!inProcessAllPagesPromises.has(cacheKey)) {
    const promise = getOrSetDataWithCache(cacheKey, async () => {
      const { allPages = [] } = await fetchGlobalAllData({
        pageId,
        from,
        locale
      })
      return Array.isArray(allPages) ? allPages : []
    })
    promise.catch(() => {
      inProcessAllPagesPromises.delete(cacheKey)
    })
    inProcessAllPagesPromises.set(cacheKey, promise)
  }

  return inProcessAllPagesPromises.get(cacheKey)
}

export async function getStaticPathsBase({
  filterFn = () => true,
  mapPageToParams,
  from = 'slug-paths',
  pageId = BLOG.NOTION_PAGE_ID,
  locale,
  includeChildPages = false
}) {
  const allPages = await getSharedAllPages({ from, pageId, locale })

  if (isExport()) {
    const publicPages = allPages.filter(page => !page.password)
    await prefetchAllBlockMaps(publicPages)
    let extraPages = []
    if (includeChildPages) {
      try {
        extraPages = await collectChildPagePaths(publicPages)
      } catch (error) {
        console.warn(`[ChildPages] 收集子页面失败: ${error.message}`)
      }
    }
    return {
      paths: [...allPages, ...extraPages].filter(filterFn).map(mapPageToParams),
      fallback: false
    }
  }

  const priorityPages = getPriorityPages(allPages) || []
  return {
    paths: priorityPages.filter(filterFn).map(mapPageToParams),
    fallback: 'blocking'
  }
}

import { buildMatchQuery, locateMatch, queryNeedsLikeFallback, normalizeForSearch } from './fts.js'
import { CATEGORIES, categoryLabel } from './constants.js'
import { clampInt, plainExcerpt, escapeRegExp } from './util.js'

const CAT_MAP = new Map(CATEGORIES.map((c) => [c.id, c]))

function emptyGroups() {
  return { wiki: [], files: [], drafts: [] }
}

function ftsCount(db, match) {
  try {
    return db.prepare('SELECT COUNT(*) AS c FROM search_fts WHERE search_fts MATCH ?').get(match).c
  } catch { return 0 }
}

function mapPage(db, id, q) {
  const row = db.prepare('SELECT * FROM pages WHERE id = ?').get(id)
  if (!row) return null
  // 标题命中优先；正文/摘要找到最佳位置
  const body = `${row.summary || ''}\n${row.content || ''}`
  let m = locateMatch(body, q)
  return {
    type: 'wiki', id: row.id, slug: row.slug, title: row.title,
    category: row.category, categoryLabel: categoryLabel(row.category),
    path: row.file_path, line: m.line, excerpt: m.excerpt || plainExcerpt(body, 200), score: m.score,
  }
}

function mapFile(db, id, q) {
  const row = db.prepare('SELECT id, path, name, ext, content FROM files WHERE id = ? AND status = ?').get(id, 'indexed')
  if (!row) return null
  const text = row.content || ''
  const fullTitle = `${row.name}\n${row.path}`
  const titleHit = normalizeForSearch(fullTitle).includes(normalizeForSearch(q))
  let m = locateMatch(text, q)
  // 仅文件名命中时，摘录给开头内容，行号 1。
  if (m.score < 0.5 && titleHit) m = { line: 1, excerpt: plainExcerpt(text, 200), score: 1.4 }
  return {
    type: 'file', id: row.id, path: row.path, name: row.name, ext: row.ext,
    line: m.line, excerpt: m.excerpt || '', score: m.score + (titleHit ? 0.8 : 0),
  }
}

function mapDraft(db, id, q) {
  const row = db.prepare('SELECT id, title, kind, status, summary, content FROM drafts WHERE id = ?').get(id)
  if (!row) return null
  const body = `${row.summary || ''}\n${row.content || ''}`
  const m = locateMatch(body, q)
  const titleHit = normalizeForSearch(row.title).includes(normalizeForSearch(q))
  return {
    type: 'draft', id: row.id, title: row.title, kind: row.kind, status: row.status,
    line: m.line, excerpt: m.excerpt || plainExcerpt(body, 200), score: m.score + (titleHit ? 0.8 : 0),
  }
}

function sortAndLimit(group, limit) {
  return group.sort((a, b) => (b.score || 0) - (a.score || 0)).slice(0, limit)
}

function searchWithFts(store, q, limit) {
  const db = store.db
  const match = buildMatchQuery(q)
  if (!match) return { count: 0, groups: emptyGroups() }
  const total = ftsCount(db, match)
  if (!total) return { count: 0, groups: emptyGroups() }
  let rows
  try {
    rows = db.prepare(`
      SELECT entity_type, entity_id, bm25(search_fts, 0.0, 0.0, 5.0, 1.0) AS rank
      FROM search_fts WHERE search_fts MATCH ? ORDER BY rank LIMIT 400
    `).all(match)
  } catch {
    return { count: 0, groups: emptyGroups() }
  }
  const groups = emptyGroups()
  const seen = { page: new Set(), file: new Set(), draft: new Set() }
  for (const r of rows) {
    let item = null
    try {
      if (r.entity_type === 'page' && !seen.page.has(r.entity_id)) {
        seen.page.add(r.entity_id); item = mapPage(db, r.entity_id, q)
        if (item) item.score += Math.max(0, -Number(r.rank) || 0) // rank 越小越相关
      } else if (r.entity_type === 'file' && !seen.file.has(r.entity_id)) {
        seen.file.add(r.entity_id); item = mapFile(db, r.entity_id, q)
        if (item) item.score += Math.max(0, -Number(r.rank) || 0)
      } else if (r.entity_type === 'draft' && !seen.draft.has(r.entity_id)) {
        seen.draft.add(r.entity_id); item = mapDraft(db, r.entity_id, q)
        if (item) item.score += Math.max(0, -Number(r.rank) || 0)
      }
    } catch { item = null }
    if (!item) continue
    if (item.type === 'wiki') groups.wiki.push(item)
    else if (item.type === 'file') groups.files.push(item)
    else groups.drafts.push(item)
  }
  return { count: total, groups: { wiki: sortAndLimit(groups.wiki, limit), files: sortAndLimit(groups.files, limit), drafts: sortAndLimit(groups.drafts, limit) } }
}

function searchWithLike(store, q, limit) {
  const db = store.db
  const like = `%${q.replace(/[\\%_]/g, (c) => '\\' + c)}%`
  // SQLite LIKE 只对 ASCII 大小写不敏感；用 lower(content) 处理英文。
  const groups = emptyGroups()
  const pages = db.prepare(`
    SELECT * FROM pages WHERE lower(title) LIKE lower(?) ESCAPE '\\' OR lower(summary) LIKE lower(?) ESCAPE '\\' OR lower(content) LIKE lower(?) ESCAPE '\\'
    ORDER BY updated_at DESC LIMIT 100
  `).all(like, like, like)
  for (const row of pages) {
    const body = `${row.summary || ''}\n${row.content || ''}`
    const m = locateMatch(body, q)
    groups.wiki.push({ type: 'wiki', id: row.id, slug: row.slug, title: row.title, category: row.category, categoryLabel: categoryLabel(row.category), path: row.file_path, line: m.line, excerpt: m.excerpt || plainExcerpt(body, 200), score: (normalizeForSearch(row.title).includes(normalizeForSearch(q)) ? 2 : 1) + m.score })
  }
  const files = db.prepare(`
    SELECT id, path, name, ext, content FROM files WHERE status = 'indexed' AND (
      lower(name) LIKE lower(?) ESCAPE '\\' OR lower(path) LIKE lower(?) ESCAPE '\\' OR lower(content) LIKE lower(?) ESCAPE '\\'
    ) ORDER BY parsed_at DESC LIMIT 100
  `).all(like, like, like)
  for (const row of files) {
    const m = locateMatch(row.content || '', q)
    const titleHit = normalizeForSearch(row.name).includes(normalizeForSearch(q)) || normalizeForSearch(row.path).includes(normalizeForSearch(q))
    groups.files.push({ type: 'file', id: row.id, path: row.path, name: row.name, ext: row.ext, line: m.line, excerpt: m.excerpt || plainExcerpt(row.content || '', 200), score: (titleHit ? 2 : 1) + m.score })
  }
  const drafts = db.prepare(`
    SELECT id, title, kind, status, summary, content FROM drafts WHERE (
      lower(title) LIKE lower(?) ESCAPE '\\' OR lower(summary) LIKE lower(?) ESCAPE '\\' OR lower(content) LIKE lower(?) ESCAPE '\\'
    ) ORDER BY updated_at DESC LIMIT 100
  `).all(like, like, like)
  for (const row of drafts) {
    const body = `${row.summary || ''}\n${row.content || ''}`
    const m = locateMatch(body, q)
    groups.drafts.push({ type: 'draft', id: row.id, title: row.title, kind: row.kind, status: row.status, line: m.line, excerpt: m.excerpt || plainExcerpt(body, 200), score: m.score + (normalizeForSearch(row.title).includes(normalizeForSearch(q)) ? 1 : 0) })
  }
  return { count: pages.length + files.length + drafts.length, groups: { wiki: sortAndLimit(groups.wiki, limit), files: sortAndLimit(groups.files, limit), drafts: sortAndLimit(groups.drafts, limit) } }
}

export function searchKnowledge(store, rawQuery, rawLimit) {
  const started = Date.now()
  const q = String(rawQuery ?? '').trim().slice(0, 200)
  const limit = clampInt(rawLimit, 1, 100, 30)
  if (!q) {
    return { query: '', tookMs: 0, total: 0, groups: emptyGroups() }
  }
  let res
  if (queryNeedsLikeFallback(q)) res = searchWithLike(store, q, limit)
  else {
    res = searchWithFts(store, q, limit)
    if (!res.count) res = searchWithLike(store, q, limit)
  }
  // 去重（同一实体在摘要和正文都被命中时 FTS 只会产生一行；LIKE 也只有一行）
  return { query: q, tookMs: Date.now() - started, total: res.count, groups: res.groups }
}

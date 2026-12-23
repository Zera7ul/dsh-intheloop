// FTS5 + 中文 bigram 辅助。SQLite 默认 unicode61 无法直接命中两字中文词语，
// 因此在写入与查询两侧把连续汉字切成重叠 bigram；ASCII/数字按词。
// FTS 仅用于「找出候选文档」，高亮摘录始终回到原文做精确定位。

const HAN_RE = /[\p{Script=Han}]/u
const TOKEN_RE = /[\p{Script=Han}]+|[\p{L}\p{N}]+/gu
const HAN_RUN_RE = /[\p{Script=Han}]+/gu

export function normalizeForSearch(text) {
  return String(text ?? '').normalize('NFKC').toLowerCase()
}

/** 生成写入 FTS 的 token 串。 */
export function segmentForIndex(text, { forQuery = false } = {}) {
  const s = normalizeForSearch(text)
  const tokens = []
  for (const match of s.matchAll(TOKEN_RE)) {
    const part = match[0]
    if (HAN_RE.test(part[0])) {
      const chars = [...part]
      if (chars.length === 1) {
        // 单字查询要能命中：索引侧把单字单独加进去代价巨大，改为单字查询走 LIKE。
        if (forQuery) tokens.push(chars[0])
      } else {
        for (let i = 0; i < chars.length - 1; i++) tokens.push(chars[i] + chars[i + 1])
      }
    } else {
      tokens.push(part)
    }
  }
  return tokens
}

/** 把用户查询转成 FTS5 MATCH 字符串；token 间 AND。无有效 token 时返回 null。 */
export function buildMatchQuery(query) {
  const tokens = segmentForIndex(query, { forQuery: true })
  // 对于“项目验收”查询：tokens = 项目, 目验, 验收；AND 连接是合理的精确约束。
  const unique = [...new Set(tokens.filter(Boolean))]
  if (!unique.length) return null
  return unique.map((t) => `"${t.replace(/"/g, '""')}"`).join(' AND ')
}

export function hasHan(text) {
  return HAN_RE.test(String(text ?? ''))
}

/** 返回查询是否有可用于 FTS 的 token（纯单汉字查询没有索引 token，需 LIKE 回退）。 */
export function queryNeedsLikeFallback(query) {
  const s = normalizeForSearch(query).trim()
  if (!s) return true
  return segmentForIndex(s, { forQuery: true }).length === 0
}

export function replaceFtsEntity(db, entityType, entityId, title, body) {
  db.prepare('DELETE FROM search_fts WHERE entity_type = ? AND entity_id = ?').run(entityType, entityId)
  const titleTokens = segmentForIndex(title || '').join(' ')
  const bodyTokens = segmentForIndex(body || '').join(' ')
  db.prepare('INSERT INTO search_fts (entity_type, entity_id, title, body) VALUES (?, ?, ?, ?)')
    .run(entityType, entityId, titleTokens, bodyTokens)
}

export function deleteFtsEntity(db, entityType, entityId) {
  db.prepare('DELETE FROM search_fts WHERE entity_type = ? AND entity_id = ?').run(entityType, entityId)
}

/**
 * 在原文中定位首次命中并生成行号与摘录。
 * 对多词/多字查询做容错：优先连续短语；否则找包含最多查询 bigram/词的行。
 */
export function locateMatch(text, query, excerptRadius = 90) {
  const raw = String(text ?? '')
  if (!raw) return { line: 1, excerpt: '', score: 0 }
  const q = normalizeForSearch(query).trim()
  const lower = normalizeForSearch(raw)
  let idx = q ? lower.indexOf(q) : -1
  let score = 0
  if (idx >= 0) {
    score = 2
  } else {
    // 去掉引号/多余空格再试一次
    const compressed = q.replace(/[\s"']+/g, ' ').trim()
    idx = compressed ? lower.indexOf(compressed) : -1
    if (idx >= 0) score = 1.5
  }
  if (idx < 0 && q) {
    // 按空白/标点拆词，或中文 bigram，找命中最多的行
    const queryTerms = [...new Set([
      ...segmentForIndex(q, { forQuery: true }),
      ...q.split(/[\s,，。;；、/|]+/).filter((x) => x.length >= 2),
    ])].filter(Boolean)
    let best = { line: 1, pos: 0, hits: 0 }
    let pos = 0
    const lines = raw.split('\n')
    for (let li = 0; li < lines.length; li++) {
      const normLine = normalizeForSearch(lines[li])
      let hits = 0
      for (const term of queryTerms) if (normLine.includes(term)) hits++
      if (hits > best.hits) best = { line: li + 1, pos, hits }
      pos += lines[li].length + 1
    }
    if (best.hits > 0) {
      idx = best.pos
      score = best.hits / Math.max(1, queryTerms.length)
    } else {
      idx = -1
    }
  }
  if (idx < 0) {
    const firstLine = raw.split('\n', 1)[0] || ''
    return { line: 1, excerpt: makeExcerpt(raw, 0, excerptRadius), score: 0.1, excerptRaw: firstLine }
  }
  const line = raw.slice(0, idx).split('\n').length
  const before = raw.slice(0, idx)
  const lineStart = before.lastIndexOf('\n') + 1
  const nextNl = raw.indexOf('\n', idx)
  // 摘录围绕命中位置，尽量不跨越太多行；把换行折叠为空格。
  let start = Math.max(0, idx - excerptRadius)
  let end = Math.min(raw.length, idx + q.length + excerptRadius)
  // 对齐到行的边界（最多扩展到整行），保持可读
  const lineEnd = nextNl === -1 ? raw.length : nextNl
  if (lineStart >= start) start = lineStart
  if (lineEnd <= end) end = lineEnd
  let excerpt = raw.slice(start, end).replace(/\s+/g, ' ').trim()
  if (start > lineStart + 1) excerpt = '…' + excerpt
  if (end < lineEnd - 1) excerpt = excerpt + '…'
  if (excerpt.length > excerptRadius * 2 + 50) excerpt = excerpt.slice(0, excerptRadius * 2 + 49) + '…'
  return { line, excerpt, score: score || 1 }
}

function makeExcerpt(raw, idx, radius) {
  const s = raw.slice(Math.max(0, idx - radius), Math.min(raw.length, idx + radius * 2)).replace(/\s+/g, ' ').trim()
  return s.length > 220 ? s.slice(0, 219) + '…' : s
}

/** 把摘录按查询词切成 React 可渲染片段（后端仅返回纯文本，高亮由 UI 完成）。 */
export function highlightRanges(text, query) {
  // 仅导出辅助，UI 不依赖；后端无用但便于测试/未来工具输出。
  const lower = normalizeForSearch(text)
  const terms = [...new Set([
    ...normalizeForSearch(query).split(/[\s,，。;；、/|]+/).filter((x) => x.length >= 1),
    ...segmentForIndex(query, { forQuery: true }),
  ])].filter(Boolean).sort((a, b) => b.length - a.length)
  const ranges = []
  for (const term of terms) {
    let from = 0
    while (from < lower.length) {
      const at = lower.indexOf(term, from)
      if (at < 0) break
      ranges.push([at, at + term.length])
      from = at + Math.max(1, term.length)
    }
  }
  ranges.sort((a, b) => a[0] - b[0])
  const merged = []
  for (const r of ranges) {
    const last = merged[merged.length - 1]
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1])
    else merged.push([...r])
  }
  return merged
}

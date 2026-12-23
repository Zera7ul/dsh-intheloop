import fs from 'node:fs/promises'
import fsSync from 'node:fs'
import path from 'node:path'
import YAML from 'yaml'
import {
  APP_NAME, CATEGORIES, DRAFT_KINDS, DRAFT_KIND_LABELS, DRAFT_STATUSES,
  normalizeCategory, categoryLabel,
} from './constants.js'
import { AppError } from './errors.js'
import { openDatabase, closeDatabase, readMeta, writeMeta } from './db.js'
import {
  nowIso, newId, atomicWrite, sha256, toPosix, extOf, slugify, stampFor,
  parseTags, plainExcerpt, clampInt, safeJsonParse, pathExists, truncate, escapeGlobLiteral,
} from './util.js'
import {
  collectCandidates, normalizeScanItems, hashCandidates, summarizePreview, publicScanFile, pathKey,
} from './scan.js'
import { replaceFtsEntity, deleteFtsEntity } from './fts.js'
import { searchKnowledge } from './search.js'
import { parseFile } from './parsers.js'
import { mapJobRow, parseJsonField } from './job-map.js'

const DEFAULT_SETTINGS = () => ({
  parse: { maxFileMb: 25, maxTextChars: 600000 },
  ai: { mode: 'inherit', provider: '', model: '' },
  limits: { maxFiles: 5000 },
})

const CATEGORIES_DIRS = CATEGORIES.map((c) => c.id)

function deepMerge(base, patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return base
  const out = { ...base }
  for (const [k, v] of Object.entries(patch)) {
    if (v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object' && !Array.isArray(base[k])) out[k] = deepMerge(base[k], v)
    else if (v !== undefined) out[k] = v
  }
  return out
}

function dumpFrontmatter(meta, body) {
  const yaml = YAML.stringify(meta, { lineWidth: 0, minContentWidth: 0 }).trimEnd()
  return `---\n${yaml}\n---\n\n${String(body ?? '').trim()}\n`
}

export function parseMarkdownFile(text) {
  const raw = String(text ?? '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')
  if (!raw.startsWith('---\n')) return { frontmatter: {}, body: raw }
  const end = raw.indexOf('\n---\n', 4)
  if (end < 0) return { frontmatter: {}, body: raw }
  let fm = {}
  try { fm = YAML.parse(raw.slice(4, end)) || {} } catch { fm = {} }
  return { frontmatter: fm, body: raw.slice(end + 5).replace(/^\n+/, '') }
}

export function renderPageMarkdown(p) {
  const meta = {
    title: p.title, slug: p.slug, category: p.category, categoryLabel: categoryLabel(p.category),
    tags: p.tags || [], summary: p.summary || '', version: p.version,
    createdAt: p.createdAt, updatedAt: p.updatedAt, sources: p.citations || p.sources || [],
  }
  return dumpFrontmatter(meta, p.content || '')
}

export function renderDraftMarkdown(d) {
  const meta = {
    id: d.id, title: d.title, kind: d.kind, kindLabel: DRAFT_KIND_LABELS[d.kind] || d.kind,
    status: d.status, category: d.category ?? null, targetSlug: d.targetSlug ?? null,
    tags: d.tags || [], summary: d.summary || '', origin: d.origin || 'ai',
    createdAt: d.createdAt, updatedAt: d.updatedAt, reviewedAt: d.reviewedAt ?? null,
    sources: d.citations || [],
  }
  return dumpFrontmatter(meta, d.content || '')
}

function coerceCitations(input) {
  if (!Array.isArray(input)) return []
  const out = []
  for (const c of input) {
    if (!c || typeof c !== 'object') continue
    const fileId = String(c.fileId || '').trim()
    const quote = String(c.quote || '').trim()
    if (!fileId) continue
    let startLine = Number.isFinite(Number(c.startLine)) ? Math.trunc(Number(c.startLine)) : 1
    let endLine = Number.isFinite(Number(c.endLine)) ? Math.trunc(Number(c.endLine)) : startLine
    if (startLine < 1) startLine = 1
    if (endLine < startLine) endLine = startLine
    const item = {
      ref: Number.isFinite(Number(c.ref)) ? Math.trunc(Number(c.ref)) : out.length + 1,
      fileId, path: String(c.path || ''), startLine, endLine, quote,
    }
    if (c.note != null && String(c.note).trim()) item.note = String(c.note).trim()
    out.push(item)
  }
  out.sort((a, b) => a.ref - b.ref)
  // ref 保持原始顺序；如果缺失/重复，用 1..n 兜底
  const seen = new Set()
  let need = false
  for (const c of out) { if (!Number.isInteger(c.ref) || c.ref < 1 || seen.has(c.ref)) need = true; seen.add(c.ref) }
  if (need) out.forEach((c, i) => { c.ref = i + 1 })
  return out
}

function mapFileRow(row) {
  if (!row) return null
  return {
    id: row.id, path: row.path, name: row.name, ext: row.ext, size: row.size,
    lineCount: row.line_count, status: row.status, parsedAt: row.parsed_at ?? null,
    modifiedAt: row.mtime_ms ? new Date(row.mtime_ms).toISOString() : null,
    summary: row.summary ?? null,
    keyPoints: safeJsonParse(row.key_points, []),
    aiTags: safeJsonParse(row.ai_tags, []),
    aiCategory: row.ai_category ?? null,
    needsOcr: !!row.needs_ocr,
    error: row.error ?? null,
  }
}

function mapPageRow(row, full = true) {
  if (!row) return null
  const citations = safeJsonParse(row.sources, [])
  const base = {
    id: row.id, slug: row.slug, title: row.title, category: row.category,
    categoryLabel: categoryLabel(row.category), tags: safeJsonParse(row.tags, []),
    summary: row.summary || '', sourceCount: citations.length,
    createdAt: row.created_at, updatedAt: row.updated_at, version: row.version,
    filePath: row.file_path,
  }
  // list 结果不带正文；详情带。
  base._citations = citations
  base._content = row.content || ''
  if (!full) {
    return base
  }
  return { ...base, content: base._content, citations }
}

function pageForApi(row, full = true) {
  const m = mapPageRow(row, full)
  if (!m) return null
  delete m._citations
  delete m._content
  if (full) { m.content = row.content || ''; m.citations = safeJsonParse(row.sources, []) }
  return m
}

function draftSummaryFromRow(row, db) {
  if (!row) return null
  const citations = safeJsonParse(row.sources, [])
  const meta = safeJsonParse(row.meta, {})
  let slug = null
  if (row.kind === 'update') slug = row.target_slug || null
  else if (row.kind === 'new' || row.kind === 'note') slug = slugify(row.title || 'untitled')
  let targetTitle = null
  if (row.target_slug) {
    const p = db.prepare('SELECT title FROM pages WHERE slug = ?').get(row.target_slug)
    targetTitle = p ? p.title : null
  }
  const slugExists = (row.kind === 'new' || row.kind === 'note') && slug
    ? !!db.prepare('SELECT 1 AS x FROM pages WHERE slug = ?').get(slug)
    : false
  const summaryText = String(row.summary || '').trim()
  const excerpt = plainExcerpt(summaryText || row.content || '', 220)
  return {
    id: row.id, title: row.title, kind: row.kind,
    kindLabel: DRAFT_KIND_LABELS[row.kind] || row.kind,
    category: row.category ?? null,
    categoryLabel: row.category ? categoryLabel(row.category) : null,
    targetSlug: row.target_slug ?? null, targetTitle,
    tags: safeJsonParse(row.tags, []), summary: summaryText,
    status: row.status, origin: row.origin || 'ai',
    createdAt: row.created_at, updatedAt: row.updated_at, reviewedAt: row.reviewed_at ?? null,
    sourceCount: citations.length,
    confidence: typeof meta.confidence === 'number' ? meta.confidence : null,
    excerpt, filePath: row.file_path, slugExists, slug,
  }
}

function draftDetailFromRow(row, db) {
  const summary = draftSummaryFromRow(row, db)
  if (!summary) return null
  return {
    ...summary,
    content: row.content || '',
    citations: safeJsonParse(row.sources, []),
    meta: safeJsonParse(row.meta, {}),
  }
}

async function dirSize(dir) {
  let total = 0
  async function walk(d) {
    let entries
    try { entries = await fs.readdir(d, { withFileTypes: true }) } catch { return }
    for (const ent of entries) {
      const p = path.join(d, ent.name)
      try {
        if (ent.isDirectory()) await walk(p)
        else if (ent.isFile()) total += (await fs.stat(p)).size
      } catch { /* ignore */ }
    }
  }
  await walk(dir)
  return total
}

export class KnowledgeStore {
  constructor({ id, storagePath, name, description = '', createdAt, updatedAt }) {
    this.id = String(id)
    this.storagePath = path.resolve(String(storagePath))
    this._ensureLayoutSync()
    this._zeroScans = []
    this.config = this._loadOrInitConfig({ name, description, createdAt, updatedAt })
    this.db = openDatabase(this.storagePath)
    const m = (key, val) => { if (readMeta(this.db, key) == null) writeMeta(this.db, key, val) }
    m('kb_id', this.id); m('name', this.config.name); m('description', this.config.description || '')
    m('created_at', this.config.createdAt); m('updated_at', this.config.updatedAt)
    this._scans = new Map()
  }

  _ensureLayoutSync() {
    const dirs = ['wiki', 'cache/parsed', 'cache/thumbnails', 'drafts', 'history', 'logs', ...CATEGORIES_DIRS.map((c) => `wiki/${c}`)]
    for (const d of dirs) fsSync.mkdirSync(path.join(this.storagePath, d), { recursive: true })
  }

  _configPath() { return path.join(this.storagePath, 'config.yaml') }
  _dbPath() { return path.join(this.storagePath, 'knowledge.db') }
  _cacheDir() { return path.join(this.storagePath, 'cache', 'parsed') }
  _wikiDir() { return path.join(this.storagePath, 'wiki') }
  _draftsDir() { return path.join(this.storagePath, 'drafts') }
  _historyDir() { return path.join(this.storagePath, 'history') }

  _loadOrInitConfig({ name, description, createdAt, updatedAt }) {
    const now = nowIso()
    const defaults = {
      version: 1, id: this.id, name: String(name || '未命名知识库').trim() || '未命名知识库',
      description: String(description || ''), createdAt: createdAt || now, updatedAt: updatedAt || now,
      settings: DEFAULT_SETTINGS(),
    }
    let cfg = defaults
    if (fsSync.existsSync(this._configPath())) {
      try {
        const parsed = YAML.parse(fsSync.readFileSync(this._configPath(), 'utf8')) || {}
        cfg = deepMerge(defaults, parsed)
      } catch (err) {
        throw new AppError('CONFIG_INVALID', `知识库配置 config.yaml 无法解析：${err.message}`, 500)
      }
      cfg.id = this.id
      cfg.settings = deepMerge(DEFAULT_SETTINGS(), cfg.settings || {})
    } else {
      fsSync.writeFileSync(this._configPath(), YAML.stringify(cfg, { lineWidth: 0 }), 'utf8')
    }
    return cfg
  }

  _settings() {
    return this.config.settings || DEFAULT_SETTINGS()
  }

  _parseSettings() {
    const s = this._settings().parse || {}
    return {
      maxFileMb: clampInt(s.maxFileMb, 1, 100, 25),
      maxTextChars: clampInt(s.maxTextChars, 5000, 2000000, 600000),
    }
  }

  _scanSettings() {
    return { ...this._parseSettings(), maxFiles: 5000 }
  }

  async _touchConfig() {
    this.config.updatedAt = nowIso()
    writeMeta(this.db, 'updated_at', this.config.updatedAt)
    try { await atomicWrite(this._configPath(), YAML.stringify(this.config, { lineWidth: 0 })) } catch { /* 配置写失败不阻断主操作 */ }
  }

  async updateInfo({ name, description }) {
    if (name !== undefined) {
      const n = String(name || '').trim()
      if (!n) throw new AppError('INVALID_NAME', '知识库名称不能为空。', 400)
      if (n.length > 80) throw new AppError('INVALID_NAME', '知识库名称不能超过 80 个字符。', 400)
      this.config.name = n
    }
    if (description !== undefined) this.config.description = String(description || '').trim().slice(0, 500)
    await this._touchConfig()
    writeMeta(this.db, 'name', this.config.name)
    writeMeta(this.db, 'description', this.config.description)
    return this.getInfo()
  }

  getInfo() {
    const counts = this.getCounts()
    return {
      id: this.id, name: this.config.name, description: this.config.description || '',
      storagePath: this.storagePath, createdAt: this.config.createdAt, updatedAt: this.config.updatedAt,
      counts,
    }
  }

  getSettingsInfo() {
    const p = this._parseSettings()
    const ai = this._settings().ai || {}
    return {
      settings: {
        parse: { maxFileMb: p.maxFileMb, maxTextChars: p.maxTextChars },
        ai: { mode: ai.mode === 'custom' ? 'custom' : 'inherit', provider: ai.provider || '', model: ai.model || '' },
      },
      storagePath: this.storagePath, configPath: this._configPath(),
    }
  }

  async saveSettings(patch = {}) {
    const next = deepMerge(this._settings(), {})
    if (patch.parse && typeof patch.parse === 'object') {
      if (patch.parse.maxFileMb !== undefined) next.parse.maxFileMb = clampInt(patch.parse.maxFileMb, 1, 100, 25)
      if (patch.parse.maxTextChars !== undefined) next.parse.maxTextChars = clampInt(patch.parse.maxTextChars, 5000, 2000000, 600000)
    }
    if (patch.ai && typeof patch.ai === 'object') {
      const mode = patch.ai.mode === 'custom' ? 'custom' : 'inherit'
      next.ai = {
        mode,
        provider: mode === 'custom' ? String(patch.ai.provider ?? this._settings().ai.provider ?? '').trim() : '',
        model: mode === 'custom' ? String(patch.ai.model ?? this._settings().ai.model ?? '').trim() : '',
      }
    }
    next.limits = { ...DEFAULT_SETTINGS().limits, ...(next.limits || {}) }
    this.config.settings = next
    await this._touchConfig()
    return this.getSettingsInfo()
  }

  getCounts() {
    const db = this.db
    const one = (sql, ...args) => db.prepare(sql).get(...args)?.c || 0
    return {
      files: one("SELECT COUNT(*) AS c FROM files WHERE status = 'indexed'"),
      pages: one('SELECT COUNT(*) AS c FROM pages'),
      draftsPending: one("SELECT COUNT(*) AS c FROM drafts WHERE status = 'pending'"),
      sources: one('SELECT COUNT(*) AS c FROM sources'),
      unsupported: one("SELECT COUNT(*) AS c FROM files WHERE status IN ('unsupported','error')"),
      needsOcr: one("SELECT COUNT(*) AS c FROM files WHERE status = 'needs_ocr'"),
    }
  }

  async getOverview() {
    const db = this.db
    const knowledge = this.getInfo()
    const totalChars = db.prepare("SELECT COALESCE(SUM(LENGTH(content)), 0) AS c FROM files WHERE status = 'indexed'").get().c
    let words = 0
    try {
      const rows = db.prepare("SELECT content FROM files WHERE status = 'indexed'").all()
      for (const r of rows) {
        const text = r.content || ''
        const han = (text.match(/[\u3400-\u9fff]/g) || []).length
        const ascii = (text.match(/[A-Za-z0-9]+/g) || []).length
        words += han + ascii
      }
    } catch { words = Math.round(totalChars / 2) }
    const pendingDrafts = db.prepare("SELECT COUNT(*) AS c FROM drafts WHERE status = 'pending' AND kind <> 'conflict'").get().c
    const pendingConflicts = db.prepare("SELECT COUNT(*) AS c FROM drafts WHERE status = 'pending' AND kind = 'conflict'").get().c
    const summarized = db.prepare("SELECT COUNT(*) AS c FROM files WHERE status = 'indexed' AND summary IS NOT NULL AND summary <> ''").get().c
    const classified = db.prepare("SELECT COUNT(*) AS c FROM files WHERE status = 'indexed' AND ai_category IS NOT NULL AND ai_category <> ''").get().c
    const indexedAt = db.prepare("SELECT MAX(parsed_at) AS t FROM files WHERE status = 'indexed'").get().t || null
    const storageBytes = await dirSize(this.storagePath)
    const recent = []
    for (const p of db.prepare('SELECT id, slug, title, category, updated_at FROM pages ORDER BY updated_at DESC LIMIT 6').all()) {
      recent.push({ type: 'page', id: p.id, slug: p.slug, title: p.title, at: p.updated_at, subtitle: `${categoryLabel(p.category)} · ${p.slug}` })
    }
    for (const d of db.prepare('SELECT id, title, kind, status, updated_at FROM drafts ORDER BY updated_at DESC LIMIT 6').all()) {
      const st = d.status === 'pending' ? '待确认' : d.status === 'approved' ? '已采纳' : '已忽略'
      recent.push({ type: 'draft', id: d.id, title: d.title, at: d.updated_at, subtitle: `${DRAFT_KIND_LABELS[d.kind] || d.kind} · ${st}` })
    }
    for (const f of db.prepare("SELECT id, name, ext, parsed_at FROM files WHERE status = 'indexed' AND parsed_at IS NOT NULL ORDER BY parsed_at DESC LIMIT 6").all()) {
      recent.push({ type: 'file', id: f.id, title: f.name, at: f.parsed_at, subtitle: `已索引 · ${String(f.ext || '').replace(/^\./, '').toUpperCase() || 'FILE'}` })
    }
    recent.sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime())
    const activeRow = db.prepare("SELECT * FROM jobs WHERE status IN ('queued','running','pausing','paused') ORDER BY created_at DESC LIMIT 1").get()
    return {
      knowledge, stats: {
        files: knowledge.counts.files, pages: knowledge.counts.pages, sources: knowledge.counts.sources,
        words, totalChars, pendingDrafts, pendingConflicts, summarized, classified, indexedAt, storageBytes,
      },
      recent: recent.slice(0, 8),
      activeJob: activeRow ? mapJobRow(activeRow) : null,
    }
  }

  async getStorageBytes() { return dirSize(this.storagePath) }

  search(rawQuery, rawLimit) {
    return searchKnowledge(this, rawQuery, rawLimit)
  }

  // ---------------------------------------------------------------- sources

  _sourceConfigsFromRows(rows) {
    return rows.map((r) => ({
      id: r.id, kind: r.kind, path: r.path, includeSubdirectories: !!r.include_subdirs,
      excludePatterns: safeJsonParse(r.exclude_patterns, []),
    }))
  }

  getAllSourceConfigs() {
    return this._sourceConfigsFromRows(this.db.prepare('SELECT * FROM sources ORDER BY added_at ASC').all())
  }

  async _pruneScans() {
    const now = Date.now()
    for (const [id, s] of this._scans) if (s.expiresAt <= now) this._scans.delete(id)
    if (this._scans.size > 8) {
      const sorted = [...this._scans.entries()].sort((a, b) => a[1].createdAt - b[1].createdAt)
      while (this._scans.size > 5) this._scans.delete(sorted.shift()[0])
    }
  }

  async scanSources(rawItems) {
    await this._pruneScans()
    const settings = this._scanSettings()
    const collected = await collectCandidates(rawItems, settings)
    const existingRows = this.db.prepare('SELECT id, path, hash, status FROM files').all()
    const existingByPath = new Map(existingRows.map((r) => [pathKey(r.path), r]))
    const owners = new Map()
    for (const r of existingRows) {
      if (r.hash && (r.status === 'indexed' || r.status === 'needs_ocr') && !owners.has(r.hash)) owners.set(r.hash, r.path)
    }
    const toHash = collected.files.filter((f) => !existingByPath.has(pathKey(f.path)) && (f.scanStatus === 'supported' || f.scanStatus === 'needs_ocr'))
    await hashCandidates(toHash)
    for (const f of collected.files) {
      const existing = existingByPath.get(pathKey(f.path))
      if (existing) { f.status = 'already_indexed'; f.duplicateOf = existing.path; continue }
      if (f.scanStatus === 'unsupported') { f.status = 'unsupported'; continue }
      if (f.hash && owners.has(f.hash) && pathKey(owners.get(f.hash)) !== pathKey(f.path)) { f.status = 'duplicate'; f.duplicateOf = owners.get(f.hash); continue }
      f.status = f.scanStatus === 'needs_ocr' ? 'needs_ocr' : 'supported'
      if (f.hash && !owners.has(f.hash)) owners.set(f.hash, f.path)
    }
    const summary = summarizePreview(collected.files, collected.excluded)
    const scanId = newId('scan')
    const expiresAt = Date.now() + 30 * 60 * 1000
    this._scans.set(scanId, {
      id: scanId, createdAt: Date.now(), expiresAt, settings,
      items: collected.items, files: collected.files, summary,
    })
    await this._pruneScans()
    return {
      scanId, summary,
      files: collected.files.map(publicScanFile),
      items: collected.items.map(({ itemIndex, ...rest }) => rest),
      warnings: collected.warnings,
      expiresAt: new Date(expiresAt).toISOString(),
    }
  }

  _sourceIdForItem(item, now) {
    const patterns = JSON.stringify(item.excludePatterns || [])
    const includeSub = item.kind === 'directory' && item.includeSubdirectories ? 1 : 0
    let row = this.db.prepare('SELECT * FROM sources WHERE kind = ? AND path = ? AND include_subdirs = ? AND exclude_patterns = ?').get(item.kind, item.path, includeSub, patterns)
    if (row) {
      this.db.prepare('UPDATE sources SET last_scanned_at = ? WHERE id = ?').run(now, row.id)
      return row.id
    }
    const id = newId('src')
    this.db.prepare('INSERT INTO sources (id, kind, path, include_subdirs, exclude_patterns, added_at, last_scanned_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(id, item.kind, item.path, includeSub, patterns, now, now)
    return id
  }

  _linkSourceFile(sourceId, fileId) {
    this.db.prepare('INSERT OR IGNORE INTO source_files (source_id, file_id) VALUES (?, ?)').run(sourceId, fileId)
  }

  _unlinkSourceFile(sourceId, fileId) {
    this.db.prepare('DELETE FROM source_files WHERE source_id = ? AND file_id = ?').run(sourceId, fileId)
  }

  _cachePath(fileId) { return path.join(this._cacheDir(), `${fileId}.txt`) }

  async _writeParsedCache(fileId, text) {
    try { await atomicWrite(this._cachePath(fileId), text) } catch { /* 缓存可再生，失败不阻断 */ }
  }

  async _removeParsedCache(fileId) {
    try { await fs.rm(this._cachePath(fileId), { force: true }) } catch {}
  }

  async _removeFileRow(row) {
    deleteFtsEntity(this.db, 'file', row.id)
    this.db.prepare('DELETE FROM files WHERE id = ?').run(row.id)
    await this._removeParsedCache(row.id)
  }

  _cleanAnalysesFields() {
    return { summary: null, key_points: '[]', ai_tags: '[]', ai_category: null }
  }

  /**
   * 解析候选文件并插入/更新 files 行（不负责建立 source 关联）。
   * 返回 { status:'indexed'|'needs_ocr'|'unsupported'|'error', error, id, cachedWarnings }。
   */
  async _ingestCandidate(cand, existingRow, settings) {
    const now = nowIso()
    const rowId = existingRow?.id || newId('fil')
    let outcome
    if (cand.scanStatus === 'unsupported') {
      outcome = { status: 'unsupported', error: cand.reason || '暂不支持该格式' }
    } else if (cand.scanStatus === 'needs_ocr') {
      outcome = { status: 'needs_ocr', error: cand.reason || '需要 OCR 识别' }
    } else {
      let parsed
      try {
        parsed = await parseFile(cand.path, { maxTextChars: settings.maxTextChars })
        if (parsed && parsed.needsOcr) {
          outcome = { status: 'needs_ocr', error: (parsed.warnings && parsed.warnings[0]) || '未提取到文字层，可能需要 OCR' }
        } else {
          outcome = { status: 'indexed', error: null, content: String(parsed?.text ?? ''), warnings: parsed?.warnings || [] }
        }
      } catch (err) {
        const message = (err && err.message) || '解析失败'
        outcome = { status: 'error', error: message }
      }
    }
    const nowBase = {
      path: cand.path, name: cand.name, ext: cand.ext, size: cand.size || 0, mtime_ms: cand.mtimeMs || 0,
      hash: cand.hash || existingRow?.hash || null, updated_at: now,
    }
    if (outcome.status === 'indexed') {
      const content = outcome.content || ''
      const lineCount = content ? content.split('\n').length : 0
      const fields = {
        ...nowBase, ...this._cleanAnalysesFields(), status: 'indexed', error: null, content,
        line_count: lineCount, needs_ocr: 0,
      }
      if (!existingRow) {
        this.db.prepare(`INSERT INTO files (id, path, name, ext, size, mtime_ms, hash, status, error, content, line_count, needs_ocr, parsed_at, summary, key_points, ai_tags, ai_category, duplicate_of, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(rowId, fields.path, fields.name, fields.ext, fields.size, fields.mtime_ms, fields.hash, fields.status, fields.error, fields.content, fields.line_count, fields.needs_ocr, now, fields.summary, fields.key_points, fields.ai_tags, fields.ai_category, null, now, now)
      } else {
        this._updateFileFields(rowId, { ...fields, parsed_at: now })
      }
      this.db.prepare('UPDATE files SET parsed_at = ? WHERE id = ?').run(now, rowId)
      await this._writeParsedCache(rowId, content)
      replaceFtsEntity(this.db, 'file', rowId, `${cand.name} ${toPosix(cand.path)}`, content)
      return { status: 'indexed', error: null, id: rowId, warnings: outcome.warnings || [] }
    }
    // 占位 / 错误
    const isOcr = outcome.status === 'needs_ocr'
    const fields = {
      ...nowBase, ...this._cleanAnalysesFields(), status: outcome.status, error: outcome.error || null,
      content: '', line_count: 0, needs_ocr: isOcr ? 1 : 0,
    }
    deleteFtsEntity(this.db, 'file', rowId)
    if (!existingRow) {
      this.db.prepare(`INSERT INTO files (id, path, name, ext, size, mtime_ms, hash, status, error, content, line_count, needs_ocr, parsed_at, summary, key_points, ai_tags, ai_category, duplicate_of, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(rowId, fields.path, fields.name, fields.ext, fields.size, fields.mtime_ms, fields.hash, fields.status, fields.error, fields.content, fields.line_count, fields.needs_ocr, now, fields.summary, fields.key_points, fields.ai_tags, fields.ai_category, null, now, now)
    } else {
      this._updateFileFields(rowId, { ...fields, parsed_at: now })
    }
    await this._removeParsedCache(rowId)
    return { status: outcome.status, error: outcome.error || null, id: rowId }
  }

  _updateFileFields(fileId, fields) {
    const allowed = new Set(['path', 'name', 'ext', 'size', 'mtime_ms', 'hash', 'status', 'error', 'content', 'line_count', 'needs_ocr', 'parsed_at', 'summary', 'key_points', 'ai_tags', 'ai_category', 'updated_at'])
    const keys = Object.keys(fields).filter((k) => allowed.has(k) && fields[k] !== undefined)
    if (!keys.length) return
    const sql = `UPDATE files SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`
    this.db.prepare(sql).run(...keys.map((k) => fields[k]), fileId)
  }

  async commitScan(scanId) {
    const scan = this._scans.get(String(scanId || ''))
    if (!scan) throw new AppError('SCAN_EXPIRED', '扫描结果已过期或不存在，请重新扫描。', 404)
    if (Date.now() > scan.expiresAt) { this._scans.delete(scan.scanId); throw new AppError('SCAN_EXPIRED', '扫描结果已过期，请重新扫描。', 404) }
    const now = nowIso()
    const settings = this._parseSettings()
    const sourceByIndex = new Map()
    for (const item of scan.items) sourceByIndex.set(item.itemIndex, this._sourceIdForItem(item, now))
    const result = { indexed: 0, skipped: 0, alreadyIndexed: 0, duplicates: 0, unsupported: 0, needsOcr: 0, errors: [] }
    for (const f of scan.files) {
      const sourceIds = (f.itemIndexes || []).map((i) => sourceByIndex.get(i)).filter(Boolean)
      if (!sourceIds.length) continue
      if (f.status === 'duplicate') { result.duplicates++; result.skipped++; continue }
      if (f.status === 'already_indexed') {
        const existing = this.db.prepare('SELECT id FROM files WHERE path = ?').get(f.path)
        if (existing) { for (const sid of sourceIds) this._linkSourceFile(sid, existing.id) }
        result.alreadyIndexed++; result.skipped++; continue
      }
      let hash = f.hash
      if (f.status === 'supported' && !hash) {
        await hashCandidates([f])
        hash = f.hash
      }
      const existing = this.db.prepare('SELECT * FROM files WHERE path = ?').get(f.path)
      const outcome = await this._ingestCandidate({ ...f, hash }, existing, settings)
      for (const sid of sourceIds) this._linkSourceFile(sid, outcome.id)
      if (outcome.status === 'indexed') result.indexed++
      else if (outcome.status === 'needs_ocr') result.needsOcr++
      else if (outcome.status === 'unsupported') result.unsupported++
      else if (outcome.status === 'error') result.errors.push({ path: f.path, message: outcome.error || '解析失败' })
    }
    // 来源即使 0 个文件也已更新 last_scanned_at
    this._scans.delete(scan.scanId)
    await this._touchConfig()
    return result
  }

  async getSources() {
    const db = this.db
    const rows = db.prepare('SELECT * FROM sources ORDER BY added_at ASC').all()
    const countRows = db.prepare('SELECT sf.source_id AS sid, f.status AS status, COUNT(*) AS c FROM source_files sf JOIN files f ON f.id = sf.file_id GROUP BY sf.source_id, f.status').all()
    const bySource = new Map()
    for (const r of countRows) {
      if (!bySource.has(r.sid)) bySource.set(r.sid, {})
      bySource.get(r.sid)[r.status] = (bySource.get(r.sid)[r.status] || 0) + r.c
    }
    const sources = rows.map((r) => {
      const c = bySource.get(r.id) || {}
      const fileCount = Object.values(c).reduce((a, b) => a + b, 0)
      let missing = false
      try { fsSync.accessSync(r.path) } catch { missing = true }
      return {
        id: r.id, kind: r.kind, path: r.path,
        includeSubdirectories: !!r.include_subdirs,
        excludePatterns: safeJsonParse(r.exclude_patterns, []),
        addedAt: r.added_at, lastScannedAt: r.last_scanned_at ?? null,
        fileCount, indexedCount: c.indexed || 0, duplicateCount: 0,
        needsOcrCount: c.needs_ocr || 0, unsupportedCount: (c.unsupported || 0) + (c.error || 0),
        missing,
      }
    })
    const files = db.prepare('SELECT * FROM files ORDER BY status, path').all().map(mapFileRow)
    // 每个文件被哪些来源引用（source_files 关联表）：界面按来源筛选文件时以此为准。
    const links = db.prepare('SELECT source_id AS sid, file_id AS fid FROM source_files').all()
    const sourceIdsByFile = new Map()
    for (const l of links) {
      if (!sourceIdsByFile.has(l.fid)) sourceIdsByFile.set(l.fid, [])
      sourceIdsByFile.get(l.fid).push(l.sid)
    }
    for (const f of files) f.sourceIds = sourceIdsByFile.get(f.id) || []
    const total = { indexed: 0, unsupported: 0, needsOcr: 0, duplicates: 0 }
    for (const s of sources) { total.indexed += s.indexedCount; total.unsupported += s.unsupportedCount; total.needsOcr += s.needsOcrCount }
    return {
      sources, files,
      stats: { discovered: files.length, indexed: files.filter((f) => f.status === 'indexed').length, duplicates: 0, unsupported: files.filter((f) => f.status === 'unsupported' || f.status === 'error').length, needsOcr: files.filter((f) => f.status === 'needs_ocr').length, excluded: 0 },
    }
  }

  async removeSource(sourceId) {
    const row = this.db.prepare('SELECT * FROM sources WHERE id = ?').get(sourceId)
    if (!row) throw new AppError('SOURCE_NOT_FOUND', '找不到该数据来源。', 404)
    const linked = this.db.prepare('SELECT file_id FROM source_files WHERE source_id = ?').all(sourceId).map((r) => r.file_id)
    this.db.prepare('DELETE FROM sources WHERE id = ?').run(sourceId)
    let filesRemoved = 0
    for (const fid of linked) {
      const remain = this.db.prepare('SELECT COUNT(*) AS c FROM source_files WHERE file_id = ?').get(fid).c
      if (remain === 0) {
        const frow = this.db.prepare('SELECT * FROM files WHERE id = ?').get(fid)
        if (frow) { await this._removeFileRow(frow); filesRemoved++ }
      }
    }
    await this._touchConfig()
    return { removed: { sourceId, filesRemoved, filesKept: linked.length - filesRemoved }, ...(await this.getSources()) }
  }

  /**
   * 从知识库移除单个文件：只删除索引、解析缓存与 AI 分析结果，不删除、不修改原始文件。
   * - 目录来源：自动追加一条锚定到来源根的排除规则（相对路径的字面 glob），重新扫描也不会再次收录；
   * - 单文件来源：直接移除该来源记录；
   * - 文件同时被其他来源引用时，这些来源也会被排除或移除，保证“删除”之后不会因重新扫描复活。
   */
  async removeFile(fileId) {
    const res = await this._removeFileOne(fileId)
    await this._touchConfig()
    return { ...res, ...(await this.getSources()) }
  }

  /**
   * 批量移除文件索引：逐个复用单文件移除的排除规则逻辑；单个失败不影响其余项。
   * 只删除索引、解析缓存与 AI 分析结果，不删除或修改原始文件。
   */
  async removeFiles(rawFileIds) {
    const ids = Array.isArray(rawFileIds) ? rawFileIds.map((x) => String(x ?? '').trim()).filter(Boolean) : []
    if (!ids.length) throw new AppError('INVALID_PARAMS', '请至少选择一个要移除的文件。', 400)
    if (ids.length > 500) throw new AppError('INVALID_PARAMS', '一次最多移除 500 个文件。', 400)
    const removed = []
    const excludedPatterns = []
    const removedSourceIds = []
    const failures = []
    for (const fileId of [...new Set(ids)]) {
      try {
        const res = await this._removeFileOne(fileId)
        removed.push(res.removed)
        excludedPatterns.push(...res.excludedPatterns)
        removedSourceIds.push(...res.removedSourceIds)
      } catch (err) {
        failures.push({ fileId, code: (err && err.code) || 'INTERNAL_ERROR', message: (err && err.message) || '移除失败' })
      }
    }
    await this._touchConfig()
    return {
      removed, excludedPatterns, removedSourceIds: [...new Set(removedSourceIds)], failures,
      ...(await this.getSources()),
    }
  }

  async _removeFileOne(fileId) {
    const row = this.db.prepare('SELECT * FROM files WHERE id = ?').get(String(fileId || ''))
    if (!row) throw new AppError('FILE_NOT_FOUND', '找不到该文件记录（可能已被移除）。', 404)
    const linked = this.db.prepare('SELECT s.* FROM sources s JOIN source_files sf ON sf.source_id = s.id WHERE sf.file_id = ? ORDER BY s.added_at ASC').all(row.id)
    const excluded = []
    const removedSourceIds = []
    for (const src of linked) {
      if (src.kind === 'file') {
        this.db.prepare('DELETE FROM sources WHERE id = ?').run(src.id)
        removedSourceIds.push(src.id)
        continue
      }
      const rel = path.relative(src.path, row.path)
      if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) continue
      const patterns = safeJsonParse(src.exclude_patterns, [])
      const pattern = '/' + escapeGlobLiteral(toPosix(rel))
      if (patterns.includes(pattern)) continue
      const next = JSON.stringify([...patterns, pattern])
      // sources 对 (kind, path, include_subdirs, exclude_patterns) 有 UNIQUE 约束：
      // 若追加规则后与另一个等价来源撞车，把本来源的文件关联并入那个来源再删掉本来源。
      const conflict = this.db.prepare('SELECT id FROM sources WHERE kind = ? AND path = ? AND include_subdirs = ? AND exclude_patterns = ? AND id <> ?').get(src.kind, src.path, src.include_subdirs, next, src.id)
      if (conflict) {
        this.db.prepare('INSERT OR IGNORE INTO source_files (source_id, file_id) SELECT ?, file_id FROM source_files WHERE source_id = ?').run(conflict.id, src.id)
        this.db.prepare('DELETE FROM sources WHERE id = ?').run(src.id)
        removedSourceIds.push(src.id)
        continue
      }
      this.db.prepare('UPDATE sources SET exclude_patterns = ? WHERE id = ?').run(next, src.id)
      excluded.push({ sourceId: src.id, pattern })
    }
    await this._removeFileRow(row)
    return {
      removed: { fileId: row.id, path: row.path, name: row.name, status: row.status, error: row.error || null },
      excludedPatterns: excluded, removedSourceIds,
    }
  }

  async getFile(fileId, { maxChars = 500000 } = {}) {
    const row = this.db.prepare('SELECT * FROM files WHERE id = ?').get(fileId)
    if (!row) throw new AppError('FILE_NOT_FOUND', '找不到该文件记录（来源可能已被移除）。', 404)
    const content = row.content || ''
    const limit = clampInt(maxChars, 1000, 5000000, 500000)
    return { file: mapFileRow(row), content: content.slice(0, limit), truncated: content.length > limit }
  }

  async rescan({ sourceId = null, sourceIds = null } = {}) {
    const allSources = this.db.prepare('SELECT * FROM sources ORDER BY added_at ASC').all()
    let targets
    if (sourceId) targets = allSources.filter((s) => s.id === sourceId)
    else if (Array.isArray(sourceIds) && sourceIds.length) targets = allSources.filter((s) => sourceIds.includes(s.id))
    else targets = allSources
    if (sourceId && !targets.length) throw new AppError('SOURCE_NOT_FOUND', '找不到该数据来源。', 404)
    const settings = this._scanSettings()
    const counters = { added: 0, updated: 0, removed: 0, unchanged: 0, duplicates: 0, skipped: 0, errors: [] }
    for (const src of targets) {
      const cfg = { kind: src.kind, path: src.path, includeSubdirectories: !!src.include_subdirs, excludePatterns: safeJsonParse(src.exclude_patterns, []) }
      let collected
      try {
        collected = await collectCandidates([cfg], settings)
      } catch (err) {
        counters.errors.push({ sourceId: src.id, path: src.path, message: err.message || '扫描失败' })
        continue
      }
      const before = this.db.prepare('SELECT f.* FROM files f JOIN source_files sf ON sf.file_id = f.id WHERE sf.source_id = ?').all(src.id)
      const beforeByKey = new Map(before.map((r) => [pathKey(r.path), r]))
      const allRows = this.db.prepare('SELECT * FROM files').all()
      const rowByKey = new Map(allRows.map((r) => [pathKey(r.path), r]))
      const currentKeys = new Set()
      for (const cand of collected.files) {
        const key = pathKey(cand.path)
        currentKeys.add(key)
        let known = rowByKey.get(key) || null
        if (known) {
          this._linkSourceFile(src.id, known.id)
          let changed = known.size !== cand.size || Number(known.mtime_ms) !== Number(cand.mtimeMs)
          if (known.status === 'unsupported' && cand.scanStatus === 'unsupported') changed = false
          if (known.status === 'needs_ocr' && cand.scanStatus === 'needs_ocr') changed = false
          if (known.status === 'error') changed = true
          if (known.status === 'unsupported' && cand.scanStatus !== 'unsupported') changed = true
          if (known.status === 'needs_ocr' && cand.scanStatus === 'supported') changed = true
          if (!changed) { counters.unchanged++; continue }
          if (cand.scanStatus === 'supported' && !cand.hash) await hashCandidates([cand])
          const outcome = await this._ingestCandidate(cand, known, settings)
          if (outcome.status === 'error') counters.errors.push({ sourceId: src.id, path: cand.path, message: outcome.error || '解析失败' })
          else counters.updated++
          continue
        }
        // 全新路径
        if (cand.scanStatus === 'unsupported') {
          const outcome = await this._ingestCandidate(cand, null, settings)
          this._linkSourceFile(src.id, outcome.id)
          continue
        }
        if (cand.scanStatus === 'needs_ocr') {
          const outcome = await this._ingestCandidate(cand, null, settings)
          this._linkSourceFile(src.id, outcome.id)
          continue
        }
        if (!cand.hash) await hashCandidates([cand])
        if (cand.scanStatus !== 'supported') {
          const outcome = await this._ingestCandidate(cand, null, settings)
          this._linkSourceFile(src.id, outcome.id)
          continue
        }
        const owner = this.db.prepare("SELECT id, path FROM files WHERE hash = ? AND status = 'indexed' AND path <> ? LIMIT 1").get(cand.hash, cand.path)
        if (owner) { counters.duplicates++; continue }
        const outcome = await this._ingestCandidate(cand, null, settings)
        this._linkSourceFile(src.id, outcome.id)
        if (outcome.status === 'indexed') counters.added++
        else if (outcome.status === 'error') counters.errors.push({ sourceId: src.id, path: cand.path, message: outcome.error || '解析失败' })
      }
      // 本来源下已消失的文件
      for (const [key, row] of beforeByKey) {
        if (currentKeys.has(key)) continue
        this._unlinkSourceFile(src.id, row.id)
        const remain = this.db.prepare('SELECT COUNT(*) AS c FROM source_files WHERE file_id = ?').get(row.id).c
        if (remain === 0) { await this._removeFileRow(row); counters.removed++ }
      }
      this.db.prepare('UPDATE sources SET last_scanned_at = ? WHERE id = ?').run(nowIso(), src.id)
    }
    const ocrTotal = this.db.prepare("SELECT COUNT(*) AS c FROM files WHERE status = 'needs_ocr'").get().c
    const unsupportedTotal = this.db.prepare("SELECT COUNT(*) AS c FROM files WHERE status = 'unsupported'").get().c
    await this._touchConfig()
    return {
      added: counters.added, updated: counters.updated, removed: counters.removed, unchanged: counters.unchanged,
      duplicates: counters.duplicates, skipped: counters.skipped, needsOcr: ocrTotal, unsupported: unsupportedTotal,
      errors: counters.errors,
    }
  }

  async dedupe({ sourceIds = [] } = {}) {
    const rows = this.db.prepare('SELECT * FROM sources ORDER BY added_at ASC').all()
      .filter((r) => !Array.isArray(sourceIds) || !sourceIds.length || sourceIds.includes(r.id))
    if (!rows.length) return { groups: [], duplicateFiles: 0, scanned: 0 }
    const configs = rows.map((r) => ({ kind: r.kind, path: r.path, includeSubdirectories: !!r.include_subdirs, excludePatterns: safeJsonParse(r.exclude_patterns, []) }))
    const collected = await collectCandidates(configs, this._scanSettings())
    await hashCandidates(collected.files)
    const byHash = new Map()
    for (const f of collected.files) {
      if (!f.hash || (f.scanStatus !== 'supported' && f.scanStatus !== 'needs_ocr')) continue
      if (!byHash.has(f.hash)) byHash.set(f.hash, [])
      byHash.get(f.hash).push(f)
    }
    const groups = []
    let duplicateFiles = 0
    for (const [hash, files] of byHash) {
      if (files.length < 2) continue
      const sorted = [...files].sort((a, b) => a.path.localeCompare(b.path, 'zh-CN'))
      const keep = sorted[0]
      const keepRow = this.db.prepare('SELECT id FROM files WHERE path = ? AND status = ?').get(keep.path, 'indexed')
      groups.push({
        hash, size: keep.size || 0,
        keep: { path: keep.path, fileId: keepRow?.id || null },
        duplicates: sorted.slice(1).map((f) => ({ path: f.path })),
      })
      duplicateFiles += sorted.length - 1
    }
    groups.sort((a, b) => b.duplicates.length - a.duplicates.length)
    return { groups, duplicateFiles, scanned: collected.files.length }
  }

  // ---------------------------------------------------------------- pages

  _pageForApi(row, full = true) {
    const m = mapPageRow(row, full)
    if (!m) return null
    const citations = m._citations
    const content = m._content
    delete m._citations; delete m._content
    if (full) { m.content = content; m.citations = citations }
    return m
  }

  _uniqueSlug(title, ignoreSlug = null) {
    const base = slugify(title || 'untitled')
    let slug = base
    let i = 2
    while (true) {
      const row = this.db.prepare('SELECT slug FROM pages WHERE slug = ?').get(slug)
      if (!row || row.slug === ignoreSlug) return slug
      slug = `${base}-${i++}`
      if (i > 1000) { slug = `${base}-${Date.now().toString(36)}`; break }
    }
    return slug
  }

  _pageFilePath(category, slug) { return `wiki/${category}/${slug}.md` }

  async _snapshotPage(page) {
    const stamp = stampFor(new Date())
    const name = `v${String(page.version || 1).padStart(4, '0')}-${stamp}.md`
    const rel = `history/${page.slug}/${name}`
    await atomicWrite(path.join(this.storagePath, ...rel.split('/')), renderPageMarkdown(page))
    return rel
  }

  async _generateWikiIndex() {
    const rows = this.db.prepare('SELECT * FROM pages ORDER BY updated_at DESC').all().map((r) => pageForApi(r, false))
    const lines = [`# ${this.config.name} · 知识索引`, '']
    if (this.config.description) lines.push(`> ${this.config.description}`, '')
    lines.push(`共 ${rows.length} 个知识页面 · 最后更新：${nowIso()}`, '')
    if (!rows.length) lines.push('_还没有正式 Wiki 页面。可以在「待确认」中采纳 AI 草稿，或在知识库界面中手工新建。_', '')
    for (const cat of CATEGORIES) {
      const items = rows.filter((r) => r.category === cat.id)
      if (!items.length) continue
      lines.push(`## ${cat.label}（${items.length}）`, '')
      for (const p of items) {
        const summary = String(p.summary || '').replace(/\s+/g, ' ').trim()
        lines.push(`- [${p.title}](${cat.id}/${p.slug}.md)${summary ? ` — ${summary}` : ''}`)
      }
      lines.push('')
    }
    lines.push('---', '', '_本索引由知无不言自动维护；知识正文位于 wiki/ 下的 Markdown 文件中，可脱离 DSH 直接编辑。_', '')
    await atomicWrite(path.join(this._wikiDir(), 'index.md'), lines.join('\n'))
  }

  listPages() {
    const rows = this.db.prepare('SELECT * FROM pages ORDER BY updated_at DESC').all()
    const pages = rows.map((r) => this._pageForApi(r, false))
    const categories = CATEGORIES.map((c) => ({ ...c, count: pages.filter((p) => p.category === c.id).length }))
    return { pages, categories, total: pages.length }
  }

  getPage(slug) {
    const row = this.db.prepare('SELECT * FROM pages WHERE slug = ?').get(String(slug))
    if (!row) throw new AppError('PAGE_NOT_FOUND', '找不到该知识页面。', 404)
    return this._pageForApi(row, true)
  }

  async createPage(input = {}) {
    const title = String(input.title || '').trim()
    if (!title) throw new AppError('INVALID_TITLE', '知识页面标题不能为空。', 400)
    if (title.length > 160) throw new AppError('INVALID_TITLE', '标题过长（最多 160 个字符）。', 400)
    const category = normalizeCategory(input.category, 'topics')
    const content = String(input.content ?? '')
    const summary = String(input.summary ?? '').trim() || plainExcerpt(content.replace(/[#>*`\-\[\]()]/g, ' '), 160)
    const tags = parseTags(input.tags)
    const citations = coerceCitations(input.citations)
    const now = nowIso()
    const slug = this._uniqueSlug(title)
    const id = newId('pag')
    const version = 1
    const filePath = this._pageFilePath(category, slug)
    const page = { id, slug, title, category, tags, summary, content, citations, createdAt: now, updatedAt: now, version, filePath }
    await atomicWrite(path.join(this.storagePath, ...filePath.split('/')), renderPageMarkdown(page))
    await this._snapshotPage(page)
    try {
      this.db.prepare(`INSERT INTO pages (id, slug, title, category, tags, summary, content, sources, file_path, created_at, updated_at, version)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, slug, title, category, JSON.stringify(tags), summary, content, JSON.stringify(citations), filePath, now, now, version)
    } catch (err) {
      await fs.rm(path.join(this.storagePath, ...filePath.split('/')), { force: true }).catch(() => {})
      throw err
    }
    replaceFtsEntity(this.db, 'page', id, `${title} ${tags.join(' ')}`, `${summary}\n${content}`)
    await this._generateWikiIndex()
    await this._touchConfig()
    return this.getPage(slug)
  }

  async updatePage(slug, patch = {}) {
    const oldRow = this.db.prepare('SELECT * FROM pages WHERE slug = ?').get(String(slug))
    if (!oldRow) throw new AppError('PAGE_NOT_FOUND', '找不到该知识页面。', 404)
    const old = this._pageForApi(oldRow, true)
    const title = patch.title !== undefined ? String(patch.title || '').trim() : old.title
    if (!title) throw new AppError('INVALID_TITLE', '知识页面标题不能为空。', 400)
    if (title.length > 160) throw new AppError('INVALID_TITLE', '标题过长（最多 160 个字符）。', 400)
    const category = patch.category !== undefined ? normalizeCategory(patch.category, old.category) : old.category
    const content = patch.content !== undefined ? String(patch.content ?? '') : old.content
    const summary = patch.summary !== undefined ? String(patch.summary ?? '').trim() : old.summary
    const tags = patch.tags !== undefined ? parseTags(patch.tags) : old.tags
    const citations = patch.citations !== undefined ? coerceCitations(patch.citations) : old.citations
    const now = nowIso()
    const newPath = this._pageFilePath(category, slug)
    const page = {
      id: old.id, slug, title, category, tags, summary: summary || plainExcerpt(content.replace(/[#>*`\-\[\]()]/g, ' '), 160),
      content, citations, createdAt: old.createdAt, updatedAt: now, version: old.version + 1, filePath: newPath,
    }
    await atomicWrite(path.join(this.storagePath, ...newPath.split('/')), renderPageMarkdown(page))
    await this._snapshotPage(page)
    try {
      this.db.prepare('UPDATE pages SET title = ?, category = ?, tags = ?, summary = ?, content = ?, sources = ?, file_path = ?, updated_at = ?, version = ? WHERE id = ?')
        .run(page.title, page.category, JSON.stringify(page.tags), page.summary, page.content, JSON.stringify(page.citations), page.filePath, now, page.version, old.id)
    } catch (err) {
      await fs.rm(path.join(this.storagePath, ...newPath.split('/')), { force: true }).catch(() => {})
      throw err
    }
    if (old.filePath !== newPath) {
      try { await fs.rm(path.join(this.storagePath, ...old.filePath.split('/')), { force: true }) } catch {}
    }
    replaceFtsEntity(this.db, 'page', old.id, `${page.title} ${page.tags.join(' ')}`, `${page.summary}\n${page.content}`)
    await this._generateWikiIndex()
    await this._touchConfig()
    return this.getPage(slug)
  }

  /**
   * 删除知识页面：保留历史快照目录（可在 history/<slug>/ 下找回旧版本），
   * 删除 Wiki 目录中的 Markdown 文件、索引记录与全文检索条目，并重建 wiki/index.md。
   */
  async deletePage(slug) {
    const row = this.db.prepare('SELECT * FROM pages WHERE slug = ?').get(String(slug))
    if (!row) throw new AppError('PAGE_NOT_FOUND', '找不到该知识页面。', 404)
    const page = this._pageForApi(row, true)
    await this._snapshotPage(page)
    this.db.prepare('DELETE FROM pages WHERE id = ?').run(row.id)
    deleteFtsEntity(this.db, 'page', row.id)
    const abs = path.join(this.storagePath, ...String(row.file_path || this._pageFilePath(page.category, page.slug)).split('/'))
    try { await fs.rm(abs, { force: true }) } catch { /* 文件已不存在时忽略 */ }
    await this._generateWikiIndex()
    await this._touchConfig()
    return { deleted: true, slug: page.slug, title: page.title, historyKept: `history/${page.slug}` }
  }

  async getPageHistory(slug) {
    const row = this.db.prepare('SELECT id FROM pages WHERE slug = ?').get(String(slug))
    if (!row) throw new AppError('PAGE_NOT_FOUND', '找不到该知识页面。', 404)
    const dir = path.join(this._historyDir(), slug)
    let entries = []
    try { entries = await fs.readdir(dir, { withFileTypes: true }) } catch { entries = [] }
    const files = []
    for (const ent of entries) {
      if (!ent.isFile() || !ent.name.endsWith('.md')) continue
      const abs = path.join(dir, ent.name)
      const st = await fs.stat(abs).catch(() => null)
      if (!st) continue
      const vm = /^v(\d+)-/.exec(ent.name)
      let parsed = { frontmatter: {}, body: '' }
      try { parsed = parseMarkdownFile(await fs.readFile(abs, 'utf8')) } catch { parsed = { frontmatter: {}, body: '' } }
      const fm = parsed.frontmatter || {}
      const tags = Array.isArray(fm.tags) ? fm.tags.map((t) => String(t)) : []
      files.push({
        version: vm ? Number(vm[1]) : null, file: `history/${slug}/${ent.name}`, at: st.mtime.toISOString(), bytes: st.size,
        title: typeof fm.title === 'string' ? fm.title : '', summary: typeof fm.summary === 'string' ? fm.summary : '',
        tags, content: String(parsed.body ?? ''), _m: st.mtimeMs,
      })
    }
    files.sort((a, b) => b._m - a._m)
    return files.map(({ _m, ...rest }) => rest)
  }

  // --------------------------------------------------------------- drafts

  async _writeDraftFile(row) {
    const d = {
      id: row.id, title: row.title, kind: row.kind, status: row.status, category: row.category,
      targetSlug: row.target_slug, tags: safeJsonParse(row.tags, []), summary: row.summary || '',
      origin: row.origin || 'ai', createdAt: row.created_at, updatedAt: row.updated_at,
      reviewedAt: row.reviewed_at ?? null, citations: safeJsonParse(row.sources, []), content: row.content || '',
    }
    const rel = row.file_path || `drafts/${row.id}.md`
    await atomicWrite(path.join(this.storagePath, ...rel.split('/')), renderDraftMarkdown(d))
    if (!row.file_path) this.db.prepare('UPDATE drafts SET file_path = ? WHERE id = ?').run(rel, row.id)
  }

  async createDraft(spec = {}) {
    const kind = DRAFT_KINDS.includes(spec.kind) ? spec.kind : 'new'
    const title = String(spec.title || '').trim()
    if (!title) throw new AppError('INVALID_TITLE', '草稿标题不能为空。', 400)
    if (title.length > 180) throw new AppError('INVALID_TITLE', '标题过长（最多 180 个字符）。', 400)
    let targetSlug = null
    if (kind === 'update') {
      targetSlug = String(spec.targetSlug || '').trim()
      if (!targetSlug) throw new AppError('TARGET_REQUIRED', '更新建议必须指定目标页面。', 400)
      const target = this.db.prepare('SELECT slug FROM pages WHERE slug = ?').get(targetSlug)
      if (!target) throw new AppError('TARGET_NOT_FOUND', '更新建议指向的知识页面不存在。', 404)
    }
    const category = kind === 'conflict' ? null : normalizeCategory(spec.category, kind === 'update' ? (this.db.prepare('SELECT category FROM pages WHERE slug = ?').get(targetSlug)?.category || 'topics') : 'topics')
    const now = nowIso()
    const id = newId('drf')
    const tags = parseTags(spec.tags)
    const summary = String(spec.summary ?? '').trim()
    const content = String(spec.content ?? '')
    const citations = coerceCitations(spec.citations || spec.sources)
    const meta = { ...(spec.meta && typeof spec.meta === 'object' ? spec.meta : {}) }
    if (typeof spec.confidence === 'number' && Number.isFinite(spec.confidence)) meta.confidence = spec.confidence
    if (Array.isArray(spec.openQuestions) && spec.openQuestions.length) meta.openQuestions = spec.openQuestions
    const origin = spec.origin === 'chat' || spec.origin === 'human' ? spec.origin : 'ai'
    const filePath = `drafts/${id}.md`
    const row = {
      id, title, kind, category, target_slug: targetSlug, tags: JSON.stringify(tags), summary,
      content, sources: JSON.stringify(citations), status: 'pending', origin, meta: JSON.stringify(meta), file_path: filePath,
      created_at: now, updated_at: now, reviewed_at: null,
    }
    this.db.prepare(`INSERT INTO drafts (id, title, kind, category, target_slug, tags, summary, content, sources, status, origin, meta, file_path, created_at, updated_at, reviewed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(row.id, row.title, row.kind, row.category, row.target_slug, row.tags, row.summary, row.content, row.sources, row.status, row.origin, row.meta, row.file_path, row.created_at, row.updated_at, null)
    await this._writeDraftFile(row)
    replaceFtsEntity(this.db, 'draft', id, `${title} ${tags.join(' ')}`, `${summary}\n${content}`)
    await this._touchConfig()
    return draftDetailFromRow(this.db.prepare('SELECT * FROM drafts WHERE id = ?').get(id), this.db)
  }

  _draftCounts() {
    const counts = { pending: 0, approved: 0, rejected: 0, new: 0, update: 0, conflict: 0, note: 0 }
    for (const r of this.db.prepare('SELECT status, kind, COUNT(*) AS c FROM drafts GROUP BY status, kind').all()) {
      counts[r.status] = (counts[r.status] || 0) + r.c
      counts[r.kind] = (counts[r.kind] || 0) + r.c
    }
    return counts
  }

  listDrafts(status = 'pending') {
    const st = String(status || 'pending')
    let rows
    if (st === 'all') rows = this.db.prepare('SELECT * FROM drafts ORDER BY updated_at DESC').all()
    else if (DRAFT_STATUSES.includes(st)) rows = this.db.prepare('SELECT * FROM drafts WHERE status = ? ORDER BY updated_at DESC').all(st)
    else throw new AppError('INVALID_STATUS', '无效的草稿状态筛选。', 400)
    return { drafts: rows.map((r) => draftSummaryFromRow(r, this.db)), counts: this._draftCounts() }
  }

  getDraft(id) {
    const row = this.db.prepare('SELECT * FROM drafts WHERE id = ?').get(String(id))
    if (!row) throw new AppError('DRAFT_NOT_FOUND', '找不到该草稿。', 404)
    return draftDetailFromRow(row, this.db)
  }

  async updateDraft(id, patch = {}) {
    const row = this.db.prepare('SELECT * FROM drafts WHERE id = ?').get(String(id))
    if (!row) throw new AppError('DRAFT_NOT_FOUND', '找不到该草稿。', 404)
    if (row.status !== 'pending') throw new AppError('DRAFT_NOT_PENDING', '该草稿已处理，不能再编辑。', 409)
    const kind = row.kind
    let title = patch.title !== undefined ? String(patch.title || '').trim() : row.title
    if (!title) throw new AppError('INVALID_TITLE', '草稿标题不能为空。', 400)
    if (title.length > 180) throw new AppError('INVALID_TITLE', '标题过长（最多 180 个字符）。', 400)
    let category = row.category
    if (kind !== 'conflict') category = normalizeCategory(patch.category !== undefined ? patch.category : row.category, 'topics')
    let targetSlug = row.target_slug
    if (kind === 'update' && patch.targetSlug !== undefined) {
      const cand = String(patch.targetSlug || '').trim()
      if (!cand) throw new AppError('TARGET_REQUIRED', '更新建议必须指定目标页面。', 400)
      const t = this.db.prepare('SELECT slug FROM pages WHERE slug = ?').get(cand)
      if (!t) throw new AppError('TARGET_NOT_FOUND', '目标知识页面不存在。', 404)
      targetSlug = cand
    }
    const tags = patch.tags !== undefined ? parseTags(patch.tags) : safeJsonParse(row.tags, [])
    const summary = patch.summary !== undefined ? String(patch.summary ?? '').trim() : row.summary
    const content = patch.content !== undefined ? String(patch.content ?? '') : row.content
    const citations = patch.citations !== undefined ? coerceCitations(patch.citations) : safeJsonParse(row.sources, [])
    let meta = { ...safeJsonParse(row.meta, {}) }
    if (patch.meta && typeof patch.meta === 'object') meta = { ...meta, ...patch.meta }
    const now = nowIso()
    this.db.prepare('UPDATE drafts SET title = ?, category = ?, target_slug = ?, tags = ?, summary = ?, content = ?, sources = ?, meta = ?, updated_at = ? WHERE id = ?')
      .run(title, category, targetSlug, JSON.stringify(tags), summary, content, JSON.stringify(citations), JSON.stringify(meta), now, row.id)
    const next = this.db.prepare('SELECT * FROM drafts WHERE id = ?').get(row.id)
    await this._writeDraftFile(next)
    replaceFtsEntity(this.db, 'draft', row.id, `${title} ${tags.join(' ')}`, `${summary}\n${content}`)
    await this._touchConfig()
    return draftDetailFromRow(this.db.prepare('SELECT * FROM drafts WHERE id = ?').get(row.id), this.db)
  }

  async approveDraft(id, overrides = {}) {
    const before = this.db.prepare('SELECT * FROM drafts WHERE id = ?').get(String(id))
    if (!before) throw new AppError('DRAFT_NOT_FOUND', '找不到该草稿。', 404)
    if (before.status !== 'pending') throw new AppError('DRAFT_NOT_PENDING', '该草稿已处理。', 409)
    const allowed = ['title', 'category', 'tags', 'summary', 'content', 'citations', 'targetSlug']
    const patch = {}
    for (const k of allowed) if (overrides && overrides[k] !== undefined) patch[k] = overrides[k]
    if (Object.keys(patch).length) await this.updateDraft(id, patch)
    const row = this.db.prepare('SELECT * FROM drafts WHERE id = ?').get(String(id))
    const now = nowIso()
    if (row.kind === 'conflict') {
      const meta = { ...safeJsonParse(row.meta, {}), resolution: 'acknowledged' }
      this.db.prepare("UPDATE drafts SET status = 'approved', reviewed_at = ?, updated_at = ?, meta = ? WHERE id = ?").run(now, now, JSON.stringify(meta), row.id)
      const next = this.db.prepare('SELECT * FROM drafts WHERE id = ?').get(row.id)
      await this._writeDraftFile(next)
      await this._touchConfig()
      return { mode: 'acknowledged', draft: draftSummaryFromRow(next, this.db), page: null }
    }
    const citations = safeJsonParse(row.sources, [])
    const common = {
      title: row.title, tags: safeJsonParse(row.tags, []), summary: row.summary || '',
      content: row.content || '', citations,
    }
    let page, mode
    if (row.kind === 'update') {
      const target = this.db.prepare('SELECT * FROM pages WHERE slug = ?').get(row.target_slug)
      if (!target) throw new AppError('TARGET_NOT_FOUND', '更新建议指向的页面已不存在，无法采纳。', 404)
      const targetCitations = citations.length ? citations : safeJsonParse(target.sources, [])
      page = await this.updatePage(target.slug, { ...common, category: row.category || target.category, citations: targetCitations })
      mode = 'updated'
    } else {
      const candidateSlug = slugify(row.title || 'untitled')
      const existing = this.db.prepare('SELECT * FROM pages WHERE slug = ?').get(candidateSlug)
      if (existing) {
        page = await this.updatePage(existing.slug, { ...common, category: row.category || existing.category })
        mode = 'updated'
      } else {
        page = await this.createPage({ ...common, category: row.category || 'topics' })
        mode = 'created'
      }
    }
    const meta = { ...safeJsonParse(row.meta, {}), appliedSlug: page.slug, appliedMode: mode }
    this.db.prepare("UPDATE drafts SET status = 'approved', reviewed_at = ?, updated_at = ?, meta = ? WHERE id = ?").run(now, now, JSON.stringify(meta), row.id)
    const next = this.db.prepare('SELECT * FROM drafts WHERE id = ?').get(row.id)
    await this._writeDraftFile(next)
    await this._touchConfig()
    return { mode, page, draft: draftSummaryFromRow(next, this.db) }
  }

  async _setDraftStatus(id, status) {
    const row = this.db.prepare('SELECT * FROM drafts WHERE id = ?').get(String(id))
    if (!row) throw new AppError('DRAFT_NOT_FOUND', '找不到该草稿。', 404)
    if (status === 'approved' || status === 'rejected') {
      if (row.status !== 'pending') throw new AppError('DRAFT_NOT_PENDING', '该草稿已处理。', 409)
      this.db.prepare('UPDATE drafts SET status = ?, updated_at = ?, reviewed_at = ? WHERE id = ?').run(status, nowIso(), nowIso(), row.id)
    } else if (status === 'pending') {
      if (row.status === 'pending') return draftSummaryFromRow(row, this.db)
      this.db.prepare("UPDATE drafts SET status = 'pending', updated_at = ?, reviewed_at = NULL WHERE id = ?").run(nowIso(), row.id)
    }
    const next = this.db.prepare('SELECT * FROM drafts WHERE id = ?').get(row.id)
    await this._writeDraftFile(next)
    await this._touchConfig()
    return draftSummaryFromRow(next, this.db)
  }

  async rejectDraft(id) { return this._setDraftStatus(id, 'rejected') }
  async reopenDraft(id) { return this._setDraftStatus(id, 'pending') }

  // ------------------------------------------------------- job data helpers

  _sourceFilterSql(sourceIds) {
    if (!Array.isArray(sourceIds) || !sourceIds.length) return { clause: '', args: [] }
    const placeholders = sourceIds.map(() => '?').join(',')
    return { clause: ` AND EXISTS (SELECT 1 FROM source_files sf WHERE sf.file_id = f.id AND sf.source_id IN (${placeholders}))`, args: [...sourceIds] }
  }

  listIndexedForJobs({ sourceIds = [], fileIds = [] } = {}) {
    const where = ["f.status = 'indexed'"]
    const args = []
    if (Array.isArray(sourceIds) && sourceIds.length) {
      where.push(`EXISTS (SELECT 1 FROM source_files sf WHERE sf.file_id = f.id AND sf.source_id IN (${sourceIds.map(() => '?').join(',')}))`)
      args.push(...sourceIds)
    }
    if (Array.isArray(fileIds) && fileIds.length) {
      where.push(`f.id IN (${fileIds.map(() => '?').join(',')})`)
      args.push(...fileIds)
    }
    const rows = this.db.prepare(`SELECT f.* FROM files f WHERE ${where.join(' AND ')} ORDER BY f.path`).all(...args)
    return rows.map((r) => ({
      id: r.id, path: r.path, name: r.name, ext: r.ext, size: r.size, lineCount: r.line_count,
      status: r.status, parsedAt: r.parsed_at, modifiedAt: r.mtime_ms ? new Date(r.mtime_ms).toISOString() : null,
      summary: r.summary ?? null, keyPoints: safeJsonParse(r.key_points, []),
      aiTags: safeJsonParse(r.ai_tags, []), aiCategory: r.ai_category ?? null,
      needsOcr: !!r.needs_ocr, error: r.error ?? null,
      content: r.content || '', text: r.content || '', hash: r.hash || null,
    }))
  }

  getPagesBrief() {
    return this.db.prepare('SELECT slug, title, category, summary, content FROM pages ORDER BY updated_at DESC').all()
  }

  async updateFileSummary(fileId, { summary = '', keyPoints = [], tags = [] } = {}) {
    const row = this.db.prepare('SELECT * FROM files WHERE id = ?').get(fileId)
    if (!row) throw new AppError('FILE_NOT_FOUND', '找不到该文件记录。', 404)
    this._updateFileFields(fileId, {
      summary: String(summary || '').trim().slice(0, 2000),
      key_points: JSON.stringify(Array.isArray(keyPoints) ? keyPoints.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 12) : []),
      ai_tags: JSON.stringify(parseTags(tags)),
      updated_at: nowIso(),
    })
    return mapFileRow(this.db.prepare('SELECT * FROM files WHERE id = ?').get(fileId))
  }

  async updateFileClassification(fileId, { category = null, tags = [] } = {}) {
    const row = this.db.prepare('SELECT * FROM files WHERE id = ?').get(fileId)
    if (!row) throw new AppError('FILE_NOT_FOUND', '找不到该文件记录。', 404)
    this._updateFileFields(fileId, {
      ai_category: category ? normalizeCategory(category, 'topics') : null,
      ai_tags: JSON.stringify(parseTags(tags)),
      updated_at: nowIso(),
    })
    return mapFileRow(this.db.prepare('SELECT * FROM files WHERE id = ?').get(fileId))
  }

  getFileRow(fileId) { return this.db.prepare('SELECT * FROM files WHERE id = ?').get(fileId) || null }

  close() {
    closeDatabase(this.db)
  }
}

// 知无不言 · 注册给 DSH 对话的六个知识库工具（kb_*）。
// 约束：只访问用户已在知识库里明确添加的来源；AI 生成内容只写入「待确认」草稿，从不直接写正式 Wiki。
import { CATEGORY_IDS } from '../packages/knowledge-core/src/index.js'
import { validateCitations } from '../packages/knowledge-compiler/index.js'

const OUT_SCHEMA = Object.freeze({
  type: 'object',
  additionalProperties: false,
  required: ['text'],
  properties: { text: { type: 'string' } },
})

const str = (description, extra = {}) => ({ type: 'string', description, ...extra })
const int = (description, extra = {}) => ({ type: 'integer', description, ...extra })
const arr = (description, extra = {}) => ({ type: 'array', description, ...extra })

const KB_PARAM = str('知识库名称或 ID。只有一个知识库时可以省略；有多个时必需。可先调用 kb_list 查看。')

const TERMINAL = new Set(['completed', 'failed', 'cancelled', 'paused'])
const DEFAULT_SEARCH_LIMIT = 12
const MAX_SEARCH_LIMIT = 50
const MAX_OUTPUT_CHARS = 9000
const MAX_READ_CHARS = 12000
const WAIT_DEFAULT_SECONDS = 80
const WAIT_MAX_SECONDS = 120

function clampInt(value, min, max, fallback) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(n)))
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)))
}

function cleanExcerpt(value, max = 240) {
  const s = String(value ?? '').replace(/\s+/g, ' ').trim()
  return s.length > max ? s.slice(0, max) + '…' : s
}

function capText(text, maxChars = MAX_OUTPUT_CHARS) {
  const s = String(text ?? '')
  if (s.length <= maxChars) return s
  return s.slice(0, maxChars) + `\n…（输出较长，已截断；以上为前 ${maxChars} 个字符）`
}

function fmtTime(value) {
  if (!value) return ''
  const s = String(value)
  if (/^\d{4}-\d{2}-\d{2}T/.test(s)) return s.replace('T', ' ').slice(0, 19)
  return s
}

function fmtSize(bytes) {
  const n = Number(bytes)
  if (!Number.isFinite(n) || n < 0) return ''
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}

/** Validate a plain argument object against the small JSON-Schema subset we use. */
function checkArgs(rawArgs, schema) {
  const args = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs : {}
  const props = schema.properties || {}
  for (const key of schema.required || []) {
    const v = args[key]
    if (v === undefined || v === null || (typeof v === 'string' && v.trim() === '')) {
      throw new Error(`缺少必填参数 ${key}（${props[key]?.description || ''}）`)
    }
  }
  for (const [key, v] of Object.entries(args)) {
    if (v === undefined || v === null) continue
    const p = props[key]
    if (!p) throw new Error(`未知参数 ${key}；可用参数：${Object.keys(props).join('、') || '（无）'}`)
    if (p.type === 'string' && typeof v !== 'string') throw new Error(`参数 ${key} 必须是字符串`)
    if (p.type === 'integer' && !(typeof v === 'number' && Number.isFinite(v) && Number.isInteger(v))) throw new Error(`参数 ${key} 必须是整数`)
    if (p.type === 'boolean' && typeof v !== 'boolean') throw new Error(`参数 ${key} 必须是布尔值`)
    if (p.type === 'array' && !Array.isArray(v)) throw new Error(`参数 ${key} 必须是数组`)
    if (p.enum && !p.enum.includes(v)) throw new Error(`参数 ${key} 只能是：${p.enum.join(' / ')}`)
  }
  return args
}

function makeTool(name, description, parameters, timeoutMs, run) {
  return {
    name,
    description,
    parameters,
    timeoutMs,
    output: {
      schema: OUT_SCHEMA,
      render: (_args, value) => [{ type: 'text', text: String(value && typeof value === 'object' ? value.text ?? '' : value ?? '') }],
    },
    async execute(rawArgs, exec) {
      const args = checkArgs(rawArgs, parameters)
      const text = await run(args, exec || {})
      return { text: String(text ?? '') }
    },
  }
}

// ---------------------------------------------------------------------------
// formatting helpers
// ---------------------------------------------------------------------------

function formatCitationList(citations) {
  const list = Array.isArray(citations) ? citations : []
  if (!list.length) return '（无引用来源）'
  return list.map((c, i) => {
    const ref = c && c.ref !== undefined && c.ref !== null ? c.ref : i + 1
    const path = c && c.path ? c.path : '（路径未记录）'
    const range = c && c.startLine ? `L${c.startLine}${c.endLine && c.endLine !== c.startLine ? `-${c.endLine}` : ''}` : ''
    const quote = c && c.quote ? `\n   原文：「${cleanExcerpt(c.quote, 300)}」` : ''
    const note = c && c.note ? `\n   备注：${cleanExcerpt(c.note, 200)}` : ''
    const fileId = c && c.fileId ? `（fileId: ${c.fileId}）` : ''
    return `[${ref}] ${path} ${range}${fileId}${quote}${note}`
  }).join('\n')
}

/** Numbered lines for an extracted file text. Returns {text, shownFrom, shownTo, totalLines, truncated}. */
function numberedLines(content, fromLine, toLine, maxChars) {
  const all = String(content ?? '').replace(/\r\n?/g, '\n').split('\n')
  // a trailing newline produces a phantom empty last line; keep line numbering faithful to the file
  if (all.length > 1 && all[all.length - 1] === '') all.pop()
  const total = all.length
  const from = Math.max(1, fromLine || 1)
  const to = toLine && toLine > 0 ? Math.min(total, toLine) : total
  if (from > total) return { text: '', shownFrom: from, shownTo: from - 1, totalLines: total, truncated: false, outOfRange: true }
  const lines = []
  let used = 0
  let shownTo = from - 1
  for (let i = from; i <= to; i++) {
    const line = `${String(i).padStart(5, ' ')}│${all[i - 1] ?? ''}`
    if (used + line.length + 1 > maxChars && lines.length > 0) break
    lines.push(line.slice(0, maxChars))
    used += line.length + 1
    shownTo = i
  }
  return { text: lines.join('\n'), shownFrom: from, shownTo, totalLines: total, truncated: shownTo < total }
}

async function resolveKbOrThrow(service, key) {
  return await service.resolveKb(key)
}

// ---------------------------------------------------------------------------
// kb_list
// ---------------------------------------------------------------------------

const LIST_PARAMS = { type: 'object', additionalProperties: false, properties: {} }

async function runList(service) {
  const kbs = await service.listKbs()
  if (!kbs.length) {
    return '还没有任何知识库。请让用户先打开 DSH 左侧栏的「知识库」，创建知识库并在「数据来源」里添加本地文件或目录。'
  }
  const lines = [`当前共有 ${kbs.length} 个知识库：`]
  kbs.forEach((k, i) => {
    const c = (k && k.counts) || {}
    lines.push(`${i + 1}. ${k.name}（ID: ${k.id}）`)
    if (k.description) lines.push(`   描述：${k.description}`)
    lines.push(`   文件 ${c.files ?? 0} · 知识页面 ${c.pages ?? 0} · 待确认 ${c.draftsPending ?? 0} · 数据来源 ${c.sources ?? 0} · 暂不支持 ${c.unsupported ?? 0} · 需 OCR ${c.needsOcr ?? 0}`)
    lines.push(`   存储位置：${k.storagePath}`)
    if (k.error) lines.push(`   ⚠ 状态异常：${k.error}`)
  })
  lines.push('其他 kb_* 工具的 kb 参数可传知识库名称或 ID；只有一个知识库时可以省略。')
  return lines.join('\n')
}

// ---------------------------------------------------------------------------
// kb_search
// ---------------------------------------------------------------------------

const SEARCH_PARAMS = {
  type: 'object',
  additionalProperties: false,
  required: ['query'],
  properties: {
    kb: KB_PARAM,
    query: str('搜索关键词，可包含中文短语或多个词（多个词同时满足）。'),
    limit: int(`每组返回的条数上限，1–${MAX_SEARCH_LIMIT}，默认 ${DEFAULT_SEARCH_LIMIT}。`, { minimum: 1, maximum: MAX_SEARCH_LIMIT }),
    scope: str('搜索范围：all（默认，全部）/ wiki（仅知识页面）/ files（仅原始文件）/ drafts（仅草稿）。', { enum: ['all', 'wiki', 'files', 'drafts'] }),
  },
}

async function runSearch(service, args) {
  const query = String(args.query || '').trim()
  if (!query) throw new Error('query 不能为空')
  const limit = clampInt(args.limit, 1, MAX_SEARCH_LIMIT, DEFAULT_SEARCH_LIMIT)
  const scope = args.scope || 'all'
  const kb = await resolveKbOrThrow(service, args.kb)
  const res = await service.search(kb.id, query, limit)
  const groups = (res && res.groups) || {}
  const wiki = Array.isArray(groups.wiki) ? groups.wiki : []
  const files = Array.isArray(groups.files) ? groups.files : []
  const drafts = Array.isArray(groups.drafts) ? groups.drafts : []
  const wantWiki = scope === 'all' || scope === 'wiki'
  const wantFiles = scope === 'all' || scope === 'files'
  const wantDrafts = scope === 'all' || scope === 'drafts'
  const shownTotal = (wantWiki ? wiki.length : 0) + (wantFiles ? files.length : 0) + (wantDrafts ? drafts.length : 0)
  const lines = []
  if (!shownTotal) {
    lines.push(`在知识库「${kb.name}」中没有找到与「${query}」匹配的内容${scope !== 'all' ? `（范围：${scope}）` : ''}。`)
    try {
      const info = await service.overview(kb.id)
      const stats = (info && info.stats) || {}
      if (!stats.files && !stats.pages) {
        lines.push('这个知识库目前还没有已索引的文件或知识页面。请让用户先在「知识库 → 数据来源」添加来源并确认建立索引。')
      }
    } catch { /* ignore */ }
    lines.push('可以尝试更短的关键词，或换用同义词。')
    return lines.join('\n')
  }
  lines.push(`在知识库「${kb.name}」中搜索「${query}」：共 ${res.total ?? shownTotal} 条命中（耗时 ${res.tookMs ?? 0} ms，${scope === 'all' ? '按 Wiki / 文件 / 草稿分组' : `范围 ${scope}`}）。`)
  if (wantWiki && wiki.length) {
    lines.push('', '【知识 Wiki】')
    wiki.forEach((r, i) => {
      lines.push(`${i + 1}. 《${r.title}》 — slug: ${r.slug} ｜ 分类: ${r.categoryLabel || r.category || '未分类'} ｜ 命中行 L${r.line ?? '?'} ｜ ${cleanExcerpt(r.excerpt)}`)
    })
  }
  if (wantFiles && files.length) {
    lines.push('', '【原始文件】')
    files.forEach((r, i) => {
      lines.push(`${i + 1}. ${r.name || '（未命名）'} — fileId: ${r.id} ｜ ${r.path || ''} ｜ 命中行 L${r.line ?? '?'} ｜ ${cleanExcerpt(r.excerpt)}`)
    })
  }
  if (wantDrafts && drafts.length) {
    lines.push('', '【待确认草稿】')
    drafts.forEach((r, i) => {
      lines.push(`${i + 1}. 《${r.title}》 — draftId: ${r.id} ｜ kind: ${r.kind || ''} ｜ status: ${r.status || ''} ｜ 命中行 L${r.line ?? '?'} ｜ ${cleanExcerpt(r.excerpt)}`)
    })
  }
  lines.push('', '读取全文用 kb_read：kind="page" + id="<slug>"，或 kind="file" + id="<fileId>"，或 kind="draft" + id="<draftId>"。')
  return capText(lines.join('\n'))
}

// ---------------------------------------------------------------------------
// kb_read
// ---------------------------------------------------------------------------

const READ_PARAMS = {
  type: 'object',
  additionalProperties: false,
  required: ['id'],
  properties: {
    kb: KB_PARAM,
    id: str('要读取的对象的 ID：知识页面的 slug（如 "project-acceptance"）、文件的 fileId（如 "fil_xxx"）或草稿的 draftId（如 "drf_xxx"）。可从 kb_search / kb_sources 的结果中获得。'),
    kind: str('对象类型：auto（默认，依次尝试 page → file → draft）/ page（知识 Wiki 页面）/ file（原始文件提取文本，带行号）/ draft（待确认草稿）。', { enum: ['auto', 'page', 'file', 'draft'] }),
    startLine: int('仅用于 kind="file"（或 auto 命中文件时）：起始行号（含），从 1 开始。', { minimum: 1 }),
    endLine: int('仅用于 kind="file"：结束行号（含）。与 startLine 一起用于分段读取。', { minimum: 1 }),
  },
}

function formatPage(page) {
  const lines = []
  lines.push(`【知识页面】《${page.title}》`)
  lines.push(`slug: ${page.slug} ｜ 分类: ${page.categoryLabel || page.category || '未分类'}（${page.category || ''}） ｜ 版本: v${page.version ?? 1} ｜ 更新时间: ${fmtTime(page.updatedAt)}`)
  if (Array.isArray(page.tags) && page.tags.length) lines.push(`标签: ${page.tags.join('、')}`)
  if (page.summary) lines.push(`摘要: ${page.summary}`)
  if (page.filePath) lines.push(`Wiki 文件: ${page.filePath}`)
  lines.push('', '正文（Markdown）：', String(page.content ?? '').trim() || '（正文为空）')
  lines.push('', '引用来源（正文中的 [n] 对应这里的编号）：')
  lines.push(formatCitationList(page.citations))
  return lines.join('\n')
}

function formatDraft(draft) {
  const lines = []
  const kindLabels = { new: '新知识', update: '更新建议', conflict: '矛盾发现', note: '对话笔记' }
  lines.push(`【待确认草稿】《${draft.title}》`)
  lines.push(`draftId: ${draft.id} ｜ 类型: ${kindLabels[draft.kind] || draft.kind}（${draft.kind}） ｜ 状态: ${draft.status || 'pending'} ｜ 来源: ${draft.origin || 'ai'}`)
  if (draft.category) lines.push(`分类: ${draft.categoryLabel || draft.category}（${draft.category}）`)
  if (Array.isArray(draft.tags) && draft.tags.length) lines.push(`标签: ${draft.tags.join('、')}`)
  if (draft.kind === 'update' || draft.targetSlug) lines.push(`目标页面: ${draft.targetTitle ? `《${draft.targetTitle}》` : ''} slug: ${draft.targetSlug || '（未设置）'}`)
  if (draft.summary) lines.push(`摘要: ${draft.summary}`)
  if (draft.meta && typeof draft.meta === 'object') {
    if (typeof draft.meta.confidence === 'number') lines.push(`置信度: ${draft.meta.confidence}`)
    if (draft.meta.severity) lines.push(`严重度: ${draft.meta.severity}`)
    if (Array.isArray(draft.meta.openQuestions) && draft.meta.openQuestions.length) lines.push(`遗留问题: ${draft.meta.openQuestions.map((q) => cleanExcerpt(q, 120)).join('；')}`)
  }
  lines.push(`创建时间: ${fmtTime(draft.createdAt)} ｜ 更新时间: ${fmtTime(draft.updatedAt)}`)
  lines.push('', '正文（Markdown）：', String(draft.content ?? '').trim() || '（正文为空）')
  lines.push('', '引用来源：')
  lines.push(formatCitationList(draft.citations))
  lines.push('', '说明：草稿需要用户在「知识库 → 待确认」中审阅、编辑并采纳后才会写入正式 Wiki。')
  return lines.join('\n')
}

function formatFileRead(file, content, truncatedAtFetch, args) {
  const lines = []
  lines.push(`【原始文件】${file.name || '（未命名）'}`)
  lines.push(`fileId: ${file.id} ｜ 类型: ${file.ext || '—'} ｜ 行数: ${file.lineCount ?? '?'} ｜ 大小: ${fmtSize(file.size) || '?'} ｜ 状态: ${file.status || '?'}`)
  lines.push(`路径: ${file.path}`)
  if (file.summary) lines.push(`AI 摘要: ${cleanExcerpt(file.summary, 400)}`)
  if (Array.isArray(file.keyPoints) && file.keyPoints.length) lines.push(`AI 要点: ${file.keyPoints.map((k) => cleanExcerpt(k, 160)).join('；')}`)
  if (Array.isArray(file.aiTags) && file.aiTags.length) lines.push(`AI 标签: ${file.aiTags.join('、')}`)
  if (file.error) lines.push(`解析提示: ${file.error}`)
  lines.push('', '提取正文（格式为「行号│内容」，引用原文时请使用这些行号）：')
  const startLine = args.startLine || 1
  const endLine = args.endLine
  if (endLine && endLine < startLine) throw new Error('endLine 不能小于 startLine')
  const raw = String(content ?? '')
  if (!raw.trim()) {
    lines.push('（这个文件没有可提取的文本内容；可能是需要 OCR 的图片/扫描件，或解析失败。）')
    return lines.join('\n')
  }
  const numbered = numberedLines(raw, startLine, endLine, MAX_READ_CHARS)
  if (numbered.outOfRange) {
    lines.push(`（startLine=${startLine} 超出文件总行数 ${numbered.totalLines}。）`)
    return lines.join('\n')
  }
  lines.push(numbered.text)
  if (numbered.truncated) {
    lines.push(`…（已显示第 ${numbered.shownFrom}–${numbered.shownTo} 行，共 ${numbered.totalLines} 行；可继续用 startLine=${numbered.shownTo + 1} 读取后续内容）`)
    if (truncatedAtFetch) lines.push('（注意：该文件提取文本很长，已入库的文本本身有长度上限。）')
  } else {
    lines.push(`（已显示第 ${numbered.shownFrom}–${numbered.shownTo} 行，共 ${numbered.totalLines} 行。）`)
  }
  return lines.join('\n')
}

async function tryGet(kind, fn) {
  try {
    return { ok: true, value: await fn() }
  } catch (err) {
    const code = err && err.code
    const status = err && err.status
    const notFound = status === 404 || code === 'PAGE_NOT_FOUND' || code === 'FILE_NOT_FOUND' || code === 'DRAFT_NOT_FOUND' || code === 'NOT_FOUND'
    if (notFound) return { ok: false, notFound: true, err }
    throw err
  }
}

async function runRead(service, args) {
  const id = String(args.id || '').trim()
  if (!id) throw new Error('id 不能为空')
  const kb = await resolveKbOrThrow(service, args.kb)
  const kind = args.kind || 'auto'
  const order = kind === 'auto' ? ['page', 'file', 'draft'] : [kind]
  for (const k of order) {
    if (k === 'page') {
      const r = await tryGet('page', () => service.getPage(kb.id, id))
      if (r.ok) {
        const page = r.value && r.value.page ? r.value.page : r.value
        return capText(formatPage(page), 16000)
      }
    } else if (k === 'file') {
      const r = await tryGet('file', () => service.getFile(kb.id, id))
      if (r.ok) {
        const v = r.value || {}
        return capText(formatFileRead(v.file || {}, v.content || '', !!v.truncated, args), 16000)
      }
    } else if (k === 'draft') {
      const r = await tryGet('draft', () => service.getDraft(kb.id, id))
      if (r.ok) {
        const draft = r.value && r.value.draft ? r.value.draft : r.value
        return capText(formatDraft(draft), 16000)
      }
    }
  }
  throw new Error(`在知识库「${kb.name}」中找不到 ${kind === 'auto' ? '页面、文件或草稿' : kind}：${id}。请先用 kb_search 或 kb_sources 查询正确的 slug / fileId / draftId。`)
}

// ---------------------------------------------------------------------------
// kb_sources
// ---------------------------------------------------------------------------

const SOURCES_PARAMS = {
  type: 'object',
  additionalProperties: false,
  properties: { kb: KB_PARAM },
}

async function runSources(service, args) {
  const kb = await resolveKbOrThrow(service, args.kb)
  const data = await service.getSources(kb.id)
  const sources = Array.isArray(data && data.sources) ? data.sources : []
  const stats = (data && data.stats) || {}
  const lines = []
  if (!sources.length) {
    lines.push(`知识库「${kb.name}」目前没有任何数据来源。请让用户打开「知识库 → 数据来源」，添加本地文件或目录并确认建立索引。`)
    return lines.join('\n')
  }
  lines.push(`知识库「${kb.name}」（ID: ${kb.id}）已授权索引 ${sources.length} 个数据来源：`)
  sources.forEach((s, i) => {
    const kindLabel = s.kind === 'directory' || s.kind === 'dir' || s.kind === 'folder' ? '目录' : '文件'
    lines.push(`${i + 1}. [${kindLabel}] ${s.path}${s.missing ? '  ⚠ 路径当前不存在' : ''}`)
    const parts = []
    if (kindLabel === '目录') parts.push(`含子目录: ${s.includeSubdirectories ? '是' : '否'}`)
    if (Array.isArray(s.excludePatterns) && s.excludePatterns.length) parts.push(`排除规则: ${s.excludePatterns.join(', ')}`)
    if (parts.length) lines.push(`   ${parts.join(' ｜ ')}`)
    lines.push(`   文件 ${s.fileCount ?? 0} ｜ 已索引 ${s.indexedCount ?? 0} ｜ 需 OCR ${s.needsOcrCount ?? 0} ｜ 暂不支持 ${s.unsupportedCount ?? 0}`)
    lines.push(`   来源 ID: ${s.id} ｜ 添加时间: ${fmtTime(s.addedAt)}${s.lastScannedAt ? ` ｜ 上次扫描: ${fmtTime(s.lastScannedAt)}` : ''}`)
  })
  lines.push('', `统计：已入库 ${stats.indexed ?? 0} 个可检索文件 ｜ 需 OCR ${stats.needsOcr ?? 0} ｜ 暂不支持 ${stats.unsupported ?? 0} ｜ 去重后重复未入库 ${stats.duplicates ?? 0}`)
  lines.push('提示：kb_* 工具只读取以上来源范围内的内容，不会新增来源或扩大范围；新增/移除来源或重新扫描请让用户在「知识库 → 数据来源」操作。')
  return capText(lines.join('\n'))
}

// ---------------------------------------------------------------------------
// kb_compile
// ---------------------------------------------------------------------------

const COMPILE_PARAMS = {
  type: 'object',
  additionalProperties: false,
  properties: {
    kb: KB_PARAM,
    jobId: str('可选：传入一个已存在的 Wiki 编译任务 ID，只查询/等待该任务的结果，不会启动新任务。'),
    instructions: str('可选：给编译模型的补充指令（如「按时间线组织」「重点对比三份方案」等）。'),
    sourceIds: arr('可选：只使用这些来源（来源 ID 列表，从 kb_sources 获取）。省略则不限制来源。', { items: { type: 'string' } }),
    fileIds: arr('可选：只使用这些已索引文件（fileId 列表，从 kb_search / kb_read 获取）。省略则使用所选来源下的全部文件。', { items: { type: 'string' } }),
    targetSlug: str('可选：要更新的已有知识页面 slug。提供时会生成「更新建议」草稿，而不是新页面；不提供则生成新页面草稿。'),
    waitSeconds: int(`等待任务完成的最长秒数，0–${WAIT_MAX_SECONDS}，默认 ${WAIT_DEFAULT_SECONDS}。超时后任务继续在后台运行，返回 jobId 供稍后查询。`, { minimum: 0, maximum: WAIT_MAX_SECONDS }),
  },
}

async function waitForJob(service, kbId, jobId, waitMs, signal) {
  const deadline = Date.now() + Math.max(0, waitMs)
  let job = null
  for (;;) {
    const snapshot = service.getJob(kbId, jobId)
    job = snapshot && snapshot.job ? snapshot.job : snapshot
    if (!job) return null
    if (TERMINAL.has(job.status)) return job
    if (signal && signal.aborted) return job
    const remaining = deadline - Date.now()
    if (remaining <= 0) return job
    await sleep(Math.min(400, remaining))
  }
}

function draftLines(drafts) {
  const lines = []
  drafts.forEach((d, i) => {
    const kindLabels = { new: '新知识', update: '更新建议', note: '对话笔记' }
    lines.push(`  ${i + 1}. 《${d.title}》 — 草稿 ID: ${d.id}${d.slug ? ` ｜ 目标/建议 slug: ${d.slug}` : ''}${d.category ? ` ｜ 分类: ${d.category}` : ''} ｜ 类型: ${kindLabels[d.kind] || d.kind || 'new'}`)
  })
  return lines
}

function compileReport(kb, job) {
  const lines = []
  const result = (job && job.result && typeof job.result === 'object') ? job.result : {}
  const drafts = Array.isArray(result.drafts) ? result.drafts : []
  const warnings = Array.isArray(result.warnings) ? result.warnings : []
  const progress = `${job.completed ?? 0}/${job.total ?? 0}${job.failed ? `（失败 ${job.failed}）` : ''}`
  const status = job.status
  if (status === 'completed') {
    lines.push(`知识库「${kb.name}」的 Wiki 编译已完成（进度 ${progress}）。`)
    if (drafts.length) {
      lines.push(`已生成 ${drafts.length} 篇带来源引用的待确认草稿（尚未写入正式 Wiki）：`)
      lines.push(...draftLines(drafts))
      lines.push('请让用户到「知识库 → 待确认」中审阅、编辑并采纳；采纳后才会写入正式 Wiki 页面。也可以用 kb_read（kind="draft", id=草稿 ID）读取草稿全文核对引用。')
    } else {
      lines.push('任务已完成，但这次没有生成可用的草稿。')
    }
  } else if (status === 'failed') {
    lines.push(`知识库「${kb.name}」的 Wiki 编译未完全成功（进度 ${progress}）。`)
    if (job.error) lines.push(`原因：${job.error}`)
    if (drafts.length) {
      lines.push(`已生成的待确认草稿（${drafts.length} 篇）：`)
      lines.push(...draftLines(drafts))
    }
    lines.push(`任务 ID：${job.id}。已完成的项不会重复处理；可在「知识库 → AI 加工」中点击「继续」重试失败项。`)
  } else if (status === 'paused') {
    lines.push(`知识库「${kb.name}」的 Wiki 编译已暂停（进度 ${progress}，当前项：${job.currentItem || '—'}）。`)
    if (drafts.length) { lines.push('目前已经生成的草稿：'); lines.push(...draftLines(drafts)) }
    lines.push(`任务 ID：${job.id}。可在「知识库 → AI 加工」中点击「继续」恢复，或「取消」。`)
  } else if (status === 'cancelled') {
    lines.push(`知识库「${kb.name}」的 Wiki 编译已取消（进度 ${progress}）。`)
    if (drafts.length) { lines.push('取消前已生成的草稿，仍保留在待确认中：'); lines.push(...draftLines(drafts)) }
  } else {
    lines.push(`知识库「${kb.name}」的 Wiki 编译仍在后台运行（进度 ${progress}，当前项：${job.currentItem || '—'}）。`)
    lines.push(`任务 ID（jobId）：${job.id}。完成后草稿会自动进入「知识库 → 待确认」。`)
    lines.push(`可以稍后再次调用 kb_compile 并只传 jobId="${job.id}" 查询或继续等待结果（不会启动新任务）；用户也可以在「知识库 → AI 加工」查看进度。`)
  }
  if (warnings.length) {
    lines.push('', `提示（${warnings.length} 条）：`)
    warnings.slice(0, 8).forEach((w) => lines.push(`- ${cleanExcerpt(w, 300)}`))
    if (warnings.length > 8) lines.push(`- …其余 ${warnings.length - 8} 条见「知识库 → 待确认」草稿详情。`)
  }
  return capText(lines.join('\n'))
}

async function runCompile(service, args, exec) {
  const kb = await resolveKbOrThrow(service, args.kb)
  const waitSeconds = clampInt(args.waitSeconds, 0, WAIT_MAX_SECONDS, WAIT_DEFAULT_SECONDS)
  const waitMs = waitSeconds * 1000
  const signal = exec && exec.signal ? exec.signal : undefined

  let job
  if (args.jobId) {
    job = await waitForJob(service, kb.id, String(args.jobId), waitMs, signal)
    if (!job) throw new Error(`找不到任务 ${args.jobId}。请确认 jobId 是否正确，或重新调用 kb_compile（不传 jobId）发起编译。`)
    return compileReport(kb, job)
  }

  for (const key of ['sourceIds', 'fileIds']) {
    if (args[key] !== undefined && (!Array.isArray(args[key]) || args[key].some((x) => typeof x !== 'string' || !x.trim()))) {
      throw new Error(`${key} 必须是字符串数组`)
    }
  }
  const payload = { task: 'compile' }
  if (args.instructions !== undefined) payload.instructions = String(args.instructions)
  if (Array.isArray(args.sourceIds) && args.sourceIds.length) payload.sourceIds = args.sourceIds.map((s) => s.trim())
  if (Array.isArray(args.fileIds) && args.fileIds.length) payload.fileIds = args.fileIds.map((s) => s.trim())
  if (args.targetSlug !== undefined && String(args.targetSlug).trim()) payload.targetSlug = String(args.targetSlug).trim()

  let planRes
  try {
    planRes = await service.planJob(kb.id, payload)
  } catch (err) {
    throw new Error(`无法规划 Wiki 编译：${err && err.message ? err.message : String(err)}`)
  }
  const plan = planRes && planRes.plan ? planRes.plan : planRes
  if (plan && plan.canRun === false) {
    const why = Array.isArray(plan.reasons) && plan.reasons.length ? plan.reasons.join('；') : '当前条件不满足。'
    throw new Error(`暂时无法开始 Wiki 编译：${why}`)
  }
  let startRes
  try {
    startRes = await service.startJob(kb.id, payload)
  } catch (err) {
    if (err && err.code === 'JOB_ACTIVE') {
      const active = err.details && err.details.activeJob
      throw new Error(`这个知识库当前有任务正在进行${active ? `（${active.label || active.task}，状态 ${active.status}，进度 ${active.completed ?? 0}/${active.total ?? 0}）` : ''}。一次只能运行一个任务，请等它结束后再发起编译；如果它是编译任务，也可以稍后用 kb_compile 传 jobId 查询结果。`)
    }
    throw new Error(`无法开始 Wiki 编译：${err && err.message ? err.message : String(err)}`)
  }
  job = startRes && startRes.job ? startRes.job : startRes
  if (!job || !job.id) throw new Error('任务已提交，但服务没有返回任务 ID，请到「知识库 → AI 加工」查看。')
  const finalJob = await waitForJob(service, kb.id, job.id, waitMs, signal)
  return compileReport(kb, finalJob || job)
}

// ---------------------------------------------------------------------------
// kb_propose_update
// ---------------------------------------------------------------------------

const CITATION_ITEM = {
  type: 'object',
  additionalProperties: true,
  properties: {
    fileId: str('已索引文件的 fileId（kb_search / kb_read / kb_sources 结果里可看到）。'),
    path: str('文件路径（当没有 fileId 时可用名称/路径匹配已索引文件）。'),
    quote: str('英文或中文原文引用，必须摘自该文件的对应行范围。'),
    startLine: int('引用起始行号（从 1 开始，按 kb_read 输出的行号）。', { minimum: 1 }),
    endLine: int('引用结束行号（含）。'),
    note: str('可选：对这条引用的说明。'),
  },
}

const PROPOSE_PARAMS = {
  type: 'object',
  additionalProperties: false,
  required: ['title', 'content'],
  properties: {
    kb: KB_PARAM,
    title: str('草稿标题（最多 180 字）。update 类通常用目标页面标题。'),
    content: str('草稿正文，Markdown 格式。引用原文时用 [1]、[2] 标记，编号与 citations 数组顺序/ref 对应。'),
    kind: str('草稿类型：note（对话笔记，默认）/ update（针对已有页面的更新建议，必须同时提供 targetSlug）。', { enum: ['note', 'update'] }),
    targetSlug: str('kind="update" 时必填：要更新的已有知识页面 slug。kind 省略时若提供 targetSlug 则自动视为 update。'),
    summary: str('可选：一句话摘要。'),
    category: str(`可选：Wiki 分类，之一：${CATEGORY_IDS.join(' / ')}。note 默认 notes；update 默认沿用目标页面的分类。`),
    tags: arr('可选：标签字符串数组，如 ["验收", "项目复盘"]。', { items: { type: 'string' } }),
    citations: arr('可选：引用来源列表。每条包含 fileId（或 path）与 quote / startLine / endLine。只有能在已索引原文中核验通过的引用才会保留；无法核验的会被丢弃并在结果中说明。', { items: CITATION_ITEM }),
  },
}

function normPathKey(p) {
  return String(p || '').trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

async function runPropose(service, args) {
  const kb = await resolveKbOrThrow(service, args.kb)
  const store = service.store(kb.id)
  const title = String(args.title || '').trim()
  const content = String(args.content || '')
  if (!title) throw new Error('title 不能为空')
  if (!content.trim()) throw new Error('content 不能为空')
  const targetSlug = args.targetSlug ? String(args.targetSlug).trim() : ''
  let kind = args.kind
  if (!kind) kind = targetSlug ? 'update' : 'note'
  if (kind === 'update' && !targetSlug) throw new Error('kind="update" 时必须提供 targetSlug（要更新的已有页面的 slug）。可先用 kb_search 找到页面 slug。')
  const summary = args.summary !== undefined ? String(args.summary) : undefined
  const warnings = []
  const resultLines = []

  // category
  let category
  if (args.category !== undefined) {
    const c = String(args.category).trim()
    if (!CATEGORY_IDS.includes(c)) throw new Error(`category 只能是：${CATEGORY_IDS.join(' / ')}`)
    category = c
  } else if (kind === 'note') {
    category = 'notes'
  }

  // tags
  let tags
  if (args.tags !== undefined) {
    if (!Array.isArray(args.tags) || args.tags.some((t) => typeof t !== 'string')) throw new Error('tags 必须是字符串数组')
    tags = args.tags.map((t) => t.trim()).filter(Boolean)
  }

  // citations: resolve fileIds by path/name when needed, then verify against indexed content
  const rawCitations = Array.isArray(args.citations) ? args.citations : []
  let finalContent = content
  let finalCitations = []
  if (rawCitations.length) {
    const sourcesData = await service.getSources(kb.id)
    const files = Array.isArray(sourcesData && sourcesData.files) ? sourcesData.files : []
    const byId = new Map(files.map((f) => [f.id, f]))
    const byPath = new Map()
    const byName = new Map()
    for (const f of files) {
      if (!byId.has(f.id)) continue
      byPath.set(normPathKey(f.path), f)
      const nm = String(f.name || '').toLowerCase()
      if (!byName.has(nm)) byName.set(nm, [])
      byName.get(nm).push(f)
    }
    const prepared = []
    const loadedFiles = new Map()
    for (let i = 0; i < rawCitations.length; i++) {
      const c = rawCitations[i]
      if (!c || typeof c !== 'object' || Array.isArray(c)) { warnings.push(`第 ${i + 1} 条引用不是对象，已忽略。`); continue }
      let file = null
      if (c.fileId && byId.has(String(c.fileId).trim())) file = byId.get(String(c.fileId).trim())
      if (!file && c.path) {
        const key = normPathKey(c.path)
        file = byPath.get(key) || null
        if (!file) {
          const cands = byName.get(String(c.path).split(/[\\/]/).pop().toLowerCase()) || []
          if (cands.length === 1) file = cands[0]
        }
      }
      if (!file) {
        // maybe it is an indexed file known to the store but not listed (should not happen); try direct fetch
        const fid = c.fileId ? String(c.fileId).trim() : ''
        if (fid) {
          const got = await tryGet('file', () => service.getFile(kb.id, fid))
          if (got.ok && got.value && got.value.file) {
            file = { id: got.value.file.id, path: got.value.file.path, name: got.value.file.name, lineCount: got.value.file.lineCount }
            loadedFiles.set(file.id, { file: got.value.file, content: got.value.content })
          }
        }
      }
      if (!file) { warnings.push(`第 ${i + 1} 条引用找不到对应的已索引文件（fileId/path: ${c.fileId || c.path || '未提供'}），已丢弃。`); continue }
      if (!loadedFiles.has(file.id)) {
        const got = await tryGet('file', () => service.getFile(kb.id, file.id))
        if (!got.ok) { warnings.push(`第 ${i + 1} 条引用的文件（${file.path || file.id}）无法读取，已丢弃。`); continue }
        loadedFiles.set(file.id, { file: got.value.file, content: got.value.content })
      }
      const loaded = loadedFiles.get(file.id)
      const item = {
        ref: Number.isFinite(Number(c.ref)) ? Math.trunc(Number(c.ref)) : i + 1,
        fileId: file.id,
        path: loaded.file.path || file.path || '',
        quote: c.quote !== undefined ? String(c.quote) : '',
        startLine: c.startLine !== undefined ? c.startLine : 1,
        endLine: c.endLine !== undefined ? c.endLine : (c.startLine !== undefined ? c.startLine : undefined),
      }
      if (c.note !== undefined) item.note = String(c.note)
      prepared.push(item)
    }
    if (prepared.length) {
      const verifyFiles = []
      for (const [fid, loaded] of loadedFiles) {
        verifyFiles.push({ id: fid, path: loaded.file.path || '', name: loaded.file.name || '', text: loaded.content || '', lineCount: loaded.file.lineCount })
      }
      const validated = validateCitations(content, prepared, verifyFiles)
      finalContent = validated.content
      finalCitations = validated.citations
      warnings.push(...(validated.warnings || []))
      resultLines.push(`引用核验：提交 ${rawCitations.length} 条，通过 ${finalCitations.length} 条${validated.dropped && validated.dropped.length ? `，丢弃 ${validated.dropped.length} 条` : ''}。`)
    } else {
      resultLines.push('引用核验：没有可用的引用（全部被丢弃），正文中的引用标记已清理。')
      // still strip dangling markers? keep content unchanged but state no citations; validate empty to clean markers
      const validated = validateCitations(content, [], [])
      finalContent = validated.content
      warnings.push(...(validated.warnings || []))
    }
  }

  const spec = {
    kind, title, content: finalContent,
    citations: finalCitations,
    origin: 'chat',
    meta: { source: 'dsh-tool', tool: 'kb_propose_update' },
  }
  if (summary !== undefined) spec.summary = summary
  if (category !== undefined) spec.category = category
  if (tags !== undefined) spec.tags = tags
  if (kind === 'update') spec.targetSlug = targetSlug

  let draft
  try {
    draft = await store.createDraft(spec)
  } catch (err) {
    if (err && err.code === 'TARGET_NOT_FOUND') throw new Error(`找不到要更新的页面（slug: ${targetSlug}）。请先用 kb_search 确认页面 slug，或不传 targetSlug 以对话笔记（note）形式提交。`)
    throw new Error(`提交草稿失败：${err && err.message ? err.message : String(err)}`)
  }

  const lines = []
  lines.push('已把对话中的内容提交为「待确认」草稿（尚未写入正式 Wiki，需要用户审阅并采纳）：')
  lines.push(`- 草稿 ID：${draft.id}`)
  lines.push(`- 标题：《${draft.title}》`)
  const kindLabels = { new: '新知识', update: '更新建议', conflict: '矛盾发现', note: '对话笔记' }
  lines.push(`- 类型：${kindLabels[kind] || kind}（${kind}）`)
  if (kind === 'update') lines.push(`- 目标页面：${draft.targetTitle ? `《${draft.targetTitle}》` : ''} slug: ${draft.targetSlug || targetSlug}`)
  if (draft.category) lines.push(`- 分类：${draft.categoryLabel || draft.category}`)
  if (Array.isArray(draft.tags) && draft.tags.length) lines.push(`- 标签：${draft.tags.join('、')}`)
  lines.push(`- 引用：${finalCitations.length} 条`)
  if (resultLines.length) lines.push(...resultLines.map((l) => `- ${l}`))
  if (finalCitations.length) {
    lines.push('', '保留的引用来源：')
    lines.push(formatCitationList(finalCitations))
  }
  if (warnings.length) {
    lines.push('', `引用提示（${warnings.length} 条）：`)
    warnings.slice(0, 8).forEach((w) => lines.push(`- ${cleanExcerpt(w, 240)}`))
  }
  lines.push('', `请告诉用户到「知识库 → 待确认」中审阅、编辑并采纳或忽略；可用 kb_read（kind="draft", id="${draft.id}"）查看已提交的草稿。`)
  return capText(lines.join('\n'), 14000)
}

// ---------------------------------------------------------------------------
// registry
// ---------------------------------------------------------------------------

/**
 * Build the six tool definitions bound to one KnowledgeService.
 * @param {import('./service.js').KnowledgeService} service
 */
export function createKnowledgeTools(service) {
  return [
    makeTool(
      'kb_list',
      '列出「知无不言」（In The Loop）中已有的知识库（名称、ID、存储位置、文件/知识页面/待确认数量）。只读，不调用模型。其他 kb_* 工具的 kb 参数可传知识库名称或 ID。',
      LIST_PARAMS,
      15_000,
      async () => runList(service),
    ),
    makeTool(
      'kb_search',
      '在指定知识库中全文搜索：已确认的正式 Wiki 页面、已索引原始文件、待确认草稿。返回命中片段、行号与可用的 slug / fileId / draftId，供 kb_read 读取全文。只读，不调用模型。',
      SEARCH_PARAMS,
      20_000,
      async (args) => runSearch(service, args),
    ),
    makeTool(
      'kb_read',
      '读取知识库中的指定内容：知识页面（kind="page"，id 为 slug）、原始文件的提取文本（kind="file"，id 为 fileId，输出带行号；可用 startLine/endLine 分段读取）、待确认草稿（kind="draft"，id 为 draftId）。kind 省略时自动依次尝试。只读，不调用模型。',
      READ_PARAMS,
      25_000,
      async (args) => runRead(service, args),
    ),
    makeTool(
      'kb_sources',
      '查看知识库中用户已授权索引的数据来源（文件/目录）、路径、索引统计与来源 ID。只读；不会新增来源或扫描新文件。',
      SOURCES_PARAMS,
      15_000,
      async (args) => runSources(service, args),
    ),
    makeTool(
      'kb_compile',
      '对知识库中已索引的文件发起 AI Wiki 编译：模型跨文件归纳，生成带原文引用的 Markdown 草稿。仅在用户明确要求生成/整理/编译 Wiki 或把资料整理进知识库时调用（会消耗模型 token 与时间，由用户主动要求触发）。草稿只会进入「待确认」，不会直接写入正式 Wiki。默认最多等待约 80 秒：小规模会直接返回草稿 ID，大规模会返回 jobId 与进度；之后可只传 jobId 再次调用以查询或等待该任务结果。',
      COMPILE_PARAMS,
      150_000,
      async (args, exec) => runCompile(service, args, exec),
    ),
    makeTool(
      'kb_propose_update',
      '把对话中形成的结论、笔记或修改建议提交到知识库的「待确认」草稿：kind="note"（对话笔记，默认）或 kind="update"（针对已有页面的更新建议，需 targetSlug）。不会直接修改正式 Wiki，由用户审阅后采纳。可附摘要、分类、标签与引用（引用须给出 fileId 或 path，以及 quote 和行号；无法在已索引原文中核验的引用会被丢弃）。',
      PROPOSE_PARAMS,
      30_000,
      async (args) => runPropose(service, args),
    ),
  ]
}

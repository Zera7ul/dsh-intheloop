// 知识库 AI 加工任务：计划估算、持久化、暂停 / 继续 / 取消、断点恢复。
// 任务与进度存于 knowledge.db 的 jobs / job_items 表；执行状态只存在于本进程内存。
import {
  AppError, newId, nowIso, mapJobRow,
  JOB_TASKS, AI_TASKS, JOB_TASK_LABELS,
} from '../packages/knowledge-core/src/index.js'
import {
  summarizeFile, classifyFile, extractNotes, composeCompile, composeRelations, findConflicts,
} from '../packages/knowledge-compiler/index.js'

/** 未结束（占用任务槽）的状态。 */
const LOCKING = ['queued', 'running', 'pausing', 'paused']
const ACTIVE_RUN = ['queued', 'running', 'pausing']

const UNITS = {
  index: '个来源', duplicates: '次检测', summary: '个文件', classify: '个文件',
  compile: '个步骤', relate: '个批次', conflicts: '个批次',
}

// ---- 估算 / 分组参数（同时用于真正执行时的分批） ----
const SUMMARY_MAX_CHARS = 16000
const CLASSIFY_MAX_CHARS = 8000
const MAP_MAX_FILES = 6
const MAP_MAX_CHARS = 36000
const RELATE_MAX_FILES = 6
const RELATE_MAX_CHARS = 30000
const CONFLICT_MAX_FILES = 6
const CONFLICT_MAX_CHARS = 30000
const SMALL_COMPILE_FILES = 6
const SMALL_COMPILE_CHARS = 24000
const MAX_INSTRUCTIONS = 4000
const MAX_RESULT_WARNINGS = 40
const MAX_RESULT_ERRORS = 50

const clip = (s, n) => { const t = String(s ?? ''); return t.length > n ? t.slice(0, n) : t }
const rowText = (r) => (typeof r.text === 'string' ? r.text : (r.content || ''))
const parseJson = (v, fb) => { if (v == null) return fb; if (typeof v === 'object') return v; try { return JSON.parse(v) } catch { return fb } }

function toIdList(v) {
  if (v == null) return []
  if (!Array.isArray(v)) throw new AppError('INVALID_PARAMS', 'sourceIds / fileIds 必须是字符串数组。', 400)
  return [...new Set(v.map((x) => String(x || '').trim()).filter(Boolean))]
}

/** 粗略 Token 估算：中文约 1.6 字符/Token，其余约 4 字符/Token。 */
function roughTokens(text) {
  const t = String(text || '')
  let cjk = 0
  for (let i = 0; i < t.length; i++) {
    const c = t.charCodeAt(i)
    if ((c >= 0x2e80 && c <= 0x9fff) || (c >= 0xf900 && c <= 0xfaff) || (c >= 0xff00 && c <= 0xffef) || (c >= 0x3000 && c <= 0x303f)) cjk++
  }
  return Math.ceil(cjk / 1.6 + (t.length - cjk) / 4)
}

function chunkRows(rows, maxFiles, maxChars) {
  const groups = []
  let cur = []
  let curChars = 0
  for (const r of rows) {
    const len = rowText(r).length
    if (cur.length && (cur.length >= maxFiles || curChars + len > maxChars)) {
      groups.push(cur)
      cur = []
      curChars = 0
    }
    cur.push(r)
    curChars += len
  }
  if (cur.length) groups.push(cur)
  return groups
}

function mergeTags(existing, incoming) {
  const out = []
  const seen = new Set()
  for (const t of [...(Array.isArray(existing) ? existing : []), ...(Array.isArray(incoming) ? incoming : [])]) {
    const s = String(t || '').trim().slice(0, 24)
    if (!s || seen.has(s)) continue
    seen.add(s)
    out.push(s)
    if (out.length >= 12) break
  }
  return out
}

function summarizeExisting(target) {
  // 传给 composeCompile 的 existingPage（只保留需要字段）
  if (!target) return undefined
  return {
    slug: target.slug, title: target.title, category: target.category,
    tags: Array.isArray(target.tags) ? target.tags : [],
    summary: target.summary || '', content: target.content || '', version: target.version,
  }
}

export class JobManager {
  /**
   * @param {{registry: any, model: any, logger?: any}} deps
   */
  constructor({ registry, model, logger }) {
    this.registry = registry
    this.model = model
    this.logger = logger || null
    /** jobId → {jobId, store, controller, cancelRequested, pauseRequested, promise} */
    this.runtime = new Map()
    this._disposed = false
  }

  _log(...args) { try { if (this.logger && typeof this.logger.warn === 'function') this.logger.warn(...args) } catch { /* ignore */ } }

  // ------------------------------------------------------------ 恢复 / 查询

  /**
   * 本进程启动后第一次访问某知识库时，把上次遗留的 queued/running/pausing 任务标记为中断失败，
   * 并把执行中的项退回 pending，方便用户「继续」。paused 保持原样。
   */
  ensureRecovered(store) {
    const db = store.db
    let stale = []
    try {
      stale = db.prepare("SELECT * FROM jobs WHERE status IN ('queued','running','pausing') ORDER BY created_at ASC").all()
    } catch { return }
    for (const job of stale) {
      if (this.runtime.has(job.id)) continue
      // 浏览器/宿主重启后：执行中的项退回 pending，任务标记为可继续的失败态。
      const now = nowIso()
      try {
        db.prepare("UPDATE job_items SET status='pending', updated_at=? WHERE job_id=? AND status='in_progress'").run(now, job.id)
        db.prepare("UPDATE jobs SET status='failed', current_item=NULL, error=?, updated_at=?, finished_at=? WHERE id=?")
          .run('上次运行被中断（DSH 重启或退出）。可点击「继续」从断点重试未完成的项。', now, now, job.id)
        this._recount(store, job.id)
      } catch (err) { this._log('[intheloop] recover job failed', job.id, err) }
    }
  }

  _jobRow(store, jobId) {
    const id = String(jobId || '').trim()
    if (!id) throw new AppError('JOB_NOT_FOUND', '找不到该任务。', 404)
    const row = store.db.prepare('SELECT * FROM jobs WHERE id = ?').get(id)
    if (!row) throw new AppError('JOB_NOT_FOUND', '找不到该任务。', 404)
    return row
  }

  _activeRow(store) {
    return store.db.prepare(`SELECT * FROM jobs WHERE status IN ('queued','running','pausing','paused') ORDER BY created_at DESC LIMIT 1`).get() || null
  }

  activeJob(store) {
    this.ensureRecovered(store)
    const row = this._activeRow(store)
    return row ? mapJobRow(row) : null
  }

  listJobs(store, { limit = 20 } = {}) {
    this.ensureRecovered(store)
    const lim = Math.min(50, Math.max(1, Number(limit) || 20))
    const rows = store.db.prepare('SELECT * FROM jobs ORDER BY created_at DESC, id DESC LIMIT ?').all(lim)
    const active = this._activeRow(store)
    return { jobs: rows.map(mapJobRow), activeJob: active ? mapJobRow(active) : null }
  }

  getJob(store, jobId) {
    this.ensureRecovered(store)
    const row = this._jobRow(store, jobId)
    const items = store.db.prepare('SELECT * FROM job_items WHERE job_id = ? ORDER BY id ASC').all(row.id).map(mapItemRow)
    return { job: mapJobRow(row), items }
  }

  // ------------------------------------------------------------ 计划

  _normalizeParams(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new AppError('INVALID_PARAMS', '请求参数无效。', 400)
    const task = String(raw.task || '').trim()
    if (!JOB_TASKS.includes(task)) throw new AppError('INVALID_TASK', '不支持的任务类型。', 400)
    const sourceIds = toIdList(raw.sourceIds)
    const fileIds = toIdList(raw.fileIds)
    let instructions = typeof raw.instructions === 'string' ? raw.instructions.trim() : ''
    if (instructions.length > MAX_INSTRUCTIONS) throw new AppError('INSTRUCTIONS_TOO_LONG', `任务要求过长（最多 ${MAX_INSTRUCTIONS} 个字符）。`, 400)
    const targetSlug = typeof raw.targetSlug === 'string' && raw.targetSlug.trim() ? raw.targetSlug.trim() : null
    return { task, sourceIds, fileIds, instructions, targetSlug }
  }

  async _prepare(store, rawParams) {
    const params = this._normalizeParams(rawParams)
    const { task } = params
    const settingsInfo = store.getSettingsInfo()
    const settings = settingsInfo.settings
    const activeRow = this._activeRow(store)
    const plan = {
      task, label: JOB_TASK_LABELS[task] || task, requiresModel: AI_TASKS.includes(task),
      unit: UNITS[task] || '项', itemCount: 0, fileCount: 0, chars: 0, groups: [],
      estimate: { calls: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0, note: '' },
      model: null, target: null, activeJob: activeRow ? mapJobRow(activeRow) : null, warnings: [],
    }
    const warnings = plan.warnings
    let items = []
    let rows = []
    let target = null

    // ---------- 本地任务 ----------
    if (!plan.requiresModel) {
      const listed = await store.getSources()
      const all = listed.sources || []
      let selected = all
      if (params.sourceIds.length) {
        const set = new Set(params.sourceIds)
        selected = all.filter((s) => set.has(s.id))
        if (selected.length !== params.sourceIds.length) throw new AppError('SOURCE_NOT_FOUND', '所选数据来源不存在或已被移除，请刷新后重试。', 400)
      }
      if (!selected.length) throw new AppError('NO_SOURCES', '还没有数据来源，请先在「数据来源」里添加文件或目录。', 400)
      const indexed = store.listIndexedForJobs({ sourceIds: selected.map((s) => s.id) })
      plan.fileCount = indexed.length
      if (task === 'index') {
        items = selected.map((s) => ({
          stage: 'index', kind: 'source', title: s.path,
          input: { sourceId: s.id, kind: s.kind, path: s.path },
        }))
      } else {
        items = [{ stage: 'scan', kind: 'task', title: `扫描重复文件（${selected.length} 个来源）`, input: { sourceIds: selected.map((s) => s.id) } }]
      }
      plan.itemCount = items.length
      plan.estimate.note = '本地任务，不调用模型，不消耗 Token。'
      return { plan, params: { ...params, sourceIds: selected.map((s) => s.id), fileIds: [] }, items, rows, target }
    }

    // ---------- AI 任务 ----------
    rows = store.listIndexedForJobs({ sourceIds: params.sourceIds, fileIds: params.fileIds })
      .filter((r) => rowText(r).trim().length > 0)
    if (!rows.length) {
      throw new AppError('NO_FILES', (params.sourceIds.length || params.fileIds.length)
        ? '所选范围内没有已建立索引且含正文的文件，请先到「数据来源」重新扫描，或改选其他范围。'
        : '知识库里还没有已建立索引且含正文的文件，请先添加数据来源并建立索引。', 400)
    }
    // 与 model.resolve 的报错文案保持一致（无可用路由 → 400 MODEL_UNAVAILABLE）
    const selection = await this.model.resolve(settings.ai)
    plan.model = { provider: selection.provider, model: selection.model }
    params.fileIds = rows.map((r) => r.id)
    const mapped = { ...params, sourceIds: params.sourceIds, fileIds: params.fileIds }

    if (task === 'compile' && params.targetSlug) {
      target = store.getPage(params.targetSlug)
      if (!target) throw new AppError('PAGE_NOT_FOUND', '要达到的目标知识页面不存在。', 404)
      plan.target = { slug: target.slug, title: target.title }
    }

    const chars = rows.reduce((n, r) => n + rowText(r).length, 0)
    plan.fileCount = rows.length
    plan.chars = chars
    let calls = 0
    let inputTokens = 0
    let outputTokens = 0

    if (task === 'summary') {
      items = rows.map((r) => ({ stage: 'file', kind: 'file', title: r.name || r.path, file_id: r.id, input: { fileId: r.id } }))
      calls = rows.length
      for (const r of rows) { inputTokens += roughTokens(rowText(r).slice(0, SUMMARY_MAX_CHARS)) + 420; outputTokens += 460 }
    } else if (task === 'classify') {
      items = rows.map((r) => ({ stage: 'file', kind: 'file', title: r.name || r.path, file_id: r.id, input: { fileId: r.id } }))
      calls = rows.length
      for (const r of rows) { inputTokens += roughTokens(rowText(r).slice(0, CLASSIFY_MAX_CHARS)) + 380; outputTokens += 180 }
    } else if (task === 'compile') {
      const small = rows.length <= SMALL_COMPILE_FILES && chars <= SMALL_COMPILE_CHARS
      if (small) {
        items = [{ stage: 'compose', kind: 'compose', title: params.targetSlug ? `汇总并更新 Wiki：${target.title}` : '编译 Wiki 草稿', input: {} }]
        calls = 1
        inputTokens = roughTokens(rows.map(rowText).join('\n').slice(0, SMALL_COMPILE_CHARS)) + 900 + (target ? roughTokens((target.content || '').slice(0, 16000)) : 0)
        outputTokens = 3200
      } else {
        const needSummary = rows.filter((r) => !(r.summary && String(r.summary).trim()))
        const groups = chunkRows(rows, MAP_MAX_FILES, MAP_MAX_CHARS)
        plan.groups = groups.map((g, i) => ({ index: i, fileCount: g.length, fileIds: g.map((r) => r.id), chars: g.reduce((n, r) => n + rowText(r).length, 0) }))
        let idx = 0
        for (const r of needSummary) {
          items.push({ stage: 'prepare', kind: 'file', title: `补全摘要：${r.name || r.path}`, file_id: r.id, idx: idx++, input: { fileId: r.id } })
        }
        idx = 0
        for (const g of groups) {
          items.push({
            stage: 'map', kind: 'group', title: `提炼研究笔记（第 ${idx + 1}/${groups.length} 组）`, idx: idx, file_ids: g.map((r) => r.id),
            input: { fileIds: g.map((r) => r.id), groupIndex: idx + 1, totalGroups: groups.length, chars: g.reduce((n, r) => n + rowText(r).length, 0) },
          })
          idx++
        }
        items.push({ stage: 'compose', kind: 'compose', idx: 0, title: params.targetSlug ? `汇总并更新 Wiki：${target.title}` : '汇总研究笔记，编译 Wiki 草稿', input: {} })
        // 估算
        calls = needSummary.length + groups.length + 1
        for (const r of needSummary) { inputTokens += roughTokens(rowText(r).slice(0, SUMMARY_MAX_CHARS)) + 420; outputTokens += 460 }
        let notesTokens = 0
        for (const g of groups) {
          const c = g.reduce((n, r) => n + rowText(r).length, 0)
          inputTokens += roughTokens(g.map(rowText).join('\n').slice(0, MAP_MAX_CHARS)) + 650
          outputTokens += 1800
          notesTokens += Math.min(4200, Math.ceil(roughTokens(rowText(g[0]).slice(0, 4000)) * 0.9) + 300)
        }
        inputTokens += Math.min(60000, notesTokens) + 1400 + (target ? roughTokens((target.content || '').slice(0, 20000)) + 1200 : 0)
        outputTokens += 5200
        if (needSummary.length) warnings.push(`有 ${needSummary.length} 个文件尚无摘要，编译前会先补全它们的摘要（额外 ${needSummary.length} 次模型调用，计入本次估算）。`)
        warnings.push(`文件较多：分 ${groups.length} 组提炼研究笔记，再汇总为一篇 Wiki 草稿；每组约 ${MAP_MAX_CHARS} 字符上限，超出部分不会送给模型。`)
      }
    } else if (task === 'relate') {
      const groups = chunkRows(rows, RELATE_MAX_FILES, RELATE_MAX_CHARS)
      plan.groups = groups.map((g, i) => ({ index: i, fileCount: g.length, fileIds: g.map((r) => r.id), chars: g.reduce((n, r) => n + rowText(r).length, 0) }))
      groups.forEach((g, i) => {
        calls++
        inputTokens += roughTokens(g.map(rowText).join('\n').slice(0, RELATE_MAX_CHARS)) + 700
        outputTokens += 2400
        items.push({
          stage: 'batch', kind: 'group', title: `发现关联（第 ${i + 1}/${groups.length} 批）`, idx: i, file_ids: g.map((r) => r.id),
          input: { fileIds: g.map((r) => r.id), batchIndex: i + 1, totalBatches: groups.length },
        })
      })
    } else if (task === 'conflicts') {
      const groups = chunkRows(rows, CONFLICT_MAX_FILES, CONFLICT_MAX_CHARS)
      plan.groups = groups.map((g, i) => ({ index: i, fileCount: g.length, fileIds: g.map((r) => r.id), chars: g.reduce((n, r) => n + rowText(r).length, 0) }))
      const pages = store.getPagesBrief()
      const pagesTokens = Math.min(8000, roughTokens(pages.map((p) => `${p.title}\n${p.summary || ''}`).join('\n').slice(0, 16000)))
      groups.forEach((g, i) => {
        calls++
        inputTokens += roughTokens(g.map(rowText).join('\n').slice(0, CONFLICT_MAX_CHARS)) + 800 + pagesTokens
        outputTokens += 1800
        items.push({
          stage: 'batch', kind: 'group', title: `检查冲突（第 ${i + 1}/${groups.length} 批）`, idx: i, file_ids: g.map((r) => r.id),
          input: { fileIds: g.map((r) => r.id), batchIndex: i + 1, totalBatches: groups.length },
        })
      })
      if (pages.length) warnings.push(`将对照现有 ${pages.length} 篇 Wiki 页面检查矛盾与过期内容。`)
    }

    plan.itemCount = items.length
    plan.estimate = {
      calls, inputTokens, outputTokens, totalTokens: inputTokens + outputTokens,
      note: '按正文长度粗略估算（中文约 1.6 字符/Token，英文约 4 字符/Token）；实际用量取决于模型返回与截断规则。',
    }
    return { plan, params: mapped, items, rows, target }
  }

  async plan(store, rawParams) {
    this.ensureRecovered(store)
    const prepared = await this._prepare(store, rawParams)
    return { plan: prepared.plan }
  }

  // ------------------------------------------------------------ 创建 / 控制

  async start(store, rawParams) {
    this.ensureRecovered(store)
    const active = this._activeRow(store)
    if (active) throw this._activeError(mapJobRow(active))
    const prepared = await this._prepare(store, rawParams)
    // await 之后再检查一次，避免并发创建两个活动任务
    this.ensureRecovered(store)
    const active2 = this._activeRow(store)
    if (active2) throw this._activeError(mapJobRow(active2))

    const { plan, params, items } = prepared
    const jobId = newId('job')
    const now = nowIso()
    const label = this._jobLabel(plan, params)
    const db = store.db
    const insertJob = db.prepare(`INSERT INTO jobs (id, task, label, params, status, total, completed, failed, skipped, current_item, error, estimate, model, result, created_at, started_at, updated_at, finished_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    const insertItem = db.prepare(`INSERT INTO job_items (job_id, idx, stage, kind, title, file_id, file_ids, status, input, result, error, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, NULL, NULL, ?)`)
    db.exec('BEGIN IMMEDIATE')
    try {
      insertJob.run(jobId, plan.task, label, JSON.stringify(params), 'queued', items.length, 0, 0, 0, null, null,
        JSON.stringify(plan.estimate), JSON.stringify(plan.model), null, now, null, now, null)
      // idx 在同一 stage 内必须唯一（job_items 上有 (job_id, stage, idx) 唯一约束）：
      // 未显式给出 idx 的项（摘要 / 分类 / 小库编译等）按同 stage 顺序自动编号。
      const stageCounts = new Map()
      for (const it of items) {
        const next = stageCounts.get(it.stage) || 0
        stageCounts.set(it.stage, next + 1)
        const idx = typeof it.idx === 'number' && Number.isFinite(it.idx) ? it.idx : next
        insertItem.run(jobId, idx, it.stage, it.kind, clip(it.title, 200), it.file_id || null, JSON.stringify(it.file_ids || []), JSON.stringify(it.input || {}), now)
      }
      db.exec('COMMIT')
    } catch (err) {
      try { db.exec('ROLLBACK') } catch { /* ignore */ }
      throw err
    }
    const job = mapJobRow(this._jobRow(store, jobId))
    this._launch(store, job)
    return { job }
  }

  _activeError(activeJob) {
    return new AppError('JOB_ACTIVE', `「${activeJob.label}」正在进行中，请等待完成，或先暂停 / 取消该任务。`, 409, { activeJob })
  }

  _jobLabel(plan, params) {
    const base = plan.label
    if (plan.task === 'index') return `${base} · ${plan.itemCount} 个来源`
    if (plan.task === 'duplicates') return `${base} · ${plan.fileCount} 个已索引文件`
    if (plan.task === 'compile') return `${base} · ${plan.fileCount} 个文件${plan.target ? ` → ${plan.target.title}` : ''}`
    return `${base} · ${plan.fileCount} 个文件`
  }

  _launch(store, job) {
    const runtime = {
      jobId: job.id, store, controller: new AbortController(),
      cancelRequested: false, pauseRequested: false, promise: null,
    }
    this.runtime.set(job.id, runtime)
    runtime.promise = new Promise((resolve) => setImmediate(resolve))
      .then(() => this._run(store, job, runtime))
      .catch((err) => { try { this._fatal(store, job.id, err) } catch (e2) { this._log('[intheloop] job fatal handler failed', e2) } })
      .finally(() => { if (this.runtime.get(job.id) === runtime) this.runtime.delete(job.id) })
    return runtime.promise
  }

  async pause(store, jobId) {
    this.ensureRecovered(store)
    const row = this._jobRow(store, jobId)
    if (!AI_TASKS.includes(row.task)) throw new AppError('PAUSE_UNSUPPORTED', '索引和重复检测是本地任务，不支持暂停；可等待完成或取消。', 400)
    if (row.status === 'paused') return { job: mapJobRow(row) }
    if (!ACTIVE_RUN.includes(row.status)) throw new AppError('JOB_NOT_ACTIVE', '任务当前不在运行中，无法暂停。', 409, { job: mapJobRow(row) })
    const runtime = this.runtime.get(row.id)
    const now = nowIso()
    if (!runtime) {
      // 没有执行中的运行时（理论上只会出现在异常场景）：直接把状态落为 paused
      store.db.prepare("UPDATE job_items SET status='pending', updated_at=? WHERE job_id=? AND status='in_progress'").run(now, row.id)
      store.db.prepare("UPDATE jobs SET status='paused', current_item=NULL, updated_at=? WHERE id=?").run(now, row.id)
      this._recount(store, row.id)
      return { job: mapJobRow(this._jobRow(store, row.id)) }
    }
    runtime.pauseRequested = true
    store.db.prepare("UPDATE jobs SET status='pausing', updated_at=? WHERE id=? AND status IN ('queued','running')").run(now, row.id)
    try { runtime.controller.abort(new Error('JOB_PAUSED')) } catch { try { runtime.controller.abort() } catch { /* ignore */ } }
    return { job: mapJobRow(this._jobRow(store, row.id)) }
  }

  async resume(store, jobId) {
    this.ensureRecovered(store)
    const row = this._jobRow(store, jobId)
    if (ACTIVE_RUN.includes(row.status)) throw new AppError('JOB_RUNNING', '任务正在运行中，无需继续。', 409, { job: mapJobRow(row) })
    if (row.status === 'cancelled') throw new AppError('JOB_CANCELLED', '已取消的任务不能继续，请重新创建任务。', 409, { job: mapJobRow(row) })
    if (row.status === 'paused' && this.runtime.has(row.id)) throw new AppError('JOB_RUNNING', '任务正在恢复中。', 409, { job: mapJobRow(row) })
    const c = store.db.prepare("SELECT status, COUNT(*) AS n FROM job_items WHERE job_id=? GROUP BY status").all(row.id)
    const cnt = Object.fromEntries(c.map((x) => [x.status, x.n]))
    const failed = cnt.failed || 0
    const pending = cnt.pending || 0
    if (row.status !== 'paused' && failed === 0 && pending === 0) throw new AppError('JOB_DONE', '任务已全部完成，没有需要重试的项。', 409, { job: mapJobRow(row) })
    const now = nowIso()
    store.db.prepare("UPDATE job_items SET status='pending', error=NULL, updated_at=? WHERE job_id=? AND status IN ('failed','in_progress')").run(now, row.id)
    store.db.prepare("UPDATE jobs SET status='queued', current_item=NULL, error=NULL, finished_at=NULL, updated_at=? WHERE id=?").run(now, row.id)
    this._recount(store, row.id)
    const job = mapJobRow(this._jobRow(store, row.id))
    this._launch(store, job)
    return { job }
  }

  async cancel(store, jobId) {
    this.ensureRecovered(store)
    const row = this._jobRow(store, jobId)
    if (row.status === 'cancelled') return { job: mapJobRow(row) }
    if (!LOCKING.includes(row.status)) throw new AppError('JOB_NOT_ACTIVE', '任务已结束，无法取消。', 409, { job: mapJobRow(row) })
    const now = nowIso()
    store.db.prepare("UPDATE job_items SET status='cancelled', updated_at=? WHERE job_id=? AND status IN ('pending','in_progress')").run(now, row.id)
    store.db.prepare("UPDATE jobs SET status='cancelled', current_item=NULL, error=NULL, updated_at=?, finished_at=? WHERE id=?").run(now, now, row.id)
    const runtime = this.runtime.get(row.id)
    if (runtime) {
      runtime.cancelRequested = true
      try { runtime.controller.abort(new Error('JOB_CANCELLED')) } catch { try { runtime.controller.abort() } catch { /* ignore */ } }
    }
    this._recount(store, row.id)
    return { job: mapJobRow(this._jobRow(store, row.id)) }
  }

  /**
   * 跳过失败项：把失败项标记为 skipped，让任务带着已完成的部分收尾。
   * - 运行中的任务不能跳过（等待完成或先取消/暂停）。
   * - 编译任务例外：若「前置研究」有失败、导致「汇总」步骤连带失败，跳过时会重新排队汇总步骤，
   *   用可用的研究笔记继续生成 Wiki 草稿（而不是把汇总也一并跳过）。
   */
  async skip(store, jobId) {
    this.ensureRecovered(store)
    const db = store.db
    const row = this._jobRow(store, jobId)
    if (ACTIVE_RUN.includes(row.status) || this.runtime.has(row.id)) {
      throw new AppError('JOB_RUNNING', '任务正在运行中，无法跳过失败项。请等待完成，或先取消任务。', 409, { job: mapJobRow(row) })
    }
    if (row.status === 'cancelled') throw new AppError('JOB_CANCELLED', '已取消的任务不能跳过失败项，请重新创建任务。', 409, { job: mapJobRow(row) })
    const failed = db.prepare("SELECT id, idx, stage FROM job_items WHERE job_id=? AND status='failed' ORDER BY id ASC").all(jobId)
    if (!failed.length) throw new AppError('JOB_NO_FAILED', '没有可跳过的失败项。', 409, { job: mapJobRow(row) })
    const now = nowIso()
    let skipped = 0
    let requeued = 0
    db.exec('BEGIN IMMEDIATE')
    try {
      for (const f of failed) {
        if (row.task === 'compile' && f.stage === 'compose') {
          db.prepare("UPDATE job_items SET status='pending', error=NULL, updated_at=? WHERE id=? AND status='failed'").run(now, f.id)
          requeued++
        } else {
          db.prepare("UPDATE job_items SET status='skipped', error=NULL, updated_at=? WHERE id=? AND status='failed'").run(now, f.id)
          skipped++
        }
      }
      const counts = this._recount(store, row.id)
      if (requeued > 0 && counts.failed === 0) {
        // 重新排队汇总步骤；若还有其它 pending 项也一并继续
        db.prepare("UPDATE jobs SET status='queued', error=NULL, finished_at=NULL, current_item=NULL, updated_at=? WHERE id=?").run(now, row.id)
      } else if (counts.failed === 0 && counts.pending === 0 && counts.in_progress === 0) {
        db.prepare("UPDATE jobs SET status='completed', error=NULL, current_item=NULL, updated_at=?, finished_at=COALESCE(finished_at, ?) WHERE id=?").run(now, now, row.id)
      } else {
        db.prepare('UPDATE jobs SET updated_at=? WHERE id=?').run(now, row.id)
      }
      db.exec('COMMIT')
    } catch (err) {
      try { db.exec('ROLLBACK') } catch { /* ignore */ }
      throw err
    }
    const job = mapJobRow(this._jobRow(store, row.id))
    if (requeued > 0) this._launch(store, job)
    return { job, skipped, requeued }
  }

  /** 等待任务进入终态（工具 kb_compile 使用）。超时返回当前快照，任务继续在后台运行。 */
  async waitForJob(store, jobId, { timeoutMs = 240000, pollMs = 250 } = {}) {
    const started = Date.now()
    for (;;) {
      const row = this._jobRow(store, jobId)
      if (!LOCKING.includes(row.status)) return mapJobRow(row)
      if (Date.now() - started >= timeoutMs || this._disposed) return mapJobRow(row)
      await new Promise((r) => { const t = setTimeout(r, pollMs); if (t.unref) t.unref() })
    }
  }

  shutdown() {
    this._disposed = true
    for (const rt of this.runtime.values()) {
      rt.pauseRequested = true
      try { rt.controller.abort(new Error('HOST_SHUTDOWN')) } catch { try { rt.controller.abort() } catch { /* ignore */ } }
    }
  }

  // ------------------------------------------------------------ 执行引擎

  _recount(store, jobId) {
    const db = store.db
    const rows = db.prepare('SELECT status, COUNT(*) AS c FROM job_items WHERE job_id = ? GROUP BY status').all(jobId)
    const c = Object.fromEntries(rows.map((r) => [r.status, r.c]))
    const done = c.done || 0
    const failed = c.failed || 0
    const skipped = (c.skipped || 0) + (c.cancelled || 0)
    const total = Object.values(c).reduce((a, b) => a + b, 0)
    db.prepare('UPDATE jobs SET total=?, completed=?, failed=?, skipped=?, updated_at=? WHERE id=?').run(total, done, failed, skipped, nowIso(), jobId)
    return { total, completed: done, failed, skipped, pending: c.pending || 0, in_progress: c.in_progress || 0 }
  }

  _fatal(store, jobId, err) {
    try {
      const now = nowIso()
      store.db.prepare("UPDATE jobs SET status='failed', current_item=NULL, error=?, updated_at=?, finished_at=? WHERE id=? AND status IN ('queued','running','pausing')")
        .run(clip(String(err?.message || err || '任务执行失败'), 800), now, now, jobId)
      this._recount(store, jobId)
    } catch (e) { this._log('[intheloop] fatal failed', e) }
  }

  async _run(store, job, runtime) {
    const db = store.db
    const task = job.task
    const params = { sourceIds: job.params.sourceIds || [], fileIds: job.params.fileIds || [], instructions: job.params.instructions || '', targetSlug: job.params.targetSlug ?? null }
    const now = nowIso()
    db.prepare("UPDATE jobs SET status='running', started_at=COALESCE(started_at, ?), updated_at=? WHERE id=? AND status='queued'").run(now, now, job.id)

    const state = {
      jobId: job.id, task, params, model: job.model, rowsById: new Map(), target: null, targetError: null,
      llm: null, signal: runtime.controller.signal, acc: parseJson(job.result, null) || this._initialAcc(task),
    }
    if (AI_TASKS.includes(task)) {
      if (!job.model || !job.model.provider || !job.model.model) {
        throw new AppError('MODEL_UNAVAILABLE', '没有可用的模型路由。请先在 DSH 中选择默认模型，或到知识库设置里配置自定义模型。', 400)
      }
      state.llm = this.model.compilerClient({ provider: job.model.provider, model: job.model.model }, state.signal)
      for (const r of store.listIndexedForJobs({ fileIds: params.fileIds })) state.rowsById.set(r.id, r)
      if (task === 'compile' && params.targetSlug) {
        try { state.target = store.getPage(params.targetSlug) } catch (e) { state.targetError = e }
      }
    }

    const pending = db.prepare("SELECT * FROM job_items WHERE job_id=? AND status='pending' ORDER BY id ASC").all(job.id)
    for (const item of pending) {
      if (runtime.cancelRequested || runtime.pauseRequested) break
      const fresh = db.prepare('SELECT status FROM jobs WHERE id=?').get(job.id)
      if (!fresh || fresh.status === 'cancelled' || fresh.status === 'paused') break
      const claim = db.prepare("UPDATE job_items SET status='in_progress', error=NULL, updated_at=? WHERE id=? AND status='pending'").run(nowIso(), item.id)
      if (!claim.changes) continue
      db.prepare('UPDATE jobs SET current_item=?, updated_at=? WHERE id=?').run(item.title, nowIso(), job.id)

      let result
      try {
        result = await this._executeItem(store, state, mapItemRow(item))
      } catch (err) {
        if (runtime.cancelRequested) break
        if (runtime.pauseRequested) {
          db.prepare("UPDATE job_items SET status='pending', updated_at=? WHERE id=? AND status='in_progress'").run(nowIso(), item.id)
          break
        }
        const message = clip(String(err?.message || err || '执行失败'), 700)
        db.prepare("UPDATE job_items SET status='failed', error=?, updated_at=? WHERE id=?").run(message, nowIso(), item.id)
        // 失败项若已产生了部分结果（例如一个目录里大部分文件已入库、少数文件解析失败），
        // 把这一部分计入任务汇总，方便用户看到实际进度。
        if (err && err.partial) {
          try {
            this._mergeAcc(state.task, state.acc, mapItemRow(item), err.partial)
            db.prepare('UPDATE jobs SET result=?, updated_at=? WHERE id=?').run(JSON.stringify(state.acc), nowIso(), job.id)
          } catch { /* ignore */ }
        }
        this._recount(store, job.id)
        continue
      }
      if (runtime.cancelRequested) break
      // 已完成的工作即使在暂停请求之后到达也保留
      db.prepare("UPDATE job_items SET status='done', result=?, error=NULL, updated_at=? WHERE id=? AND status='in_progress'").run(JSON.stringify(result ?? null), nowIso(), item.id)
      this._mergeAcc(state.task, state.acc, mapItemRow(item), result || {})
      db.prepare('UPDATE jobs SET result=?, updated_at=? WHERE id=?').run(JSON.stringify(state.acc), nowIso(), job.id)
      this._recount(store, job.id)
      if (runtime.pauseRequested) break
    }
    this._finalize(store, job.id, runtime)
  }

  _initialAcc(task) {
    switch (task) {
      case 'index': return { sources: 0, added: 0, updated: 0, removed: 0, unchanged: 0, duplicates: 0, skipped: 0, needsOcr: 0, unsupported: 0, errors: [], warnings: [] }
      case 'duplicates': return { groups: [], duplicateFiles: 0, scanned: 0 }
      case 'summary': return { files: 0, summarized: 0, warnings: [] }
      case 'classify': return { files: 0, classified: 0, warnings: [] }
      case 'compile': return { drafts: [], warnings: [] }
      case 'relate': return { drafts: [], warnings: [] }
      case 'conflicts': return { drafts: [], conflicts: 0, warnings: [] }
      default: return {}
    }
  }

  _mergeAcc(task, acc, item, result) {
    if (!acc || typeof acc !== 'object') return
    if (Array.isArray(result.warnings) && result.warnings.length) {
      if (!Array.isArray(acc.warnings)) acc.warnings = []
      for (const w of result.warnings) {
        const s = clip(String(w || '').trim(), 300)
        if (s && !acc.warnings.includes(s)) acc.warnings.push(s)
      }
      if (acc.warnings.length > MAX_RESULT_WARNINGS) acc.warnings.length = MAX_RESULT_WARNINGS
    }
    const pushDraft = (d) => { if (d && d.id && Array.isArray(acc.drafts) && !acc.drafts.some((x) => x.id === d.id)) acc.drafts.push(d) }
    switch (task) {
      case 'index': {
        acc.sources = (acc.sources || 0) + 1
        for (const k of ['added', 'updated', 'removed', 'unchanged', 'duplicates', 'skipped', 'needsOcr', 'unsupported']) {
          acc[k] = (acc[k] || 0) + (Number(result[k]) || 0)
        }
        if (Array.isArray(result.errors) && result.errors.length) {
          if (!Array.isArray(acc.errors)) acc.errors = []
          for (const e of result.errors) {
            if (acc.errors.length >= MAX_RESULT_ERRORS) break
            acc.errors.push({ sourceId: e?.sourceId ?? null, path: e?.path ?? null, message: clip(String(e?.message || ''), 300) })
          }
        }
        break
      }
      case 'duplicates': {
        acc.groups = Array.isArray(result.groups) ? result.groups : (acc.groups || [])
        acc.duplicateFiles = Number(result.duplicateFiles) || 0
        acc.scanned = Number(result.scanned) || 0
        break
      }
      case 'summary': acc.files = (acc.files || 0) + 1; if (result.summary) acc.summarized = (acc.summarized || 0) + 1; break
      case 'classify': acc.files = (acc.files || 0) + 1; if (result.category) acc.classified = (acc.classified || 0) + 1; break
      case 'compile': {
        if (result.draftId) pushDraft({ id: result.draftId, title: result.title, slug: result.slug, kind: result.kind, category: result.category })
        break
      }
      case 'relate': for (const d of result.drafts || []) pushDraft(d); break
      case 'conflicts': {
        for (const d of result.drafts || []) pushDraft(d)
        acc.conflicts = (acc.conflicts || 0) + (Number(result.conflicts) || (result.drafts ? result.drafts.length : 0))
        break
      }
      default: break
    }
  }

  _finalize(store, jobId, runtime) {
    const db = store.db
    const counts = this._recount(store, jobId)
    const row = this._jobRow(store, jobId)
    const now = nowIso()
    if (runtime.cancelRequested || row.status === 'cancelled') {
      if (row.status !== 'cancelled') {
        db.prepare("UPDATE jobs SET status='cancelled', current_item=NULL, error=NULL, updated_at=?, finished_at=? WHERE id=?").run(now, now, jobId)
      }
      return
    }
    if (runtime.pauseRequested || row.status === 'paused' || row.status === 'pausing') {
      db.prepare("UPDATE jobs SET status='paused', current_item=NULL, updated_at=? WHERE id=?").run(now, jobId)
      return
    }
    let status = 'completed'
    let error = null
    if (counts.failed > 0) {
      status = 'failed'
      error = row.error && String(row.error).trim() ? String(row.error) : `${counts.failed} 项未能完成，可点击「继续」重试失败项（已完成的项不会重复处理）。`
    } else if (row.error && String(row.error).trim()) {
      status = 'failed'
      error = String(row.error)
    } else if (counts.pending > 0 || counts.in_progress > 0) {
      status = 'failed'
      error = '任务未能继续执行，请点击「继续」重试未完成的项。'
    }
    db.prepare('UPDATE jobs SET status=?, current_item=NULL, error=?, updated_at=?, finished_at=? WHERE id=?').run(status, error, now, now, jobId)
  }

  async _executeItem(store, state, item) {
    const { task, params } = state
    switch (task) {
      case 'index': {
        const sourceId = item.input?.sourceId || item.input?.source_id
        const res = await store.rescan({ sourceIds: [sourceId] })
        const errors = Array.isArray(res.errors) ? res.errors : []
        if (errors.length) {
          const [first] = errors
          const firstText = `${shortPath(first?.path || '')} ${clip(String(first?.message || ''), 160)}`.trim()
          const progressed = ['added', 'updated', 'removed', 'unchanged', 'duplicates', 'skipped', 'needsOcr', 'unsupported']
            .some((k) => Number(res[k]) > 0)
          if (progressed) {
            // 部分成功：已解析的文件正常入库；失败的文件单独记录并跳过，不拖垮整个任务。
            return {
              ...res, sourceId,
              warnings: [`「${item.title || '来源'}」有 ${errors.length} 个文件处理失败，已跳过（其余文件正常入库）。例如：${firstText}。可稍后在「数据来源」中重新扫描重试。`],
            }
          }
          const err = new Error(`${errors.length} 个文件或路径处理失败：${errors.slice(0, 3).map((e) => `${shortPath(e.path || '')} ${clip(String(e.message || ''), 120)}`.trim()).join('；')}`)
          err.partial = res
          throw err
        }
        return { ...res, sourceId }
      }
      case 'duplicates': {
        return await store.dedupe({ sourceIds: params.sourceIds })
      }
      case 'summary': {
        const row = state.rowsById.get(item.fileId)
        if (!row) throw new Error('文件已不在索引中（可能已被移除或不再支持该格式），请重新建立索引后再试。')
        const res = await summarizeFile({ file: row, instructions: params.instructions }, state.llm, { signal: state.signal })
        if (res.summary && String(res.summary).trim()) {
          const tags = mergeTags(row.aiTags, res.tags)
          await store.updateFileSummary(row.id, { summary: res.summary, keyPoints: res.keyPoints || [], tags })
          row.summary = res.summary; row.keyPoints = res.keyPoints || []; row.aiTags = tags
        }
        return { fileId: row.id, title: row.title, summary: res.summary || '', confidence: res.confidence, warnings: res.warnings || [] }
      }
      case 'classify': {
        const row = state.rowsById.get(item.fileId)
        if (!row) throw new Error('文件已不在索引中（可能已被移除或不再支持该格式），请重新建立索引后再试。')
        const res = await classifyFile({ file: row, instructions: params.instructions }, state.llm, { signal: state.signal })
        const tags = mergeTags(row.aiTags, res.tags)
        await store.updateFileClassification(row.id, { category: res.category, tags })
        row.aiCategory = res.category; row.aiTags = tags
        return { fileId: row.id, category: res.category, tags: res.tags || [], confidence: res.confidence, reason: res.reason || '', warnings: res.warnings || [] }
      }
      case 'compile': return await this._compileItem(store, state, item)
      case 'relate': return await this._relateItem(store, state, item)
      case 'conflicts': return await this._conflictsItem(store, state, item)
      default: throw new Error('未知任务类型。')
    }
  }

  _filesOf(state, item) {
    return (item.fileIds || []).map((id) => state.rowsById.get(id)).filter(Boolean)
  }

  async _compileItem(store, state, item) {
    const { params, llm, signal, target, targetError } = state
    if (item.stage === 'prepare') {
      const row = state.rowsById.get(item.fileId)
      if (!row) throw new Error('文件已不在索引中（可能已被移除），请重新建立索引后再试。')
      const res = await summarizeFile({ file: row, instructions: params.instructions }, llm, { signal })
      if (res.summary && String(res.summary).trim()) {
        const tags = mergeTags(row.aiTags, res.tags)
        await store.updateFileSummary(row.id, { summary: res.summary, keyPoints: res.keyPoints || [], tags })
        row.summary = res.summary; row.keyPoints = res.keyPoints || []; row.aiTags = tags
      }
      return { fileId: row.id, summary: res.summary || '', confidence: res.confidence, warnings: [...(res.warnings || []).map((w) => `摘要（${row.name || row.path}）：${w}`)] }
    }
    if (item.stage === 'map') {
      const files = this._filesOf(state, item)
      if (!files.length) throw new Error('本组文件都不在索引中了，请重新建立索引后再试。')
      const res = await extractNotes({
        files, instructions: params.instructions,
        groupIndex: item.input?.groupIndex, totalGroups: item.input?.totalGroups,
      }, llm, { signal })
      if (!res.notes || !String(res.notes).trim()) throw new Error('模型没有返回可用的研究笔记，可点击「继续」重试。')
      return { notes: res.notes, citations: res.citations || [], warnings: res.warnings || [] }
    }
    if (item.stage === 'compose') {
      if (targetError) throw targetError
      const mapFailed = store.db.prepare("SELECT COUNT(*) AS c FROM job_items WHERE job_id=? AND stage='map' AND status='failed'").get(state.jobId).c
      if (mapFailed > 0) throw new Error(`前置的研究笔记有 ${mapFailed} 项失败，尚未汇总。请点击「继续」重试失败项后再生成 Wiki 草稿。`)
      const noteRows = store.db.prepare("SELECT result FROM job_items WHERE job_id=? AND stage='map' AND status='done' ORDER BY id ASC").all(state.jobId)
      const notes = noteRows.map((r) => parseJson(r.result, null)).filter((n) => n && typeof n.notes === 'string' && n.notes.trim()).map((n) => ({ notes: n.notes, citations: Array.isArray(n.citations) ? n.citations : [] }))
      const files = params.fileIds.map((id) => state.rowsById.get(id)).filter(Boolean)
      if (!files.length) throw new Error('参与编译的文件都已不在索引中，请重新建立索引后再试。')
      const res = await composeCompile({
        files, notes: notes.length ? notes : undefined, instructions: params.instructions,
        existingPage: summarizeExisting(target), targetSlug: params.targetSlug || undefined,
      }, llm, { signal })
      const draft = await store.createDraft({
        kind: params.targetSlug ? 'update' : 'new', title: res.title, category: res.category,
        targetSlug: params.targetSlug || undefined, tags: res.tags, summary: res.summary, content: res.content,
        citations: res.citations, confidence: res.confidence, openQuestions: res.openQuestions, origin: 'ai',
        meta: { jobId: state.jobId, task: 'compile', model: state.model, fileCount: files.length, warnings: (res.warnings || []).slice(0, 10) },
      })
      return { draftId: draft.id, title: draft.title, slug: draft.slug, kind: draft.kind, category: draft.category, targetSlug: draft.targetSlug, fileCount: files.length, warnings: res.warnings || [] }
    }
    throw new Error(`未知的编译步骤：${item.stage}`)
  }

  async _relateItem(store, state, item) {
    const { params, llm, signal } = state
    const files = this._filesOf(state, item)
    if (!files.length) throw new Error('本批文件都不在索引中了，请重新建立索引后再试。')
    const res = await composeRelations({ files, instructions: params.instructions }, llm, { signal })
    const draft = await store.createDraft({
      kind: 'new', title: res.title, category: res.category, tags: res.tags, summary: res.summary, content: res.content,
      citations: res.citations, confidence: res.confidence, openQuestions: res.openQuestions, origin: 'ai',
      meta: { jobId: state.jobId, task: 'relate', batchIndex: item.input?.batchIndex, model: state.model, warnings: (res.warnings || []).slice(0, 10) },
    })
    return { drafts: [{ id: draft.id, title: draft.title, slug: draft.slug, kind: draft.kind, category: draft.category }], warnings: res.warnings || [] }
  }

  async _conflictsItem(store, state, item) {
    const { params, llm, signal } = state
    const files = this._filesOf(state, item)
    if (!files.length) throw new Error('本批文件都不在索引中了，请重新建立索引后再试。')
    const pages = store.getPagesBrief()
    const res = await findConflicts({ files, pages, instructions: params.instructions }, llm, { signal })
    const drafts = []
    for (const c of res.conflicts || []) {
      const draft = await store.createDraft({
        kind: 'conflict', title: c.title, summary: c.summary, content: c.content, citations: c.citations,
        confidence: c.confidence, origin: 'ai',
        meta: { jobId: state.jobId, task: 'conflicts', severity: c.severity, suggestedPage: c.targetSlug || null, batchIndex: item.input?.batchIndex, model: state.model, warnings: (res.warnings || []).slice(0, 6) },
      })
      drafts.push({ id: draft.id, title: draft.title, slug: draft.slug, kind: 'conflict', severity: c.severity, suggestedPage: c.targetSlug || null })
    }
    return { drafts, conflicts: drafts.length, warnings: res.warnings || [] }
  }
}

function mapItemRow(row) {
  return {
    id: row.id, idx: row.idx, stage: row.stage, kind: row.kind, title: row.title,
    fileId: row.file_id ?? null, fileIds: parseJson(row.file_ids, []),
    status: row.status, input: parseJson(row.input, null), result: parseJson(row.result, null),
    error: row.error ?? null, updatedAt: row.updated_at,
  }
}

/** 仅用于错误文案的短路径（保留末尾两级，避免把超长绝对路径塞进提示）。 */
function shortPath(p) {
  const s = String(p || '')
  if (s.length <= 64) return s
  const parts = s.split(/[\\/]/).filter(Boolean)
  return '…/' + parts.slice(-2).join('/')
}

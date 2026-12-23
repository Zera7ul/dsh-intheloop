// 知无不言 · Host 服务层：把 knowledge-core / compiler / JobManager / 模型桥接装配在一起。
// 这一层不关心 HTTP 或工具协议，只返回纯数据对象；http.js 与 tools.js 共用。
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import {
  AppError,
  KnowledgeRegistry,
  APP_NAME,
  APP_VERSION,
} from '../packages/knowledge-core/src/index.js'
import { ModelBridge } from './model.js'
import { JobManager } from './job-manager.js'

export const LIMITS = Object.freeze({ maxFiles: 5000, maxFileMb: 25 })

function asObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
}

/** Strip the internal `source` field so the public shape is `{provider, model}|null`. */
function publicModel(sel) {
  if (!sel || !sel.provider || !sel.model) return null
  return { provider: String(sel.provider), model: String(sel.model) }
}

function cleanText(value, max = 500) {
  return String(value ?? '').trim().slice(0, max)
}

function isDirSync(p) {
  try { return fs.statSync(p).isDirectory() } catch { return false }
}

export class KnowledgeService {
  /**
   * @param {any} ctx Cordis context of the running DSH host (used only for the LLM bridge).
   * @param {{logger?: any, dataDir?: string, registry?: any}} [opts]
   */
  constructor(ctx, opts = {}) {
    this.ctx = ctx || null
    this.logger = opts.logger || null
    this.dataDir = opts.dataDir || null
    this.registry = opts.registry || new KnowledgeRegistry(opts.dataDir ? { dataDir: opts.dataDir } : undefined)
    this.model = new ModelBridge(ctx)
    this.jobs = new JobManager({ registry: this.registry, model: this.model, logger: this.logger })
    this._rootsCache = null
  }

  _log(...args) {
    try { if (this.logger && typeof this.logger.warn === 'function') this.logger.warn(...args) } catch { /* ignore */ }
  }

  // ------------------------------------------------------------ knowledge bases

  /** @returns {Promise<any>} the store for one knowledge base id */
  store(id) {
    const kbId = String(id ?? '').trim()
    if (!kbId) throw new AppError('KB_NOT_FOUND', '找不到该知识库。', 404)
    return this.registry.get(kbId)
  }

  async bootstrap() {
    const knowledgeBases = await this.registry.list()
    const model = publicModel(await this.model.tryResolve(null))
    return {
      app: { name: APP_NAME, version: APP_VERSION },
      knowledgeBases,
      model,
      limits: { ...LIMITS },
      defaultStorageRoot: this.registry.defaultStorageRoot,
    }
  }

  async createKnowledge(body) {
    const b = asObject(body)
    const knowledge = await this.registry.create({
      name: b.name,
      description: b.description ?? '',
      storagePath: b.storagePath,
    })
    return { knowledge }
  }

  async updateKnowledge(id, body) {
    const store = this.store(id)
    const b = asObject(body)
    const patch = {}
    if (b.name !== undefined) patch.name = b.name
    if (b.description !== undefined) patch.description = b.description
    if (!Object.keys(patch).length) throw new AppError('INVALID_PARAMS', '没有可更新的内容。', 400)
    const knowledge = await this.registry.update(store.id, patch)
    return { knowledge }
  }

  async overview(id) {
    const store = this.store(id)
    this.jobs.ensureRecovered(store)
    const data = await store.getOverview()
    return data
  }

  async getSettings(id) {
    const store = this.store(id)
    const info = store.getSettingsInfo()
    const availableModel = publicModel(await this.model.tryResolve(info.settings.ai))
    return { ...info, availableModel }
  }

  async saveSettings(id, body) {
    const store = this.store(id)
    const b = asObject(body)
    const patch = {}
    if (b.parse !== undefined) {
      const p = asObject(b.parse)
      const out = {}
      if (p.maxFileMb !== undefined) {
        const n = Number(p.maxFileMb)
        if (!Number.isFinite(n)) throw new AppError('INVALID_SETTINGS', '单文件大小上限必须是数字（MB）。', 400)
        out.maxFileMb = n
      }
      if (p.maxTextChars !== undefined) {
        const n = Number(p.maxTextChars)
        if (!Number.isFinite(n)) throw new AppError('INVALID_SETTINGS', '正文截断长度必须是数字。', 400)
        out.maxTextChars = n
      }
      patch.parse = out
    }
    if (b.ai !== undefined) {
      const a = asObject(b.ai)
      const mode = a.mode === 'custom' ? 'custom' : 'inherit'
      patch.ai = {
        mode,
        provider: mode === 'custom' ? cleanText(a.provider, 120) : '',
        model: mode === 'custom' ? cleanText(a.model, 200) : '',
      }
    }
    if (!patch.parse && !patch.ai) throw new AppError('INVALID_PARAMS', '没有可保存的设置。', 400)
    const info = await this.registry.saveSettings(store.id, patch)
    const availableModel = publicModel(await this.model.tryResolve(info.settings.ai))
    return { ...info, availableModel }
  }

  // ------------------------------------------------------------ search / pages / drafts

  search(id, query, limit) {
    return this.store(id).search(query, limit)
  }

  listPages(id) {
    return this.store(id).listPages()
  }

  getPage(id, slug) {
    const page = this.store(id).getPage(String(slug ?? ''))
    return { page }
  }

  async createPage(id, body) {
    const page = await this.store(id).createPage(asObject(body))
    return { page }
  }

  async updatePage(id, slug, body) {
    const page = await this.store(id).updatePage(String(slug ?? ''), asObject(body))
    return { page }
  }

  async deletePage(id, slug) {
    return await this.store(id).deletePage(String(slug ?? ''))
  }

  async pageHistory(id, slug) {
    const history = await this.store(id).getPageHistory(String(slug ?? ''))
    return { history }
  }

  listDrafts(id, status) {
    return this.store(id).listDrafts(status === undefined || status === null || status === '' ? 'pending' : String(status))
  }

  getDraft(id, draftId) {
    return { draft: this.store(id).getDraft(String(draftId ?? '')) }
  }

  async updateDraft(id, draftId, body) {
    const draft = await this.store(id).updateDraft(String(draftId ?? ''), asObject(body))
    return { draft }
  }

  async approveDraft(id, draftId, body) {
    const result = await this.store(id).approveDraft(String(draftId ?? ''), asObject(body))
    return result
  }

  async rejectDraft(id, draftId) {
    const draft = await this.store(id).rejectDraft(String(draftId ?? ''))
    return { draft }
  }

  async reopenDraft(id, draftId) {
    const draft = await this.store(id).reopenDraft(String(draftId ?? ''))
    return { draft }
  }

  // ------------------------------------------------------------ filesystem browser

  roots() {
    const roots = []
    const seen = new Set()
    const push = (name, p) => {
      if (!p) return
      const key = p.toLowerCase()
      if (seen.has(key)) return
      seen.add(key)
      roots.push({ name, path: p })
    }
    const home = os.homedir()
    push('主目录', home)
    if (process.platform === 'win32') {
      for (let code = 65; code <= 90; code++) {
        const letter = String.fromCharCode(code)
        const p = `${letter}:\\`
        if (isDirSync(p)) push(`${letter}: 盘`, p)
      }
    } else {
      push('根目录', '/')
    }
    return roots
  }

  /**
   * List one directory level only. Never recursive, never reads file contents.
   * @param {string|undefined} rawPath
   * @param {string} [rawMode] 'both' | 'dirs' | 'dir' | 'files' | 'file'
   */
  async browseFs(rawPath, rawMode) {
    const mode = String(rawMode || 'both').toLowerCase()
    const dirsOnly = mode === 'dirs' || mode === 'dir'
    const filesOnly = mode === 'files' || mode === 'file'
    const input = typeof rawPath === 'string' ? rawPath.trim().replace(/^"(.*)"$/, '$1') : ''
    if (!input) {
      return { path: null, parent: null, roots: this.roots(), dirs: [], files: [] }
    }
    if (input.includes('\0')) throw new AppError('INVALID_PATH', '路径无效。', 400)
    const target = path.resolve(input)
    let st
    try { st = await fsp.stat(target) } catch (err) {
      if (err && err.code === 'EACCES') throw new AppError('PERMISSION_DENIED', '没有权限读取该目录。', 400)
      throw new AppError('NOT_FOUND', '找不到该目录，它可能已被移动或删除。', 400)
    }
    if (!st.isDirectory()) throw new AppError('NOT_A_DIRECTORY', '该路径不是一个目录。', 400)
    let entries
    try { entries = await fsp.readdir(target, { withFileTypes: true }) } catch (err) {
      if (err && (err.code === 'EACCES' || err.code === 'EPERM')) throw new AppError('PERMISSION_DENIED', '没有权限读取该目录。', 400)
      throw new AppError('BROWSE_FAILED', `无法读取该目录：${err?.message || '未知错误'}`, 400)
    }
    const dirs = []
    const files = []
    for (const ent of entries) {
      if (!ent || typeof ent.name !== 'string') continue
      const full = path.join(target, ent.name)
      let isDir = ent.isDirectory()
      let isFile = ent.isFile()
      if (ent.isSymbolicLink()) {
        // 符号链接：仅作为文件列出；符号链接目录不提供浏览（防止越出所选根）。
        try {
          const s = await fsp.stat(full)
          isDir = false
          isFile = s.isFile()
        } catch { continue }
      }
      if (isDir) {
        if (!filesOnly) dirs.push({ name: ent.name, path: full })
        continue
      }
      if (!isFile || dirsOnly) continue
      let size = 0
      try { size = (await fsp.stat(full)).size } catch { /* 无法 stat 的文件仍列出，大小记 0 */ }
      files.push({ name: ent.name, path: full, size, ext: path.extname(ent.name).toLowerCase() })
    }
    dirs.sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'))
    files.sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'))
    const parentDir = path.dirname(target)
    const parent = parentDir && parentDir !== target ? parentDir : null
    return { path: target, parent, roots: this.roots(), dirs: dirs.slice(0, LIMITS.maxFiles), files: files.slice(0, LIMITS.maxFiles) }
  }

  // ------------------------------------------------------------ sources

  async scanSources(id, body) {
    const store = this.store(id)
    const b = asObject(body)
    if (!Array.isArray(b.items) || !b.items.length) {
      throw new AppError('INVALID_PARAMS', '请至少选择一个文件或目录。', 400)
    }
    if (b.items.length > 500) throw new AppError('INVALID_PARAMS', '一次最多添加 500 个来源。', 400)
    const scan = await store.scanSources(b.items)
    return { scan }
  }

  async commitScan(id, body) {
    const store = this.store(id)
    const b = asObject(body)
    const scanId = typeof b.scanId === 'string' ? b.scanId.trim() : ''
    if (!scanId) throw new AppError('SCAN_EXPIRED', '扫描结果已失效，请重新扫描。', 400)
    const result = await store.commitScan(scanId)
    const listed = await store.getSources()
    return { ...result, sources: listed.sources }
  }

  async getSources(id) {
    return await this.store(id).getSources()
  }

  async removeSource(id, sourceId) {
    const store = this.store(id)
    if (!sourceId) throw new AppError('SOURCE_NOT_FOUND', '找不到该数据来源。', 404)
    return await store.removeSource(String(sourceId))
  }

  async rescan(id, body) {
    const store = this.store(id)
    const b = asObject(body)
    let sourceId = null
    if (b.sourceId !== undefined && b.sourceId !== null && b.sourceId !== '') {
      if (typeof b.sourceId !== 'string') throw new AppError('INVALID_PARAMS', 'sourceId 必须是字符串。', 400)
      sourceId = b.sourceId.trim()
    }
    const result = await store.rescan({ sourceId })
    const listed = await store.getSources()
    return { ...result, sources: listed.sources }
  }

  async getFile(id, fileId) {
    const store = this.store(id)
    if (!fileId) throw new AppError('FILE_NOT_FOUND', '找不到该文件记录。', 404)
    return await store.getFile(String(fileId))
  }

  async removeFile(id, fileId) {
    const store = this.store(id)
    if (!fileId) throw new AppError('FILE_NOT_FOUND', '找不到该文件记录。', 404)
    return await store.removeFile(String(fileId))
  }

  async removeFiles(id, body) {
    const store = this.store(id)
    return await store.removeFiles(asObject(body).fileIds)
  }

  async dedupe(id, body) {
    const store = this.store(id)
    const b = asObject(body)
    const sourceIds = Array.isArray(b.sourceIds) ? b.sourceIds.map(String) : []
    return await store.dedupe({ sourceIds })
  }

  // ------------------------------------------------------------ jobs

  async planJob(id, body) {
    const store = this.store(id)
    return await this.jobs.plan(store, asObject(body))
  }

  async startJob(id, body) {
    const store = this.store(id)
    return await this.jobs.start(store, asObject(body))
  }

  listJobs(id, limit) {
    const store = this.store(id)
    const n = Number(limit)
    return this.jobs.listJobs(store, { limit: Number.isFinite(n) && n > 0 ? Math.floor(n) : 20 })
  }

  _slimItem(it) {
    return {
      idx: it.idx, stage: it.stage, kind: it.kind, title: it.title,
      status: it.status, error: it.error ?? null,
    }
  }

  getJob(id, jobId) {
    const store = this.store(id)
    const { job, items } = this.jobs.getJob(store, jobId)
    const slim = (items || []).map((it) => this._slimItem(it))
    return { job: { ...job, items: slim }, items: slim }
  }

  pauseJob(id, jobId) { return this.jobs.pause(this.store(id), jobId) }
  resumeJob(id, jobId) { return this.jobs.resume(this.store(id), jobId) }
  cancelJob(id, jobId) { return this.jobs.cancel(this.store(id), jobId) }
  skipJob(id, jobId) { return this.jobs.skip(this.store(id), jobId) }

  // ------------------------------------------------------------ tools helpers

  async listKbs() {
    return await this.registry.list()
  }

  /**
   * Resolve a knowledge base from an optional tool argument (`kb` can be an id or a name).
   * When omitted and there is exactly one knowledge base, that one is used.
   */
  async resolveKb(key) {
    const kbs = await this.registry.list()
    if (!kbs.length) {
      throw new AppError('KB_NOT_FOUND', '还没有任何知识库。请先在「知识库 → 数据来源」创建知识库并添加文件或目录。', 404)
    }
    const raw = key === undefined || key === null ? '' : String(key).trim()
    if (!raw) {
      if (kbs.length === 1) return kbs[0]
      const names = kbs.map((k) => `${k.name}（${k.id}）`).join('、')
      throw new AppError('KB_AMBIGUOUS', `当前有多个知识库：${names}。请通过 kb 参数指定知识库名称或 ID。`, 400, { knowledgeBases: kbs.map((k) => ({ id: k.id, name: k.name })) })
    }
    const lower = raw.toLowerCase()
    const byId = kbs.find((k) => String(k.id).toLowerCase() === lower)
    if (byId) return byId
    const byName = kbs.find((k) => String(k.name).trim().toLowerCase() === lower)
    if (byName) return byName
    const names = kbs.map((k) => `${k.name}（${k.id}）`).join('、')
    throw new AppError('KB_NOT_FOUND', `找不到知识库「${raw}」。当前可用的知识库：${names}。`, 404, { knowledgeBases: kbs.map((k) => ({ id: k.id, name: k.name })) })
  }

  shutdown() {
    try { this.jobs.shutdown() } catch { /* ignore */ }
    try { this.registry.closeAll() } catch { /* ignore */ }
  }
}

export { AppError, publicModel }

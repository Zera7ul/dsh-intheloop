import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { AppError } from './errors.js'
import { KnowledgeStore } from './store.js'
import { atomicWrite, ensureDir, newId, nowIso } from './util.js'

export function defaultDataDir() {
  const base = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  const current = path.join(base, 'intheloop')
  // 兼容更名前的数据目录：新目录尚未建立而旧的 zhiwubuyan 目录存在时沿用旧目录，避免既有知识库“消失”。
  if (!fs.existsSync(current)) {
    const legacy = path.join(base, 'zhiwubuyan')
    if (fs.existsSync(legacy)) return legacy
  }
  return current
}

/** 管理多个完全独立的知识库（每个库一个用户指定目录）。 */
export class KnowledgeRegistry {
  constructor({ dataDir } = {}) {
    this.dataDir = path.resolve(dataDir || defaultDataDir())
    this.defaultStorageRoot = path.join(this.dataDir, 'knowledge')
    this.registryFile = path.join(this.dataDir, 'registry.json')
    this._stores = new Map()
    this._registry = null
  }

  _loadRegistry() {
    if (this._registry) return this._registry
    if (!fs.existsSync(this.registryFile)) {
      this._registry = { version: 1, knowledgeBases: [] }
      return this._registry
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(this.registryFile, 'utf8'))
      if (!parsed || !Array.isArray(parsed.knowledgeBases)) throw new Error('格式无效')
      this._registry = { version: 1, knowledgeBases: parsed.knowledgeBases.filter((k) => k && k.id && k.storagePath) }
    } catch (err) {
      throw new AppError('REGISTRY_INVALID', `知识库注册表无法读取：${this.registryFile}（${err.message}）`, 500)
    }
    return this._registry
  }

  async _saveRegistry() {
    await ensureDir(this.dataDir)
    await atomicWrite(this.registryFile, JSON.stringify(this._registry, null, 2))
  }

  _zeroCounts() { return { files: 0, pages: 0, draftsPending: 0, sources: 0, unsupported: 0, needsOcr: 0 } }

  _entrySummary(entry) {
    return {
      id: entry.id, name: entry.name || '未命名知识库', description: entry.description || '',
      storagePath: entry.storagePath, createdAt: entry.createdAt, updatedAt: entry.updatedAt || entry.createdAt,
      counts: this._zeroCounts(),
    }
  }

  async list() {
    const reg = this._loadRegistry()
    const out = []
    for (const entry of reg.knowledgeBases) {
      const summary = this._entrySummary(entry)
      try {
        if (!fs.existsSync(entry.storagePath)) {
          summary.error = '存储目录不存在或暂不可访问'
          out.push(summary)
          continue
        }
        const store = this._open(entry)
        const info = store.getInfo()
        out.push({ ...summary, ...info })
      } catch (err) {
        summary.error = err.message || '无法打开知识库'
        out.push(summary)
      }
    }
    return out
  }

  _entry(id) {
    const reg = this._loadRegistry()
    const entry = reg.knowledgeBases.find((k) => k.id === id)
    if (!entry) throw new AppError('KB_NOT_FOUND', '找不到该知识库。', 404)
    return entry
  }

  _open(entry) {
    let store = this._stores.get(entry.id)
    if (store) return store
    store = new KnowledgeStore(entry)
    this._stores.set(entry.id, store)
    return store
  }

  get(id) {
    return this._open(this._entry(String(id)))
  }

  storeForEntry(id) {
    return this.get(id)
  }

  async create({ name, description = '', storagePath } = {}) {
    const n = String(name || '').trim()
    if (!n) throw new AppError('INVALID_NAME', '请填写知识库名称。', 400)
    if (n.length > 80) throw new AppError('INVALID_NAME', '知识库名称不能超过 80 个字符。', 400)
    const reg = this._loadRegistry()
    const id = newId('kb')
    let target
    if (storagePath !== undefined && storagePath !== null && String(storagePath).trim()) {
      const raw = String(storagePath).trim().replace(/^["']|["']$/g, '')
      if (!path.isAbsolute(raw)) throw new AppError('INVALID_PATH', '存储位置必须是绝对路径。', 400)
      target = path.resolve(raw)
    } else {
      target = path.join(this.defaultStorageRoot, id)
    }
    // 不允许两个知识库指向同一目录
    for (const k of reg.knowledgeBases) {
      if (path.resolve(k.storagePath).toLowerCase() === target.toLowerCase()) {
        throw new AppError('KB_EXISTS', '该存储目录已经属于另一个知识库。', 409, { existingId: k.id })
      }
    }
    if (fs.existsSync(target)) {
      let st
      try { st = fs.statSync(target) } catch { throw new AppError('INVALID_PATH', '无法访问所选存储位置。', 400) }
      if (!st.isDirectory()) throw new AppError('INVALID_PATH', '存储位置必须是一个目录。', 400)
      let entries = []
      try { entries = fs.readdirSync(target) } catch { throw new AppError('PERMISSION_DENIED', '没有权限读取该目录。', 403) }
      if (entries.length > 0) {
        if (entries.includes('config.yaml') || entries.includes('knowledge.db')) {
          throw new AppError('STORAGE_KB_EXISTS', '该目录中已经有一个知识库。为防止覆盖，请选择新的空目录。', 409)
        }
        throw new AppError('STORAGE_NOT_EMPTY', '所选目录不是空目录。请选择一个新目录或空目录作为知识库存储位置。', 409)
      }
    } else {
      try { await fsp.mkdir(target, { recursive: true }) } catch (err) { throw new AppError('INVALID_PATH', `无法创建存储目录：${err.message}`, 400) }
    }
    const now = nowIso()
    const entry = { id, name: n, description: String(description || '').trim().slice(0, 500), storagePath: target, createdAt: now, updatedAt: now }
    const store = new KnowledgeStore(entry)
    reg.knowledgeBases.push(entry)
    this._stores.set(id, store)
    await this._saveRegistry()
    return { ...this._entrySummary(entry), ...store.getInfo() }
  }

  async update(id, { name, description } = {}) {
    const entry = this._entry(String(id))
    const store = this.get(entry.id)
    const info = await store.updateInfo({ name, description })
    entry.name = info.name
    entry.description = info.description
    entry.updatedAt = info.updatedAt
    await this._saveRegistry()
    return info
  }

  async saveSettings(id, patch) {
    const entry = this._entry(String(id))
    const store = this.get(entry.id)
    const info = await store.saveSettings(patch)
    entry.updatedAt = store.config.updatedAt
    await this._saveRegistry()
    return info
  }

  closeAll() {
    for (const store of this._stores.values()) { try { store.close() } catch {} }
    this._stores.clear()
  }
}

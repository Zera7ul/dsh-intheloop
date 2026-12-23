import fs from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'
import picomatch from 'picomatch'

export const nowIso = () => new Date().toISOString()

export function newId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(5).toString('hex')}`
}

export async function ensureDir(dir) {
  await fs.mkdir(dir, { recursive: true })
}

export async function pathExists(p) {
  try { await fs.access(p); return true } catch { return false }
}

export async function atomicWrite(filePath, content) {
  await ensureDir(path.dirname(filePath))
  const tmp = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`
  await fs.writeFile(tmp, content, 'utf8')
  try {
    await fs.rename(tmp, filePath)
  } catch (err) {
    // Windows 下某些杀软/索引器短暂占用时重试一次；同时清理临时文件。
    try { await fs.rm(tmp, { force: true }) } catch {}
    if (err && (err.code === 'EPERM' || err.code === 'EACCES')) {
      await fs.rm(filePath, { force: true }).catch(() => {})
      await fs.writeFile(filePath, content, 'utf8')
      return
    }
    throw err
  }
}

export function sha256(data) {
  return crypto.createHash('sha256').update(data).digest('hex')
}

export function hashText(text) {
  return crypto.createHash('sha1').update(String(text)).digest('hex')
}

export function toPosix(p) {
  return String(p).replace(/\\/g, '/')
}

export function extOf(filePath) {
  return path.extname(String(filePath || '')).toLowerCase()
}

export function baseNameNoExt(filePath) {
  return path.basename(String(filePath || ''), path.extname(String(filePath || '')))
}

export function isWindows() {
  return process.platform === 'win32'
}

/** child 是否位于 parent 之内（含相等）；两者应是绝对路径。 */
export function isPathInside(parent, child) {
  const rel = path.relative(path.resolve(parent), path.resolve(child))
  if (rel === '') return true
  return !rel.startsWith('..') && !path.isAbsolute(rel)
}

export function safeJsonParse(text, fallback) {
  try { return JSON.parse(text) } catch { return fallback }
}

/**
 * 生成稳定、可读的 slug。中文等非 ASCII 标题回退为 page-<短哈希>；
 * 拉丁标题保留可读单词。调用方负责用 uniqueSlug 处理冲突。
 */
export function slugify(input, fallbackPrefix = 'page') {
  const raw = String(input || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
  let slug = raw.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').replace(/-{2,}/g, '-').slice(0, 64).replace(/-+$/g, '')
  if (!slug || !/[a-z]/.test(slug)) {
    slug = `${fallbackPrefix}-${hashText(String(input || '')).slice(0, 10)}`
  }
  if (!slug) slug = `${fallbackPrefix}-${Date.now().toString(36)}`
  return slug
}

export function safeFileStem(input, maxLen = 48) {
  const s = String(input || '').normalize('NFKC').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-').replace(/\s+/g, ' ').trim().replace(/\.+$/g, '')
  return (s || 'untitled').slice(0, maxLen).trim() || 'untitled'
}

/** 给历史快照生成可排序、可读的时间戳。 */
export function stampFor(date = new Date()) {
  const p = (n, l = 2) => String(n).padStart(l, '0')
  return `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}-${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}-${p(date.getMilliseconds(), 3)}`
}

export function truncate(text, max = 200) {
  const s = String(text ?? '')
  if (s.length <= max) return s
  return s.slice(0, Math.max(0, max - 1)).trimEnd() + '…'
}

export function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * 把字面路径转成 glob 片段：只对 glob 元字符做字符类转义（例如 `*` → `[*]`），
 * 不使用反斜杠，避免被排除规则里的路径分隔符归一化破坏。
 */
export function escapeGlobLiteral(text) {
  const special = new Set(['*', '?', '[', ']', '{', '}', '(', ')', '+', '@', '!', '|'])
  return Array.from(String(text)).map((ch) => (special.has(ch) ? `[${ch}]` : ch)).join('')
}

/**
 * 轻量 gitignore 风格排除规则：无斜杠的规则匹配任意层级的同名文件/目录/通配；
 * 带斜杠规则相对来源根；`/` 前缀锚定根；尾 `/` 表示仅目录（扫描时会补 **）。
 */
export function makeExcludeMatcher(patterns) {
  const compiled = []
  for (const raw of patterns || []) {
    let p = String(raw || '').trim().replace(/\\/g, '/')
    if (!p || p.startsWith('#')) continue
    let dirOnly = false
    if (p.endsWith('/')) { dirOnly = true; p = p.replace(/\/+$/, '') }
    p = p.replace(/^\.\//, '')
    const anchored = p.startsWith('/')
    if (anchored) p = p.slice(1)
    if (!p) continue
    const hasSlash = p.includes('/')
    const opts = { dot: true, nocase: isWindows(), bash: false }
    try {
      if (!hasSlash && !anchored) {
        // 无斜杠规则匹配任意层级同名文件或目录；如 node_modules、*.tmp、.git
        const nameMatch = picomatch(p, opts)
        const underDir = dirOnly ? null : picomatch(`**/${p}/**`, opts)
        compiled.push({ test: (relPath, isDir) => nameMatch(path.posix.basename(relPath)) || (!dirOnly && (isDir ? (nameMatch(path.posix.basename(relPath)) || underDir(relPath)) : underDir(relPath))) })
      } else {
        const matchers = []
        if (dirOnly) {
          matchers.push(picomatch(`${p}/**`, opts))
          if (!anchored) matchers.push(picomatch(`**/${p}/**`, opts))
        } else {
          matchers.push(picomatch(p, opts))
          if (!p.includes('**')) matchers.push(picomatch(`${p}/**`, opts))
        }
        compiled.push({ test: (relPath) => matchers.some((m) => m(relPath)) })
      }
    } catch { /* 无效 glob 忽略，不影响扫描 */ }
  }
  return (relPath, isDir = false) => compiled.some((c) => c.test(relPath, isDir))
}

export function asArray(value) {
  return Array.isArray(value) ? value : []
}

export function clampInt(value, min, max, fallback) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(n)))
}

export function parseTags(input) {
  if (Array.isArray(input)) {
    return [...new Set(input.map((t) => String(t || '').trim()).filter(Boolean))].slice(0, 12)
  }
  if (typeof input === 'string') {
    return [...new Set(input.split(/[,，\n]/).map((t) => t.trim()).filter(Boolean))].slice(0, 12)
  }
  return []
}

export function plainExcerpt(text, max = 220) {
  return truncate(String(text || '').replace(/\s+/g, ' ').trim(), max)
}

import fs from 'node:fs/promises'
import path from 'node:path'
import { classifyFile } from './parsers.js'
import { AppError } from './errors.js'
import { extOf, isWindows, makeExcludeMatcher, sha256, toPosix } from './util.js'

const MAX_HASH_CONCURRENCY = 8

export function pathKey(p) {
  const abs = path.resolve(String(p))
  return isWindows() ? abs.toLowerCase() : abs
}

export function normalizeExcludePatterns(input) {
  let arr = []
  if (Array.isArray(input)) arr = input
  else if (typeof input === 'string') arr = input.split(/[\n,，;；]/)
  return [...new Set(arr.map((x) => String(x || '').trim()).filter(Boolean))]
}

/**
 * 规范化扫描输入。只接受明确的绝对路径；不存在的路径记录到 warnings（全部无效时抛错）。
 */
export async function normalizeScanItems(rawItems) {
  const warnings = []
  const items = []
  const input = Array.isArray(rawItems) ? rawItems : []
  if (!input.length) throw new AppError('NO_ITEMS', '请至少选择一个文件或目录。', 400)
  for (const raw of input) {
    if (!raw || typeof raw !== 'object') continue
    let p = String(raw.path || '').trim().replace(/^["']|["']$/g, '')
    if (!p) { warnings.push('已忽略空路径。'); continue }
    if (!path.isAbsolute(p)) {
      warnings.push(`已忽略相对路径：${p}（请使用绝对路径）。`)
      continue
    }
    p = path.resolve(p)
    let st
    try { st = await fs.lstat(p) } catch (err) {
      warnings.push(`路径不存在或无法访问：${p}${err && err.code ? `（${err.code}）` : ''}`)
      continue
    }
    let isFile = st.isFile()
    let isDir = st.isDirectory()
    if (st.isSymbolicLink()) {
      try {
        const real = await fs.stat(p)
        isFile = real.isFile()
        isDir = real.isDirectory()
      } catch { /* 悬空链接 */ }
    }
    if (!isFile && !isDir) { warnings.push(`已忽略非普通文件/目录：${p}`); continue }
    const kind = isDir ? 'directory' : 'file'
    const includeSubdirectories = kind === 'directory' ? raw.includeSubdirectories !== false && raw.includeSubdirs !== false : false
    items.push({
      kind, path: p, includeSubdirectories,
      excludePatterns: normalizeExcludePatterns(raw.excludePatterns),
      itemIndex: items.length,
    })
  }
  if (!items.length) {
    throw new AppError('SOURCE_NOT_FOUND', warnings[0] || '未找到可读取的文件或目录。', 400, { warnings })
  }
  return { items, warnings }
}

/** 列出单个来源下的候选文件（不做 hash、不读写内容）。 */
export async function enumerateSource(item, { maxFileMb = 25, maxFiles = 5000 } = {}) {
  const warnings = []
  const candidates = []
  const excludedMatcher = makeExcludeMatcher(item.excludePatterns)
  let excluded = 0
  let symlinksSkipped = 0
  const maxBytes = maxFileMb * 1024 * 1024
  const seen = new Set()

  function addFile(abs, relPath, size, mtimeMs) {
    if (seen.has(pathKey(abs))) return
    seen.add(pathKey(abs))
    if (candidates.length >= maxFiles) {
      throw new AppError('TOO_MANY_FILES', `文件数量超过单次上限 ${maxFiles} 个，请缩小来源范围或添加排除规则。`, 400, { limit: maxFiles })
    }
    const info = classifyFile(abs)
    let scanStatus = info.status // supported | needs_ocr | unsupported
    let reason = info.reason || ''
    if (scanStatus === 'supported' && size > maxBytes) {
      scanStatus = 'unsupported'
      reason = `文件超过大小上限（${maxFileMb} MB）`
    }
    candidates.push({
      path: abs, relPath: toPosix(relPath), name: path.basename(abs), ext: extOf(abs),
      size, mtimeMs, parser: info.parser || null, scanStatus, needsOcr: scanStatus === 'needs_ocr',
      reason, hash: null, scanError: null,
    })
  }

  if (item.kind === 'file') {
    const st = await fs.lstat(item.path).catch(() => null)
    if (!st) return { item, candidates, excluded, symlinksSkipped, warnings: [`路径不存在：${item.path}`] }
    const rel = path.basename(item.path)
    if (excludedMatcher(rel, false)) excluded++
    else addFile(path.resolve(item.path), rel, st.size, Math.trunc(st.mtimeMs || 0))
    return { item, candidates, excluded, symlinksSkipped, warnings }
  }

  async function walk(dir, relDir) {
    let entries
    try {
      entries = await fs.readdir(dir, { withFileTypes: true })
    } catch (err) {
      warnings.push(`无法读取目录：${dir}（${err && err.code ? err.code : '读取失败'}）`)
      return
    }
    entries.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
    for (const ent of entries) {
      const abs = path.join(dir, ent.name)
      const rel = relDir ? `${relDir}/${ent.name}` : ent.name
      if (ent.isSymbolicLink()) { symlinksSkipped++; continue }
      if (ent.isDirectory()) {
        if (excludedMatcher(rel, true)) { excluded++; continue }
        if (item.includeSubdirectories) await walk(abs, rel)
        continue
      }
      if (!ent.isFile()) continue
      if (excludedMatcher(rel, false)) { excluded++; continue }
      let st
      try { st = await fs.stat(abs) } catch (err) { warnings.push(`无法读取文件信息：${abs}`); continue }
      addFile(abs, rel, st.size, Math.trunc(st.mtimeMs || 0))
    }
  }
  await walk(path.resolve(item.path), '')
  return { item, candidates, excluded, symlinksSkipped, warnings }
}

async function hashOne(file) {
  try {
    const buf = await fs.readFile(file.path)
    file.hash = sha256(buf)
    return null
  } catch (err) {
    file.scanError = `无法读取文件：${err && err.code ? err.code : '读取失败'}`
    file.scanStatus = 'unsupported'
    file.reason = file.scanError
    file.needsOcr = false
    return file.scanError
  }
}

export async function hashCandidates(candidates, { concurrency = MAX_HASH_CONCURRENCY } = {}) {
  const hashable = candidates.filter((f) => f.scanStatus === 'supported' || f.scanStatus === 'needs_ocr')
  let cursor = 0
  const errors = []
  const workers = Array.from({ length: Math.max(1, Math.min(concurrency, hashable.length)) }, async () => {
    while (cursor < hashable.length) {
      const idx = cursor++
      const err = await hashOne(hashable[idx])
      if (err) errors.push({ path: hashable[idx].path, message: err })
    }
  })
  await Promise.all(workers)
  return errors
}

/**
 * 收集所有来源的候选文件并按绝对路径去重；保留每个文件所属的 itemIndexes，
 * 以便提交时把重叠来源都关联到同一文件。
 */
export async function collectCandidates(rawItems, settings = {}) {
  const maxFileMb = Number(settings.maxFileMb) || 25
  const maxFiles = Number(settings.maxFiles) || 5000
  const { items, warnings } = await normalizeScanItems(rawItems)
  const filesByKey = new Map()
  const itemsOut = []
  let totalExcluded = 0
  let totalSymlinks = 0
  let totalScannedEntries = 0
  for (const item of items) {
    const res = await enumerateSource(item, { maxFileMb, maxFiles })
    itemsOut.push({
      kind: item.kind, path: item.path, includeSubdirectories: item.includeSubdirectories,
      excludePatterns: item.excludePatterns, exists: true, itemIndex: item.itemIndex,
    })
    totalExcluded += res.excluded
    totalSymlinks += res.symlinksSkipped
    warnings.push(...res.warnings)
    totalScannedEntries += res.candidates.length
    for (const cand of res.candidates) {
      const key = pathKey(cand.path)
      const existing = filesByKey.get(key)
      if (existing) {
        if (!existing.itemIndexes.includes(item.itemIndex)) existing.itemIndexes.push(item.itemIndex)
      } else {
        filesByKey.set(key, { ...cand, itemIndexes: [item.itemIndex] })
      }
    }
  }
  if (filesByKey.size > maxFiles) {
    throw new AppError('TOO_MANY_FILES', `文件数量 ${filesByKey.size} 超过单次上限 ${maxFiles} 个，请缩小来源范围或添加排除规则。`, 400, { limit: maxFiles, found: filesByKey.size })
  }
  // 只为新文件计算 hash（由调用方传入 existingByPath 后再决定更省，但这里统一算，便于预览判重）
  const files = [...filesByKey.values()]
  return { items: itemsOut, files, excluded: totalExcluded, symlinksSkipped: totalSymlinks, warnings }
}

export function previewHashFor(file) {
  return file.hash || null
}

/** 统计数量：以最终 status 为准。 */
export function summarizePreview(files, excluded) {
  const summary = { discovered: files.length, supported: 0, duplicates: 0, unsupported: 0, needsOcr: 0, alreadyIndexed: 0, excluded: excluded || 0 }
  for (const f of files) {
    if (f.status === 'supported') summary.supported++
    else if (f.status === 'duplicate') summary.duplicates++
    else if (f.status === 'already_indexed') summary.alreadyIndexed++
    else if (f.status === 'needs_ocr') summary.needsOcr++
    else summary.unsupported++
  }
  return summary
}

/** 把候选文件列表整理成 API 预览（移除内部 parser/scanner 细节以外的敏感项）。 */
export function publicScanFile(f) {
  return {
    path: f.path, relPath: f.relPath, name: f.name, ext: f.ext, size: f.size,
    status: f.status, reason: f.reason || undefined, duplicateOf: f.duplicateOf || undefined,
  }
}

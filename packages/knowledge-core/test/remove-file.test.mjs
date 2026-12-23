/**
 * 单文件移除单测（node:test + node:assert/strict）。
 *
 * 运行：node --test packages/knowledge-core/test/remove-file.test.mjs
 *
 * 语义：removeFile 只删索引（files / FTS / 解析缓存 / AI 分析），原始文件保持不变；
 * 目录来源会自动追加一条锚定到来源根的字面排除规则，重新扫描不会复活；
 * 单文件来源整体移除；同一文件被多个来源引用时，各来源都会被排除或移除。
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import fsSync from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { KnowledgeStore } from '../src/index.js'
import { escapeGlobLiteral, makeExcludeMatcher } from '../src/util.js'

let seq = 0

async function setup() {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'intheloop-rm-'))
  const src = path.join(tmp, 'src')
  await fs.mkdir(src, { recursive: true })
  const store = new KnowledgeStore({ id: `kb_rm_${++seq}_${Date.now()}`, storagePath: path.join(tmp, 'kb'), name: '移除测试' })
  return { tmp, src, store }
}

async function cleanup({ tmp, store }) {
  try { store.close() } catch { /* 已关闭 */ }
  try { await fs.rm(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }) } catch { /* Windows 偶发占用，忽略清理失败 */ }
}

async function scanAndCommit(store, items) {
  const scan = await store.scanSources(items)
  const committed = await store.commitScan(scan.scanId)
  return { scan, committed }
}

async function expectMissingFile(store, fileId) {
  await assert.rejects(() => store.getFile(fileId), (err) => err && err.code === 'FILE_NOT_FOUND' && err.status === 404)
}

describe('单文件移除（removeFile）', () => {
  it('单文件来源：删除来源与索引，原文件保留，重新扫描不复活', async () => {
    const ctx = await setup()
    const { src, store } = ctx
    try {
      const a = path.join(src, 'a.txt')
      const b = path.join(src, 'b.txt')
      await fs.writeFile(a, 'ALPHA-ONLY 验收资料甲\n', 'utf8')
      await fs.writeFile(b, 'BETA 验收资料乙\n', 'utf8')
      await scanAndCommit(store, [{ kind: 'file', path: a }, { kind: 'file', path: b }])
      let state = await store.getSources()
      assert.equal(state.sources.length, 2)
      assert.equal(state.files.length, 2)
      const rowA = state.files.find((f) => f.path === a)
      assert.ok(rowA && rowA.id)
      assert.ok(store.search('ALPHA-ONLY').groups.files.some((h) => h.id === rowA.id), '删除前应能全文命中')

      const res = await store.removeFile(rowA.id)
      assert.equal(res.removed.fileId, rowA.id)
      assert.equal(res.removed.path, a)
      assert.equal(res.removed.status, 'indexed')
      assert.equal(res.removedSourceIds.length, 1, '单文件来源应被整体移除')
      assert.equal(res.sources.length, 1)
      assert.equal(res.sources[0].path, b)
      assert.deepEqual(res.files.map((f) => f.path), [b])
      assert.ok(fsSync.existsSync(a), '原始文件不得被删除')
      await expectMissingFile(store, rowA.id)
      assert.equal(store.search('ALPHA-ONLY').groups.files.length, 0, 'FTS 索引应同步清空')

      const rescan = await store.rescan({})
      assert.equal(rescan.added, 0, '重新扫描不应把已移除的单文件来源加回来')
      assert.equal(rescan.updated, 0)
      assert.equal(rescan.errors.length, 0)
      state = await store.getSources()
      assert.equal(state.sources.length, 1)
      assert.ok(!state.files.some((f) => f.path === a))
      assert.ok(fsSync.existsSync(a), '重新扫描后原始文件仍在')
    } finally { await cleanup(ctx) }
  })

  it('目录来源：追加锚定到来源根的字面排除规则，重新扫描不复活，同名文件在其他目录不受影响', async () => {
    const ctx = await setup()
    const { src, store } = ctx
    try {
      const docs = path.join(src, 'docs')
      const other = path.join(src, 'other')
      await fs.mkdir(docs, { recursive: true })
      await fs.mkdir(other, { recursive: true })
      const specialRel = 'report[1] (final)!+.md'
      const special = path.join(docs, specialRel)
      const report = path.join(docs, '报告.md')
      const otherReport = path.join(other, '报告.md')
      const nested = path.join(docs, 'sub', 'notes.txt')
      await fs.mkdir(path.dirname(nested), { recursive: true })
      await fs.writeFile(special, '# 特殊文件名\n\n特殊字符文件只在删除前可见。\n', 'utf8')
      await fs.writeFile(report, '# 报告\n\n这是 docs 下的报告，删除后不应复活。\n', 'utf8')
      await fs.writeFile(otherReport, '# 报告\n\n这是 other 下的同名报告，应继续保留。\n', 'utf8')
      await fs.writeFile(nested, '嵌套目录中的笔记。\n', 'utf8')
      await scanAndCommit(store, [{ kind: 'directory', path: src, includeSubdirectories: true }])
      let state = await store.getSources()
      assert.equal(state.sources.length, 1)
      assert.equal(state.files.length, 4)
      const specialRow = state.files.find((f) => f.path === special)
      assert.ok(specialRow && specialRow.id)

      const res1 = await store.removeFile(specialRow.id)
      const expectedPattern = '/docs/' + escapeGlobLiteral(specialRel)
      assert.equal(res1.excludedPatterns.length, 1)
      assert.equal(res1.excludedPatterns[0].pattern, expectedPattern)
      assert.ok(res1.sources[0].excludePatterns.includes(expectedPattern), '来源应记录自动排除规则')
      assert.equal(res1.sources.length, 1, '目录来源应保留')
      assert.ok(!res1.files.some((f) => f.id === specialRow.id))
      assert.ok(fsSync.existsSync(special), '原始文件不得被删除')
      assert.ok(res1.files.some((f) => f.path === otherReport), '其他目录的同名报告不受影响')
      let rescan = await store.rescan({})
      assert.equal(rescan.added, 0, '带特殊字符的被移除文件不应复活')
      assert.equal(rescan.errors.length, 0)
      state = await store.getSources()
      assert.ok(!state.files.some((f) => f.path === special), '重新扫描后特殊文件仍不在索引')
      assert.ok(state.files.some((f) => f.path === otherReport))

      const reportRow = state.files.find((f) => f.path === report)
      assert.ok(reportRow && reportRow.id)
      const res2 = await store.removeFile(reportRow.id)
      assert.deepEqual(res2.excludedPatterns.map((e) => e.pattern), ['/docs/报告.md'])
      assert.deepEqual(res2.sources[0].excludePatterns, [expectedPattern, '/docs/报告.md'], '已有规则应保留')
      assert.ok(res2.files.some((f) => f.path === otherReport), '同名但位于 other/ 的报告不应被锚定规则排除')
      rescan = await store.rescan({})
      assert.equal(rescan.added, 0, '被移除的报告不应复活')
      assert.equal(rescan.errors.length, 0)
      state = await store.getSources()
      assert.ok(!state.files.some((f) => f.path === report || f.path === special))
      assert.ok(state.files.some((f) => f.path === otherReport && f.status === 'indexed'))
      assert.ok(state.files.some((f) => f.path === nested && f.status === 'indexed'))
      assert.ok(fsSync.existsSync(report) && fsSync.existsSync(special), '原始文件仍在原位置')
    } finally { await cleanup(ctx) }
  })

  it('同一文件被目录来源与单文件来源同时引用：单文件来源移除，目录来源排除', async () => {
    const ctx = await setup()
    const { src, store } = ctx
    try {
      const shared = path.join(src, 'shared.txt')
      const other = path.join(src, 'other.txt')
      await fs.writeFile(shared, 'SHARED-CONTENT 共享文件\n', 'utf8')
      await fs.writeFile(other, '其余内容。\n', 'utf8')
      await scanAndCommit(store, [{ kind: 'directory', path: src }, { kind: 'file', path: shared }])
      let state = await store.getSources()
      assert.equal(state.sources.length, 2)
      assert.equal(state.sources.filter((s) => s.kind === 'file').length, 1)
      const row = state.files.find((f) => f.path === shared)
      assert.ok(row && row.id)

      const res = await store.removeFile(row.id)
      assert.equal(res.removedSourceIds.length, 1, '单文件来源应移除')
      assert.equal(res.sources.length, 1, '仅保留目录来源')
      assert.equal(res.sources[0].kind, 'directory')
      assert.deepEqual(res.sources[0].excludePatterns, ['/shared.txt'])
      assert.deepEqual(res.excludedPatterns.map((e) => e.pattern), ['/shared.txt'])
      assert.deepEqual(res.files.map((f) => f.path), [other])
      assert.ok(fsSync.existsSync(shared))

      const rescan = await store.rescan({})
      assert.equal(rescan.added, 0)
      assert.equal(rescan.errors.length, 0)
      state = await store.getSources()
      assert.ok(!state.files.some((f) => f.id === row.id), '重新扫描后共享文件仍不应被收录')
      assert.equal(store.search('SHARED-CONTENT').groups.files.length, 0)
    } finally { await cleanup(ctx) }
  })

  it('追加排除规则与等价来源撞车时：合并文件关联并移除旧来源，不产生 UNIQUE 冲突', async () => {
    const ctx = await setup()
    const { src, store } = ctx
    try {
      const x = path.join(src, 'x.txt')
      const a = path.join(src, 'a.txt')
      await fs.writeFile(x, 'X-FILE-ONLY 待移除\n', 'utf8')
      await fs.writeFile(a, 'A-FILE-KEEP 保留\n', 'utf8')
      await scanAndCommit(store, [{ kind: 'directory', path: src }])
      // 第二个来源指向同一目录，但排除了 x.txt：与本来源追加 /x.txt 后的配置完全等价
      await scanAndCommit(store, [{ kind: 'directory', path: src, excludePatterns: ['/x.txt'] }])
      let state = await store.getSources()
      assert.equal(state.sources.length, 2)
      const second = state.sources.find((s) => s.excludePatterns.includes('/x.txt'))
      const first = state.sources.find((s) => s.id !== second.id)
      assert.ok(first && second)
      const rowX = state.files.find((f) => f.path === x)
      assert.ok(rowX && rowX.id)

      const res = await store.removeFile(rowX.id)
      assert.equal(res.excludedPatterns.length, 0, '规则直接落到已存在的等价来源上，无需新增规则')
      assert.deepEqual(res.removedSourceIds, [first.id], '旧来源被合并后移除')
      assert.equal(res.sources.length, 1)
      assert.equal(res.sources[0].id, second.id)
      assert.deepEqual(res.sources[0].excludePatterns, ['/x.txt'])
      assert.deepEqual(res.files.map((f) => f.path), [a], 'a.txt 的关联合并不丢失')
      assert.ok(fsSync.existsSync(x))
      assert.equal(store.search('X-FILE-ONLY').groups.files.length, 0)

      const rescan = await store.rescan({})
      assert.equal(rescan.added, 0)
      assert.equal(rescan.errors.length, 0)
      state = await store.getSources()
      assert.deepEqual(state.files.map((f) => f.path), [a])
      assert.equal(state.sources.length, 1)
    } finally { await cleanup(ctx) }
  })

  it('解析报错、暂不支持、待 OCR 的文件都可以移除，原文件保留且重新扫描不复活', async () => {
    const ctx = await setup()
    const { src, store } = ctx
    try {
      const good = path.join(src, 'good.txt')
      const broken = path.join(src, 'broken.docx')
      const legacy = path.join(src, '旧资料.doc')
      const image = path.join(src, '照片.png')
      await fs.writeFile(good, '正常文件内容。\n', 'utf8')
      await fs.writeFile(broken, '这不是一个有效的 ZIP 文件，解析应当失败。', 'utf8')
      await fs.writeFile(legacy, 'legacy doc placeholder', 'utf8')
      await fs.writeFile(image, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
      const scan = await store.scanSources([{ kind: 'directory', path: src }])
      await store.commitScan(scan.scanId)
      let state = await store.getSources()
      const byName = (name) => state.files.find((f) => f.name === name)
      const errorRow = byName('broken.docx')
      const unsupportedRow = byName('旧资料.doc')
      const ocrRow = byName('照片.png')
      assert.ok(errorRow && errorRow.status === 'error', '损坏的 DOCX 应记录为 error，并带有错误信息')
      assert.ok(errorRow.error && errorRow.error.length > 0)
      assert.ok(unsupportedRow && unsupportedRow.status === 'unsupported')
      assert.ok(ocrRow && ocrRow.status === 'needs_ocr')

      const resError = await store.removeFile(errorRow.id)
      assert.equal(resError.removed.status, 'error')
      assert.deepEqual(resError.excludedPatterns.map((e) => e.pattern), ['/broken.docx'])
      const resUnsupported = await store.removeFile(unsupportedRow.id)
      assert.equal(resUnsupported.removed.status, 'unsupported')
      assert.deepEqual(resUnsupported.excludedPatterns.map((e) => e.pattern), ['/旧资料.doc'])
      const resOcr = await store.removeFile(ocrRow.id)
      assert.equal(resOcr.removed.status, 'needs_ocr')
      assert.deepEqual(resOcr.excludedPatterns.map((e) => e.pattern), ['/照片.png'])
      assert.deepEqual(resOcr.files.map((f) => f.name), ['good.txt'])
      assert.equal(resOcr.sources[0].excludePatterns.length, 3)
      for (const p of [broken, legacy, image]) assert.ok(fsSync.existsSync(p), `原始文件不应被删除：${p}`)

      const rescan = await store.rescan({})
      assert.equal(rescan.added, 0, '已移除的报错/不支持/待 OCR 文件不应复活')
      assert.equal(rescan.errors.length, 0)
      assert.equal(rescan.removed, 0)
      state = await store.getSources()
      assert.deepEqual(state.files.map((f) => f.name), ['good.txt'])
      await assert.rejects(() => store.removeFile(errorRow.id), (err) => err && err.code === 'FILE_NOT_FOUND' && err.status === 404)
      await assert.rejects(() => store.removeFile(''), (err) => err && err.code === 'FILE_NOT_FOUND')
    } finally { await cleanup(ctx) }
  })
})

describe('escapeGlobLiteral', () => {
  it('转义全部 glob 元字符且不使用反斜杠', () => {
    const raw = 'docs/a*b[c]?d{e}(f)+g@h!i|j.txt'
    const escaped = escapeGlobLiteral(raw)
    assert.equal(escaped, 'docs/a[*]b[[]c[]][?]d[{]e[}][(]f[)][+]g[@]h[!]i[|]j.txt')
    assert.ok(!escaped.includes('\\'), '不应包含反斜杠（会被排除规则路径归一化破坏）')
  })

  it('转义后的规则只做字面匹配，锚定且不误伤兄弟路径', () => {
    const raw = 'docs/a*b[c]?d{e}(f)+g@h!i|j.txt'
    const matcher = makeExcludeMatcher(['/' + escapeGlobLiteral(raw)])
    assert.equal(matcher(raw), true, '应匹配原路径')
    assert.equal(matcher('docs/axb[c]?d{e}(f)+g@h!i|j.txt'), false, '不应把 * 当通配')
    assert.equal(matcher('other/' + raw), false, '锚定到来源根，不应匹配其他目录')
    assert.equal(matcher(raw + '.bak'), false, '不应匹配子路径或附加后缀')
  })
})

describe('批量移除（removeFiles）', () => {
  it('一次移除多个文件：目录来源追加全部排除规则、单文件来源移除、单个失败不影响其余项，重新扫描不复活', async () => {
    const ctx = await setup()
    const { src, store } = ctx
    try {
      const a = path.join(src, 'a.txt')
      const b = path.join(src, 'b.txt')
      const c = path.join(src, 'c.txt')
      const keep = path.join(src, 'keep.txt')
      for (const [p, text] of [[a, 'ALPHA-BATCH 甲\n'], [b, 'BETA-BATCH 乙\n'], [c, 'GAMMA-BATCH 丙\n'], [keep, 'DELTA-KEEP 丁\n']]) {
        await fs.writeFile(p, text, 'utf8')
      }
      await scanAndCommit(store, [
        { kind: 'directory', path: src, includeSubdirectories: true },
        { kind: 'file', path: c },
      ])
      const state = await store.getSources()
      const rowA = state.files.find((f) => f.path === a)
      const rowB = state.files.find((f) => f.path === b)
      const rowC = state.files.find((f) => f.path === c)
      const rowKeep = state.files.find((f) => f.path === keep)
      assert.ok(rowA && rowB && rowC && rowKeep)
      // 界面按来源筛选已入库文件依赖 getSources() 给每个文件附带的 sourceIds。
      const dirSource = state.sources.find((s) => s.kind === 'directory' && s.path === src)
      const fileSource = state.sources.find((s) => s.kind === 'file' && s.path === c)
      assert.ok(dirSource && fileSource)
      for (const [row, label] of [[rowA, 'a.txt'], [rowB, 'b.txt'], [rowKeep, 'keep.txt']]) {
        assert.deepEqual(row.sourceIds, [dirSource.id], label + ' 应只归属目录来源')
      }
      assert.equal(rowC.sourceIds.length, 2, 'c.txt 同时归属目录来源与单文件来源')
      assert.ok(rowC.sourceIds.includes(dirSource.id) && rowC.sourceIds.includes(fileSource.id))

      const res = await store.removeFiles([rowA.id, 'fil_not_exist', rowB.id, rowA.id, rowC.id])
      assert.equal(res.removed.length, 3, '重复 id 去重，不存在的 id 记入 failures')
      assert.deepEqual(res.removed.map((r) => r.fileId), [rowA.id, rowB.id, rowC.id])
      assert.equal(res.failures.length, 1)
      assert.equal(res.failures[0].code, 'FILE_NOT_FOUND')
      assert.deepEqual(res.excludedPatterns.map((e) => e.pattern), ['/a.txt', '/b.txt', '/c.txt'], 'c.txt 同时属于目录来源，也应追加排除规则')
      assert.equal(res.removedSourceIds.length, 1, '单文件来源 c.txt 应被整体移除')
      assert.deepEqual(res.files.map((f) => f.name), ['keep.txt'])
      assert.equal(store.search('ALPHA-BATCH').groups.files.length, 0)
      assert.equal(store.search('BETA-BATCH').groups.files.length, 0)
      assert.equal(store.search('GAMMA-BATCH').groups.files.length, 0)
      for (const p of [a, b, c, keep]) assert.ok(fsSync.existsSync(p), '原始文件不得被删除')
      await expectMissingFile(store, rowA.id)
      await expectMissingFile(store, rowB.id)
      await expectMissingFile(store, rowC.id)

      const rescan = await store.rescan({})
      assert.equal(rescan.added, 0, '已移除的文件不应复活')
      assert.deepEqual((await store.getSources()).files.map((f) => f.name), ['keep.txt'])
    } finally { await cleanup(ctx) }
  })

  it('参数校验：空列表与超过 500 项均报 INVALID_PARAMS', async () => {
    const ctx = await setup()
    try {
      await assert.rejects(() => ctx.store.removeFiles([]), (err) => err && err.code === 'INVALID_PARAMS' && err.status === 400)
      await assert.rejects(() => ctx.store.removeFiles(Array.from({ length: 501 }, (_, i) => `fil_${i}`)), (err) => err && err.code === 'INVALID_PARAMS' && err.status === 400)
    } finally { await cleanup(ctx) }
  })
})

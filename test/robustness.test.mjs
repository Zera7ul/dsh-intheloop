// 知无不言 · 健壮性集成测试
//
// 覆盖：
//   1. 知识页面删除：文件、索引、全文检索、wiki/index.md 同步更新，历史快照保留。
//   2. 来源中个别文件解析失败：其余文件正常入库，失败文件被记录并跳过；任务带警告完成。
//   3. 建立索引任务「全部失败」：失败项可跳过（skip），任务以「已完成 + 跳过 1 项」收尾。
//   4. 编译任务：部分「提炼研究笔记」失败 → 先失败；跳过失败项后重新排队「汇总」步骤，用可用笔记生成草稿。
import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import fs from 'node:fs/promises'
import fsSync from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const BASE = '/api/intheloop'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const MAIN_LINES = ['# 项目验收标准', '', '项目验收分为三个阶段：准备、评审与整改。', '评审通过后进入整改阶段，整改完成由项目经理签字确认。']
const MAIN_TEXT = MAIN_LINES.join('\n') + '\n'

function promptText(request) {
  try { return request.messages[0].content.map((c) => (c && c.text) || '').join('\n') } catch { return '' }
}

function extractEvidence(prompt) {
  let fileId = ''
  let line = null
  let quote = ''
  for (const raw of prompt.split('\n')) {
    const fm = /^fileId: (\S+)\s*$/.exec(raw)
    if (fm) { fileId = fm[1]; continue }
    const lm = /^(\d+)\| (.*)$/.exec(raw)
    if (lm && lm[2].includes('项目验收分为三个阶段')) {
      line = Number(lm[1]); quote = lm[2].trim()
      if (fileId) break
    }
  }
  return { fileId, line: line ?? 3, quote: quote || MAIN_LINES[2] }
}

function fakeReply(request) {
  const purpose = request.purpose || 'summary'
  const prompt = promptText(request)
  if (purpose === 'summary') {
    return {
      summary: '文件说明了项目验收的三个阶段，评审通过后进入整改阶段并由项目经理签字确认。',
      keyPoints: ['验收分为准备、评审、整改三个阶段', '评审通过后进入整改，由项目经理签字确认'],
      tags: ['项目验收'], confidence: 0.92, warnings: [],
    }
  }
  if (purpose === 'classify') {
    return { category: 'projects', tags: ['项目验收', '验收流程'], confidence: 0.9, reason: '内容为项目验收流程与验收标准。', warnings: [] }
  }
  const ev = extractEvidence(prompt)
  if (purpose === 'notes') {
    return {
      notes: '## 验收流程\n\n项目验收分为三个阶段：准备、评审与整改。[1]',
      citations: [{ ref: 1, fileId: ev.fileId, startLine: ev.line, endLine: ev.line, quote: ev.quote, note: '验收三阶段' }],
      warnings: [],
    }
  }
  if (purpose === 'compile' || purpose === 'relate') {
    return {
      title: '项目验收标准汇编',
      category: 'projects',
      tags: ['项目验收', '项目管理'],
      summary: '多份资料共同说明：项目验收分为准备、评审与整改三个阶段，评审通过后进入整改阶段并由项目经理签字确认。',
      content: '# 项目验收标准汇编\n\n项目验收分为三个阶段：准备、评审与整改。[1]\n\n评审通过后进入整改阶段，整改完成由项目经理签字确认。[1]',
      citations: [{ ref: 1, fileId: ev.fileId, startLine: ev.line, endLine: ev.line, quote: ev.quote, note: '验收三阶段' }],
      confidence: 0.9, openQuestions: [], warnings: [],
    }
  }
  return {}
}

async function waitUntil(fn, { timeout = 20000, interval = 50, label = '条件' } = {}) {
  const deadline = Date.now() + timeout
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() > deadline) throw new Error(`等待超时：${label}`)
    await sleep(interval)
  }
}

test('知无不言 · 健壮性：删除页面 / 个别文件失败 / 跳过失败项 / 跳过后续编译', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'intheloop-rb-'))
  const home = path.join(tmp, 'home')
  const dirPlain = path.join(tmp, 'plain')
  const dirMix = path.join(tmp, 'mix')
  const dirBad = path.join(tmp, 'only-bad')
  const dirBig = path.join(tmp, 'big')
  for (const d of [home, dirPlain, dirMix, dirBad, dirBig]) await fs.mkdir(d, { recursive: true })

  await fs.writeFile(path.join(dirPlain, '主文件.md'), MAIN_TEXT, 'utf8')
  await fs.writeFile(path.join(dirMix, '好文件.md'), MAIN_TEXT, 'utf8')
  await fs.writeFile(path.join(dirMix, '损坏文件.docx'), 'this is definitely not a valid docx zip archive', 'utf8')
  await fs.writeFile(path.join(dirBad, '损坏文件.docx'), 'this is definitely not a valid docx zip archive', 'utf8')
  // 7 个文件 × 约 4.2K 字符 > SMALL_COMPILE_CHARS(24000)，触发「补全摘要 → 提炼研究笔记 → 汇总」的编译流程
  const filler = '这是一段用于测试批量编译的填充说明文字，包含项目验收的背景、流程与责任分工。'.repeat(90)
  const bigNames = []
  for (let i = 1; i <= 7; i++) {
    const name = `批量资料-${i}.md`
    bigNames.push(name)
    const text = `# 批量资料 ${i}\n\n${MAIN_LINES[2]}\n${MAIN_LINES[3]}\n\n${filler}\n`
    await fs.writeFile(path.join(dirBig, name), text, 'utf8')
  }

  process.env.DSH_HOME = home

  const requests = []
  const llmState = { failNotesAt: 0, notesCalls: 0 }
  const fakeLlm = {
    async listProviders() { return [{ id: 'fake', name: 'Fake Provider' }] },
    async listModels(provider) { return [{ provider: provider || 'fake', id: 'fake-1', name: 'Fake Model 1' }] },
    async stream(request) {
      requests.push(request)
      if (request.purpose === 'notes') {
        llmState.notesCalls++
        if (llmState.failNotesAt && llmState.notesCalls === llmState.failNotesAt) {
          throw new Error('模拟模型暂时不可用')
        }
      }
      const text = JSON.stringify(fakeReply(request))
      return (async function* () {
        const mid = Math.ceil(text.length / 2)
        yield { type: 'text-delta', text: text.slice(0, mid) }
        yield { type: 'text-delta', text: text.slice(mid) }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    },
  }

  const cleanups = []
  const tools = new Map()
  let webCfg = null
  const ctx = {
    get(name) {
      if (name === 'llm') return fakeLlm
      if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'fake', model: 'fake-1' }) }
      return null
    },
    effect(fn) { const d = fn(); if (typeof d === 'function') cleanups.push(d) },
    webServer: { register(cfg) { webCfg = cfg; return () => { webCfg = null } } },
    tools: { register(tool) { tools.set(tool.name, tool); return () => tools.delete(tool.name) } },
    logger: { info() {}, warn() {}, error() {}, debug() {} },
  }

  const { apply } = await import('../index.js')
  apply(ctx)

  const server = http.createServer((req, res) => webCfg.handler(req, res))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${server.address().port}`

  async function call(method, p, body) {
    const res = await fetch(origin + BASE + p, {
      method,
      headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    })
    const text = await res.text()
    let json = null
    try { json = JSON.parse(text) } catch { /* not json */ }
    return { status: res.status, json, text }
  }
  const api = {
    get: (p) => call('GET', p),
    post: (p, body = {}) => call('POST', p, body),
    put: (p, body = {}) => call('PUT', p, body),
    del: (p) => call('DELETE', p),
  }
  function ok(r, label) {
    assert.equal(r.status, 200, `${label} 期望 HTTP 200，实际 ${r.status}：${r.text}`)
    assert.ok(r.json && r.json.ok === true, `${label} 期望 ok:true，实际：${r.text}`)
    return r.json
  }
  function fail(r, label, status) {
    assert.equal(r.status, status, `${label} 期望 HTTP ${status}，实际 ${r.status}：${r.text}`)
    assert.ok(r.json && r.json.ok === false && r.json.error && r.json.error.code, `${label} 期望 ok:false + error.code：${r.text}`)
    return r.json.error
  }
  async function newKb(name) {
    const created = ok(await api.post('/knowledge', { name }), `创建知识库 ${name}`)
    return created.knowledge
  }
  async function addSource(kb, dir, extra = {}) {
    const scanned = ok(await api.post(`/knowledge/${kb.id}/sources/scan`, {
      items: [{ kind: 'directory', path: dir, includeSubdirectories: true, excludePatterns: [], ...extra }],
    }), 'POST sources/scan')
    const committed = ok(await api.post(`/knowledge/${kb.id}/sources/commit`, { scanId: scanned.scan.scanId }), 'POST sources/commit')
    const got = ok(await api.get(`/knowledge/${kb.id}/sources`), 'GET sources')
    return { scanned, committed, sources: got.sources, files: got.files }
  }
  async function waitJob(kb, jobId, label) {
    return await waitUntil(async () => {
      const j = ok(await api.get(`/knowledge/${kb.id}/jobs/${jobId}`), `GET job ${label}`)
      if (['completed', 'failed', 'cancelled'].includes(j.job.status)) return j
      return null
    }, { label })
  }

  try {
    // =====================================================================
    // 1. 删除知识页面
    // =====================================================================
    const kb1 = await newKb('删除页面测试库')
    const pageCreated = ok(await api.post(`/knowledge/${kb1.id}/pages`, {
      title: '现场验收纪要', category: 'events', tags: ['验收'], content: '# 现场验收纪要\n\n独一无二的关键词：麒麟验收标记KIRIN-42。\n',
    }), 'POST pages')
    const page = pageCreated.page
    assert.ok(page && page.slug, '创建页面应返回 page.slug')
    const pageAbs = path.join(kb1.storagePath, ...page.filePath.split('/'))
    fsSync.accessSync(pageAbs)
    assert.ok(ok(await api.get(`/knowledge/${kb1.id}/search?q=` + encodeURIComponent('KIRIN-42')), '搜索已建页面').groups.wiki.length >= 1)
    assert.ok(fsSync.readFileSync(path.join(kb1.storagePath, 'wiki', 'index.md'), 'utf8').includes(page.title), 'wiki/index.md 应列出该页面')

    const del = ok(await api.del(`/knowledge/${kb1.id}/pages/${page.slug}`), 'DELETE page')
    assert.equal(del.deleted, true)
    assert.equal(del.slug, page.slug)
    assert.equal(del.historyKept, `history/${page.slug}`)
    assert.equal(fsSync.existsSync(pageAbs), false, '删除后 Wiki 目录中的 Markdown 文件应被移除')
    fail(await api.get(`/knowledge/${kb1.id}/pages/${page.slug}`), 'GET deleted page', 404)
    assert.equal(ok(await api.get(`/knowledge/${kb1.id}/pages`), 'GET pages（删除后）').total, 0)
    assert.equal(ok(await api.get(`/knowledge/${kb1.id}/search?q=` + encodeURIComponent('KIRIN-42')), '搜索删除后的页面').groups.wiki.length, 0, '全文检索不应再命中已删除页面')
    const indexAfter = fsSync.readFileSync(path.join(kb1.storagePath, 'wiki', 'index.md'), 'utf8')
    assert.ok(!indexAfter.includes(page.title), 'wiki/index.md 不应再列出已删除页面')
    assert.ok(indexAfter.includes('还没有正式 Wiki 页面'), 'wiki/index.md 应显示空状态')
    const histFiles = fsSync.readdirSync(path.join(kb1.storagePath, 'history', page.slug))
    assert.ok(histFiles.length >= 1, '历史快照应保留，便于找回旧版本')
    fail(await api.del(`/knowledge/${kb1.id}/pages/${page.slug}`), '再次 DELETE page', 404)
    await assert.rejects(() => tools.get('kb_read').execute({ kb: kb1.id, id: page.slug }, {}), /找不到/, 'kb_read 读取已删除页面应给出明确错误')

    // =====================================================================
    // 2. 个别文件解析失败：其余文件正常入库，索引任务带警告完成
    // =====================================================================
    const kb2 = await newKb('部分失败测试库')
    const mix = await addSource(kb2, dirMix)
    assert.equal(mix.committed.indexed, 1, '好文件应已入库')
    assert.equal(mix.committed.errors.length, 1, '损坏的 docx 应被记为解析失败')
    assert.ok(mix.files.some((f) => f.name === '损坏文件.docx' && f.status === 'error'), '失败文件应作为 error 占位保留')
    assert.equal(mix.files.filter((f) => f.status === 'indexed').length, 1)
    assert.equal(mix.files.filter((f) => f.status === 'indexed' && f.name !== '损坏文件.docx').length, 1, '失败文件不应被当作已索引')

    const planIdx = ok(await api.post(`/knowledge/${kb2.id}/jobs/plan`, { task: 'index' }), 'plan index')
    assert.equal(planIdx.plan.task, 'index')
    const startedIdx = ok(await api.post(`/knowledge/${kb2.id}/jobs`, { task: 'index' }), 'start index job')
    const idxDone = await waitJob(kb2, startedIdx.job.id, 'index（部分成功）')
    assert.equal(idxDone.job.status, 'completed', '部分文件失败不应拖垮整个索引任务：' + JSON.stringify(idxDone.job.error))
    assert.equal(idxDone.job.failed, 0)
    assert.ok(Array.isArray(idxDone.job.result.warnings) && idxDone.job.result.warnings.length === 1, '任务结果应带 1 条部分失败警告')
    assert.ok(idxDone.job.result.warnings[0].includes('损坏文件.docx') && idxDone.job.result.warnings[0].includes('已跳过'), '警告应指出失败文件已跳过：' + idxDone.job.result.warnings[0])
    assert.ok(Array.isArray(idxDone.job.result.errors) && idxDone.job.result.errors.length === 1, '任务结果应保留失败明细')
    assert.equal(idxDone.job.result.errors[0].path, path.join(dirMix, '损坏文件.docx'))
    assert.equal(idxDone.job.result.errors[0].message.length > 0, true)
    assert.ok(fsSync.existsSync(path.join(dirMix, '损坏文件.docx')), '原文件必须原样保留')
    assert.equal(fsSync.readFileSync(path.join(dirMix, '损坏文件.docx'), 'utf8'), 'this is definitely not a valid docx zip archive', '原文件内容不得被修改')

    // =====================================================================
    // 3. 只有失败文件：索引任务失败 → 跳过失败项 → 任务完成
    // =====================================================================
    const kb3 = await newKb('全部失败跳过测试库')
    const bad = await addSource(kb3, dirBad)
    assert.equal(bad.committed.indexed, 0)
    assert.equal(bad.committed.errors.length, 1)
    const startedBad = ok(await api.post(`/knowledge/${kb3.id}/jobs`, { task: 'index' }), 'start index job（全部失败）')
    const badFailed = await waitJob(kb3, startedBad.job.id, 'index（全部失败）')
    assert.equal(badFailed.job.status, 'failed', '全部文件失败时任务应失败')
    assert.equal(badFailed.job.failed, 1)
    assert.equal(badFailed.job.error.includes('未能完成'), true)
    const failedItems = badFailed.items.filter((x) => x.status === 'failed')
    assert.equal(failedItems.length, 1)
    assert.ok(failedItems[0].error && failedItems[0].error.includes('损坏文件.docx'), '失败项应保留可读错误：' + failedItems[0].error)

    const skippedBad = ok(await api.post(`/knowledge/${kb3.id}/jobs/${startedBad.job.id}/skip`), 'POST job skip')
    assert.equal(skippedBad.skipped, 1)
    assert.equal(skippedBad.requeued, 0)
    assert.equal(skippedBad.job.status, 'completed', '跳过后任务应以 completed 收尾')
    const badAfter = ok(await api.get(`/knowledge/${kb3.id}/jobs/${startedBad.job.id}`), 'GET job（跳过后）')
    assert.equal(badAfter.job.status, 'completed')
    assert.equal(badAfter.job.failed, 0)
    assert.equal(badAfter.job.skipped, 1)
    assert.equal(badAfter.items.length, 1)
    assert.equal(badAfter.items[0].status, 'skipped')
    assert.equal(badAfter.items[0].error, null, '已跳过的失败项不再显示为失败')
    assert.ok(badAfter.job.finishedAt, '完成时间应已写入')
    assert.equal(badAfter.job.result.errors.length, 1, '跳过不应丢失失败明细（仍保留在任务结果中）')
    // 再次 skip：没有可跳过的失败项
    fail(await api.post(`/knowledge/${kb3.id}/jobs/${startedBad.job.id}/skip`), '再次 skip', 409)
    // 可用工具 kb_sources 查看知识库状态
    const srcText = await tools.get('kb_sources').execute({ kb: kb3.id }, {})
    assert.ok(String(srcText.text).includes('全部失败跳过测试库') || String(srcText.text).includes(kb3.id), 'kb_sources 应仍可列出知识库')

    // =====================================================================
    // 4. 编译任务：一组研究笔记失败 → 汇总失败 → 跳过失败项 → 重新汇总成功生成草稿
    // =====================================================================
    const kb4 = await newKb('编译跳过测试库')
    const big = await addSource(kb4, dirBig)
    assert.equal(big.committed.indexed, 7, '7 个批量资料应全部入库')
    assert.equal(big.committed.errors.length, 0)
    assert.ok(requests.length === 0, '索引阶段不应调用模型')

    // 第二次「notes」调用（第二组研究笔记）失败
    llmState.failNotesAt = 2
    llmState.notesCalls = 0
    const planCompile = ok(await api.post(`/knowledge/${kb4.id}/jobs/plan`, { task: 'compile' }), 'plan compile')
    assert.equal(planCompile.plan.task, 'compile')
    assert.equal(planCompile.plan.requiresModel, true)
    assert.ok(planCompile.plan.groups.length >= 2, '7 个文件应分为至少 2 组：' + JSON.stringify(planCompile.plan.groups?.length))
    const startedCompile = ok(await api.post(`/knowledge/${kb4.id}/jobs`, { task: 'compile' }), 'start compile job')
    const compFailed = await waitJob(kb4, startedCompile.job.id, 'compile（研究笔记部分失败）')
    assert.equal(compFailed.job.status, 'failed', '研究笔记失败时编译任务应先失败')
    assert.equal(compFailed.job.failed >= 2, true, '失败项应包含失败的研究笔记与汇总步骤，实际：' + compFailed.job.failed)
    const mapFailed = compFailed.items.filter((x) => x.stage === 'map' && x.status === 'failed')
    const composeFailed = compFailed.items.filter((x) => x.stage === 'compose' && x.status === 'failed')
    assert.equal(mapFailed.length, 1, '应有且仅有 1 个研究笔记项失败')
    assert.equal(composeFailed.length, 1, '汇总步骤应因前置研究失败而失败')
    assert.equal(compFailed.items.filter((x) => x.stage === 'map' && x.status === 'done').length, 1, '另一组研究笔记应已成功')
    assert.equal(ok(await api.get(`/knowledge/${kb4.id}/drafts?status=pending`), 'drafts（失败后）').drafts.length, 0, '失败时不应有草稿')
    const failedBefore = compFailed.job.failed

    llmState.failNotesAt = 0 // 模型恢复
    const skippedCompile = ok(await api.post(`/knowledge/${kb4.id}/jobs/${startedCompile.job.id}/skip`), 'POST job skip（compile）')
    assert.equal(skippedCompile.skipped, 1, '应只跳过 1 个失败的研究笔记')
    assert.equal(skippedCompile.requeued, 1, '汇总步骤应重新排队')
    const compDone = await waitUntil(async () => {
      const j = ok(await api.get(`/knowledge/${kb4.id}/jobs/${startedCompile.job.id}`), 'GET job compile（跳过后）')
      return ['completed', 'failed', 'cancelled'].includes(j.job.status) ? j : null
    }, { label: 'compile 跳过后续跑' })
    assert.equal(compDone.job.status, 'completed', '跳过后汇总应成功完成：' + JSON.stringify(compDone.job.error))
    assert.equal(compDone.job.failed, 0)
    assert.equal(compDone.job.skipped, 1, '跳过项应保留为 skipped 计数')
    assert.equal(compDone.job.result.drafts.length, 1, '应用可用的研究笔记生成 1 篇 Wiki 草稿')
    assert.equal(compDone.items.filter((x) => x.status === 'skipped').length, 1)
    assert.equal(compDone.items.filter((x) => x.status === 'failed').length, 0)
    assert.equal(compDone.items.filter((x) => x.stage === 'compose' && x.status === 'done').length, 1)
    const drafts4 = ok(await api.get(`/knowledge/${kb4.id}/drafts?status=pending`), 'drafts（跳过后）').drafts
    assert.equal(drafts4.length, 1, '应有 1 篇待确认草稿')
    assert.equal(drafts4[0].title, '项目验收标准汇编')
    assert.equal(ok(await api.get(`/knowledge/${kb4.id}/pages`), 'pages（编译后）').total, 0, 'AI 草稿不得直接写入正式 Wiki')
    assert.ok(requests.some((r) => r.purpose === 'compile' && r.provider === 'fake'), '汇总步骤应再次调用模型（compile）')
    assert.equal(compFailed.job.failed, failedBefore, '旧快照不应被改动（仅作展示）')

    // 已完成的编译任务再次 skip → 409
    fail(await api.post(`/knowledge/${kb4.id}/jobs/${startedCompile.job.id}/skip`), 'skip 已完成任务', 409)
  } finally {
    await new Promise((resolve) => server.close(resolve))
    for (const fn of cleanups.reverse()) { try { await fn() } catch { /* ignore */ } }
    for (let i = 0; i < 5; i++) {
      try { await fs.rm(tmp, { recursive: true, force: true }); break } catch { await sleep(200) }
    }
  }
})

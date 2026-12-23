// 知无不言 · 端到端集成测试
//
// 真实插件入口（index.js 的 apply）+ 真实 HTTP 服务 + 真实 SQLite/文件系统 + 假的 LLM 服务。
// 覆盖 V0.1 的完整闭环：建库 → 添加来源 → 扫描确认 → 本地索引 → 检索/定位 → AI 摘要 →
// 对话工具 kb_* → AI 编译（带引用的 Markdown 草稿）→ 人工采纳写 Wiki → 对话提交笔记 → 刷新 → 移除来源。
import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import fs from 'node:fs/promises'
import fsSync from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const BASE = '/api/intheloop'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const MAIN_NAME = '项目验收标准.md'
const MAIN_LINES = ['# 项目验收标准', '', '项目验收分为三个阶段：准备、评审与整改。', '评审通过后进入整改阶段，整改完成由项目经理签字确认。']
const MAIN_TEXT = MAIN_LINES.join('\n') + '\n'
const MEETING_TEXT = '验收会议纪要（2026-03-02）\n\n参会各方确认：评审通过后进入整改阶段。\n会议决定由质量组负责跟踪整改项。\n'

// ---------------------------------------------------------------------------
// 假 LLM：只返回固定 JSON；按 request.purpose 区分任务，引用从 prompt 中提取
// ---------------------------------------------------------------------------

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

// ---------------------------------------------------------------------------
// 测试辅助
// ---------------------------------------------------------------------------

async function waitUntil(fn, { timeout = 15000, interval = 60, label = '条件' } = {}) {
  const deadline = Date.now() + timeout
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() > deadline) throw new Error(`等待超时：${label}`)
    await sleep(interval)
  }
}

test('知无不言 V0.1 端到端：建库 → 索引 → 检索 → AI 摘要 → 编译草稿 → 采纳 → 对话工具 → 刷新', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'intheloop-it-'))
  const home = path.join(tmp, 'home')
  const src = path.join(tmp, '资料')
  await fs.mkdir(home, { recursive: true })
  await fs.mkdir(path.join(src, '资料副本'), { recursive: true })
  await fs.mkdir(path.join(src, '忽略'), { recursive: true })
  await fs.mkdir(path.join(src, '归档'), { recursive: true })
  await fs.mkdir(path.join(src, '图片'), { recursive: true })
  await fs.writeFile(path.join(src, MAIN_NAME), MAIN_TEXT, 'utf8')
  await fs.writeFile(path.join(src, '会议纪要.txt'), MEETING_TEXT, 'utf8')
  await fs.writeFile(path.join(src, '资料副本', '验收标准副本.md'), MAIN_TEXT, 'utf8') // 与主文件内容完全相同
  await fs.writeFile(path.join(src, '忽略', '私密草稿.md'), '这是被排除的草稿，不应进入索引。\n', 'utf8')
  await fs.writeFile(path.join(src, '归档', '旧系统说明.doc'), 'old doc placeholder', 'utf8')
  await fs.writeFile(path.join(src, '图片', '现场照片.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))

  process.env.DSH_HOME = home

  const requests = []
  const fakeLlm = {
    async listProviders() { return [{ id: 'fake', name: 'Fake Provider' }] },
    async listModels(provider) { return [{ provider: provider || 'fake', id: 'fake-1', name: 'Fake Model 1' }] },
    async stream(request) {
      requests.push(request)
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
  assert.ok(webCfg && typeof webCfg.handler === 'function', '插件应在 webServer 上注册 HTTP handler')
  assert.equal(webCfg.path, BASE)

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
  async function tool(name, args) {
    const t = tools.get(name)
    assert.ok(t, `工具 ${name} 应已注册`)
    const out = await t.execute(args, {})
    assert.ok(out && typeof out.text === 'string', `${name} 应返回 {text}`)
    return out.text
  }

  try {
    // ---- 0. 插件与工具注册
    assert.deepEqual([...tools.keys()].sort(), ['kb_compile', 'kb_list', 'kb_propose_update', 'kb_read', 'kb_search', 'kb_sources'])
    for (const name of tools.keys()) {
      const t = tools.get(name)
      assert.equal(t.name, name)
      assert.equal(t.output.schema.type, 'object')
      assert.equal(typeof t.output.render, 'function')
    }

    // ---- 1. 空库启动
    let boot = ok(await api.get('/bootstrap'), 'GET /bootstrap')
    assert.deepEqual(boot.knowledgeBases, [])
    assert.ok(boot.model && boot.model.provider === 'fake' && boot.model.model === 'fake-1', '应复用 DSH 默认模型（fake-1）')
    assert.equal(requests.length, 0, '启动不应调用模型')

    // ---- 2. 创建知识库（默认存储位置）
    const created = ok(await api.post('/knowledge', { name: '测试知识库', description: '集成测试用' }), 'POST /knowledge')
    const kb = created.knowledge
    assert.ok(kb && kb.id, '应返回知识库')
    assert.equal(kb.name, '测试知识库')
    assert.ok(path.isAbsolute(kb.storagePath), '存储目录应为绝对路径')
    fsSync.accessSync(path.join(kb.storagePath, 'knowledge.db'))
    fsSync.accessSync(path.join(kb.storagePath, 'config.yaml'))
    fsSync.accessSync(path.join(kb.storagePath, 'wiki'))
    const kbId = kb.id
    boot = ok(await api.get('/bootstrap'), 'GET /bootstrap（建库后）')
    assert.equal(boot.knowledgeBases.length, 1)
    assert.equal(boot.knowledgeBases[0].id, kbId)
    assert.equal(boot.knowledgeBases[0].counts.files, 0)

    // ---- 3. 文件浏览器：列出资料目录
    const browsed = ok(await api.get('/fs/browse?path=' + encodeURIComponent(src)), 'GET /fs/browse')
    assert.ok(Array.isArray(browsed.dirs) && browsed.dirs.length === 4, '应列出 4 个子目录')
    assert.ok(Array.isArray(browsed.files) && browsed.files.length === 2, '应列出 2 个文件')

    // ---- 4. 扫描（先看预览，不建索引、不调用模型）
    const scan1 = ok(await api.post(`/knowledge/${kbId}/sources/scan`, {
      items: [{ kind: 'directory', path: src, includeSubdirectories: true, excludePatterns: ['忽略'] }],
    }), 'POST sources/scan')
    const s1 = scan1.scan
    assert.ok(s1 && s1.scanId, '应返回 scanId')
    assert.equal(s1.summary.discovered, 5, '发现文件：主文件 + 会议纪要 + 副本 + .doc + .png')
    assert.equal(s1.summary.supported, 2, '支持解析：主文件 + 会议纪要')
    assert.equal(s1.summary.duplicates, 1, '重复文件：副本')
    assert.equal(s1.summary.unsupported, 1, '.doc 暂不支持')
    assert.equal(s1.summary.needsOcr, 1, '.png 需要 OCR')
    assert.equal(s1.summary.alreadyIndexed, 0)
    assert.equal(s1.summary.excluded, 1, '排除目录「忽略」下 1 个文件')
    assert.equal(requests.length, 0, '扫描阶段不应调用模型')
    assert.equal(ok(await api.get(`/knowledge/${kbId}/sources`), 'GET sources（扫描后）').sources.length, 0, '未确认前不应写入来源')

    // ---- 5. 确认扫描 → 本地建立索引
    const committed = ok(await api.post(`/knowledge/${kbId}/sources/commit`, { scanId: s1.scanId }), 'POST sources/commit')
    assert.equal(committed.indexed, 2, '应索引 2 个文件')
    assert.equal(committed.duplicates, 1)
    assert.equal(committed.unsupported, 1)
    assert.equal(committed.needsOcr, 1)
    assert.equal(requests.length, 0, '本地建立索引期间不应调用模型（约束 2）')
    const sources1 = ok(await api.get(`/knowledge/${kbId}/sources`), 'GET sources')
    assert.equal(sources1.sources.length, 1)
    assert.equal(sources1.sources[0].path, src)
    assert.equal(sources1.sources[0].kind, 'directory')
    const indexed = sources1.files.filter((f) => f.status === 'indexed')
    assert.equal(indexed.length, 2)
    const main = indexed.find((f) => f.path === path.join(src, MAIN_NAME))
    const meeting = indexed.find((f) => f.path === path.join(src, '会议纪要.txt'))
    assert.ok(main && main.id, '主文件应已索引')
    assert.ok(meeting && meeting.id, '会议纪要应已索引')
    const mainId = main.id

    // ---- 6. 概览
    const ov = ok(await api.get(`/knowledge/${kbId}/overview`), 'GET overview')
    assert.equal(ov.stats.files, 2)
    assert.equal(ov.stats.pages, 0)
    assert.equal(ov.stats.sources, 1)
    assert.ok(ov.stats.words > 0)
    assert.equal(requests.length, 0)

    // ---- 7. 全文检索 + 原文定位
    const found = ok(await api.get(`/knowledge/${kbId}/search?q=` + encodeURIComponent('整改阶段')), 'GET search')
    assert.ok(found.total >= 1)
    const hit = found.groups.files.find((h) => h.id === mainId)
    assert.ok(hit, '「整改阶段」应命中主文件')
    assert.ok(hit.excerpt.includes('整改阶段'), '命中片段应包含关键词')
    assert.ok(Number.isInteger(hit.line) && hit.line >= 1, '应给出行号定位')
    assert.equal(found.groups.wiki.length, 0, '还没有正式 Wiki 页面')
    const foundName = ok(await api.get(`/knowledge/${kbId}/search?q=` + encodeURIComponent('会议纪要')), 'GET search（文件名）')
    assert.ok(foundName.groups.files.some((h) => h.id === meeting.id), '应能按文件名命中')
    const emptySearch = ok(await api.get(`/knowledge/${kbId}/search?q=`), 'GET search（空查询）')
    assert.equal(emptySearch.total, 0)

    // ---- 8. 读取原文（带定位信息）
    const fileDetail = ok(await api.get(`/knowledge/${kbId}/files/${mainId}`), 'GET files/:id')
    assert.equal(fileDetail.file.id, mainId)
    assert.ok(fileDetail.content.includes('项目验收分为三个阶段：准备、评审与整改。'))
    assert.equal(fileDetail.truncated, false)
    assert.equal(fileDetail.file.summary, null, '索引阶段不生成 AI 摘要')

    // 原文行号对照：line 3 = 关键句
    const rawLines = fileDetail.content.replace(/\r\n?/g, '\n').split('\n')
    assert.equal(rawLines[2], MAIN_LINES[2], '行号 3 应与原文第 3 行一致')

    // ---- 9. 重复检测（本地，不调用模型）
    const dedupe = ok(await api.post(`/knowledge/${kbId}/dedupe`, {}), 'POST dedupe')
    assert.equal(dedupe.duplicateFiles, 1)
    assert.equal(dedupe.groups.length, 1)
    assert.equal(requests.length, 0, '重复检测不应调用模型')

    // ---- 10. 对话工具：kb_list / kb_search / kb_read / kb_sources
    const listText = await tool('kb_list', {})
    assert.ok(listText.includes('测试知识库') && listText.includes(kbId), 'kb_list 应包含知识库名称与 ID')

    const searchText = await tool('kb_search', { query: '整改阶段' })
    assert.ok(searchText.includes(MAIN_NAME), 'kb_search 应命中主文件')
    assert.ok(searchText.includes(mainId), 'kb_search 应给出 fileId')
    assert.ok(/L\d+/.test(searchText), 'kb_search 应给出行号')

    const readText = await tool('kb_read', { kind: 'file', id: mainId, startLine: 3, endLine: 3 })
    assert.ok(readText.includes('项目验收分为三个阶段'), 'kb_read 应读到第 3 行')
    assert.ok(!readText.includes('评审通过后进入整改阶段，整改完成'), '限定行范围时不应包含其他行')
    assert.ok(readText.includes('fileId: ' + mainId))

    const autoRead = await tool('kb_read', { id: mainId })
    assert.ok(autoRead.includes('项目验收分为三个阶段') && autoRead.includes('评审通过后进入整改阶段'), 'kb_read 自动识别 fileId 应读到全文')

    const sourcesText = await tool('kb_sources', {})
    assert.ok(sourcesText.includes(src), 'kb_sources 应列出数据来源路径')
    assert.ok(sourcesText.includes(kbId) || sourcesText.includes('测试知识库'))

    // ---- 11. AI 摘要任务：先看预计处理量，再启动，轮询进度
    assert.equal(requests.length, 0)
    const summaryPlan = ok(await api.post(`/knowledge/${kbId}/jobs/plan`, { task: 'summary' }), 'POST jobs/plan summary')
    assert.ok(summaryPlan.plan, '应返回 plan')
    assert.equal(summaryPlan.plan.task, 'summary')
    assert.equal(summaryPlan.plan.requiresModel, true)
    assert.equal(summaryPlan.plan.itemCount, 2, '2 个已索引文件 → 2 个摘要项')
    assert.ok(summaryPlan.plan.estimate && summaryPlan.plan.estimate.calls >= 2, '应给出预计调用次数')
    assert.ok(summaryPlan.plan.estimate.totalTokens > 0, '应给出预计 token')
    assert.equal(requests.length, 0, '只做计划不应调用模型')
    assert.equal(ok(await api.get(`/knowledge/${kbId}/overview`), 'overview（计划后）').stats.files, 2)

    const startedSummary = ok(await api.post(`/knowledge/${kbId}/jobs`, { task: 'summary' }), 'POST jobs summary')
    const summaryJob = startedSummary.job
    assert.ok(summaryJob && summaryJob.id, '应返回 job.id')
    const summaryDone = await waitUntil(async () => {
      const j = ok(await api.get(`/knowledge/${kbId}/jobs/${summaryJob.id}`), 'GET job summary')
      if (['completed', 'failed', 'cancelled'].includes(j.job.status)) return j
      return null
    }, { label: '摘要任务完成' })
    assert.equal(summaryDone.job.status, 'completed', '摘要任务应完成：' + JSON.stringify(summaryDone.job.error))
    assert.ok(summaryDone.job.completed >= 2)
    assert.equal(requests.length, 2, '摘要任务应调用模型 2 次')
    assert.ok(requests.every((r) => r.purpose === 'summary' && r.provider === 'fake' && r.model === 'fake-1' && r.messages[0].content[0].type === 'text'))
    const afterSummary = ok(await api.get(`/knowledge/${kbId}/files/${mainId}`), 'GET file（摘要后）')
    assert.ok(afterSummary.file.summary && afterSummary.file.summary.includes('验收'), '文件摘要应已写回')
    assert.ok(afterSummary.file.keyPoints.length >= 1)
    const jobsList = ok(await api.get(`/knowledge/${kbId}/jobs`), 'GET jobs')
    assert.ok(Array.isArray(jobsList.jobs) && jobsList.jobs.some((j) => j.id === summaryJob.id), '任务列表应包含摘要任务')

    // ---- 12. 对话工具 kb_compile：生成带来源的 Wiki 草稿（不直接写正式 Wiki）
    const modelCallsBeforeCompile = requests.length
    const compileText = await tool('kb_compile', { instructions: '按时间线组织，并保留原文引用', waitSeconds: 20 })
    assert.ok(compileText.includes('Wiki 编译已完成'), 'kb_compile 应报告任务完成：' + compileText)
    assert.ok(compileText.includes('草稿 ID'), 'kb_compile 应返回草稿 ID：' + compileText)
    assert.ok(compileText.includes('尚未写入正式 Wiki'), '应明确说明草稿尚未写入正式 Wiki')
    assert.ok(requests.length > modelCallsBeforeCompile, '编译应调用模型')
    const compileReq = requests[requests.length - 1]
    assert.equal(compileReq.purpose, 'compile')
    assert.ok(promptText(compileReq).includes('项目验收分为三个阶段'), '编译 prompt 应包含原文')
    assert.ok(promptText(compileReq).includes('按时间线组织'), '编译 prompt 应包含用户指令')
    // 小知识库（2 文件）直接一次 compile；AI 生成内容不得进入正式 Wiki
    assert.equal(ok(await api.get(`/knowledge/${kbId}/pages`), 'GET pages（草稿前）').total, 0, 'AI 草稿不得直接写入正式 Wiki')
    const draftList1 = ok(await api.get(`/knowledge/${kbId}/drafts?status=pending`), 'GET drafts pending')
    assert.equal(draftList1.drafts.length, 1, '应有 1 篇待确认草稿')
    const draftItem = draftList1.drafts[0]
    assert.equal(draftItem.kind, 'new')
    assert.equal(draftItem.origin, 'ai')
    assert.equal(draftItem.status, 'pending')
    assert.equal(draftItem.category, 'projects')
    assert.equal(draftItem.title, '项目验收标准汇编')
    assert.ok(draftItem.sourceCount >= 1, '草稿应带引用数量')
    const draftDetail = ok(await api.get(`/knowledge/${kbId}/drafts/${draftItem.id}`), 'GET draft detail')
    const draft = draftDetail.draft
    assert.equal(draft.citations.length, 1, '引用应通过校验（1 条）')
    const cite0 = draft.citations[0]
    assert.equal(cite0.fileId, mainId)
    assert.equal(cite0.path, path.join(src, MAIN_NAME))
    assert.equal(cite0.startLine, 3)
    assert.equal(cite0.endLine, 3)
    assert.equal(cite0.quote, MAIN_LINES[2])
    assert.ok(draft.content.includes('[1]') && draft.content.includes('项目验收分为三个阶段'), '草稿正文应保留 [1] 引用标记')
    assert.ok(draft.content.includes('项目验收标准.md'), '草稿应附统一生成的参考来源')
    assert.ok(draft.filePath && fsSync.existsSync(path.join(kb.storagePath, draft.filePath)), '草稿应写入 drafts/ 目录')
    assert.equal(ok(await api.get(`/knowledge/${kbId}/pages`), 'GET pages（草稿详情后）').total, 0, '草稿仍不得写入正式 Wiki')
    const draftRead = await tool('kb_read', { kind: 'draft', id: draft.id })
    assert.ok(draftRead.includes('项目验收分为三个阶段') && draftRead.includes('待确认草稿') && draftRead.includes('项目验收标准.md'))

    // ---- 13. 草稿编辑 + 人工采纳 → 写入正式 Wiki（Markdown + YAML，可脱离 DSH）
    const editedDraft = ok(await api.put(`/knowledge/${kbId}/drafts/${draft.id}`, {
      title: '项目验收标准汇编（人工修订）',
      content: draft.content.replace('项目验收分为三个阶段：准备、评审与整改。[1]', '项目验收分为三个阶段：准备、评审与整改（含人工补充：整改需复验）。[1]'),
    }), 'PUT draft')
    assert.ok(editedDraft.draft.content.includes('整改需复验'), '人工编辑应保存到草稿')
    const approved = ok(await api.post(`/knowledge/${kbId}/drafts/${draft.id}/approve`, {}), 'POST approve')
    assert.equal(approved.mode, 'created')
    assert.ok(approved.page && approved.page.slug, '应返回新创建的正式页面')
    assert.equal(approved.page.title, '项目验收标准汇编（人工修订）')
    assert.equal(approved.page.category, 'projects')
    assert.ok(approved.page.citations.length >= 1, '正式页面应保留引用来源')
    assert.ok(approved.page.content.includes('整改需复验'), '采纳内容应包含人工修订')
    assert.equal(draftItem.status, 'pending')
    const pendingAfterApprove = ok(await api.get(`/knowledge/${kbId}/drafts?status=pending`), 'GET drafts pending（采纳后）')
    assert.equal(pendingAfterApprove.drafts.length, 0)
    const slug = approved.page.slug
    const diskPath = path.join(kb.storagePath, approved.page.filePath)
    assert.ok(fsSync.existsSync(diskPath), '正式 Wiki 文件应写在知识库存储目录内：' + diskPath)
    const diskMd = await fs.readFile(diskPath, 'utf8')
    assert.ok(diskMd.includes('title:') && diskMd.includes('项目验收标准汇编（人工修订）'), 'Wiki 文件应为 YAML front matter + Markdown')
    assert.ok(diskMd.includes('整改需复验'), 'Wiki 文件应包含人工修订后的正文')
    assert.ok(fsSync.existsSync(path.join(kb.storagePath, 'wiki', 'index.md')), '应维护 wiki/index.md')
    const idxMd = await fs.readFile(path.join(kb.storagePath, 'wiki', 'index.md'), 'utf8')
    assert.ok(idxMd.includes('项目验收标准汇编（人工修订）'), 'index.md 应列出知识页面')

    // ---- 14. Wiki 浏览 / 全文搜索（wiki 分组）/ 对话工具 kb_read 页面
    const pagesList = ok(await api.get(`/knowledge/${kbId}/pages`), 'GET pages')
    assert.equal(pagesList.total, 1)
    assert.ok(Array.isArray(pagesList.categories))
    const pageDetail = ok(await api.get(`/knowledge/${kbId}/pages/${encodeURIComponent(slug)}`), 'GET page')
    assert.equal(pageDetail.page.slug, slug)
    assert.equal(pageDetail.page.version, 1)
    const wikiSearch = ok(await api.get(`/knowledge/${kbId}/search?q=` + encodeURIComponent('整改需复验')), 'GET search（Wiki）')
    assert.ok(wikiSearch.groups.wiki.some((h) => h.slug === slug), '全局搜索应命中正式 Wiki 页面')
    const wikiSearch2 = ok(await api.get(`/knowledge/${kbId}/search?q=` + encodeURIComponent('项目验收')), 'GET search（通用）')
    assert.ok(wikiSearch2.groups.wiki.length >= 1 && wikiSearch2.groups.files.length >= 1, '应同时命中 Wiki 与原始文件')
    const pageRead = await tool('kb_read', { kind: 'page', id: slug })
    assert.ok(pageRead.includes('知识页面') && pageRead.includes('项目验收标准汇编（人工修订）') && pageRead.includes('整改需复验'))
    const history = ok(await api.get(`/knowledge/${kbId}/pages/${encodeURIComponent(slug)}/history`), 'GET page history')
    assert.ok(Array.isArray(history.history) && history.history.length >= 1, '应有本地历史快照')

    // ---- 15. 对话工具 kb_propose_update：把对话结论提交为笔记草稿（人工确认后入库）
    const proposed = await tool('kb_propose_update', {
      title: '验收结论笔记',
      content: '验收结论补充：评审通过后进入整改阶段，并由项目经理签字确认。[1]',
      kind: 'note',
      tags: ['验收', '结论'],
      citations: [{ fileId: mainId, startLine: 4, endLine: 4, quote: MAIN_LINES[3], note: '整改要求' }],
    })
    assert.ok(proposed.includes('草稿') || proposed.includes('待确认'), 'kb_propose_update 应返回草稿信息：' + proposed)
    const drafts2 = ok(await api.get(`/knowledge/${kbId}/drafts?status=pending`), 'GET drafts pending（笔记）')
    assert.equal(drafts2.drafts.length, 1)
    const note = drafts2.drafts[0]
    assert.equal(note.kind, 'note')
    assert.equal(note.origin, 'chat')
    assert.equal(note.status, 'pending')
    assert.equal(note.title, '验收结论笔记')
    const noteDetail = ok(await api.get(`/knowledge/${kbId}/drafts/${note.id}`), 'GET note draft')
    assert.equal(noteDetail.draft.citations.length, 1)
    assert.equal(noteDetail.draft.citations[0].fileId, mainId)
    assert.equal(noteDetail.draft.citations[0].startLine, 4)
    assert.ok(noteDetail.draft.content.includes('验收结论补充'))
    assert.ok(fsSync.existsSync(path.join(kb.storagePath, noteDetail.draft.filePath)), '笔记草稿应落盘为 Markdown')
    assert.equal(ok(await api.get(`/knowledge/${kbId}/pages`), 'GET pages（笔记草稿后）').total, 1, '对话笔记不得直接写入正式 Wiki')
    const noteRead = await tool('kb_read', { kind: 'draft', id: note.id })
    assert.ok(noteRead.includes('验收结论补充') && noteRead.includes('验收结论笔记'), 'kb_read 应能读到对话笔记草稿')

    // 拒绝 → 重新打开 → 采纳（走 update 之外的 note 路径也创建新页面）
    const rejected = ok(await api.post(`/knowledge/${kbId}/drafts/${note.id}/reject`, {}), 'POST reject')
    assert.equal(rejected.draft.status, 'rejected')
    const reopened = ok(await api.post(`/knowledge/${kbId}/drafts/${note.id}/reopen`, {}), 'POST reopen')
    assert.equal(reopened.draft.status, 'pending')
    const noteApprove = ok(await api.post(`/knowledge/${kbId}/drafts/${note.id}/approve`, {}), 'POST approve note')
    assert.ok(noteApprove.page && noteApprove.page.slug, '笔记采纳后应创建正式页面')
    assert.equal(ok(await api.get(`/knowledge/${kbId}/pages`), 'GET pages（笔记采纳后）').total, 2)

    // ---- 16. 手动刷新（重新扫描）：新增 / 删除文件
    const extraPath = path.join(src, '补充说明.md')
    await fs.writeFile(extraPath, '# 补充说明\n\n验收通过后进入复核阶段，复核由质量组负责。\n', 'utf8')
    const rescan1 = ok(await api.post(`/knowledge/${kbId}/rescan`, {}), 'POST rescan（新增）')
    assert.equal(rescan1.added, 1, '重新扫描应发现新增文件')
    assert.equal(rescan1.errors.length, 0, '不应有扫描错误：' + JSON.stringify(rescan1.errors))
    const search2 = ok(await api.get(`/knowledge/${kbId}/search?q=` + encodeURIComponent('复核阶段')), 'GET search（新增文件）')
    assert.ok(search2.groups.files.some((h) => h.name === '补充说明.md'), '新增文件应可被搜索')
    await fs.rm(extraPath)
    const rescan2 = ok(await api.post(`/knowledge/${kbId}/rescan`, {}), 'POST rescan（删除）')
    assert.equal(rescan2.removed, 1, '重新扫描应移除被删文件')
    const search3 = ok(await api.get(`/knowledge/${kbId}/search?q=` + encodeURIComponent('复核阶段')), 'GET search（删除后）')
    assert.equal(search3.groups.files.length, 0, '被删文件不应再被搜索到')
    assert.ok(fsSync.existsSync(path.join(src, MAIN_NAME)), '原始文件始终留在原位置')

    // ---- 16b. 单文件移除：删索引 + 目录来源自动排除，原文件保留，重新扫描不复活
    const delRes = ok(await api.del(`/knowledge/${kbId}/files/${meeting.id}`), 'DELETE file（会议纪要）')
    assert.equal(delRes.removed.fileId, meeting.id, '应返回被移除文件的 ID')
    assert.ok(Array.isArray(delRes.excludedPatterns) && delRes.excludedPatterns.length === 1, '目录来源应追加一条排除规则')
    assert.equal(delRes.excludedPatterns[0].pattern, '/会议纪要.txt', '排除规则应锚定到目录根')
    assert.ok(!delRes.files.some((f) => f.id === meeting.id), '已移除文件不应出现在文件列表')
    assert.equal(delRes.sources.length, 1, '目录来源应保留')
    assert.ok(delRes.sources[0].excludePatterns.includes('/会议纪要.txt'), '来源应记录自动排除规则')
    fail(await api.get(`/knowledge/${kbId}/files/${meeting.id}`), '读取已移除文件', 404)
    const searchDel = ok(await api.get(`/knowledge/${kbId}/search?q=` + encodeURIComponent('质量组负责跟踪整改项')), 'GET search（移除文件后）')
    assert.equal(searchDel.groups.files.length, 0, '被移除文件的全文索引应清空')
    assert.ok(fsSync.existsSync(path.join(src, '会议纪要.txt')), '移除文件索引不得删除原始文件')
    const rescanAfterDel = ok(await api.post(`/knowledge/${kbId}/rescan`, {}), 'POST rescan（移除文件后）')
    assert.equal(rescanAfterDel.added, 0, '重新扫描不应重新收录已移除的文件')
    assert.equal(rescanAfterDel.errors.length, 0, '不应有扫描错误：' + JSON.stringify(rescanAfterDel.errors))
    const sourcesAfterDel = ok(await api.get(`/knowledge/${kbId}/sources`), 'GET sources（移除文件后）')
    assert.ok(!sourcesAfterDel.files.some((f) => f.id === meeting.id), '重新扫描后已移除文件仍不在索引')
    assert.ok(sourcesAfterDel.files.some((f) => f.id === mainId), '其他文件不受影响')
    assert.deepEqual(sourcesAfterDel.sources[0].excludePatterns, ['忽略', '/会议纪要.txt'], '原有排除规则应保留，自动排除规则不应被重新扫描覆盖')
    fail(await api.del(`/knowledge/${kbId}/files/fil_does_not_exist`), '删除不存在的文件', 404)

    // ---- 17. 设置：解析规则与模型配置
    const settings1 = ok(await api.get(`/knowledge/${kbId}/settings`), 'GET settings')
    assert.ok(settings1.settings && settings1.settings.parse && settings1.availableModel, '应返回设置与可用模型')
    const saved = ok(await api.put(`/knowledge/${kbId}/settings`, {
      parse: { maxTextChars: 40000 },
      ai: { mode: 'custom', provider: 'fake', model: 'fake-1' },
    }), 'PUT settings')
    assert.equal(saved.settings.parse.maxTextChars, 40000)
    assert.equal(saved.settings.ai.mode, 'custom')
    assert.equal(saved.settings.ai.provider, 'fake')

    const yamlText = await fs.readFile(path.join(kb.storagePath, 'config.yaml'), 'utf8')
    assert.ok(yamlText.includes('maxTextChars: 40000'), '设置应写入 config.yaml')

    // ---- 18. 多知识库相互独立
    const created2 = ok(await api.post('/knowledge', { name: '第二个知识库' }), 'POST knowledge #2')
    assert.notEqual(created2.knowledge.id, kbId)
    assert.notEqual(created2.knowledge.storagePath, kb.storagePath)
    const boot2 = ok(await api.get('/bootstrap'), 'GET bootstrap（2 个库）')
    assert.equal(boot2.knowledgeBases.length, 2)
    const listText2 = await tool('kb_list', {})
    assert.ok(listText2.includes('测试知识库') && listText2.includes('第二个知识库'))
    // 多个库时 kb_search 不带 kb 应报错（要求明确指定）
    await assert.rejects(() => tool('kb_search', { query: '验收' }), /知识库|kb/)
    const searchKb2 = await tool('kb_search', { kb: '测试知识库', query: '整改阶段' })
    assert.ok(searchKb2.includes(MAIN_NAME), '指定 kb 名称后应能搜索')
    const searchKb2ById = await tool('kb_search', { kb: kbId, query: '整改阶段' })
    assert.ok(searchKb2ById.includes(MAIN_NAME), '指定 kb ID 后应能搜索')
    const emptyKbOverview = ok(await api.get(`/knowledge/${created2.knowledge.id}/overview`), 'overview（库 2）')
    assert.equal(emptyKbOverview.stats.files, 0, '第二个知识库应相互独立')
    assert.equal(emptyKbOverview.stats.pages, 0)
    void slug
    // ---- 19. 安全约束：只读用户明确添加的来源，防止路径越界
    // 19.1 被排除目录里的文件不会被索引，也无法被搜索
    const excludedSearch = ok(await api.get(`/knowledge/${kbId}/search?q=` + encodeURIComponent('被排除的草稿')), 'search（被排除文件）')
    assert.equal(excludedSearch.groups.files.length, 0, '被排除的文件不得进入索引')
    // 19.2 来源路径必须为绝对路径（相对路径会被拒绝）
    fail(await api.post(`/knowledge/${kbId}/sources/scan`, { items: [{ kind: 'directory', path: 'relative/path' }] }), 'scan 相对路径', 400)
    fail(await api.post(`/knowledge/${kbId}/sources/scan`, { items: [{ kind: 'directory', path: path.join(tmp, '不存在') }] }), 'scan 不存在路径', 400)
    // 19.3 未索引的 fileId 无法读取（包括伪造的路径穿越式 id）
    fail(await api.get(`/knowledge/${kbId}/files/${encodeURIComponent('../../config.yaml')}`), '读取未索引文件', 404)
    fail(await api.get(`/knowledge/${kbId}/files/fil_does_not_exist`), '读取不存在的文件', 404)
    await assert.rejects(() => tool('kb_read', { kb: kbId, kind: 'file', id: 'fil_does_not_exist' }), /找不到|不存在|已移除/)
    const outsideDir = path.join(tmp, '库外资料')
    await fs.mkdir(outsideDir, { recursive: true })
    await fs.writeFile(path.join(outsideDir, '越界机密.txt'), '越界机密：不应被任何检索命中。\n', 'utf8')
    const outsideSearch = ok(await api.get(`/knowledge/${kbId}/search?q=` + encodeURIComponent('越界机密')), 'search（库外文件）')
    assert.equal(outsideSearch.groups.files.length, 0, '未添加为来源的库外文件不得进入任何检索结果')
    // 19.4 跨站请求被拒绝（带不匹配 Origin 的请求）
    const cross = await fetch(origin + BASE + '/bootstrap', { headers: { origin: 'http://evil.example' } })
    assert.equal(cross.status, 403, '跨站 Origin 应被拒绝')
    const crossBody = await cross.json()
    assert.equal(crossBody.ok, false)
    assert.equal(crossBody.error.code, 'CROSS_ORIGIN')

    // 移除来源：解除索引，但绝不删除/移动原始文件
    const removed = ok(await api.del(`/knowledge/${kbId}/sources/${sources1.sources[0].id}`), 'DELETE source')
    assert.ok(removed.removed && removed.removed.filesRemoved >= 2, '移除来源应清理索引记录')
    assert.equal(removed.sources.length, 0)
    assert.ok(fsSync.existsSync(path.join(src, MAIN_NAME)), '移除来源后原始文件必须仍在原位置')
    assert.ok(fsSync.existsSync(path.join(src, '会议纪要.txt')))
    assert.ok(fsSync.existsSync(path.join(src, '资料副本', '验收标准副本.md')))
    const afterRemove = ok(await api.get(`/knowledge/${kbId}/search?q=` + encodeURIComponent('整改阶段')), 'search（移除来源后）')
    assert.equal(afterRemove.groups.files.length, 0, '移除来源后原始文件不再可搜索')
    // 正式 Wiki 知识资产仍保留（不随来源移除而丢失）
    assert.equal(ok(await api.get(`/knowledge/${kbId}/pages`), 'GET pages（移除来源后）').total, 2, 'Wiki 知识资产应独立于来源保留')
    assert.ok(fsSync.existsSync(diskPath), 'Wiki 文件仍在存储目录中')
  } catch (err) {
    // 失败时输出已发生的模型调用，便于定位
    try {
      console.error('[it] LLM requests so far:', requests.map((r) => r.purpose).join(', '))
      const last = requests[requests.length - 1]
      if (last) console.error('[it] last prompt:\n' + promptText(last).slice(0, 1500))
      console.error('[it] tmp dir:', tmp)
    } catch { /* ignore */ }
    throw err
  } finally {
    await new Promise((resolve) => server.close(resolve))
    for (const fn of cleanups.reverse()) { try { fn() } catch { /* ignore */ } }
    for (let i = 0; i < 8; i++) {
      try { await fs.rm(tmp, { recursive: true, force: true }); break } catch { await sleep(150) }
    }
  }
})

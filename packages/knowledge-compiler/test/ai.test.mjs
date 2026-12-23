import test from 'node:test';
import assert from 'node:assert/strict';

import { summarizeFile, classifyFile, extractNotes, CompilerError } from '../src/index.js';
import { fileA, fileB, citeA3, citeA4, citeA5, citeB4, makeLlm, json, fenced } from './helpers.mjs';

const isCompilerError = (code) => (err) => err instanceof CompilerError && err.code === code;
const isAbort = (err) => err && err.name === 'AbortError';

/* ================================================================== */
/* summarizeFile                                                       */
/* ================================================================== */

test('summarizeFile: 正常生成摘要、要点、标签、置信度', async () => {
  const llm = makeLlm([
    fenced({
      summary: '该周报记录了项目负责人张三、接口联调进展与上线安排，并提示测试环境不稳定。',
      keyPoints: ['项目负责人是张三。', '本周完成接口联调并修复 12 个缺陷。', '上线时间定为 2024-06-01。', '风险是测试环境不稳定。'],
      tags: ['项目周报', '接口联调', '#上线计划', '项目周报', ''],
      confidence: 0.86,
      warnings: ['上线时间存在后续变更可能。'],
    }),
  ]);
  const out = await summarizeFile({ file: fileA, instructions: '着重关注风险与时间节点' }, llm);

  assert.equal(llm.calls.length, 1);
  assert.equal(out.summary, '该周报记录了项目负责人张三、接口联调进展与上线安排，并提示测试环境不稳定。');
  assert.equal(out.keyPoints.length, 4);
  assert.equal(out.keyPoints[1], '本周完成接口联调并修复 12 个缺陷。');
  assert.deepEqual(out.tags, ['项目周报', '接口联调', '上线计划']);
  assert.equal(out.confidence, 0.86);
  assert.ok(out.warnings.includes('上线时间存在后续变更可能。'));

  const req = llm.calls[0];
  assert.equal(req.purpose, 'summary');
  assert.equal(req.maxTokens, 1400);
  assert.equal(req.temperature, 0.2);
  assert.equal(req.signal, undefined);
  // 提示词包含证据约束与文件身份信息
  assert.match(req.system, /只能依据|不得/);
  assert.match(req.system, /JSON/);
  assert.match(req.prompt, /着重关注风险与时间节点/);
  assert.match(req.prompt, /fileId: F1/);
  assert.match(req.prompt, /\/kb\/项目周报-2024W20\.md/);
  assert.match(req.prompt, /# 项目周报/);
  assert.match(req.prompt, /项目负责人：张三。/);
  assert.match(req.prompt, /keyPoints/);
});

test('summarizeFile: 字段裁剪（tags 去重/≤8、keyPoints 去重、summary 限长、confidence 归一）', async () => {
  const longSummary = '摘要'.repeat(400);
  const llm = makeLlm([
    json({
      summary: `  ${longSummary}  `,
      keyPoints: ['要点一', '要点一', '  ', 42, '要点二', null],
      tags: ['a', 'A', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', '#k'],
      confidence: 85,
      warnings: ['w1', 'w1', 5, ''],
    }),
  ]);
  const out = await summarizeFile({ file: fileA }, llm);
  assert.ok(out.summary.length <= 421, `summary 应被限长，实际 ${out.summary.length}`);
  assert.ok(out.summary.endsWith('…'));
  assert.deepEqual(out.keyPoints, ['要点一', '要点二']);
  assert.equal(out.tags.length, 8);
  assert.deepEqual(out.tags, ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']);
  assert.equal(out.confidence, 0.85);
  assert.deepEqual(out.warnings.filter((w) => w.startsWith('标签')), [
    '标签超过 8 个，已保留去重后的前 8 个。',
  ]);
});

test('summarizeFile: JSON 解析失败 → 附加格式纠正提示并重试 1 次成功', async () => {
  const llm = makeLlm([
    '好的，这是摘要：项目周报显示本周修复了 12 个缺陷。', // 没有 JSON
    fenced({ summary: '项目周报摘要。', keyPoints: ['修复 12 个缺陷。'], tags: ['周报'], confidence: 0.7 }),
  ]);
  const out = await summarizeFile({ file: fileA }, llm);
  assert.equal(llm.calls.length, 2);
  assert.match(llm.calls[1].prompt, /【格式纠正】/);
  assert.match(llm.calls[1].prompt, /只输出一个合法的 JSON 对象/);
  assert.match(llm.calls[1].prompt, /JSON 解析失败/);
  // 原始任务提示仍然保留
  assert.match(llm.calls[1].prompt, /fileId: F1/);
  assert.equal(llm.calls[1].system, llm.calls[0].system);
  assert.equal(llm.calls[1].purpose, 'summary');
  assert.equal(out.summary, '项目周报摘要。');
  assert.deepEqual(out.tags, ['周报']);
});

test('summarizeFile: 字段校验失败（summary 为空）也会重试 1 次', async () => {
  const llm = makeLlm([
    json({ summary: '   ', keyPoints: [], tags: [] }),
    json({ summary: '重试后的摘要。', keyPoints: ['要点。'], tags: ['标签'], confidence: 0.5 }),
  ]);
  const out = await summarizeFile({ file: fileA }, llm);
  assert.equal(llm.calls.length, 2);
  assert.match(llm.calls[1].prompt, /字段校验未通过/);
  assert.equal(out.summary, '重试后的摘要。');
});

test('summarizeFile: 两次都不合格 → 抛 CompilerError(E_MODEL_OUTPUT)，只重试一次', async () => {
  const llm = makeLlm(['不是 JSON 的回复', json({ summary: '' })]);
  await assert.rejects(summarizeFile({ file: fileA }, llm), (err) => {
    assert.ok(err instanceof CompilerError);
    assert.equal(err.code, 'E_MODEL_OUTPUT');
    assert.match(err.message, /重试 1 次后仍不符合要求/);
    assert.match(err.problem, /字段校验未通过/);
    assert.equal(err.raw, json({ summary: '' }));
    return true;
  });
  assert.equal(llm.calls.length, 2);
});

test('summarizeFile: llm 抛出异常 → CompilerError(E_LLM_CALL)，不重试', async () => {
  const llm = makeLlm([new Error('upstream exploded')]);
  await assert.rejects(summarizeFile({ file: fileA }, llm), (err) => {
    assert.equal(err.code, 'E_LLM_CALL');
    assert.match(err.message, /upstream exploded/);
    return true;
  });
  assert.equal(llm.calls.length, 1);
});

test('summarizeFile: 预取消 signal → 不调用模型，抛 AbortError', async () => {
  const llm = makeLlm([json({ summary: 'x' })]);
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(summarizeFile({ file: fileA }, llm, { signal: ac.signal }), isAbort);
  assert.equal(llm.calls.length, 0);
});

test('summarizeFile: 首次响应后取消 → 不重试并抛 AbortError；正常 signal 透传给 complete', async () => {
  const ac = new AbortController();
  const llm = makeLlm([
    () => {
      ac.abort();
      return '无效 JSON';
    },
  ]);
  await assert.rejects(summarizeFile({ file: fileA }, llm, { signal: ac.signal }), isAbort);
  assert.equal(llm.calls.length, 1);

  const ac2 = new AbortController();
  const llm2 = makeLlm([json({ summary: '正常。', keyPoints: [], tags: [] })]);
  await summarizeFile({ file: fileA }, llm2, { signal: ac2.signal });
  assert.equal(llm2.calls[0].signal, ac2.signal);
});

test('summarizeFile: 空文件不调用模型，返回降级结果', async () => {
  const llm = makeLlm([]);
  const out = await summarizeFile({ file: { id: 'E', path: '/kb/空.md', name: '空.md', text: '  \n ', lineCount: 0 } }, llm);
  assert.equal(llm.calls.length, 0);
  assert.deepEqual(out, {
    summary: '',
    keyPoints: [],
    tags: [],
    confidence: 0,
    warnings: ['文件没有可用文本，未生成摘要。'],
  });
});

test('summarizeFile: 缺少 input.file → E_INPUT；缺少 llm → E_NO_LLM', async () => {
  await assert.rejects(summarizeFile({}, makeLlm([])), isCompilerError('E_INPUT'));
  await assert.rejects(summarizeFile(null, makeLlm([])), isCompilerError('E_INPUT'));
  await assert.rejects(summarizeFile({ file: fileA }, null), isCompilerError('E_NO_LLM'));
  await assert.rejects(summarizeFile({ file: fileA }, {}), isCompilerError('E_NO_LLM'));
});

test('summarizeFile: 长文件按 maxChars 截断并写入提示与 warnings', async () => {
  const lines = Array.from({ length: 40 }, (_, i) => `第 ${i + 1} 行：${'资料'.repeat(14)}`);
  const big = { id: 'BIG', path: '/kb/长文.md', name: '长文.md', text: lines.join('\n'), lineCount: 40 };
  const llm = makeLlm([json({ summary: '长文摘要。', keyPoints: ['要点'], tags: ['长文'], confidence: 0.4, warnings: [] })]);
  const out = await summarizeFile({ file: big, maxChars: 300 }, llm);
  const prompt = llm.calls[0].prompt;
  assert.match(prompt, /【内容已截断】/);
  assert.match(prompt, /仅提供原文前 300 个字符|原文约 \d+ 字符/);
  assert.ok(!prompt.includes('第 40 行：'));
  assert.ok(out.warnings.some((w) => w.includes('摘要仅基于提示中提供的开头部分')));
  assert.equal(out.confidence, 0.4);
});

test('summarizeFile: 模型未给 confidence 时采用默认 0.65', async () => {
  const llm = makeLlm([json({ summary: '无置信度。', keyPoints: [], tags: [] })]);
  const out = await summarizeFile({ file: fileA }, llm);
  assert.equal(out.confidence, 0.65);
});

/* ================================================================== */
/* classifyFile                                                        */
/* ================================================================== */

test('classifyFile: 正常分类，保留标签、置信度与理由', async () => {
  const llm = makeLlm([
    fenced({
      category: 'projects',
      tags: ['项目周报', '#接口联调', '上线计划', '项目周报'],
      confidence: 0.9,
      reason: '内容围绕项目进展、上线时间与风险，属于项目类。',
    }),
  ]);
  const out = await classifyFile({ file: fileA, instructions: '按知识库五类归档' }, llm);
  assert.equal(llm.calls.length, 1);
  assert.equal(out.category, 'projects');
  assert.deepEqual(out.tags, ['项目周报', '接口联调', '上线计划']);
  assert.equal(out.confidence, 0.9);
  assert.equal(out.reason, '内容围绕项目进展、上线时间与风险，属于项目类。');
  assert.deepEqual(out.warnings, []);

  const req = llm.calls[0];
  assert.equal(req.purpose, 'classify');
  assert.equal(req.maxTokens, 700);
  assert.equal(req.temperature, 0.1);
  assert.match(req.system, /projects/);
  assert.match(req.system, /notes/);
  assert.match(req.prompt, /fileId: F1/);
  assert.match(req.prompt, /按知识库五类归档/);
  assert.match(req.prompt, /"category"/);
});

test('classifyFile: 兼容中文类别 label（项目 → projects）', async () => {
  const llm = makeLlm([json({ category: ' 项目 ', tags: ['周报'], confidence: 0.8, reason: '项目进展。' })]);
  const out = await classifyFile({ file: fileA }, llm);
  assert.equal(out.category, 'projects');
  assert.deepEqual(out.warnings, []);
});

test('classifyFile: 非法类别回退 topics，置信度压到 ≤0.35 并说明', async () => {
  const llm = makeLlm([json({ category: '财务', tags: ['预算'], confidence: 0.95, reason: '涉及预算。' })]);
  const out = await classifyFile({ file: fileB }, llm);
  assert.equal(out.category, 'topics');
  assert.ok(out.confidence <= 0.35);
  assert.equal(out.confidence, 0.35);
  assert.ok(out.warnings.some((w) => w.includes('「财务」') && w.includes('已回退为 topics')));
  assert.equal(out.reason, '涉及预算。');
});

test('classifyFile: 缺失类别回退 topics 并 warning；缺失置信度默认 0.6', async () => {
  const llm = makeLlm([json({ tags: ['纪要'], reason: '无法判断。' })]);
  const out = await classifyFile({ file: fileB }, llm);
  assert.equal(out.category, 'topics');
  assert.ok(out.warnings.some((w) => w.includes('模型未给出有效分类')));
  assert.equal(out.confidence, 0.35); // 回退时压到 0.35
});

test('classifyFile: JSON 解析失败重试 1 次后成功；重试仍失败抛 E_MODEL_OUTPUT', async () => {
  const llm = makeLlm([
    '分类结果：projects（不是 JSON）',
    fenced({ category: 'people', tags: ['人物'], confidence: 0.7, reason: '以人物访谈为主。' }),
  ]);
  const out = await classifyFile({ file: fileA }, llm);
  assert.equal(llm.calls.length, 2);
  assert.match(llm.calls[1].prompt, /【格式纠正】/);
  assert.equal(out.category, 'people');

  const bad = makeLlm(['完全不是 JSON', '```json\n{"category":"projects" broken\n```']);
  await assert.rejects(classifyFile({ file: fileA }, bad), isCompilerError('E_MODEL_OUTPUT'));
  assert.equal(bad.calls.length, 2);
});

test('classifyFile: 顶层是数组 → 字段校验失败并重试', async () => {
  const llm = makeLlm([
    '[{"category":"projects"}]',
    json({ category: 'projects', tags: [], confidence: 0.6, reason: '项目。' }),
  ]);
  const out = await classifyFile({ file: fileA }, llm);
  assert.equal(llm.calls.length, 2);
  assert.match(llm.calls[1].prompt, /顶层必须是 JSON 对象/);
  assert.equal(out.category, 'projects');
});

test('classifyFile: 空文件不调用模型，归入 notes', async () => {
  const llm = makeLlm([]);
  const out = await classifyFile({ file: { id: 'E', path: '/kb/空.md', text: '' } }, llm);
  assert.equal(llm.calls.length, 0);
  assert.equal(out.category, 'notes');
  assert.equal(out.confidence, 0);
  assert.deepEqual(out.tags, []);
  assert.ok(out.warnings.some((w) => w.includes('没有可用文本')));
});

test('classifyFile: 预取消 signal 不调用模型', async () => {
  const ac = new AbortController();
  ac.abort();
  const llm = makeLlm([json({ category: 'projects' })]);
  await assert.rejects(classifyFile({ file: fileA }, llm, { signal: ac.signal }), isAbort);
  assert.equal(llm.calls.length, 0);
});

/* ================================================================== */
/* extractNotes                                                        */
/* ================================================================== */

test('extractNotes: 正常提炼研究笔记，引用校验、无效引用过滤并重编号', async () => {
  const llm = makeLlm([
    fenced({
      notes: [
        '## 负责人与进展',
        '项目负责人是张三[1]，本周完成接口联调并修复 12 个缺陷[2]。',
        '',
        '## 预算',
        '会议纪要显示预算总额 80 万元[3]，另有说法缺乏依据[4]。',
      ].join('\n'),
      citations: [
        { ref: 1, fileId: 'F1', startLine: 3, endLine: 3, quote: '项目负责人：张三。', note: '负责人' },
        { ref: 2, fileId: 'F1', startLine: 4, endLine: 4, quote: '本周完成接口联调，共修复 12 个缺陷。' },
        { ref: 3, fileId: 'F2', startLine: 4, endLine: 4, quote: '预算总额 80 万元。' },
        { ref: 4, fileId: 'F9', startLine: 1, endLine: 1, quote: '并不存在。' },
      ],
      warnings: ['会议纪要与周报的上线时间不一致。'],
    }),
  ]);
  const out = await extractNotes({ files: [fileA, fileB], instructions: '关注负责人、预算与风险', groupIndex: 0, totalGroups: 2 }, llm);

  assert.equal(llm.calls.length, 1);
  assert.deepEqual(out.citations.map((c) => [c.ref, c.fileId, c.startLine]), [
    [1, 'F1', 3],
    [2, 'F1', 4],
    [3, 'F2', 4],
  ]);
  assert.equal(out.citations[0].note, '负责人');
  assert.ok(out.notes.includes('项目负责人是张三[1]'));
  assert.ok(out.notes.includes('修复 12 个缺陷[2]'));
  assert.ok(out.notes.includes('预算总额 80 万元[3]'));
  // 无效的 [4] 必须被移除
  assert.ok(!out.notes.includes('[4]'));
  assert.ok(out.notes.includes('另有说法缺乏依据。'));
  assert.ok(out.warnings.some((w) => w.includes('[4]') && w.includes('已丢弃')));
  assert.ok(out.warnings.some((w) => w.includes('上线时间不一致')));

  const req = llm.calls[0];
  assert.equal(req.purpose, 'notes');
  assert.equal(req.maxTokens, 4096);
  // 提示词:fileId、路径、行号范围、带行号的内容、已有摘要、分组信息与指令
  assert.match(req.prompt, /=== 文件 1：项目周报-2024W20\.md ===/);
  assert.match(req.prompt, /fileId: F1/);
  assert.match(req.prompt, /路径: \/kb\/项目周报-2024W20\.md/);
  assert.match(req.prompt, /总行数: 6/);
  assert.match(req.prompt, /已有摘要: 项目周报，记录负责人、联调进展、上线时间与风险。/);
  assert.match(req.prompt, /1\| # 项目周报/);
  assert.match(req.prompt, /3\| 项目负责人：张三。/);
  assert.match(req.prompt, /fileId: F2/);
  assert.match(req.prompt, /本次是第 1 组（共 2 组）/);
  assert.match(req.prompt, /关注负责人、预算与风险/);
  assert.match(req.system, /原文/);
  assert.match(req.system, /不得/);
  assert.match(req.system, /JSON/);
});

test('extractNotes: 空文件组不调用模型', async () => {
  const llm = makeLlm([]);
  const r1 = await extractNotes({ files: [] }, llm);
  assert.deepEqual(r1.citations, []);
  assert.equal(r1.notes, '');
  assert.ok(r1.warnings.some((w) => w.includes('没有提供')));
  const r2 = await extractNotes({ files: [{ id: 'E', text: '  ' }] }, llm);
  assert.equal(r2.notes, '');
  assert.ok(r2.warnings.some((w) => w.includes('没有可用文本')));
  assert.equal(llm.calls.length, 0);
});

test('extractNotes: 大文件按 maxPerFileChars 截断，提示中声明截断并在 warnings 记录', async () => {
  const lines = Array.from({ length: 40 }, (_, i) => `第 ${i + 1} 行：${'资料'.repeat(14)}`);
  const big = { id: 'BIG', path: '/kb/长文.md', name: '长文.md', text: lines.join('\n'), lineCount: 40 };
  const llm = makeLlm([
    json({
      notes: '第一条[1]。',
      citations: [{ ref: 1, fileId: 'BIG', startLine: 1, endLine: 1, quote: '第 1 行：' + '资料'.repeat(14) }],
      warnings: [],
    }),
  ]);
  const out = await extractNotes({ files: [big], maxPerFileChars: 300 }, llm);
  const prompt = llm.calls[0].prompt;
  assert.match(prompt, /【内容已截断】/);
  assert.match(prompt, /仅提供第 1–\d+ 行/);
  assert.match(prompt, /原文共 40 行/);
  assert.match(prompt, /1\| 第 1 行：/);
  assert.ok(!prompt.includes('40| 第 40 行：'));
  assert.ok(out.warnings.some((w) => w.includes('内容较长') && w.includes('共 40 行')));
  assert.equal(out.citations.length, 1);
});

test('extractNotes: 模型自带的「参考来源」清单被剥离，引用按校验结果重建', async () => {
  const notesBody = '## 进展\n本周修复 12 个缺陷[1]。\n\n---\n\n## 参考来源\n\n[1] `/kb/伪造.md` 第 1 行\n> 模型自己编的清单，不应保留\n';
  const llm = makeLlm([
    json({
      notes: notesBody,
      citations: [{ ref: 1, fileId: 'F1', startLine: 4, endLine: 4, quote: '本周完成接口联调，共修复 12 个缺陷。' }],
      warnings: [],
    }),
  ]);
  const out = await extractNotes({ files: [fileA] }, llm);
  assert.equal(out.notes, '## 进展\n本周修复 12 个缺陷[1]。');
  assert.ok(!out.notes.includes('参考来源'));
  assert.ok(!out.notes.includes('伪造'));
  assert.equal(out.citations.length, 1);
  assert.equal(out.citations[0].ref, 1);
  assert.ok(out.warnings.some((w) => w.includes('已移除模型自行生成的「参考来源」清单')));
});

test('extractNotes: 全部引用无效时保留正文（标记移除）；正文只剩标记则抛 E_EMPTY_NOTES', async () => {
  const llm = makeLlm([
    json({
      notes: '一条没有证据的断言[1]。',
      citations: [{ ref: 1, fileId: 'F1', startLine: 4, endLine: 4, quote: '这句原文不存在。' }],
      warnings: [],
    }),
  ]);
  const out = await extractNotes({ files: [fileA] }, llm);
  assert.deepEqual(out.citations, []);
  assert.equal(out.notes, '一条没有证据的断言。');
  assert.ok(out.warnings.some((w) => w.includes('已丢弃')));
  assert.ok(out.warnings.some((w) => w.includes('没有通过校验的引用')));

  const llm2 = makeLlm([
    json({
      notes: '[1]',
      citations: [{ ref: 1, fileId: 'F1', startLine: 99, endLine: 99, quote: '编造' }],
      warnings: [],
    }),
  ]);
  await assert.rejects(extractNotes({ files: [fileA] }, llm2), isCompilerError('E_EMPTY_NOTES'));
  assert.equal(llm2.calls.length, 1);
});

test('extractNotes: citations 不是数组 → 忽略并 warning；JSON 解析失败重试 1 次', async () => {
  const llm = makeLlm([
    json({ notes: '一段笔记[1]。', citations: { ref: 1, fileId: 'F1', startLine: 3, endLine: 3, quote: '项目负责人：张三。' }, warnings: [] }),
  ]);
  const out = await extractNotes({ files: [fileA] }, llm);
  assert.deepEqual(out.citations, []);
  assert.equal(out.notes, '一段笔记。');
  assert.ok(out.warnings.some((w) => w.includes('citations 不是数组')));

  const llm2 = makeLlm([
    'not json',
    json({
      notes: '负责人为张三[1]。',
      citations: [{ ref: 1, fileId: 'F1', startLine: 3, endLine: 3, quote: '项目负责人：张三。' }],
      warnings: [],
    }),
  ]);
  const out2 = await extractNotes({ files: [fileA] }, llm2);
  assert.equal(llm2.calls.length, 2);
  assert.match(llm2.calls[1].prompt, /【格式纠正】/);
  assert.equal(out2.notes, '负责人为张三[1]。');
  assert.equal(out2.citations.length, 1);
});

test('extractNotes: 无 notes 字段 / 两次空 notes → E_MODEL_OUTPUT 且只重试一次', async () => {
  const llm = makeLlm([json({ citations: [] }), json({ notes: '   ' })]);
  await assert.rejects(extractNotes({ files: [fileA] }, llm), isCompilerError('E_MODEL_OUTPUT'));
  assert.equal(llm.calls.length, 2);
});

test('extractNotes: 预取消 signal 不调用模型', async () => {
  const ac = new AbortController();
  ac.abort();
  const llm = makeLlm([json({ notes: 'x', citations: [] })]);
  await assert.rejects(extractNotes({ files: [fileA] }, llm, { signal: ac.signal }), isAbort);
  assert.equal(llm.calls.length, 0);
});

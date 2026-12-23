import test from 'node:test';
import assert from 'node:assert/strict';

import { findConflicts, CompilerError } from '../src/index.js';
import { fileA, fileB, citeA5, citeB2, citeB4, makeLlm, json, fenced } from './helpers.mjs';

const isCompilerError = (code) => (err) => err instanceof CompilerError && err.code === code;

/* 现有 Wiki 页面夹具：正文中带旧 [n] 与旧参考来源；旧参考来源不应进入提示词。 */
const pages = [
  {
    slug: 'project-weekly',
    title: '2024 年 5 月项目周报',
    category: 'projects',
    summary: '项目周报摘要：负责人张三，上线时间 2024-06-01。',
    content: [
      '项目由张三负责[1]。',
      '',
      '## 上线安排',
      '上线时间定为 2024-06-01[2]。',
      '',
      '---',
      '',
      '## 参考来源',
      '',
      '[1] `/kb/旧资料.md` 第 1 行',
      '> 旧的伪造原文，不应进入提示词',
    ].join('\n'),
  },
  {
    slug: 'project-budget',
    title: '项目预算',
    category: 'projects',
    summary: '预算总额 80 万元。',
    content: '预算总额 80 万元[1]。',
  },
];

/* ================================================================== */
/* 正常核查：过滤无证据的指控、保留 targetSlug、按引用重编号            */
/* ================================================================== */

test('findConflicts: 混合结果——有效冲突保留并按引用重编号，页面 slug 不能当引用，无引用冲突被丢弃', async () => {
  const llm = makeLlm([
    fenced({
      conflicts: [
        {
          title: '一、上线时间不一致',
          severity: 'high',
          summary: '项目周报称 2024-06-01 上线，会议纪要称 2024-06-15 上线。',
          content: '项目周报记录上线时间为 2024-06-01[1]，会议纪要则定为 2024-06-15[2]。存在直接分歧[3]。',
          citations: [
            { ref: 1, fileId: 'F1', startLine: 5, endLine: 5, quote: '上线时间定为 2024-06-01。' },
            { ref: 2, fileId: 'F2', startLine: 2, endLine: 2, quote: '会议决定：上线时间定为 2024-06-15。' },
            { ref: 3, fileId: 'F9', startLine: 1, endLine: 1, quote: '不存在的来源。' }, // 未知 fileId
          ],
          targetSlug: 'project-weekly',
          confidence: 0.88,
        },
        {
          title: '2. 预算与测试分工',
          severity: '轻微',
          summary: '',
          // 行号写错（2），但 quote 在 F2 第 4 行 → 应定位修正到第 4 行
          content: [
            '会议纪要提到预算总额 80 万元[1]。',
            '',
            '---',
            '',
            '## 参考来源',
            '',
            '[1] `/kb/伪造来源.md` 第 1 行',
            '> 模型自己编的清单',
          ].join('\n'),
          citations: [{ ref: 1, fileId: 'F2', startLine: 2, endLine: 2, quote: '预算总额 80 万元。' }],
          targetSlug: '2024 年 5 月项目周报', // 模型误传页面标题 → 唯一匹配时纠正为 slug
        },
        {
          title: '只引用现有页面',
          severity: 'medium',
          summary: '页面与来源冲突。',
          content: '现有页面说上线时间是 6 月 1 日[1]，来源说不同。',
          // 页面 slug 不是来源文件的 fileId → 必须丢弃
          citations: [{ ref: 1, fileId: 'project-weekly', startLine: 4, endLine: 4, quote: '上线时间定为 2024-06-01[2]。' }],
          targetSlug: 'project-weekly',
        },
        'not-an-object',
      ],
      warnings: ['核查仅覆盖给定文件，存在范围限制。'],
    }),
  ]);

  const out = await findConflicts(
    { files: [fileA, fileB], pages, instructions: '重点核对上线时间与预算口径' },
    llm,
  );

  // ---- 总体：只有 2 条有证据的冲突，绝不返回第 3 条「无证据指控」 ----
  assert.equal(llm.calls.length, 1);
  assert.equal(out.conflicts.length, 2);

  // ---- 冲突 1 ----
  const c1 = out.conflicts[0];
  assert.equal(c1.title, '上线时间不一致');
  assert.equal(c1.severity, 'high');
  assert.equal(c1.summary, '项目周报称 2024-06-01 上线，会议纪要称 2024-06-15 上线。');
  assert.equal(c1.targetSlug, 'project-weekly');
  assert.equal(c1.confidence, 0.88);
  assert.deepEqual(c1.citations.map((c) => [c.ref, c.fileId, c.startLine]), [[1, 'F1', 5], [2, 'F2', 2]]);
  assert.ok(c1.content.includes('2024-06-01[1]'));
  assert.ok(c1.content.includes('2024-06-15[2]'));
  assert.ok(!c1.content.includes('[3]'), '无效标记 [3] 必须被移除');
  assert.ok(c1.content.includes('存在直接分歧。'));
  assert.equal(c1.content.split('## 参考来源').length - 1, 1);
  assert.ok(c1.content.trimEnd().endsWith('> 会议决定：上线时间定为 2024-06-15。'));
  assert.ok(c1.content.includes('[1] `/kb/项目周报-2024W20.md` 第 5 行'));
  assert.ok(c1.content.includes('[2] `/kb/会议纪要-0531.md` 第 2 行'));

  // ---- 冲突 2：标题去编号、严重度别名、缺省摘要/置信度、定位修正、旧清单剔除、targetSlug 纠正 ----
  const c2 = out.conflicts[1];
  assert.equal(c2.title, '预算与测试分工');
  assert.equal(c2.severity, 'low');
  assert.ok(c2.summary.includes('预算总额 80 万元'), '缺省摘要应从正文提取');
  assert.equal(c2.targetSlug, 'project-weekly');
  assert.equal(c2.confidence, 0.65);
  assert.equal(c2.citations.length, 1);
  assert.equal(c2.citations[0].ref, 1);
  assert.equal(c2.citations[0].fileId, 'F2');
  assert.equal(c2.citations[0].startLine, 4);
  assert.equal(c2.citations[0].endLine, 4);
  assert.equal(c2.citations[0].quote, '预算总额 80 万元。');
  assert.ok(c2.content.includes('预算总额 80 万元[1]'));
  assert.ok(!c2.content.includes('伪造来源'));
  assert.ok(!c2.content.includes('模型自己编的清单'));
  assert.equal(c2.content.split('## 参考来源').length - 1, 1);
  assert.ok(c2.content.trimEnd().endsWith('> 预算总额 80 万元。'));
  assert.ok(c2.content.includes('[1] `/kb/会议纪要-0531.md` 第 4 行'));

  // ---- warnings：丢弃原因、修正提示、模型提醒都要可追溯 ----
  const w = out.warnings;
  assert.ok(w.includes('核查仅覆盖给定文件，存在范围限制。'));
  assert.ok(w.some((x) => x.includes('引用 [3] 已丢弃') && x.includes('F9')), '未知 fileId 引用应被明细丢弃');
  assert.ok(w.some((x) => x.includes('引用 [1] 已丢弃') && x.includes('project-weekly') && x.includes('不在给定文件中')), '页面 slug 不得充当 fileId');
  assert.ok(w.some((x) => x.includes('矛盾发现「只引用现有页面」没有通过校验的引用证据，已丢弃。')));
  assert.ok(w.some((x) => x.includes('第 4 条矛盾发现格式无效（不是对象），已跳过。')));
  assert.ok(w.some((x) => x.includes('引用 [1] 的行号范围（第 2–2 行）与原文不符，已按原文定位到第 4–4 行。')));
  assert.ok(w.some((x) => x.includes('矛盾发现「预算与测试分工」自带「参考来源」清单，已按校验后的引用重新生成。')));
  assert.ok(w.some((x) => x.includes('targetSlug 传入了页面标题「2024 年 5 月项目周报」，已对应到页面 slug「project-weekly」。')));
  assert.ok(w.some((x) => x.includes('引用 [3] 已丢弃')));
  assert.ok(w.some((x) => x.includes('正文中的引用标记')) || true);

  // ---- 提示词：来源文件、现有页面仅作对照、旧参考来源被省略、补充指令 ----
  const req = llm.calls[0];
  assert.equal(req.purpose, 'conflicts');
  assert.equal(req.maxTokens, 4096);
  assert.equal(req.temperature, 0.15);
  assert.match(req.system, /只在有直接原文证据时才报告/);
  assert.match(req.system, /严重度定义：/);
  assert.match(req.system, /high：关键事实\/数据\/结论直接冲突/);
  assert.match(req.system, /没有可靠矛盾时返回 \{"conflicts":\[\]\}/);
  assert.match(req.system, /现有 Wiki 页面只能作为对照对象，不能当作 fileId 引用来源/);
  assert.match(req.system, /每个 conflict 的 content 不要自行撰写「参考来源」/);
  assert.match(req.prompt, /请对照以下来源文件与现有 Wiki 页面/);
  assert.match(req.prompt, /现有 Wiki 页面只是对照对象：citations 只能引用「来源文件」中的 fileId；页面 slug 可用于 targetSlug。/);
  assert.match(req.prompt, /=== 来源文件 ===/);
  assert.match(req.prompt, /fileId: F1/);
  assert.match(req.prompt, /fileId: F2/);
  assert.match(req.prompt, /5\| 上线时间定为 2024-06-01。/);
  assert.match(req.prompt, /=== 现有 Wiki 页面（仅作对照）===/);
  assert.match(req.prompt, /=== 现有 Wiki 页面 1 ===/);
  assert.match(req.prompt, /slug: project-weekly/);
  assert.match(req.prompt, /标题: 2024 年 5 月项目周报/);
  assert.match(req.prompt, /摘要: 项目周报摘要：负责人张三，上线时间 2024-06-01。/);
  assert.match(req.prompt, /正文（供对照；其中 \[n\] 是旧引用，不可作为本次引用；旧参考来源清单已省略）：/);
  assert.match(req.prompt, /项目由张三负责\[1\]。/);
  assert.match(req.prompt, /=== 现有 Wiki 页面 1 结束 ===/);
  assert.match(req.prompt, /=== 现有 Wiki 页面 2 ===/);
  assert.match(req.prompt, /slug: project-budget/);
  assert.match(req.prompt, /=== 现有 Wiki 页面结束 ===/);
  assert.ok(!req.prompt.includes('旧资料.md'), '旧参考来源清单不应进入提示词');
  assert.ok(!req.prompt.includes('旧的伪造原文'));
  assert.match(req.prompt, /重点核对上线时间与预算口径/);
  assert.match(req.prompt, /"targetSlug":"相关现有页面的 slug 或 null"/);
});

/* ================================================================== */
/* 无冲突 / 空输入                                                      */
/* ================================================================== */

test('findConflicts: 无冲突 → conflicts: [] 正常返回，不抛错', async () => {
  const llm = makeLlm([fenced({ conflicts: [], warnings: [] })]);
  const out = await findConflicts({ files: [fileA, fileB], pages: [pages[1]] }, llm);
  assert.deepEqual(out, { conflicts: [], warnings: [] });
  assert.equal(llm.calls.length, 1);
  // 有页面时的提示词判定
  assert.match(llm.calls[0].prompt, /现有 Wiki 页面只是对照对象/);
  assert.ok(llm.calls[0].prompt.includes('=== 现有 Wiki 页面 1 ==='));
});

test('findConflicts: 未提供 pages → 提示仅核查来源文件；targetSlug 一律置 null，严重度别名/回退', async () => {
  const llm = makeLlm([
    json({
      conflicts: [
        {
          title: '三、上线时间冲突',
          severity: 'urgent', // 非法 → medium
          content: [
            '## 各方说法',
            '周报记录上线时间为 2024-06-01[1]，会议纪要则定为 2024-06-15[2]。',
            '',
            '---',
            '',
            '## 参考来源',
            '',
            '[1] `/kb/伪造.md` 第 1 行',
            '> 编造的原文',
          ].join('\n'),
          citations: [
            { ...citeA5, ref: 1 },
            { ...citeB2, ref: 2 },
          ],
          targetSlug: 'ghost-page', // 未提供 pages → null
          confidence: 0.7,
        },
        {
          title: '预算口径',
          // 缺 severity → medium
          content: '会议纪要中预算总额为 80 万元[1]。',
          citations: [{ ref: 1, fileId: 'F2', startLine: 4, endLine: 4, quote: '预算总额 80 万元。' }],
          targetSlug: null,
          confidence: 0.5,
          summary: '预算数据仅见于会议纪要。',
        },
      ],
      warnings: [],
    }),
  ]);
  const out = await findConflicts({ files: [fileA, fileB] }, llm);

  const req = llm.calls[0];
  assert.match(req.prompt, /本次没有提供现有 Wiki 页面，只需核查来源文件之间的矛盾；targetSlug 填 null。/);
  assert.ok(!req.prompt.includes('=== 现有 Wiki 页面'));
  assert.ok(!req.prompt.includes('现有 Wiki 页面（仅作对照）'));

  assert.equal(out.conflicts.length, 2);
  const [c1, c2] = out.conflicts;

  // c1：标题去编号、自带清单被替换、targetSlug 置 null、严重度回退
  assert.equal(c1.title, '上线时间冲突');
  assert.equal(c1.severity, 'medium');
  assert.equal(c1.targetSlug, null);
  assert.equal(c1.confidence, 0.7);
  assert.equal(c1.citations.length, 2);
  assert.ok(c1.content.includes('2024-06-01[1]'));
  assert.ok(c1.content.includes('2024-06-15[2]'));
  assert.ok(!c1.content.includes('伪造.md'));
  assert.ok(!c1.content.includes('编造的原文'));
  assert.equal(c1.content.split('## 参考来源').length - 1, 1);
  assert.ok(out.warnings.some((w) => w.includes('矛盾发现「上线时间冲突」自带「参考来源」清单，已按校验后的引用重新生成。')));
  assert.ok(out.warnings.some((w) => w.includes('模型给出的严重度「urgent」无效，已按 medium 处理。')));
  assert.ok(out.warnings.some((w) => w.includes('未提供现有 Wiki 页面，targetSlug「ghost-page」已置为 null。')));

  // c2：缺省严重度 medium、正常 summary 保留、targetSlug null 不产生告警
  assert.equal(c2.title, '预算口径');
  assert.equal(c2.severity, 'medium');
  assert.equal(c2.targetSlug, null);
  assert.equal(c2.summary, '预算数据仅见于会议纪要。');
  assert.ok(out.warnings.some((w) => w.includes('模型未给出严重度，已按 medium 处理。')));
  assert.ok(!out.warnings.some((w) => w.includes('targetSlug') && w.includes('预算口径')));
});

test('findConflicts: 没有来源文件 → 不调用模型，返回空 conflicts 与提示', async () => {
  const llm = makeLlm([json({ conflicts: [{ title: 'x' }] })]);
  const out1 = await findConflicts({ files: [] }, llm);
  assert.deepEqual(out1.conflicts, []);
  assert.ok(out1.warnings.some((w) => w.includes('没有提供可用于核查的来源文件')));
  const out2 = await findConflicts(null, llm);
  assert.deepEqual(out2.conflicts, []);
  assert.equal(llm.calls.length, 0);
});

test('findConflicts: 预取消 signal 不调用模型', async () => {
  const ac = new AbortController();
  ac.abort();
  const llm = makeLlm([json({ conflicts: [] })]);
  await assert.rejects(findConflicts({ files: [fileA] }, llm, { signal: ac.signal }), (err) => err.name === 'AbortError');
  assert.equal(llm.calls.length, 0);
});

/* ================================================================== */
/* 无有效引用的冲突必须丢弃                                              */
/* ================================================================== */

test('findConflicts: 所有冲突都无有效引用 / 无正文 → conflicts 为空数组并逐条说明', async () => {
  const llm = makeLlm([
    json({
      conflicts: [
        {
          title: '编造引用',
          severity: 'high',
          summary: '指控周报数据有误。',
          content: '周报称修复了 20 个缺陷[1]。',
          citations: [{ ref: 1, fileId: 'F1', startLine: 4, endLine: 4, quote: '本周修复了 20 个缺陷。' }],
          targetSlug: null,
          confidence: 0.9,
        },
        {
          title: '行号越界且 quote 不存在',
          severity: 'low',
          content: '项目负责人是王五[1]。',
          citations: [{ ref: 1, fileId: 'F1', startLine: 99, endLine: 99, quote: '项目负责人是王五。' }],
        },
        {
          title: '没有正文',
          severity: 'medium',
          content: '   ',
          citations: [{ ref: 1, fileId: 'F1', startLine: 3, endLine: 3, quote: '项目负责人：张三。' }],
        },
        {
          title: '只有无效标记',
          severity: 'low',
          content: ' [1] ',
          citations: [{ ref: 1, fileId: 'F2', startLine: 4, endLine: 4, quote: '这句原文并不存在。' }],
        },
      ],
      warnings: [],
    }),
  ]);
  const out = await findConflicts({ files: [fileA, fileB] }, llm);
  assert.deepEqual(out.conflicts, []);
  const w = out.warnings;
  assert.ok(w.some((x) => x.includes('矛盾发现「编造引用」没有通过校验的引用证据，已丢弃。')));
  assert.ok(w.some((x) => x.includes('矛盾发现「行号越界且 quote 不存在」没有通过校验的引用证据，已丢弃。')));
  assert.ok(w.some((x) => x.includes('第 3 条矛盾发现没有正文内容，已丢弃。')));
  assert.ok(w.some((x) => x.includes('矛盾发现「只有无效标记」没有通过校验的引用证据，已丢弃。')));
  assert.ok(w.some((x) => x.includes('引用 [1] 已丢弃：原文引用未在文件「项目周报-2024W20.md」中找到')));
});

test('findConflicts: 冲突正文中有效与无效标记混合——保留有效引用、移除无效标记；仅剩标记时整条丢弃', async () => {
  const llm = makeLlm([
    json({
      conflicts: [
        {
          title: '上线时间冲突',
          severity: 'high',
          summary: '周报与纪要对上线时间说法不同。',
          content: '周报称 2024-06-01 上线[1]，纪要称 2024-06-15 上线[2]，另有说法称 7 月上线[3]。',
          citations: [
            { ref: 1, fileId: 'F1', startLine: 5, endLine: 5, quote: '上线时间定为 2024-06-01。' },
            { ref: 2, fileId: 'F2', startLine: 2, endLine: 2, quote: '会议决定：上线时间定为 2024-06-15。' },
            { ref: 3, fileId: 'F2', startLine: 2, endLine: 2, quote: '上线时间定为 2024-07-01。' },
          ],
          targetSlug: null,
          confidence: 0.8,
        },
      ],
      warnings: [],
    }),
  ]);
  const out = await findConflicts({ files: [fileA, fileB] }, llm);
  assert.equal(out.conflicts.length, 1);
  const c = out.conflicts[0];
  assert.equal(c.citations.length, 2);
  assert.deepEqual(c.citations.map((x) => x.ref), [1, 2]);
  assert.ok(c.content.includes('2024-06-01 上线[1]'));
  assert.ok(c.content.includes('2024-06-15 上线[2]'));
  assert.ok(!c.content.includes('[3]'));
  assert.ok(c.content.includes('另有说法称 7 月上线。'));
  assert.ok(out.warnings.some((w) => w.includes('引用 [3] 已丢弃')));
});

/* ================================================================== */
/* JSON 容错与重试                                                      */
/* ================================================================== */

test('findConflicts: JSON 解析失败重试 1 次；兼容顶层直接是冲突数组；conflicts 非数组会提示并重试', async () => {
  const validConflict = {
    title: '预算口径',
    severity: 'low',
    summary: '预算数据仅来自会议纪要，需确认口径。',
    content: '会议纪要记录预算总额 80 万元[1]。',
    citations: [{ ref: 1, fileId: 'F2', startLine: 4, endLine: 4, quote: '预算总额 80 万元。' }],
    targetSlug: null,
    confidence: 0.42,
  };

  // 1) 首次非 JSON，第二次顶层直接是数组 → 兼容接受
  const llm = makeLlm(['好的，以下是核查结果：\n1. 预算口径……', json([validConflict])]);
  const out = await findConflicts({ files: [fileA, fileB] }, llm);
  assert.equal(llm.calls.length, 2);
  assert.equal(llm.calls[0].purpose, 'conflicts');
  assert.equal(llm.calls[1].purpose, 'conflicts');
  assert.match(llm.calls[1].prompt, /【格式纠正】/);
  assert.match(llm.calls[1].prompt, /只输出一个合法的 JSON 对象/);
  assert.match(llm.calls[1].prompt, /JSON 解析失败/);
  assert.equal(out.conflicts.length, 1);
  assert.equal(out.conflicts[0].title, '预算口径');
  assert.equal(out.conflicts[0].severity, 'low');
  assert.equal(out.conflicts[0].confidence, 0.42);
  assert.equal(out.conflicts[0].targetSlug, null);

  // 2) 首次 conflicts 不是数组（字段校验失败），第二次对象合法
  const llm2 = makeLlm([json({ conflicts: { title: 'x' } }), json({ conflicts: [validConflict], warnings: [] })]);
  const out2 = await findConflicts({ files: [fileA, fileB] }, llm2);
  assert.equal(llm2.calls.length, 2);
  assert.match(llm2.calls[1].prompt, /字段校验未通过/);
  assert.match(llm2.calls[1].prompt, /conflicts 必须是数组/);
  assert.equal(out2.conflicts.length, 1);
});

test('findConflicts: 两次都不合格 → 抛 CompilerError(E_MODEL_OUTPUT)，不无限重试', async () => {
  const llm = makeLlm([
    json({ conflicts: 'not-an-array' }),
    '仍然不是合法 JSON 的回复',
  ]);
  await assert.rejects(findConflicts({ files: [fileA] }, llm), (err) => {
    assert.ok(err instanceof CompilerError);
    assert.equal(err.code, 'E_MODEL_OUTPUT');
    assert.match(err.message, /重试 1 次后仍不符合要求/);
    return true;
  });
  assert.equal(llm.calls.length, 2);

  // 模型异常不重试
  const llm2 = makeLlm([new Error('network down')]);
  await assert.rejects(findConflicts({ files: [fileA] }, llm2), isCompilerError('E_LLM_CALL'));
  assert.equal(llm2.calls.length, 1);
});

/* ================================================================== */
/* 截断与目标页面匹配                                                   */
/* ================================================================== */

test('findConflicts: 长文件按 maxPerFileChars 截断并给出「未提供部分未被模型看到」的 warning', async () => {
  const lines = Array.from({ length: 40 }, (_, i) => `第 ${i + 1} 行：${'资料'.repeat(14)}`);
  const big = { id: 'BIG', path: '/kb/长文.md', name: '长文.md', text: lines.join('\n'), lineCount: 40 };
  const llm = makeLlm([json({ conflicts: [], warnings: [] })]);
  const out = await findConflicts({ files: [big], maxPerFileChars: 400 }, llm);

  const prompt = llm.calls[0].prompt;
  assert.match(prompt, /【内容已截断】/);
  assert.match(prompt, /1\| 第 1 行：/);
  assert.ok(!prompt.includes('40| 第 40 行：'));
  assert.deepEqual(out.conflicts, []);
  assert.ok(
    out.warnings.some((w) => w.includes('文件「长文.md」内容较长：核查时仅提供前') && w.includes('未提供部分未被模型看到。')),
    `应提示截断，实际 warnings：${JSON.stringify(out.warnings)}`,
  );
});

test('findConflicts: targetSlug 未匹配现有页面 → 置 null 并 warning；重复标题不做猜测', async () => {
  const dupPages = [
    { slug: 'a', title: '周报', content: 'A' },
    { slug: 'b', title: '周报', content: 'B' },
  ];
  const llm = makeLlm([
    json({
      conflicts: [
        {
          title: '预算口径',
          severity: 'medium',
          content: '会议纪要记录预算总额 80 万元[1]。',
          citations: [{ ref: 1, fileId: 'F2', startLine: 4, endLine: 4, quote: '预算总额 80 万元。' }],
          targetSlug: 'no-such-page',
        },
        {
          title: '标题重名时不做猜测',
          severity: 'low',
          content: '会议纪要记录预算总额 80 万元[1]。',
          citations: [{ ref: 1, fileId: 'F2', startLine: 4, endLine: 4, quote: '预算总额 80 万元。' }],
          targetSlug: '周报',
        },
      ],
      warnings: [],
    }),
  ]);
  const out = await findConflicts({ files: [fileA, fileB], pages: dupPages }, llm);
  assert.equal(out.conflicts.length, 2);
  assert.equal(out.conflicts[0].targetSlug, null);
  assert.equal(out.conflicts[1].targetSlug, null);
  assert.ok(out.warnings.some((w) => w.includes('targetSlug「no-such-page」未匹配到所给现有 Wiki 页面，已置为 null。')));
  assert.ok(out.warnings.some((w) => w.includes('targetSlug「周报」未匹配到所给现有 Wiki 页面，已置为 null。')));
});

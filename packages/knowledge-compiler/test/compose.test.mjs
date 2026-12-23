import test from 'node:test';
import assert from 'node:assert/strict';

import { composeCompile, composeRelations, CompilerError } from '../src/index.js';
import { fileA, fileB, citeA3, citeA4, citeA5, citeB2, citeB4, makeLlm, json, fenced } from './helpers.mjs';

const isCompilerError = (code) => (err) => err instanceof CompilerError && err.code === code;

/* 研究笔记夹具：编号仅在各自笔记内有效，模型复用时要重新给出完整引用。 */
const sampleNotes = [
  {
    notes: '## 进展\n负责人张三，本周修复 12 个缺陷。\n\n## 上线时间\n周报称 6 月 1 日上线，纪要称 6 月 15 日。',
    citations: [
      { ref: 1, fileId: 'F1', startLine: 3, endLine: 4, quote: '项目负责人：张三。\n本周完成接口联调，共修复 12 个缺陷。' },
      { ref: 2, fileId: 'F1', startLine: 5, endLine: 5, quote: '上线时间定为 2024-06-01。' },
    ],
  },
  {
    notes: '## 预算\n预算总额 80 万元。',
    citations: [{ ref: 1, fileId: 'F2', startLine: 4, endLine: 4, quote: '预算总额 80 万元。' }],
  },
];

const topicContent = [
  '## 项目进展',
  '项目负责人为张三[1]。截至本周期，接口联调完成并修复 12 个缺陷[2]。',
  '',
  '## 上线时间存在分歧',
  '项目周报记录的上线时间是 2024-06-01[3]；会议纪要则显示，上线时间定为 2024-06-15[4]。两处说法不一致，材料未说明以哪个为准，据此推断可能存在排期调整。',
  '',
  '## 预算',
  '会议纪要显示预算总额 80 万元[5]。另有未证实说法称预算为 100 万元[6]。',
].join('\n');

/* ================================================================== */
/* composeCompile：新建专题                                             */
/* ================================================================== */

test('composeCompile: 新建专题（笔记 + 文件）——标题去编号、标签裁剪、无效引用过滤、重编号并追加参考来源', async () => {
  const llm = makeLlm([
    fenced({
      title: '一、项目进展与上线安排',
      category: 'topics',
      tags: ['项目周报', '#接口联调', '上线计划', '项目周报', '风险管理', '进度跟踪', '团队协作', '沟通机制', '预算管理', '额外标签'],
      summary: '项目由张三负责，接口联调已完成；上线时间在周报与会议纪要中存在分歧。',
      content: topicContent,
      citations: [
        citeA3, // ref 1
        { ref: 2, fileId: 'F1', startLine: 4, endLine: 4, quote: '本周完成接口联调，共修复 12 个缺陷。' },
        { ref: 3, fileId: 'F1', startLine: 5, endLine: 5, quote: '上线时间定为 2024-06-01。' },
        { ref: 4, fileId: 'F2', startLine: 2, endLine: 2, quote: '会议决定：上线时间定为 2024-06-15。' },
        { ref: 5, fileId: 'F2', startLine: 4, endLine: 4, quote: '预算总额 80 万元。' },
        { ref: 6, fileId: 'F2', startLine: 2, endLine: 2, quote: '预算为 100 万元。' }, // 原文不存在 → 丢弃
        { ref: 7, fileId: 'F9', startLine: 1, endLine: 1, quote: '来自不存在文件。' }, // 未知 fileId → 丢弃
      ],
      confidence: 0.82,
      openQuestions: ['上线时间以哪个为准？', '是否存在排期调整？', '上线时间以哪个为准？'],
      warnings: ['预算数据仅见于会议纪要。'],
    }),
  ]);

  const out = await composeCompile(
    { files: [fileA, fileB], notes: sampleNotes, instructions: '重点说明上线时间分歧', targetSlug: 'project-progress-2024' },
    llm,
  );

  // ---- 元数据 ----
  assert.equal(llm.calls.length, 1);
  assert.equal(out.title, '项目进展与上线安排');
  assert.equal(out.category, 'topics');
  assert.deepEqual(out.tags, ['项目周报', '接口联调', '上线计划', '风险管理', '进度跟踪', '团队协作', '沟通机制', '预算管理']);
  assert.equal(out.summary, '项目由张三负责，接口联调已完成；上线时间在周报与会议纪要中存在分歧。');
  assert.equal(out.confidence, 0.82);
  assert.deepEqual(out.openQuestions, ['上线时间以哪个为准？', '是否存在排期调整？']);
  assert.ok(out.warnings.includes('预算数据仅见于会议纪要。'));
  assert.ok(out.warnings.some((w) => w.includes('标签超过 8 个')));
  assert.ok(out.warnings.some((w) => w.includes('引用 [6] 已丢弃')));
  assert.ok(out.warnings.some((w) => w.includes('引用 [7] 已丢弃')));

  // ---- 引用：只剩 5 条有效引用，按原顺序重编号为 1..5 ----
  assert.equal(out.citations.length, 5);
  assert.deepEqual(out.citations.map((c) => c.ref), [1, 2, 3, 4, 5]);
  assert.deepEqual(out.citations.map((c) => c.fileId), ['F1', 'F1', 'F1', 'F2', 'F2']);
  assert.equal(out.citations[0].note, '项目负责人');
  assert.equal(out.citations[4].startLine, 4);
  for (const c of out.citations) {
    assert.equal(typeof c.path, 'string');
    assert.ok(c.path.endsWith('.md'));
    assert.equal(typeof c.quote, 'string');
    assert.ok(c.quote.length > 0);
  }

  // ---- 正文：有效标记保留，无效 [6] 被移除；参考来源只追加一次 ----
  assert.ok(out.content.includes('项目负责人为张三[1]'));
  assert.ok(out.content.includes('修复 12 个缺陷[2]'));
  assert.ok(out.content.includes('2024-06-01[3]'));
  assert.ok(out.content.includes('2024-06-15[4]'));
  assert.ok(out.content.includes('预算总额 80 万元[5]'));
  assert.ok(!out.content.includes('[6]'), '无效标记 [6] 不得残留');
  assert.ok(out.content.includes('另有未证实说法称预算为 100 万元。'));
  assert.equal(out.content.split('## 参考来源').length - 1, 1);
  assert.ok(out.content.trimEnd().endsWith('> 预算总额 80 万元。'));
  assert.ok(out.content.includes('[5] `/kb/会议纪要-0531.md` 第 4 行'));
  assert.ok(out.content.includes('> 预算总额 80 万元。'));
  // 参考来源里的 [5] 不应被再次当作正文标记而破坏
  assert.match(out.content, /\[5\] `\/kb\/会议纪要-0531\.md` 第 4 行/);

  // ---- 提示词：文件元数据 + 行号内容 + 笔记及其引用（可追溯） ----
  const req = llm.calls[0];
  assert.equal(req.purpose, 'compile');
  assert.equal(req.maxTokens, 6144);
  assert.equal(req.temperature, 0.25);
  assert.match(req.system, /证据规则（必须遵守）/);
  assert.match(req.system, /不得使用未提供的外部知识/);
  assert.match(req.system, /不得编造/);
  assert.match(req.prompt, /编译一篇主题 Wiki 页面草稿/);
  assert.match(req.prompt, /=== 来源文件 ===/);
  assert.match(req.prompt, /fileId: F1/);
  assert.match(req.prompt, /路径: \/kb\/项目周报-2024W20\.md/);
  assert.match(req.prompt, /总行数: 6/);
  assert.match(req.prompt, /已有摘要: 项目周报，记录负责人、联调进展、上线时间与风险。/);
  assert.match(req.prompt, /3\| 项目负责人：张三。/);
  assert.match(req.prompt, /fileId: F2/);
  assert.match(req.prompt, /=== 研究笔记（线索材料，编号仅在各笔记内部有效）===/);
  assert.match(req.prompt, /--- 研究笔记 1 ---/);
  assert.match(req.prompt, /研究笔记 1 的引用（编号仅在本份笔记内有效；整合进正文时不得直接沿用，须在你输出的 citations 中重新给出完整引用）：/);
  assert.match(req.prompt, /"fileId":"F1"/);
  assert.match(req.prompt, /研究笔记 2 的引用/);
  assert.match(req.prompt, /"quote":"预算总额 80 万元。"/);
  assert.match(req.prompt, /重点说明上线时间分歧/);
  assert.match(req.prompt, /目标页面 slug: project-progress-2024（新建同名页面；标题与内容应围绕该主题）/);
  assert.match(req.prompt, /"openQuestions"/);
  assert.ok(!req.prompt.includes('=== 现有页面'));
});

test('composeCompile: 无研究笔记时直接提供原文；JSON 解析失败附加纠正提示重试 1 次成功', async () => {
  const llm = makeLlm([
    '好的，下面是专题页面：\n标题：项目进展\n正文……', // 不是 JSON
    json({
      title: '2. 项目进展与上线风险',
      category: 'projects',
      tags: ['项目周报', '风险管理'],
      summary: '周报记录接口联调进展、上线时间与风险。',
      content: '项目负责人为张三[1]。本周完成接口联调并修复 12 个缺陷[2]，风险在于测试环境不稳定[3]。\n\n## 进展\n上线时间定为 2024-06-01[4]。',
      citations: [
        { ref: 1, fileId: 'F1', startLine: 3, endLine: 3, quote: '项目负责人：张三。' },
        { ref: 2, fileId: 'F1', startLine: 4, endLine: 4, quote: '本周完成接口联调，共修复 12 个缺陷。' },
        { ref: 3, fileId: 'F1', startLine: 6, endLine: 6, quote: '风险：测试环境不稳定。' },
        { ref: 4, fileId: 'F1', startLine: 5, endLine: 5, quote: '上线时间定为 2024-06-01。' },
      ],
      confidence: '0.76',
      openQuestions: [],
      warnings: [],
    }),
  ]);
  const out = await composeCompile({ files: [fileA] }, llm);

  assert.equal(llm.calls.length, 2);
  assert.equal(llm.calls[0].purpose, 'compile');
  assert.equal(llm.calls[1].purpose, 'compile');
  assert.match(llm.calls[1].prompt, /【格式纠正】/);
  assert.match(llm.calls[1].prompt, /只输出一个合法的 JSON 对象/);
  assert.match(llm.calls[1].prompt, /JSON 解析失败/);
  // 原始任务提示保留，system 不变
  assert.match(llm.calls[1].prompt, /fileId: F1/);
  assert.equal(llm.calls[1].system, llm.calls[0].system);

  // 提示里没有笔记段落，但直接给了带行号的原文
  assert.ok(!llm.calls[0].prompt.includes('=== 研究笔记（线索材料'));
  assert.ok(!llm.calls[0].prompt.includes('--- 研究笔记 1 ---'));
  assert.match(llm.calls[0].prompt, /1\| # 项目周报/);
  assert.match(llm.calls[0].prompt, /6\| 风险：测试环境不稳定。/);

  assert.equal(out.title, '项目进展与上线风险');
  assert.equal(out.category, 'projects');
  assert.equal(out.confidence, 0.76);
  assert.equal(out.citations.length, 4);
  assert.ok(out.content.includes('项目负责人为张三[1]'));
  assert.ok(out.content.includes('[4] `/kb/项目周报-2024W20.md` 第 5 行'));
});

test('composeCompile: 模型自带「参考来源」清单被剥离后按通过校验的引用重建', async () => {
  const modelContent = [
    '项目负责人是张三[1]。',
    '',
    '---',
    '',
    '## 参考来源',
    '',
    '[1] `/kb/伪造来源.md` 第 1 行',
    '> 模型自己编造的原文，不应保留',
    '',
    '[2] 另一条伪造来源',
  ].join('\n');
  const llm = makeLlm([
    json({
      title: '项目负责人',
      category: 'people',
      tags: ['人物'],
      summary: '项目负责人为张三。',
      content: modelContent,
      citations: [{ ref: 1, fileId: 'F1', startLine: 3, endLine: 3, quote: '项目负责人：张三。' }],
      confidence: 0.8,
      warnings: [],
    }),
  ]);
  const out = await composeCompile({ files: [fileA] }, llm);

  assert.equal(out.content.split('## 参考来源').length - 1, 1);
  assert.ok(!out.content.includes('伪造来源'));
  assert.ok(!out.content.includes('模型自己编造的原文'));
  assert.ok(out.content.startsWith('项目负责人是张三[1]。'));
  assert.ok(out.content.includes('[1] `/kb/项目周报-2024W20.md` 第 3 行'));
  assert.equal(out.citations.length, 1);
  assert.ok(out.warnings.some((w) => w.includes('已移除模型自行附带的「参考来源」清单')));
});

test('composeCompile: 全部引用无效 → citations 为空、正文照常产出但移除标记、不追加参考来源、置信度 ≤0.35', async () => {
  const llm = makeLlm([
    json({
      title: '项目进展',
      category: 'projects',
      tags: ['项目周报'],
      summary: '项目进展摘要。',
      content: '项目负责人是张三[1]。另有说法称预算为 100 万元[2]。',
      citations: [
        { ref: 1, fileId: 'F1', startLine: 3, endLine: 3, quote: '项目负责人是李四。' }, // quote 不符
        { ref: 2, fileId: 'F2', startLine: 4, endLine: 4, quote: '预算总额 100 万元。' }, // quote 不符
      ],
      confidence: 0.9,
      openQuestions: [],
      warnings: [],
    }),
  ]);
  const out = await composeCompile({ files: [fileA, fileB] }, llm);

  assert.deepEqual(out.citations, []);
  assert.equal(out.content, '项目负责人是张三。另有说法称预算为 100 万元。');
  assert.ok(!out.content.includes('参考来源'));
  assert.equal(out.confidence, 0.35, '无有效引用时置信度应被压到 0.35 上限');
  assert.ok(out.warnings.some((w) => w.includes('本稿没有通过校验的引用')));
  assert.ok(out.warnings.some((w) => w.includes('引用 [1] 已丢弃')));
  assert.ok(out.warnings.some((w) => w.includes('引用 [2] 已丢弃')));
});

test('composeCompile: 正文移除无效标记后为空（只剩引用标记）→ E_MODEL_OUTPUT', async () => {
  const llm = makeLlm([
    json({
      title: '空页面',
      content: '[1]',
      citations: [{ ref: 1, fileId: 'F1', startLine: 99, endLine: 99, quote: '编造的原文。' }],
    }),
  ]);
  await assert.rejects(composeCompile({ files: [fileA] }, llm), (err) => {
    assert.ok(err instanceof CompilerError);
    assert.equal(err.code, 'E_MODEL_OUTPUT');
    assert.match(err.message, /移除无效引用标记后为空/);
    return true;
  });
  assert.equal(llm.calls.length, 1);
});

test('composeCompile: 字段回退——标题去编号、非法分类回退 topics、缺摘要时从正文提取并警告', async () => {
  const llm = makeLlm([
    json({
      title: '专题一：项目周报要点',
      category: 'project', // 非法
      tags: '项目周报、风险管理、#上线',
      content: '## 进展\n项目负责人为张三[1]。\n\n## 风险\n测试环境不稳定[2]。',
      citations: [
        { ref: 1, fileId: 'F1', startLine: 3, endLine: 3, quote: '项目负责人：张三。' },
        { ref: 2, fileId: 'F1', startLine: 6, endLine: 6, quote: '风险：测试环境不稳定。' },
      ],
      // 无 summary / confidence / openQuestions
    }),
  ]);
  const out = await composeCompile({ files: [fileA] }, llm);

  assert.equal(out.title, '项目周报要点');
  assert.equal(out.category, 'topics');
  assert.ok(out.warnings.some((w) => w.includes('「project」') && w.includes('已回退为 topics')));
  assert.deepEqual(out.tags, ['项目周报', '风险管理', '上线']);
  assert.ok(out.summary.length > 0);
  assert.ok(out.summary.includes('进展'));
  assert.ok(out.warnings.some((w) => w.includes('模型未提供摘要，已从正文开头截取')));
  assert.equal(out.confidence, 0.65);
  assert.deepEqual(out.openQuestions, []);
});

test('composeCompile: 两次都不合格 → E_MODEL_OUTPUT，仅重试一次；无文件且无笔记 → E_INPUT', async () => {
  const llm = makeLlm([json({ title: '只有标题' }), '仍然没有 JSON']);
  await assert.rejects(composeCompile({ files: [fileA] }, llm), isCompilerError('E_MODEL_OUTPUT'));
  assert.equal(llm.calls.length, 2);

  const noCall = makeLlm([]);
  await assert.rejects(composeCompile({ files: [], notes: [] }, noCall), isCompilerError('E_INPUT'));
  await assert.rejects(composeCompile(null, noCall), isCompilerError('E_INPUT'));
  assert.equal(noCall.calls.length, 0);
});

test('composeCompile: 仅有研究笔记（无来源文件）也能编译；空笔记项被忽略', async () => {
  const llm = makeLlm([
    json({
      title: '上线时间分歧',
      category: 'topics',
      tags: ['上线时间'],
      summary: '笔记记录了两处上线时间的分歧。',
      content: '笔记提到周报与纪要对上线时间的说法不一致[1]。',
      citations: [{ ref: 1, fileId: 'F1', startLine: 5, endLine: 5, quote: '上线时间定为 2024-06-01。' }],
      confidence: 0.5,
      openQuestions: ['以哪个时间为准？'],
      warnings: [],
    }),
  ]);
  const out = await composeCompile(
    {
      files: [],
      notes: ['   ', { notes: '## 分歧\n周报说 6 月 1 日，纪要说是 6 月 15 日。', citations: [] }],
    },
    llm,
  );
  assert.equal(llm.calls.length, 1);
  assert.match(llm.calls[0].prompt, /（无来源文件）/);
  assert.match(llm.calls[0].prompt, /--- 研究笔记 1 ---/);
  // 无文件时笔记引用无法通过校验（无 fileId 可查），标记应被移除
  assert.equal(out.citations.length, 0);
  assert.ok(!out.content.includes('[1]'));
  assert.ok(out.warnings.some((w) => w.includes('已丢弃')));
});

test('composeCompile: 长文件无笔记时按 maxPerFileChars 截断，提示中声明并给出 warning', async () => {
  const lines = Array.from({ length: 40 }, (_, i) => `第 ${i + 1} 行：${'资料'.repeat(14)}`);
  const big = { id: 'BIG', path: '/kb/长文.md', name: '长文.md', text: lines.join('\n'), lineCount: 40 };
  const llm = makeLlm([
    json({
      title: '长文要点',
      category: 'notes',
      tags: ['长文'],
      summary: '长文摘要。',
      content: '开头记录了第 1 行的内容[1]。',
      citations: [{ ref: 1, fileId: 'BIG', startLine: 1, endLine: 1, quote: '第 1 行：' + '资料'.repeat(14) }],
      confidence: 0.5,
      openQuestions: [],
      warnings: [],
    }),
  ]);
  const out = await composeCompile({ files: [big], maxPerFileChars: 400 }, llm);
  const prompt = llm.calls[0].prompt;
  assert.match(prompt, /【内容已截断】/);
  assert.match(prompt, /1\| 第 1 行：/);
  assert.ok(!prompt.includes('40| 第 40 行：'));
  assert.ok(out.warnings.some((w) => w.includes('内容较长') && w.includes('提示中仅提供节选')));
  assert.equal(out.citations.length, 1);
});

/* ================================================================== */
/* composeCompile：更新模式                                             */
/* ================================================================== */

const existingPage = {
  slug: 'project-weekly-2024',
  title: '2024 年 5 月项目周报',
  category: 'projects',
  tags: ['项目周报', '接口联调'],
  summary: '旧摘要：项目由张三负责，本周完成接口联调。',
  version: 3,
  content: [
    '项目由张三负责[1]。',
    '',
    '## 进展',
    '本周完成接口联调[2]。',
    '',
    '---',
    '',
    '## 参考来源',
    '',
    '[1] `/kb/旧资料.md` 第 1 行',
    '> 旧的伪造原文，旧参考资料不应再次进入提示词',
  ].join('\n'),
};

const updatedContent = [
  '项目由张三负责[1]。',
  '',
  '## 进展',
  '本周完成接口联调，共修复 12 个缺陷[2]。',
  '',
  '## 上线安排',
  '上线时间定为 2024-06-15[3]，会议纪要显示晚于原周报记录的 2024-06-01[4]。',
  '',
  '## 待核实',
  '旧页面提到的预算数据尚未在新材料中确认。',
].join('\n');

test('composeCompile: 更新模式——现有页面全文进提示、缺省标题/分类/标签沿用现有页面、输出完整新页面', async () => {
  const llm = makeLlm([
    fenced({
      // 故意不给 title / category / tags，验证更新模式回退
      summary: '更新后的周报摘要：负责人张三，接口联调完成，上线时间出现两种说法。',
      content: updatedContent,
      citations: [
        { ref: 1, fileId: 'F1', startLine: 3, endLine: 3, quote: '项目负责人：张三。' },
        { ref: 2, fileId: 'F1', startLine: 4, endLine: 4, quote: '本周完成接口联调，共修复 12 个缺陷。' },
        { ref: 3, fileId: 'F2', startLine: 2, endLine: 2, quote: '会议决定：上线时间定为 2024-06-15。' },
        { ref: 4, fileId: 'F1', startLine: 5, endLine: 5, quote: '上线时间定为 2024-06-01。' },
      ],
      confidence: 0.8,
      openQuestions: ['上线时间以哪个为准？'],
      warnings: [],
    }),
  ]);

  const out = await composeCompile({ files: [fileA, fileB], existingPage }, llm);
  assert.equal(llm.calls.length, 1);
  const req = llm.calls[0];
  assert.equal(req.purpose, 'compile');
  assert.equal(req.maxTokens, 6144);

  // 提示词必须包含现有页面全文（旧正文、元数据、版本），但旧「参考来源」清单被省略
  assert.match(req.system, /更新模式要求（覆盖其它冲突表述）/);
  assert.match(req.system, /必须输出更新后的完整页面（不是 diff、不是修改建议清单）/);
  assert.match(req.system, /现有页面正文里的 \[n\] 是旧引用编号，不可原样沿用/);
  assert.match(req.prompt, /请基于以下现有页面、来源文件与研究笔记，产出更新后的完整页面草稿。/);
  assert.match(req.prompt, /=== 现有页面（必须在此基础上输出完整页面，不是 diff）===/);
  assert.match(req.prompt, /slug: project-weekly-2024/);
  assert.match(req.prompt, /标题: 2024 年 5 月项目周报/);
  assert.match(req.prompt, /分类: projects/);
  assert.match(req.prompt, /标签: 项目周报、接口联调/);
  assert.match(req.prompt, /版本: v3/);
  assert.match(req.prompt, /项目由张三负责\[1\]。/);
  assert.match(req.prompt, /本周完成接口联调\[2\]。/);
  assert.match(req.prompt, /=== 现有页面结束 ===/);
  assert.ok(!req.prompt.includes('旧资料.md'), '旧参考来源清单不应进入提示词');
  assert.ok(!req.prompt.includes('旧的伪造原文'));
  assert.ok(!req.prompt.includes('目标页面 slug:'), '更新模式不应带新建目标页面提示');

  // 回退：标题/分类/标签沿用现有页面
  assert.equal(out.title, '2024 年 5 月项目周报');
  assert.equal(out.category, 'projects');
  assert.deepEqual(out.tags, ['项目周报', '接口联调']);
  assert.equal(out.summary, '更新后的周报摘要：负责人张三，接口联调完成，上线时间出现两种说法。');
  assert.equal(out.confidence, 0.8);
  assert.deepEqual(out.openQuestions, ['上线时间以哪个为准？']);

  // 完整新页面 + 新参考来源；旧参考来源/旧伪造原文不得出现
  assert.ok(out.content.startsWith('项目由张三负责[1]。'));
  assert.ok(out.content.includes('本周完成接口联调，共修复 12 个缺陷[2]。'));
  assert.ok(out.content.includes('上线时间定为 2024-06-15[3]'));
  assert.ok(out.content.includes('2024-06-01[4]'));
  assert.ok(out.content.includes('旧页面提到的预算数据尚未在新材料中确认。'));
  assert.ok(!out.content.includes('旧资料.md'));
  assert.ok(!out.content.includes('旧的伪造原文'));
  assert.equal(out.content.split('## 参考来源').length - 1, 1);
  assert.equal(out.citations.length, 4);
  assert.ok(out.content.includes('[3] `/kb/会议纪要-0531.md` 第 2 行'));
});

test('composeCompile: 更新模式下模型误用旧引用编号 → 按本次来源校验/重映射，旧无依据内容不冒充证据', async () => {
  const page = {
    ...existingPage,
    content: '旧说法称项目负责人是王五[1]。\n\n## 旧进展\n本周完成接口联调[2]。',
  };
  const llm = makeLlm([
    json({
      title: '3. 2024 年 5 月项目周报（更新）',
      category: 'projects',
      tags: ['项目周报', '上线安排'],
      summary: '更新后的周报。',
      content: '旧页面称项目负责人是王五[1]。项目负责人为张三[2]。本周完成接口联调，共修复 12 个缺陷[3]。',
      citations: [
        // 模型沿用了旧编号 1 却给了 F1 第 3 行 quote，能通过校验 → 正文 [1] 被重映射
        { ref: 1, fileId: 'F1', startLine: 3, endLine: 3, quote: '项目负责人：张三。' },
        { ref: 2, fileId: 'F1', startLine: 3, endLine: 3, quote: '项目负责人：张三。' }, // 重复引用去重
        { ref: 3, fileId: 'F1', startLine: 4, endLine: 4, quote: '本周完成接口联调，共修复 12 个缺陷。' },
      ],
      confidence: 0.7,
      openQuestions: [],
      warnings: [],
    }),
  ]);
  const out = await composeCompile({ files: [fileA, fileB], existingPage: page }, llm);
  assert.equal(out.title, '2024 年 5 月项目周报（更新）');
  assert.equal(out.category, 'projects');
  assert.deepEqual(out.tags, ['项目周报', '上线安排']);
  assert.equal(out.citations.length, 2);
  assert.deepEqual(out.citations.map((c) => [c.ref, c.startLine]), [[1, 3], [2, 4]]);
  // 两个旧 [1] 现在都指向去重后的第一条有效引用；[2] 指向第二条；[3] 已无效被移除
  assert.ok(out.content.includes('旧页面称项目负责人是王五[1]。项目负责人为张三[1]。'));
  assert.ok(out.content.includes('修复 12 个缺陷[2]。'));
  assert.ok(!out.content.includes('[3]'));
  // 重复内容的不同引用合并为同一条，不保留重复来源
  assert.ok(!out.citations.some((c, i) => out.citations.findIndex((d) => d.quote === c.quote) !== i));
});

test('composeCompile: existingPage 缺少正文 → 按新建处理并 warning；全空正文在剥离自带清单后抛 E_MODEL_OUTPUT', async () => {
  const llm = makeLlm([
    json({
      title: '新建的专题',
      category: 'topics',
      tags: ['专题'],
      summary: '摘要。',
      content: '项目负责人为张三[1]。',
      citations: [{ ref: 1, fileId: 'F1', startLine: 3, endLine: 3, quote: '项目负责人：张三。' }],
      confidence: 0.6,
      openQuestions: [],
      warnings: [],
    }),
  ]);
  const out = await composeCompile(
    { files: [fileA], existingPage: { slug: 'x', title: '坏页面', content: '   ' } },
    llm,
  );
  assert.ok(out.warnings.some((w) => w.includes('existingPage 缺少可用正文，已按新建专题处理')));
  assert.ok(!llm.calls[0].prompt.includes('=== 现有页面'));
  assert.equal(out.title, '新建的专题');
  assert.equal(out.category, 'topics');

  // 模型只返回了参考清单（剥离后为空）
  const llm2 = makeLlm([json({ title: '空', content: '---\n\n## 参考来源\n\n[1] 假来源' })]);
  await assert.rejects(composeCompile({ files: [fileA] }, llm2), (err) => {
    assert.equal(err.code, 'E_MODEL_OUTPUT');
    assert.match(err.message, /移除自带参考清单后为空/);
    return true;
  });
});

/* ================================================================== */
/* composeRelations                                                    */
/* ================================================================== */

test('composeRelations: 正常生成关联发现——分类只允许 topics/notes，跨文件引用保留', async () => {
  const llm = makeLlm([
    fenced({
      title: '2. 关联发现：上线时间两种说法',
      category: 'projects', // 不在 topics/notes → 回退 topics 并提示
      tags: ['上线时间', '项目周报', '会议纪要'],
      summary: '周报与会议纪要对上线时间给出了不同日期，需要核实排期以哪个为准。',
      content: [
        '## 关系一：同一事项的两种时间表述',
        '周报记录上线时间为 2024-06-01[1]，而 5 月 31 日的会议纪要则定为 2024-06-15[2]。两份材料指向同一项目的上线安排，但日期不一致，可能反映排期调整。',
        '',
        '## 不能确定的地方',
        '材料未说明调整原因，不能据此判断哪份材料更新，也不能断定二者存在因果。',
      ].join('\n'),
      citations: [
        { ref: 1, fileId: 'F1', startLine: 5, endLine: 5, quote: '上线时间定为 2024-06-01。' },
        { ref: 2, fileId: 'F2', startLine: 2, endLine: 2, quote: '会议决定：上线时间定为 2024-06-15。' },
      ],
      confidence: 0.72,
      openQuestions: ['两处上线时间为何不同？'],
      warnings: [],
    }),
  ]);
  const out = await composeRelations({ files: [fileA, fileB], instructions: '只关注上线时间与排期' }, llm);

  assert.equal(llm.calls.length, 1);
  assert.equal(out.title, '关联发现：上线时间两种说法');
  assert.equal(out.category, 'topics');
  assert.ok(out.warnings.some((w) => w.includes('关联发现的分类「projects」不在 topics/notes 范围，已回退为 topics')));
  assert.deepEqual(out.tags, ['上线时间', '项目周报', '会议纪要']);
  assert.equal(out.citations.length, 2);
  assert.deepEqual(out.citations.map((c) => c.fileId), ['F1', 'F2']);
  assert.ok(out.content.includes('2024-06-01[1]'));
  assert.ok(out.content.includes('2024-06-15[2]'));
  assert.ok(out.content.includes('## 参考来源'));
  assert.equal(out.confidence, 0.72);
  assert.deepEqual(out.openQuestions, ['两处上线时间为何不同？']);

  const req = llm.calls[0];
  assert.equal(req.purpose, 'relate');
  assert.equal(req.maxTokens, 5000);
  assert.equal(req.temperature, 0.3);
  assert.match(req.system, /关联规则：/);
  assert.match(req.system, /只建立有实质意义的关联/);
  assert.match(req.system, /至少两处、来自不同文件/);
  assert.match(req.system, /不要把相关说成因果/);
  assert.match(req.prompt, /发现其中真正有意义的关联/);
  assert.match(req.prompt, /"category":"topics 或 notes 之一"/);
  assert.match(req.prompt, /只关注上线时间与排期/);
  assert.match(req.prompt, /fileId: F1/);
  assert.match(req.prompt, /fileId: F2/);
});

test('composeRelations: 没有可靠关联时正常返回空引用稿——标题回退「关联发现」、分类默认 topics、置信度 ≤0.35', async () => {
  const llm = makeLlm([
    json({
      content: '现有材料之间未发现足够证据支持有意义的关联。两份材料分别记录了项目进度与预算，但缺乏可直接支撑关联的原文。',
      citations: [],
      tags: ['关联发现'],
      openQuestions: [],
      warnings: [],
    }),
  ]);
  const out = await composeRelations({ files: [fileA, fileB] }, llm);

  assert.equal(out.title, '关联发现');
  assert.equal(out.category, 'topics');
  assert.deepEqual(out.citations, []);
  assert.equal(out.confidence, 0.35);
  assert.ok(!out.content.includes('参考来源'));
  assert.ok(out.warnings.some((w) => w.includes('本稿没有通过校验的引用')));
  assert.ok(out.openQuestions.length === 0);
});

test('composeRelations: 传入的 notes 被忽略；模型输出 categories=notes 时保留 notes；JSON 重试后成功', async () => {
  const llm = makeLlm([
    '抱歉，无法输出 JSON',
    json({
      title: '关联发现：进度与预算',
      category: 'notes',
      tags: ['项目周报', '预算'],
      summary: '两份材料分别记录了项目进度与预算，可并列参考。',
      content: '周报记录了项目进度[1]，会议纪要记录了预算[2]。据此推断预算可能用于支撑后续上线，但材料未说明用途。',
      citations: [
        { ref: 1, fileId: 'F1', startLine: 4, endLine: 4, quote: '本周完成接口联调，共修复 12 个缺陷。' },
        { ref: 2, fileId: 'F2', startLine: 4, endLine: 4, quote: '预算总额 80 万元。' },
      ],
      confidence: 0.55,
      openQuestions: [],
      warnings: [],
    }),
  ]);
  const out = await composeRelations(
    { files: [fileA, fileB], notes: [{ notes: '不应进入关联发现提示词的笔记内容 UNIQUE_NOTE_TEXT', citations: [] }] },
    llm,
  );
  assert.equal(llm.calls.length, 2);
  assert.match(llm.calls[1].prompt, /【格式纠正】/);
  assert.ok(!llm.calls[0].prompt.includes('UNIQUE_NOTE_TEXT'));
  assert.equal(out.category, 'notes');
  assert.equal(out.title, '关联发现：进度与预算');
  assert.equal(out.citations.length, 2);
  assert.equal(out.confidence, 0.55);
  assert.ok(out.content.includes('[2] `/kb/会议纪要-0531.md` 第 4 行'));
});

test('composeRelations: 无文件 → E_INPUT；预取消 signal → 不调用模型', async () => {
  const llm = makeLlm([]);
  await assert.rejects(composeRelations({ files: [] }, llm), isCompilerError('E_INPUT'));
  assert.equal(llm.calls.length, 0);

  const ac = new AbortController();
  ac.abort();
  await assert.rejects(composeRelations({ files: [fileA] }, llm, { signal: ac.signal }), (err) => err.name === 'AbortError');
  assert.equal(llm.calls.length, 0);
});

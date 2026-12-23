import test from 'node:test';
import assert from 'node:assert/strict';

import {
  validateCitations,
  cleanCitations,
  appendReferenceSection,
  buildReferenceSection,
  splitTrailingReferenceSection,
  normalizeForMatch,
  CATEGORIES,
} from '../src/index.js';

/* ------------------------------ 测试夹具 ------------------------------ */

// 第 3 行：项目负责人：张三。
// 第 4 行：本周完成接口联调，共修复 12 个缺陷。
// 第 5 行：上线时间定为 2024-06-01。
// 第 6 行：风险：测试环境不稳定。
const fileA = {
  id: 'F1',
  path: '/kb/项目周报-2024W20.md',
  name: '项目周报-2024W20.md',
  ext: 'md',
  lineCount: 6,
  text: ['# 项目周报', '', '项目负责人：张三。', '本周完成接口联调，共修复 12 个缺陷。', '上线时间定为 2024-06-01。', '风险：测试环境不稳定。'].join('\n'),
};

// 第 2 行：会议决定：上线时间定为 2024-06-15。
// 第 3 行：李四负责回归测试。
// 第 4 行：预算总额 80 万元。
const fileB = {
  id: 'F2',
  path: '/kb/会议纪要-0531.md',
  name: '会议纪要-0531.md',
  ext: 'md',
  lineCount: 4,
  text: ['会议纪要', '会议决定：上线时间定为 2024-06-15。', '李四负责回归测试。', '预算总额 80 万元。'].join('\n'),
};

const files = [fileA, fileB];

function quoteOf(line) {
  return line;
}

/* ------------------------------ 正常引用 ------------------------------ */

test('validateCitations: 有效引用原样保留，返回 ref/path/行号/quote/note', () => {
  const content = '项目负责人是张三[1]，本周共修复 12 个缺陷[2]。';
  const raw = [
    { ref: 1, fileId: 'F1', startLine: 3, endLine: 3, quote: quoteOf('项目负责人：张三。'), note: '  负责人  ' },
    { ref: 2, fileId: 'F1', startLine: 4, endLine: 4, quote: quoteOf('本周完成接口联调，共修复 12 个缺陷。') },
  ];
  const r = validateCitations(content, raw, files);
  assert.equal(r.content, content);
  assert.equal(r.citations.length, 2);
  assert.deepEqual(r.citations[0], {
    ref: 1,
    fileId: 'F1',
    path: '/kb/项目周报-2024W20.md',
    startLine: 3,
    endLine: 3,
    quote: '项目负责人：张三。',
    note: '负责人',
  });
  assert.equal(r.citations[1].ref, 2);
  assert.equal(r.citations[1].note, undefined);
  assert.deepEqual(r.dropped, []);
  assert.deepEqual(r.remapped, [
    { from: 1, to: 1 },
    { from: 2, to: 2 },
  ]);
  assert.deepEqual(r.warnings, []);
});

test('validateCitations: 校验使用文件的标准 path，而非模型路径', () => {
  const r = validateCitations('见 [1]。', [
    { ref: 1, fileId: 'F1', startLine: 5, endLine: 5, quote: '上线时间定为 2024-06-01。', path: '/evil/wrong.md' },
  ], files);
  assert.equal(r.citations[0].path, '/kb/项目周报-2024W20.md');
  assert.equal(r.citations[0].startLine, 5);
});

test('validateCitations: 跨行 quote 与 startLine/endLine 闭区间', () => {
  const content = '负责人与修复情况[1]。';
  const raw = [{ ref: 1, fileId: 'F1', startLine: 3, endLine: 4, quote: '项目负责人：张三。\n本周完成接口联调，共修复 12 个缺陷。' }];
  const r = validateCitations(content, raw, files);
  assert.equal(r.citations.length, 1);
  assert.deepEqual([r.citations[0].startLine, r.citations[0].endLine], [3, 4]);
  assert.equal(r.dropped.length, 0);
});

/* --------------------------- 无效 fileId / 越界 --------------------------- */

test('validateCitations: 无效 fileId 丢弃并移除对应标记，其余引用重编号', () => {
  const content = '张三负责[1]；李四负责测试[2]；6 月 15 日上线[3]。';
  const raw = [
    { ref: 1, fileId: 'F1', startLine: 3, endLine: 3, quote: '项目负责人：张三。' },
    { ref: 2, fileId: 'F9', startLine: 3, endLine: 3, quote: '李四负责回归测试。' },
    { ref: 3, fileId: 'F2', startLine: 2, endLine: 2, quote: '会议决定：上线时间定为 2024-06-15。' },
  ];
  const r = validateCitations(content, raw, files);
  assert.equal(r.content, '张三负责[1]；李四负责测试；6 月 15 日上线[2]。');
  assert.deepEqual(r.citations.map((c) => c.ref), [1, 2]);
  assert.deepEqual(r.citations.map((c) => c.fileId), ['F1', 'F2']);
  assert.equal(r.dropped.length, 1);
  assert.equal(r.dropped[0].ref, 2);
  assert.equal(r.dropped[0].fileId, 'F9');
  assert.match(r.dropped[0].reason, /不在给定文件/);
  assert.deepEqual(r.remapped, [
    { from: 1, to: 1 },
    { from: 3, to: 2 },
  ]);
  assert.ok(r.warnings.some((w) => w.includes('引用 [2] 已丢弃')));
  assert.ok(r.warnings.some((w) => w.includes('正文中的引用标记 [2] 没有对应的有效来源，已移除')));
});

test('validateCitations: 缺少 fileId / 非对象引用项丢弃', () => {
  const r = validateCitations('A[1] B[2] C[3]', [
    { ref: 1, startLine: 3, endLine: 3, quote: '项目负责人：张三。' },
    null,
    { ref: 3, fileId: 'F1', startLine: 3, endLine: 3, quote: '项目负责人：张三。' },
  ], files);
  assert.equal(r.citations.length, 1);
  assert.equal(r.citations[0].ref, 1);
  // [1] 缺 fileId 被移除；[2] 无效被移除；[3] 的引用有效并重编号为 1
  assert.equal(r.content, 'A B C[1]');
  assert.equal(r.dropped.length, 2);
  assert.equal(r.citations.length, 1);
});

test('validateCitations: 行号越界但 quote 在文件内别处 → 按原文定位修正', () => {
  const content = '本周修复了 12 个缺陷[1]。';
  const raw = [{ ref: 1, fileId: 'F1', startLine: 99, endLine: 120, quote: '本周完成接口联调，共修复 12 个缺陷。' }];
  const r = validateCitations(content, raw, files);
  assert.equal(r.citations.length, 1);
  assert.deepEqual([r.citations[0].startLine, r.citations[0].endLine], [4, 4]);
  assert.equal(r.content, content);
  assert.ok(r.warnings.some((w) => w.includes('行号无效') && w.includes('第 4–4 行')));
});

test('validateCitations: 行号有效但范围不含 quote、quote 在文件别处 → 重定位并提示', () => {
  const raw = [{ ref: 1, fileId: 'F1', startLine: 5, endLine: 6, quote: '本周完成接口联调，共修复 12 个缺陷。' }];
  const r = validateCitations('见[1]。', raw, files);
  assert.equal(r.citations.length, 1);
  assert.deepEqual([r.citations[0].startLine, r.citations[0].endLine], [4, 4]);
  assert.ok(r.warnings.some((w) => w.includes('与原文不符') && w.includes('第 4–4 行')));
});

test('validateCitations: 行号缺失/为 0 时依靠 quote 在文件内定位', () => {
  const r = validateCitations('见[1]。', [
    { ref: 1, fileId: 'F2', startLine: 0, endLine: 0, quote: '预算总额 80 万元。' },
  ], files);
  assert.equal(r.citations.length, 1);
  assert.deepEqual([r.citations[0].startLine, r.citations[0].endLine], [4, 4]);
});

test('validateCitations: 声明的 lineCount 小于实际文本行数时，超出声明范围的行不可引用', () => {
  const limited = { ...fileA, id: 'FL', lineCount: 2 };
  const r = validateCitations('见[1]。', [
    { ref: 1, fileId: 'FL', startLine: 4, endLine: 4, quote: '本周完成接口联调，共修复 12 个缺陷。' },
  ], [limited]);
  assert.equal(r.citations.length, 0);
  assert.equal(r.dropped.length, 1);
  assert.equal(r.content, '见。');
});

/* -------------------------- quote 不符 / 彻底无效 -------------------------- */

test('validateCitations: quote 在文件内完全找不到 → 丢弃并重编号、移除标记', () => {
  const content = 'A[1]；B[2]；C[3]';
  const raw = [
    { ref: 1, fileId: 'F1', startLine: 3, endLine: 3, quote: '项目负责人：张三。' },
    { ref: 2, fileId: 'F1', startLine: 4, endLine: 4, quote: '本周完成接口联调，共修复 20 个缺陷。' }, // 数字被篡改
    { ref: 3, fileId: 'F1', startLine: 6, endLine: 6, quote: '风险：测试环境不稳定。' },
  ];
  const r = validateCitations(content, raw, files);
  assert.equal(r.content, 'A[1]；B；C[2]');
  assert.deepEqual(r.citations.map((c) => c.ref), [1, 2]);
  assert.deepEqual(r.citations.map((c) => c.startLine), [3, 6]);
  assert.equal(r.dropped.length, 1);
  assert.match(r.dropped[0].reason, /未在文件.*中找到/);
  assert.deepEqual(r.remapped, [
    { from: 1, to: 1 },
    { from: 3, to: 2 },
  ]);
});

test('validateCitations: 编造的“名人名言”不会被宽松匹配放行', () => {
  const fake = { id: 'FQ', path: '/kb/语录.md', name: '语录.md', text: '他说：“知识就是力量。”\n另一句：“实践出真知。”' };
  const r = validateCitations('名言[1]。[2]', [
    { ref: 1, fileId: 'FQ', startLine: 1, endLine: 1, quote: '知识就是权力。' },
    { ref: 2, fileId: 'FQ', startLine: 2, endLine: 2, quote: '实践是检验真理的唯一标准。' },
  ], [fake]);
  assert.equal(r.citations.length, 0);
  assert.equal(r.dropped.length, 2);
  assert.equal(r.content, '名言。');
});

test('validateCitations: 全部引用无效时返回空 citations 且正文不留 [n]', () => {
  const r = validateCitations('只有正文[1]，还有[2]。', [
    { ref: 1, fileId: 'NOPE', startLine: 1, endLine: 1, quote: '不存在' },
    { ref: 2, fileId: 'F1', startLine: 1, endLine: 1, quote: '不存在于第一行' },
  ], files);
  assert.deepEqual(r.citations, []);
  assert.equal(r.content, '只有正文，还有。');
  assert.equal(r.dropped.length, 2);
  assert.ok(r.warnings.some((w) => w.includes('[1]') && w.includes('已移除')));
  assert.ok(r.warnings.some((w) => w.includes('[2]') && w.includes('已移除')));
});

/* ------------------------------ 归一化宽容度 ------------------------------ */

test('normalizeForMatch: 空白、全半角、引号、Markdown 装饰、省略号', () => {
  assert.equal(normalizeForMatch('  你好，　世界！  '), '你好, 世界!');
  assert.equal(normalizeForMatch('他说：“知识就是力量。”'), '他说:知识就是力量.');
  assert.equal(normalizeForMatch('他说:"知识就是力量"'), '他说:知识就是力量');
  assert.equal(normalizeForMatch('**重点**内容'), '重点内容');
  assert.equal(normalizeForMatch('> - [链接](https://x.y) 文本'), '链接 文本');
  assert.equal(normalizeForMatch('等等……还有。。。'), '等等…还有…');
  assert.equal(normalizeForMatch('第 1 章'), '第 1 章');
  assert.equal(normalizeForMatch('第１章'), '第1章');
  assert.equal(normalizeForMatch('`code` &#x27;x&#x27;'), 'code &#x27;x&#x27;');
});

test('validateCitations: 容忍 Markdown 粗体/引号/全半角/空白差异的 quote（原文在范围内）', () => {
  const src = { id: 'FN', path: '/kb/风格.md', name: '风格.md', text: ['## 摘录', '', '他说：“知识就是力量，实践出真知。”', '', '- **第一条**：先做验证，再下结论。'].join('\n') };
  const raw = [
    { ref: 1, fileId: 'FN', startLine: 3, endLine: 3, quote: '他说:"知识就是力量, 实践出真知."' },
    { ref: 2, fileId: 'FN', startLine: 5, endLine: 5, quote: '第一条：先做验证，再下结论。' },
  ];
  const r = validateCitations('引文[1]；条目[2]。', raw, [src]);
  assert.equal(r.citations.length, 2);
  assert.deepEqual(r.citations.map((c) => c.startLine), [3, 5]);
  assert.equal(r.dropped.length, 0);
  assert.equal(r.content, '引文[1]；条目[2]。');
});

test('validateCitations: 省略号 quote（…… / ...）按有序片段匹配原文', () => {
  const r1 = validateCitations('见[1]。', [
    { ref: 1, fileId: 'F1', startLine: 4, endLine: 4, quote: '本周完成接口联调……共修复 12 个缺陷。' },
  ], files);
  assert.equal(r1.citations.length, 1);
  const r2 = validateCitations('见[1]。', [
    { ref: 1, fileId: 'F1', startLine: 4, endLine: 4, quote: '本周完成接口联调...共修复 12 个缺陷' },
  ], files);
  assert.equal(r2.citations.length, 1);
  // 片段顺序颠倒 → 不匹配
  const r3 = validateCitations('见[1]。', [
    { ref: 1, fileId: 'F1', startLine: 4, endLine: 4, quote: '共修复 12 个缺陷……本周完成接口联调' },
  ], files);
  assert.equal(r3.citations.length, 0);
  // 省略号两侧有一侧不存在 → 不匹配
  const r4 = validateCitations('见[1]。', [
    { ref: 1, fileId: 'F1', startLine: 4, endLine: 4, quote: '本周完成接口联调……共修复 20 个缺陷。' },
  ], files);
  assert.equal(r4.citations.length, 0);
});

test('validateCitations: 仅空白/换行差异（跨行拼接）可以匹配', () => {
  const r = validateCitations('见[1]。', [
    { ref: 1, fileId: 'F1', startLine: 3, endLine: 4, quote: '项目负责人：张三。本周完成接口联调，共修复 12 个缺陷。' },
  ], files);
  assert.equal(r.citations.length, 1);
  assert.deepEqual([r.citations[0].startLine, r.citations[0].endLine], [3, 4]);
});

/* -------------------------- quote 缺失 / 行号无效 -------------------------- */

test('validateCitations: quote 缺失但行号有效 → 从范围原文截取', () => {
  const r = validateCitations('负责人与进展[1]。', [
    { ref: 1, fileId: 'F1', startLine: 3, endLine: 4 },
    { ref: 2, fileId: 'F1', startLine: 5, endLine: 5, quote: '' },
  ], files);
  assert.equal(r.citations.length, 2);
  assert.equal(r.citations[0].quote, '项目负责人：张三。\n本周完成接口联调，共修复 12 个缺陷。');
  assert.equal(r.citations[1].quote, '上线时间定为 2024-06-01。');
});

test('validateCitations: quote 缺失且行号无效 → 丢弃', () => {
  const r = validateCitations('见[1]。', [
    { ref: 1, fileId: 'F1', startLine: 999, endLine: 999 },
    { ref: 2, fileId: 'F1', startLine: 0, endLine: 0, quote: '   ' },
  ], files);
  assert.equal(r.citations.length, 0);
  assert.equal(r.dropped.length, 2);
  assert.match(r.dropped[0].reason, /缺少 quote/);
  assert.equal(r.content, '见。');
});

test('validateCitations: 空白行的 quote 缺失无法截取 → 丢弃', () => {
  const r = validateCitations('见[1]。', [{ ref: 1, fileId: 'F1', startLine: 2, endLine: 2 }], files);
  assert.equal(r.citations.length, 0);
  assert.equal(r.dropped.length, 1);
});

/* ------------------------------ 重编号 / 重复 ------------------------------ */

test('validateCitations: 按旧 ref 排序重编号，正文标记同步映射', () => {
  // 模型用 2/5/9 作为编号，9 无效；有效引用按旧编号排序 → 2→1、5→2
  const content = 'A[5]；B[2]；C[9]；D[5]。';
  const raw = [
    { ref: 5, fileId: 'F1', startLine: 6, endLine: 6, quote: '风险：测试环境不稳定。' },
    { ref: 2, fileId: 'F1', startLine: 3, endLine: 3, quote: '项目负责人：张三。' },
    { ref: 9, fileId: 'F1', startLine: 7, endLine: 7, quote: '不存在的内容' },
  ];
  const r = validateCitations(content, raw, files);
  assert.deepEqual(r.citations.map((c) => [c.ref, c.startLine]), [[1, 3], [2, 6]]);
  assert.equal(r.content, 'A[2]；B[1]；C；D[2]。');
  assert.deepEqual(r.remapped, [
    { from: 2, to: 1 },
    { from: 5, to: 2 },
  ]);
  assert.equal(r.dropped.length, 1);
  assert.equal(r.dropped[0].ref, 9);
});

test('validateCitations: ref 缺省时按数组顺序补编号', () => {
  const raw = [
    { fileId: 'F1', startLine: 3, endLine: 3, quote: '项目负责人：张三。' },
    { fileId: 'F1', startLine: 4, endLine: 4, quote: '本周完成接口联调，共修复 12 个缺陷。' },
  ];
  const r = validateCitations('A[1] B[2]', raw, files);
  assert.deepEqual(r.citations.map((c) => c.ref), [1, 2]);
  assert.equal(r.content, 'A[1] B[2]');
});

test('validateCitations: 完全重复的引用（同文件/同范围/同 quote）合并为一个 ref', () => {
  const content = 'A[1]；B[2]；C[3]。';
  const raw = [
    { ref: 1, fileId: 'F1', startLine: 3, endLine: 3, quote: '项目负责人：张三。' },
    { ref: 2, fileId: 'F1', startLine: 3, endLine: 3, quote: '项目负责人：张三。' },
    { ref: 3, fileId: 'F1', startLine: 3, endLine: 3, quote: '**项目负责人：** 张三。' }, // 归一化后同一条
  ];
  const r = validateCitations(content, raw, files);
  assert.equal(r.citations.length, 1);
  assert.equal(r.citations[0].ref, 1);
  assert.equal(r.content, 'A[1]；B[1]；C[1]。');
  assert.equal(r.dropped.length, 0);
  assert.equal(r.warnings.length, 0);
});

test('validateCitations: 同一行范围但不同 quote → 保留为不同引用', () => {
  const raw = [
    { ref: 1, fileId: 'F1', startLine: 4, endLine: 4, quote: '本周完成接口联调' },
    { ref: 2, fileId: 'F1', startLine: 4, endLine: 4, quote: '共修复 12 个缺陷' },
  ];
  const r = validateCitations('A[1] B[2]', raw, files);
  assert.equal(r.citations.length, 2);
  assert.deepEqual(r.citations.map((c) => c.quote), ['本周完成接口联调', '共修复 12 个缺陷']);
});

test('validateCitations: 重复的旧 ref 指向不同引用 → 正文标记仅指向第一条，其余保留并 warning', () => {
  const raw = [
    { ref: 1, fileId: 'F1', startLine: 3, endLine: 3, quote: '项目负责人：张三。' },
    { ref: 1, fileId: 'F1', startLine: 4, endLine: 4, quote: '本周完成接口联调，共修复 12 个缺陷。' },
  ];
  const r = validateCitations('X[1]', raw, files);
  assert.equal(r.citations.length, 2);
  assert.deepEqual(r.citations.map((c) => [c.ref, c.startLine]), [[1, 3], [2, 4]]);
  assert.equal(r.content, 'X[1]');
  assert.ok(r.warnings.some((w) => w.includes('重复的引用编号 [1]')));
});

/* --------------------------- 代码段 / 文末参考清单 --------------------------- */

test('validateCitations: 跳过围栏代码与行内代码中的 [n]，只改正文标记', () => {
  const content = '真实引用[3]\n\n```js\nconst a = arr[1];\nconst b = arr[2];\n```\n\n行内 `arr[2]` 不处理。';
  const raw = [{ ref: 3, fileId: 'F1', startLine: 3, endLine: 3, quote: '项目负责人：张三。' }];
  const r = validateCitations(content, raw, files);
  assert.equal(r.citations.length, 1);
  assert.equal(r.content, '真实引用[1]\n\n```js\nconst a = arr[1];\nconst b = arr[2];\n```\n\n行内 `arr[2]` 不处理。');
  // 没有代码标记被当作“无效引用”而报警
  assert.ok(!r.warnings.some((w) => w.includes('引用标记 [1]') || w.includes('引用标记 [2]')));
});

test('validateCitations: 不重复处理文末已有参考来源清单里的 [n]', () => {
  const tail = '---\n\n## 参考来源\n\n[1] `/kb/旧路径.md` 第 1 行\n> 旧清单原文，不应被改写或校验\n';
  const content = `正文 A[2]，B[7]。\n\n${tail}`;
  const raw = [
    { ref: 2, fileId: 'F1', startLine: 3, endLine: 3, quote: '项目负责人：张三。' },
  ];
  const r = validateCitations(content, raw, files);
  assert.equal(r.citations.length, 1);
  assert.equal(r.content, `正文 A[1]，B。\n\n${tail}`);
  // 只提示正文里的 [7]，不提示清单里的 [1]
  assert.ok(r.warnings.some((w) => w.includes('标记 [7]')));
  assert.ok(!r.warnings.some((w) => w.includes('标记 [1]')));
});

test('validateCitations: 文末参考清单保护 + 幂等（对已 append 的结果再次校验不变）', () => {
  const files2 = [fileA, fileB];
  const first = validateCitations('周报[1]，纪要[2]，无效[9]。', [
    { ref: 1, fileId: 'F1', startLine: 5, endLine: 5, quote: '上线时间定为 2024-06-01。' },
    { ref: 2, fileId: 'F2', startLine: 2, endLine: 2, quote: '会议决定：上线时间定为 2024-06-15。' },
    { ref: 9, fileId: 'F9', startLine: 1, endLine: 1, quote: '无' },
  ], files2);
  const withRefs = appendReferenceSection(first.content, first.citations);
  const second = validateCitations(withRefs, first.citations, files2);
  assert.equal(second.content, withRefs);
  assert.deepEqual(second.citations, first.citations);
  assert.equal(second.dropped.length, 0);
  assert.equal(second.warnings.length, 0);
  // 只应有一份参考来源
  assert.equal((withRefs.match(/## 参考来源/g) || []).length, 1);
});

/* ------------------------------ appendReferenceSection ------------------------------ */

test('appendReferenceSection: 无引用 / 空数组 / 非法项 → 原样返回', () => {
  const content = '正文[1]。';
  assert.equal(appendReferenceSection(content, []), content);
  assert.equal(appendReferenceSection(content, null), content);
  assert.equal(appendReferenceSection(content, undefined), content);
  assert.equal(appendReferenceSection(content, [{ ref: 1 }]), content);
  assert.equal(buildReferenceSection([]), '');
  assert.equal(buildReferenceSection(null), '');
});

test('appendReferenceSection: 追加可读 Markdown 参考来源（路径、行号、原文、说明）', () => {
  const warnings = [];
  const valid = validateCitations('见[1]与[2]。', [
    { ref: 1, fileId: 'F1', startLine: 3, endLine: 4, quote: '项目负责人：张三。\n本周完成接口联调，共修复 12 个缺陷。', note: '负责人与进展' },
    { ref: 2, fileId: 'F2', startLine: 4, endLine: 4, quote: '预算总额 80 万元。' },
    { ref: 3, fileId: 'F9', startLine: 1, endLine: 1, quote: '无效' },
  ], files);
  warnings.push(...valid.warnings);
  const content = appendReferenceSection(valid.content, valid.citations);
  assert.equal(warnings.some((w) => w.includes('[3] 已丢弃')), true);
  assert.ok(content.startsWith('见[1]与[2]。'), '只追加，不改写正文');
  assert.ok(content.includes('## 参考来源'));
  assert.ok(content.includes('[1] `/kb/项目周报-2024W20.md` 第 3–4 行（说明：负责人与进展）'));
  assert.ok(content.includes('> 项目负责人：张三。\n> 本周完成接口联调，共修复 12 个缺陷。'));
  assert.ok(content.includes('[2] `/kb/会议纪要-0531.md` 第 4 行'));
  assert.ok(content.includes('> 预算总额 80 万元。'));
  assert.ok(!content.includes('无效'));
  // 末尾是清单段落
  assert.ok(content.trimEnd().endsWith('> 预算总额 80 万元。'));
  // 正文里的 [1] 没有被重复处理成别的编号
  assert.equal((content.match(/^\[1\]/gm) || []).length, 1);
});

test('appendReferenceSection: 重复追加幂等；只追加不重编号正文', () => {
  const citations = [
    { ref: 1, fileId: 'F1', path: '/kb/项目周报-2024W20.md', startLine: 3, endLine: 3, quote: '项目负责人：张三。' },
    { ref: 2, fileId: 'F2', path: '/kb/会议纪要-0531.md', startLine: 4, endLine: 4, quote: '预算总额 80 万元。' },
  ];
  const once = appendReferenceSection('正文 [2] 与 [1]。', citations);
  assert.ok(once.includes('正文 [2] 与 [1]。'), 'append 不改写正文中的 [n]');
  const twice = appendReferenceSection(once, citations);
  assert.equal(twice, once);
});

test('appendReferenceSection: 空正文时只返回清单；quote 为空的非法项被忽略', () => {
  const section = appendReferenceSection('', [
    { ref: 1, fileId: 'F1', path: '/kb/a.md', startLine: 1, endLine: 1, quote: '甲' },
    { ref: 2, fileId: 'F1', path: '/kb/a.md', startLine: 2, endLine: 2 },
  ]);
  assert.ok(section.startsWith('---\n\n## 参考来源'));
  assert.ok(section.includes('[1] `/kb/a.md` 第 1 行'));
  assert.ok(!section.includes('[2]'));
  assert.equal(appendReferenceSection('', []), '');
});

test('splitTrailingReferenceSection: 可还原原文，且不误判正文中间的同名小节', () => {
  const withRefs = appendReferenceSection('## 正文\n\n内容[1]。', [
    { ref: 1, fileId: 'F1', path: '/kb/a.md', startLine: 1, endLine: 1, quote: '甲' },
  ]);
  const split = splitTrailingReferenceSection(withRefs);
  assert.equal(split.hadReferenceSection, true);
  assert.equal(split.body, '## 正文\n\n内容[1]。');
  assert.equal(split.body + split.tail, withRefs);

  const middle = '## 正文\n\n前文。\n\n## 参考来源\n\n这是正文里的一个普通小节。\n\n## 后续\n\n更多内容。';
  const s2 = splitTrailingReferenceSection(middle);
  assert.equal(s2.hadReferenceSection, false);
  assert.equal(s2.body, middle);
});

test('CATEGORIES 为固定五类', () => {
  assert.deepEqual(CATEGORIES.map((c) => c.id), ['projects', 'people', 'topics', 'events', 'notes']);
  assert.deepEqual(CATEGORIES.map((c) => c.label), ['项目', '人物', '主题', '事件', '笔记']);
  assert.ok(CATEGORIES.every((c) => typeof c.id === 'string' && typeof c.label === 'string'));
});

test('cleanCitations 是 validateCitations 的别名', () => {
  assert.equal(cleanCitations, validateCitations);
});

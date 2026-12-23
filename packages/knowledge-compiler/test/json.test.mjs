import test from 'node:test';
import assert from 'node:assert/strict';

import { parseJsonLoose, JsonParseError } from '../src/index.js';

test('parseJsonLoose: 纯 JSON 对象与数组', () => {
  assert.deepEqual(parseJsonLoose('{"a":1,"b":[1,2],"c":{"d":"x"}}'), { a: 1, b: [1, 2], c: { d: 'x' } });
  assert.deepEqual(parseJsonLoose('[{"a":1},{"a":2}]'), [{ a: 1 }, { a: 2 }]);
  assert.deepEqual(parseJsonLoose('  \n {"summary":"中文摘要"} \n '), { summary: '中文摘要' });
});

test('parseJsonLoose: 兼容 ```json 围栏（含前后解释文字）', () => {
  const text = '好的，以下是结果：\n\n```json\n{"title":"标题","tags":["a","b"]}\n```\n\n希望对你有帮助。';
  assert.deepEqual(parseJsonLoose(text), { title: '标题', tags: ['a', 'b'] });
});

test('parseJsonLoose: 兼容无语言标识围栏与 ~~~ 围栏', () => {
  assert.deepEqual(parseJsonLoose('```\n{"ok":true}\n```'), { ok: true });
  assert.deepEqual(parseJsonLoose('~~~json\n{"ok":true}\n~~~'), { ok: true });
});

test('parseJsonLoose: 前后解释文字中的花括号/数组不会干扰结果提取', () => {
  const text =
    '说明：参考 [1] 与 [2] 是正文标记，不是 JSON。示例 {不是合法json} 也不是。\n' +
    '最终答案：\n{"notes":"见 [1]","citations":[{"ref":1,"quote":"含 } 与 { 的原文"}]}\n' +
    '以上。若有疑问请忽略 {x}。';
  const parsed = parseJsonLoose(text);
  assert.equal(parsed.notes, '见 [1]');
  assert.equal(parsed.citations[0].quote, '含 } 与 { 的原文');
});

test('parseJsonLoose: 字符串内的引号转义与花括号不影响平衡扫描', () => {
  const text = '{"quote":"他说：\\"好的 {不是结构} [1]\\"","n":1}';
  assert.deepEqual(parseJsonLoose(text), { quote: '他说："好的 {不是结构} [1]"', n: 1 });
});

test('parseJsonLoose: 容忍尾随逗号与 BOM', () => {
  assert.deepEqual(parseJsonLoose('\uFEFF{"a":1,"b":[1,2,],}'), { a: 1, b: [1, 2] });
  assert.deepEqual(parseJsonLoose('{"a":1,}'), { a: 1 });
});

test('parseJsonLoose: 不会把正文里的 [1] 标记当作 JSON 结果', () => {
  const text = '模型只写了正文：这是结论[1]，这是依据[2]。';
  assert.throws(() => parseJsonLoose(text), (err) => err instanceof JsonParseError && err.code === 'E_JSON_PARSE');
});

test('parseJsonLoose: 非对象/非对象数组结果不误取', () => {
  // 数组结果中若混入纯数字（如正文里的 [1]），整体不是「对象数组」，不应被当作最终 JSON。
  assert.throws(() => parseJsonLoose('这里是正文 [1] [2] [3]'), JsonParseError);
  // 显式代码围栏里的数组按原样返回（由调用方做结构校验，不合法会被重试）。
  assert.deepEqual(parseJsonLoose('```json\n[1, 2, 3]\n```'), [1, 2, 3]);
  // 正文里散落的对象数组才是合法候选。
  assert.deepEqual(parseJsonLoose('结果如下：[{"a":1},{"b":2}] 以上。'), [{ a: 1 }, { b: 2 }]);
});

test('parseJsonLoose: 截断/非法 JSON 抛出 JsonParseError', () => {
  assert.throws(() => parseJsonLoose(''), JsonParseError);
  assert.throws(() => parseJsonLoose(null), JsonParseError);
  assert.throws(() => parseJsonLoose(undefined), JsonParseError);
  assert.throws(() => parseJsonLoose('{"summary":"未闭合"'), (err) => err instanceof JsonParseError);
  assert.throws(() => parseJsonLoose('not json at all'), (err) => err instanceof JsonParseError);
  assert.throws(() => parseJsonLoose('{"a":1 后面没有闭合，且没有围栏'), (err) => err instanceof JsonParseError);
});

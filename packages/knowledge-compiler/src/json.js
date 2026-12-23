/**
 * 宽松 JSON 解析：从模型返回中提取 JSON 值。
 *
 * 设计原则：
 *  - 不做 eval，不做危险的字符串替换；只尝试 `JSON.parse` 与有限的容错修复（尾逗号、代码围栏、前后解释文字）。
 *  - 绝不把「看起来像 JSON 的片段」当作成功：所有候选都必须真正通过 JSON.parse。
 *  - 顶层优先返回对象；若没有合法对象，则返回「元素为对象的数组」（兼容模型直接输出数组）。
 *    这样可以避免把正文里的 `[1]` 之类的引用标记误判为 JSON 数组。
 */

export class JsonParseError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'JsonParseError';
    this.code = 'E_JSON_PARSE';
    if (details.snippet) this.snippet = details.snippet;
  }
}

/** 去掉 BOM 与零宽字符，统一换行；不改动正文内容。 */
function cleanInput(text) {
  return String(text ?? '')
    .replace(/^\uFEFF/, '')
    .replace(/[\u200B-\u200D\u2060]/g, '')
    .replace(/\r\n?/g, '\n');
}

/**
 * 去掉字符串外的尾逗号（`{"a": 1,}` / `[1, 2,]`），字符串内部原样保留。
 * 这是唯一会修改候选文本的修复；只在直接解析失败后尝试。
 */
function stripTrailingCommas(text) {
  let out = '';
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      out += ch;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === ',') {
      let j = i + 1;
      while (j < text.length && /\s/.test(text[j])) j++;
      if (text[j] === '}' || text[j] === ']') continue; // 丢弃尾逗号，保留其后的空白
    }
    out += ch;
  }
  return out;
}

/** 尝试解析一个候选字符串；返回 {found, value}。 */
function parseCandidate(candidate) {
  const text = String(candidate ?? '').trim();
  if (!text) return { found: false };
  try {
    return { found: true, value: JSON.parse(text) };
  } catch {
    /* 尝试修复尾逗号 */
  }
  const repaired = stripTrailingCommas(text);
  if (repaired !== text) {
    try {
      return { found: true, value: JSON.parse(repaired) };
    } catch {
      /* ignore */
    }
  }
  return { found: false };
}

/**
 * 从 start 位置的 `{` 或 `[` 开始，找到配对的结束位置（字符串、转义、嵌套均正确处理）。
 * 找不到配对时返回 -1。
 */
function balancedEndAt(text, start) {
  const stack = [];
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === '{' || ch === '[') {
      stack.push(ch === '{' ? '}' : ']');
    } else if (ch === '}' || ch === ']') {
      if (stack.pop() !== ch) return -1;
      if (stack.length === 0) return i;
    }
  }
  return -1;
}

/**
 * 在文本中寻找所有「自平衡」的 JSON 值：
 *  - 对象：取最长的合法对象（通常就是模型想要输出的载荷）；
 *  - 数组：仅接受「元素全部是非空对象」的数组，避免把 `[1]` / `[2]` 引用标记当成结果。
 * 合法外层值内部不再重复扫描（内层只是载荷的子结构）。
 */
function findBalancedValue(text) {
  const objects = [];
  const objectArrays = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch !== '{' && ch !== '[') continue;
    const end = balancedEndAt(text, i);
    if (end < 0) continue;
    const raw = text.slice(i, end + 1);
    const parsed = parseCandidate(raw);
    if (!parsed.found) continue;
    const { value } = parsed;
    if (Array.isArray(value)) {
      if (value.length > 0 && value.every((item) => item && typeof item === 'object' && !Array.isArray(item))) {
        objectArrays.push({ raw, value });
      }
    } else if (value && typeof value === 'object') {
      objects.push({ raw, value });
    }
    i = end; // 已解析的合法值内部不再扫描
  }
  const pickLongest = (list) => list.reduce((best, cur) => (!best || cur.raw.length > best.raw.length ? cur : best), null);
  const obj = pickLongest(objects);
  if (obj) return { found: true, value: obj.value };
  const arr = pickLongest(objectArrays);
  if (arr) return { found: true, value: arr.value };
  return { found: false };
}

/**
 * 从模型返回文本中提取 JSON。
 *
 * 依次尝试：
 *  1. 整段文本直接解析（含尾逗号修复）；
 *  2. Markdown 代码围栏（```json / ``` / ~~~）内的内容（内部也允许前后有解释文字）；
 *  3. 正文中自平衡的 `{...}`（优先最长合法对象）或 `[{...}]`（仅对象数组）。
 *
 * @param {string} text
 * @returns {any} 解析出的 JSON 值
 * @throws {JsonParseError} 找不到任何合法 JSON 时抛出（code='E_JSON_PARSE'）
 */
export function parseJsonLoose(text) {
  if (typeof text !== 'string') {
    throw new JsonParseError('模型返回的不是文本，无法解析 JSON');
  }
  const cleaned = cleanInput(text).trim();
  if (!cleaned) throw new JsonParseError('模型返回为空，无法解析 JSON');

  // 1) 直接解析
  const direct = parseCandidate(cleaned);
  if (direct.found) return direct.value;

  // 2) 代码围栏（``` 与 ~~~；语言标记可选）
  for (const fenceRe of [/```[^\n`]*\n([\s\S]*?)```/g, /~~~[^\n~]*\n([\s\S]*?)~~~/g]) {
    for (const m of cleaned.matchAll(fenceRe)) {
      const inner = m[1];
      if (!inner || !inner.trim()) continue;
      const directInner = parseCandidate(inner);
      if (directInner.found) return directInner.value;
      const nestedInner = findBalancedValue(inner);
      if (nestedInner.found) return nestedInner.value;
    }
  }

  // 3) 正文里自平衡的 JSON（前后可有解释文字）
  const balanced = findBalancedValue(cleaned);
  if (balanced.found) return balanced.value;

  // 全部失败：给出错误与上下文片段（便于排错/重试提示，不泄漏整段内容）
  const snippet = cleaned.length > 200 ? `${cleaned.slice(0, 200)}…` : cleaned;
  throw new JsonParseError('未能在模型返回中找到合法的 JSON 对象', { snippet });
}

export default parseJsonLoose;

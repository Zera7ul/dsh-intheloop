/**
 * 知无不言 · 知识编译模块（knowledge-compiler）
 *
 * 纯 Node 逻辑：不 import DSH / Cordis，不读 ctx；模型调用通过注入的
 *   llm = { complete({ system, prompt, maxTokens, temperature, signal, purpose }) => Promise<string> }
 * 完成，便于 Host 适配与单测 mock。
 *
 * 公共 API（详见 CONTRACT.md 与 README）：
 *   summarizeFile(input, llm, opts)
 *   classifyFile(input, llm, opts)
 *   extractNotes(input, llm, opts)
 *   composeCompile(input, llm, opts)
 *   composeRelations(input, llm, opts)
 *   findConflicts(input, llm, opts)
 *   validateCitations(content, rawCitations, files)
 *   appendReferenceSection(content, citations)
 *   parseJsonLoose(text)
 *   CATEGORIES
 *
 * 证据安全：所有模型给出的 citations 一律经过 validateCitations；无效引用被丢弃并产生 warning，
 * 正文中的无效 [n] 标记被移除；正文与返回的 citations 重新连续编号并一一对应。
 * 「参考来源」清单一律由系统在正文校验之后追加，绝不把其中的 [n] 当作正文标记重复处理。
 */

import { parseJsonLoose, JsonParseError } from './json.js';
import {
  validateCitations,
  cleanCitations,
  appendReferenceSection,
  buildReferenceSection,
  splitTrailingReferenceSection,
  normalizeForMatch,
  getFileText,
  splitLines,
  toPositiveInt,
} from './citations.js';
import { CATEGORIES, CATEGORY_IDS, categoryLabel } from './constants.js';
import {
  summarizeRequest,
  classifyRequest,
  extractNotesRequest,
  composeRequest,
  conflictsRequest,
  DEFAULT_MAX_PER_FILE_CHARS,
} from './prompts.js';

export {
  CATEGORIES,
  CATEGORY_IDS,
  validateCitations,
  cleanCitations,
  appendReferenceSection,
  buildReferenceSection,
  splitTrailingReferenceSection,
  normalizeForMatch,
  parseJsonLoose,
  getFileText,
  splitLines,
  toPositiveInt,
  DEFAULT_MAX_PER_FILE_CHARS,
};

/** 编译模块统一错误类型（带 code，便于 Host / JobManager 区分失败类型）。 */
export class CompilerError extends Error {
  /**
   * @param {string} message 中文错误信息（可直接展示）
   * @param {string} [code] E_INPUT | E_NO_LLM | E_LLM_CALL | E_MODEL_OUTPUT | E_EMPTY_NOTES | ...
   * @param {object} [extra] 附加信息（如 raw/problem/cause）
   */
  constructor(message, code = 'E_COMPILER', extra = {}) {
    super(message);
    this.name = 'CompilerError';
    this.code = code;
    for (const [k, v] of Object.entries(extra)) {
      if (v !== undefined) this[k] = v;
    }
  }
}

/* ------------------------------------------------------------------ */
/* 常量与字段裁剪工具                                                   */
/* ------------------------------------------------------------------ */

const TITLE_MAX_CHARS = 60;
const SUMMARY_MAX_CHARS = 420;
const TAG_MAX_COUNT = 8;
const TAG_MAX_LEN = 24;
const REASON_MAX_CHARS = 240;
const MAX_WARNINGS = 30;
const MAX_OPEN_QUESTIONS = 6;

function asPlainObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
}

function dedupeStrings(list) {
  const out = [];
  const seen = new Set();
  for (const item of list) {
    if (typeof item !== 'string') continue;
    const s = item.trim();
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  return out;
}

/**
 * 规范化字符串数组（warnings / keyPoints / openQuestions）。
 * 非字符串项忽略；空白清理；去重；限长；限数量。
 */
function normalizeList(value, { max = 10, maxLen = 300 } = {}) {
  let arr = [];
  if (Array.isArray(value)) arr = value;
  else if (typeof value === 'string' && value.trim()) arr = [value];
  const out = [];
  const seen = new Set();
  for (const item of arr) {
    if (typeof item !== 'string') continue;
    let s = item.replace(/\s+/g, ' ').trim();
    if (!s) continue;
    if (s.length > maxLen) s = `${s.slice(0, maxLen).trimEnd()}…`;
    if (seen.has(s)) continue;
    seen.add(s);
    out.push(s);
    if (out.length >= max) break;
  }
  return out;
}

/** 单行短文本（摘要、reason 等）：折叠空白、限长。非字符串返回 ''。 */
function cleanSentence(value, max = 400) {
  if (typeof value !== 'string') return '';
  let s = value.replace(/\s+/g, ' ').trim();
  if (!s) return '';
  if (s.length > max) s = `${s.slice(0, max).trimEnd()}…`;
  return s;
}

/**
 * 标签裁剪：去 # 前缀、去空白、去重（大小写不敏感）、单标签限长、最多 8 个。
 * @returns {string[]}
 */
function normalizeTags(value, warnings) {
  let arr = [];
  if (Array.isArray(value)) arr = value;
  else if (typeof value === 'string') arr = value.split(/[，,、;；\n]+/);
  const out = [];
  const seen = new Set();
  let overflow = false;
  let truncated = false;
  for (const item of arr) {
    if (typeof item !== 'string') continue;
    let tag = item.replace(/\s+/g, ' ').trim().replace(/^#+/, '').trim();
    if (!tag) continue;
    if (tag.length > TAG_MAX_LEN) {
      tag = tag.slice(0, TAG_MAX_LEN).trimEnd();
      truncated = true;
    }
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    if (out.length >= TAG_MAX_COUNT) {
      overflow = true;
      continue;
    }
    out.push(tag);
  }
  if (overflow && Array.isArray(warnings)) warnings.push(`标签超过 ${TAG_MAX_COUNT} 个，已保留去重后的前 ${TAG_MAX_COUNT} 个。`);
  if (truncated && Array.isArray(warnings)) warnings.push(`部分标签过长，已截断到 ${TAG_MAX_LEN} 个字符以内。`);
  return out;
}

/**
 * 置信度：接受 0–1 的数字；>=10 且 <=100 的整数视为百分数自动除以 100；
 * 其它越界值（如 2、150）钳制到 0–1。非数字返回 null。
 */
function normalizeConfidence(value) {
  let n;
  if (typeof value === 'number') n = value;
  else if (typeof value === 'string' && value.trim() !== '') n = Number(value);
  else return null;
  if (!Number.isFinite(n)) return null;
  if (n > 1 && n >= 10 && n <= 100) n /= 100;
  if (n < 0) n = 0;
  if (n > 1) n = 1;
  return Math.round(n * 100) / 100;
}

/** 标题自动编号前缀（模型常加的「一、」「1.」「专题一：」等），循环剥离。 */
const TITLE_PREFIX_PATTERNS = [
  /^#{1,6}\s+/,
  /^第\s*[零一二三四五六七八九十百千0-9]+\s*(?:部分|章节|篇|讲|章|节|课|单元)\s*[：:、.\-—–]?\s*/u,
  /^[（(]\s*[零一二三四五六七八九十0-9]+\s*[）)]\s*[、.．:：]?\s*/u,
  /^[零一二三四五六七八九十百]+\s*[、.．]\s*/u,
  /^\d{1,3}\s*[、．]\s*/u,
  /^\d{1,3}\.\s+/,
  /^\d{1,3}\.(?=[\u4e00-\u9fff])/u,
  /^\d{1,3}[)）]\s*/u,
  /^专题\s*[零一二三四五六七八九十百0-9]+\s*[：:、.\-—–]?\s*/u,
  /^(?:part|chapter|topic)\s*\d+\s*[：:.\-]?\s*/i,
];

/**
 * 清洗标题：去 Markdown 标题井号/首尾强调、剥自动编号、剥离首尾空白、限长；
 * 空标题回退 fallback。不会给标题添加任何编号。
 */
function normalizeTitle(value, fallback = '', warnings) {
  let s = typeof value === 'string' ? value : '';
  s = s.replace(/\r?\n/g, ' ').replace(/\s+/g, ' ').trim();
  s = s.replace(/^#+\s*/, '').trim();
  s = s.replace(/^\*\*(.+)\*\*$/u, '$1').trim();
  let guard = 0;
  let prev;
  do {
    prev = s;
    for (const re of TITLE_PREFIX_PATTERNS) s = s.replace(re, '').trim();
    guard++;
  } while (s !== prev && guard < 6 && s.length > 0);
  s = s.replace(/[：:]\s*$/, '').trim();
  if (s.length > TITLE_MAX_CHARS) s = `${s.slice(0, TITLE_MAX_CHARS).trimEnd()}…`;
  if (!s) {
    const fb = typeof fallback === 'string' ? fallback.trim() : '';
    return fb || '未命名专题';
  }
  return s;
}

/** 从正文粗提取一段摘要（模型未给 summary 时的兜底，不参与引用）。 */
function deriveSummaryFromBody(body) {
  const plain = String(body ?? '')
    .replace(/\[(\d{1,3})\]/g, '')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/[*_`>#]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!plain) return '';
  return plain.length > 180 ? `${plain.slice(0, 180).trimEnd()}…` : plain;
}

/* ------------------------------------------------------------------ */
/* 模型调用：JSON 解析 + 结构校验，失败重试 1 次                         */
/* ------------------------------------------------------------------ */

function abortError() {
  const err = new Error('任务已取消');
  err.name = 'AbortError';
  err.code = 'ABORT_ERR';
  return err;
}

function isAbortError(err) {
  return (
    !!err &&
    (err.name === 'AbortError' ||
      err.code === 'ABORT_ERR' ||
      err.code === 'ERR_CANCELED' ||
      err.code === 'ABORTED')
  );
}

/** llm.complete 的返回值容错：契约是 string；兼容 {text}/{content} 包装。 */
function coerceModelText(result) {
  if (typeof result === 'string') return result;
  if (result && typeof result === 'object') {
    if (typeof result.text === 'string') return result.text;
    if (typeof result.content === 'string') return result.content;
    if (Array.isArray(result.content)) {
      return result.content
        .map((p) => (typeof p === 'string' ? p : p && typeof p.text === 'string' ? p.text : ''))
        .join('');
    }
  }
  return '';
}

/**
 * 调用注入的 llm.complete 获取 JSON，并做解析 + 字段结构校验。
 * 解析失败或结构校验失败时，用同一次 llm.complete 重试 1 次（在 prompt 末尾附加格式纠正提示）。
 *  - 取消（signal.aborted / AbortError）：立即抛出，不重试；
 *  - 模型调用异常：包装为 CompilerError('E_LLM_CALL')，不重试；
 *  - 两次输出都不合格：抛 CompilerError('E_MODEL_OUTPUT')，附 lastRaw 片段。
 *
 * @template T
 * @param {{llm:object,system:string,prompt:string,maxTokens:number,temperature:number,purpose:string,signal?:AbortSignal,taskLabel:string,validate:(parsed:any)=>T}} args
 * @returns {Promise<T>}
 */
async function completeJson({ llm, system, prompt, maxTokens, temperature, purpose, signal, taskLabel, validate }) {
  const label = taskLabel || '模型调用';
  if (!llm || typeof llm.complete !== 'function') {
    throw new CompilerError(`${label}失败：未提供可用的模型调用接口（llm.complete）。`, 'E_NO_LLM');
  }
  let lastProblem = '未知错误';
  let lastRaw = '';
  for (let attempt = 1; attempt <= 2; attempt++) {
    if (signal?.aborted) throw abortError();
    const attemptPrompt =
      attempt === 1
        ? prompt
        : `${prompt}\n\n【格式纠正】你的上一次回复无法按要求使用（${lastProblem}）。请重新输出：只输出一个合法的 JSON 对象，不要 Markdown 代码围栏，不要任何解释、前后缀、注释或尾逗号，并确保字段类型与上述结构完全一致。`;
    let rawResult;
    try {
      rawResult = await llm.complete({
        system,
        prompt: attemptPrompt,
        maxTokens,
        temperature,
        signal,
        purpose,
      });
    } catch (err) {
      if (isAbortError(err) || signal?.aborted) throw err;
      throw new CompilerError(`${label}失败：模型调用出错：${err?.message || String(err)}`, 'E_LLM_CALL', {
        cause: err,
      });
    }
    if (signal?.aborted) throw abortError();
    const text = coerceModelText(rawResult);
    if (!text.trim()) {
      lastProblem = '回复为空';
      lastRaw = '';
      continue;
    }
    let parsed;
    try {
      parsed = parseJsonLoose(text);
    } catch (err) {
      lastProblem = `JSON 解析失败（${err?.message || '格式不合法'}）`;
      lastRaw = text;
      continue;
    }
    try {
      const value = validate(parsed);
      return value;
    } catch (err) {
      lastProblem = `字段校验未通过（${err?.message || String(err)}）`;
      lastRaw = text;
    }
  }
  throw new CompilerError(`${label}失败：模型输出在重试 1 次后仍不符合要求（${lastProblem}）。`, 'E_MODEL_OUTPUT', {
    raw: lastRaw.slice(0, 1200),
    problem: lastProblem,
  });
}

/* ------------------------------------------------------------------ */
/* 输入规范化                                                          */
/* ------------------------------------------------------------------ */

function normalizeFileList(files) {
  if (!Array.isArray(files)) return [];
  const out = [];
  for (const f of files) {
    if (f && typeof f === 'object' && !Array.isArray(f)) out.push(f);
  }
  return out;
}

/** input.notes：数组（每项 {notes,citations}）或单个 note / 纯字符串，统一为数组。 */
function normalizeNotesInput(notes) {
  if (notes == null) return [];
  const arr = Array.isArray(notes) ? notes : [notes];
  const out = [];
  for (const item of arr) {
    if (!item) continue;
    if (typeof item === 'string') {
      if (item.trim()) out.push({ notes: item, citations: [] });
      continue;
    }
    if (typeof item === 'object' && !Array.isArray(item) && typeof item.notes === 'string' && item.notes.trim()) {
      out.push({ notes: item.notes, citations: Array.isArray(item.citations) ? item.citations : [] });
    }
  }
  return out;
}

/** 规范化现有页面（更新模式）。缺少正文时返回 null（调用方按新建处理并提示）。 */
function normalizeExistingPage(page) {
  if (!page || typeof page !== 'object' || Array.isArray(page)) return null;
  if (typeof page.content !== 'string' || !page.content.trim()) return null;
  return {
    slug: typeof page.slug === 'string' ? page.slug : '',
    title: typeof page.title === 'string' ? page.title : '',
    category: CATEGORY_IDS.includes(page.category) ? page.category : null,
    tags: normalizeTags(page.tags, []),
    summary: typeof page.summary === 'string' ? page.summary : '',
    content: page.content,
    version: page.version,
    citations: Array.isArray(page.citations) ? page.citations : undefined,
  };
}

function normalizePages(pages) {
  if (!Array.isArray(pages)) return [];
  return pages.filter((p) => p && typeof p === 'object' && !Array.isArray(p));
}

/** 分类标签（模型可能返回中文 label）→ 类别 id；非法返回 null。 */
function toCategoryId(value) {
  if (typeof value !== 'string') return null;
  const raw = value.trim().toLowerCase();
  if (CATEGORY_IDS.includes(raw)) return raw;
  const byLabel = CATEGORIES.find((c) => c.label === value.trim());
  return byLabel ? byLabel.id : null;
}

/** 汇总 warnings：字符串去重、限长、限量。 */
function finalizeWarnings(list) {
  return dedupeStrings(normalizeList(list, { max: MAX_WARNINGS * 2, maxLen: 500 })).slice(0, MAX_WARNINGS);
}

/* ------------------------------------------------------------------ */
/* 1. summarizeFile                                                    */
/* ------------------------------------------------------------------ */

/**
 * 为单个文件生成摘要、要点与标签。
 *
 * @param {{file:{id:string,path?:string,name?:string,ext?:string,text?:string,lineCount?:number,summary?:string},instructions?:string,maxChars?:number}} input
 * @param {{complete:Function}} llm
 * @param {{signal?:AbortSignal,maxTokens?:number,temperature?:number}} [opts]
 * @returns {Promise<{summary:string,keyPoints:string[],tags:string[],confidence:number,warnings:string[]}>}
 */
export async function summarizeFile(input, llm, opts = {}) {
  const file = input && input.file;
  if (!file || typeof file !== 'object' || Array.isArray(file)) {
    throw new CompilerError('summarizeFile 需要 input.file（来源文件对象）。', 'E_INPUT');
  }
  if (!getFileText(file).trim()) {
    return {
      summary: '',
      keyPoints: [],
      tags: [],
      confidence: 0,
      warnings: ['文件没有可用文本，未生成摘要。'],
    };
  }
  const req = summarizeRequest({ file, instructions: input.instructions, maxChars: input.maxChars });
  const result = await completeJson({
    llm,
    system: req.system,
    prompt: req.prompt,
    maxTokens: opts.maxTokens ?? 1400,
    temperature: opts.temperature ?? 0.2,
    purpose: 'summary',
    signal: opts.signal,
    taskLabel: '文件摘要',
    validate(parsed) {
      const obj = asPlainObject(parsed);
      if (!obj) throw new Error('顶层必须是 JSON 对象');
      if (typeof obj.summary !== 'string' || !obj.summary.trim()) throw new Error('summary 必须是非空字符串');
      return obj;
    },
  });

  const warnings = [...req.warnings, ...normalizeList(result.warnings, { max: 8, maxLen: 300 })];
  const summary = cleanSentence(result.summary, SUMMARY_MAX_CHARS);
  const keyPoints = normalizeList(result.keyPoints, { max: 8, maxLen: 200 });
  const tags = normalizeTags(result.tags, warnings);
  const confidence = normalizeConfidence(result.confidence);
  return {
    summary,
    keyPoints,
    tags,
    confidence: confidence != null ? confidence : 0.65,
    warnings: finalizeWarnings(warnings),
  };
}

/* ------------------------------------------------------------------ */
/* 2. classifyFile                                                     */
/* ------------------------------------------------------------------ */

/**
 * 为单个文件分类（五类之一）并给出标签与理由。
 *
 * @param {{file:object,instructions?:string}} input
 * @param {{complete:Function}} llm
 * @param {{signal?:AbortSignal,maxTokens?:number,temperature?:number}} [opts]
 * @returns {Promise<{category:'projects'|'people'|'topics'|'events'|'notes',tags:string[],confidence:number,reason:string,warnings:string[]}>}
 */
export async function classifyFile(input, llm, opts = {}) {
  const file = input && input.file;
  if (!file || typeof file !== 'object' || Array.isArray(file)) {
    throw new CompilerError('classifyFile 需要 input.file（来源文件对象）。', 'E_INPUT');
  }
  if (!getFileText(file).trim()) {
    return {
      category: 'notes',
      tags: [],
      confidence: 0,
      reason: '文件没有可用文本，无法判断类别，暂归入笔记。',
      warnings: ['文件没有可用文本，未调用模型分类。'],
    };
  }
  const req = classifyRequest({ file, instructions: input.instructions });
  const result = await completeJson({
    llm,
    system: req.system,
    prompt: req.prompt,
    maxTokens: opts.maxTokens ?? 700,
    temperature: opts.temperature ?? 0.1,
    purpose: 'classify',
    signal: opts.signal,
    taskLabel: '文件分类',
    validate(parsed) {
      const obj = asPlainObject(parsed);
      if (!obj) throw new Error('顶层必须是 JSON 对象');
      return obj;
    },
  });

  const warnings = [...req.warnings, ...normalizeList(result.warnings, { max: 8, maxLen: 300 })];
  let category = toCategoryId(result.category);
  let fellBack = false;
  if (!category) {
    fellBack = true;
    category = 'topics';
    const shown = typeof result.category === 'string' ? cleanSentence(result.category, 40) : '';
    warnings.push(
      shown
        ? `模型给出的分类「${shown}」不在允许范围，已回退为 topics。`
        : '模型未给出有效分类，已回退为 topics。',
    );
  }
  let confidence = normalizeConfidence(result.confidence);
  if (confidence == null) confidence = 0.6;
  if (fellBack) confidence = Math.min(confidence, 0.35);
  const tags = normalizeTags(result.tags, warnings);
  const reason = cleanSentence(result.reason, REASON_MAX_CHARS);
  return {
    category,
    tags,
    confidence,
    reason,
    warnings: finalizeWarnings(warnings),
  };
}

/* ------------------------------------------------------------------ */
/* 3. extractNotes                                                     */
/* ------------------------------------------------------------------ */

/**
 * 从一组文件提炼带原文引用的研究笔记（compile 任务的 map 阶段）。
 *
 * @param {{files:Array,instructions?:string,groupIndex?:number,totalGroups?:number,maxPerFileChars?:number,maxTotalChars?:number}} input
 * @param {{complete:Function}} llm
 * @param {{signal?:AbortSignal,maxTokens?:number,temperature?:number}} [opts]
 * @returns {Promise<{notes:string,citations:Array,warnings:string[]}>}
 */
export async function extractNotes(input, llm, opts = {}) {
  const files = normalizeFileList(input && input.files);
  if (!files.length) {
    return { notes: '', citations: [], warnings: ['没有提供可提炼的文件。'] };
  }
  if (!files.some((f) => getFileText(f).trim())) {
    return { notes: '', citations: [], warnings: ['提供的文件均没有可用文本，未生成研究笔记。'] };
  }
  const req = extractNotesRequest({
    files,
    instructions: input.instructions,
    groupIndex: input.groupIndex,
    totalGroups: input.totalGroups,
    maxPerFileChars: input.maxPerFileChars,
    maxTotalChars: input.maxTotalChars,
  });
  const result = await completeJson({
    llm,
    system: req.system,
    prompt: req.prompt,
    maxTokens: opts.maxTokens ?? 4096,
    temperature: opts.temperature ?? 0.2,
    purpose: 'notes',
    signal: opts.signal,
    taskLabel: '研究笔记提炼',
    validate(parsed) {
      const obj = asPlainObject(parsed);
      if (!obj) throw new Error('顶层必须是 JSON 对象');
      if (typeof obj.notes !== 'string' || !obj.notes.trim()) throw new Error('notes 必须是非空字符串');
      return obj;
    },
  });

  const warnings = [...req.warnings, ...normalizeList(result.warnings, { max: 8, maxLen: 300 })];
  let notes = result.notes.trim();
  // 模型若无视要求自行附带参考清单：剥离后再校验，避免把清单里的 [n] 当作正文标记。
  const stripped = splitTrailingReferenceSection(notes);
  if (stripped.hadReferenceSection) {
    notes = stripped.body.trim();
    warnings.push('已移除模型自行生成的「参考来源」清单；引用以 citations 为准。');
  }
  const rawCitations = Array.isArray(result.citations) ? result.citations : [];
  if (result.citations != null && !Array.isArray(result.citations)) {
    warnings.push('模型返回的 citations 不是数组，已忽略。');
  }
  const validated = validateCitations(notes, rawCitations, files);
  warnings.push(...validated.warnings);
  if (!validated.content.trim()) {
    throw new CompilerError('研究笔记在移除无效引用标记后为空，模型未产出可用内容。', 'E_EMPTY_NOTES');
  }
  if (!validated.citations.length) {
    warnings.push('本批研究笔记没有通过校验的引用，内容尚未被来源证实；后续整合时请只采纳能被来源支持的部分。');
  }
  return {
    notes: validated.content,
    citations: validated.citations,
    warnings: finalizeWarnings(warnings),
  };
}

/* ------------------------------------------------------------------ */
/* 4/5. composeCompile / composeRelations                              */
/* ------------------------------------------------------------------ */

/**
 * composeCompile / composeRelations 的共用实现。
 * @param {'compile'|'relate'} kind
 */
async function runCompose(kind, input, llm, opts = {}) {
  const isRelate = kind === 'relate';
  const safeInput = input && typeof input === 'object' ? input : {};
  const files = normalizeFileList(safeInput.files);
  const notes = isRelate ? [] : normalizeNotesInput(safeInput.notes);
  const warnings = [];

  if (!files.length && !notes.length) {
    throw new CompilerError(
      isRelate ? 'composeRelations 需要至少一个来源文件。' : 'composeCompile 需要至少一个来源文件或研究笔记。',
      'E_INPUT',
    );
  }

  let existingPage = null;
  if (!isRelate && safeInput.existingPage) {
    existingPage = normalizeExistingPage(safeInput.existingPage);
    if (!existingPage) warnings.push('existingPage 缺少可用正文，已按新建专题处理。');
  }
  const update = !!existingPage;

  const req = composeRequest({
    kind: isRelate ? 'relate' : 'compile',
    files,
    notes,
    instructions: safeInput.instructions,
    existingPage,
    targetSlug: typeof safeInput.targetSlug === 'string' ? safeInput.targetSlug : '',
    maxPerFileChars: safeInput.maxPerFileChars,
    maxTotalChars: safeInput.maxTotalChars,
  });
  warnings.push(...req.warnings);

  const result = await completeJson({
    llm,
    system: req.system,
    prompt: req.prompt,
    maxTokens: opts.maxTokens ?? (isRelate ? 5000 : 6144),
    temperature: opts.temperature ?? (isRelate ? 0.3 : 0.25),
    purpose: isRelate ? 'relate' : 'compile',
    signal: opts.signal,
    taskLabel: isRelate ? '关联发现' : update ? '页面更新' : '专题编译',
    validate(parsed) {
      const obj = asPlainObject(parsed);
      if (!obj) throw new Error('顶层必须是 JSON 对象');
      if (typeof obj.content !== 'string' || !obj.content.trim()) throw new Error('content 必须是非空字符串');
      return obj;
    },
  });

  warnings.push(...normalizeList(result.warnings, { max: 8, maxLen: 300 }));

  // ---- 标题 ----
  const fallbackTitle = update && existingPage.title ? existingPage.title : isRelate ? '关联发现' : '未命名专题';
  const title = normalizeTitle(result.title, fallbackTitle, warnings);

  // ---- 分类 ----
  const rawCategoryText = typeof result.category === 'string' ? result.category.trim() : '';
  const rawCategory = toCategoryId(rawCategoryText);
  let category;
  if (isRelate) {
    // 关联发现只允许 topics / notes；默认 topics
    if (rawCategory === 'topics' || rawCategory === 'notes') {
      category = rawCategory;
    } else {
      category = 'topics';
      if (rawCategoryText && rawCategoryText.toLowerCase() !== 'topics') {
        warnings.push(`关联发现的分类「${cleanSentence(rawCategoryText, 40)}」不在 topics/notes 范围，已回退为 topics。`);
      }
    }
  } else if (rawCategory) {
    category = rawCategory;
  } else if (!rawCategoryText && update && existingPage.category) {
    category = existingPage.category;
  } else {
    category = 'topics';
    warnings.push(
      rawCategoryText
        ? `模型给出的分类「${cleanSentence(rawCategoryText, 40)}」不在允许范围，已回退为 topics。`
        : '模型未给出分类，已默认采用 topics。',
    );
  }

  // ---- 标签 ----
  let tags = normalizeTags(result.tags, warnings);
  // 更新模式：模型漏给标签时沿用现有页面标签，避免无故丢失原有主题信息。
  if (!tags.length && update && existingPage.tags.length) {
    tags = existingPage.tags.slice(0, TAG_MAX_COUNT);
  }

  // ---- 正文：先剥离模型自带的参考清单，再校验引用，最后统一追加参考来源 ----
  let rawContent = result.content;
  const stripped = splitTrailingReferenceSection(rawContent);
  if (stripped.hadReferenceSection) {
    rawContent = stripped.body;
    warnings.push('已移除模型自行附带的「参考来源」清单，并按通过校验的引用重新生成。');
  }
  if (!rawContent.trim()) {
    throw new CompilerError('模型返回的正文在移除自带参考清单后为空，未产出可用页面。', 'E_MODEL_OUTPUT');
  }
  const rawCitations = Array.isArray(result.citations) ? result.citations : [];
  if (result.citations != null && !Array.isArray(result.citations)) {
    warnings.push('模型返回的 citations 不是数组，已忽略。');
  }
  const validated = validateCitations(rawContent, rawCitations, files);
  warnings.push(...validated.warnings);
  const citations = validated.citations;
  const body = validated.content;
  if (!body.trim()) {
    throw new CompilerError('模型返回的正文在移除无效引用标记后为空，未产出可用页面。', 'E_MODEL_OUTPUT');
  }
  // 正文未出现任何有效的 [n] 标记，但存在通过校验的引用：提示人工核对对应关系（引用仍列在文末）。
  const hasMarker = /\[\d{1,3}\]/.test(
    body
      .replace(/```[\s\S]*?```/g, '')
      .replace(/`[^`\n]*`/g, ''),
  );
  if (citations.length > 0 && !hasMarker) {
    warnings.push('正文未出现 [n] 引用标记；引用来源已统一列在文末，请人工核对对应关系。');
  }
  if (citations.length === 0) {
    warnings.push('本稿没有通过校验的引用，内容尚未被来源证实；请人工核对后再采纳。');
  }
  // 注意：appendReferenceSection 只追加；此时正文里的 [n] 已与 citations.ref 一一对应。
  let content = appendReferenceSection(body, citations);

  // ---- 摘要 ----
  let summary = cleanSentence(result.summary, SUMMARY_MAX_CHARS);
  if (!summary) {
    summary = deriveSummaryFromBody(body);
    if (summary) warnings.push('模型未提供摘要，已从正文开头截取。');
  }

  // ---- 置信度：未通过校验的引用会拉低上限（不冒充已证实） ----
  let confidence = normalizeConfidence(result.confidence);
  if (confidence == null) confidence = citations.length ? 0.65 : 0.35;
  if (!citations.length) confidence = Math.min(confidence, 0.35);
  confidence = Math.round(confidence * 100) / 100;

  const openQuestions = normalizeList(result.openQuestions, { max: MAX_OPEN_QUESTIONS, maxLen: 220 });

  return {
    title,
    category,
    tags,
    summary,
    content,
    citations,
    confidence,
    warnings: finalizeWarnings(warnings),
    openQuestions,
  };
}

/**
 * 跨文件编译 Wiki 页面草稿；传入 existingPage 时为更新建议（输出更新后的完整页面）。
 *
 * @param {{files:Array,notes?:Array<{notes:string,citations:Array}>,instructions?:string,existingPage?:object,targetSlug?:string}} input
 * @param {{complete:Function}} llm
 * @param {{signal?:AbortSignal,maxTokens?:number,temperature?:number}} [opts]
 * @returns {Promise<{title:string,category:string,tags:string[],summary:string,content:string,citations:Array,confidence:number,warnings:string[],openQuestions:string[]}>}
 */
export async function composeCompile(input, llm, opts = {}) {
  return runCompose('compile', input, llm, opts);
}

/**
 * 发现文件间有意义的关联，生成「关联发现」主题草稿（category 默认 topics）。
 *
 * @param {{files:Array,instructions?:string}} input
 * @param {{complete:Function}} llm
 * @param {{signal?:AbortSignal,maxTokens?:number,temperature?:number}} [opts]
 * @returns {Promise<{title:string,category:'topics'|'notes',tags:string[],summary:string,content:string,citations:Array,confidence:number,warnings:string[],openQuestions:string[]}>}
 */
export async function composeRelations(input, llm, opts = {}) {
  return runCompose('relate', input, llm, opts);
}

/* ------------------------------------------------------------------ */
/* 6. findConflicts                                                    */
/* ------------------------------------------------------------------ */

const SEVERITY_ALIASES = {
  high: 'high',
  medium: 'medium',
  moderate: 'medium',
  low: 'low',
  高: 'high',
  中: 'medium',
  低: 'low',
  严重: 'high',
  一般: 'medium',
  轻微: 'low',
  critical: 'high',
  major: 'high',
  minor: 'low',
};

/** 严重度规范化；未知/缺失回退 medium 并加 warning。 */
function normalizeSeverity(value, warnings) {
  const raw = typeof value === 'string' ? value.trim().toLowerCase() : '';
  const mapped = SEVERITY_ALIASES[raw];
  if (mapped) return mapped;
  if (raw) warnings.push(`模型给出的严重度「${cleanSentence(String(value), 20)}」无效，已按 medium 处理。`);
  else warnings.push('模型未给出严重度，已按 medium 处理。');
  return 'medium';
}

/**
 * targetSlug 仅保留能在给定现有页面中匹配到的 slug；支持模型误传页面标题（唯一匹配时修正）。
 * 无法匹配时置 null 并 warning。
 */
function normalizeTargetSlug(value, pages, warnings) {
  if (value == null) return null;
  if (typeof value !== 'string') {
    warnings.push('targetSlug 不是字符串，已置为 null。');
    return null;
  }
  const raw = value.trim();
  if (!raw || raw.toLowerCase() === 'null' || raw.toLowerCase() === 'none') return null;
  if (!pages.length) {
    warnings.push(`未提供现有 Wiki 页面，targetSlug「${cleanSentence(raw, 60)}」已置为 null。`);
    return null;
  }
  const bySlug = pages.find((p) => typeof p.slug === 'string' && p.slug === raw);
  if (bySlug) return bySlug.slug;
  const byTitle = pages.filter((p) => typeof p.title === 'string' && p.title.trim() === raw);
  if (byTitle.length === 1 && typeof byTitle[0].slug === 'string' && byTitle[0].slug) {
    warnings.push(`targetSlug 传入了页面标题「${cleanSentence(raw, 60)}」，已对应到页面 slug「${byTitle[0].slug}」。`);
    return byTitle[0].slug;
  }
  warnings.push(`targetSlug「${cleanSentence(raw, 60)}」未匹配到所给现有 Wiki 页面，已置为 null。`);
  return null;
}

/**
 * 批内对照来源文件（及现有 Wiki 页面）寻找有直接证据支撑的矛盾/过期信息。
 *
 * 返回的每个 conflict：
 *   { title, severity:'high'|'medium'|'low', summary, content, citations, targetSlug, confidence }
 *  - citations 必须至少有一条通过 validateCitations（否则整条丢弃并 warning，不会返回伪造证据）；
 *  - content 末尾已追加「参考来源」清单；
 *  - 无冲突时 { conflicts: [], warnings } 正常返回（不抛错）。
 *
 * @param {{files:Array,pages?:Array<{slug:string,title?:string,category?:string,summary?:string,content?:string}>,instructions?:string}} input
 * @param {{complete:Function}} llm
 * @param {{signal?:AbortSignal,maxTokens?:number,temperature?:number}} [opts]
 * @returns {Promise<{conflicts:Array,warnings:string[]}>}
 */
export async function findConflicts(input, llm, opts = {}) {
  const safeInput = input && typeof input === 'object' ? input : {};
  const files = normalizeFileList(safeInput.files);
  const pages = normalizePages(safeInput.pages);
  if (!files.length) {
    return { conflicts: [], warnings: ['没有提供可用于核查的来源文件。'] };
  }
  const req = conflictsRequest({
    files,
    pages,
    instructions: safeInput.instructions,
    maxPerFileChars: safeInput.maxPerFileChars,
    maxTotalChars: safeInput.maxTotalChars,
  });
  const warnings = [...req.warnings];

  const parsed = await completeJson({
    llm,
    system: req.system,
    prompt: req.prompt,
    maxTokens: opts.maxTokens ?? 4096,
    temperature: opts.temperature ?? 0.15,
    purpose: 'conflicts',
    signal: opts.signal,
    taskLabel: '矛盾核查',
    validate(value) {
      // 兼容模型直接输出冲突数组
      if (Array.isArray(value)) return { conflicts: value };
      const obj = asPlainObject(value);
      if (!obj) throw new Error('顶层必须是 JSON 对象');
      if (!Array.isArray(obj.conflicts)) throw new Error('conflicts 必须是数组');
      return obj;
    },
  });

  warnings.push(...normalizeList(parsed.warnings, { max: 8, maxLen: 300 }));
  const rawConflicts = Array.isArray(parsed.conflicts) ? parsed.conflicts : [];
  const conflicts = [];

  for (let i = 0; i < rawConflicts.length; i++) {
    const rc = rawConflicts[i];
    if (!rc || typeof rc !== 'object' || Array.isArray(rc)) {
      warnings.push(`第 ${i + 1} 条矛盾发现格式无效（不是对象），已跳过。`);
      continue;
    }
    const itemWarnings = [];
    const displayTitle = normalizeTitle(rc.title, '未命名矛盾发现', []);

    // 正文：剥离模型自带参考清单 → 校验引用 → 过滤无效 → 追加新参考清单
    let rawContent = typeof rc.content === 'string' ? rc.content : '';
    const stripped = splitTrailingReferenceSection(rawContent);
    if (stripped.hadReferenceSection) {
      rawContent = stripped.body;
      itemWarnings.push(`矛盾发现「${displayTitle}」自带「参考来源」清单，已按校验后的引用重新生成。`);
    }
    if (!rawContent.trim()) {
      warnings.push(`第 ${i + 1} 条矛盾发现没有正文内容，已丢弃。`);
      continue;
    }
    const rawCitations = Array.isArray(rc.citations) ? rc.citations : [];
    const validated = validateCitations(rawContent, rawCitations, files);
    if (!validated.citations.length || !validated.content.trim()) {
      // 无有效引用的冲突必须丢弃（不得保留「无证据的指控」）
      warnings.push(`矛盾发现「${displayTitle}」没有通过校验的引用证据，已丢弃。`);
      warnings.push(...validated.warnings);
      continue;
    }

    const title = normalizeTitle(rc.title, '未命名矛盾发现', itemWarnings);
    const severity = normalizeSeverity(rc.severity, itemWarnings);
    let summary = cleanSentence(rc.summary, 240);
    if (!summary) summary = deriveSummaryFromBody(validated.content) || '（模型未提供摘要）';
    const targetSlug = normalizeTargetSlug(rc.targetSlug, pages, itemWarnings);
    let confidence = normalizeConfidence(rc.confidence);
    if (confidence == null) confidence = 0.65;
    confidence = Math.round(confidence * 100) / 100;

    warnings.push(...itemWarnings, ...validated.warnings);
    conflicts.push({
      title,
      severity,
      summary,
      content: appendReferenceSection(validated.content, validated.citations),
      citations: validated.citations,
      targetSlug,
      confidence,
    });
  }

  return {
    conflicts,
    warnings: finalizeWarnings(warnings),
  };
}

/* ------------------------------------------------------------------ */
/* 额外导出：类别中文名（便于 Host/UI 在不引入 core 时使用）              */
/* ------------------------------------------------------------------ */

export { categoryLabel };
export { JsonParseError };

export default {
  summarizeFile,
  classifyFile,
  extractNotes,
  composeCompile,
  composeRelations,
  findConflicts,
  validateCitations,
  cleanCitations,
  appendReferenceSection,
  buildReferenceSection,
  splitTrailingReferenceSection,
  parseJsonLoose,
  normalizeForMatch,
  CATEGORIES,
};

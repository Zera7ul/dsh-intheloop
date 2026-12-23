/**
 * 引用校验、重编号与「参考来源」渲染 —— 知识编译模块的安全边界。
 *
 * Citation 形状（CONTRACT §2）：
 *   { ref, fileId, path, startLine, endLine, quote, note? }
 *
 * 校验规则（任何模型返回的引用都必须经过这里，不能绕过）：
 *   1. fileId 必须属于传入的 files；
 *   2. 行号必须是 1..lineCount 的有效闭区间；
 *   3. quote 归一化后必须出现在对应行范围内；
 *      - 若行号无效/与 quote 不符，但 quote 在文件内别处出现 → 定位到实际行；
 *      - 完全找不到 → 丢弃；
 *      - quote 缺失但行号有效 → 从范围原文截取；
 *   4. 保留有效引用的原顺序，重新连续编号；正文 [n] 映射到新编号，无效标记移除；
 *   5. 重复引用（同 fileId + 行范围 + 归一化 quote）合并为同一个 ref。
 *
 * 归一化只做「格式宽容」：空白/换行、Markdown 装饰（引用块、标题、列表、强调、行内代码、链接）、
 * 中英文引号、全半角（NFKC）、省略号写法；不会删除任何实义字符，也不会用模糊相似度伪造匹配。
 * 省略号（… / …… / ...）理解为「省略片段」：各非空片段必须按顺序出现在原文中。
 */

/** 单条 quote 的最大保留长度；超过时截断并加省略号。 */
export const MAX_QUOTE_CHARS = 600;
/** quote 缺失时从行范围截取的原文最大长度。 */
const EXCERPT_MAX_CHARS = 240;
/** 单条引用 note 的最大长度。 */
const NOTE_MAX_CHARS = 160;

/** 取文件正文：契约字段是 text；为容错兼容 content 字段。 */
export function getFileText(file) {
  if (!file || typeof file !== 'object') return '';
  if (typeof file.text === 'string') return file.text;
  if (typeof file.content === 'string') return file.content;
  return '';
}

/** 按行切分（统一换行为 \n；保留末尾换行产生的空行占位，与常见编辑器行号一致）。 */
export function splitLines(text) {
  const s = String(text ?? '').replace(/\r\n?/g, '\n');
  if (s === '') return [''];
  return s.split('\n');
}

/** 解析正整数（支持数字或纯数字字符串，兼容全角数字）；非法返回 null。 */
export function toPositiveInt(value) {
  if (typeof value === 'number') return Number.isInteger(value) && value > 0 ? value : null;
  if (typeof value === 'string') {
    const s = value.trim().normalize('NFKC');
    if (/^\d+$/.test(s)) {
      const n = Number(s);
      return Number.isSafeInteger(n) && n > 0 ? n : null;
    }
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* 文本归一化                                                          */
/* ------------------------------------------------------------------ */

/**
 * 归一化文本用于匹配（仅用于比较，不用于展示）。
 *
 * 处理的差异：
 *  - 全角/半角（NFKC）、大小写；
 *  - 空白、换行、全角空格、NBSP 折叠为单个空格；
 *  - Markdown 行首标记（> 引用块、# 标题、-/* /1. 列表）；
 *  - Markdown 链接/图片、HTML 标签、强调符、行内代码、删除线；
 *  - 中英文引号与直角引号、方括号类包围符；
 *  - 常见中文句读统一为英文等价物（。→.、→,），避免模型把句号写成半角时误判；
 *  - 省略号（… / …… / ... / ⋯）统一为单个 `…`。
 */
export function normalizeForMatch(input) {
  let s = String(input ?? '');
  s = s.replace(/[\u200B-\u200D\u2060\uFEFF]/g, '');
  s = s.normalize('NFKC').replace(/\r\n?/g, '\n');
  s = s
    .split('\n')
    .map((line) => {
      let l = line;
      // 行首可叠加的引用块、标题、列表标记（如 "> - **重点**"）
      let prev;
      do {
        prev = l;
        l = l.replace(/^[\s\u00a0\u3000]*>[\s\u00a0\u3000]?/, '');
        l = l.replace(/^[\s\u00a0\u3000]*#{1,6}[\s\u00a0\u3000]+/, '');
        l = l.replace(/^[\s\u00a0\u3000]*(?:[-*+•]|\d{1,3}[.)])[\s\u00a0\u3000]+/, '');
      } while (l !== prev && l.length > 0);
      // Markdown 链接/图片：[文字](url) → 文字
      l = l.replace(/!?\[([^\]\n]*)\]\([^)\n]*\)/g, '$1');
      // 简单 HTML 标签
      l = l.replace(/<\/?[A-Za-z][^>\n]*>/g, '');
      // 强调、删除线、行内代码等装饰符
      l = l.replace(/[*_~`]/g, '');
      // 中英文引号、直角引号、书名/括号类包围符：只删装饰符，不改动文字本身
      l = l.replace(/["'“”‘’‚„‟「」『』〝〞〟＂＇]/g, '');
      l = l.replace(/[\[\]【】〖〗]/g, '');
      return l;
    })
    .join('\n');
  // 中文句读 → 英文等价物（NFKC 不会转换 。与 、），随后省略号才会归一到 `…`。
  s = s.replace(/。/g, '.').replace(/、/g, ',');
  s = s.replace(/(?:\.{3,}|…+|⋯+)/g, '…');
  s = s.toLowerCase();
  s = s.replace(/[\s\u00a0\u3000]+/g, ' ').trim();
  return s;
}

/** 把归一化后的 quote 按省略号切成有序片段（去掉空片段）。 */
function segmentsOf(normalizedQuote) {
  return String(normalizedQuote ?? '')
    .split('…')
    .map((seg) => seg.trim())
    .filter(Boolean);
}

/** 有序片段是否全部连续出现在 haystack 中（片段之间允许任意内容，即省略号语义）。 */
function segmentsMatch(haystack, segments) {
  if (!segments.length) return false;
  let cursor = 0;
  for (const seg of segments) {
    if (!seg) continue;
    const at = haystack.indexOf(seg, cursor);
    if (at < 0) return false;
    cursor = at + seg.length;
  }
  return true;
}

/** 有序片段定位：返回首片段起点与末片段终点（含）。找不到返回 null。 */
function locateSegments(haystack, segments) {
  let cursor = 0;
  let start = -1;
  let end = -1;
  for (const seg of segments) {
    if (!seg) continue;
    const at = haystack.indexOf(seg, cursor);
    if (at < 0) return null;
    if (start < 0) start = at;
    cursor = at + seg.length;
    end = cursor - 1;
  }
  return start >= 0 ? { start, end } : null;
}

/* ------------------------------------------------------------------ */
/* 文件分析（行文本 + 归一化映射）                                      */
/* ------------------------------------------------------------------ */

/**
 * 为一个文件建立匹配所需的索引。
 * lineCount 语义：以实际文本行数为准，并受 file.lineCount（若给出）约束，绝不超过声明值。
 */
function buildFileAnalysis(file) {
  const allLines = splitLines(getFileText(file));
  const declared = toPositiveInt(file && file.lineCount);
  let lineCount = declared != null ? Math.min(declared, allLines.length) : allLines.length;
  if (!Number.isFinite(lineCount) || lineCount < 1) lineCount = Math.max(1, allLines.length);
  const rawLines = allLines.slice(0, lineCount);
  const normLines = rawLines.map((line) => normalizeForMatch(line));

  // 带空格的归一化全文（行与行之间一个空格），并记录每个字符所属行（0 起）
  let normHay = '';
  const normHayOwners = [];
  normLines.forEach((line, li) => {
    if (li > 0) {
      normHay += ' ';
      normHayOwners.push(li - 1);
    }
    normHay += line;
    for (let k = 0; k < line.length; k++) normHayOwners.push(li);
  });

  // 去掉所有空白后的全文，并记录每个字符所属行
  let compactHay = '';
  const compactHayOwners = [];
  normLines.forEach((line, li) => {
    for (let k = 0; k < line.length; k++) {
      const ch = line[k];
      if (/\s/.test(ch)) continue;
      compactHay += ch;
      compactHayOwners.push(li);
    }
  });

  return { rawLines, normLines, normHay, normHayOwners, compactHay, compactHayOwners, lineCount };
}

/** 在指定行范围内查找 quote（先精确空白，再忽略空白）。 */
function quoteInRange(analysis, start, end, segments) {
  const range = analysis.normLines.slice(start - 1, end).join(' ');
  if (segmentsMatch(range, segments)) return true;
  const compactSegments = segments.map((s) => s.replace(/\s+/g, '')).filter(Boolean);
  if (!compactSegments.length) return false;
  const compactRange = range.replace(/\s+/g, '');
  return segmentsMatch(compactRange, compactSegments);
}

/** 在整个文件内定位 quote，返回 {startLine, endLine}（1 起算、闭区间）或 null。 */
function locateInFile(analysis, segments) {
  const loc = locateSegments(analysis.normHay, segments);
  if (loc) {
    return {
      startLine: analysis.normHayOwners[loc.start] + 1,
      endLine: analysis.normHayOwners[loc.end] + 1,
    };
  }
  const compactSegments = segments.map((s) => s.replace(/\s+/g, '')).filter(Boolean);
  if (!compactSegments.length) return null;
  const cLoc = locateSegments(analysis.compactHay, compactSegments);
  if (cLoc) {
    return {
      startLine: analysis.compactHayOwners[cLoc.start] + 1,
      endLine: analysis.compactHayOwners[cLoc.end] + 1,
    };
  }
  return null;
}

/** quote 缺失时从行范围截取原文（保留换行、清理行尾空白、限长）。 */
function excerptFromRange(analysis, start, end, maxChars = EXCERPT_MAX_CHARS) {
  let raw = analysis.rawLines
    .slice(start - 1, end)
    .join('\n')
    .replace(/[ \t]+$/gm, '')
    .trim();
  if (!raw) return '';
  if (raw.length > maxChars) raw = `${raw.slice(0, maxChars).trimEnd()}…`;
  return raw;
}

/* ------------------------------------------------------------------ */
/* 正文引用标记重写（跳过代码块/行内代码）                               */
/* ------------------------------------------------------------------ */

/** 按 Markdown 代码围栏切段（未闭合的围栏视为代码直至文末，避免破坏代码）。 */
function splitFencedSegments(text) {
  const lines = text.split('\n');
  const result = [];
  let textBuf = [];
  let codeBuf = [];
  let inFence = false;
  let fenceMark = '';
  const flushText = () => {
    if (textBuf.length) {
      result.push({ code: false, text: textBuf.join('') });
      textBuf = [];
    }
  };
  for (let li = 0; li < lines.length; li++) {
    const line = lines[li];
    // 换行符归属当前行：除最后一行外每行都带 '\n'。这样切段前后拼接可逐字符还原原文，
    // 不会在“代码块前的空行”等边界处丢换行。
    const eol = li < lines.length - 1 ? '\n' : '';
    const m = line.match(/^[ \t]{0,3}(`{3,}|~{3,})/);
    if (!inFence && m) {
      flushText();
      inFence = true;
      fenceMark = m[1];
      codeBuf.push(line + eol);
    } else if (inFence) {
      codeBuf.push(line + eol);
      if (m && m[1][0] === fenceMark[0] && m[1].length >= fenceMark.length && line.trim() === m[1]) {
        result.push({ code: true, text: codeBuf.join('') });
        codeBuf = [];
        inFence = false;
      }
    } else {
      textBuf.push(line + eol);
    }
  }
  if (codeBuf.length) result.push({ code: true, text: codeBuf.join('') });
  if (textBuf.length) result.push({ code: false, text: textBuf.join('') });
  return result;
}

/** 把普通文本按行内代码（成对的反引号）切段。 */
function splitInlineCode(text) {
  const result = [];
  let i = 0;
  let plainStart = 0;
  while (i < text.length) {
    if (text[i] !== '`') {
      i++;
      continue;
    }
    let runEnd = i;
    while (runEnd < text.length && text[runEnd] === '`') runEnd++;
    const runLen = runEnd - i;
    let j = runEnd;
    let closeAt = -1;
    while (j < text.length) {
      if (text[j] === '`') {
        let k = j;
        while (k < text.length && text[k] === '`') k++;
        if (k - j === runLen) {
          closeAt = j;
          break;
        }
        j = k;
      } else j++;
    }
    if (closeAt < 0) {
      i = runEnd;
      continue;
    }
    if (i > plainStart) result.push({ code: false, text: text.slice(plainStart, i) });
    result.push({ code: true, text: text.slice(i, closeAt + runLen) });
    i = closeAt + runLen;
    plainStart = i;
  }
  if (plainStart < text.length) result.push({ code: false, text: text.slice(plainStart) });
  return result;
}

/**
 * 重写正文中的 [n] 引用标记：
 *  - 映射到新编号；无映射的移除（并回调告知调用方）；
 *  - 跳过围栏代码块与行内代码，避免误伤代码里的数组下标；
 *  - 仅在确实发生删除/重编号时做轻量空白清理。
 */
function rewriteCitationMarkers(text, oldToNew, onInvalid) {
  let changed = false;
  const cleanupPlain = (s) =>
    // 删除标记后留下的多余空格；只在发生改写的普通文本片段上做轻量清理，不触碰代码块缩进。
    s
      .replace(/[ \t]{2,}/g, ' ')
      .replace(/[ \t]+([，。；：！？、）】》])/g, '$1')
      .replace(/([（【《])[ \t]+/g, '$1');
  const rewritePlain = (plain) => {
    let touched = false;
    const replaced = plain.replace(/\[(\d{1,3})\]/g, (full, digits) => {
      const oldRef = Number(digits);
      if (oldToNew.has(oldRef)) {
        const next = oldToNew.get(oldRef);
        if (next !== oldRef) {
          changed = true;
          touched = true;
        }
        return `[${next}]`;
      }
      changed = true;
      touched = true;
      if (typeof onInvalid === 'function') onInvalid(oldRef);
      return '';
    });
    return touched ? cleanupPlain(replaced) : replaced;
  };

  const pieces = [];
  for (const seg of splitFencedSegments(text)) {
    if (seg.code) {
      pieces.push(seg.text);
      continue;
    }
    for (const sub of splitInlineCode(seg.text)) {
      pieces.push(sub.code ? sub.text : rewritePlain(sub.text));
    }
  }
  return pieces.join('');
}

/* ------------------------------------------------------------------ */
/* 参考来源渲染与文末参考清单识别                                       */
/* ------------------------------------------------------------------ */

/** 只保留引用清单中可渲染的项（有 ref 与 quote）。 */
function referenceList(citations) {
  if (!Array.isArray(citations)) return [];
  return citations.filter(
    (c) => c && typeof c === 'object' && c.ref != null && Number.isFinite(Number(c.ref)) && typeof c.quote === 'string',
  );
}

/** 行内代码安全包裹（路径里若含反引号，则加长围栏）。 */
function inlineCode(text) {
  const s = String(text ?? '');
  if (!s.includes('`')) return `\`${s}\``;
  const runs = s.match(/`+/g) || [];
  const fence = '`'.repeat(Math.max(2, ...runs.map((r) => r.length + 1)));
  return `${fence} ${s} ${fence}`;
}

function formatLineRange(startLine, endLine) {
  const s = toPositiveInt(startLine);
  const e = toPositiveInt(endLine);
  if (s && e && s !== e) return `第 ${s}–${e} 行`;
  if (s) return `第 ${s} 行`;
  if (e) return `第 ${e} 行`;
  return '行号未知';
}

/**
 * 生成可读的「参考来源」Markdown 段落（含 `---` 分隔线、标题、路径、行号、原文引用、可选说明）。
 * 无有效引用时返回空字符串。
 */
export function buildReferenceSection(citations) {
  const list = referenceList(citations);
  if (!list.length) return '';
  const entries = list.map((c) => {
    const noteText =
      typeof c.note === 'string' && c.note.trim() ? `（说明：${c.note.trim().replace(/\s+/g, ' ')}）` : '';
    const quoteLines = String(c.quote)
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map((line) => `> ${line}`.replace(/[ \t]+$/, ''));
    const location = `${inlineCode(c.path || c.fileId || '')} ${formatLineRange(c.startLine, c.endLine)}`;
    return `[${Number(c.ref)}] ${location}${noteText}\n${quoteLines.join('\n')}`;
  });
  return `---\n\n## 参考来源\n\n${entries.join('\n\n')}\n`;
}

/**
 * 在 content 末尾追加「参考来源」清单。
 *  - 无人引用（citations 为空或无有效项）→ 原样返回 content；
 *  - 只做追加，不改写、不校验正文中的引用标记（调用前应先 validateCitations）；
 *  - 重复调用幂等：若 content 已以同一清单结尾，原样返回；
 *  - 不扫描/重编号正文里的 [n]（参考来源中的 [1] 不会被再次处理）。
 */
export function appendReferenceSection(content, citations) {
  const base = typeof content === 'string' ? content : String(content ?? '');
  const section = buildReferenceSection(citations);
  if (!section) return base;
  const trimmed = base.replace(/\s+$/, '');
  if (!trimmed) return section;
  if (trimmed.endsWith(section.replace(/\s+$/, ''))) return base;
  return `${trimmed}\n\n${section}`;
}

/**
 * 识别「文末自动生成的参考来源清单」，返回正文（body）与尾段（tail，含分隔线/标题/清单）。
 * 用于：
 *  - validateCitations 保护尾段中的 [n] 不被当作正文引用标记重写；
 *  - compose 更新时剥离旧清单，按新 citations 重新生成。
 *
 * 只把「最后一个 `# 参考来源` 标题、之后没有其它 Markdown 标题」的结尾视为参考清单，
 * 避免误伤正文中间同名的小节。
 */
export function splitTrailingReferenceSection(content) {
  const text = typeof content === 'string' ? content : '';
  // 兼容模型常用的同义标题（参考来源/参考资料/引用来源/参考文献/References）；只认文末最后一个此类标题。
  const headingRe = /^[ \t]{0,3}#{1,6}[ \t]*(?:参考来源|参考资料|引用来源|参考文献|references?)[ \t]*#*[ \t]*$/gim;
  let match;
  let last = null;
  while ((match = headingRe.exec(text))) last = match;
  if (!last) return { body: text, tail: '', hadReferenceSection: false };
  const afterHeading = text.slice(last.index + last[0].length);
  // 自动清单里没有 Markdown 标题；若后面还有标题，说明不是文末参考清单
  if (/^[ \t]{0,3}#{1,6}[ \t]+\S/m.test(afterHeading)) {
    return { body: text, tail: '', hadReferenceSection: false };
  }
  const before = text.slice(0, last.index).replace(/\s+$/, '');
  let bodyEnd = before.length;
  const hr = before.match(/(?:^|\n)[ \t]*(?:-{3,}|\*{3,}|_{3,})[ \t]*$/);
  if (hr) bodyEnd = hr.index;
  const body = text.slice(0, bodyEnd).replace(/\s+$/, '');
  const tail = text.slice(body.length);
  return { body, tail, hadReferenceSection: true };
}

/* ------------------------------------------------------------------ */
/* 主校验函数                                                          */
/* ------------------------------------------------------------------ */

/**
 * 校验并重编号模型返回的引用，并同步修正正文中的 [n] 标记。
 *
 * @param {string} content 正文（可能含 [n] 与文末参考来源清单）
 * @param {any[]} rawCitations 模型给出的引用（ref 可缺省，缺省按数组顺序 1..n）
 * @param {Array<{id:string,path?:string,name?:string,text?:string,lineCount?:number}>} files 来源文件（带原文）
 * @returns {{content:string, citations:Array, warnings:string[], dropped:Array, remapped:Array<{from:number,to:number}>}}
 */
export function validateCitations(content, rawCitations, files) {
  const inputContent = typeof content === 'string' ? content : '';
  const rawList = Array.isArray(rawCitations) ? rawCitations : [];
  const fileList = Array.isArray(files)
    ? files
    : files && typeof files !== 'string' && typeof files[Symbol.iterator] === 'function'
      ? Array.from(files)
      : [];

  const fileMap = new Map();
  for (const f of fileList) {
    if (!f || typeof f !== 'object' || f.id == null) continue;
    const key = String(f.id);
    if (!fileMap.has(key)) fileMap.set(key, f);
  }
  const analysisCache = new Map();
  const getAnalysis = (file) => {
    const key = String(file.id);
    if (!analysisCache.has(key)) analysisCache.set(key, buildFileAnalysis(file));
    return analysisCache.get(key);
  };

  const warnings = [];
  const dropped = [];
  const remapped = [];
  const validEntries = [];

  // 1) 为每条原始引用分配「旧编号」：优先用 raw.ref；缺失/非法时按数组位置补一个未占用的编号
  const usedOld = new Set();
  const assigned = rawList.map((raw, index) => {
    let oldRef = null;
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) oldRef = toPositiveInt(raw.ref);
    if (oldRef == null) {
      let candidate = index + 1;
      while (usedOld.has(candidate)) candidate++;
      oldRef = candidate;
    }
    usedOld.add(oldRef);
    return { raw, index, oldRef };
  });

  // 2) 逐条校验
  for (const { raw, index, oldRef } of assigned) {
    const rawObj = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null;
    const drop = (reason) => {
      dropped.push({
        index,
        ref: oldRef,
        fileId: rawObj && rawObj.fileId != null ? String(rawObj.fileId) : '',
        path: rawObj && typeof rawObj.path === 'string' ? rawObj.path : '',
        startLine: rawObj ? (toPositiveInt(rawObj.startLine) ?? rawObj.startLine ?? null) : null,
        endLine: rawObj ? (toPositiveInt(rawObj.endLine) ?? rawObj.endLine ?? null) : null,
        quote: rawObj && typeof rawObj.quote === 'string' ? rawObj.quote : '',
        reason,
      });
      warnings.push(`引用 [${oldRef}] 已丢弃：${reason}`);
    };

    if (!rawObj) {
      drop('引用项不是对象');
      continue;
    }
    if (rawObj.fileId == null || String(rawObj.fileId).trim() === '') {
      drop('缺少 fileId');
      continue;
    }
    const rawFileId = String(rawObj.fileId).trim();
    const file = fileMap.get(rawFileId);
    if (!file) {
      drop(`fileId「${rawFileId}」不在给定文件中`);
      continue;
    }

    const analysis = getAnalysis(file);
    const fileId = String(file.id);
    const path =
      typeof file.path === 'string' && file.path
        ? file.path
        : typeof rawObj.path === 'string'
          ? rawObj.path
          : '';
    const rawQuote = typeof rawObj.quote === 'string' ? rawObj.quote.trim() : '';

    let start = toPositiveInt(rawObj.startLine);
    let end = toPositiveInt(rawObj.endLine);
    if (start && !end) end = start;
    if (!start && end) start = end;
    if (start && end && start > end) [start, end] = [end, start];
    const rangeValid = !!(start && end && start >= 1 && end <= analysis.lineCount);

    let finalStart = start || 0;
    let finalEnd = end || 0;
    let located = null; // 'range' | 'relocated'
    let quote = '';
    let quoteTruncated = false;

    if (rawQuote) {
      const segs = segmentsOf(normalizeForMatch(rawQuote));
      if (rangeValid && segs.length && quoteInRange(analysis, start, end, segs)) {
        located = 'range';
      } else if (segs.length) {
        const loc = locateInFile(analysis, segs);
        if (loc && loc.startLine >= 1 && loc.endLine <= analysis.lineCount) {
          located = 'relocated';
          finalStart = loc.startLine;
          finalEnd = loc.endLine;
        }
      }
      if (!located) {
        drop(`原文引用未在文件「${file.name || fileId}」中找到（quote 与文件内容不匹配）`);
        continue;
      }
      quote = rawQuote;
      if (quote.length > MAX_QUOTE_CHARS) {
        quote = `${quote.slice(0, MAX_QUOTE_CHARS).trimEnd()}…`;
        quoteTruncated = true;
      }
      if (located === 'relocated') {
        if (rangeValid) {
          warnings.push(`引用 [${oldRef}] 的行号范围（第 ${start}–${end} 行）与原文不符，已按原文定位到第 ${finalStart}–${finalEnd} 行。`);
        } else {
          warnings.push(`引用 [${oldRef}] 的行号无效，已按原文定位到第 ${finalStart}–${finalEnd} 行。`);
        }
      }
    } else {
      // quote 缺失：仅在行号有效时从范围原文截取；否则无法定位
      if (!rangeValid) {
        drop('缺少 quote，且行号无效，无法定位原文');
        continue;
      }
      quote = excerptFromRange(analysis, start, end);
      if (!quote) {
        drop(`第 ${start}–${end} 行为空，无法截取原文引用`);
        continue;
      }
      finalStart = start;
      finalEnd = end;
    }

    if (quoteTruncated) warnings.push(`引用 [${oldRef}] 的原文摘录过长，已截取前 ${MAX_QUOTE_CHARS} 字符。`);
    const note = typeof rawObj.note === 'string' ? rawObj.note.replace(/\s+/g, ' ').trim().slice(0, NOTE_MAX_CHARS) : '';
    const key = `${fileId}|${finalStart}|${finalEnd}|${normalizeForMatch(quote).replace(/\s+/g, '')}`;
    validEntries.push({ oldRef, index, fileId, path, startLine: finalStart, endLine: finalEnd, quote, note, key });
  }

  // 3) 按旧编号排序后重新编号：保留有效引用的原本顺序；完全重复的引用合并
  validEntries.sort((a, b) => a.oldRef - b.oldRef || a.index - b.index);
  const keyToRef = new Map();
  const oldToNew = new Map();
  const citations = [];
  const duplicateOldRefs = new Set();
  for (const e of validEntries) {
    let newRef = keyToRef.get(e.key);
    if (newRef == null) {
      newRef = citations.length + 1;
      keyToRef.set(e.key, newRef);
      const citation = {
        ref: newRef,
        fileId: e.fileId,
        path: e.path,
        startLine: e.startLine,
        endLine: e.endLine,
        quote: e.quote,
      };
      if (e.note) citation.note = e.note;
      citations.push(citation);
    }
    if (oldToNew.has(e.oldRef)) {
      if (oldToNew.get(e.oldRef) !== newRef && !duplicateOldRefs.has(e.oldRef)) {
        duplicateOldRefs.add(e.oldRef);
        warnings.push(`模型返回了重复的引用编号 [${e.oldRef}]；正文中的 [${e.oldRef}] 仅指向第一条有效引用，其余引用仍按顺序保留在 citations 中。`);
      }
    } else {
      oldToNew.set(e.oldRef, newRef);
    }
    remapped.push({ from: e.oldRef, to: newRef });
  }
  remapped.sort((a, b) => a.from - b.from || a.to - b.to);

  // 4) 重写正文标记（保护文末自动生成的参考来源清单；跳过代码段）
  const parts = splitTrailingReferenceSection(inputContent);
  const invalidMarkerRefs = new Set();
  const rewrittenBody = rewriteCitationMarkers(parts.body, oldToNew, (n) => {
    if (invalidMarkerRefs.has(n)) return;
    invalidMarkerRefs.add(n);
    warnings.push(`正文中的引用标记 [${n}] 没有对应的有效来源，已移除。`);
  });
  const outContent = parts.hadReferenceSection ? rewrittenBody + parts.tail : rewrittenBody;

  return {
    content: outContent,
    citations,
    warnings: [...new Set(warnings)],
    dropped,
    remapped,
  };
}

/** validateCitations 的别名（语义更贴近「清洗引用」）。 */
export const cleanCitations = validateCitations;

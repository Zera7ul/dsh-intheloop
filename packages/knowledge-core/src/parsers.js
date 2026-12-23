/**
 * 知无不言 · V0.1 文档解析（parsers）
 *
 * 纯 Node 逻辑，只依赖 node:* 与已安装依赖（fflate / node-html-parser / pdfjs-dist）。
 * 不读 DSH 上下文、不写任何原始文件；唯一写入是调用方给的 Buffer / 文件读取。
 *
 * 对外导出：
 *   SUPPORTED_EXTENSIONS  Set<string>  可解析的文本/代码/Office/PDF 扩展名（小写、带前导点，如 '.docx'）
 *   IMAGE_EXTENSIONS      Set<string>  需要 OCR 的图片扩展名（小写、带前导点）
 *   classifyFile(filePath)              -> { status, parser, reason? }
 *   parseFile(filePath, options?)       -> Promise<{ text, needsOcr?, warnings?, metadata? }>
 *   parseBuffer(buffer, ext, options?)  -> Promise<同一结构>（ext 可带点、不带点，或直接传文件名）
 *
 * options: { maxTextChars = 600000, maxPdfPages = 500, signal? }
 *
 * 约定（调用方需知）：
 *   - 所有输出文本统一 LF，去掉 BOM / NUL；行号即 text.split('\n') 的下标 + 1。
 *   - 超长文本统一截断到 maxTextChars 个 UTF-16 code unit，并在 warnings 中说明。
 *   - HTML：输出 Markdown 风格可读文本（标题 `# `、列表 `- `、表格 `| a | b |`），不保留标签；
 *     head/title、script/style/noscript/template/svg 被丢弃；空白做可读化折叠（非严格空白保真）。
 *   - DOCX：段落/标题文字逐段换行（标题不加 `#`）；表格输出 Markdown 管道行；跳过 w:del 删除修订；
 *     word/headerN.xml 页眉附在正文之后，标题为 `## 页眉 N`；不解析图片、批注、脚注。
 *   - XLSX：每个 sheet 输出 `## 工作表：<name>`，非空行输出 `第<行号>行: 列A=值 | 列B=值`；
 *     支持 sharedStrings / inlineStr / 数字 / 布尔(TRUE/FALSE) / 错误值(#DIV/0! 等) / 公式缓存值；
 *     日期保留 Excel 序列数字（不做日期换算）；不重算公式。
 *   - PPTX：按 ppt/slides/slideN.xml 的数字 N 升序，输出 `## 幻灯片 N`；段落逐行；表格输出 `| a | b |`；
 *     有备注时追加 `讲稿：...`；不解析母版/版式中的占位提示文字。
 *   - PDF：按页输出，每页前缀 `--- 第 N 页 ---`（即使该页无正文），页间空行；仅文字层、无 OCR；
 *     非空白文字为空 -> { text: '', needsOcr: true }；最多 maxPdfPages 页；表格/双栏按内容流顺序拼接。
 *   - 图片：classify 为 needs_ocr；parseBuffer/parseFile 直接返回 { text:'', needsOcr:true, warnings }。
 *   - 不支持的格式：classify 为 unsupported + 中文 reason；parseBuffer/parseFile 抛 Error（带 code）。
 */

import { readFile, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';

import { unzipSync } from 'fflate';
import { parse as parseHtml } from 'node-html-parser';

// ────────────────────────────────────────────────────────────────────────────
// 常量与分类
// ────────────────────────────────────────────────────────────────────────────

export const DEFAULT_MAX_TEXT_CHARS = 600000;
export const DEFAULT_MAX_PDF_PAGES = 500;

const PLAIN_EXTENSIONS = [
  // 纯文本 / Markdown
  '.txt', '.md', '.markdown', '.mdx', '.csv', '.tsv', '.log',
  // 代码 / 配置（CONTRACT 3.2 列表 + 少量常见补充）
  '.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '.py', '.java', '.c', '.cc', '.cpp',
  '.h', '.hpp', '.cs', '.go', '.rs', '.rb', '.php', '.swift', '.kt', '.kts', '.scala',
  '.sh', '.bash', '.zsh', '.ps1', '.sql', '.json', '.yaml', '.yml', '.toml', '.ini',
  '.cfg', '.conf', '.css', '.scss', '.less', '.vue', '.svelte',
  '.xml', '.properties', '.gradle', '.lua', '.bat', '.cmd',
];

const HTML_EXTENSIONS = ['.html', '.htm'];
const DOCX_EXTENSIONS = ['.docx'];
const XLSX_EXTENSIONS = ['.xlsx'];
const PPTX_EXTENSIONS = ['.pptx'];
const PDF_EXTENSIONS = ['.pdf'];

/** 小写、带前导点的扩展名集合。 */
export const SUPPORTED_EXTENSIONS = new Set([
  ...PLAIN_EXTENSIONS,
  ...HTML_EXTENSIONS,
  ...DOCX_EXTENSIONS,
  ...XLSX_EXTENSIONS,
  ...PPTX_EXTENSIONS,
  ...PDF_EXTENSIONS,
]);

/** 需要 OCR 的图片扩展名（小写、带前导点）。 */
export const IMAGE_EXTENSIONS = new Set([
  '.jpg', '.jpeg', '.png', '.webp', '.bmp', '.tif', '.tiff', '.gif',
]);

const PARSER_BY_EXT = new Map();
for (const ext of PLAIN_EXTENSIONS) PARSER_BY_EXT.set(ext, 'plain');
for (const ext of HTML_EXTENSIONS) PARSER_BY_EXT.set(ext, 'html');
for (const ext of DOCX_EXTENSIONS) PARSER_BY_EXT.set(ext, 'docx');
for (const ext of XLSX_EXTENSIONS) PARSER_BY_EXT.set(ext, 'xlsx');
for (const ext of PPTX_EXTENSIONS) PARSER_BY_EXT.set(ext, 'pptx');
for (const ext of PDF_EXTENSIONS) PARSER_BY_EXT.set(ext, 'pdf');

/** 无扩展名或点开头的常见纯文本文件名（小写比较）。 */
const TEXT_FILENAMES = new Set([
  'readme', 'license', 'licence', 'copying', 'notice', 'authors', 'contributors',
  'changelog', 'changes', 'makefile', 'gnumakefile', 'dockerfile', 'procfile',
  'gemfile', 'rakefile', 'justfile',
  '.gitignore', '.gitattributes', '.gitmodules', '.editorconfig', '.npmrc', '.nvmrc',
  '.prettierrc', '.eslintrc', '.babelrc', '.browserslistrc', '.dockerignore', '.env',
]);

/** 不支持格式的中文原因（按扩展名，小写带点）。 */
const UNSUPPORTED_REASONS = new Map([
  ['.doc', '旧版 Office 格式（.doc）将在后续版本支持，请先另存为 .docx'],
  ['.xls', '旧版 Office 格式（.xls）将在后续版本支持，请先另存为 .xlsx'],
  ['.ppt', '旧版 Office 格式（.ppt）将在后续版本支持，请先另存为 .pptx'],
  ['.wps', 'WPS 旧版文字格式（.wps）将在后续版本支持，请先另存为 .docx'],
  ['.et', 'WPS 旧版表格格式（.et）将在后续版本支持，请先另存为 .xlsx'],
  ['.dps', 'WPS 旧版演示格式（.dps）将在后续版本支持，请先另存为 .pptx'],
  ['.xmind', 'XMind 思维导图暂不支持，将在后续版本支持'],
  ['.ofd', 'OFD 版式文档暂不支持，将在后续版本支持'],
  ['.zip', '压缩包暂不支持直接解析，请解压后添加其中的文件'],
  ['.rar', '压缩包暂不支持直接解析，请解压后添加其中的文件'],
  ['.7z', '压缩包暂不支持直接解析，请解压后添加其中的文件'],
  ['.tar', '压缩包暂不支持直接解析，请解压后添加其中的文件'],
  ['.gz', '压缩包暂不支持直接解析，请解压后添加其中的文件'],
  ['.tgz', '压缩包暂不支持直接解析，请解压后添加其中的文件'],
  ['.bz2', '压缩包暂不支持直接解析，请解压后添加其中的文件'],
  ['.xz', '压缩包暂不支持直接解析，请解压后添加其中的文件'],
  ['.exe', '可执行程序不属于可解析的文档类型'],
  ['.dll', '可执行程序不属于可解析的文档类型'],
  ['.msi', '安装包不属于可解析的文档类型'],
]);

/**
 * 把路径/文件名拆成 basename 与扩展名（同时兼容 / 与 \ 分隔符，不依赖平台 path）。
 * 返回 { base, lowerBase, ext }，ext 为小写带点或 ''。
 */
function splitName(filePath) {
  if (typeof filePath !== 'string' || filePath.trim() === '') return null;
  const cleaned = filePath.replace(/[\\/]+$/, '');
  const base = cleaned.split(/[\\/]/).pop() || '';
  if (!base) return null;
  const dot = base.lastIndexOf('.');
  let ext = '';
  if (dot > 0 && dot < base.length - 1) ext = base.slice(dot).toLowerCase();
  // 形如 ".txt" 的“纯扩展名”输入（parseBuffer 常见）当作扩展名处理；".gitignore" 由 allowlist 先命中。
  else if (dot === 0 && /^\.[A-Za-z0-9]+$/.test(base)) ext = base.toLowerCase();
  return { base, lowerBase: base.toLowerCase(), ext };
}

function isAllowlistedTextName(lowerBase) {
  if (TEXT_FILENAMES.has(lowerBase)) return true;
  // .env / .env.local / .env.production 之类按纯文本处理（.env.example 等）
  if (lowerBase === '.env' || lowerBase.startsWith('.env.')) return true;
  return false;
}

function unsupportedResult(ext, base) {
  let reason;
  if (ext && UNSUPPORTED_REASONS.has(ext)) {
    reason = UNSUPPORTED_REASONS.get(ext);
  } else if (ext) {
    reason = `暂不支持 ${ext} 格式的文件`;
  } else {
    reason = base ? `暂不支持无扩展名的文件类型（${base}）` : '无法识别文件类型';
  }
  return { status: 'unsupported', parser: null, reason };
}

/**
 * 核心分类。bareExtAsExt 仅供 parseBuffer 使用：把 "txt" 这类裸扩展名当作扩展名。
 */
function classifyTarget(input, bareExtAsExt = false) {
  const info = splitName(input);
  if (!info) {
    return { status: 'unsupported', parser: null, reason: '无法识别文件类型（路径为空或无效）', ext: '', base: '' };
  }
  const { base, lowerBase } = info;
  let { ext } = info;

  // README / LICENSE / Makefile / .gitignore / .env 等无扩展名或点开头的文本文件
  if (isAllowlistedTextName(lowerBase)) {
    return { status: 'supported', parser: 'plain', ext: ext || '', base, lowerBase };
  }

  // parseBuffer(buf, 'txt') / 'docx' 这类不带点的纯扩展名入参
  if (!ext && bareExtAsExt && /^[A-Za-z0-9]+$/.test(input.trim()) && !/[\\/]/.test(input)) {
    ext = '.' + input.trim().toLowerCase();
  }

  if (!ext) {
    return { ...unsupportedResult('', base), ext: '', base, lowerBase };
  }

  if (IMAGE_EXTENSIONS.has(ext)) {
    return {
      status: 'needs_ocr',
      parser: null,
      reason: `图片文件（${ext}）需要 OCR 识别，当前版本仅登记为待 OCR，不提取文字`,
      ext,
      base,
      lowerBase,
    };
  }

  const parser = PARSER_BY_EXT.get(ext);
  if (parser) return { status: 'supported', parser, ext, base, lowerBase };

  return { ...unsupportedResult(ext, base), ext, base, lowerBase };
}

/**
 * 按文件名/扩展名判断文件如何处理。纯函数、不读盘。
 * @param {string} filePath 完整路径或文件名（大小写不敏感扩展名）
 * @returns {{status:'supported'|'needs_ocr'|'unsupported', parser:'plain'|'html'|'docx'|'xlsx'|'pptx'|'pdf'|null, reason?:string}}
 */
export function classifyFile(filePath) {
  const c = classifyTarget(filePath, false);
  const out = { status: c.status, parser: c.parser ?? null };
  if (c.reason) out.reason = c.reason;
  return out;
}

// ────────────────────────────────────────────────────────────────────────────
// 小工具：参数、取消、错误
// ────────────────────────────────────────────────────────────────────────────

function toUint8Array(buffer) {
  if (buffer instanceof Uint8Array) return buffer;
  if (buffer instanceof ArrayBuffer) return new Uint8Array(buffer);
  if (ArrayBuffer.isView(buffer)) return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  throw new TypeError('parseBuffer 需要 Buffer / Uint8Array / ArrayBuffer');
}

function makeError(message, code, cause) {
  const err = new Error(message);
  if (code) err.code = code;
  if (cause !== undefined) err.cause = cause;
  return err;
}

function throwIfAborted(signal) {
  if (signal && signal.aborted) {
    const reason = signal.reason;
    if (reason instanceof Error && reason.name === 'AbortError') throw reason;
    const err = makeError('解析已取消', 'ABORT_ERR');
    err.name = 'AbortError';
    throw err;
  }
}

function resolveMaxTextChars(options) {
  const v = options && options.maxTextChars;
  if (v === undefined || v === null) return DEFAULT_MAX_TEXT_CHARS;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) return DEFAULT_MAX_TEXT_CHARS;
  return Math.floor(n);
}

function resolveMaxPdfPages(options) {
  const v = options && options.maxPdfPages;
  if (v === undefined || v === null) return DEFAULT_MAX_PDF_PAGES;
  const n = Number(v);
  if (!Number.isFinite(n)) return DEFAULT_MAX_PDF_PAGES;
  return Math.max(1, Math.floor(n));
}

function pushWarning(warnings, msg) {
  if (!warnings.includes(msg)) warnings.push(msg);
}

/**
 * 统一收尾：LF 化、去 NUL、去尾部空白行、按 maxTextChars 截断（不切断代理对）。
 * 返回 { text, truncated }，并把截断 warning 写入 warnings。
 */
function finalizeText(raw, warnings, options) {
  let text = String(raw == null ? '' : raw);
  text = text.replace(/\r\n?/g, '\n').replace(/\u0000/g, '').replace(/\uFEFF/g, '');
  // 去掉末尾空白行（避免缓存文件多出无内容行）；保留行首缩进。
  text = text.replace(/[ \t]*\n(?:[ \t]*\n)*[ \t]*$/g, '');
  // 收尾时每行尾部空白也清掉，减少“看起来像空行”的行
  text = text.split('\n').map((line) => line.replace(/[ \t]+$/g, '')).join('\n');
  const max = resolveMaxTextChars(options);
  let truncated = false;
  if (text.length > max) {
    let cut = text.slice(0, max);
    // 不留下半个代理对
    if (cut.length > 0 && /[\uD800-\uDBFF]$/.test(cut)) cut = cut.slice(0, -1);
    // 截断点落在换行/空白上时稍微回收尾部空白
    cut = cut.replace(/[ \t]+$/g, '').replace(/\n+$/g, '');
    text = cut;
    truncated = true;
    pushWarning(warnings, `提取文本超过 maxTextChars（${max} 字符），已截断`);
  }
  return { text, truncated };
}

function normalizeNewlines(s) {
  return String(s == null ? '' : s).replace(/\r\n?/g, '\n');
}

// ────────────────────────────────────────────────────────────────────────────
// 文本解码：UTF-8（默认，严格校验失败时回退 GB18030） / UTF-16 BOM / 无 BOM UTF-16 启发式
// ────────────────────────────────────────────────────────────────────────────

/**
 * @returns {{ text: string, encoding: string }}
 */
function decodeTextBuffer(bytes, warnings) {
  const u8 = bytes;
  const len = u8.length;

  if (len >= 3 && u8[0] === 0xef && u8[1] === 0xbb && u8[2] === 0xbf) {
    return { text: new TextDecoder('utf-8').decode(u8.subarray(3)), encoding: 'utf-8-bom' };
  }
  if (len >= 2 && u8[0] === 0xff && u8[1] === 0xfe) {
    return { text: new TextDecoder('utf-16le').decode(u8.subarray(2)), encoding: 'utf-16le' };
  }
  if (len >= 2 && u8[0] === 0xfe && u8[1] === 0xff) {
    try {
      return { text: new TextDecoder('utf-16be').decode(u8.subarray(2)), encoding: 'utf-16be' };
    } catch {
      // 极少数运行环境没有 utf-16be 解码器：手工交换字节后按 LE 解
      const body = u8.subarray(2);
      const swapped = new Uint8Array(body.length - (body.length % 2));
      for (let i = 0; i + 1 < body.length; i += 2) {
        swapped[i] = body[i + 1];
        swapped[i + 1] = body[i];
      }
      return { text: new TextDecoder('utf-16le').decode(swapped), encoding: 'utf-16be' };
    }
  }

  // 无 BOM 的 UTF-16 启发式：ASCII 为主的 UTF-16 文本会出现大量交替的 0x00 字节。
  if (len >= 8) {
    const sampleLen = Math.min(len, 4096) & ~1;
    let evenZero = 0;
    let oddZero = 0;
    for (let i = 0; i + 1 < sampleLen; i += 2) {
      if (u8[i] === 0) evenZero++;
      if (u8[i + 1] === 0) oddZero++;
    }
    const pairs = sampleLen / 2;
    if (pairs >= 4 && (evenZero + oddZero) / pairs > 0.5) {
      if (oddZero > pairs * 0.5 && evenZero < pairs * 0.1) {
        if (warnings) pushWarning(warnings, '检测到无 BOM 的 UTF-16LE 文本，已按 UTF-16LE 解码');
        return { text: new TextDecoder('utf-16le').decode(u8), encoding: 'utf-16le' };
      }
      if (evenZero > pairs * 0.5 && oddZero < pairs * 0.1) {
        if (warnings) pushWarning(warnings, '检测到无 BOM 的 UTF-16BE 文本，已按 UTF-16BE 解码');
        try {
          return { text: new TextDecoder('utf-16be').decode(u8), encoding: 'utf-16be' };
        } catch {
          const swapped = new Uint8Array(len - (len % 2));
          for (let i = 0; i + 1 < len; i += 2) {
            swapped[i] = u8[i + 1];
            swapped[i + 1] = u8[i];
          }
          return { text: new TextDecoder('utf-16le').decode(swapped), encoding: 'utf-16be' };
        }
      }
    }
  }

  // 默认按 UTF-8 严格解码；失败则尝试 GB18030（中文 Windows 老文件常见），再退回宽松 UTF-8。
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(u8), encoding: 'utf-8' };
  } catch {
    try {
      const text = new TextDecoder('gb18030').decode(u8);
      if (warnings) pushWarning(warnings, '文件不是有效的 UTF-8，已尝试按 GB18030 解码');
      return { text, encoding: 'gb18030' };
    } catch {
      if (warnings) pushWarning(warnings, '文件不是有效的 UTF-8，部分字符可能无法正确显示');
      return { text: new TextDecoder('utf-8').decode(u8), encoding: 'utf-8-replacement' };
    }
  }
}

// ────────────────────────────────────────────────────────────────────────────
// 纯文本
// ────────────────────────────────────────────────────────────────────────────

function parsePlain(buffer, warnings) {
  const { text, encoding } = decodeTextBuffer(buffer, warnings);
  return { text, metadata: { encoding } };
}

// ────────────────────────────────────────────────────────────────────────────
// HTML（node-html-parser → 可读 Markdown 风格文本）
// ────────────────────────────────────────────────────────────────────────────

const HTML_SKIP_TAGS = new Set([
  'script', 'style', 'noscript', 'template', 'svg', 'head', 'iframe', 'object',
  'embed', 'canvas', 'audio', 'video', 'map', 'link', 'meta', 'base',
]);

const HTML_BLOCK_TAGS = new Set([
  'div', 'section', 'article', 'main', 'header', 'footer', 'aside', 'nav', 'figure',
  'figcaption', 'form', 'fieldset', 'address', 'center', 'details', 'summary', 'dialog',
  'hgroup', 'dl', 'dt', 'dd', 'caption',
]);

function htmlTagOf(node) {
  return String(node.rawTagName || node.tagName || '').toLowerCase();
}

/** 在 table 内收集 tr（不进入嵌套表格内部）。 */
function collectHtmlRows(node, rows) {
  for (const child of node.childNodes || []) {
    if (child.nodeType !== 1) continue;
    const tag = htmlTagOf(child);
    if (tag === 'tr') {
      rows.push(child);
    } else if (tag === 'thead' || tag === 'tbody' || tag === 'tfoot') {
      collectHtmlRows(child, rows);
    }
  }
}

function htmlTableToText(node, ctx) {
  const trs = [];
  collectHtmlRows(node, trs);
  if (!trs.length) return '';
  const rows = [];
  for (const tr of trs) {
    const cells = (tr.childNodes || []).filter(
      (c) => c.nodeType === 1 && (htmlTagOf(c) === 'td' || htmlTagOf(c) === 'th'),
    );
    if (!cells.length) continue;
    const vals = cells.map((cell) =>
      renderHtmlChildren(cell, { ...ctx, inCell: true })
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/\|/g, '\\|'),
    );
    rows.push(vals);
  }
  if (!rows.length) return '';
  const lines = rows.map((r) => `| ${r.join(' | ')} |`);
  if (lines.length > 1) {
    const cols = Math.max(1, rows[0].length);
    lines.splice(1, 0, `| ${Array.from({ length: cols }, () => '---').join(' | ')} |`);
  }
  return `\n\n${lines.join('\n')}\n\n`;
}

/**
 * 递归渲染 HTML 节点为带块级标记的文本。
 * ctx: { pre?: boolean, listDepth?: number, ordered?: boolean, index?: number, inCell?: boolean }
 */
function renderHtmlNode(node, ctx) {
  if (!node) return '';
  if (node.nodeType === 3) {
    // TextNode：node.text 已解码实体（&amp; &lt; &nbsp; &#x...; 等）
    const raw = typeof node.text === 'string' ? node.text : '';
    if (ctx.pre) return raw;
    return raw.replace(/[\t\r\n\f ]+/g, ' ');
  }
  if (node.nodeType !== 1) return ''; // 注释 / doctype 等
  const tag = htmlTagOf(node);
  if (!tag || HTML_SKIP_TAGS.has(tag)) return '';

  if (tag === 'br') return '\n';
  if (tag === 'hr') return '\n\n';
  if (tag === 'img') {
    const alt = node.getAttribute && node.getAttribute('alt');
    return alt && alt.trim() ? ` ${alt.trim()} ` : '';
  }
  if (tag === 'pre') {
    const inner = renderHtmlChildren(node, { ...ctx, pre: true });
    const cleaned = inner.replace(/^\n+|\n+$/g, '');
    return cleaned.trim() ? `\n\n${cleaned}\n\n` : '';
  }
  if (/^h[1-6]$/.test(tag)) {
    const inner = renderHtmlChildren(node, { ...ctx, pre: false })
      .replace(/[ \t]+/g, ' ')
      .replace(/\s*\n\s*/g, ' ')
      .trim();
    if (!inner) return '';
    return `\n\n${'#'.repeat(Number(tag[1]))} ${inner}\n\n`;
  }
  if (tag === 'p') {
    const inner = renderHtmlChildren(node, ctx).trim();
    return inner ? `\n\n${inner}\n\n` : '\n\n';
  }
  if (tag === 'ul' || tag === 'ol') {
    let inner = renderHtmlChildren(node, {
      ...ctx,
      listDepth: (ctx.listDepth || 0) + 1,
      ordered: tag === 'ol',
      index: 1,
    });
    // 列表项之间保持紧凑（每项一行），去掉 li 之间由空白文本节点产生的“空白行”
    inner = inner.replace(/\n[ \t]*\n+/g, '\n').replace(/^\n+|\n+$/g, '');
    return inner ? `\n${inner}\n` : '';
  }
  if (tag === 'li') {
    const inner = renderHtmlChildren(node, ctx).trim();
    if (!inner) return '';
    const indent = '  '.repeat(Math.max(0, (ctx.listDepth || 1) - 1));
    const marker = ctx.ordered ? `${ctx.index || 1}. ` : '- ';
    if (ctx.ordered) ctx.index = (ctx.index || 1) + 1;
    return `\n${indent}${marker}${inner}\n`;
  }
  if (tag === 'table') return htmlTableToText(node, ctx);
  if (tag === 'tr' || tag === 'td' || tag === 'th' || tag === 'thead' || tag === 'tbody' || tag === 'tfoot') {
    // 没有 table 包裹的残缺表格片段：按普通内容/换行处理
    if (tag === 'tr') return `\n${renderHtmlChildren(node, ctx)}\n`;
    return ` ${renderHtmlChildren(node, ctx)} `;
  }
  if (tag === 'blockquote') {
    const inner = renderHtmlChildren(node, ctx).trim();
    if (!inner) return '';
    return `\n\n${inner.split('\n').map((l) => `> ${l}`).join('\n')}\n\n`;
  }
  if (HTML_BLOCK_TAGS.has(tag)) {
    const inner = renderHtmlChildren(node, ctx);
    return inner.trim() ? `\n${inner}\n` : '';
  }
  // 行内元素（span/a/strong/em/code/label/...）
  return renderHtmlChildren(node, ctx);
}

function renderHtmlChildren(node, ctx) {
  let out = '';
  for (const child of node.childNodes || []) out += renderHtmlNode(child, ctx);
  return out;
}

function htmlToText(html) {
  if (!html || !html.trim()) return '';
  const root = parseHtml(html, {
    blockTextElements: { script: true, noscript: true, style: true, pre: true, textarea: true },
  });
  let out = '';
  for (const child of root.childNodes || []) {
    // node-html-parser 把 <!DOCTYPE html> 当普通文本节点放在 root 下，跳过它
    if (child.nodeType === 3 && /^\s*<!/.test(child.rawText || '')) continue;
    out += renderHtmlNode(child, {});
  }
  out = out.replace(/\u00A0/g, ' ');
  // 逐行清理：行首尾空白折叠（可读优先，不保证 <pre> 缩进严格保真）
  out = out
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .join('\n');
  out = out.replace(/\n{3,}/g, '\n\n').replace(/^\n+|\n+$/g, '');
  return out;
}

function parseHtmlBuffer(buffer, warnings) {
  const { text: html, encoding } = decodeTextBuffer(buffer, warnings);
  return { text: htmlToText(html), metadata: { encoding } };
}

// ────────────────────────────────────────────────────────────────────────────
// 轻量、容错的 XML 解析（OOXML 用；不引入额外依赖）
// 节点：{ name, attrs, children: Array<node | string> }；文本保留原始实体，读取时解码。
// ────────────────────────────────────────────────────────────────────────────

const XML_NAMED_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00A0' };

function decodeXmlEntities(s) {
  if (typeof s !== 'string' || s.indexOf('&') === -1) return s;
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|[A-Za-z][A-Za-z0-9]+);/g, (whole, body) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X'
        ? parseInt(body.slice(2), 16)
        : parseInt(body.slice(1), 10);
      if (Number.isFinite(code) && code >= 0 && code <= 0x10ffff) {
        try { return String.fromCodePoint(code); } catch { return whole; }
      }
      return whole;
    }
    return Object.prototype.hasOwnProperty.call(XML_NAMED_ENTITIES, body) ? XML_NAMED_ENTITIES[body] : whole;
  });
}

function parseXmlAttrs(raw) {
  const attrs = {};
  if (!raw) return attrs;
  const re = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g;
  let m;
  while ((m = re.exec(raw))) {
    const name = m[1];
    const value = m[2] !== undefined ? m[2] : m[3] !== undefined ? m[3] : m[4] || '';
    attrs[name] = decodeXmlEntities(value);
  }
  return attrs;
}

/**
 * 宽容的 XML → 轻量树。非法/未闭合标签尽量恢复，不抛异常（缺内容由上层判断）。
 * 注释、<?...?>、<!DOCTYPE ...> 跳过；CDATA 内容作为文本保留；文本实体保持原样（读取时 decode）。
 */
function parseXml(xml) {
  const root = { name: '#root', attrs: {}, children: [] };
  const stack = [root];
  const len = xml.length;
  const top = () => stack[stack.length - 1];
  const appendText = (s) => {
    if (s) top().children.push(s);
  };
  let i = 0;
  while (i < len) {
    const lt = xml.indexOf('<', i);
    if (lt === -1) {
      appendText(xml.slice(i));
      break;
    }
    if (lt > i) appendText(xml.slice(i, lt));
    if (xml.startsWith('<!--', lt)) {
      const end = xml.indexOf('-->', lt + 4);
      i = end === -1 ? len : end + 3;
      continue;
    }
    if (xml.startsWith('<![CDATA[', lt)) {
      const end = xml.indexOf(']]>', lt + 9);
      appendText(xml.slice(lt + 9, end === -1 ? len : end));
      i = end === -1 ? len : end + 3;
      continue;
    }
    if (xml.startsWith('<?', lt)) {
      const end = xml.indexOf('?>', lt + 2);
      i = end === -1 ? len : end + 2;
      continue;
    }
    if (xml.startsWith('<!', lt)) {
      // DOCTYPE 等：跳到配对的 '>'（粗略处理内部子集 [...]）
      let j = lt + 2;
      let bracket = 0;
      while (j < len) {
        const ch = xml[j];
        if (ch === '[') bracket++;
        else if (ch === ']') bracket = Math.max(0, bracket - 1);
        else if (ch === '>' && bracket === 0) break;
        j++;
      }
      i = j + 1;
      continue;
    }
    // 扫描标签结尾（尊重引号内的 >）
    let j = lt + 1;
    let quote = '';
    while (j < len) {
      const ch = xml[j];
      if (quote) {
        if (ch === quote) quote = '';
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>') {
        break;
      }
      j++;
    }
    if (j >= len) {
      // 未闭合的 '<'：当普通文本保留（容错）
      appendText(xml.slice(lt));
      break;
    }
    const raw = xml.slice(lt + 1, j);
    i = j + 1;
    if (raw.startsWith('/')) {
      const name = raw.slice(1).trim();
      for (let k = stack.length - 1; k >= 1; k--) {
        if (stack[k].name === name) {
          stack.length = k;
          break;
        }
      }
      continue;
    }
    const selfClosing = /\/\s*$/.test(raw);
    const body = selfClosing ? raw.replace(/\/\s*$/, '') : raw;
    const m = /^([^\s/>]+)([\s\S]*)$/.exec(body);
    if (!m) continue;
    const node = { name: m[1], attrs: parseXmlAttrs(m[2]), children: [] };
    top().children.push(node);
    if (!selfClosing) stack.push(node);
  }
  return root;
}

/** 元素本地名（去命名空间前缀、转小写），兼容不同前缀写法。 */
function ln(name) {
  const s = String(name || '');
  const idx = s.lastIndexOf(':');
  return (idx >= 0 ? s.slice(idx + 1) : s).toLowerCase();
}

/** 精确（不区分大小写）属性名查找；再找不到则按本地名匹配（如 r:id 用 'id' 查）。 */
function xmlAttr(node, name) {
  if (!node || !node.attrs) return undefined;
  if (Object.prototype.hasOwnProperty.call(node.attrs, name)) return node.attrs[name];
  const want = name.toLowerCase();
  for (const k of Object.keys(node.attrs)) {
    if (k.toLowerCase() === want) return node.attrs[k];
  }
  return undefined;
}

function xmlAttrLocal(node, local) {
  if (!node || !node.attrs) return undefined;
  const want = local.toLowerCase();
  for (const k of Object.keys(node.attrs)) {
    const idx = k.lastIndexOf(':');
    const key = idx >= 0 ? k.slice(idx + 1) : k;
    if (key.toLowerCase() === want) return node.attrs[k];
  }
  return undefined;
}

function childElements(node, localName) {
  const out = [];
  for (const c of node.children || []) {
    if (typeof c !== 'object' || !c) continue;
    if (!localName || ln(c.name) === localName) out.push(c);
  }
  return out;
}

function firstChildElement(node, localName) {
  for (const c of node.children || []) {
    if (typeof c === 'object' && c && ln(c.name) === localName) return c;
  }
  return null;
}

/** 先序遍历找第一个本地名匹配的元素。 */
function findFirstElement(node, localName) {
  if (!node) return null;
  for (const c of node.children || []) {
    if (typeof c !== 'object' || !c) continue;
    if (ln(c.name) === localName) return c;
    const found = findFirstElement(c, localName);
    if (found) return found;
  }
  return null;
}

/** 把节点下所有文本节点拼起来（保持原始实体，最后 decode）。 */
function rawXmlText(node) {
  let out = '';
  const walk = (n) => {
    for (const c of n.children || []) {
      if (typeof c === 'string') out += c;
      else walk(c);
    }
  };
  walk(node);
  return out;
}

function xmlTextDecoded(node) {
  return decodeXmlEntities(rawXmlText(node));
}

// ────────────────────────────────────────────────────────────────────────────
// ZIP 读取（OOXML 共用）：限制条目数与总未压缩大小，防 ZIP 炸弹
// ────────────────────────────────────────────────────────────────────────────

const MAX_ZIP_ENTRIES = 20000;
const MAX_ZIP_UNCOMPRESSED_BYTES = 150 * 1024 * 1024; // 150 MB

class ZipLimitError extends Error {}

/**
 * 只解压 wanted 命中的条目，但统计全部条目的声明大小与数量。
 * @param {Uint8Array} bytes
 * @param {(name:string)=>boolean} wanted
 * @param {string} label 用于错误文案（DOCX/XLSX/PPTX）
 * @returns {Record<string, Uint8Array>}
 */
function readZipEntries(bytes, wanted, label) {
  let entryCount = 0;
  let totalUncompressed = 0;
  let result;
  try {
    result = unzipSync(bytes, {
      filter(file) {
        entryCount++;
        if (entryCount > MAX_ZIP_ENTRIES) {
          throw new ZipLimitError(`压缩包条目数超过上限（${MAX_ZIP_ENTRIES}），已拒绝解压`);
        }
        const size = Number.isFinite(file.originalSize) ? file.originalSize : 0;
        totalUncompressed += size;
        if (totalUncompressed > MAX_ZIP_UNCOMPRESSED_BYTES) {
          throw new ZipLimitError(
            `压缩包解压后总大小超过上限（${Math.round(MAX_ZIP_UNCOMPRESSED_BYTES / 1024 / 1024)} MB），已拒绝解压`,
          );
        }
        try {
          return wanted(file.name);
        } catch {
          return false;
        }
      },
    });
  } catch (err) {
    if (err instanceof ZipLimitError) {
      throw makeError(`${label} 解析失败：${err.message}`, 'ZIP_LIMIT');
    }
    const detail = err && err.message ? err.message : String(err || '未知错误');
    throw makeError(
      `${label} 解压失败，文件可能已损坏或不是有效的 ${label} 文件（${detail}）`,
      'ZIP_INVALID',
      err,
    );
  }
  return result || {};
}

/** 在 zip 条目表中按路径取文本（精确；找不到时大小写不敏感兜底）。 */
function zipEntry(zip, wantedPath) {
  if (Object.prototype.hasOwnProperty.call(zip, wantedPath)) return zip[wantedPath];
  const lower = wantedPath.toLowerCase();
  for (const k of Object.keys(zip)) {
    if (k.toLowerCase() === lower) return zip[k];
  }
  return null;
}

function zipText(zip, wantedPath, warnings) {
  const bytes = zipEntry(zip, wantedPath);
  if (!bytes) return null;
  // XML 可能有 BOM / UTF-16；decodeTextBuffer 会处理 BOM
  const { text, encoding } = decodeTextBuffer(bytes, null);
  if (encoding.startsWith('utf-16') && warnings) {
    // 不刷警告，仅解码
  }
  return text;
}

// ────────────────────────────────────────────────────────────────────────────
// DOCX
// ────────────────────────────────────────────────────────────────────────────

const DOCX_SKIP_LOCAL = new Set([
  'ppr', 'rpr', 'del', 'movefrom', 'instrtext', 'deltext', 'flddata', 'prooferr',
  'bookmarkstart', 'bookmarkend', 'commentrangestart', 'commentrangeend',
  'commentreference', 'footnotereference', 'endnotereference', 'lastrenderedpagebreak',
  'sectpr', 'tblpr', 'tblgrid', 'trpr', 'tcpr', 'tblprchange', 'pPrChange'.toLowerCase(),
]);

/** 提取一个 w:p 中的可见文字（w:t / w:tab / w:br / w:cr；跳过 w:del 与属性块）。 */
function docxParagraphText(p) {
  let out = '';
  const walk = (node) => {
    for (const c of node.children || []) {
      if (typeof c === 'string') continue;
      const n = ln(c.name);
      if (DOCX_SKIP_LOCAL.has(n)) continue;
      if (n === 't') {
        out += xmlTextDecoded(c);
        continue;
      }
      if (n === 'tab') {
        out += '\t';
        continue;
      }
      if (n === 'br' || n === 'cr') {
        out += '\n';
        continue;
      }
      if (n === 'nobreakhyphen') {
        out += '-';
        continue;
      }
      if (n === 'softhyphen' || n === 'sym') continue;
      if (n === 'alternatecontent') {
        // 只取 mc:Choice 或 mc:Fallback 其中一个，避免文字重复
        const pick = firstChildElement(c, 'choice') || firstChildElement(c, 'fallback');
        if (pick) walk(pick);
        continue;
      }
      walk(c);
    }
  };
  walk(p);
  return out;
}

function docxEscapeCell(s) {
  return s
    .replace(/\|/g, '\\|')
    .replace(/\r?\n/g, ' / ')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

function docxTableBlock(tbl, stats) {
  const rows = [];
  for (const tr of childElements(tbl, 'tr')) {
    const cells = [];
    for (const tc of childElements(tr, 'tc')) {
      const blocks = docxBlocks(tc, stats);
      const cellText = blocks
        .map((b) => b.trim())
        .filter(Boolean)
        .map((b) => docxEscapeCell(b))
        .join(' / ');
      cells.push(cellText);
    }
    rows.push(cells);
  }
  if (!rows.length) return '';
  const lines = rows.map((cells) => `| ${cells.join(' | ')} |`);
  if (lines.length > 1) {
    const cols = Math.max(1, rows[0].length);
    lines.splice(1, 0, `| ${Array.from({ length: cols }, () => '---').join(' | ')} |`);
  }
  stats.tables = (stats.tables || 0) + 1;
  return lines.join('\n');
}

/**
 * 收集容器（w:body / w:tc / 页眉根）中的块级内容（段落、表格）。
 * 每个元素是一段文本块（段落内 w:br 形成换行；表格块自带多行）。
 */
function docxBlocks(container, stats) {
  const blocks = [];
  const walk = (node) => {
    for (const c of node.children || []) {
      if (typeof c === 'string') continue;
      const n = ln(c.name);
      if (n === 'p') {
        blocks.push(docxParagraphText(c));
        stats.paragraphs = (stats.paragraphs || 0) + 1;
      } else if (n === 'tbl') {
        const t = docxTableBlock(c, stats);
        if (t) blocks.push(t);
      } else if (n === 'sdt' || n === 'sdtcontent' || n === 'customxml') {
        walk(c);
      }
      // 其他（sectPr 等）忽略
    }
  };
  walk(container);
  return blocks;
}

function joinDocxBlocks(blocks) {
  return blocks
    .join('\n')
    .split('\n')
    .map((l) => l.replace(/[ \t]+$/g, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^\n+|\n+$/g, '');
}

function parseDocxBuffer(buffer, warnings) {
  const zip = readZipEntries(
    buffer,
    (name) => /^word\/(document|header\d*)\.xml$/i.test(name.replace(/^\/+/, '')),
    'DOCX',
  );
  const docXml = zipText(zip, 'word/document.xml');
  if (docXml === null) {
    throw makeError('DOCX 解析失败：缺少 word/document.xml，文件可能已损坏或不是有效的 DOCX', 'DOCX_INVALID');
  }
  const stats = { paragraphs: 0, tables: 0, headers: 0 };
  const docRoot = parseXml(docXml);
  const docEl = firstChildElement(docRoot, 'document') || docRoot;
  let body = firstChildElement(docEl, 'body');
  if (!body) {
    // 非法/不完整 XML：尽力从已有内容中提取
    body = docEl;
    pushWarning(warnings, 'DOCX 的 document.xml 结构不完整，已尽力提取可读文本');
  }
  const bodyText = joinDocxBlocks(docxBlocks(body, stats));

  // 页眉（可选）：word/header1.xml、word/header2.xml ...，附在正文之后
  const headerEntries = Object.keys(zip)
    .map((name) => ({ name, m: /^word\/header(\d*)\.xml$/i.exec(name.replace(/^\/+/, '')) }))
    .filter((x) => x.m)
    .sort((a, b) => Number(a.m[1] || 0) - Number(b.m[1] || 0));
  const headerBlocks = [];
  for (const h of headerEntries) {
    const bytes = zipEntry(zip, h.name);
    if (!bytes) continue;
    const hx = decodeTextBuffer(bytes, null).text;
    const hstats = { paragraphs: 0, tables: 0 };
    const hroot = parseXml(hx);
    const hdrEl = firstChildElement(hroot, 'hdr') || firstChildElement(hroot, 'header') || hroot;
    const ht = joinDocxBlocks(docxBlocks(hdrEl, hstats));
    if (ht) {
      const num = h.m[1] || '1';
      headerBlocks.push(`## 页眉 ${num}\n${ht}`);
      stats.headers++;
    }
  }

  const text = [bodyText, ...headerBlocks].filter(Boolean).join('\n\n');
  return {
    text,
    metadata: {
      paragraphs: stats.paragraphs,
      tables: stats.tables,
      headers: stats.headers,
    },
  };
}

// ────────────────────────────────────────────────────────────────────────────
// XLSX
// ────────────────────────────────────────────────────────────────────────────

function colNumberToLetters(num) {
  let n = Math.max(1, Math.floor(num));
  let s = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    s = String.fromCharCode(65 + rem) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

function colLettersToNumber(letters) {
  let n = 0;
  for (const ch of String(letters).toUpperCase()) {
    if (ch < 'A' || ch > 'Z') return 0;
    n = n * 26 + (ch.charCodeAt(0) - 64);
  }
  return n;
}

/** 拼接 <si> / <is> 下的文本（直接 <t> 或富文本 <r><t>；跳过 <rPh> 注音）。 */
function xlsxRichText(node) {
  let out = '';
  const walk = (n) => {
    for (const c of n.children || []) {
      if (typeof c === 'string') continue;
      const name = ln(c.name);
      if (name === 'rph' || name === 'phoneticpr') continue;
      if (name === 't') {
        out += xmlTextDecoded(c);
        continue;
      }
      walk(c);
    }
  };
  walk(node);
  return out;
}

/** 解析 xl/sharedStrings.xml → 字符串数组。 */
function parseSharedStrings(xml) {
  if (!xml) return [];
  const root = parseXml(xml);
  const sst = firstChildElement(root, 'sst') || root;
  return childElements(sst, 'si').map((si) => xlsxRichText(si));
}

/** 把 rels 目标解析成 zip 内路径（baseDir 以 / 结尾，如 'xl/'）。 */
function resolveZipPath(baseDir, target) {
  let t = String(target || '').replace(/\\/g, '/');
  if (t.startsWith('/')) return normalizeZipSegments(t.slice(1));
  return normalizeZipSegments(baseDir + t);
}

function normalizeZipSegments(p) {
  const out = [];
  for (const seg of String(p).split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') out.pop();
    else out.push(seg);
  }
  return out.join('/');
}

function parseXlsxBuffer(buffer, warnings) {
  const zip = readZipEntries(
    buffer,
    (name) => {
      const n = name.replace(/^\/+/, '').toLowerCase();
      return (
        n === 'xl/workbook.xml' ||
        n === 'xl/_rels/workbook.xml.rels' ||
        n === 'xl/sharedstrings.xml' ||
        /^xl\/worksheets\/sheet[^/]*\.xml$/.test(n)
      );
    },
    'XLSX',
  );

  const workbookXml = zipText(zip, 'xl/workbook.xml');
  if (workbookXml === null) {
    throw makeError('XLSX 解析失败：缺少 xl/workbook.xml，文件可能已损坏或不是有效的 XLSX', 'XLSX_INVALID');
  }
  const wbRoot = parseXml(workbookXml);
  const wbEl = firstChildElement(wbRoot, 'workbook') || wbRoot;
  const sheetsEl = firstChildElement(wbEl, 'sheets');
  const sheetNodes = sheetsEl ? childElements(sheetsEl, 'sheet') : childElements(wbEl, 'sheet');

  // rels：rId -> 目标路径
  const rels = new Map();
  const relsXml = zipText(zip, 'xl/_rels/workbook.xml.rels');
  if (relsXml) {
    const relsRoot = parseXml(relsXml);
    const collectRels = (node) => {
      for (const c of node.children || []) {
        if (typeof c === 'string') continue;
        if (ln(c.name) === 'relationship') {
          const id = xmlAttrLocal(c, 'id');
          const target = xmlAttrLocal(c, 'target');
          if (id && target) rels.set(id, target);
        } else {
          collectRels(c);
        }
      }
    };
    collectRels(relsRoot);
  }

  const sharedXml = zipText(zip, 'xl/sharedStrings.xml');
  const shared = parseSharedStrings(sharedXml);
  if (!sharedXml) {
    // 只有出现 t="s" 才值得提示；先不警告，解析时再提示
  }

  const hasSheetFiles = Object.keys(zip).some((k) => /^xl\/worksheets\/sheet[^/]*\.xml$/i.test(k.replace(/^\/+/, '')));
  if (!hasSheetFiles) {
    throw makeError('XLSX 解析失败：未找到任何工作表数据（xl/worksheets/），文件可能已损坏', 'XLSX_INVALID');
  }

  const outSheetBlocks = [];
  const sheetMeta = [];
  let warnedSharedMissing = false;
  let warnedSharedIndex = false;
  let warnedMissingSheet = false;

  for (let si = 0; si < sheetNodes.length; si++) {
    const sn = sheetNodes[si];
    const name = xmlAttrLocal(sn, 'name') || xmlAttrLocal(sn, 'sheetid') || `Sheet${si + 1}`;
    const rid = xmlAttrLocal(sn, 'id');
    let sheetPath = null;
    const target = rid ? rels.get(rid) : undefined;
    if (target) sheetPath = resolveZipPath('xl/', target);
    const candidates = [];
    if (sheetPath) candidates.push(sheetPath);
    candidates.push(`xl/worksheets/sheet${si + 1}.xml`);
    // 最后按 rels 中所有 worksheet 目标碰碰运气（顺序）
    if (!candidates.some((p) => zipEntry(zip, p))) {
      for (const t of rels.values()) {
        const p = resolveZipPath('xl/', t);
        if (/^xl\/worksheets\/sheet[^/]*\.xml$/i.test(p) && !candidates.includes(p)) candidates.push(p);
      }
    }
    let sheetXml = null;
    for (const p of candidates) {
      const b = zipEntry(zip, p);
      if (b) {
        sheetXml = decodeTextBuffer(b, null).text;
        break;
      }
    }
    if (sheetXml === null) {
      if (!warnedMissingSheet) {
        pushWarning(warnings, `部分工作表缺少数据文件（如「${name}」），已跳过`);
        warnedMissingSheet = true;
      }
      sheetMeta.push({ name, rows: 0, skipped: true });
      continue;
    }

    const wsRoot = parseXml(sheetXml);
    const wsEl = firstChildElement(wsRoot, 'worksheet') || wsRoot;
    const sheetData = firstChildElement(wsEl, 'sheetdata');
    const rowNodes = sheetData ? childElements(sheetData, 'row') : [];

    /** @type {Map<number, Map<number,string>>} rowNum -> colNum -> display value */
    const rowMap = new Map();
    let lastRow = 0;
    let nonEmptyRows = 0;

    for (const rowNode of rowNodes) {
      let rowNum = parseInt(xmlAttrLocal(rowNode, 'r') || '', 10);
      if (!Number.isFinite(rowNum) || rowNum <= 0) rowNum = lastRow + 1;
      lastRow = Math.max(lastRow, rowNum);
      const cells = [];
      let lastCol = 0;
      for (const cNode of childElements(rowNode, 'c')) {
        const ref = xmlAttrLocal(cNode, 'r') || '';
        const m = /^([A-Za-z]+)\d*$/.exec(ref);
        let col = m ? colLettersToNumber(m[1]) : 0;
        if (!col) col = lastCol + 1;
        lastCol = Math.max(lastCol, col);

        const type = (xmlAttrLocal(cNode, 't') || 'n').toLowerCase();
        let value = '';
        if (type === 'inlinestr') {
          const isEl = firstChildElement(cNode, 'is');
          value = isEl ? xlsxRichText(isEl) : '';
        } else {
          const vEl = firstChildElement(cNode, 'v');
          const rawV = vEl ? xmlTextDecoded(vEl) : '';
          // 公式单元格：取缓存的 <v>（<f> 本身不重算）；出错值 t="e" 原样展示
          if (type === 's') {
            const idx = Number.parseInt(rawV.trim(), 10);
            if (Number.isInteger(idx) && idx >= 0 && idx < shared.length) {
              value = shared[idx];
            } else {
              if (!sharedXml && !warnedSharedMissing) {
                pushWarning(warnings, 'XLSX 缺少共享字符串表（xl/sharedStrings.xml），部分文本单元格可能无法还原');
                warnedSharedMissing = true;
              } else if (sharedXml && !warnedSharedIndex) {
                pushWarning(warnings, 'XLSX 部分共享字符串索引无效，相关单元格已跳过');
                warnedSharedIndex = true;
              }
              value = '';
            }
          } else if (type === 'b') {
            const b = rawV.trim();
            value = b === '1' ? 'TRUE' : b === '0' ? 'FALSE' : b;
          } else if (type === 'str' || type === 'e' || type === 'd') {
            value = rawV;
          } else {
            // 数字 / t="n" / 缺省：保留原始数值文本；日期序列号不做换算
            value = rawV.trim();
          }
        }
        cells.push({ col, value });
      }
      // 排序并按列号去重（后出现者覆盖）
      const map = new Map();
      for (const c of cells.sort((a, b) => a.col - b.col)) {
        const pretty = String(c.value == null ? '' : c.value)
          .replace(/\r\n?|\n/g, ' ')
          .replace(/\t/g, ' ')
          .replace(/\|/g, '\\|')
          .replace(/\s+/g, ' ')
          .trim();
        if (pretty !== '') map.set(c.col, pretty);
      }
      if (map.size > 0) {
        nonEmptyRows++;
        let rm = rowMap.get(rowNum);
        if (!rm) {
          rm = new Map();
          rowMap.set(rowNum, rm);
        }
        for (const [col, val] of map) rm.set(col, val);
      }
    }

    const lines = [`## 工作表：${name}`];
    const rowNums = [...rowMap.keys()].sort((a, b) => a - b);
    for (const rn of rowNums) {
      const rm = rowMap.get(rn);
      const cols = [...rm.keys()].sort((a, b) => a - b);
      if (!cols.length) continue;
      lines.push(`第${rn}行: ${cols.map((col) => `列${colNumberToLetters(col)}=${rm.get(col)}`).join(' | ')}`);
    }
    outSheetBlocks.push(lines.join('\n'));
    sheetMeta.push({ name, rows: nonEmptyRows });
  }

  if (!sheetNodes.length) {
    pushWarning(warnings, 'XLSX 工作簿中未找到工作表');
  }

  return {
    text: outSheetBlocks.join('\n\n'),
    metadata: {
      sheetCount: sheetMeta.length,
      sheets: sheetMeta.map((s) => s.name),
      rows: sheetMeta.map((s) => s.rows),
    },
  };
}

// ────────────────────────────────────────────────────────────────────────────
// PPTX
// ────────────────────────────────────────────────────────────────────────────

/** 一个 a:p 段落内的文字（a:t / a:br / a:tab；跳过幻灯片页码字段）。 */
function pptParagraphText(p) {
  let out = '';
  const walk = (node) => {
    for (const c of node.children || []) {
      if (typeof c === 'string') continue;
      const n = ln(c.name);
      if (n === 't') {
        out += xmlTextDecoded(c);
        continue;
      }
      if (n === 'br') {
        out += '\n';
        continue;
      }
      if (n === 'tab') {
        out += '\t';
        continue;
      }
      if (n === 'fld') {
        const type = (xmlAttrLocal(c, 'type') || '').toLowerCase();
        if (type === 'slidenum') continue; // 不把自动页码当正文
        walk(c);
        continue;
      }
      if (n === 'p') continue; // 不进入嵌套段落（正常不会出现）
      walk(c);
    }
  };
  walk(p);
  return out;
}

function pptEscapeCell(s) {
  return s.replace(/\|/g, '\\|').replace(/\r?\n/g, ' / ').replace(/[ \t]+/g, ' ').trim();
}

function pptTableLines(tbl) {
  const rows = [];
  for (const tr of childElements(tbl, 'tr')) {
    const cells = [];
    for (const tc of childElements(tr, 'tc')) {
      const paras = [];
      const txBody = firstChildElement(tc, 'txbody');
      const scope = txBody || tc;
      const collectParas = (node) => {
        for (const c of node.children || []) {
          if (typeof c === 'string') continue;
          const n = ln(c.name);
          if (n === 'p') {
            const t = pptParagraphText(c);
            if (t.trim() !== '') paras.push(t.trim());
          } else if (n === 'tbl') {
            // 嵌套表格极少见：忽略（避免递归）
          } else {
            collectParas(c);
          }
        }
      };
      collectParas(scope);
      cells.push(pptEscapeCell(paras.join(' / ')));
    }
    rows.push(cells);
  }
  if (!rows.length) return [];
  const lines = rows.map((cells) => `| ${cells.join(' | ')} |`);
  if (lines.length > 1) {
    const cols = Math.max(1, rows[0].length);
    lines.splice(1, 0, `| ${Array.from({ length: cols }, () => '---').join(' | ')} |`);
  }
  return lines;
}

/**
 * 收集 slide / notesSlide 绘图树里的文本行（按文档顺序）。
 * @param {object} root
 * @param {{ skipPlaceholders?: boolean }} opts
 * @returns {string[]}
 */
function collectPptTextLines(root, opts = {}) {
  const out = [];
  const skipPlaceholders = !!opts.skipPlaceholders;
  const visit = (node) => {
    for (const c of node.children || []) {
      if (typeof c === 'string') continue;
      const n = ln(c.name);
      if (n === 'tbl') {
        out.push(...pptTableLines(c));
        continue;
      }
      if (n === 'p') {
        const t = pptParagraphText(c);
        const cleaned = t.replace(/[ \t]+$/g, '');
        if (cleaned.trim() !== '') {
          for (const line of cleaned.split('\n')) {
            if (line.trim() !== '') out.push(line);
          }
        }
        continue;
      }
      if (n === 'sp' || n === 'pic' || n === 'graphicframe' || n === 'grpsp') {
        if (skipPlaceholders) {
          const ph = findFirstElement(c, 'ph');
          const type = ph ? (xmlAttrLocal(ph, 'type') || '').toLowerCase() : '';
          // 备注页里的页码/页眉/页脚/日期占位符不是讲稿内容
          if (type === 'sldnum' || type === 'hdr' || type === 'ftr' || type === 'dt') continue;
        }
      }
      if (n === 'timing' || n === 'transition') continue;
      visit(c);
    }
  };
  visit(root);
  return out;
}

/** 从 slide 的 .rels 里找 notesSlide 目标（并做同号兜底）。 */
function pptNotesPathForSlide(zip, slideNum, slideRelsPath) {
  const relsText = zipText(zip, slideRelsPath);
  if (relsText) {
    const relsRoot = parseXml(relsText);
    const stack = [relsRoot];
    while (stack.length) {
      const node = stack.pop();
      for (const c of node.children || []) {
        if (typeof c === 'string') continue;
        if (ln(c.name) === 'relationship') {
          const type = xmlAttrLocal(c, 'type') || '';
          if (/\/notesSlide$/i.test(type)) {
            const target = xmlAttrLocal(c, 'target');
            if (target) {
              const p = resolveZipPath('ppt/slides/', target);
              if (zipEntry(zip, p)) return p;
            }
          }
        } else {
          stack.push(c);
        }
      }
    }
  }
  const fallback = `ppt/notesSlides/notesSlide${slideNum}.xml`;
  return zipEntry(zip, fallback) ? fallback : null;
}

function parsePptxBuffer(buffer) {
  const zip = readZipEntries(
    buffer,
    (name) => {
      const n = name.replace(/^\/+/, '');
      return /^ppt\/(presentation\.xml|_rels\/presentation\.xml\.rels|slides\/slide\d+\.xml|slides\/_rels\/slide\d+\.xml\.rels|notesSlides\/notesSlide\d+\.xml)$/i.test(n);
    },
    'PPTX',
  );

  if (zipText(zip, 'ppt/presentation.xml') === null) {
    throw makeError('PPTX 解析失败：缺少 ppt/presentation.xml，文件可能已损坏或不是有效的 PPTX', 'PPTX_INVALID');
  }

  const slideEntries = Object.keys(zip)
    .map((name) => ({ name, m: /^ppt\/slides\/slide(\d+)\.xml$/i.exec(name.replace(/^\/+/, '')) }))
    .filter((x) => x.m)
    .map((x) => ({ name: x.name, num: Number(x.m[1]) }))
    .sort((a, b) => a.num - b.num);

  const slideBlocks = [];
  let notesCount = 0;
  for (const slide of slideEntries) {
    const bytes = zipEntry(zip, slide.name);
    if (!bytes) continue;
    const xml = decodeTextBuffer(bytes, null).text;
    const root = parseXml(xml);
    const lines = collectPptTextLines(root, { skipPlaceholders: false });
    const block = [`## 幻灯片 ${slide.num}`, ...lines].join('\n');

    // 备注（讲稿）
    const notesPath = pptNotesPathForSlide(zip, slide.num, `ppt/slides/_rels/slide${slide.num}.xml.rels`);
    let notesLines = [];
    if (notesPath) {
      const nbytes = zipEntry(zip, notesPath);
      if (nbytes) {
        const nroot = parseXml(decodeTextBuffer(nbytes, null).text);
        notesLines = collectPptTextLines(nroot, { skipPlaceholders: true });
      }
    }
    if (notesLines.length) {
      notesCount++;
      slideBlocks.push(`${block}\n讲稿：${notesLines.join('\n')}`);
    } else {
      slideBlocks.push(block);
    }
  }

  return {
    text: slideBlocks.join('\n\n'),
    metadata: { slideCount: slideEntries.length, notesCount },
  };
}

// ────────────────────────────────────────────────────────────────────────────
// PDF（pdfjs-dist legacy build；仅文字层）
// ────────────────────────────────────────────────────────────────────────────

let pdfjsLoadPromise = null;

function loadPdfjs() {
  if (!pdfjsLoadPromise) {
    pdfjsLoadPromise = import('pdfjs-dist/legacy/build/pdf.mjs').catch((err) => {
      pdfjsLoadPromise = null;
      throw makeError(
        `无法加载 PDF 解析组件（pdfjs-dist）：${err && err.message ? err.message : err}`,
        'PDFJS_LOAD_FAILED',
        err,
      );
    });
  }
  return pdfjsLoadPromise;
}

function resolvePdfjsAssetDir(subdir) {
  try {
    const require = createRequire(import.meta.url);
    const pkgPath = require.resolve('pdfjs-dist/package.json');
    // pdf.js 在非浏览器环境只认正斜杠结尾的 factory URL（Windows 下 path.sep 是 '\'，会报 must include trailing slash）
    const dir = path.join(path.dirname(pkgPath), subdir).replace(/\\/g, '/');
    return dir.endsWith('/') ? dir : `${dir}/`;
  } catch {
    return undefined;
  }
}

/**
 * 把 pdfjs 的 textContent.items 还原为按行文本。
 * 规则：尊重 pdf.js 的 hasEOL；y 基线变化超过字体高度一半则换行；同一行内按 x 间距补空格。
 */
function pdfItemsToText(items) {
  const lines = [];
  let cur = null; // { y, x, endX, height, text }
  let prevHasEOL = false;

  const flush = () => {
    if (!cur) return;
    const t = cur.text.replace(/[ \t]+$/g, '');
    if (t.trim() !== '') {
      for (const line of t.replace(/\r\n?/g, '\n').split('\n')) {
        const cleaned = line.replace(/[ \t]+$/g, '');
        if (cleaned.trim() !== '') lines.push(cleaned);
      }
    }
    cur = null;
  };

  for (const item of items || []) {
    if (!item) continue;
    const str = typeof item.str === 'string' ? item.str : '';
    const tr = Array.isArray(item.transform) ? item.transform : [1, 0, 0, 1, 0, 0];
    const x = Number(tr[4]) || 0;
    const y = Number(tr[5]) || 0;
    const height = Math.abs(Number(item.height) || Number(tr[3]) || 10) || 10;
    const width = Number(item.width) || 0;

    if (str === '') {
      if (item.hasEOL) {
        flush();
        prevHasEOL = true;
      }
      continue;
    }

    if (cur) {
      const dy = Math.abs(y - cur.y);
      const tol = Math.max(2, Math.max(cur.height, height) * 0.55);
      if (prevHasEOL || dy > tol) flush();
    }
    if (!cur) {
      cur = { y, x, endX: x + width, height, text: str };
    } else {
      const gap = x - cur.endX;
      const needSpace =
        gap > Math.max(1, height * 0.2) && !/[ \t]$/.test(cur.text) && !/^[ \t]/.test(str);
      cur.text += (needSpace ? ' ' : '') + str;
      cur.endX = Math.max(cur.endX, x + width);
      cur.height = Math.max(cur.height, height);
    }
    prevHasEOL = !!item.hasEOL;
  }
  flush();
  return lines.join('\n');
}

async function parsePdfBuffer(buffer, options, warnings) {
  const signal = options && options.signal;
  throwIfAborted(signal);
  const maxPages = resolveMaxPdfPages(options);
  const maxTextChars = resolveMaxTextChars(options);
  const pdfjs = await loadPdfjs();
  throwIfAborted(signal);

  const data = new Uint8Array(buffer); // 复制一份，防止 pdf.js 转移底层 ArrayBuffer
  const params = {
    data,
    useWorkerFetch: false,
    isEvalSupported: false,
    disableFontFace: true,
    useSystemFonts: true,
    verbosity: 0,
  };
  // 可选：CMap / 标准字体数据（提升中文等 CJK PDF 的文字提取成功率）；解析失败不影响基本解析
  const cMapUrl = resolvePdfjsAssetDir('cmaps');
  if (cMapUrl) {
    params.cMapUrl = cMapUrl;
    params.cMapPacked = true;
  }
  const standardFontDataUrl = resolvePdfjsAssetDir('standard_fonts');
  if (standardFontDataUrl) params.standardFontDataUrl = standardFontDataUrl;

  let loadingTask = null;
  let doc = null;
  try {
    loadingTask = pdfjs.getDocument(params);
    doc = await loadingTask.promise;
    const totalPages = doc.numPages;
    const extractPages = Math.min(totalPages, maxPages);
    const pageBlocks = [];
    let charsSoFar = 0;
    let hasAnyText = false;
    let pagesExtracted = 0;
    let stoppedEarly = false;

    for (let pageNo = 1; pageNo <= extractPages; pageNo++) {
      throwIfAborted(signal);
      const page = await doc.getPage(pageNo);
      let content;
      try {
        content = await page.getTextContent();
      } finally {
        try { page.cleanup(); } catch { /* ignore */ }
      }
      const pageText = pdfItemsToText(content && content.items);
      pagesExtracted = pageNo;
      if (pageText.trim() !== '') hasAnyText = true;
      const block = pageText.trim() !== '' ? `--- 第 ${pageNo} 页 ---\n${pageText}` : `--- 第 ${pageNo} 页 ---`;
      pageBlocks.push(block);
      charsSoFar += block.length + 2;
      // 已经找到文字且超出上限：不必再解析后续页（最终统一截断）
      if (hasAnyText && charsSoFar > maxTextChars) {
        stoppedEarly = true;
        break;
      }
    }

    if (totalPages > extractPages) {
      pushWarning(
        warnings,
        `PDF 共 ${totalPages} 页，超过页数上限 maxPdfPages（${maxPages}），仅提取前 ${extractPages} 页`,
      );
    }

    const commonMeta = {
      pages: totalPages,
      pagesExtracted,
      pdfjs: true,
    };

    if (!hasAnyText) {
      pushWarning(warnings, '未提取到文字层，可能需要 OCR');
      return { text: '', needsOcr: true, warnings, metadata: commonMeta };
    }

    if (stoppedEarly) {
      // 最终截断 warning 由 finalizeText 统一追加；这里无需额外处理
    }

    return { text: pageBlocks.join('\n\n'), metadata: commonMeta };
  } catch (err) {
    if (err && (err.name === 'AbortError' || err.code === 'ABORT_ERR')) throw err;
    if (err instanceof Error && err.code && String(err.code).startsWith('PDF')) throw err;
    if (err instanceof Error && err.message && err.message.startsWith('PDF ')) throw err;
    const msg = err && err.message ? err.message : String(err || '未知错误');
    throw makeError(`PDF 解析失败：${msg}；文件可能已损坏或已加密`, 'PDF_PARSE_FAILED', err);
  } finally {
    if (doc) {
      try { await doc.destroy(); } catch { /* ignore */ }
    } else if (loadingTask) {
      try { await loadingTask.destroy(); } catch { /* ignore */ }
    }
  }
}

// ────────────────────────────────────────────────────────────────────────────
// 统一入口
// ────────────────────────────────────────────────────────────────────────────

function imageResult(ext, bytes) {
  return {
    text: '',
    needsOcr: true,
    warnings: [`图片文件（${ext || '图片'}）需要 OCR 识别，当前版本仅登记为待 OCR，未提取文字`],
    metadata: { parser: null, ext: ext || '', bytes: bytes || 0, kind: 'image' },
  };
}

function unsupportedError(c) {
  return makeError(
    `不支持的文件类型：${c.reason || '无法识别文件类型'}`,
    'UNSUPPORTED_FORMAT',
  );
}

/**
 * 从 Buffer 解析（不读盘）。
 * @param {Buffer|Uint8Array|ArrayBuffer} buffer
 * @param {string} ext 扩展名（'.txt' / 'txt'）或文件名（'notes.md' / 'C:\\x\\a.docx'）
 * @param {{maxTextChars?:number, maxPdfPages?:number, signal?:AbortSignal}} [options]
 * @returns {Promise<{text:string, needsOcr?:boolean, warnings?:string[], metadata?:object}>}
 */
export async function parseBuffer(buffer, ext, options = {}) {
  throwIfAborted(options && options.signal);
  const cls = classifyTarget(typeof ext === 'string' ? ext : '', true);
  if (cls.status === 'unsupported') throw unsupportedError(cls);

  let bytes;
  try {
    bytes = toUint8Array(buffer);
  } catch (err) {
    throw makeError(`解析失败：${err.message}`, 'BAD_BUFFER', err);
  }
  const extOut = cls.ext || '';

  if (cls.status === 'needs_ocr') return imageResult(extOut, bytes.length);

  const warnings = [];
  const opt = options || {};
  let raw;
  let metadata = {};

  switch (cls.parser) {
    case 'plain': {
      const r = parsePlain(bytes, warnings);
      raw = r.text;
      metadata = r.metadata;
      break;
    }
    case 'html': {
      const r = parseHtmlBuffer(bytes, warnings);
      raw = r.text;
      metadata = r.metadata;
      break;
    }
    case 'docx': {
      const r = parseDocxBuffer(bytes, warnings);
      raw = r.text;
      metadata = r.metadata;
      break;
    }
    case 'xlsx': {
      const r = parseXlsxBuffer(bytes, warnings);
      raw = r.text;
      metadata = r.metadata;
      break;
    }
    case 'pptx': {
      const r = parsePptxBuffer(bytes, warnings);
      raw = r.text;
      metadata = r.metadata;
      break;
    }
    case 'pdf': {
      const r = await parsePdfBuffer(bytes, opt, warnings);
      if (r.needsOcr) {
        // 空文字层：text 必须是 ''（不含页分隔符），保留 warnings / metadata
        return {
          text: '',
          needsOcr: true,
          warnings,
          metadata: { parser: 'pdf', ext: extOut, bytes: bytes.length, ...r.metadata },
        };
      }
      raw = r.text;
      metadata = r.metadata;
      break;
    }
    default:
      throw unsupportedError(cls);
  }

  throwIfAborted(opt.signal);
  const { text, truncated } = finalizeText(raw, warnings, opt);
  metadata = { parser: cls.parser, ext: extOut, bytes: bytes.length, ...metadata };
  if (truncated) metadata.truncated = true;
  const out = { text };
  if (warnings.length) out.warnings = warnings;
  out.metadata = metadata;
  return out;
}

/**
 * 解析磁盘文件（只读；不写原始文件、不改时间/内容）。
 * 对图片返回 needsOcr 结果（不读图片内容）；对不支持格式抛 Error（应先 classifyFile 拦截）。
 * @param {string} filePath
 * @param {{maxTextChars?:number, maxPdfPages?:number, signal?:AbortSignal}} [options]
 */
export async function parseFile(filePath, options = {}) {
  throwIfAborted(options && options.signal);
  const cls = classifyTarget(filePath, false);
  if (cls.status === 'unsupported') throw unsupportedError(cls);

  if (cls.status === 'needs_ocr') {
    let bytes = 0;
    try {
      const st = await stat(filePath);
      bytes = st.size;
    } catch {
      // 图片不解析内容：stat 失败也无妨（真正读文件失败由调用方/扫描阶段发现）
    }
    return imageResult(cls.ext, bytes);
  }

  let buffer;
  try {
    buffer = await readFile(filePath);
  } catch (err) {
    throw makeError(
      `读取文件失败：${filePath}（${err && err.code ? err.code : err && err.message ? err.message : err}）`,
      'FILE_READ_FAILED',
      err,
    );
  }
  throwIfAborted(options && options.signal);
  return parseBuffer(buffer, filePath, options);
}

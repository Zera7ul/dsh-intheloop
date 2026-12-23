/**
 * 解析器单测（全离线，node:test + node:assert/strict）。
 *
 * 运行：node --test packages/knowledge-core/test/parsers.test.mjs
 *
 * 夹具：所有二进制夹具（DOCX/XLSX/PPTX/PDF）均由 ./fixtures/build-fixtures.mjs 程序化生成，
 * 不依赖外部样本文件；before() 里写入 ./fixtures/generated/，测试只读生成的夹具。
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { zipSync } from 'fflate';

import {
  SUPPORTED_EXTENSIONS,
  IMAGE_EXTENSIONS,
  DEFAULT_MAX_TEXT_CHARS,
  DEFAULT_MAX_PDF_PAGES,
  classifyFile,
  parseFile,
  parseBuffer,
} from '../src/parsers.js';
import {
  writeFixtures,
  buildPdf,
  buildSampleDocx,
  buildSampleXlsx,
  buildSamplePptx,
  buildZipOverEntryLimit,
  buildZipOverSizeLimit,
  SAMPLE_TXT,
  SAMPLE_HTML,
  SAMPLE_MD,
} from './fixtures/build-fixtures.mjs';

/** @type {Record<string, string>} 夹具名 → 绝对路径 */
let F;
before(() => {
  F = writeFixtures();
});

// ────────────────────────────────────────────────────────────────────────────
// 期望文本（与 build-fixtures.mjs 的夹具一一对应）
// ────────────────────────────────────────────────────────────────────────────

const TXT_EXPECTED = [
  '知无不言 · 项目笔记',
  '第一行中文内容，包含 & < > 符号。',
  '',
  '第二段：CRLF 行尾应转为 LF。',
  '最后一行。',
].join('\n');

const HTML_EXPECTED = [
  '# 知无不言 & 知识库',
  '',
  '这是一段加粗文字，包含 <标签> 与 "引号"。',
  '',
  '## 功能列表',
  '',
  '- 来源可追溯',
  '- 人工确认后入库 （草稿机制）',
  '',
  '1. 第一步',
  '2. 第二步',
  '',
  '### 数据表格',
  '',
  '| 名称 | 数量 |',
  '| --- | --- |',
  '| 苹果 | 3 |',
  '| 香蕉 | 5 |',
  '',
  '第一行',
  '第二行',
  '',
  'const x = 1 && 2;',
  'console.log(x < 3);',
  '',
  '末尾段落 结束。',
].join('\n');

const DOCX_EXPECTED = [
  '知无不言 项目周报',
  '第一段：Hello \tworld',
  '换行后的文字',
  '实体：A & B < C新增的修订内容',
  '| 姓名 | 部门 |',
  '| --- | --- |',
  '| 张三 | 研发部 |',
  '| 李四 | 产品部 |',
  '结尾段落',
  '',
  '## 页眉 1',
  '机密页眉 · 内部资料',
].join('\n');

const XLSX_EXPECTED = [
  '## 工作表：汇总',
  '第1行: 列A=姓名 | 列B=年龄 | 列C=备注 | 列D=富文本单元格',
  '第2行: 列A=张三 | 列B=42 | 列C=内联文本 | 列D=TRUE | 列E=#DIV/0!',
  '第4行: 列A=30 | 列C=AB | 列D=3.14',
  '第5行: 列A=李四 | 列B=28 | 列C=内联富文本',
  '第10行: 列A=备注',
  '',
  '## 工作表：明细',
  '第1行: 列A=编号 | 列B=说明 | 列C=数值',
  '第2行: 列A=1 | 列B=姓名 | 列C=99',
  '第3行: 列A=2 | 列B=富文本单元格 | 列C=FALSE',
].join('\n');

const PPTX_EXPECTED = [
  '## 幻灯片 1',
  '季度工作汇报',
  '第一点：营收增长',
  '第二点：客户留存',
  '| 指标 | 数值 |',
  '| --- | --- |',
  '| 营收 | 1200 万 |',
  '组合内文字',
  '讲稿：今天先回顾季度目标。',
  '再讲下季度计划。',
  '',
  '## 幻灯片 2',
  '第二页：计划与风险',
  '风险：交付周期',
  '',
  '## 幻灯片 10',
  '第十页：附录',
  'THANKS',
].join('\n');

const PDF_EXPECTED = [
  '--- 第 1 页 ---',
  'In The Loop Knowledge Base',
  'Hello PDF, line two (with parens)',
  'Third line: A & B and 100% coverage',
  '',
  '--- 第 2 页 ---',
  'Page two: second page content',
  'Final line on page two',
].join('\n');

/** 断言 rejects 并检查 err.code / message。 */
async function rejectsWith(promise, code, messageRe) {
  await assert.rejects(promise, (err) => {
    assert.ok(err instanceof Error, '应以 Error 拒绝');
    if (code) assert.equal(err.code, code, `err.code 应为 ${code}（实际 ${err.code}: ${err.message}）`);
    if (messageRe) assert.match(err.message, messageRe);
    return true;
  });
}

// ────────────────────────────────────────────────────────────────────────────
// 1. 导出与常量
// ────────────────────────────────────────────────────────────────────────────

describe('导出接口与常量', () => {
  it('SUPPORTED_EXTENSIONS 是小写带点的 Set，覆盖文本/代码/Office/PDF', () => {
    assert.ok(SUPPORTED_EXTENSIONS instanceof Set);
    for (const ext of SUPPORTED_EXTENSIONS) {
      assert.equal(ext, ext.toLowerCase(), `扩展名应小写: ${ext}`);
      assert.ok(ext.startsWith('.'), `扩展名应带点: ${ext}`);
      assert.ok(!IMAGE_EXTENSIONS.has(ext), `SUPPORTED 不应混入图片: ${ext}`);
    }
    const mustHave = [
      // 纯文本
      '.txt', '.md', '.markdown', '.mdx', '.csv', '.tsv', '.log',
      // 常见代码/配置
      '.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '.py', '.java', '.c', '.cpp', '.h', '.cs', '.go', '.rs', '.rb', '.php', '.swift', '.kt', '.sh', '.ps1', '.sql', '.json', '.yaml', '.yml', '.toml', '.ini', '.css', '.scss', '.vue', '.xml', '.properties', '.bat', '.cmd',
      // HTML / Office / PDF
      '.html', '.htm', '.docx', '.xlsx', '.pptx', '.pdf',
    ];
    for (const ext of mustHave) assert.ok(SUPPORTED_EXTENSIONS.has(ext), `缺少扩展名 ${ext}`);
    assert.ok(!SUPPORTED_EXTENSIONS.has('.doc'));
    assert.ok(!SUPPORTED_EXTENSIONS.has('.png'));
  });

  it('IMAGE_EXTENSIONS 是 8 个图片扩展名（小写带点）', () => {
    assert.ok(IMAGE_EXTENSIONS instanceof Set);
    assert.deepEqual(
      [...IMAGE_EXTENSIONS].sort(),
      ['.bmp', '.gif', '.jpeg', '.jpg', '.png', '.tif', '.tiff', '.webp'].sort(),
    );
  });

  it('默认上限常量符合约定（600000 字符 / 500 页）', () => {
    assert.equal(DEFAULT_MAX_TEXT_CHARS, 600000);
    assert.equal(DEFAULT_MAX_PDF_PAGES, 500);
  });
});

// ────────────────────────────────────────────────────────────────────────────
// 2. classifyFile
// ────────────────────────────────────────────────────────────────────────────

describe('classifyFile：支持的格式分组', () => {
  it('所有 SUPPORTED_EXTENSIONS：supported + 正确 parser（大小写不敏感）', () => {
    const parserOf = (ext) => {
      if (ext === '.html' || ext === '.htm') return 'html';
      if (ext === '.docx') return 'docx';
      if (ext === '.xlsx') return 'xlsx';
      if (ext === '.pptx') return 'pptx';
      if (ext === '.pdf') return 'pdf';
      return 'plain';
    };
    for (const ext of SUPPORTED_EXTENSIONS) {
      for (const variant of [ext, ext.toUpperCase()]) {
        const r = classifyFile(`资料/测试文件${variant}`);
        assert.equal(r.status, 'supported', `${variant} 应 supported`);
        assert.equal(r.parser, parserOf(ext), `${variant} parser`);
        assert.equal('reason' in r, false, 'supported 不应带 reason');
      }
    }
  });

  it('纯文本 / 代码扩展名归为 plain', () => {
    for (const ext of ['.txt', '.md', '.markdown', '.mdx', '.csv', '.json', '.ts', '.py', '.yaml', '.toml', '.ini', '.log', '.sql', '.xml', '.properties']) {
      const r = classifyFile('notes' + ext);
      assert.deepEqual(r, { status: 'supported', parser: 'plain' }, ext);
    }
  });

  it('HTML / DOCX / XLSX / PPTX / PDF 映射正确（含大写与含点目录）', () => {
    assert.deepEqual(classifyFile('page.HTML'), { status: 'supported', parser: 'html' });
    assert.deepEqual(classifyFile('page.htm'), { status: 'supported', parser: 'html' });
    assert.deepEqual(classifyFile('C:\\Users\\demo.v2\\报告.DOCX'), { status: 'supported', parser: 'docx' });
    assert.deepEqual(classifyFile('/home/a.b/表.XLSX'), { status: 'supported', parser: 'xlsx' });
    assert.deepEqual(classifyFile('deck.Pptx'), { status: 'supported', parser: 'pptx' });
    assert.deepEqual(classifyFile('paper.PDF'), { status: 'supported', parser: 'pdf' });
  });

  it('无扩展名文本文件名白名单：README/LICENSE/Makefile/Dockerfile/.gitignore/.env.local', () => {
    for (const name of ['README', 'readme', 'LICENSE', 'Makefile', 'Dockerfile', '.gitignore', '.env', '.env.local', '.env.production']) {
      const r = classifyFile(name);
      assert.equal(r.status, 'supported', name);
      assert.equal(r.parser, 'plain', name);
    }
    const r = classifyFile('docs/README');
    assert.equal(r.status, 'supported');
    assert.equal(r.parser, 'plain');
  });

  it('仅末尾扩展名生效（不会被目录名点号干扰）', () => {
    assert.equal(classifyFile('C:\\a.b\\c\\notes').status, 'unsupported');
    assert.equal(classifyFile('C:\\a.b\\c\\notes.MD').parser, 'plain');
    assert.equal(classifyFile('archive.tar.gz').status, 'unsupported');
  });
});

describe('classifyFile：图片 needs_ocr', () => {
  it('8 种图片（含大小写）→ needs_ocr，parser=null，中文 reason 提到 OCR', () => {
    for (const ext of IMAGE_EXTENSIONS) {
      for (const variant of [ext, ext.toUpperCase()]) {
        const r = classifyFile('图片/scan' + variant);
        assert.equal(r.status, 'needs_ocr', variant);
        assert.equal(r.parser, null);
        assert.equal(typeof r.reason, 'string');
        assert.match(r.reason, /OCR/);
        assert.match(r.reason, /图片/);
      }
    }
    assert.equal(classifyFile('photo.JPEG').status, 'needs_ocr');
    assert.equal(classifyFile('photo.jpg').status, 'needs_ocr');
    assert.equal(classifyFile('photo.gif').status, 'needs_ocr');
  });
});

describe('classifyFile：不支持的格式', () => {
  it('旧版 Office / WPS → unsupported，中文 reason 指向另存为新格式', () => {
    const cases = [
      ['.doc', /旧版 Office/, /\.docx/],
      ['.xls', /旧版 Office/, /\.xlsx/],
      ['.ppt', /旧版 Office/, /\.pptx/],
      ['.wps', /WPS/, /\.docx/],
    ];
    for (const [ext, reA, reB] of cases) {
      const r = classifyFile('legacy' + ext);
      assert.equal(r.status, 'unsupported', ext);
      assert.equal(r.parser, null);
      assert.equal(typeof r.reason, 'string');
      assert.match(r.reason, reA);
      assert.match(r.reason, reB);
      assert.match(r.reason, /后续版本/);
    }
  });

  it('XMind / 压缩包 → unsupported，中文 reason 说明暂不支持', () => {
    for (const [ext, re] of [
      ['.xmind', /XMind/],
      ['.zip', /压缩包/],
      ['.rar', /压缩包/],
      ['.7z', /压缩包/],
      ['.tar.gz', /压缩包/],
    ]) {
      const r = classifyFile('bundle' + ext);
      assert.equal(r.status, 'unsupported', ext);
      assert.equal(r.parser, null);
      assert.equal(typeof r.reason, 'string');
      assert.match(r.reason, re);
    }
  });

  it('未知扩展名 → unsupported 且 reason 里带扩展名', () => {
    for (const ext of ['.xyz', '.qwerty', '.lock']) {
      const r = classifyFile('mystery' + ext);
      assert.equal(r.status, 'unsupported');
      assert.equal(r.parser, null);
      assert.match(r.reason, /暂不支持/);
      assert.ok(r.reason.includes(ext), `reason 应包含 ${ext}: ${r.reason}`);
    }
  });

  it('无扩展名的未知文件 → unsupported，reason 提示无扩展名', () => {
    for (const name of ['blob', 'data123', 'C:\\dir\\somefile']) {
      const r = classifyFile(name);
      assert.equal(r.status, 'unsupported', name);
      assert.equal(r.parser, null);
      assert.match(r.reason, /无扩展名/);
    }
    const empty = classifyFile('');
    assert.equal(empty.status, 'unsupported');
    assert.equal(empty.parser, null);
    assert.equal(typeof empty.reason, 'string');
    assert.ok(empty.reason.length > 0);
  });

  it('返回结构稳定：supported 无 reason；needs_ocr/unsupported 有非空 reason', () => {
    for (const p of ['a.md', 'a.html', 'a.docx', 'a.xlsx', 'a.pptx', 'a.pdf', 'a.png', 'a.doc', 'a.xyz', 'blob']) {
      const r = classifyFile(p);
      assert.deepEqual(Object.keys(r).sort(), r.status === 'supported' ? ['parser', 'status'] : ['parser', 'reason', 'status']);
      assert.ok(r.status === 'supported' || r.status === 'needs_ocr' || r.status === 'unsupported');
      assert.ok(r.parser === null || ['plain', 'html', 'docx', 'xlsx', 'pptx', 'pdf'].includes(r.parser));
    }
  });
});

// ────────────────────────────────────────────────────────────────────────────
// 3. 纯文本 / 编码
// ────────────────────────────────────────────────────────────────────────────

describe('纯文本：解码、BOM、换行与 NUL', () => {
  it('UTF-8 BOM + CRLF + 中文：去 BOM、CRLF→LF、保留行结构', async () => {
    const r = await parseFile(F['sample.txt']);
    assert.equal(r.text, TXT_EXPECTED);
    assert.ok(!r.text.includes('\r'));
    assert.ok(!r.text.startsWith('\uFEFF'));
    assert.equal(r.text.split('\n').length, 5);
    assert.equal(r.needsOcr, undefined);
    assert.equal(r.warnings, undefined);
    assert.equal(r.metadata.parser, 'plain');
    assert.equal(r.metadata.ext, '.txt');
    assert.equal(r.metadata.encoding, 'utf-8-bom');
    assert.equal(r.metadata.bytes, Buffer.byteLength(SAMPLE_TXT));
    assert.equal(r.metadata.truncated, undefined);
  });

  it('UTF-16LE BOM 兼容（CRLF→LF）', async () => {
    const buf = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('UTF16 文本\r\n第二行', 'utf16le')]);
    const r = await parseBuffer(buf, '.txt');
    assert.equal(r.text, 'UTF16 文本\n第二行');
    assert.equal(r.metadata.encoding, 'utf-16le');
    assert.equal(r.metadata.parser, 'plain');
  });

  it('UTF-16BE BOM 兼容（CRLF→LF）', async () => {
    const le = Buffer.from('BE 中文\r\nline2', 'utf16le');
    const be = Buffer.alloc(le.length);
    for (let i = 0; i + 1 < le.length; i += 2) {
      be[i] = le[i + 1];
      be[i + 1] = le[i];
    }
    const r = await parseBuffer(Buffer.concat([Buffer.from([0xfe, 0xff]), be]), '.txt');
    assert.equal(r.text, 'BE 中文\nline2');
    assert.equal(r.metadata.encoding, 'utf-16be');
  });

  it('NUL 字节不进入结果（避免二进制垃圾）', async () => {
    const r = await parseBuffer(Buffer.from('abc\u0000def\nnext\u0000line', 'utf8'), '.txt');
    assert.ok(!r.text.includes('\u0000'));
    assert.equal(r.text, 'abcdef\nnextline');
  });

  it('空文本 → text 为 ""，不抛错', async () => {
    const r = await parseBuffer(Buffer.alloc(0), '.txt');
    assert.equal(r.text, '');
    assert.equal(r.metadata.parser, 'plain');
    assert.equal(r.metadata.bytes, 0);
    assert.equal(r.warnings, undefined);
  });

  it('代码/配置类扩展名按纯文本保留原样（含缩进、中文注释、CRLF 归一）', async () => {
    const src = 'const a = 1; // 注释\r\n\treturn a < 2 && a > 0;\r\n';
    for (const ext of ['a.ts', 'A.TSX', '.py', 'C:\\proj\\main.go']) {
      const r = await parseBuffer(Buffer.from(src, 'utf8'), ext);
      assert.equal(r.metadata.parser, 'plain');
      assert.equal(r.text, 'const a = 1; // 注释\n\treturn a < 2 && a > 0;');
    }
    const readme = await parseFile(F['README']);
    assert.equal(readme.metadata.parser, 'plain');
    assert.equal(readme.metadata.ext, '');
    assert.match(readme.text, /知无不言 README/);
  });

  it('Markdown 原样保留（不渲染）', async () => {
    const r = await parseBuffer(Buffer.from(SAMPLE_MD, 'utf8'), '.md');
    assert.equal(r.text, SAMPLE_MD.replace(/\n$/, ''));
  });

  it('parseFile 只读：内容与 mtime 不变', async () => {
    const beforeStat = await stat(F['sample.txt']);
    const rawBefore = await readFile(F['sample.txt']);
    const r = await parseFile(F['sample.txt']);
    const afterStat = await stat(F['sample.txt']);
    const rawAfter = await readFile(F['sample.txt']);
    assert.equal(r.text, TXT_EXPECTED);
    assert.ok(rawBefore.equals(rawAfter));
    assert.equal(afterStat.size, beforeStat.size);
    assert.equal(afterStat.mtimeMs, beforeStat.mtimeMs);
  });
});

// ────────────────────────────────────────────────────────────────────────────
// 4. HTML
// ────────────────────────────────────────────────────────────────────────────

describe('HTML：去标签、保留结构、实体解码', () => {
  it('SAMPLE_HTML：标题/段落/列表/表格/br/pre 完整且格式正确', async () => {
    const r = await parseFile(F['sample.html']);
    assert.equal(r.text, HTML_EXPECTED);
    assert.equal(r.needsOcr, undefined);
    assert.equal(r.warnings, undefined);
    assert.equal(r.metadata.parser, 'html');
    assert.equal(r.metadata.ext, '.html');
    assert.equal(r.metadata.encoding, 'utf-8');
    assert.equal(r.metadata.bytes, Buffer.byteLength(SAMPLE_HTML));
  });

  it('script/style/noscript/template/svg 的内容被移除，属性文本不泄漏', async () => {
    const r = await parseFile(F['sample.html']);
    const t = r.text;
    for (const secret of ['SECRET_SCRIPT', 'SECRET_STYLE', 'SECRET_NOSCRIPT', 'SECRET_TEMPLATE', 'SECRET_SVG', 'SECRET_INLINE_SCRIPT', 'SECRET_ATTR', '.secret-style']) {
      assert.ok(!t.includes(secret), `不应包含 ${secret}`);
    }
    assert.ok(!t.includes('不应出现的脚本'));
    assert.ok(!t.includes('不应出现'));
    assert.ok(!t.includes('<p>') && !t.includes('</p>'), '不应保留 p 标签');
    assert.ok(!t.includes('<strong') && !t.includes('</strong>'));
    assert.ok(!t.includes('<script') && !t.includes('<style'));
    assert.ok(!t.includes('<td') && !t.includes('<table'));
  });

  it('实体解码：&amp; &lt; &gt; &quot; 及中文正文正确', async () => {
    const r = await parseBuffer(Buffer.from('<p>A &amp; B &lt;tag&gt; &quot;q&quot; &#20013;&#25991;</p>', 'utf8'), '.html');
    assert.equal(r.text, 'A & B <tag> "q" 中文');
  });

  it('不完整/未闭合 HTML 仍能尽力提取，不抛错', async () => {
    const r = await parseBuffer(Buffer.from('<h1>标题<p>第一段<p>第二段 &amp; 未闭合', 'utf8'), '.html');
    assert.match(r.text, /# 标题/);
    assert.match(r.text, /第一段/);
    assert.match(r.text, /第二段 & 未闭合/);
    assert.ok(!r.text.includes('<p>'));
  });

  it('空 HTML / 仅脚本样式 → text 为 ""，不抛错', async () => {
    const empty = await parseBuffer(Buffer.from('<html><head><title>t</title></head><body>   \n </body></html>', 'utf8'), '.html');
    assert.equal(empty.text, '');
    assert.equal(empty.metadata.parser, 'html');
    const onlyCode = await parseBuffer(Buffer.from('<div><script>alert(1)</script><style>.a{color:red}</style></div>', 'utf8'), '.html');
    assert.equal(onlyCode.text, '');
  });

  it('.htm 与 parseBuffer 大写扩展名一致', async () => {
    const html = Buffer.from('<h2>小标题</h2><ul><li>一</li><li>二</li></ul><p>正文</p>', 'utf8');
    for (const ext of ['.htm', '.HTM', 'page.HTML', 'C:\\docs\\page.html']) {
      const r = await parseBuffer(html, ext);
      assert.equal(r.metadata.parser, 'html');
      assert.equal(r.text, '## 小标题\n\n- 一\n- 二\n\n正文');
    }
  });
});

// ────────────────────────────────────────────────────────────────────────────
// 5. DOCX
// ────────────────────────────────────────────────────────────────────────────

describe('DOCX：段落、表格、修订、页眉', () => {
  it('SAMPLE_DOCX 全文精确匹配（中文、tab、br、&<> 实体、表格、页眉）', async () => {
    const r = await parseFile(F['sample.docx']);
    assert.equal(r.text, DOCX_EXPECTED);
    assert.equal(r.needsOcr, undefined);
    assert.equal(r.warnings, undefined);
    assert.equal(r.metadata.parser, 'docx');
    assert.equal(r.metadata.ext, '.docx');
    assert.equal(r.metadata.bytes, (await stat(F['sample.docx'])).size);
    assert.equal(r.metadata.tables, 1);
    assert.equal(r.metadata.headers, 1);
    assert.equal(r.metadata.paragraphs, 10);
  });

  it('不含 XML 标签；w:tab 为 \\t；w:del 删除修订被跳过；w:ins 保留', async () => {
    const { text } = await parseFile(F['sample.docx']);
    for (const noise of ['<w:', '</w:', '<w:t', 'w:val', 'xmlns', 'w:delText', 'w:tbl>']) {
      assert.ok(!text.includes(noise), `不应包含 XML 噪音 ${noise}`);
    }
    assert.ok(text.includes('第一段：Hello \tworld'), 'tab 应转为 \\t');
    assert.ok(text.includes('换行后的文字'), 'w:br 应换行');
    assert.ok(!text.includes('已删除的修订内容'), 'w:del 应跳过');
    assert.ok(text.includes('新增的修订内容'), 'w:ins 应保留');
    assert.ok(text.includes('实体：A & B < C'), 'XML 实体应解码');
    assert.ok(text.includes('| 张三 | 研发部 |'));
    assert.ok(text.includes('## 页眉 1'));
    assert.ok(text.includes('机密页眉 · 内部资料'));
  });

  it('空 DOCX → text=""，metadata 计数为 0', async () => {
    const r = await parseFile(F['empty.docx']);
    assert.equal(r.text, '');
    assert.equal(r.warnings, undefined);
    assert.equal(r.metadata.parser, 'docx');
    assert.equal(r.metadata.paragraphs, 0);
    assert.equal(r.metadata.tables, 0);
    assert.equal(r.metadata.headers, 0);
  });

  it('XML 非法（w:t 未闭合）仍尽力提取可读文字，不抛错', async () => {
    const r = await parseFile(F['malformed.docx']);
    assert.equal(r.text, '残缺但可提取\n第二段 & 仍然可读');
    assert.equal(r.metadata.parser, 'docx');
  });

  it('parseBuffer 接受 Uint8Array / ArrayBuffer，结果与 parseFile 一致', async () => {
    const buf = buildSampleDocx();
    const u8 = new Uint8Array(buf);
    const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    const viaFile = await parseFile(F['sample.docx']);
    const viaU8 = await parseBuffer(u8, 'sample.DOCX');
    const viaAb = await parseBuffer(ab, '.docx');
    assert.equal(viaU8.text, viaFile.text);
    assert.equal(viaAb.text, viaFile.text);
    assert.equal(viaU8.metadata.parser, 'docx');
    assert.equal(viaAb.metadata.ext, '.docx');
  });

  it('不是 ZIP → ZIP_INVALID 明确报错', async () => {
    await rejectsWith(parseBuffer(Buffer.from('definitely not a docx zip'), '.docx'), 'ZIP_INVALID', /DOCX.*解压失败/);
  });

  it('ZIP 缺 word/document.xml → DOCX_INVALID', async () => {
    const zip = Buffer.from(zipSync({ 'word/header1.xml': Buffer.from('<w:hdr/>', 'utf8') }));
    await rejectsWith(parseBuffer(zip, '.docx'), 'DOCX_INVALID', /缺少 word\/document\.xml/);
  });

  it('ZIP 条目数 / 解压后大小超限 → ZIP_LIMIT（不真正解压大文件）', async () => {
    await rejectsWith(parseBuffer(buildZipOverEntryLimit(), '.docx'), 'ZIP_LIMIT', /条目数超过上限（20000）/);
    await rejectsWith(parseBuffer(buildZipOverSizeLimit(), '.xlsx'), 'ZIP_LIMIT', /150 MB/);
    await rejectsWith(parseBuffer(buildZipOverSizeLimit(), '.pptx'), 'ZIP_LIMIT', /150 MB/);
  });
});

// ────────────────────────────────────────────────────────────────────────────
// 6. XLSX
// ────────────────────────────────────────────────────────────────────────────

describe('XLSX：多 sheet、共享/内联字符串、数字/布尔/错误/公式缓存值', () => {
  it('SAMPLE_XLSX 全文精确匹配（2 个 sheet，行号与列字母正确）', async () => {
    const r = await parseFile(F['sample.xlsx']);
    assert.equal(r.text, XLSX_EXPECTED);
    assert.equal(r.needsOcr, undefined);
    assert.equal(r.warnings, undefined);
    assert.equal(r.metadata.parser, 'xlsx');
    assert.equal(r.metadata.ext, '.xlsx');
    assert.equal(r.metadata.sheetCount, 2);
    assert.deepEqual(r.metadata.sheets, ['汇总', '明细']);
    assert.deepEqual(r.metadata.rows, [5, 3]);
    assert.equal(r.metadata.bytes, (await stat(F['sample.xlsx'])).size);
  });

  it('每个 sheet 以 `## 工作表：<name>` 开头，按 workbook 顺序输出', async () => {
    const { text } = await parseFile(F['sample.xlsx']);
    const lines = text.split('\n');
    assert.equal(lines.filter((l) => l.startsWith('## 工作表：')).join('|'), '## 工作表：汇总|## 工作表：明细');
    assert.ok(lines.indexOf('## 工作表：汇总') < lines.indexOf('第1行: 列A=姓名 | 列B=年龄 | 列C=备注 | 列D=富文本单元格'));
    assert.ok(lines.indexOf('## 工作表：明细') < lines.indexOf('第1行: 列A=编号 | 列B=说明 | 列C=数值'));
  });

  it('sharedStrings：纯文本与富文本 run 拼接；inlineStr 支持普通与富文本；空行跳过', async () => {
    const { text } = await parseFile(F['sample.xlsx']);
    assert.ok(text.includes('列D=富文本单元格'));
    assert.ok(text.includes('列C=内联文本'));
    assert.ok(text.includes('列C=内联富文本'));
    const [summarySheet, detailSheet] = text.split('## 工作表：明细');
    assert.ok(!summarySheet.includes('第3行'), '汇总表空的第 3 行应跳过');
    assert.ok(detailSheet.includes('第3行: 列A=2 | 列B=富文本单元格 | 列C=FALSE'), '明细表的第 3 行非空，应保留');
    assert.ok(text.includes('第10行: 列A=备注'), '稀疏行保留真实行号');
  });

  it('数字 / 布尔 / 错误值 / 公式缓存值 / 稀疏单元格', async () => {
    const { text } = await parseFile(F['sample.xlsx']);
    assert.ok(text.includes('第2行: 列A=张三 | 列B=42 | 列C=内联文本 | 列D=TRUE | 列E=#DIV/0!'));
    assert.ok(text.includes('第4行: 列A=30 | 列C=AB | 列D=3.14'), '公式取缓存值，缺列不占位');
    assert.ok(text.includes('第5行: 列A=李四 | 列B=28 | 列C=内联富文本'));
    assert.ok(!text.includes('SUM('), '不应输出公式本身');
  });

  it('无 sharedStrings 的最小工作簿也能解析', async () => {
    const r = await parseFile(F['inline-only.xlsx']);
    assert.equal(r.text, '## 工作表：唯一表\n第1行: 列A=纯内联 | 列B=7');
    assert.equal(r.metadata.sheetCount, 1);
    assert.deepEqual(r.metadata.sheets, ['唯一表']);
    assert.deepEqual(r.metadata.rows, [1]);
  });

  it('parseBuffer 大小写扩展名 / 路径扩展名一致', async () => {
    const buf = buildSampleXlsx();
    const r = await parseBuffer(buf, 'C:\\tmp\\SAMPLE.XLSX');
    assert.equal(r.text, XLSX_EXPECTED);
    assert.equal(r.metadata.parser, 'xlsx');
    assert.equal(r.metadata.ext, '.xlsx');
  });

  it('缺 xl/workbook.xml → XLSX_INVALID；不是 ZIP → ZIP_INVALID', async () => {
    const zip = Buffer.from(zipSync({ 'xl/sharedStrings.xml': Buffer.from('<sst/>', 'utf8') }));
    await rejectsWith(parseBuffer(zip, '.xlsx'), 'XLSX_INVALID', /缺少 xl\/workbook\.xml/);
    await rejectsWith(parseBuffer(Buffer.from('not-a-zip'), '.xlsx'), 'ZIP_INVALID', /XLSX.*解压失败/);
  });
});

// ────────────────────────────────────────────────────────────────────────────
// 7. PPTX
// ────────────────────────────────────────────────────────────────────────────

describe('PPTX：幻灯片顺序、文本 run、表格、组合、备注', () => {
  it('SAMPLE_PPTX 全文精确匹配（按 slide 数字顺序 1→2→10）', async () => {
    const r = await parseFile(F['sample.pptx']);
    assert.equal(r.text, PPTX_EXPECTED);
    assert.equal(r.needsOcr, undefined);
    assert.equal(r.warnings, undefined);
    assert.equal(r.metadata.parser, 'pptx');
    assert.equal(r.metadata.ext, '.pptx');
    assert.equal(r.metadata.slideCount, 3);
    assert.equal(r.metadata.notesCount, 1);
    assert.equal(r.metadata.bytes, (await stat(F['sample.pptx'])).size);
  });

  it('幻灯片按数字排序而非字典序：`## 幻灯片 1`→`2`→`10`，不受 presentation.xml 顺序影响', async () => {
    const { text } = await parseFile(F['sample.pptx']);
    const headers = text.split('\n').filter((l) => /^## 幻灯片 \d+$/.test(l));
    assert.deepEqual(headers, ['## 幻灯片 1', '## 幻灯片 2', '## 幻灯片 10']);
    assert.ok(text.indexOf('## 幻灯片 1\n') < text.indexOf('## 幻灯片 2\n'));
    assert.ok(text.indexOf('## 幻灯片 2\n') < text.indexOf('## 幻灯片 10\n'));
  });

  it('标题/正文/表格/组合内文字/备注均被提取，且无形状顺序错乱', async () => {
    const { text } = await parseFile(F['sample.pptx']);
    const lines = text.split('\n');
    assert.ok(lines.includes('季度工作汇报'));
    assert.ok(lines.includes('第一点：营收增长'));
    assert.ok(lines.includes('第二点：客户留存'));
    assert.ok(lines.includes('| 指标 | 数值 |'));
    assert.ok(lines.includes('| --- | --- |'));
    assert.ok(lines.includes('| 营收 | 1200 万 |'));
    assert.ok(lines.includes('组合内文字'));
    assert.ok(lines.includes('讲稿：今天先回顾季度目标。'));
    assert.ok(lines.includes('再讲下季度计划。'));
    assert.ok(!text.includes('SLDNUMNOISE'), '备注页占位符（页码）不应混入');
  });

  it('空 PPTX（无幻灯片）→ text=""，slideCount=0', async () => {
    const r = await parseFile(F['empty.pptx']);
    assert.equal(r.text, '');
    assert.equal(r.warnings, undefined);
    assert.equal(r.metadata.slideCount, 0);
    assert.equal(r.metadata.notesCount, 0);
    assert.equal(r.metadata.parser, 'pptx');
  });

  it('parseBuffer 与 parseFile 一致（大写扩展名 / Uint8Array）', async () => {
    const utf8 = await parseFile(F['sample.pptx']);
    const fromBuf = await parseBuffer(new Uint8Array(buildSamplePptx()), 'DECK.PPTX');
    const fromFileExt = await parseBuffer(await readFile(F['sample.pptx']), '.pptx');
    assert.equal(fromBuf.text, utf8.text);
    assert.equal(fromFileExt.text, utf8.text);
    assert.equal(fromBuf.metadata.parser, 'pptx');
  });

  it('缺 ppt/presentation.xml → PPTX_INVALID；不是 ZIP → ZIP_INVALID', async () => {
    const zip = Buffer.from(zipSync({ 'ppt/slides/slide1.xml': Buffer.from('<p:sld/>', 'utf8') }));
    await rejectsWith(parseBuffer(zip, '.pptx'), 'PPTX_INVALID', /缺少 ppt\/presentation\.xml/);
    await rejectsWith(parseBuffer(Buffer.from('not-a-zip'), '.pptx'), 'ZIP_INVALID', /PPTX.*解压失败/);
  });
});

// ────────────────────────────────────────────────────────────────────────────
// 8. PDF（pdfjs-dist legacy build，真实解析最小合法 PDF）
// ────────────────────────────────────────────────────────────────────────────

describe('PDF：文字层提取、分页、OCR 判定与限制', () => {
  it('SAMPLE_PDF：逐页文本、行保留、`--- 第 N 页 ---` 标记与元数据', async () => {
    const r = await parseFile(F['sample.pdf']);
    assert.equal(r.text, PDF_EXPECTED);
    assert.equal(r.needsOcr, undefined);
    assert.equal(r.warnings, undefined);
    assert.equal(r.metadata.parser, 'pdf');
    assert.equal(r.metadata.ext, '.pdf');
    assert.equal(r.metadata.pages, 2);
    assert.equal(r.metadata.pagesExtracted, 2);
    assert.equal(r.metadata.pdfjs, true);
    assert.equal(r.metadata.bytes, (await stat(F['sample.pdf'])).size);
    const lines = r.text.split('\n');
    assert.equal(lines[0], '--- 第 1 页 ---');
    assert.equal(lines.indexOf('--- 第 2 页 ---') > lines.indexOf('Hello PDF, line two (with parens)'), true);
    assert.ok(lines.includes('Hello PDF, line two (with parens)'), '同一行文本不应被拆散');
    assert.ok(lines.includes('Third line: A & B and 100% coverage'));
  });

  it('parseBuffer 与 parseFile 结果一致（大写扩展名 .PDF，Uint8Array）', async () => {
    const viaFile = await parseFile(F['sample.pdf']);
    const raw = await readFile(F['sample.pdf']);
    const viaBuf = await parseBuffer(new Uint8Array(raw), 'REPORT.PDF');
    assert.equal(viaBuf.text, viaFile.text);
    assert.equal(viaBuf.metadata.parser, 'pdf');
    assert.equal(viaBuf.metadata.pages, 2);
  });

  it('无文字层 PDF（仅图形/空页）→ text=""、needsOcr=true、warnings 含 OCR 说明', async () => {
    const r = await parseFile(F['no-text-layer.pdf']);
    assert.equal(r.text, '');
    assert.equal(r.needsOcr, true);
    assert.deepEqual(r.warnings, ['未提取到文字层，可能需要 OCR']);
    assert.equal(r.metadata.parser, 'pdf');
    assert.equal(r.metadata.pages, 2);
    assert.equal(r.metadata.pagesExtracted, 2);
    assert.equal(r.metadata.pdfjs, true);
    assert.ok('bytes' in r.metadata);
  });

  it('部分页无文字、部分页有文字：仍算有文字层，空白页只保留页标记', async () => {
    const pdf = buildPdf([{ lines: ['First page text'] }, { rect: true }, { lines: ['Third page text'] }]);
    const r = await parseBuffer(pdf, '.pdf');
    assert.equal(r.needsOcr, undefined);
    assert.ok(!r.warnings);
    const lines = r.text.split('\n');
    assert.deepEqual(
      lines.filter((l) => l.startsWith('--- 第 ')),
      ['--- 第 1 页 ---', '--- 第 2 页 ---', '--- 第 3 页 ---'],
    );
    assert.ok(lines.includes('First page text'));
    assert.ok(lines.includes('Third page text'));
    assert.ok(lines.indexOf('First page text') < lines.indexOf('--- 第 2 页 ---'));
    assert.ok(lines.indexOf('--- 第 2 页 ---') < lines.indexOf('--- 第 3 页 ---'));
    assert.equal(r.metadata.pages, 3);
    assert.equal(r.metadata.pagesExtracted, 3);
  });

  it('默认提取全部页；maxPdfPages 限制页数并给出 warning', async () => {
    const all = await parseFile(F['many-pages.pdf']);
    assert.equal(all.metadata.pages, 4);
    assert.equal(all.metadata.pagesExtracted, 4);
    for (let n = 1; n <= 4; n++) {
      assert.ok(all.text.includes(`--- 第 ${n} 页 ---`), `默认应包含第 ${n} 页`);
      assert.ok(all.text.includes(`Page ${['one', 'two', 'three', 'four'][n - 1]} content`));
    }

    const limited = await parseBuffer(await readFile(F['many-pages.pdf']), '.pdf', { maxPdfPages: 2 });
    assert.equal(limited.metadata.pages, 4);
    assert.equal(limited.metadata.pagesExtracted, 2);
    assert.ok(limited.text.includes('Page one content'));
    assert.ok(limited.text.includes('Page two content'));
    assert.ok(!limited.text.includes('Page three content'));
    assert.ok(!limited.text.includes('--- 第 3 页 ---'));
    assert.equal(limited.warnings.length, 1);
    assert.match(limited.warnings[0], /maxPdfPages/);
    assert.match(limited.warnings[0], /4/);
    assert.match(limited.warnings[0], /2/);
  });

  it('maxTextChars 截断 PDF 文本并提前停止（text.length <= 上限，warnings + truncated）', async () => {
    const r = await parseBuffer(await readFile(F['long.pdf']), '.pdf', { maxTextChars: 60 });
    assert.ok(r.text.length <= 60, `应不超过 60，实际 ${r.text.length}`);
    assert.ok(r.text.startsWith('--- 第 1 页 ---\n'));
    assert.ok(r.text.includes('AAAA'));
    assert.ok(!r.text.includes('第 2 页'));
    assert.equal(r.metadata.truncated, true);
    assert.equal(r.metadata.pages, 2);
    assert.equal(r.metadata.pagesExtracted, 1);
    assert.ok(r.warnings.some((w) => w.includes('maxTextChars') && w.includes('已截断')));
  });

  it('损坏 PDF → 抛出明确 Error（PDF_PARSE_FAILED），空 buffer 同样拒绝', async () => {
    await rejectsWith(parseBuffer(Buffer.from('%PDF-1.4 this is not a real pdf'), '.pdf'), 'PDF_PARSE_FAILED', /PDF 解析失败/);
    await rejectsWith(parseBuffer(Buffer.alloc(0), '.pdf'), 'PDF_PARSE_FAILED', /PDF 解析失败/);
  });
});

// ────────────────────────────────────────────────────────────────────────────
// 9. 截断与 options
// ────────────────────────────────────────────────────────────────────────────

describe('maxTextChars 截断与选项', () => {
  it('未超上限：不截断、无 warning、无 truncated', async () => {
    const r = await parseBuffer(Buffer.from('0123456789', 'utf8'), '.txt', { maxTextChars: 10 });
    assert.equal(r.text, '0123456789');
    assert.equal(r.warnings, undefined);
    assert.equal(r.metadata.truncated, undefined);
  });

  it('超上限：text 精确截到上限，warnings 注明，metadata.truncated=true', async () => {
    const r = await parseBuffer(Buffer.from('0123456789', 'utf8'), '.txt', { maxTextChars: 5 });
    assert.equal(r.text, '01234');
    assert.deepEqual(r.warnings, ['提取文本超过 maxTextChars（5 字符），已截断']);
    assert.equal(r.metadata.truncated, true);
    assert.equal(r.metadata.parser, 'plain');
    assert.equal(r.metadata.bytes, 10);
    assert.equal(r.text.length, 5);
  });

  it('截断不切断代理对（emoji 不会出现孤立代理）', async () => {
    const text = '😀😀😀';
    const r = await parseBuffer(Buffer.from(text, 'utf8'), '.txt', { maxTextChars: 5 });
    assert.ok(r.text.length <= 5);
    assert.equal(r.text, '😀😀');
    assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(r.text));
    assert.ok(!/(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(r.text));
    assert.ok(r.warnings.some((w) => w.includes('已截断')));
    assert.equal(r.metadata.truncated, true);
  });

  it('maxTextChars 对 DOCX 同样生效', async () => {
    const r = await parseBuffer(buildSampleDocx(), '.docx', { maxTextChars: 12 });
    assert.equal(r.text, '知无不言 项目周报\n第一');
    assert.equal(r.metadata.truncated, true);
    assert.equal(r.metadata.parser, 'docx');
    assert.ok(r.warnings.some((w) => w.includes('maxTextChars（12 字符）')));
  });

  it('maxTextChars 对 HTML / XLSX / PPTX 同样生效（统一收尾）', async () => {
    const html = await parseBuffer(Buffer.from(SAMPLE_HTML, 'utf8'), '.html', { maxTextChars: 8 });
    assert.equal(html.text, '# 知无不言 &');
    assert.equal(html.metadata.truncated, true);
    assert.ok(html.warnings.length === 1 && html.warnings[0].includes('maxTextChars（8 字符）'));

    const xlsx = await parseBuffer(buildSampleXlsx(), '.xlsx', { maxTextChars: 10 });
    assert.ok(xlsx.text.length <= 10);
    assert.equal(xlsx.text, '## 工作表：汇总');
    assert.equal(xlsx.metadata.truncated, true);

    const pptx = await parseBuffer(buildSamplePptx(), '.pptx', { maxTextChars: 9 });
    assert.ok(pptx.text.length <= 9);
    assert.equal(pptx.text, '## 幻灯片 1');
    assert.equal(pptx.metadata.truncated, true);
  });

  it('maxTextChars 非法值（负数/NaN）回退到默认上限，不误截断', async () => {
    for (const bad of [-5, NaN, 'oops']) {
      const r = await parseBuffer(Buffer.from('hello world', 'utf8'), '.txt', { maxTextChars: bad });
      assert.equal(r.text, 'hello world');
      assert.equal(r.warnings, undefined);
      assert.equal(r.metadata.truncated, undefined);
    }
  });

  it('parseBuffer 的 ext 支持小写带点/不带点/文件名/完整路径，结果一致', async () => {
    const buf = Buffer.from('hello 你好\n', 'utf8');
    const results = [];
    for (const ext of ['md', '.md', 'MD', '.MD', 'note.md', 'C:\\docs\\note.MD', '/tmp/a.b/note.md']) {
      results.push(await parseBuffer(buf, ext));
    }
    for (const r of results) {
      assert.equal(r.text, 'hello 你好');
      assert.equal(r.metadata.parser, 'plain');
      assert.equal(r.metadata.ext, '.md');
    }
  });
});

// ────────────────────────────────────────────────────────────────────────────
// 10. 不支持格式 / 图片 / 错误路径
// ────────────────────────────────────────────────────────────────────────────

describe('不支持格式、图片与错误路径', () => {
  it('parseBuffer 对 unsupported 扩展名抛 UNSUPPORTED_FORMAT（中文原因）', async () => {
    await rejectsWith(parseBuffer(Buffer.from('x'), '.doc'), 'UNSUPPORTED_FORMAT', /旧版 Office.*\.docx/);
    await rejectsWith(parseBuffer(Buffer.from('x'), '.zip'), 'UNSUPPORTED_FORMAT', /压缩包/);
    await rejectsWith(parseBuffer(Buffer.from('x'), '.xmind'), 'UNSUPPORTED_FORMAT', /XMind/);
    await rejectsWith(parseBuffer(Buffer.from('x'), '.xyz'), 'UNSUPPORTED_FORMAT', /\.xyz/);
    // 注意：parseBuffer 的 ext 参数传裸词 'blob' 时按扩展名 '.blob' 处理；无扩展名要传带路径的文件名
    await rejectsWith(parseBuffer(Buffer.from('x'), 'C:\\dir\\blob'), 'UNSUPPORTED_FORMAT', /无扩展名/);
  });

  it('parseFile 对 unsupported 文件抛 UNSUPPORTED_FORMAT（不读内容）', async () => {
    await rejectsWith(parseFile(F['legacy.doc']), 'UNSUPPORTED_FORMAT', /旧版 Office/);
  });

  it('图片：parseBuffer / parseFile 返回 needsOcr 结果而不抛错，text=""', async () => {
    for (const [ext, buf] of [
      ['.png', Buffer.from([0x89, 0x50, 0x4e, 0x47])],
      ['.JPG', Buffer.from([0xff, 0xd8, 0xff])],
      ['.gif', Buffer.from('GIF89a')],
      ['photo.bmp', Buffer.from('BM')],
    ]) {
      const r = await parseBuffer(buf, ext);
      assert.equal(r.text, '');
      assert.equal(r.needsOcr, true);
      assert.equal(r.metadata.parser, null);
      assert.equal(r.metadata.kind, 'image');
      assert.equal(r.metadata.bytes, buf.length);
      assert.equal(typeof r.metadata.ext, 'string');
      assert.ok(Array.isArray(r.warnings) && r.warnings.length > 0);
      assert.match(r.warnings[0], /OCR/);
    }
    const fileR = await parseFile(F['fake.png']);
    assert.equal(fileR.text, '');
    assert.equal(fileR.needsOcr, true);
    assert.equal(fileR.metadata.kind, 'image');
    assert.equal(fileR.metadata.ext, '.png');
    assert.equal(fileR.metadata.bytes, (await stat(F['fake.png'])).size);
  });

  it('parseFile 目标不存在 / 读取失败 → FILE_READ_FAILED', async () => {
    await rejectsWith(parseFile(path.join(F['sample.txt'], '..', 'no-such-file.txt')), 'FILE_READ_FAILED', /读取文件失败/);
  });

  it('parseBuffer 非 Buffer 输入 → BAD_BUFFER（TypeError）', async () => {
    for (const bad of ['not a buffer', 123, null, undefined, { length: 2 }]) {
      await rejectsWith(parseBuffer(bad, '.txt'), 'BAD_BUFFER', /parseBuffer 需要 Buffer/);
    }
  });

  it('已取消的 AbortSignal → 立即以 AbortError 拒绝（不解析）', async () => {
    const signal = AbortSignal.abort('stop');
    await assert.rejects(parseBuffer(Buffer.from('hello'), '.txt', { signal }), (err) => {
      assert.equal(err.name, 'AbortError');
      assert.equal(err.code, 'ABORT_ERR');
      return true;
    });
    await assert.rejects(parseFile(F['sample.txt'], { signal }), (err) => {
      assert.equal(err.name, 'AbortError');
      return true;
    });
  });
});

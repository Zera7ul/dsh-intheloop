/**
 * 解析器测试夹具生成器（全部离线、确定性、无外部二进制依赖）。
 *
 *   - DOCX / XLSX / PPTX 用 fflate.zipSync 现场生成最小但结构合理的 OOXML 包；
 *   - PDF 手工构造带 xref 表的最小合法 PDF（Helvetica 内置字体，仅 ASCII 文字层）；
 *   - 其余为文本 / HTML / 假图片 / 旧格式占位。
 *
 * 可直接运行：node packages/knowledge-core/test/fixtures/build-fixtures.mjs
 * 测试文件在 before() 里调用 writeFixtures() 生成到 ./generated/。
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { zipSync } from 'fflate';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const GENERATED_DIR = path.join(HERE, 'generated');

const enc = (s) => Buffer.from(s, 'utf8');

// ────────────────────────────────────────────────────────────────────────────
// DOCX
// ────────────────────────────────────────────────────────────────────────────

function zipFiles(files) {
  const entries = {};
  for (const [name, data] of Object.entries(files)) entries[name] = typeof data === 'string' ? enc(data) : data;
  return Buffer.from(zipSync(entries, { level: 6 }));
}

const DOCX_CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>
</Types>`;

const ROOT_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

const DOCX_W_NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';

export function buildSampleDocx() {
  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document ${DOCX_W_NS}><w:body>
<w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="720"/></w:tabs></w:pPr><w:r><w:rPr><w:b/></w:rPr><w:t>知无不言 项目周报</w:t></w:r></w:p>
<w:p><w:r><w:t xml:space="preserve">第一段：Hello </w:t></w:r><w:r><w:tab/><w:t>world</w:t></w:r><w:r><w:br/><w:t>换行后的文字</w:t></w:r></w:p>
<w:p><w:r><w:t>实体：A &amp; B &lt; C</w:t></w:r><w:del w:id="1" w:author="editor"><w:r><w:delText>已删除的修订内容</w:delText></w:r></w:del><w:ins w:id="2" w:author="editor"><w:r><w:t>新增的修订内容</w:t></w:r></w:ins></w:p>
<w:tbl>
<w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr>
<w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>
<w:tr><w:tc><w:p><w:r><w:t>姓名</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>部门</w:t></w:r></w:p></w:tc></w:tr>
<w:tr><w:tc><w:p><w:r><w:t>张三</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>研发部</w:t></w:r></w:p></w:tc></w:tr>
<w:tr><w:tc><w:p><w:r><w:t>李四</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>产品部</w:t></w:r></w:p></w:tc></w:tr>
</w:tbl>
<w:p><w:r><w:t>结尾段落</w:t></w:r></w:p>
<w:sectPr><w:headerReference w:type="default" r:id="rIdH1" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"/></w:sectPr>
</w:body></w:document>`;
  const headerXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:hdr ${DOCX_W_NS}><w:p><w:r><w:t>机密页眉 · 内部资料</w:t></w:r></w:p></w:hdr>`;
  const docRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rIdH1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>
</Relationships>`;
  return zipFiles({
    '[Content_Types].xml': DOCX_CONTENT_TYPES,
    '_rels/.rels': ROOT_RELS,
    'word/document.xml': documentXml,
    'word/header1.xml': headerXml,
    'word/_rels/document.xml.rels': docRels,
  });
}

export function buildEmptyDocx() {
  return zipFiles({
    '[Content_Types].xml': DOCX_CONTENT_TYPES,
    '_rels/.rels': ROOT_RELS,
    'word/document.xml': `<?xml version="1.0" encoding="UTF-8"?><w:document ${DOCX_W_NS}><w:body><w:sectPr/></w:body></w:document>`,
  });
}

/** 非法 XML：<w:t> 未闭合，但应能尽力提取文字。 */
export function buildMalformedDocx() {
  return zipFiles({
    '[Content_Types].xml': DOCX_CONTENT_TYPES,
    '_rels/.rels': ROOT_RELS,
    'word/document.xml': `<?xml version="1.0" encoding="UTF-8"?><w:document ${DOCX_W_NS}><w:body><w:p><w:r><w:t>残缺但可提取</w:r></w:p><w:p><w:r><w:t>第二段 &amp; 仍然可读</w:t></w:r></w:p></w:body></w:document>`,
  });
}

// ────────────────────────────────────────────────────────────────────────────
// XLSX
// ────────────────────────────────────────────────────────────────────────────

const XLSX_CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>
</Types>`;

const XLSX_NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';

export function buildSampleXlsx() {
  const workbook = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook ${XLSX_NS} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheets><sheet name="汇总" sheetId="1" r:id="rId1"/><sheet name="明细" sheetId="2" r:id="rId2"/></sheets>
</workbook>`;
  const wbRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>
</Relationships>`;
  // 索引：0 姓名, 1 年龄, 2 张三, 3 李四, 4 富文本单元格, 5 备注
  const sharedStrings = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<sst ${XLSX_NS} count="8" uniqueCount="6">
<si><t>姓名</t></si>
<si><t>年龄</t></si>
<si><t>张三</t></si>
<si><t>李四</t></si>
<si><r><rPr><b/></rPr><t>富文本</t></r><r><t>单元格</t></r></si>
<si><t>备注</t></si>
</sst>`;
  const sheet1 = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet ${XLSX_NS}><dimension ref="A1:E10"/><sheetData>
<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="inlineStr"><is><t>备注</t></is></c><c r="D1" t="s"><v>4</v></c></row>
<row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>42</v></c><c r="C2" t="inlineStr"><is><t>内联文本</t></is></c><c r="D2" t="b"><v>1</v></c><c r="E2" t="e"><v>#DIV/0!</v></c></row>
<row r="3"><c r="A3" t="inlineStr"><is><t></t></is></c></row>
<row r="4"><c r="A4"><f>SUM(B2:B5)</f><v>30</v></c><c r="C4" t="str"><f>"A"&amp;"B"</f><v>AB</v></c><c r="D4"><v>3.14</v></c></row>
<row r="5"><c r="A5" t="s"><v>3</v></c><c r="B5"><v>28</v></c><c r="C5" t="inlineStr"><is><r><t>内联</t></r><r><t>富文本</t></r></is></c></row>
<row r="10"><c r="A10" t="s"><v>5</v></c></row>
</sheetData></worksheet>`;
  const sheet2 = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet ${XLSX_NS}><sheetData>
<row r="1"><c r="A1" t="inlineStr"><is><t>编号</t></is></c><c r="B1" t="inlineStr"><is><t>说明</t></is></c><c r="C1" t="inlineStr"><is><t>数值</t></is></c></row>
<row r="2"><c r="A2"><v>1</v></c><c r="B2" t="s"><v>0</v></c><c r="C2"><v>99</v></c></row>
<row r="3"><c r="A3"><v>2</v></c><c r="B3" t="s"><v>4</v></c><c r="C3" t="b"><v>0</v></c></row>
</sheetData></worksheet>`;
  return zipFiles({
    '[Content_Types].xml': XLSX_CONTENT_TYPES,
    '_rels/.rels': ROOT_RELS,
    'xl/workbook.xml': workbook,
    'xl/_rels/workbook.xml.rels': wbRels,
    'xl/sharedStrings.xml': sharedStrings,
    'xl/worksheets/sheet1.xml': sheet1,
    'xl/worksheets/sheet2.xml': sheet2,
  });
}

/** 没有 sharedStrings 的最小 XLSX（只有 inlineStr + 数字）。 */
export function buildInlineOnlyXlsx() {
  return zipFiles({
    '[Content_Types].xml': XLSX_CONTENT_TYPES,
    '_rels/.rels': ROOT_RELS,
    'xl/workbook.xml': `<?xml version="1.0" encoding="UTF-8"?><workbook ${XLSX_NS} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="唯一表" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    'xl/worksheets/sheet1.xml': `<?xml version="1.0" encoding="UTF-8"?><worksheet ${XLSX_NS}><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>纯内联</t></is></c><c r="B1"><v>7</v></c></row></sheetData></worksheet>`,
  });
}

// ────────────────────────────────────────────────────────────────────────────
// PPTX
// ────────────────────────────────────────────────────────────────────────────

const PPT_NS = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';

const PPTX_CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
<Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>
<Override PartName="/ppt/slides/slide2.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>
<Override PartName="/ppt/slides/slide10.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>
<Override PartName="/ppt/notesSlides/notesSlide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml"/>
</Types>`;

const PPTX_PRES_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/>
<Relationship Id="rId10" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide10.xml"/>
</Relationships>`;

function pptxSlide({ shapes, withTitle = '' }) {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld ${PPT_NS}><p:cSld><p:spTree>
<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>
${withTitle}
${shapes}
</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`;
}

function pptxTextShape(placeholderType, text) {
  return `<p:sp><p:nvSpPr><p:cNvPr id="2" name="Text"/><p:cNvSpPr/><p:nvPr><p:ph type="${placeholderType}"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="zh-CN"/><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp>`;
}

function pptxTable(rows) {
  const trs = rows
    .map(
      (cells) =>
        `<a:tr h="370840">${cells
          .map(
            (text) =>
              `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>${text}</a:t></a:r></a:p></a:txBody><a:tcPr/></a:tc>`,
          )
          .join('')}</a:tr>`,
    )
    .join('');
  return `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="3" name="Table"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr/><a:tblGrid/>${trs}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
}

export function buildSamplePptx() {
  const slide1 = pptxSlide({
    withTitle: pptxTextShape('title', '季度工作汇报'),
    shapes: [
      `<p:sp><p:nvSpPr><p:cNvPr id="4" name="Body"/><p:cNvSpPr/><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>第一点：营收增长</a:t></a:r></a:p><a:p><a:r><a:t>第二点：客户留存</a:t></a:r></a:p></p:txBody></p:sp>`,
      pptxTable([
        ['指标', '数值'],
        ['营收', '1200 万'],
      ]),
      `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="5" name="Group"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${pptxTextShape('body', '组合内文字')}</p:grpSp>`,
    ],
  });
  const slide2 = pptxSlide({ withTitle: pptxTextShape('title', '第二页：计划与风险'), shapes: pptxTextShape('body', '风险：交付周期') });
  const slide10 = pptxSlide({ withTitle: pptxTextShape('title', '第十页：附录'), shapes: pptxTextShape('body', 'THANKS') });

  const notes1 = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:notes ${PPT_NS}><p:cSld><p:spTree>
<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>
<p:sp><p:nvSpPr><p:cNvPr id="2" name="Slide Image"/><p:cNvSpPr/><p:nvPr><p:ph type="sldImg"/></p:nvPr></p:nvSpPr><p:spPr/></p:sp>
<p:sp><p:nvSpPr><p:cNvPr id="3" name="Notes"/><p:cNvSpPr/><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>今天先回顾季度目标。</a:t></a:r></a:p><a:p><a:r><a:t>再讲下季度计划。</a:t></a:r></a:p></p:txBody></p:sp>
<p:sp><p:nvSpPr><p:cNvPr id="4" name="Slide Number"/><p:cNvSpPr/><p:nvPr><p:ph type="sldNum" idx="10"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:fld id="{00000000-0000-0000-0000-000000000001}" type="slidenum"><a:t>SLDNUMNOISE</a:t></a:fld></a:p></p:txBody></p:sp>
</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:notes>`;
  const slide1Rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide1.xml"/>
</Relationships>`;

  const presentation = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation ${PPT_NS}><p:sldIdLst><p:sldId id="256" r:id="rId1"/><p:sldId id="258" r:id="rId10"/><p:sldId id="257" r:id="rId2"/></p:sldIdLst><p:sldSz cx="9144000" cy="6858000"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`;

  return zipFiles({
    '[Content_Types].xml': PPTX_CONTENT_TYPES,
    '_rels/.rels': ROOT_RELS,
    'ppt/presentation.xml': presentation,
    'ppt/_rels/presentation.xml.rels': PPTX_PRES_RELS,
    'ppt/slides/slide1.xml': slide1,
    'ppt/slides/slide2.xml': slide2,
    'ppt/slides/slide10.xml': slide10,
    'ppt/slides/_rels/slide1.xml.rels': slide1Rels,
    'ppt/notesSlides/notesSlide1.xml': notes1,
  });
}

export function buildEmptyPptx() {
  return zipFiles({
    '[Content_Types].xml': PPTX_CONTENT_TYPES,
    '_rels/.rels': ROOT_RELS,
    'ppt/presentation.xml': `<?xml version="1.0" encoding="UTF-8"?><p:presentation ${PPT_NS}><p:sldIdLst/><p:sldSz cx="9144000" cy="6858000"/></p:presentation>`,
    'ppt/_rels/presentation.xml.rels': `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>`,
  });
}

// ────────────────────────────────────────────────────────────────────────────
// PDF（最小合法 PDF：%PDF-1.4 + 对象 + xref 表 + trailer；Helvetica 内置字体）
// ────────────────────────────────────────────────────────────────────────────

function pdfEscape(s) {
  return String(s).replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

/**
 * @param {Array<{lines?: string[], drawing?: string}>} pages 每页：若干文本行，或原始绘图指令（无文字层）
 */
export function buildPdf(pages) {
  const objs = [];
  const n = pages.length;
  const first = 4;
  const pageRefs = [];
  const contentRefs = [];
  for (let i = 0; i < n; i++) {
    pageRefs.push(first + i * 2);
    contentRefs.push(first + i * 2 + 1);
  }
  objs[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objs[2] = `<< /Type /Pages /Kids [${pageRefs.map((r) => `${r} 0 R`).join(' ')}] /Count ${n} >>`;
  objs[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
  for (let i = 0; i < n; i++) {
    objs[pageRefs[i]] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentRefs[i]} 0 R >>`;
    const page = pages[i] || {};
    let content = '';
    if (Array.isArray(page.lines) && page.lines.length) {
      // 每一行单独 Tj，行间用 Td 下移 16pt（第二行起 hasEOL=false，靠 y 坐标断行）
      content =
        'BT /F1 12 Tf 72 720 Td ' +
        page.lines.map((line, idx) => `${idx ? '0 -16 Td ' : ''}(${pdfEscape(line)}) Tj`).join(' ') +
        ' ET';
    } else if (page.drawing) {
      content = page.drawing;
    } else if (page.rect) {
      // 无文字层：只画一个灰色矩形（模拟图片/图形页面）
      content = '0.8 0.8 0.8 rg 100 500 300 160 re f';
    }
    objs[contentRefs[i]] = `<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`;
  }
  let out = '%PDF-1.4\n%\xE2\xE3\xCF\xD3\n';
  const offsets = [0];
  for (let i = 1; i < objs.length; i++) {
    offsets[i] = Buffer.byteLength(out, 'latin1');
    out += `${i} 0 obj\n${objs[i]}\nendobj\n`;
  }
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objs.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < objs.length; i++) out += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objs.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

export function buildSamplePdf() {
  return buildPdf([
    {
      lines: [
        'In The Loop Knowledge Base',
        'Hello PDF, line two (with parens)',
        'Third line: A & B and 100% coverage',
      ],
    },
    { lines: ['Page two: second page content', 'Final line on page two'] },
  ]);
}

export function buildNoTextPdf() {
  return buildPdf([{ rect: true }, {}]);
}

export function buildManyPagesPdf() {
  return buildPdf([
    { lines: ['Page one content'] },
    { lines: ['Page two content'] },
    { lines: ['Page three content'] },
    { lines: ['Page four content'] },
  ]);
}

export function buildLongPdf() {
  return buildPdf([{ lines: ['A'.repeat(80)] }, { lines: ['B'.repeat(80)] }]);
}

// ────────────────────────────────────────────────────────────────────────────
// 手工 ZIP（仅测试 LIMIT 用：不依赖真实超大文件，EOCD + 中央目录声明超大 originalSize / 超多条目）
// ────────────────────────────────────────────────────────────────────────────

function rawZip(entries) {
  const parts = [];
  const central = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8');
    const data = e.data || Buffer.alloc(0);
    const usize = e.usize === undefined ? data.length : e.usize;
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0, 6); // flags
    lh.writeUInt16LE(0, 8); // method: store
    lh.writeUInt16LE(0, 10);
    lh.writeUInt16LE(0x21, 12);
    lh.writeUInt32LE(0, 14); // crc
    lh.writeUInt32LE(data.length, 18);
    lh.writeUInt32LE(usize, 22);
    lh.writeUInt16LE(name.length, 26);
    lh.writeUInt16LE(0, 28);
    parts.push(lh, name, data);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4); // version made by
    ch.writeUInt16LE(20, 6); // version needed
    ch.writeUInt16LE(0, 8);
    ch.writeUInt16LE(0, 10);
    ch.writeUInt16LE(0, 12);
    ch.writeUInt16LE(0x21, 14);
    ch.writeUInt32LE(0, 16);
    ch.writeUInt32LE(data.length, 20);
    ch.writeUInt32LE(usize, 24);
    ch.writeUInt16LE(name.length, 28);
    ch.writeUInt16LE(0, 30);
    ch.writeUInt16LE(0, 32);
    ch.writeUInt16LE(0, 34);
    ch.writeUInt16LE(0, 36);
    ch.writeUInt32LE(0, 38);
    ch.writeUInt32LE(offset, 42);
    central.push(ch, name);
    offset += 30 + name.length + data.length;
  }
  const cd = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...parts, cd, eocd]);
}

/** 20001 个条目（解析器上限 20000）→ 应触发 ZIP_LIMIT（不解压任何内容）。 */
export function buildZipOverEntryLimit() {
  return rawZip(Array.from({ length: 20001 }, (_, i) => ({ name: `e${i}.txt` })));
}

/** 中央目录声明单条目解压后 >150MB（实际数据为空）→ 应触发 ZIP_LIMIT，不分配 150MB。 */
export function buildZipOverSizeLimit() {
  return rawZip([{ name: 'huge.bin', usize: 150 * 1024 * 1024 + 1 }]);
}

// ────────────────────────────────────────────────────────────────────────────
// 其他文本夹具
// ────────────────────────────────────────────────────────────────────────────

export const SAMPLE_TXT = '\uFEFF知无不言 · 项目笔记\r\n第一行中文内容，包含 & < > 符号。\r\n\r\n第二段：CRLF 行尾应转为 LF。\r\n最后一行。\r\n';
export const SAMPLE_HTML = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <title>不应出现的标题? 可读正文即可</title>
  <meta charset="utf-8">
  <style>.secret-style { color: red; }</style>
  <script>var SECRET_SCRIPT = "<p>不应出现的脚本</p>";</script>
</head>
<body>
  <h1>知无不言 &amp; 知识库</h1>
  <p class="lead" title="SECRET_ATTR">这是一段<strong>加粗</strong>文字，包含 &lt;标签&gt; 与 &quot;引号&quot;。</p>
  <h2>功能列表</h2>
  <ul>
    <li>来源可追溯</li>
    <li>人工确认后入库 <em>（草稿机制）</em></li>
  </ul>
  <ol>
    <li>第一步</li>
    <li>第二步</li>
  </ol>
  <h3>数据表格</h3>
  <table>
    <thead><tr><th>名称</th><th>数量</th></tr></thead>
    <tbody>
      <tr><td>苹果</td><td>3</td></tr>
      <tr><td>香蕉</td><td>5</td></tr>
    </tbody>
  </table>
  <p>第一行<br>第二行</p>
  <pre>const x = 1 &amp;&amp; 2;
  console.log(x &lt; 3);</pre>
  <noscript>SECRET_NOSCRIPT 不应出现</noscript>
  <template><p>SECRET_TEMPLATE 不应出现</p></template>
  <svg viewBox="0 0 10 10"><text>SECRET_SVG 不应出现</text></svg>
  <script>document.write("SECRET_INLINE_SCRIPT 不应出现");</script>
  <p>末尾段落 &nbsp; 结束。</p>
</body>
</html>`;

export const SAMPLE_MD = `# 知无不言\n\n- 中文条目一\n- 中文条目二\n\n\`\`\`js\nconsole.log('中文代码');\n\`\`\`\n`;

// ────────────────────────────────────────────────────────────────────────────
// 写出
// ────────────────────────────────────────────────────────────────────────────

/** @returns {Record<string, string>} 文件名 → 绝对路径（同时写出 buffer 版与文本版） */
export function writeFixtures(dir = GENERATED_DIR) {
  mkdirSync(dir, { recursive: true });
  const files = {
    'sample.txt': enc(SAMPLE_TXT),
    'sample.md': enc(SAMPLE_MD),
    'sample.html': enc(SAMPLE_HTML),
    'sample.docx': buildSampleDocx(),
    'empty.docx': buildEmptyDocx(),
    'malformed.docx': buildMalformedDocx(),
    'sample.xlsx': buildSampleXlsx(),
    'inline-only.xlsx': buildInlineOnlyXlsx(),
    'sample.pptx': buildSamplePptx(),
    'empty.pptx': buildEmptyPptx(),
    'sample.pdf': buildSamplePdf(),
    'no-text-layer.pdf': buildNoTextPdf(),
    'many-pages.pdf': buildManyPagesPdf(),
    'long.pdf': buildLongPdf(),
    'fake.png': Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]),
    'legacy.doc': enc('旧版 Word 占位，不解析'),
    'README': enc('知无不言 README\n无扩展名但属于纯文本白名单。\n'),
  };
  const paths = {};
  for (const [name, data] of Object.entries(files)) {
    const p = path.join(dir, name);
    writeFileSync(p, data);
    paths[name] = p;
  }
  return paths;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const paths = writeFixtures();
  console.log(`fixtures written to ${GENERATED_DIR}: ${Object.keys(paths).length} files`);
}

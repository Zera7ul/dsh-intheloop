# @intheloop/knowledge-compiler

「知无不言」的**知识编译模块**：把来源文件（以及可选的研究笔记、已有 Wiki 页面）交给调用方注入的
LLM，产出**带可核验行级引用**的中文摘要、分类、研究笔记、Wiki 页面草稿与矛盾核查结果。

- 纯 Node ESM，**不 import DSH / Cordis，不读 ctx**；唯一的外部能力是 `llm.complete(...)`。
- 无运行时 npm 依赖，运行环境与根仓库一致（Node ≥ 22.19）。
- 引用校验是安全边界：模型给出的引用一律经过 `validateCitations`；返回的 `citations` 100% 通过校验，
  正文里无效的 `[n]` 标记会被移除，有效标记会按新编号重写，文末「参考来源」只由 `appendReferenceSection` 生成。

```js
import {
  summarizeFile, classifyFile, extractNotes, composeCompile, composeRelations, findConflicts,
  validateCitations, appendReferenceSection, parseJsonLoose, CATEGORIES,
} from '@intheloop/knowledge-compiler';
// 包根 index.js 与 src/index.js 导出相同；也可按相对路径导入 packages/knowledge-compiler/index.js
```

## LLM 约定

```js
llm = {
  // 返回字符串（兼容 {text:string} / {content:string}）；不要返回工具调用。
  complete({ system, prompt, maxTokens, temperature, signal, purpose }) => Promise<string>
}
```

- `purpose` 取值：`summary` / `classify` / `notes` / `compile` / `relate` / `conflicts`。
- 所有任务都要求模型**只输出一个 JSON 对象**。JSON 解析失败或字段结构不合格时，用同一个 `llm.complete`
  **追加【格式纠正】提示后重试 1 次**；仍不合格抛 `CompilerError`（`code: 'E_MODEL_OUTPUT'`）。
- 取消：`opts.signal` 已中止时立即抛 `AbortError`（`name:'AbortError'`、`code:'ABORT_ERR'`），不重试、不再调用模型。
  模型调用抛出的 Abort/Cancel 类错误原样上抛；其他调用异常包装为 `CompilerError`（`code:'E_LLM_CALL'`），不重试。
- `opts` 可选 `signal`、`maxTokens`、`temperature`；后两者默认值见各函数（各函数内部已设合理默认）。

所有文件对象形状（`KBFileWithText`）：

```js
{ id: string|number, path?: string, name?: string, ext?: string, text?: string,
  lineCount?: number, summary?: string, mtime?: number|string, ... }
```

`id` 必填且全局唯一；`text` 缺失时按空文本处理（无法引用）。`lineCount` 若给出，校验范围以
`min(lineCount, 实际行数)` 为准。行号从 1 开始，闭区间。

## 公共 API

### `summarizeFile(input, llm, opts?)`

```js
input = { file, instructions?, maxChars? }   // maxChars 默认 12000，按字符截断并告知模型
→ { summary, keyPoints: string[], tags: string[], confidence: number, warnings: string[] }
```

`summary` ≤ 420 字；`keyPoints` 最多 8 条；`tags` 去重后最多 8 个、每个 ≤ 24 字；`confidence` 0–1，缺省 0.65。

### `classifyFile(input, llm, opts?)`

```js
input = { file, instructions? }
→ { category: 'projects'|'people'|'topics'|'events'|'notes', tags: string[],
    confidence: number, reason?: string, warnings: string[] }
```

`category` 不在枚举内时回退 `topics` 并加 warning；`reason` ≤ 240 字。

### `extractNotes(input, llm, opts?)`

```js
input = { files, instructions?, groupIndex?, totalGroups?, maxPerFileChars?, maxTotalChars? }
→ { notes: string, citations: Citation[], warnings: string[] }
```

- 一批文件一次提炼。提示词逐个文件给出 `fileId`、路径、行号范围与带行号原文（默认每文件 ≤ 12000 字符、
  总量有预算；超出时截断并在提示词和 `warnings` 中说明），并要求引用落在已提供的行号范围内。
- `notes` 中 `[n]` 与 `citations[].ref` 一一对应，无效引用/标记会被移除。若移除后正文为空，抛
  `CompilerError`（`code:'E_EMPTY_NOTES'`）。研究笔记允许包含无需引用的一般性归纳，但带引用的论断必须可核验。
- 一批笔记没有任何通过校验的引用时不报错，但会加 warning 说明内容尚未被来源证实。
- 没有可用文件/文本时不调用模型，返回空 `notes` 与 warning。

### `composeCompile(input, llm, opts?)` / `composeRelations(input, llm, opts?)`

```js
input = { files, notes?: Array<{notes, citations}>, instructions?,
          existingPage?: { slug, title, category, tags, summary, content, version },
          targetSlug?: string, maxPerFileChars?, maxTotalChars? }
→ { title, category, tags: string[], summary, content,
    citations: Citation[], confidence: number, warnings: string[], openQuestions: string[] }
```

- `content` 末尾已附加可读的 Markdown「参考来源」（`## 参考来源`），每条含路径、行号与原文摘录；
  正文中的 `[n]` 与 `citations[].ref` 对应。模型自带的旧参考清单会先剥离，再按校验结果重建。
- `composeCompile`：新专题，或在传入 `existingPage` 时输出**更新后的完整页面**（提示词包含现有页面全文、
  元数据与版本；要求保留仍准确的内容，而不是只给 diff）。更新模式下模型漏给 `title/category/tags` 时沿用
  现有页面值。`targetSlug` 会写进提示词。
- `composeRelations`：在同样的 schema 上发现并撰写有意义的关联；`category` 默认/回退 `topics`，
  无明确关联且没有有效引用时标题回退「关联发现」。
- `title` 去除自动编号、≤ 60 字；`summary` ≤ 420 字；`openQuestions` 最多 6 条。
- 没有任何通过校验的引用时**不报错**：`citations: []`、不生成参考来源、降低 confidence 上限到 0.35 并加 warning。
  若移除无效引用后正文为空，抛 `CompilerError`（`code:'E_MODEL_OUTPUT'`）。

### `findConflicts(input, llm, opts?)`

```js
input = { files, pages?: Array<{slug, title, category, summary, content}>, instructions?, maxPerFileChars?, maxTotalChars? }
→ { conflicts: Array<{ title, severity: 'high'|'medium'|'low', summary, content,
                       citations: Citation[], targetSlug: string|null, confidence?: number }>, warnings: string[] }
```

- 只报告**有直接原文证据**的事实性矛盾/过期信息/来源与现有页面不一致，并说明严重度定义（high/medium/low；
  别名会归一化）；`content` 末尾附参考来源。
- **没有任何通过校验引用的 conflict 会被丢弃**（并加 warning）；没有可靠矛盾时正常返回 `{ conflicts: [], warnings }`。
- `targetSlug`：仅当给定 `pages` 且模型给出的 slug 或标题能唯一匹配时才保留，否则 `null` 并提示。
- 没有可用来源文件时不调用模型，返回空 `conflicts` 与 warning。

### `validateCitations(content, rawCitations, files)`

```js
→ { content, citations, warnings: string[], dropped: Array, remapped: Array<{from:number, to:number}> }
```

规则（对每条原始引用）：

1. `fileId` 必须属于 `files`（按 `String(id)` 匹配），否则丢弃。
2. `startLine`/`endLine` 必须为 `1..lineCount` 的有效闭区间；若越界但 `quote` 能在该文件中找到，可定位修正。
3. `quote` 与行范围匹配（宽容归一化：空白/换行、Markdown 标记、全半角与常见标点、省略号、代码块围栏差异；
   省略号按有序片段匹配，仍要求每段原文真实存在）。范围不符但 quote 在文件别处出现 → 定位到实际出现的最早位置；
   找不到 → 丢弃。`quote` 缺失时，从**校验通过的**行范围截取原文（≤ 600 字符）。
4. 按原本有效顺序重新编号 `ref`（从 1 连续），正文（跳过代码块/行内代码）里的 `[n]` 标记同步重写；
   无效标记删除；指向同一新 ref 的重复标记去重；指向已丢弃引用的标记移除。
5. 输出 `Citation` 形状：`{ ref, fileId, path, startLine, endLine, quote, note? }`（`path` 兜底用 `name`/`fileId`）。
   若正文末尾已带「参考来源」清单，`validateCitations` 会保护该尾段不参与标记重写；高层 API 调用前会先剥离模型自带的清单再重建。

`dropped` 记录丢弃项及原因（`reason`），`remapped` 记录 `{from,to}`。`cleanCitations` 是 `validateCitations` 的别名（同一函数）。

### `appendReferenceSection(content, citations)`

在 `content` 末尾追加可读的「## 参考来源」列表（`- [n] \`path\`，第 a–b 行：「原文摘录」`；含 `note` 时附注）。
**只追加**，不重新编号、不校验、不改正文；`citations` 为空时原样返回 `content`。重复调用会重复追加，调用方应只调一次。

### `parseJsonLoose(text)`

从模型回复中提取 JSON 对象/数组：兼容 ` ```json ` 围栏、前后解释文字、字符串内的括号/转义、尾逗号、
智能引号；失败抛 `JsonParseError`（`code:'E_JSON_PARSE'`）。不执行任何代码，也不访问网络。

### `CATEGORIES` 及其它

`CATEGORIES = [{id:'projects',label:'项目'}, {id:'people',label:'人物'}, {id:'topics',label:'主题'},
{id:'events',label:'事件'}, {id:'notes',label:'笔记'}]`。

额外导出：`CompilerError`、`JsonParseError`、`CATEGORY_IDS`、`categoryLabel`、`DEFAULT_MAX_PER_FILE_CHARS`、
`buildReferenceSection`、`splitTrailingReferenceSection`、`normalizeForMatch`、`cleanCitations` 等。

`CompilerError` 形状：`{ name:'CompilerError', message, code, ...extra }`；常见 `code`：
`E_INPUT`（缺必填输入）、`E_NO_LLM`（未注入 `llm.complete`）、`E_LLM_CALL`、`E_MODEL_OUTPUT`、`E_EMPTY_NOTES`；
取消为 `AbortError`（不是 `CompilerError`）。

## 设计要点

- **证据约束**：所有 system prompt 明确「只能依据所给材料，禁止补全/编造」；引用必须同时给出
  `fileId`、行号与原文原句；区分事实与推断、写明不确定处；关联只建有原文依据的关系；矛盾仅在直接证据下报告。
- **提示词可审计**：`src/prompts.js` 集中构造 system/prompt 并返回 `warnings`（例如截断说明），便于测试断言。
- **确定性收尾**：模型只负责内容判断；编号、标记重写、参考清单、字段清洗（标题去编号、tags 去重、
  confidence 归一、类别回退、slug 匹配）全部在本模块内确定性完成，Host 不需要再做引用后处理。
- **截断优先告知**：超长文件按字符预算取前 N 字符（保留行号），截断的字符/行数会作为 warning 返回，
  不会让模型对未看到的内容"负责"。

## 测试

```bash
cd packages/knowledge-compiler
npm test             # 顺序 spawn 每个 test/*.test.mjs（受限环境也可用）
npm run test:node    # node --test test/*.test.mjs（标准 Node 测试运行器）
```

5 个文件、98 个用例，全部离线（mock `llm.complete`，不访问网络）：`json.test.mjs`（9）、
`citations.test.mjs`（34）、`ai.test.mjs`（28，summarize/classify/extractNotes）、`compose.test.mjs`（16）、
`conflicts.test.mjs`（11）。覆盖 JSON 容错与重试上限、字段校验/回退、引用各类无效情形与重映射、
重复引用、compile 更新模式、冲突过滤、无冲突、取消信号、提示词截断告知等。

## 已知限制与契约取舍

- **只验证"引文存在且落在所报行范围"，不验证语义蕴含**：模型把一句真实原文挪去支持错误结论，仍会通过校验；
  事实层面的正确性仍需人工复核（输出中的 `warnings`、低 `confidence`、`openQuestions` 用于提示）。
- 行号以传入的 `text` 为准；Host 若传入的是清洗/截断后的文本，必须同步给出一致的 `lineCount` 与 `text`，
  否则定位会以实际文本行数为准。
- 文件只从开头截断，不做语义分块/检索；超大文件建议 Host 分组多次调用 `extractNotes`，再带笔记调用
  `composeCompile`（`notes` 支持多批）。`composeCompile` 的 `existingPage.content` 全文会交给模型，但
  文档极长时仍受模型上下文限制，Host 应控制单次输入规模。
- 省略号引用按有序片段匹配、仍要求各片段真实存在；若模型把不相邻的句子拼成一段，校验会失败并丢弃，这是有意从严。
- `extractNotes` 的 `notes` 允许包含无引用的归纳性文字（否则无法写研究笔记）；只有**所有内容都因引用无效而清空**才报错。
- 模型重试共用同一提示词并附加格式纠正，不更换 temperature；`signal` 在每次调用前后都会检查。
- `extractNotes` 输入中的 `groupIndex/totalGroups` 仅作为进度上下文写入提示词，不改变批大小。
- 提示词为中文场景优化；非中文材料的引用校验仍可用，但摘要/分类质量未针对其他语言调优。

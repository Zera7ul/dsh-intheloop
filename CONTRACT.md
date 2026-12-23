# 知无不言 · 内部接口契约（实现以本文件为准）

本文件是 Host、UI、core、compiler 之间的协作契约。所有接口与字段都使用 camelCase；时间为 ISO 字符串；金额无关。UI 所有可见文案为中文。

## 0. 目录与所有权

```
knowledge-plugin/
  package.json / cordis.patch.yml / index.js        Lead（插件入口、Host 装配、工具注册）
  lib/*.js                                           Lead（HTTP API、JobManager、DSH 模型适配）
  packages/knowledge-core/src/*.js                   Lead（db/扫描/检索/页面/草稿/来源/设置/快照）
  packages/knowledge-core/src/parsers.js             parser 队友（各格式解析，只依赖 node:* 与已装依赖）
  packages/knowledge-core/test/parsers.test.mjs      parser 队友
  packages/knowledge-compiler/src/*.js               compiler 队友（提示词、调用、校验、纯函数）
  packages/knowledge-compiler/test/*.test.mjs        compiler 队友
  packages/knowledge-ui/client.js + 组件文件          ui 队友（浏览器半边）
  README.md / docs/*                                  Lead（最终文档）
```

- `knowledge-core`、`knowledge-compiler` 不 import DSH 包、不读 `ctx`；只做纯 Node 逻辑。模型调用通过注入的 `llm` 函数。
- 根目录已 `npm install`：`fflate`、`node-html-parser`、`pdfjs-dist`、`picomatch`、`yaml`。运行时是 Electron 44 的 Node 24（`node:sqlite` 可用）；测试用系统 node 22 也可用 `node:sqlite`（会打印实验警告）。不要新增重依赖，不运行构建步骤。
- 测试用 `node --test ...`。不要改写别人拥有的文件；若要改接口，先消息告知 Lead。

## 1. 数据与文件

每个知识库存于用户选择的独立目录（默认 `<DSH_HOME>/intheloop/knowledge/<id>`）：

```
knowledge.db  config.yaml  wiki/{index.md,projects/,people/,topics/,events/,notes/}
cache/parsed/<fileId>.txt  cache/thumbnails/  drafts/<draftId>.md  history/<slug>/<vNNNN>-<stamp>.md  logs/
```

- 原始文件绝不移动、修改、删除。只读取用户明确添加的来源。
- 前缀：`wiki/` 页面是 `Markdown + YAML frontmatter`，可脱离 DSH 阅读。AI 内容一律先进入 `drafts/` 且 `status: pending`；人确认后才写正式 `wiki/`。draft 文件同样 Markdown + frontmatter，采纳/忽略后更新其 `status`。
- `history/` 在创建与每次更新页面时保存完整 Markdown 快照（含 frontmatter）；旧版本不删。`wiki/index.md` 由页面元数据自动生成（不要把它当页面入库）。
- `cache/parsed/` 存提取出的纯文本，可再生；`knowledge.db` 存索引、FTS 与关系。
- 复制文件路径一律用宿主绝对路径。路径只来自人工输入/选择或已入库来源；文件扫描与重扫必须拒绝解析到 source root 之外的符号链接。不跟随目录符号链接。支持上限（V0.1）：单库单次 5000 个文件、单文件 25 MB（设置可调但不超过 100MB）。

类别固定：
```js
CATEGORIES = [
  { id:'projects', label:'项目' }, { id:'people', label:'人物' },
  { id:'topics', label:'主题' }, { id:'events', label:'事件' }, { id:'notes', label:'笔记' }
]
```
页面路由稳定标识用 `slug`（小写字母数字与连字符；中文标题可用 `page-<hash>` 或时间戳回退）。URL 中 slug 不含 `/`。

## 2. 核心数据形状

```ts
KbSummary = { id, name, description, storagePath, createdAt, updatedAt,
  counts:{ files, pages, draftsPending, sources, unsupported, needsOcr } }

Source = { id, kind:'file'|'directory', path, includeSubdirectories:boolean,
  excludePatterns:string[], addedAt, lastScannedAt, fileCount, indexedCount,
  duplicateCount, needsOcrCount, unsupportedCount, missing:boolean }

ScanItem = { kind, path, includeSubdirectories?, excludePatterns? }
ScanFile = { path, relPath, name, ext, size, status:'supported'|'already_indexed'|'duplicate'|'unsupported'|'needs_ocr', reason?, duplicateOf? }

Citation = { ref:number, fileId:string, path:string, startLine:number, endLine:number,
  quote:string, note?:string }
// ref 对应正文中的 [1] [2]…；path 是原始文件绝对路径；quote 为原文摘录。

FileDetail = { id, path, name, ext, size, lineCount, status, parsedAt, modifiedAt,
  summary:string|null, keyPoints:string[], aiTags:string[], aiCategory:string|null,
  needsOcr:boolean, error:string|null }

PageSummary = { id, slug, title, category, categoryLabel, tags:string[], summary,
  sourceCount, createdAt, updatedAt, version, filePath } // filePath 相对知识库
PageDetail = PageSummary & { content:string, citations:Citation[] }

DraftSummary = { id, title, kind:'new'|'update'|'conflict'|'note', kindLabel, category:string|null,
  categoryLabel:string|null, targetSlug:string|null, targetTitle:string|null,
  tags:string[], summary, status:'pending'|'approved'|'rejected', origin:'ai'|'chat'|'human',
  createdAt, updatedAt, reviewedAt:string|null, sourceCount, confidence:number|null,
  excerpt, filePath, slugExists:boolean } // slugExists=true 仅针对待写入 new/note 且同名页面已存在
DraftDetail = DraftSummary & { content:string, citations:Citation[], slug:string|null, meta:object }

Job = { id, task:'index'|'duplicates'|'summary'|'classify'|'compile'|'relate'|'conflicts',
  label, status:'queued'|'running'|'pausing'|'paused'|'completed'|'failed'|'cancelled',
  total, completed, failed, skipped, currentItem:string|null, error:string|null,
  params:{ sourceIds:string[], fileIds:string[], instructions:string, targetSlug:string|null },
  estimate, model:{provider,model}|null, result:object|null,
  createdAt, startedAt:string|null, updatedAt, finishedAt:string|null }
```

`Citation.ref` 必须与正文标记一致。AI 草稿中只有通过「文件存在 + 行号有效 + quote 归一化后确实出现在对应行范围」校验的引用才能写入；无效引用必须被丢弃并产生 warning（不得伪造）。若所有引用都无效，该草稿要保留明确警告/不要冒充已证实。

## 3. HTTP JSON API

- 基础路径：`/api/intheloop`，由 `ctx.webServer.register({kind:'prefix', path:'/api/intheloop', handler})` 注册。UI 用同源相对地址请求。仅允许 GET/POST/PUT/PATCH/DELETE 的 JSON 响应；同源校验（Origin 若存在必须与 Host 同源，防止跨站读取本地文件）。错误统一：HTTP 4xx/5xx + `{ ok:false, error:{ code:'...', message:'中文可直接展示', details?:any } }`。成功 `{ok:true, ...}`。
- 文件浏览接口不递归读取，只列目录；真正的递归扫描只发生在用户确认来源时。

### 3.1 引导 / 知识库
| 方法 路径 | 请求 | 响应 |
|---|---|---|
| GET `/bootstrap` | — | `{ok:true, app:{name:'知无不言',version}, knowledgeBases:KbSummary[], model:{provider,model}|null, limits:{maxFiles:5000,maxFileMb:25}, defaultStorageRoot}` |
| POST `/knowledge` | `{name, description?, storagePath?}` | `{ok:true, knowledge:KbSummary}`；name 必填。path 可空→默认目录；已存在非空且不是本插件知识库的目录→409 `STORAGE_NOT_EMPTY`；已注册→409 `KB_EXISTS` |
| GET `/knowledge/:id/overview` | — | `{ok:true, knowledge:KbSummary, stats:{files,pages,sources,words,totalChars,pendingDrafts,pendingConflicts,indexedAt,storageBytes}, recent:[{type:'page'|'draft'|'file', id, title, at, subtitle?}], activeJob:Job|null}` |
| PATCH `/knowledge/:id` | `{name?, description?}` | `{ok:true, knowledge}` |
| GET `/knowledge/:id/settings` | — | `{ok:true, settings:{parse:{maxFileMb,maxTextChars}, ai:{mode:'inherit'|'custom',provider,model}}, availableModel:{provider,model}|null, storagePath, configPath}` |
| PUT `/knowledge/:id/settings` | `{parse?:{maxFileMb?,maxTextChars?}, ai?:{mode?,provider?,model?}}` | `{ok:true, settings, availableModel}` |

### 3.2 文件系统浏览与来源
| 方法 路径 | 请求 | 响应 |
|---|---|---|
| GET `/fs/browse?path=&mode=both` | path 空→返回 `{path:null,parent:null,roots:[{name,path}],dirs:[],files:[]}`；path 为目录→`{path,parent,roots,dirs:[{name,path}],files:[{name,path,size,ext}]}`。`mode=dirs` 时 files 为空。非目录/无权限→400。 |
| POST `/knowledge/:id/sources/scan` | `{items:ScanItem[]}` | `{ok:true, scan:{scanId, summary:{discovered,supported,duplicates,unsupported,needsOcr,alreadyIndexed,excluded}, files:ScanFile[], items:[{kind,path,includeSubdirectories,excludePatterns,exists,warning?}], warnings:string[], expiresAt}}`；不写库、不改来源，只生成预览（可读 metadata、hash 判重）。 |
| POST `/knowledge/:id/sources/commit` | `{scanId}` | `{ok:true, indexed, skipped, alreadyIndexed, duplicates, unsupported, needsOcr, errors:[{path,message}], sources:Source[]}`。确认后本地解析入库，不调用模型。重复/不支持/OCR 文件不入 FTS。 |
| GET `/knowledge/:id/sources` | — | `{ok:true, sources:Source[], stats:{discovered,indexed,duplicates,unsupported,needsOcr,excluded}, files:[FileDetail]}` |
| DELETE `/knowledge/:id/sources/:sourceId` | — | `{ok:true, removed:{sourceId, filesRemoved, filesKept}, sources:Source[]}`；只解除来源/删索引，不删原始文件；被其他来源引用的文件保留。 |
| POST `/knowledge/:id/rescan` | `{sourceId?}` | `{ok:true, added, updated, removed, unchanged, duplicates, needsOcr, unsupported, errors, sources:Source[]}`。不调用模型；返回后 UI 重新拉 overview/sources。 |
| GET `/knowledge/:id/files/:fileId` | — | `{ok:true, file:FileDetail, content:string, truncated:boolean}` 原文提取文本，供逐行定位。 |
| DELETE `/knowledge/:id/files/:fileId` | — | `{ok:true, removed:{fileId,path,name,status,error}, excludedPatterns:[{sourceId,pattern}], removedSourceIds:string[], sources:Source[], ...}`；只删索引与解析缓存，并给目录来源追加排除规则，不修改原始文件。 |
| DELETE `/knowledge/:id/files` | `{fileIds:string[]}`（上限 500） | `{ok:true, removed:[...], excludedPatterns:[...], removedSourceIds:string[], failures:[{fileId,code,message}], sources:Source[], ...}`；批量版，逐个复用单文件移除逻辑，单个失败不影响其余项，不修改原始文件。 |
| POST `/knowledge/:id/dedupe` | — | 重复检测同步报告 `{ok:true, groups:[{hash,size,keep:{path,fileId}, duplicates:[{path}]}], duplicateFiles, scanned}`（也可被 jobs `duplicates` 调用）。 |

扫描状态优先级：`already_indexed`（同绝对路径已在库）→ `duplicate`（同内容已被库内其他路径或本批前一个文件占用）→ `needs_ocr`（图片，或无文本的 PDF，或 `reason`）→ `unsupported` → `supported`。`excluded` 是匹配排除规则而未纳入统计的文件数；`discovered` = 通过基本遍历且未排除的文件数（= supported + alreadyIndexed + duplicates + unsupported + needsOcr）。

支持解析 V0.1：`.txt .md .markdown .mdx .html .htm`，常见代码/文本（js/mjs/cjs/jsx/ts/tsx/py/java/c/cc/cpp/h/hpp/cs/go/rs/rb/php/swift/kt/kts/scala/sh/bash/zsh/ps1/sql/json/yaml/yml/toml/ini/cfg/conf/css/scss/less/vue/svelte）、`.docx .xlsx .pptx .pdf`（仅文字层）。图片 jpg/jpeg/png/webp/bmp/tif/tiff → `needs_ocr`。`.doc .xls .ppt .xmind .zip .rar .wps` 等 → `unsupported` 并给出原因。

### 3.3 全局搜索
`GET /knowledge/:id/search?q=&limit=30` → 
```js
{ok:true, query, tookMs, total, groups:{
  wiki:[{type:'wiki', id, slug, title, category, categoryLabel, path, line, excerpt, score}],
  files:[{type:'file', id, path, name, ext, line, excerpt, score}],
  drafts:[{type:'draft', id, title, kind, status, line, excerpt, score}]
}}
```
中文按 bigram 分词进 FTS5（CJK 连续串切成重叠二元组；单字/ASCII 按词），查询 token 之间 AND；FTS 无结果或单字时回退 `LIKE`。`line` 为 1 起算的命中行；`excerpt` 约 200 字符内、命中词周围文本。Wiki 只搜正式页面，drafs 单独组。limit 限制每组数量（默认每组最多 `limit`，可按分数排序混合）。`q` 空→400 或 `{total:0,...}`（推荐后者）。

### 3.4 Wiki 页面
| 方法 路径 | 请求 | 响应 |
|---|---|---|
| GET `/knowledge/:id/pages` | — | `{ok:true, pages:PageSummary[], categories:[{id,label,count}], total}` |
| POST `/knowledge/:id/pages` | `{title, category, tags?, summary?, content, citations?}` | `{ok:true, page:PageDetail}`。人工新建直接写正式 Wiki（历史留档） |
| GET `/knowledge/:id/pages/:slug` | — | `{ok:true, page:PageDetail}` |
| PUT `/knowledge/:id/pages/:slug` | `{title?, category?, tags?, summary?, content?, citations?}` | `{ok:true, page:PageDetail}`；旧版本先入 history；可改分类（旧文件移动/清理，DB 更新）；更新 FTS 与 `wiki/index.md` |
| GET `/knowledge/:id/pages/:slug/history` | — | `{ok:true, history:[{version, file, at, bytes}]}` 按时间新→旧；读取文件列表即可 |

正文引用标记形如 `[1]`；页面 frontmatter 内嵌 sources 列表（Citation[]）。人类编辑可保留这些标记与引用。

### 3.5 草稿 / 待确认
| 方法 路径 | 请求 | 响应 |
|---|---|---|
| GET `/knowledge/:id/drafts?status=pending\|approved\|rejected\|all` | 默认 pending | `{ok:true, drafts:DraftSummary[], counts:{pending,approved,rejected,new,update,conflict,note}}`（counts 针对全库，便于 tab 显示） |
| GET `/knowledge/:id/drafts/:draftId` | — | `{ok:true, draft:DraftDetail}` |
| PUT `/knowledge/:id/drafts/:draftId` | `{title?,category?,tags?,summary?,content?,citations?,targetSlug?}` | `{ok:true, draft:DraftDetail}`；只有 pending 可改；更新 `drafts/<id>.md` |
| POST `/knowledge/:id/drafts/:draftId/approve` | `{title?,category?,tags?,summary?,content?,citations?}` 可空 | `{ok:true, mode:'created'|'updated'|'acknowledged', page?:PageDetail, draft:DraftSummary}`。`new/note`：slug 已存在则更新现有页面（旧版留档），否则创建；`update`：目标必须存在；`conflict`：仅标记已确认（不写 Wiki）。 |
| POST `/knowledge/:id/drafts/:draftId/reject` | `{}` | `{ok:true, draft:DraftSummary}`；仅 pending；保留草稿文件并标 rejected |
| POST `/knowledge/:id/drafts/:draftId/reopen` | `{}` | `{ok:true, draft:DraftSummary}`；approved/rejected→pending（可选 UI） |

`kindLabel`: new=新知识, update=更新建议, conflict=矛盾发现, note=对话笔记。`origin`: ai/chat/human。来自对话或 AI 的均 `pending`。同意后写页面顺序：草稿先写文件，页面写入 + history + FTS + index.md，再标 draft approved；失败则返回错误，不静默丢内容。

### 3.6 AI / 本地任务
| 方法 路径 | 请求 | 响应 |
|---|---|---|
| POST `/knowledge/:id/jobs/plan` | `{task, sourceIds?:[], fileIds?:[], instructions?:'', targetSlug?:null\|slug}` | `{ok:true, plan:{task,label,description,requiresModel,model,itemCount,unit,selection:{fileCount,sourceIds},estimate:{calls,inputTokens,outputTokens,totalTokens,note},groups:[{index,fileCount,fileIds,chars}],targetSlug?,targetTitle?,warnings:string[],canRun:boolean,reasons:string[]}}`。模型不可用→400 `MODEL_UNAVAILABLE`（本地 index/duplicates 不需要模型）。无文件→400 `NO_FILES`。 |
| POST `/knowledge/:id/jobs` | 同上 | `{ok:true, job:Job}`；同一知识库同时只允许一个未结束任务（queued/running/pausing/paused）→409 `JOB_ACTIVE` 并带 `activeJob`。开始后异步执行，立即返回。 |
| GET `/knowledge/:id/jobs?limit=8` | — | `{ok:true, jobs:Job[], activeJob:Job|null}` |
| GET `/knowledge/:id/jobs/:jobId` | — | `{ok:true, job:Job, items?:[{idx,stage,kind,title,status,error}]}` 供轮询（建议 700ms） |
| POST `/knowledge/:id/jobs/:jobId/pause` | `{}` | `{ok:true, job}`；仅对 AI 任务；请求暂停并中止当前调用，当前项回到 pending，状态→paused。 |
| POST `/knowledge/:id/jobs/:jobId/resume` | `{}` | `{ok:true, job}`；paused 或含失败项的 completed/failed→继续 pending/failed 项。 |
| POST `/knowledge/:id/jobs/:jobId/cancel` | `{}` | `{ok:true, job}`；终态 cancelled。 |

任务与模型调用（全部由用户主动开始；仅五个 AI 任务发送内容给模型）：
- `index`（本地）：重扫所有/选中来源；零 token。`duplicates`（本地）：扫描来源报告重复；零 token。
- `summary`：逐文件总结（每文件 1 次调用）；写 files.summary / keyPoints / aiTags（可复用 compiler `summarizeFile`）。
- `classify`：逐文件分类与标签（每文件 1 次）；写 files.aiCategory（五类之一）+ aiTags。不确定可留 notes。 
- `compile`：跨文件编译 Wiki。若目标文件总量大：先确保缺摘要的文件有摘要（`prepare` 项，追加调用），再分组 `map` 提炼带引用的研究笔记，最后 `compose` 汇总成一篇 Markdown 草稿（引用原始文件）；小规模可直接 compose。`targetSlug` 存在时为更新建议（kind update），否则 new。结束 result `{drafts:[{id,title,slug,category,kind}], warnings}`。
- `relate`：分批发现文件间关联，每批生成一篇主题为「关联」的草稿（kind new，category topics/notes，附引用）。result 同上。
- `conflicts`：分批对照选定文件（以及现有 Wiki 页面摘要）找矛盾/过期信息；每个发现一条 conflict 草稿（kind conflict，含严重度/证据）。result `{conflicts:n, drafts:[...]}`。
- 运行中 `completed+failed` 达到 total 即终态；单项失败不中断其他项；最终合成/致命错误记 job.error → failed。暂停/取消时不得把未完成项误记成功或失败；调用中止后该项保持 pending。重启后遗留的 running/queued 任务标 failed（可 resume 重试），不得卡死。
- 计划中的 token 是粗略估算（中文约 chars/2、英文约 chars/4 + 固定开销）；UI 明确标注「估算」。`requiresModel` 决定是否检查模型可用。
- 进度字段：`currentItem` 为人类可读短文本（如文件名或「汇总研究笔记」）；`total = completed + failed + skipped + 未完成项`。

### 3.7 模型配置
- 默认 `settings.ai.mode='inherit'`：使用 Host 的 `ctx.agentDefaultModel.currentSelection()`（实时读取），零额外配置。`mode='custom'` 时可填 provider/model；如果 Host 拒绝该路由，任务失败并在 job.error 展示原因，提示切回跟随默认。
- API 层拿到统一 `llm` 适配：`stream({system, messages:[{role:'user',content:[{type:'text',text}]}], maxTokens, temperature, signal, purpose}) → async iterable/text`。compiler 只依赖最小 `complete({system, prompt, maxTokens=..., temperature=..., signal, purpose}) → Promise<string>`（由 Lead 在 KnowledgeService 中注入；compiler 单测用 mock）。

## 4. 浏览器半边（knowledge-ui）
- `client.js` 必须是独立可加载的浏览器模块：`window.__ModuleLoader__.load({ id:'dsh-intheloop', factory(require){ ... return module.exports } })`，导出 `{ isPlugin:true, inject:['slots'], apply(ctx){...} }`。只 `require('react')` 及自家相对模块（若有）；不要 import `@deepseek-ai/*`，不要 JSX/TS 构建。可用 `React.createElement`（建议别名 `h`）或独立预构建纯 JS。
- 注册：`ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({name:'sidebar.panellist', id:'intheloop', order:7, label:()=> '知识库'}, KbIcon))` 和 `ctx.slots.inject('main', () => ctx.slots.register({name:'main', key:'intheloop'}, KnowledgeApp))`。图标用 `currentColor` 的内联 SVG（书本/知识节点）。不要套 iframe。
- 所有样式限定在 `.zwby-*` 作用域；只用 DSH 主题 CSS 变量，不硬编码色值（可在 :root 找不到时用 `color-mix`/透明；先用工具或运行中页面确认真实变量名，例如 `--dsh-*`；若不确认就用 `currentColor` 与 `color-mix(in srgb, currentColor ...)`、透明、继承字体）。支持明暗主题（由宿主变量自动切换）。响应式：窄面板可折叠侧栏/横向滚动。
- 信息架构（均为插件内管理页，带自己的内部导航或紧凑 tabs）：知识库切换/新建；六个主区域：🏠 知识概览、📁 数据来源、📚 知识 Wiki、🔍 全局搜索、📝 待确认、⚙️ 设置。概览显示文件/知识/待处理/最近更新，以及「开始 AI 加工」快捷入口。来源：添加文件（多选）、添加目录（可多选不同位置）、是否包含子目录、排除 glob（逗号/换行分隔）；扫描预览表（发现/可索引/重复/暂不支持/预计 OCR），确认后才 commit；来源卡显示统计、重新扫描、移除（二次确认，不删原文件）。AI 加工：选择任务（建立索引/重复检测/摘要/分类/编译 Wiki/发现关联/检查冲突）、勾选来源范围（不选=全部）、可选目标页面（编译时新建/更新建议）、输入补充指令；先展示 plan 预计处理量与 token（本地任务注明不消耗），用户点击开始；运行中进度条、当前项、完成/失败数、暂停/继续/取消；完成显示结果并可跳转到待确认；一次只运行一个任务。Wiki：分类过滤、列表、阅读页（Markdown 渲染+引用来源卡片可点开原文）、编辑、保存、新建；Markdown 渲染必须安全（不 dangerouslySetInnerHTML 未净化内容；可写安全的小型 Markdown 渲染器或用 React 节点解析；禁止 raw HTML）。搜索：输入、分组结果（Wiki/文件/草稿），点击文件/草稿显示内容并定位行号、高亮，引用/原文可打开；预览用 API 获取。待确认：tabs（全部/新知识/更新建议/矛盾发现/对话笔记，或按 kind 过滤），详情编辑（标题/分类/标签/摘要/正文），引用来源列表可打开原文，按钮：采纳（conflict 为「标记已确认」）、忽略；采纳前提醒同名将更新等；显示 AI 来源、置信度（如有）、slug 冲突提醒。设置：知识库名/描述、存储位置（只读展示）、解析规则（maxFileMb、maxTextChars）、模型（跟随 DSH 默认 / 自定义 provider+model）；保存；可显示模型接口状态。文件选择器：用 `/fs/browse` 的目录浏览器弹窗选择目录（可多选加入待选列表）和多选文件；避免「输入路径」为唯一方式；路径也可编辑。新建知识库弹窗：名称、描述、存储目录（目录选择器）；创建后切到新库。无知识库时显示友好的空状态+创建按钮。
- 错误处理：API 错误显示中文 toast/banner；所有 destructive 操作二次确认；按钮 loading 时禁用防重复；所有表单有可访问 label/aria。
- 可拆为 `packages/knowledge-ui/client.js` + `ui/*.js`（通过相对 require 或统一打包到 client.js）。交付前自我检查语法；Lead 会做浏览器端验证。不要修改包根文件/后端。
- 设计方向：安心、克制、信息密度适中；避免营销落地页感；与 DSH 原生的列表/卡片/设置风格一致。汉字为主，衬线/等宽仅用于点缀（如计数、引文）；细微层次和交互反馈。一定要有真实可用的完整流程，而非静态样稿。

## 5. 工具与模型适配（Lead）
- 六工具：`kb_list`, `kb_search`, `kb_read`, `kb_sources`, `kb_compile`, `kb_propose_update`；在任何对话中可调用。仅显式传参访问；搜索/读取不调用模型；`kb_compile` 提交草稿待确认（可能通过 Job 执行或同步编译——最终必须进入 pending）；`kb_propose_update` 提交对话结论为 pending（update 或 note）。所有工具返回文本且含可读 ID/路径以便后续操作。工具不要求人工点击 UI，但 AI 生成内容绝不直接进正式 Wiki。
- `kb_compile` 若运行时间较长：工具应在后台启动 Job 并返回 jobId/状态，提示用户在「知识库 → 待确认」查看，或等待完成？契约：工具调用会在超时内同步执行小规模编译，然后返回 draftId；规模大则返回 job 排队说明 + jobId。具体实现由 Lead 定，返回文本必须清楚。

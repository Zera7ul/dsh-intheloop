# In The Loop · 知无不言

> 选择本地文件或目录，AI 自动理解、整理并关联，生成可持续维护的个人 Wiki。

**In The Loop**（中文名「知无不言」，npm 包名 `dsh-intheloop`）是 DeepSeek Harness（DSH）的一个本地优先知识库插件：在 DSH 左侧栏有一个独立的「知识库」入口，同时在对话中提供 6 个 `kb_*` 工具。原始文件留在原地，插件只在用户指定的存储目录里维护索引、草稿、历史快照与 Markdown + YAML 的正式 Wiki；即使卸载插件，Wiki 仍然可以用任何 Markdown 编辑器阅读和维护。

源码仓库：<https://github.com/Zera7ul/dsh-intheloop>

第一版（V0.1）聚焦一条完整的使用闭环：

> 选择一个目录 → 本地建立索引 → 主动触发 AI 理解与编译 → 在「待确认」中审阅带原文引用的草稿 → 人工修改并采纳为正式 Wiki → 在 DSH 对话里直接提问、引用与沉淀。

## 三条基础约束

1. **只读用户明确添加的来源**：`kb_*` 工具只能看到已授权索引的来源；插件 HTTP 接口只允许本机同源页面访问，不提供任意路径读取。
2. **本地索引不发内容给模型**：建立索引、重复检测、全文搜索完全在本地完成；只有用户主动触发 AI 任务（生成摘要、智能分类、编译 Wiki、发现关联、检查冲突）或对话中明确要求 `kb_compile` / `kb_propose_update` 时，才会把对应的已索引文本交给 DSH 当前配置的模型。
3. **AI 内容默认只进入草稿**：AI 生成的知识、矛盾与更新建议进入「待确认」；人工采纳（可先编辑）后才写入正式 Wiki，并在 `history/` 留下历史快照。

## 功能一览（V0.1）

| 页面 | 主要能力 |
| --- | --- |
| 🏠 知识概览 | 文件数量、知识页面数量、最近更新、待处理草稿/矛盾、AI 任务状态 |
| 📁 数据来源 | 添加单文件 / 多文件 / 单个目录 / 多个目录（支持是否包含子目录、排除规则）；添加后先看扫描预览再确认索引；移除来源（不删除原文件与已沉淀的 Wiki）；重新扫描（手动刷新）；重复检测；已入库文件**点击来源卡片即可只看该来源的已入库文件**（含子目录文件；再点一次或点「显示全部文件」恢复全部），批量管理支持勾选、**按住鼠标左键拖动连续选择**、**Shift 点击按区间选择**（类似 Excel）、全选/清空选择与批量移除索引（只删索引与缓存，不改原文件，目录来源自动追加排除规则防止重新扫描复活） |
| 📚 知识 Wiki | 分类浏览（projects / people / topics / events / notes）、阅读、新建与编辑、查看本地历史版本快照（只读预览；旧版内容可复制回编辑器保存以完成回退） |
| 🔍 全局搜索 | 文件名、原始文件正文、正式 Wiki 页面与草稿的全文检索（SQLite FTS5 + 中文分词友好切分），命中片段带行号，可跳转原文定位 |
| 📝 待确认 | AI 生成的摘要/分类结果、编译草稿、关联笔记、矛盾与更新建议；支持编辑、采纳、拒绝、重新打开 |
| ⚙️ 设置 | 存储位置（新建知识库时指定）、解析规则（大小/排除等）、模型配置（跟随 DSH 默认，或自定义 provider / model） |

支持在一个 DSH 实例中创建多个互相独立的知识库（例如「工作」「个人」「学习」），各自有独立的目录、索引与 Wiki；界面顶部可切换。

### AI 任务与 Token 消耗

| 操作 | 执行内容 | 消耗模型 Token | 说明 |
| --- | --- | --- | --- |
| 建立索引 | 提取文件信息与正文、写入 FTS | 否 | 添加来源确认后执行，或「重新扫描」时增量执行 |
| 重复检测 | 识别相同内容（哈希） | 否 | 本地计算 |
| 生成摘要 | 逐个文件理解并写摘要、要点、标签 | 是 | 执行前展示预计处理量 |
| 智能分类 | 为已索引文件生成标签与建议分类 | 是 | 结果进入待确认 |
| 编译 Wiki | 跨文件归纳知识，生成带引用的 Markdown 草稿 | 是 | 可指定目标页面（更新已有页面）或新建 |
| 发现关联 | 建立知识页面/文件之间的联系，生成关联笔记草稿 | 是 | 结果进入待确认 |
| 检查冲突 | 查找页面与资料之间的矛盾或过期信息 | 是 | 生成 `conflict` 草稿 |

- 所有 AI 任务由用户主动触发；执行前先计算并展示预计处理量（文件数、字符数、步骤数、模型路由等）。
- AI 任务支持**暂停 / 继续 / 取消**，并按任务项记录进度，可在中断后**断点续作**；本地任务（索引、重复检测）不支持暂停，但可取消。
- 模型调用复用 DSH 宿主的 `llm` 能力与凭据（`ctx.get('llm').stream`），插件不保存任何 API Key，也不需要单独配置第二套模型服务；默认跟随 DSH 当前默认模型，可在知识库设置中改为自定义 provider / model。

### DSH 对话工具

| 工具 | 作用 |
| --- | --- |
| `kb_list` | 列出可用知识库（名称、ID、存储位置、统计） |
| `kb_search` | 在指定知识库中搜索 Wiki 页面、原始文件与草稿，返回片段、行号与 ID |
| `kb_read` | 读取指定内容：`page`（slug）、`file`（fileId，带行号的提取文本，可按行分段）、`draft`（draftId） |
| `kb_sources` | 查看已授权的数据来源与索引统计 |
| `kb_compile` | 对已索引文件发起 AI 编译，生成带原文引用的 Wiki 草稿（小规模直接返回草稿 ID，大规模返回 jobId 并可轮询等待） |
| `kb_propose_update` | 把对话中的结论 / 笔记 / 对已有页面的更新建议提交到「待确认」，可附带可核验的原文引用 |

对话示例：

- 「搜索工作知识库，找出所有与项目验收有关的资料。」
- 「将这个目录中的文件整理成一篇项目 Wiki，按时间线组织内容，并保留原文引用。」
- 「对比这三份方案的差异，把最终确认的内容补充到知识库。」
- 「将我们刚才讨论的结论整理成一篇知识笔记，提交给我确认。」

`kb_*` 工具只做读写与提交草稿；**不会**直接写入正式 Wiki。

## 安装

要求：DeepSeek Harness `>=0.3.0-rc.1 <0.4.0`（已在 `0.3.0-rc.4` 上实测），Node.js `^22.19.0 || >=24.0.0`。

### 方式 A：通过 DSH 插件管理安装（推荐）

在 DSH 会话中或通过插件管理界面，把本仓库根目录（包含 `package.json` 的插件目录）作为本地插件包安装：

```js
plugin_manager({ action: 'install_bundle', target: '<绝对路径>/dsh-intheloop' })
```

安装后 `plugin_manager` 会完成依赖安装并把插件加入当前 profile；随后重载或重启 DSH，左侧导航栏即出现「知识库」入口。工具 `kb_*` 会出现在 DSH 对话的可用工具中。

### 方式 B：手动放入 profile（开发调试）

1. 在本目录执行 `npm install`（或 `pnpm install`）安装运行依赖（`fflate`、`node-html-parser`、`pdfjs-dist`、`picomatch`、`yaml`）。
2. 在 DSH profile 的 `cordis.patch.yml` 中插入节点（本插件自带 `cordis.patch.yml`，bundle 安装会自动应用）：

   ```yaml
   - insert:
       - id: intheloop
         name: 'dsh-intheloop'
   ```

3. 重载 DSH 后，浏览器端入口 `packages/knowledge-ui/client.js` 会随 `dsh.client` 声明加载。

> 开发提示：浏览器端插件改动需要 Web 构建产物同步（`pnpm run dev:web` 或按 DSH 插件开发流程重建）；仅 Host 侧改动重载插件即可。

## 使用流程

1. **创建知识库**：打开左侧栏「知识库」→ 新建知识库（例如「工作知识库」），可指定独立的存储目录；默认位于 `$DSH_HOME/intheloop/knowledge/<知识库ID>`。
2. **添加来源**：「数据来源」→ 添加文件 / 添加目录 → 可设置是否包含子目录与排除规则（逗号或换行分隔，支持如 `node_modules`、`*.log`、`drafts/**` 的 gitignore 风格模式）。
3. **查看扫描预览**：显示发现文件、支持解析、重复文件、暂不支持、预计需要 OCR、已索引数量等；确认后才开始建立索引。首次添加不会自动扫描全盘，也不会调用模型。
4. **建立索引**：确认后本地解析正文并按行分片写入 SQLite + FTS5；索引过程显示进度。之后可手动「重新扫描」增量刷新。
5. **AI 理解与编译**：在「数据来源」或「知识概览」的 AI 任务区选择「生成摘要 / 智能分类 / 编译 Wiki / 发现关联 / 检查冲突」，查看预计处理量后启动；可暂停、继续、取消。
6. **审阅与采纳**：进入「待确认」，阅读草稿及其原文引用（可跳转原文行号）；编辑后「采纳」写入正式 Wiki（新页或更新已有页面，并生成历史版本），或「拒绝」。
7. **在对话中使用**：直接在 DSH 对话里用自然语言调用知识库；`kb_compile`、`kb_propose_update` 的结果同样进入「待确认」。
8. **维护**：在「知识 Wiki」里直接阅读和编辑页面；`history/` 保存历史快照。移除来源只解除索引关系，不删除原始文件，也不删除已经沉淀的 Wiki。

## 支持的文件格式

| 类型 | V0.1 状态 |
| --- | --- |
| TXT / Markdown（含 Markdown、MDX、CSV、TSV、LOG） | ✅ 本地解析 |
| HTML（.html / .htm） | ✅ 本地解析（提取正文文本） |
| 代码 / 配置（Python、JS/TS、Java、Go、Rust、C/C++、SQL、JSON、YAML、TOML、Shell、CSS 等常见扩展名） | ✅ 本地解析 |
| DOCX | ✅ 本地解析（正文、表格） |
| XLSX | ✅ 本地解析（工作表、单元格文本） |
| PPTX | ✅ 本地解析（幻灯片文本；**不含**内嵌图片 OCR） |
| PDF 文字版 | ✅ 本地解析（pdfjs-dist 提取文本层） |
| JPG / PNG / WEBP / BMP / TIFF / GIF 等图片 | ⏳ 只识别并标记「预计需要 OCR」，不解析内容（V0.2 计划） |
| PPT 内嵌图片识别 | ⏳ V0.2 计划 |
| 扫描版 PDF（无文本层） | ⏳ 会被标记、跳过内容（V0.2 计划） |
| XMind | ⏳ 暂不支持（V0.2 计划） |
| DOC / XLS / PPT（旧版二进制） | ⏳ 明确标记「暂不支持」，V0.3 计划 |
| ZIP / RAR / 7z 等压缩包 | ⏳ 明确标记「暂不支持」，请解压后添加 |
| WPS（.wps / .et / .dps） | ⏳ 明确标记「暂不支持」，V0.3 计划 |
| 微信聊天记录 | ⏳ 后续独立扩展 |

解析细节：纯文本支持常见编码识别；文本类文件超过默认上限（约 600,000 字符）会被截断并给出警告；PDF 默认最多解析 500 页；Office/PDF 解析失败会在扫描/索引结果中标记为不支持或错误，不会中断整个任务。

## 数据存储

知识库由**用户指定的独立存储目录**承载（原始文件不移动、不修改）：

```text
Knowledge/
├── knowledge.db          # SQLite：来源、文件、分片、FTS5 索引、AI 任务队列、草稿、页面元数据
├── config.yaml           # 知识库配置（名称、解析规则、AI 模型设置等）
├── wiki/                 # 正式知识资产：Markdown + YAML front matter，可直接用任意编辑器维护
│   ├── index.md
│   ├── projects/
│   ├── people/
│   ├── topics/
│   ├── events/
│   └── notes/
├── cache/
│   ├── parsed/           # 可重新生成的提取文本（<fileId>.txt）
│   └── thumbnails/
├── drafts/               # AI 待确认内容（每个草稿一份 Markdown + YAML）
├── history/              # 页面历史快照（history/<slug>/<版本>）
└── logs/
```

- Wiki 页面是带 YAML front matter（标题、分类、标签、来源等）的 Markdown 文件；来源引用使用 `[[fileId]]` 类锚点与行号，可在界面中点击回溯到原始文件对应行。
- 多知识库注册表位于 `$DSH_HOME/intheloop/`（默认 `~/.dsh/intheloop/`）；每个知识库目录自身包含 `knowledge.db` 与 `config.yaml`，可整体拷贝迁移。
- 兼容更名前的数据目录：如果 `$DSH_HOME/intheloop/` 尚未建立而旧的 `$DSH_HOME/zhiwubuyan/` 存在，插件会沿用旧目录，既有知识库无需手动迁移。

## 插件结构

```text
dsh-intheloop/                     # npm 包 dsh-intheloop，仓库根目录即插件根目录
├── index.js                     # DSH Host 插件入口：服务、REST、工具注册
├── cordis.patch.yml             # bundle 补丁：插入 intheloop 节点
├── package.json                 # dsh.client / bundle / exports / icon
├── icon.svg                     # 插件图标
├── locale/{zh,en}.json          # 插件管理器里的名称与描述
├── lib/
│   ├── service.js               # KnowledgeService：把核心库、任务队列、模型桥接在一起
│   ├── http.js                  # 同源 REST 接口（前缀 /api/intheloop）
│   ├── tools.js                 # kb_list / kb_search / kb_read / kb_sources / kb_compile / kb_propose_update
│   ├── job-manager.js           # AI 任务计划、执行、暂停/继续/取消、断点续作
│   └── model.js                 # DSH llm 服务适配（不直连 provider，不保存 Key）
├── packages/
│   ├── knowledge-core/          # 不依赖 DSH：注册表、扫描、解析器、SQLite/FTS5、Wiki/草稿/历史、检索
│   ├── knowledge-compiler/      # 不依赖 DSH（通过模型适配接口）：摘要、分类、编译、关联、冲突与引用校验
│   └── knowledge-ui/            # 管理界面（React 组件，经 dsh.client 加载，尽量与宿主解耦）
├── test/integration.test.mjs    # 端到端集成测试（假 LLM + 真实核心与接口）
├── test/ui-smoke.cjs            # 管理界面冒烟测试（内置迷你 React 渲染器 + fetch mock，零依赖）
├── CONTRACT.md                  # 模块间接口契约
└── README.md
```

四个模块对应未来拆分路线：`knowledge-core`（文件管理、解析、索引，零 DSH 依赖）→ `knowledge-compiler`（AI 知识编译，通过模型接口适配）→ `knowledge-ui`（管理界面，尽量解耦）→ `dsh-adapter`（即 `index.js` + `lib/` 的侧栏/工具/模型接入）。前三者不 import 任何 `@deepseek-ai/*` 包，便于日后抽出为独立核心、MCP 服务或桌面客户端。

## 开发与测试

```bash
cd dsh-intheloop
npm install
npm test                    # knowledge-core / knowledge-compiler 单元测试
npm run test:integration    # 端到端：真实 registry + 假 LLM + 真实 HTTP 服务
npm run test:ui             # 管理界面冒烟：应用壳加载、六个视图、引用弹窗、历史版本、草稿采纳、任务轮询等
```

集成测试覆盖：创建多知识库、添加来源与扫描预览、确认索引（不调用模型）、FTS5 搜索与原文定位、重复检测、读原文、六个 `kb_*` 工具、AI 摘要与 `kb_compile` 草稿（不直接进正式 Wiki）、编辑并采纳、历史快照、`kb_propose_update` 笔记/更新建议、拒绝与重新打开、重新扫描新增/删除、设置写入 `config.yaml`、跨知识库隔离、越权与跨站请求防护、移除来源后原文件与 Wiki 保留。

界面冒烟测试不启动浏览器，而是在 Node 里加载真实 `packages/knowledge-ui/client.js`，用内置迷你 React 渲染器和 fetch mock 驱动完整交互（20 步）：侧栏与主区插槽注册、知识概览、数据来源与重新扫描、Wiki 阅读与引用原文、历史版本切换、编辑保存、全局搜索、待确认草稿采纳、设置保存、AI 任务计划/启动/轮询/去重报告、点击来源卡片筛选已入库文件 / 显示全部文件、Shift 点击与鼠标拖动区间选择、批量移除索引。

## 已知限制（V0.1）

- 不包含：文件自动变更监听、向量语义检索、自动知识关联调度、知识图谱可视化、微信接入、定时编译（均在后续版本规划）。
- OCR 仅做检测与提示，不做识别；旧版 Office、压缩包、XMind 仅标记不支持。
- 历史版本为本地 Markdown 快照，界面提供只读查看；V0.1 不支持一键回滚，需要把旧版正文复制回编辑器保存（保存本身会生成新快照）。
- 数据来源由运行 DSH 的宿主机器读取；如果 DSH 部署在远程服务器，需另行设计本地文件接入方式。
- 仅面向单用户本机使用：REST 接口限制为本机同源访问，不提供多用户权限模型。
- AI 任务与摘要的质量取决于所选模型；引用会经过原文核验，无法在已索引文件中核验的引用会被丢弃或修正，并在草稿中给出警告。

## 许可

MIT + No Claude License（MITNC-1.0，SPDX: `LicenseRef-MITNC-1.0`），详见 [LICENSE](./LICENSE)。

本许可在 MIT 基础上保留对 Anthropic, PBC 及其关联方（含 Claude 系列模型与服务）的明确排除条款；其他个人或组织可自由使用、修改与分发，但不得向被排除方转授。

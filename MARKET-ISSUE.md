# 插件收录 Issue 文案（《开放插件市场》plugin-add.yml）

提交地址：https://github.com/polang233/dsh-plugin-index/issues/new?template=plugin-add.yml

## 标题

```
[插件收录] dsh-intheloop · 知无不言（In The Loop）
```

## 表单字段

### 插件地址

```
dsh-intheloop
```

> 发布到 npm 后填写包名 `dsh-intheloop`；若暂不发布 npm，可改为公开仓库固定 commit 地址：
> `https://github.com/Zera7ul/dsh-intheloop/blob/<40位commitSHA>/`（仓库根目录含 `package.json`、`cordis.patch.yml` 及构建产物 `packages/knowledge-ui/client.js`）。

### 中文简介

```
选择本地文件或目录，AI 自动理解、整理、关联并生成可持续维护的个人 Wiki：原地索引、不搬动原文件、Markdown + YAML 人机共写，所有知识可追溯至原始资料。提供左侧栏「知识库」入口、全文检索与原文定位、6 个对话工具，AI 生成内容默认进入待确认草稿。
```

### 英文简介（English description）

```
In The Loop (知无不言) — pick local files or folders and let AI index, organize, and compile a traceable, human-editable personal Wiki in Markdown + YAML, without moving your originals. Includes a sidebar Knowledge Base page, full-text search with source locating, and 6 chat tools; AI output lands in review drafts by default.
```

### 截图（1–3 张，可选，建议补充）

```
1. 左侧栏「知识库」入口 + 知识概览（文件数、知识数、最近更新、待处理事项）
2. 数据来源：添加目录 → 扫描结果预览（支持解析 / 重复 / 需 OCR / 不支持）→ 确认建立索引
3. 全文检索命中并定位原文，以及「待确认」草稿中的来源引用与人工确认
```

> 请对截图中的文件路径、个人笔记内容和密钥打码。

### 补充说明

```
- 源码仓库：https://github.com/Zera7ul/dsh-intheloop
- 许可：MIT + No Claude License (MITNC-1.0)，SPDX: LicenseRef-MITNC-1.0；仓库与 npm 包内均含 LICENSE 文件，package.json 已声明 license 与 repository 字段。
- 实测环境：DSH 0.3.0-rc.4（Windows，Node 22）；engines.dsh: >=0.3.0-rc.1 <0.4.0，peerDependencies.react: ^18.2.0 || ^19.0.0。
- 安装方式：通过 dsh.bundle.patch = ./cordis.patch.yml 注册左侧栏入口与路由，前端产物已打包进 packages/knowledge-ui/client.js；无需独立 Web 服务、数据库服务、Docker 或向量数据库。
- 安全边界：只读取用户明确添加的来源并做路径越界校验；本地建立索引期间不向外部模型发送文件内容；REST 接口限制本机同源访问；AI 生成内容默认进入草稿，人工确认后才写入正式 Wiki。
- 主要功能：多知识库管理、文件/目录扫描与预览、本地解析（TXT/MD/HTML/代码/DOCX/XLSX/PPTX/文字版 PDF）与 FTS5 中文全文检索、原文引用定位、6 个对话工具（kb_list / kb_sources / kb_search / kb_read / kb_compile / kb_propose_update）、带引用的 Wiki 草稿编译与人工审核。
```

## 提交前检查清单

- [ ] 在 `https://github.com/Zera7ul` 下创建公开仓库 `dsh-intheloop`，推送源码、`LICENSE`、`README.md`、`cordis.patch.yml`
- [ ] `npm publish` 发布 `dsh-intheloop@0.1.0`（可用 `npm pack --dry-run` 复核清单；当前为 34 个文件 / 241.6 kB）
- [ ] 补齐 1–3 张实测截图并脱敏
- [ ] 提交 Issue；维护者按 CONTRIBUTING.md 检查构建、用途、许可、patch 与安全性，一般 7 天内回复

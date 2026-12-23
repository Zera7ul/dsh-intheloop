// In The Loop（知无不言）· DeepSeek Harness 插件（Host 半边）
//
// 职责：
//   1. 创建知识库核心服务 KnowledgeService（多知识库注册表、采集/解析/索引、FTS5 检索、Wiki 与草稿、AI 任务队列）；
//   2. 在 ctx.webServer 上注册同源 REST 接口（前缀 /api/intheloop），供「知识库」管理界面调用；
//   3. 向 DSH 对话注册六个 kb_* 工具（kb_list / kb_search / kb_read / kb_sources / kb_compile / kb_propose_update）。
//
// 左侧栏「知识库」入口与管理界面由 package.json 的 dsh.client 声明，浏览器半边见 packages/knowledge-ui/client.js。
// 约束：只读取用户明确添加的来源；本地索引不向模型发送内容；AI 生成内容只进入「待确认」草稿，人工采纳后才写入正式 Wiki。
import { KnowledgeService } from './lib/service.js'
import { createHttpHandler, BASE } from './lib/http.js'
import { createKnowledgeTools } from './lib/tools.js'

export const name = 'intheloop'
export const inject = ['webServer', 'tools']

function makeLogger(ctx) {
  const pick = (level) => (...args) => {
    try {
      const raw = ctx && ctx.logger
      const logger = raw && typeof raw === 'function' && raw[level] ? raw : (raw && raw[level] ? raw : null)
      if (!logger) return
      const fn = logger[level]
      if (typeof fn === 'function') fn.call(logger, '[intheloop]', ...args)
    } catch { /* logging must never break the plugin */ }
  }
  return { info: pick('info'), warn: pick('warn'), error: pick('error') }
}

/**
 * Host 插件入口。导出 `apply` 函数形式，供 DSH bundle 加载。
 * @param {any} ctx cordis context（注入 webServer、tools；其余能力由 KnowledgeService 按需读取）
 */
export function apply(ctx) {
  const logger = makeLogger(ctx)

  let service
  try {
    service = new KnowledgeService(ctx, { logger })
  } catch (err) {
    logger.error('初始化知识库核心服务失败：', err && err.stack ? err.stack : String(err))
    throw err
  }

  // 服务生命周期：插件重载/卸载时停止后台任务、释放注册表
  ctx.effect(() => () => {
    try { service.shutdown() } catch (err) { logger.warn('关闭知识库服务时出错：', err && err.message ? err.message : String(err)) }
  })

  // REST 接口（前缀匹配 /api/intheloop）
  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: BASE,
    handler: createHttpHandler(service, logger),
  }))

  // 对话工具（注册在插件作用域内，随插件卸载自动注销）
  for (const tool of createKnowledgeTools(service)) {
    try {
      ctx.tools.register(tool)
    } catch (err) {
      logger.warn(`注册工具 ${tool.name} 失败：`, err && err.message ? err.message : String(err))
    }
  }

  logger.info('已加载：知识库接口 ' + BASE + '，对话工具 6 个（kb_list / kb_search / kb_read / kb_sources / kb_compile / kb_propose_update）。')
}

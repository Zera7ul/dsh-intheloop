// 知无不言 · HTTP JSON API（同源、无状态路由层；业务逻辑全部在 KnowledgeService）
import { AppError, asAppError } from '../packages/knowledge-core/src/index.js'

export const BASE = '/api/intheloop'

const MAX_BODY_BYTES = 2 * 1024 * 1024

function sendJson(res, status, payload) {
  if (res.headersSent) { try { res.end() } catch { /* ignore */ } ; return }
  let body
  try { body = JSON.stringify(payload) } catch (err) {
    body = JSON.stringify({ ok: false, error: { code: 'INTERNAL_ERROR', message: '响应序列化失败。' } })
    status = 500
  }
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  })
  res.end(body)
}

function errorPayload(err) {
  const e = asAppError(err)
  const payload = { ok: false, error: { code: e.code || 'INTERNAL_ERROR', message: e.message || '操作失败，请稍后重试。' } }
  if (e.details !== undefined && e.details !== null) payload.error.details = e.details
  return { status: e.status || 500, payload, appError: e }
}

/**
 * Same-origin guard: if the browser sends an Origin header it must match Host.
 * Non-browser clients (curl, tests) send no Origin and are allowed through — the
 * endpoint is bound to the loopback Host web server and never exposes CORS headers.
 */
function assertSameOrigin(req) {
  const origin = req.headers && req.headers.origin
  const host = req.headers && req.headers.host
  if (origin !== undefined && origin !== null && origin !== '') {
    let parsed
    try { parsed = new URL(String(origin)) } catch { parsed = null }
    if (!parsed || !host || parsed.host.toLowerCase() !== String(host).toLowerCase()) {
      throw new AppError('CROSS_ORIGIN', '已拒绝跨站请求：只允许同源的知无不言界面访问本地知识库。', 403)
    }
  }
  const site = req.headers && req.headers['sec-fetch-site']
  if (site && site !== 'same-origin' && site !== 'none') {
    throw new AppError('CROSS_ORIGIN', '已拒绝跨站请求：只允许同源的知无不言界面访问本地知识库。', 403)
  }
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let received = 0
    let done = false
    const finish = (fn, value) => {
      if (done) return
      done = true
      req.removeListener('data', onData)
      req.removeListener('end', onEnd)
      req.removeListener('error', onError)
      req.removeListener('aborted', onAborted)
      fn(value)
    }
    const onData = (chunk) => {
      received += chunk.length
      if (received > MAX_BODY_BYTES) {
        try { req.resume() } catch { /* ignore */ }
        finish(reject, new AppError('BODY_TOO_LARGE', '请求内容过大（上限 2MB）。', 413))
        return
      }
      chunks.push(chunk)
    }
    const onEnd = () => {
      const text = Buffer.concat(chunks).toString('utf8').trim()
      if (!text) return finish(resolve, {})
      let data
      try { data = JSON.parse(text) } catch { return finish(reject, new AppError('INVALID_JSON', '请求内容不是合法的 JSON。', 400)) }
      if (data === null || typeof data !== 'object' || Array.isArray(data)) {
        return finish(reject, new AppError('INVALID_JSON', '请求内容必须是 JSON 对象。', 400))
      }
      finish(resolve, data)
    }
    const onError = (err) => finish(reject, err instanceof Error ? err : new AppError('BAD_REQUEST', '读取请求内容失败。', 400))
    const onAborted = () => finish(reject, new AppError('REQUEST_ABORTED', '请求被中断。', 400))
    req.on('data', onData)
    req.on('end', onEnd)
    req.on('error', onError)
    req.on('aborted', onAborted)
  })
}

function decodeSegments(restPath) {
  const raw = restPath.split('/').filter((s) => s.length > 0)
  return raw.map((s) => {
    try { return decodeURIComponent(s) } catch { throw new AppError('INVALID_PATH', '路径编码无效。', 400) }
  })
}

function methodNotAllowed(allowed) {
  return new AppError('METHOD_NOT_ALLOWED', `该接口不支持此请求方法（支持：${allowed.join('、')}）。`, 405)
}

/**
 * Build the prefix handler for ctx.webServer.register({kind:'prefix', path: BASE, handler}).
 * @param {import('./service.js').KnowledgeService} service
 * @param {any} [logger]
 */
export function createHttpHandler(service, logger) {
  return async function handler(req, res) {
    const method = String((req && req.method) || 'GET').toUpperCase()
    try {
      if (method === 'OPTIONS') {
        res.writeHead(204, { Allow: 'GET, POST, PUT, PATCH, DELETE, OPTIONS', 'Cache-Control': 'no-store' })
        res.end()
        return
      }
      if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
        throw methodNotAllowed(['GET', 'POST', 'PUT', 'PATCH', 'DELETE'])
      }
      assertSameOrigin(req)

      const url = new URL(String(req.url || '/'), 'http://localhost')
      let restPath = url.pathname
      if (restPath === BASE || restPath.startsWith(BASE + '/')) restPath = restPath.slice(BASE.length)
      const seg = decodeSegments(restPath)
      const query = url.searchParams
      const body = method === 'GET' ? {} : await readJsonBody(req)

      const result = await route(service, { method, seg, query, body })
      if (res.writableEnded) return
      sendJson(res, 200, { ok: true, ...(result || {}) })
    } catch (err) {
      const { status, payload, appError } = errorPayload(err)
      if (status >= 500 && logger && typeof logger.warn === 'function') {
        try { logger.warn('[intheloop] HTTP ' + method + ' ' + String(req && req.url || '') + ' 失败：', appError && appError.stack ? appError.stack : String(appError && appError.message || appError)) } catch { /* ignore */ }
      }
      if (!res.headersSent) sendJson(res, status, payload)
      else { try { res.end() } catch { /* ignore */ } }
    }
  }
}

async function route(service, { method, seg, query, body }) {
  // ---- top-level
  if (seg.length === 1 && seg[0] === 'bootstrap') {
    if (method !== 'GET') throw methodNotAllowed(['GET'])
    return await service.bootstrap()
  }
  if (seg.length === 1 && seg[0] === 'fs') throw new AppError('NOT_FOUND', '接口不存在。', 404)
  if (seg.length === 2 && seg[0] === 'fs' && seg[1] === 'browse') {
    if (method !== 'GET') throw methodNotAllowed(['GET'])
    return await service.browseFs(query.get('path') || '', query.get('mode') || 'both')
  }

  // ---- /knowledge
  if (seg[0] !== 'knowledge') throw new AppError('NOT_FOUND', '接口不存在。', 404)
  if (seg.length === 1) {
    if (method !== 'POST') throw methodNotAllowed(['POST'])
    return await service.createKnowledge(body)
  }

  const id = seg[1]
  const section = seg[2]
  const n = seg.length

  // ---- /knowledge/:id
  if (n === 2) {
    if (method === 'PATCH') return await service.updateKnowledge(id, body)
    if (method === 'GET') {
      // 便捷：`GET /knowledge/:id` 返回概览（UI 使用 /overview）
      return await service.overview(id)
    }
    throw methodNotAllowed(['GET', 'PATCH'])
  }

  if (section === 'overview' && n === 3) {
    if (method !== 'GET') throw methodNotAllowed(['GET'])
    return await service.overview(id)
  }

  if (section === 'settings' && n === 3) {
    if (method === 'GET') return await service.getSettings(id)
    if (method === 'PUT' || method === 'PATCH') return await service.saveSettings(id, body)
    throw methodNotAllowed(['GET', 'PUT'])
  }

  if (section === 'rescan' && n === 3) {
    if (method !== 'POST') throw methodNotAllowed(['POST'])
    return await service.rescan(id, body)
  }

  if (section === 'dedupe' && n === 3) {
    if (method !== 'POST') throw methodNotAllowed(['POST'])
    return await service.dedupe(id, body)
  }

  if (section === 'search' && n === 3) {
    if (method !== 'GET') throw methodNotAllowed(['GET'])
    return service.search(id, query.get('q') || '', query.get('limit') || undefined)
  }

  // ---- /knowledge/:id/sources...
  if (section === 'sources') {
    if (n === 3) {
      if (method !== 'GET') throw methodNotAllowed(['GET'])
      return await service.getSources(id)
    }
    if (n === 4 && seg[3] === 'scan') {
      if (method !== 'POST') throw methodNotAllowed(['POST'])
      return await service.scanSources(id, body)
    }
    if (n === 4 && seg[3] === 'commit') {
      if (method !== 'POST') throw methodNotAllowed(['POST'])
      return await service.commitScan(id, body)
    }
    if (n === 4) {
      if (method !== 'DELETE') throw methodNotAllowed(['DELETE'])
      return await service.removeSource(id, seg[3])
    }
    throw new AppError('NOT_FOUND', '接口不存在。', 404)
  }

  // ---- /knowledge/:id/files/:fileId
  if (section === 'files' && n === 4) {
    if (method === 'GET') return await service.getFile(id, seg[3])
    if (method === 'DELETE') return await service.removeFile(id, seg[3])
    throw methodNotAllowed(['GET', 'DELETE'])
  }
  if (section === 'files' && n === 3) {
    if (method !== 'DELETE') throw methodNotAllowed(['DELETE'])
    return await service.removeFiles(id, body)
  }

  // ---- /knowledge/:id/pages...
  if (section === 'pages') {
    if (n === 3) {
      if (method === 'GET') return service.listPages(id)
      if (method === 'POST') return await service.createPage(id, body)
      throw methodNotAllowed(['GET', 'POST'])
    }
    if (n === 4) {
      if (method === 'GET') return service.getPage(id, seg[3])
      if (method === 'PUT' || method === 'PATCH') return await service.updatePage(id, seg[3], body)
      if (method === 'DELETE') return await service.deletePage(id, seg[3])
      throw methodNotAllowed(['GET', 'PUT', 'DELETE'])
    }
    if (n === 5 && seg[4] === 'history') {
      if (method !== 'GET') throw methodNotAllowed(['GET'])
      return await service.pageHistory(id, seg[3])
    }
    throw new AppError('NOT_FOUND', '接口不存在。', 404)
  }

  // ---- /knowledge/:id/drafts...
  if (section === 'drafts') {
    if (n === 3) {
      if (method !== 'GET') throw methodNotAllowed(['GET'])
      return service.listDrafts(id, query.get('status') || 'pending')
    }
    if (n === 4) {
      if (method === 'GET') return service.getDraft(id, seg[3])
      if (method === 'PUT' || method === 'PATCH') return await service.updateDraft(id, seg[3], body)
      throw methodNotAllowed(['GET', 'PUT'])
    }
    if (n === 5) {
      if (method !== 'POST') throw methodNotAllowed(['POST'])
      const action = seg[4]
      const draftId = seg[3]
      if (action === 'approve') return await service.approveDraft(id, draftId, body)
      if (action === 'reject') return await service.rejectDraft(id, draftId)
      if (action === 'reopen') return await service.reopenDraft(id, draftId)
      throw new AppError('NOT_FOUND', '接口不存在。', 404)
    }
    throw new AppError('NOT_FOUND', '接口不存在。', 404)
  }

  // ---- /knowledge/:id/jobs...
  if (section === 'jobs') {
    if (n === 3) {
      if (method === 'GET') return service.listJobs(id, query.get('limit') || undefined)
      if (method === 'POST') return await service.startJob(id, body)
      throw methodNotAllowed(['GET', 'POST'])
    }
    if (n === 4 && seg[3] === 'plan') {
      if (method !== 'POST') throw methodNotAllowed(['POST'])
      return await service.planJob(id, body)
    }
    if (n === 4) {
      if (method !== 'GET') throw methodNotAllowed(['GET'])
      return service.getJob(id, seg[3])
    }
    if (n === 5) {
      if (method !== 'POST') throw methodNotAllowed(['POST'])
      const jobId = seg[3]
      const action = seg[4]
      if (action === 'pause') return service.pauseJob(id, jobId)
      if (action === 'resume') return service.resumeJob(id, jobId)
      if (action === 'cancel') return service.cancelJob(id, jobId)
      if (action === 'skip') return service.skipJob(id, jobId)
      throw new AppError('NOT_FOUND', '接口不存在。', 404)
    }
    throw new AppError('NOT_FOUND', '接口不存在。', 404)
  }

  throw new AppError('NOT_FOUND', '接口不存在。', 404)
}

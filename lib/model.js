import { AppError } from '../packages/knowledge-core/src/index.js'

/** Normalize the host's current default selection into the small shape we pass around. */
export function normalizeSelection(raw) {
  if (!raw || typeof raw !== 'object') return null
  const provider = typeof raw.provider === 'string' ? raw.provider.trim() : ''
  const model = typeof raw.model === 'string' ? raw.model.trim() : ''
  if (!provider || !model) return null
  const out = { provider, model }
  if (typeof raw.reasoningEffort === 'string' && raw.reasoningEffort) out.reasoningEffort = raw.reasoningEffort
  return out
}

export function isAbortError(err) {
  return Boolean(err && (err.name === 'AbortError' || err.code === 'ABORT_ERR' || err.code === 'E_ABORT'))
}

export function abortError(message = '任务已暂停或取消') {
  const err = new Error(message)
  err.name = 'AbortError'
  err.code = 'ABORT_ERR'
  return err
}

function failureText(failure) {
  if (!failure) return '模型调用失败'
  if (typeof failure === 'string') return failure
  const message = failure.message || failure.detail || failure.reason || failure.code
  if (typeof message === 'string' && message) return message
  try { return JSON.stringify(failure).slice(0, 800) } catch { return '模型调用失败' }
}

/**
 * Thin adapter over the running DSH host's LLM service.
 * The plugin never persists API keys or talks to a provider directly: every
 * call goes through ctx.llm with the host's own credentials and routing.
 */
export class ModelBridge {
  constructor(ctx) {
    this.ctx = ctx
  }

  llm() {
    let svc = null
    try { svc = typeof this.ctx.get === 'function' ? this.ctx.get('llm') : null } catch { svc = null }
    if (!svc) { try { svc = this.ctx.llm || null } catch { svc = null } }
    return svc
  }

  defaultModelService() {
    try {
      const svc = typeof this.ctx.get === 'function' ? this.ctx.get('agentDefaultModel') : this.ctx.agentDefaultModel
      return svc || null
    } catch { return null }
  }

  currentDefault() {
    try {
      const svc = this.defaultModelService()
      return normalizeSelection(svc?.currentSelection?.())
    } catch { return null }
  }

  /** Resolve the effective route for one knowledge base's saved AI settings. */
  async resolve(aiSettings) {
    if (aiSettings && aiSettings.mode === 'custom') {
      const provider = String(aiSettings.provider || '').trim()
      const model = String(aiSettings.model || '').trim()
      if (!provider || !model) {
        throw new AppError('MODEL_UNAVAILABLE', '已选择自定义模型，但 provider 或 model 未填写。请到「设置」补全，或切回跟随 DSH 默认。', 400)
      }
      return { provider, model, source: 'custom' }
    }
    const sel = this.currentDefault()
    if (!sel) throw new AppError('MODEL_UNAVAILABLE', '当前没有可用的默认模型。请先在 DSH 中选择默认模型，或在知识库设置里配置自定义 provider / model。', 400)
    return { ...sel, source: 'inherit' }
  }

  /** Never throws: returns null when no model route is resolvable. */
  async tryResolve(aiSettings) {
    try { return await this.resolve(aiSettings) } catch { return null }
  }

  async providers() {
    try {
      const svc = this.llm()
      if (!svc || typeof svc.listProviders !== 'function') return []
      const rows = await svc.listProviders()
      return Array.isArray(rows) ? rows.map((r) => ({ id: String(r.id), name: String(r.name || r.id) })) : []
    } catch { return [] }
  }

  async models(provider) {
    try {
      const svc = this.llm()
      if (!svc || typeof svc.listModels !== 'function' || !provider) return []
      const rows = await svc.listModels(provider)
      return Array.isArray(rows) ? rows.map((r) => ({ provider: String(r.provider || provider), id: String(r.id), name: String(r.name || r.id) })) : []
    } catch { return [] }
  }

  /**
   * One-shot completion against one resolved route.
   * @returns {Promise<string>} assistant plain text (never empty)
   */
  async complete(selection, { system, prompt, maxTokens, temperature, signal, purpose } = {}) {
    if (!selection || !selection.provider || !selection.model) {
      throw new AppError('MODEL_UNAVAILABLE', '没有可用的模型路由。', 400)
    }
    const svc = this.llm()
    if (!svc || typeof svc.stream !== 'function') {
      throw new AppError('MODEL_UNAVAILABLE', '当前 DSH 实例没有提供模型调用能力。', 503)
    }
    if (signal?.aborted) throw abortError()
    const purposeValue = ['summary', 'classify', 'notes', 'compile', 'relate', 'conflicts'].includes(purpose) ? purpose : undefined
    const request = {
      provider: selection.provider,
      model: selection.model,
      system: system || undefined,
      messages: [{ role: 'user', content: [{ type: 'text', text: String(prompt ?? '') }] }],
      maxTokens: Number.isFinite(maxTokens) ? Math.max(64, Math.floor(maxTokens)) : undefined,
      temperature: Number.isFinite(temperature) ? Math.min(2, Math.max(0, temperature)) : undefined,
      signal,
      purpose: purposeValue,
    }
    if (selection.reasoningEffort) request.reasoningEffort = selection.reasoningEffort
    let stream
    try {
      stream = await svc.stream(request)
    } catch (err) {
      if (isAbortError(err) || signal?.aborted) throw abortError()
      throw new AppError('MODEL_CALL_FAILED', `模型调用失败：${err?.message || '未知错误'}。请检查默认模型或到知识库「设置」调整模型配置。`, 502)
    }
    let text = ''
    let finish = null
    try {
      for await (const chunk of stream) {
        if (!chunk || typeof chunk !== 'object') continue
        if (chunk.type === 'text-delta') text += String(chunk.text ?? '')
        else if (chunk.type === 'finish') finish = chunk
      }
    } catch (err) {
      if (isAbortError(err) || signal?.aborted) throw abortError()
      throw new AppError('MODEL_CALL_FAILED', `模型调用中断：${err?.message || '未知错误'}。`, 502)
    }
    if (signal?.aborted) throw abortError()
    const kind = finish?.reason?.kind
    if (kind === 'aborted') throw abortError()
    if (kind === 'error') {
      throw new AppError('MODEL_CALL_FAILED', `模型调用失败：${failureText(finish.reason.failure)}。请检查默认模型或到知识库「设置」调整模型配置。`, 502)
    }
    if (kind === 'tool-calls') {
      throw new AppError('MODEL_CALL_FAILED', '模型返回了工具调用而不是文本内容，请更换模型或重试。', 502)
    }
    const result = text.trim()
    if (!result) throw new AppError('MODEL_EMPTY_RESPONSE', '模型返回了空内容。请稍后重试，或更换模型。', 502)
    return result
  }

  /** Build the minimal llm object expected by knowledge-compiler for one job. */
  compilerClient(selection, outerSignal) {
    return {
      complete: async ({ system, prompt, maxTokens, temperature, signal, purpose } = {}) => {
        const merged = composeSignals(outerSignal, signal)
        try {
          return await this.complete(selection, { system, prompt, maxTokens, temperature, signal: merged.signal, purpose })
        } finally {
          merged.cleanup()
        }
      },
    }
  }
}

/** Combine a job lifetime signal with an optional per-call signal without leaking listeners. */
export function composeSignals(a, b) {
  if (!a && !b) return { signal: undefined, cleanup() {} }
  if (!a) return { signal: b, cleanup() {} }
  if (!b || a === b) return { signal: a, cleanup() {} }
  const ctrl = new AbortController()
  const onAbort = () => ctrl.abort()
  if (a.aborted || b.aborted) ctrl.abort()
  else { a.addEventListener('abort', onAbort, { once: true }); b.addEventListener('abort', onAbort, { once: true }) }
  return {
    signal: ctrl.signal,
    cleanup() { a.removeEventListener('abort', onAbort); b.removeEventListener('abort', onAbort) },
  }
}

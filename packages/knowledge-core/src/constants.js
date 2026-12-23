export const APP_NAME = '知无不言'
export const APP_VERSION = '0.1.0'

export const CATEGORIES = Object.freeze([
  { id: 'projects', label: '项目' },
  { id: 'people', label: '人物' },
  { id: 'topics', label: '主题' },
  { id: 'events', label: '事件' },
  { id: 'notes', label: '笔记' },
])

export const CATEGORY_IDS = CATEGORIES.map((c) => c.id)
const CAT_LABELS = new Map(CATEGORIES.map((c) => [c.id, c.label]))

export function categoryLabel(id) {
  return CAT_LABELS.get(id) || id || ''
}

export function normalizeCategory(value, fallback = 'topics') {
  const id = String(value || '').trim().toLowerCase()
  return CAT_LABELS.has(id) ? id : fallback
}

export const DRAFT_KINDS = Object.freeze(['new', 'update', 'conflict', 'note'])
export const DRAFT_KIND_LABELS = Object.freeze({ new: '新知识', update: '更新建议', conflict: '矛盾发现', note: '对话笔记' })
export const DRAFT_STATUSES = Object.freeze(['pending', 'approved', 'rejected'])
export const JOB_TASKS = Object.freeze(['index', 'duplicates', 'summary', 'classify', 'compile', 'relate', 'conflicts'])
export const JOB_TASK_LABELS = Object.freeze({
  index: '建立索引', duplicates: '重复检测', summary: '生成摘要', classify: '智能分类',
  compile: '编译 Wiki', relate: '发现关联', conflicts: '检查冲突',
})
export const AI_TASKS = Object.freeze(['summary', 'classify', 'compile', 'relate', 'conflicts'])
export const ACTIVE_JOB_STATUSES = Object.freeze(['queued', 'running', 'pausing', 'paused'])
export const DISTILL_LOOKUP = Object.freeze({})

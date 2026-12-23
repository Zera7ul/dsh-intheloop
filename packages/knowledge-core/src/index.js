export { KnowledgeStore, parseMarkdownFile, renderPageMarkdown, renderDraftMarkdown } from './store.js'
export { KnowledgeRegistry, defaultDataDir } from './registry.js'
export { searchKnowledge } from './search.js'
export { openDatabase, closeDatabase } from './db.js'
export { parseFile, parseBuffer, classifyFile, SUPPORTED_EXTENSIONS, IMAGE_EXTENSIONS } from './parsers.js'
export {
  APP_NAME, APP_VERSION, CATEGORIES, CATEGORY_IDS, categoryLabel, normalizeCategory,
  DRAFT_KINDS, DRAFT_KIND_LABELS, DRAFT_STATUSES, JOB_TASKS, JOB_TASK_LABELS, AI_TASKS,
  ACTIVE_JOB_STATUSES,
} from './constants.js'
export { AppError, asAppError } from './errors.js'
export { mapJobRow } from './job-map.js'
export { pathKey, normalizeExcludePatterns } from './scan.js'
export { segmentForIndex, buildMatchQuery, locateMatch } from './fts.js'
export { slugify, parseTags, plainExcerpt, newId, nowIso, atomicWrite, toPosix, isPathInside, clampInt } from './util.js'

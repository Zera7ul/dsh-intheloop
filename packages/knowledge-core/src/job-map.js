// 行 → API 对象映射；store 与 Host JobManager 共用。
export function parseJsonField(text, fallback) {
  if (text == null) return fallback
  if (typeof text === 'object') return text
  try { return JSON.parse(text) } catch { return fallback }
}

export function mapJobRow(row) {
  if (!row) return null
  const params = parseJsonField(row.params, {})
  return {
    id: row.id,
    task: row.task,
    label: row.label,
    status: row.status,
    total: row.total || 0,
    completed: row.completed || 0,
    failed: row.failed || 0,
    skipped: row.skipped || 0,
    currentItem: row.current_item ?? null,
    error: row.error ?? null,
    params: {
      sourceIds: Array.isArray(params.sourceIds) ? params.sourceIds : [],
      fileIds: Array.isArray(params.fileIds) ? params.fileIds : [],
      instructions: params.instructions || '',
      targetSlug: params.targetSlug ?? null,
    },
    estimate: parseJsonField(row.estimate, {}),
    model: parseJsonField(row.model, null),
    result: parseJsonField(row.result, null),
    createdAt: row.created_at,
    startedAt: row.started_at ?? null,
    updatedAt: row.updated_at,
    finishedAt: row.finished_at ?? null,
  }
}

// 统一的业务错误：带 HTTP 状态码与稳定错误码，Host 层可直接映射为 JSON。
export class AppError extends Error {
  constructor(code, message, status = 400, details = null) {
    super(message)
    this.name = 'AppError'
    this.code = code
    this.status = status
    this.details = details
  }
}

export function asAppError(err) {
  if (err instanceof AppError) return err
  if (err && err.code === 'ENOENT') return new AppError('NOT_FOUND', '找不到指定的文件或目录。', 404)
  if (err && err.code === 'EACCES') return new AppError('PERMISSION_DENIED', '没有权限访问该路径。', 403)
  if (err && err.code === 'EPERM') return new AppError('PERMISSION_DENIED', '当前环境不允许访问该路径。', 403)
  if (err && err.name === 'AbortError') return new AppError('ABORTED', '操作已取消。', 409)
  return new AppError('INTERNAL_ERROR', (err && err.message) || '操作失败，请稍后重试。', 500)
}

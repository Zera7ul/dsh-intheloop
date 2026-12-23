/** 测试共享夹具：小型知识库文件与可控的 mock LLM（不访问网络）。 */

export const fileA = {
  id: 'F1',
  path: '/kb/项目周报-2024W20.md',
  name: '项目周报-2024W20.md',
  ext: 'md',
  lineCount: 6,
  summary: '项目周报，记录负责人、联调进展、上线时间与风险。',
  text: [
    '# 项目周报',
    '',
    '项目负责人：张三。',
    '本周完成接口联调，共修复 12 个缺陷。',
    '上线时间定为 2024-06-01。',
    '风险：测试环境不稳定。',
  ].join('\n'),
};

export const fileB = {
  id: 'F2',
  path: '/kb/会议纪要-0531.md',
  name: '会议纪要-0531.md',
  ext: 'md',
  lineCount: 4,
  summary: '5 月 31 日会议纪要：上线时间、测试分工与预算。',
  text: [
    '会议纪要',
    '会议决定：上线时间定为 2024-06-15。',
    '李四负责回归测试。',
    '预算总额 80 万元。',
  ].join('\n'),
};

/** 常见有效引用（与 fileA/fileB 对应）。 */
export const citeA3 = { ref: 1, fileId: 'F1', startLine: 3, endLine: 3, quote: '项目负责人：张三。', note: '项目负责人' };
export const citeA4 = { ref: 2, fileId: 'F1', startLine: 4, endLine: 4, quote: '本周完成接口联调，共修复 12 个缺陷。' };
export const citeA5 = { ref: 3, fileId: 'F1', startLine: 5, endLine: 5, quote: '上线时间定为 2024-06-01。' };
export const citeA6 = { ref: 4, fileId: 'F1', startLine: 6, endLine: 6, quote: '风险：测试环境不稳定。' };
export const citeB2 = { ref: 5, fileId: 'F2', startLine: 2, endLine: 2, quote: '会议决定：上线时间定为 2024-06-15。' };
export const citeB3 = { ref: 6, fileId: 'F2', startLine: 3, endLine: 3, quote: '李四负责回归测试。' };
export const citeB4 = { ref: 7, fileId: 'F2', startLine: 4, endLine: 4, quote: '预算总额 80 万元。' };

/** 一个按调用顺序返回预设响应的 mock llm；响应可以是字符串、函数(请求)或 Error。 */
export function makeLlm(responses) {
  const calls = [];
  const list = Array.isArray(responses) ? responses.slice() : [responses];
  const llm = {
    calls,
    async complete(req) {
      calls.push(req);
      const next = list[calls.length - 1];
      if (next instanceof Error) throw next;
      if (typeof next === 'function') return next(req);
      if (next === undefined) throw new Error(`mock llm: 没有为第 ${calls.length} 次调用准备响应`);
      return next;
    },
  };
  return llm;
}

export const json = (obj) => JSON.stringify(obj);
export const fenced = (obj) => '```json\n' + JSON.stringify(obj, null, 2) + '\n```';

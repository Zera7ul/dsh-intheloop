/**
 * 固定的知识类别（CONTRACT §1）。id 写入数据库/路由，label 用于中文展示与提示词。
 */
export const CATEGORIES = [
  { id: 'projects', label: '项目' },
  { id: 'people', label: '人物' },
  { id: 'topics', label: '主题' },
  { id: 'events', label: '事件' },
  { id: 'notes', label: '笔记' },
];

export const CATEGORY_IDS = CATEGORIES.map((c) => c.id);

/** 给提示词用的类别说明（与 classify 的判定口径保持一致）。 */
export const CATEGORY_GUIDE = [
  'projects（项目）：有明确目标、范围、交付物、进度或协作安排的项目、产品、工程、课题、专项工作。',
  'people（人物）：以某个人物为核心的内容，如履历、访谈、评价、职责分工、人物关系。',
  'topics（主题）：概念、方法、技术、领域知识、经验规律等主题性内容，不局限于具体项目或单次事件。',
  'events（事件）：有明确时间/地点/经过的事件、会议、活动、里程碑、突发情况。',
  'notes（笔记）：零散记录、待办、摘录、随想、素材片段，尚未成体系或难以归入以上类别。',
].join('\n');

/** 类别中文标签（未知类别回退到 id 本身）。 */
export function categoryLabel(id) {
  const found = CATEGORIES.find((c) => c.id === id);
  return found ? found.label : String(id ?? '');
}

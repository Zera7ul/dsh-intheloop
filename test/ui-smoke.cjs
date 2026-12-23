/* Minimal hooks renderer + browser/fetch mocks to smoke test client.js without a browser. */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

/* ------------------------- mini React ------------------------- */
const Fragment = Symbol('Fragment');
let current = null;
let dirty = false;
let flushing = false;
let renderRoot = null;
let renderedTree = null;
let renderEffects = [];
const fibers = new Map();
const pendingFlush = [];

function createElement(type, props) {
  const p = Object.assign({}, props || {});
  const children = Array.prototype.slice.call(arguments, 2);
  if (children.length === 1) p.children = children[0];
  else if (children.length > 1) p.children = children;
  return { type, props: p };
}
function getFiber(p) {
  let f = fibers.get(p);
  if (!f) { f = { hooks: [], idx: 0, pending: [], effects: [] }; fibers.set(p, f); }
  return f;
}
function schedule() {
  dirty = true;
  if (!flushing) queueMicrotask(function () { try { flush(); } catch (e) { pendingFlush.forEach(function (cb) { cb(e); }); pendingFlush.length = 0; } });
}
function depsChanged(a, b) {
  if (!a || !b || a.length !== b.length) return true;
  for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return true;
  return false;
}
function useState(init) {
  const f = current, i = f.idx++;
  let slot = f.hooks[i];
  if (!slot) { slot = { kind: 'state', value: typeof init === 'function' ? init() : init }; f.hooks[i] = slot; }
  const set = function (v) {
    const next = typeof v === 'function' ? v(slot.value) : v;
    if (!Object.is(next, slot.value)) { slot.value = next; schedule(); }
  };
  return [slot.value, set];
}
function useRef(init) {
  const f = current, i = f.idx++;
  if (!f.hooks[i]) f.hooks[i] = { kind: 'ref', current: init };
  return f.hooks[i];
}
function useMemo(fn, deps) {
  const f = current, i = f.idx++;
  const slot = f.hooks[i];
  if (!slot || slot.kind !== 'memo' || !deps || depsChanged(slot.deps, deps)) {
    f.hooks[i] = { kind: 'memo', value: fn(), deps: deps || null };
  }
  return f.hooks[i].value;
}
function useCallback(fn, deps) { return useMemo(function () { return fn; }, deps); }
function useEffect(fn, deps) {
  const f = current, i = f.idx++;
  const prev = f.hooks[i];
  const slot = { kind: 'effect', deps: deps || null, cleanup: prev ? prev.cleanup : undefined };
  f.hooks[i] = slot;
  if (!prev || !deps || depsChanged(prev.deps, deps)) f.pending.push({ slot, fn });
}
const useLayoutEffect = useEffect;
const ReactShim = { createElement, Fragment, useState, useEffect, useLayoutEffect, useRef, useMemo, useCallback };

/* ---- host refs / tiny DOM for components that touch refs (Modal focus trap, scroll) ---- */
function hostDescendants(host, out) {
  if (!host || !host.children) return out;
  host.children.forEach(function (ch) {
    if (ch && typeof ch === 'object') { out.push(ch); hostDescendants(ch, out); }
  });
  return out;
}
function hostMatches(host, sel) {
  var pr = host.props || {};
  var cls = ' ' + String(pr.className || '') + ' ';
  if (sel === '[data-autofocus="true"]') return pr['data-autofocus'] === 'true';
  if (sel === '.zwby-file-line.is-hl') return cls.indexOf(' zwby-file-line ') >= 0 && cls.indexOf(' is-hl ') >= 0;
  if (sel === '.zwby-file-line') return cls.indexOf(' zwby-file-line ') >= 0;
  if (sel.indexOf(':not([disabled])') >= 0 || sel.indexOf('[href]') >= 0) {
    if (host.tag === 'button') return !pr.disabled;
    if (host.tag === 'input' || host.tag === 'select' || host.tag === 'textarea') return !pr.disabled;
    if (pr.href !== undefined) return true;
    if (pr.tabIndex !== undefined && pr.tabIndex !== -1) return true;
    return false;
  }
  return false;
}
var hostApiCache = new WeakMap();
function hostApi(host) {
  if (!host) return null;
  if (hostApiCache.has(host)) return hostApiCache.get(host);
  var api = {
    _host: host,
    _api: true,
    tagName: String(host.tag || '').toUpperCase(),
    get offsetParent() { return {}; },
    get offsetTop() { return 0; },
    scrollTop: 0,
    clientHeight: 320,
    focus: function () { fakeDocument.__active = api; },
    select: function () {},
    blur: function () { if (fakeDocument.__active === api) fakeDocument.__active = null; },
    scrollIntoView: function () {},
    getAttribute: function (k) { return (host.props || {})[k]; },
    setAttribute: function (k, v) { host.props[k] = v; },
    contains: function (x) {
      if (!x) return false;
      var th = x._host || x;
      if (th === host) return true;
      return hostDescendants(host, []).indexOf(th) >= 0;
    },
    querySelectorAll: function (sel) {
      return hostDescendants(host, []).filter(function (h) { return hostMatches(h, sel); }).map(hostApi).slice(0, 60);
    },
    querySelector: function (sel) {
      var all = hostDescendants(host, []).filter(function (h) { return hostMatches(h, sel); });
      return all.length ? hostApi(all[0]) : null;
    }
  };
  hostApiCache.set(host, api);
  return api;
}
function attachHostRef(ref, host) {
  if (!ref) return;
  try {
    var api = hostApi(host);
    if (typeof ref === 'function') ref(api);
    else if (typeof ref === 'object') ref.current = api;
  } catch (e) { /* ignore */ }
}

function expand(node, p, out) {
  if (node === null || node === undefined || typeof node === 'boolean') return;
  if (typeof node === 'string' || typeof node === 'number') { out.push(String(node)); return; }
  if (Array.isArray(node)) {
    node.forEach(function (ch, i) {
      let k = i;
      if (ch && typeof ch === 'object' && ch.props && ch.props.key !== undefined && ch.props.key !== null) k = 'k' + ch.props.key;
      expand(ch, p + '[' + k + ']', out);
    });
    return;
  }
  if (!node || typeof node !== 'object' || !('type' in node)) return;
  if (node.type === Fragment) { expand(node.props.children, p, out); return; }
  if (typeof node.type === 'function') {
    const name = node.type.name || 'anon';
    const f = getFiber(p + '/' + name);
    f.idx = 0; f.pending = [];
    const prev = current; current = f;
    let res;
    try { res = node.type(node.props); } finally { current = prev; }
    expand(res, p + '/' + name, out);
    if (f.pending.length) renderEffects.push(f);
    return;
  }
  const host = { tag: String(node.type), props: node.props || {}, children: [] };
  out.push(host);
  expand(host.props.children, p + '/' + host.tag, host.children);
  if (node.props && node.props.ref) attachHostRef(node.props.ref, host);
}

function flush() {
  if (flushing) return;
  flushing = true;
  pendingFlush.length = 0;
  let guard = 0;
  try {
    while (dirty) {
      dirty = false;
      renderEffects = [];
      const out = [];
      expand(renderRoot, 'root', out);
      renderedTree = out;
      /* commit effects */
      for (const f of renderEffects) {
        for (const run of f.pending) {
          try { if (typeof run.slot.cleanup === 'function') run.slot.cleanup(); } catch (e) { console.error('[effect cleanup]', e); }
          try { run.slot.cleanup = run.fn(); } catch (e) { console.error('[effect]', e); throw e; }
        }
        f.pending = [];
      }
      if (++guard > 80) throw new Error('render loop guard exceeded (possible infinite setState/effect loop)');
    }
  } finally {
    flushing = false;
  }
  if (dirty) schedule();
}

function textOf(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (node.children) return node.children.map(textOf).join('');
  return '';
}
function allText() { return textOf(renderedTree).replace(/\s+/g, ' ').trim(); }
function walk(node, fn) {
  if (!node || typeof node === 'string') return;
  if (Array.isArray(node)) { node.forEach(function (n) { walk(n, fn); }); return; }
  fn(node);
  if (node.children) node.children.forEach(function (n) { walk(n, fn); });
}
function clickables() {
  const list = [];
  walk(renderedTree, function (n) { if (n.props && typeof n.props.onClick === 'function') list.push(n); });
  return list;
}
function resetCursor() { /* no-op; cursor is not needed */ }
function submitByClass(cls) {
  let form = null;
  walk(renderedTree, function (n) {
    if (form) return;
    const c = String((n.props && n.props.className) || '');
    if (c.indexOf(cls) >= 0 && typeof n.props.onSubmit === 'function') form = n;
  });
  if (!form) throw new Error('form not found: ' + cls);
  form.props.onSubmit({ preventDefault: function () {}, stopPropagation: function () {}, currentTarget: form, target: form });
  flush();
}
function click(label, index) {
  const hits = clickables().filter(function (n) { return !label || textOf(n).replace(/\s+/g, ' ').includes(label); });
  hits.sort(function (a, b) { return textOf(a).length - textOf(b).length; });
  const n = hits[index || 0];
  if (!n) throw new Error('click target not found: "' + label + '" (candidates: ' + hits.length + ')');
  const ev = { preventDefault: function () {}, stopPropagation: function () {}, currentTarget: n, target: n, nativeEvent: {} };
  n.props.onClick(ev);
  flush();
  return n;
}
function setField(match, value) {
  let target = null;
  walk(renderedTree, function (n) {
    if (target) return;
    if (['input', 'textarea', 'select'].indexOf(n.tag) < 0) return;
    const p = n.props || {};
    const hay = [p.id, p.name, p['aria-label'], p.placeholder, p.value].filter(Boolean).join(' ');
    if (hay.indexOf(match) >= 0) target = n;
  });
  if (!target) throw new Error('field not found: ' + match);
  target.props.onChange({ target: { value: value }, currentTarget: { value: value } });
  flush();
  return target;
}
function submitForm() {
  let form = null;
  walk(renderedTree, function (n) { if (!form && n.tag === 'form') form = n; });
  if (!form) throw new Error('no form found');
  form.props.onSubmit({ preventDefault: function () {}, stopPropagation: function () {}, currentTarget: form, target: form });
  flush();
}

/* ------------------------- fake browser ------------------------- */
const styleEls = {};
const docListeners = {};
const fakeDocument = {
  head: { appendChild: function (el) { if (el && el.id) styleEls[el.id] = el; } },
  body: { appendChild: function () {}, style: {} },
  documentElement: {},
  createElement: function (tag) { return { tagName: String(tag).toUpperCase(), id: '', style: {}, textContent: '', setAttribute: function () {}, appendChild: function () {}, remove: function () {} }; },
  getElementById: function (id) { return styleEls[id] || null; },
  addEventListener: function (t, fn) { (docListeners[t] = docListeners[t] || new Set()).add(fn); },
  removeEventListener: function (t, fn) { if (docListeners[t]) docListeners[t].delete(fn); },
  get activeElement() { return fakeDocument.__active || null; },
  contains: function () { return false; },
  execCommand: function () { return true; },
  querySelector: function () { return null; },
  querySelectorAll: function () { return []; }
};
const listeners = {};
const storage = {};
global.window = {
  localStorage: {
    getItem: function (k) { return Object.prototype.hasOwnProperty.call(storage, k) ? storage[k] : null; },
    setItem: function (k, v) { storage[k] = String(v); },
    removeItem: function (k) { delete storage[k]; }
  },
  addEventListener: function (t, fn) { (listeners[t] = listeners[t] || new Set()).add(fn); },
  removeEventListener: function (t, fn) { if (listeners[t]) listeners[t].delete(fn); },
  matchMedia: function () { return { matches: false, addEventListener: function () {}, removeEventListener: function () {}, addListener: function () {}, removeListener: function () {} }; }
};
global.document = fakeDocument;

/* ------------------------- mock backend ------------------------- */
const NOW = Date.now();
function iso(offset) { return new Date(NOW + offset).toISOString(); }
const KB = 'kb_1';
const model = { provider: 'deepseek', model: 'deepseek-chat', label: 'DeepSeek Chat', available: true, contextWindow: 128000 };

const now = iso(0);
const mkPage = function (slug, title, category, categoryLabel, tags, summary, sourceCount, version) {
  return { id: 'pg_' + slug, slug: slug, title: title, category: category, categoryLabel: categoryLabel, tags: tags, summary: summary, sourceCount: sourceCount, createdAt: iso(-86400e3 * 3), updatedAt: iso(-3600e3), version: version || 1, filePath: 'wiki/' + slug + '.md' };
};
const pages = [
  mkPage('产品架构', '产品架构总览', 'architecture', '架构', ['架构', '总览'], '梳理三条产品线的模块划分与关键数据流，便于新成员快速建立整体认识。', 2, 2),
  mkPage('weekly-2026-12', '第 12 周项目同步', 'meeting', '会议', ['周报', '同步'], '本周完成索引与 Wiki 编译，下周推进重复检测与冲突核实。', 1, 1),
  mkPage('发布流程清单', '发布流程清单', 'process', '流程', ['发布', '清单'], '上线前需要逐项确认的检查清单。', 1, 1)
];
const pageContents = {
  '产品架构': [
    '# 产品架构总览',
    '',
    '知无不言把散落的资料整理成**可追溯**的知识页，核心分为三层：',
    '',
    '1. **采集层**：扫描目录与文件，记录来源与行号 [1]。',
    '2. **加工层**：AI 生成草稿，人工确认后写入 Wiki [2]。',
    '3. **阅读层**：按分类浏览、全文搜索与原文回溯。',
    '',
    '> 引用的每一句结论，都应该能回到原文的那一行。',
    '',
    '```js',
    'const sources = await api.sources(kbId);',
    '```',
    '',
    '更多细节见 [内部文档](https://example.com/arch) 与 `wikiPageOf()`。',
    '',
    '| 层级 | 职责 | 负责人 |',
    '| --- | --- | --- |',
    '| 采集 | 扫描与去重 | 小林 |',
    '| 加工 | 摘要与编译 | 小周 |',
    '',
    '## 关键指标',
    '',
    '- 首次编译耗时约 20 秒',
    '- 支持 *增量更新*',
    ''
  ].join('\n'),
  'weekly-2026-12': [
    '# 第 12 周项目同步',
    '',
    '本周完成三件事：',
    '',
    '- 索引了产品文档目录',
    '- 新增 3 个页面草稿',
    '- 发现 1 处矛盾需要确认 [1]',
    ''
  ].join('\n'),
  '发布流程清单': '# 发布流程清单\n\n- 确认变更范围\n- 回滚方案已就绪\n'
};
const citationsBySlug = {
  '产品架构': [
    { ref: 1, fileId: 'f_1', path: 'D:\\项目资料\\产品文档\\架构说明.md', startLine: 3, endLine: 5, quote: '采集层负责把本地资料转成可检索的文本块，并记录原文路径与行号。', note: '' },
    { ref: 2, fileId: 'f_2', path: 'D:\\项目资料\\产品文档\\AI 流程.md', startLine: 8, endLine: 9, quote: 'AI 生成的内容先进入待确认草稿，由用户确认后才写入 Wiki。', note: '引用自会议纪要' }
  ],
  'weekly-2026-12': [{ ref: 1, fileId: 'f_1', path: 'D:\\项目资料\\产品文档\\架构说明.md', startLine: 8, endLine: 8, quote: '同一份文档存在两个版本，关于发布流程的描述不一致。', note: '' }],
  '发布流程清单': []
};

const sources = [
  { id: 'src_1', path: 'D:\\项目资料\\产品文档', name: '产品文档', kind: 'dir', type: 'dir', includeSubdirs: true, recursive: true, fileCount: 4, indexedCount: 3, duplicateCount: 0, unsupportedCount: 1, needsOcrCount: 0, excludedCount: 0, lastScannedAt: iso(-3600e3), createdAt: iso(-86400e3 * 3), missing: false },
  { id: 'src_2', path: 'D:\\项目资料\\旧版方案.md', name: '旧版方案.md', kind: 'file', type: 'file', includeSubdirs: false, recursive: false, fileCount: 1, indexedCount: 0, duplicateCount: 1, unsupportedCount: 0, needsOcrCount: 0, excludedCount: 0, lastScannedAt: iso(-7200e3), createdAt: iso(-86400e3 * 2), missing: true },
  { id: 'src_3', path: 'D:\\项目资料\\笔记', name: '笔记', kind: 'dir', type: 'dir', includeSubdirectories: true, includeSubdirs: true, recursive: true, fileCount: 1, indexedCount: 1, duplicateCount: 0, unsupportedCount: 0, needsOcrCount: 0, excludedCount: 0, lastScannedAt: iso(-3600e3), createdAt: iso(-86400e3), missing: false }
];
const files = [
  { id: 'f_1', sourceIds: ['src_1'], path: 'D:\\项目资料\\产品文档\\架构说明.md', name: '架构说明.md', ext: '.md', size: 4210, lineCount: 42, status: 'indexed', parsedAt: iso(-3600e3), modifiedAt: iso(-86400e3), summary: '介绍知无不言三层架构：采集、加工、阅读。', keyPoints: ['三层架构', '引用可回溯到原文行号'], aiTags: ['架构', '引用'], aiCategory: 'architecture', needsOcr: false, error: '' },
  { id: 'f_2', sourceIds: ['src_1'], path: 'D:\\项目资料\\产品文档\\AI 流程.md', name: 'AI 流程.md', ext: '.md', size: 3180, lineCount: 30, status: 'indexed', parsedAt: iso(-3600e3), modifiedAt: iso(-86400e3), summary: 'AI 加工流程与人工确认机制。', keyPoints: ['先草稿后确认'], aiTags: ['AI', '流程'], aiCategory: 'process', needsOcr: false, error: '' },
  { id: 'f_3', sourceIds: ['src_1'], path: 'D:\\项目资料\\产品文档\\发布清单.md', name: '发布清单.md', ext: '.md', size: 1240, lineCount: 18, status: 'indexed', parsedAt: iso(-3600e3), modifiedAt: iso(-86400e3), summary: '发布前检查项。', keyPoints: [], aiTags: [], aiCategory: 'process', needsOcr: false, error: '' },
  { id: 'f_4', sourceIds: ['src_1'], path: 'D:\\项目资料\\产品文档\\旧版方案\\归档.pdf', name: '归档.pdf', ext: '.pdf', size: 220000, lineCount: 0, status: 'unsupported', parsedAt: iso(-3600e3), modifiedAt: iso(-86400e3), summary: '', keyPoints: [], aiTags: [], aiCategory: '', needsOcr: false, error: '暂不支持该格式' },
  { id: 'f_5', sourceIds: ['src_3'], path: 'D:\\项目资料\\笔记\\周会记录.md', name: '周会记录.md', ext: '.md', size: 980, lineCount: 12, status: 'indexed', parsedAt: iso(-3600e3), modifiedAt: iso(-86400e3), summary: '每周同步纪要。', keyPoints: [], aiTags: [], aiCategory: '', needsOcr: false, error: '' }
];
const fileTexts = {
  f_1: ['# 架构说明', '', '采集层负责把本地资料转成可检索的文本块，并记录原文路径与行号。', '每条引用都可以回到原文核对。', '', '加工层负责摘要、分类与 Wiki 编译。', '', '同一份文档存在两个版本，关于发布流程的描述不一致。', '请以最新版为准。', ''].join('\n'),
  f_2: ['# AI 流程', '', '建立索引不消耗 token。', '摘要与编译会调用模型。', 'AI 生成的内容先进入待确认草稿，由用户确认后才写入 Wiki。', ''].join('\n'),
  f_3: ['# 发布清单', '', '- 确认变更范围', '- 备份数据', '- 发布并观察', ''].join('\n'),
  f_4: ''
};

function draftOf(id) {
  const base = { status: 'pending', origin: 'ai', originLabel: 'AI 生成', createdAt: iso(-5400e3), updatedAt: iso(-5400e3), sourceCount: 1, citations: [{ ref: 1, fileId: 'f_1', path: 'D:\\项目资料\\产品文档\\架构说明.md', startLine: 3, endLine: 5, quote: '采集层负责把本地资料转成可检索的文本块，并记录原文路径与行号。', note: '' }] };
  const map = {
    dr_new: Object.assign({}, base, { id: 'dr_new', kind: 'new', kindLabel: '新知识', title: '发布流程清单', category: 'process', categoryLabel: '流程', tags: ['发布', '清单'], summary: '上线前需要逐项确认的检查清单。', excerpt: '上线前需确认变更范围、回滚方案与观察指标。', confidence: 0.86, targetSlug: '发布流程清单', targetTitle: '', slugExists: false, content: '# 发布流程清单\n\n上线前需要逐项确认：\n\n- 变更范围已确认 [1]\n- 回滚方案已就绪\n- 观察指标已设定\n', meta: { model: 'deepseek-chat', task: 'compile' } }),
    dr_upd: Object.assign({}, base, { id: 'dr_upd', kind: 'update', kindLabel: '更新建议', title: '产品架构总览（补充采集层细节）', category: 'architecture', categoryLabel: '架构', tags: ['架构', '补充'], summary: '在架构总览中补充采集层的去重与行号记录说明。', excerpt: '采集层增加了重复内容检测。', confidence: 0.74, targetSlug: '产品架构', targetTitle: '产品架构总览', slugExists: true, content: '# 产品架构总览\n\n在采集层补充：重复内容会被标记，不会重复建立索引 [1]。\n', meta: { model: 'deepseek-chat', task: 'compile' } }),
    dr_conf: Object.assign({}, base, { id: 'dr_conf', kind: 'conflict', kindLabel: '矛盾发现', title: '发布流程：旧版方案与新版说明不一致', category: 'process', categoryLabel: '流程', tags: ['矛盾', '发布'], summary: '旧版方案要求双人复核，新版说明为单人确认。', excerpt: '两处流程描述存在冲突。', confidence: 0.6, targetSlug: '', targetTitle: '', slugExists: false, content: '## 冲突说明\n\n- 旧版方案：发布需要双人复核 [1]\n- 新版说明：单人确认即可\n\n建议核实后再统一口径。\n', meta: { task: 'conflicts' } }),
    dr_note: Object.assign({}, base, { id: 'dr_note', kind: 'note', kindLabel: '对话笔记', title: '关于知识库范围的一次讨论', category: 'misc', categoryLabel: '其他', tags: ['笔记'], summary: '只索引文字资料，暂不处理扫描件。', excerpt: '只索引文字资料，暂不处理扫描件。', confidence: 0.9, targetSlug: '关于知识库范围的一次讨论', targetTitle: '', slugExists: false, content: '# 关于知识库范围的一次讨论\n\n只索引文字资料，暂不处理扫描件。\n', origin: 'manual', originLabel: '人工记录', meta: {} }),
    dr_done: Object.assign({}, base, { id: 'dr_done', kind: 'new', kindLabel: '新知识', title: '已采纳的页面', category: 'misc', categoryLabel: '其他', tags: [], summary: '已经采纳。', excerpt: '已经采纳。', status: 'approved', originLabel: 'AI 生成', targetSlug: '已采纳的页面', slugExists: false, content: '# 已采纳的页面\n', updatedAt: iso(-100000) }),
    dr_rej: Object.assign({}, base, { id: 'dr_rej', kind: 'new', kindLabel: '新知识', title: '被忽略的片段', category: 'misc', categoryLabel: '其他', tags: [], summary: '已忽略。', excerpt: '已忽略。', status: 'rejected', targetSlug: '被忽略的片段', slugExists: false, content: '# 被忽略的片段\n' })
  };
  return map[id] || null;
}
const drafts = [draftOf('dr_new'), draftOf('dr_upd'), draftOf('dr_conf'), draftOf('dr_note'), draftOf('dr_done'), draftOf('dr_rej')];
const draftCounts = { pending: 4, approved: 1, rejected: 1, new: 3, update: 1, conflict: 1, note: 1 };

const jobPlan = function (task, body) {
  const local = task === 'index' || task === 'dedupe';
  return {
    task: task, label: { compile: '编译 Wiki', summarize: '生成摘要', relate: '发现关联', conflicts: '检查冲突', index: '建立索引', dedupe: '重复检测', classify: '智能分类' }[task] || task,
    description: '测试计划', requiresModel: !local, model: local ? null : { provider: model.provider, model: model.model },
    itemCount: 3, unit: 'files', selection: { fileCount: 3, sourceIds: [] },
    estimate: { calls: local ? 0 : 3, inputTokens: local ? 0 : 8200, outputTokens: local ? 0 : 2100, totalTokens: local ? 0 : 10300, note: '估算值，实际用量以运行时为准' },
    groups: [{ index: 0, fileCount: 3, fileIds: ['f_1', 'f_2', 'f_3'], titles: ['架构说明.md', 'AI 流程.md', '发布清单.md'] }],
    warnings: [], canRun: true, reasons: []
  };
};
let activeJob = null;
let jobCounter = 0;
const jobHistory = [];
function startJob(task, body) {
  jobCounter += 1;
  const local = task === 'index' || task === 'dedupe';
  const job = {
    id: 'job_' + jobCounter, task: task, label: { compile: '编译 Wiki', summarize: '生成摘要', relate: '发现关联', conflicts: '检查冲突', index: '建立索引', dedupe: '重复检测', classify: '智能分类' }[task] || task,
    status: 'running', createdAt: iso(0), startedAt: iso(0), total: task === 'dedupe' ? 2 : 3, completed: 0, failed: 0, skipped: 0,
    currentItem: '正在准备…', params: body || {}, model: local ? null : { provider: model.provider, model: model.model }, estimate: null, error: null, result: null
  };
  activeJob = job;
  jobHistory.unshift(job);
  return job;
}
function tickJob(job) {
  if (!job || job.status !== 'running' && job.status !== 'pausing') return job;
  if (job.status === 'pausing') { job.status = 'paused'; return job; }
  job.completed = Math.min(job.total, job.completed + 2);
  job.currentItem = job.completed >= job.total ? '收尾中…' : '正在处理 f_2';
  if (job.completed >= job.total) {
    job.status = 'completed';
    job.currentItem = '';
    job.finishedAt = iso(0);
    if (job.task === 'dedupe') {
      job.result = { groups: [{ hash: 'abc123', size: 320, keep: { path: 'D:\\项目资料\\产品文档\\发布清单.md', fileId: 'f_3' }, duplicates: [{ path: 'D:\\项目资料\\产品文档\\旧版方案.md' }] }], duplicateFiles: 1, scanned: 4 };
    } else if (job.task === 'compile') {
      job.result = { drafts: [{ id: 'dr_new', title: '发布流程清单', slug: '发布流程清单', category: 'process', kind: 'new' }], pagesCreated: 1, pagesUpdated: 0, warnings: [] };
    } else if (job.task === 'conflicts') {
      job.result = { conflicts: 1, drafts: [{ id: 'dr_conf', title: '发布流程：旧版方案与新版说明不一致', kind: 'conflict' }] };
    } else {
      job.result = { drafts: [{ id: 'dr_new', title: '发布流程清单', kind: 'new' }], warnings: [] };
    }
    if (job.task === 'dedupe' || job.task === 'compile' || job.task === 'conflicts') {
      /* leave activeJob until UI clears it: keep terminal job visible on next GET /jobs? */
    }
  }
  return job;
}

const settings = { parse: { maxFileMb: 20, maxTextChars: 200000 }, ai: { mode: 'inherit', provider: '', model: '' } };
const log = [];
const deleteBodies = [];

function jsonResponse(obj, status) {
  return {
    ok: (status || 200) < 400, status: status || 200,
    json: function () { return Promise.resolve(obj); },
    text: function () { return Promise.resolve(JSON.stringify(obj)); }
  };
}
function apiError(code, message, status, details) {
  return jsonResponse({ ok: false, error: { code: code, message: message, details: details } }, status || 400);
}

global.fetch = function (url, opts) {
  const u = String(url);
  const method = (opts && opts.method) || 'GET';
  const body = opts && opts.body ? (typeof opts.body === 'string' ? JSON.parse(opts.body) : opts.body) : {};
  const q = {};
  const qi = u.indexOf('?');
  if (qi >= 0) u.slice(qi + 1).split('&').forEach(function (kv) { const a = kv.split('='); q[decodeURIComponent(a[0])] = decodeURIComponent((a[1] || '').replace(/\+/g, ' ')); });
  const p = u.slice(0, qi >= 0 ? qi : u.length).replace(/^\/api\/intheloop/, '');
  log.push(method + ' ' + p + (qi >= 0 ? '?' + u.slice(qi + 1) : ''));
  const ok = function (obj) { return Promise.resolve(jsonResponse(Object.assign({ ok: true }, obj))); };
  const fail = function (code, message, status, details) { return Promise.resolve(apiError(code, message, status, details)); };
  const seg = p.split('/').filter(Boolean).map(function (x) { try { return decodeURIComponent(x); } catch (e) { return x; } });

  /* bootstrap */
  if (p === '/bootstrap') {
    return ok({ knowledgeBases: [{ id: KB, name: '工作知识库', description: '项目资料、会议纪要与灵感沉淀', storagePath: 'D:\\Documents\\intheloop\\kb_1', configPath: 'C:\\Users\\Administrator\\.dsh\\intheloop\\config.json', counts: { files: 3, pages: pages.length, draftsPending: 4, sources: sources.length } }], model: model, limits: { maxFileMb: 50, maxTextChars: 500000, maxFilesPerScan: 2000 } });
  }
  if (seg[0] === 'knowledge' && seg[1] === KB) {
    const rest = '/' + seg.slice(2).join('/');
    if (rest === '' && method === 'PATCH') {
      const kbObj = { id: KB, name: body.name || '工作知识库', description: body.description || '', storagePath: 'D:\\Documents\\intheloop\\kb_1', configPath: 'C:\\Users\\Administrator\\.dsh\\intheloop\\config.json', counts: { files: 3, pages: pages.length, draftsPending: 4, sources: sources.length } };
      return ok({ knowledge: kbObj, knowledgeBase: kbObj });
    }
    if (rest === '/overview') {
      const counts = { pending: draftCounts.pending, approved: draftCounts.approved, rejected: draftCounts.rejected, new: draftCounts.new, update: draftCounts.update, conflict: draftCounts.conflict, note: draftCounts.note };
      return ok({
        knowledge: { id: KB, name: '工作知识库', description: '项目资料、会议纪要与灵感沉淀', storagePath: 'D:\\Documents\\intheloop\\kb_1', counts: { files: 3, pages: pages.length, draftsPending: 4, sources: sources.length } },
        stats: { files: 3, pages: pages.length, sources: sources.length, words: 12345, totalChars: 48210, pendingDrafts: 4, pendingConflicts: 1, indexedAt: iso(-3600e3), storageBytes: 245760 },
        recent: [
          { type: 'page', id: 'pg_产品架构', slug: '产品架构', title: '产品架构总览', at: iso(-3600e3), subtitle: '产品架构' },
          { type: 'draft', id: 'dr_upd', title: '产品架构总览（补充采集层细节）', at: iso(-5400e3), kind: 'update' },
          { type: 'file', id: 'f_2', title: 'AI 流程.md', at: iso(-3600e3), path: 'D:\\项目资料\\产品文档\\AI 流程.md' }
        ],
        activeJob: activeJob ? tickJob(activeJob) : null
      });
    }
    if (rest === '/settings' && method === 'GET') {
      return ok({ settings: JSON.parse(JSON.stringify(settings)), availableModel: model, storagePath: 'D:\\Documents\\intheloop\\kb_1', configPath: 'C:\\Users\\Administrator\\.dsh\\intheloop\\config.json' });
    }
    if (rest === '/settings' && method === 'PUT') {
      if (body.parse) Object.assign(settings.parse, body.parse);
      if (body.ai) Object.assign(settings.ai, body.ai);
      return ok({ settings: JSON.parse(JSON.stringify(settings)) });
    }
    if (rest === '/sources' && method === 'GET') {
      return ok({ sources: sources, stats: { discovered: 5, indexed: 3, duplicates: 1, unsupported: 1, needsOcr: 0, excluded: 0 }, files: files });
    }
    if (rest === '/rescan' && method === 'POST') {
      return ok({ added: 1, updated: 0, removed: 0, unchanged: 4, duplicates: 0, needsOcr: 0, unsupported: 0, errors: [], sources: sources });
    }
    if (rest === '/files/f_1') return ok({ file: files[0], content: fileTexts.f_1, lineCount: 9, truncated: false });
    if (rest === '/files/f_2') return ok({ file: files[1], content: fileTexts.f_2, lineCount: 6, truncated: false });
    if (rest === '/files/f_3') return ok({ file: files[2], content: fileTexts.f_3, lineCount: 6, truncated: false });
    if (rest === '/files/f_deleted') return fail('FILE_NOT_FOUND', '原文件已被删除', 404);
    if (rest === '/files' && method === 'DELETE') {
      const wanted = Array.isArray(body && body.fileIds) ? body.fileIds.map(String) : [];
      deleteBodies.push(wanted);
      const removed = [];
      wanted.forEach(function (id) {
        const idx = files.findIndex(function (f) { return String(f.id) === id; });
        if (idx >= 0) removed.push(files.splice(idx, 1)[0]);
      });
      return ok({ removed: removed, excludedPatterns: [], removedSourceIds: [], failures: [], sources: sources });
    }
    if (rest === '/dedupe' && method === 'POST') {
      return ok({ groups: [{ hash: 'abc123', size: 320, keep: { path: 'D:\\项目资料\\产品文档\\发布清单.md', fileId: 'f_3' }, duplicates: [{ path: 'D:\\项目资料\\产品文档\\旧版方案.md' }] }], duplicateFiles: 1, scanned: 4 });
    }
    if (rest === '/search') {
      const term = q.q || '';
      if (!term.trim()) return ok({ query: term, tookMs: 1, total: 0, groups: { wiki: [], files: [], drafts: [] } });
      return ok({
        query: term, tookMs: 12, total: 5,
        groups: {
          wiki: [{ id: 'pg_产品架构', slug: '产品架构', title: '产品架构总览', category: 'architecture', summary: '梳理三条产品线的模块划分。', excerpt: '知无不言把散落的资料整理成可追溯的知识页。' }],
          files: [{ id: 'f_1', fileId: 'f_1', path: 'D:\\项目资料\\产品文档\\架构说明.md', name: '架构说明.md', title: '架构说明.md', line: 3, excerpt: '采集层负责把本地资料转成可检索的文本块，并记录原文路径与行号。', hits: [{ line: 3, excerpt: '采集层负责把本地资料转成可检索的文本块，并记录原文路径与行号。' }, { line: 5, excerpt: '加工层负责摘要、分类与 Wiki 编译。' }] }],
          drafts: [{ id: 'dr_new', title: '发布流程清单', kind: 'new', status: 'pending', excerpt: '上线前需确认变更范围、回滚方案与观察指标。' }]
        }
      });
    }
    if (rest === '/pages' && method === 'GET') {
      return ok({ pages: pages.map(function (p) { return Object.assign({}, p); }) });
    }
    if (rest === '/pages' && method === 'POST') {
      const slug = body.slug || '新建页面';
      const page = mkPage(slug, body.title || slug, body.category || 'misc', body.categoryLabel || '其他', body.tags || [], body.summary || '', 0, 1);
      page.content = body.content || '';
      page.citations = [];
      pages.push(page);
      pageContents[slug] = page.content;
      citationsBySlug[slug] = [];
      return ok({ page: page });
    }
    if (seg[2] === 'pages' && seg[3] && seg.length === 4 && method === 'GET') {
      const slug = seg[3];
      const p = pages.filter(function (x) { return x.slug === slug; })[0];
      if (!p) return fail('PAGE_NOT_FOUND', '页面不存在：' + slug, 404);
      return ok({ page: Object.assign({}, p, { content: pageContents[slug] || '', citations: citationsBySlug[slug] || [] }) });
    }
    if (seg[2] === 'pages' && seg[3] && method === 'PUT') {
      const slug = seg[3];
      const p = pages.filter(function (x) { return x.slug === slug; })[0];
      if (!p) return fail('PAGE_NOT_FOUND', '页面不存在：' + slug, 404);
      if (body.content !== undefined) pageContents[slug] = body.content;
      if (body.title !== undefined) p.title = body.title;
      if (body.category !== undefined) p.category = body.category;
      if (body.tags !== undefined) p.tags = body.tags;
      if (body.summary !== undefined) p.summary = body.summary;
      p.version = (p.version || 1) + 1; p.updatedAt = iso(0);
      return ok({ page: Object.assign({}, p, { content: pageContents[slug] || '', citations: citationsBySlug[slug] || [] }) });
    }
    if (rest.indexOf('/pages/') === 0 && /\/history$/.test(rest)) {
      const hslug = rest.slice('/pages/'.length, -'/history'.length);
      const hp = pages.filter(function (x) { return x.slug === hslug; })[0];
      if (!hp) return fail('PAGE_NOT_FOUND', '页面不存在：' + hslug, 404);
      const cur = pageContents[hslug] || '';
      return ok({ history: [
        { version: hp.version || 1, file: 'history/' + hslug + '/v' + (hp.version || 1) + '-new.md', at: iso(0), bytes: Buffer.byteLength(cur, 'utf8'), title: hp.title, summary: hp.summary || '', tags: hp.tags || [], content: cur },
        { version: 1, file: 'history/' + hslug + '/v1-old.md', at: '2026-12-01T08:00:00.000Z', bytes: 88, title: hp.title, summary: '最初版本摘要', tags: hp.tags || [], content: '## 最初版本\n\n这是历史快照的旧版正文。' }
      ] });
    }
    if (rest === '/drafts' && method === 'GET') {
      const st = q.status || 'pending';
      const list = st === 'pending' ? drafts.filter(function (d) { return d.status === 'pending'; }) : drafts;
      return ok({ drafts: list.map(function (d) { return Object.assign({}, d); }), counts: draftCounts });
    }
    if (seg[2] === 'drafts' && seg[3] && seg.length === 4 && method === 'GET') {
      const d = draftOf(seg[3]);
      if (!d) return fail('DRAFT_NOT_FOUND', '草稿不存在', 404);
      return ok({ draft: Object.assign({}, d) });
    }
    if (seg[2] === 'drafts' && seg[3] && seg.length === 4 && method === 'PUT') {
      const d = draftOf(seg[3]);
      if (!d) return fail('DRAFT_NOT_FOUND', '草稿不存在', 404);
      Object.assign(d, body); d.updatedAt = iso(0);
      return ok({ draft: Object.assign({}, d) });
    }
    if (seg[2] === 'drafts' && seg[3] && seg[4] === 'approve' && method === 'POST') {
      const d = draftOf(seg[3]);
      if (!d) return fail('DRAFT_NOT_FOUND', '草稿不存在', 404);
      if (d.status !== 'pending') return fail('DRAFT_NOT_PENDING', '草稿已处理', 409);
      d.status = 'approved'; d.reviewedAt = iso(0);
      draftCounts.pending = Math.max(0, draftCounts.pending - 1); draftCounts.approved += 1;
      const mode = d.kind === 'update' ? 'updated' : (d.kind === 'conflict' ? 'acknowledged' : 'created');
      if (d.kind !== 'conflict') {
        const slug = d.targetSlug || d.title;
        let p = pages.filter(function (x) { return x.slug === slug; })[0];
        if (!p) { p = mkPage(slug, d.title, d.category || 'misc', d.categoryLabel || '其他', d.tags || [], d.summary || '', 1, 1); pages.push(p); pageContents[slug] = d.content || ''; citationsBySlug[slug] = d.citations || []; }
        else { p.version = (p.version || 1) + 1; p.updatedAt = iso(0); pageContents[slug] = d.content || pageContents[slug]; if (d.title) p.title = d.title; }
      }
      return ok({ mode: mode, page: d.kind === 'conflict' ? null : { slug: d.targetSlug || d.title, title: d.title } });
    }
    if (seg[2] === 'drafts' && seg[3] && seg[4] === 'reject' && method === 'POST') {
      const d = draftOf(seg[3]); if (!d) return fail('DRAFT_NOT_FOUND', '草稿不存在', 404);
      d.status = 'rejected'; draftCounts.pending = Math.max(0, draftCounts.pending - 1); draftCounts.rejected += 1;
      return ok({ draft: Object.assign({}, d) });
    }
    if (seg[2] === 'drafts' && seg[3] && seg[4] === 'reopen' && method === 'POST') {
      const d = draftOf(seg[3]); if (!d) return fail('DRAFT_NOT_FOUND', '草稿不存在', 404);
      d.status = 'pending'; draftCounts.pending += 1;
      return ok({ draft: Object.assign({}, d) });
    }
    if (rest === '/jobs/plan' && method === 'POST') {
      return ok({ plan: jobPlan(body.task, body) });
    }
    if (rest === '/jobs' && method === 'POST') {
      if (activeJob && (activeJob.status === 'running' || activeJob.status === 'paused' || activeJob.status === 'pausing')) {
        return fail('JOB_ACTIVE', '已有任务正在运行，请先暂停、取消或等待其完成', 409, { job: activeJob });
      }
      const job = startJob(body.task, body);
      return ok({ job: job });
    }
    if (rest === '/jobs' && method === 'GET') {
      return ok({ jobs: jobHistory.slice(0, Number(q.limit) || 8), activeJob: activeJob ? tickJob(activeJob) : null });
    }
    if (seg[2] === 'jobs' && seg[3] && seg.length === 4 && method === 'GET') {
      if (!activeJob || activeJob.id !== seg[3]) {
        const found = jobHistory.filter(function (j) { return j.id === seg[3]; })[0];
        if (!found) return fail('JOB_NOT_FOUND', '任务不存在', 404);
        return ok({ job: found, items: [] });
      }
      const j = tickJob(activeJob);
      return ok({ job: j, items: [] });
    }
    if (seg[2] === 'jobs' && seg[3] && seg[4] && method === 'POST') {
      if (!activeJob || activeJob.id !== seg[3]) return fail('JOB_NOT_FOUND', '任务不存在', 404);
      if (seg[4] === 'pause') activeJob.status = 'pausing';
      else if (seg[4] === 'resume') activeJob.status = 'running';
      else if (seg[4] === 'cancel') { activeJob.status = 'cancelled'; activeJob.finishedAt = iso(0); }
      else return fail('BAD_ACTION', '未知操作', 400);
      return ok({ job: tickJob(activeJob) });
    }
  }
  if (p === '/fs/browse') {
    const pathArg = q.path || '';
    if (!pathArg) {
      return ok({ path: '', roots: [{ name: 'D:', path: 'D:\\' }, { name: 'C:', path: 'C:\\' }], dirs: [{ name: '项目资料', path: 'D:\\项目资料' }, { name: '文档', path: 'D:\\文档' }], files: [] });
    }
    if (pathArg === 'D:\\项目资料' || pathArg === 'D:\\项目资料\\') {
      return ok({ path: 'D:\\项目资料', parent: 'D:\\', dirs: [{ name: '产品文档', path: 'D:\\项目资料\\产品文档' }], files: [{ name: '旧版方案.md', path: 'D:\\项目资料\\旧版方案.md', size: 320 }, { name: '阅读笔记.txt', path: 'D:\\项目资料\\阅读笔记.txt', size: 1200 }] });
    }
    return ok({ path: pathArg, parent: 'D:\\', dirs: [], files: [] });
  }
  return fail('NOT_FOUND', '接口不存在: ' + method + ' ' + p, 404);
};

/* ------------------------- load plugin ------------------------- */
let pluginDef = null;
window.__ModuleLoader__ = { load: function (d) { pluginDef = d; } };
const src = fs.readFileSync(path.join(__dirname, '..', 'packages', 'knowledge-ui', 'client.js'), 'utf8');
vm.runInThisContext(src, { filename: 'client.js' });
if (!pluginDef) throw new Error('module loader not called');
const factoryRequire = function (id) { if (id === 'react') return ReactShim; throw new Error('unexpected require: ' + id); };
const plugin = pluginDef.factory(factoryRequire);
const registered = [];
const ctx = {
  slots: {
    inject: function (name, cb) { cb(); },
    register: function (def, comp) { registered.push({ def: def, comp: comp }); }
  }
};
plugin.apply(ctx);

/* ------------------------- test driver ------------------------- */
const fsp = require('fs');
const assert = function (cond, msg) { if (!cond) throw new Error('ASSERT: ' + msg); };
const sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
async function waitFor(fn, desc, timeout) {
  const t0 = Date.now();
  for (;;) {
    try { if (fn()) return; } catch (e) { /* keep polling */ }
    if (Date.now() - t0 > (timeout || 4000)) throw new Error('TIMEOUT waiting for: ' + desc + '\n--- TEXT ---\n' + allText().slice(0, 1500));
    await sleep(20);
  }
}
const steps = [];
async function step(name, fn) {
  try { await fn(); steps.push({ name: name, ok: true }); console.log('  ok  ' + name); }
  catch (e) { steps.push({ name: name, ok: false, err: e }); console.log(' FAIL ' + name + '\n   ' + (e && e.stack || e).toString().split('\n').slice(0, 6).join('\n   ')); }
  await sleep(30);
}

(async function main() {
  const errors = [];
  const onErr = function (e) { errors.push(e); };
  process.on('unhandledRejection', onErr);
  process.on('uncaughtException', onErr);

  const App = registered.filter(function (r) { return r.def.name === 'main'; })[0].comp;
  renderRoot = createElement(App, {});
  dirty = true;
  flush();

  await step('apply registers two slots', async function () {
    assert(registered.length === 2, 'registered ' + registered.length);
    assert(registered[0].def.name === 'sidebar.panellist' && registered[0].def.id === 'intheloop', 'sidebar slot');
    assert(registered[1].def.name === 'main' && registered[1].def.key === 'intheloop', 'main slot');
    assert(styleEls['zwby-style'] && String(styleEls['zwby-style'].textContent || '').length > 1000, 'style injected once');
  });

  await step('boot: topbar + overview loaded from API', async function () {
    await waitFor(function () { return allText().indexOf('工作知识库') >= 0 && allText().indexOf('知识页') >= 0; }, 'overview', 5000);
    const t = allText();
    assert(t.indexOf('知无不言') >= 0, 'brand');
    assert(t.indexOf('待确认') >= 0 && t.indexOf('来源') >= 0, 'stats');
    assert(t.indexOf('产品架构总览') >= 0, 'recent wiki page title');
    assert(t.indexOf('3') >= 0, 'numbers');
    assert(log.some(function (l) { return l.indexOf('GET /knowledge/kb_1/overview') === 0; }), 'overview requested');
  });

  await step('navigate: sources view loads and lists sources + files', async function () {
    click('数据来源');
    await waitFor(function () { return allText().indexOf('产品文档') >= 0 && allText().indexOf('旧版方案.md') >= 0; }, 'sources', 5000);
    const t = allText();
    assert(t.indexOf('添加文件') >= 0 && t.indexOf('添加目录') >= 0, 'source actions');
    assert(t.indexOf('重新扫描') >= 0, 'rescan');
    assert(t.indexOf('架构说明.md') >= 0, 'file list');
  });

  await step('source: rescan all shows toast / report', async function () {
    resetCursor();
    const idx = clickables().map(function (n) { return textOf(n).replace(/\s+/g, ' '); }).findIndex(function (s) { return s.indexOf('重新扫描全部') >= 0; });
    assert(idx >= 0, 'rescan all button exists');
    click('重新扫描全部');
    await waitFor(function () { return allText().indexOf('重新扫描完成') >= 0 || allText().indexOf('新增') >= 0; }, 'rescan toast', 5000);
  });

  await step('navigate: wiki view renders page, markdown, citations', async function () {
    click('知识 Wiki');
    await waitFor(function () { return allText().indexOf('产品架构总览') >= 0 && allText().indexOf('采集层') >= 0; }, 'wiki', 5000);
    const t = allText();
    assert(t.indexOf('架构') >= 0, 'category');
    assert(t.indexOf('引用来源') >= 0 || t.indexOf('引用') >= 0, 'citations');
    assert(t.indexOf('产品架构总览') >= 0, 'title');
  });

  await step('wiki: click citation opens source modal with extracted content', async function () {
    const before = allText();
    /* find a citation button (contains [1]) inside article */
    const hits = clickables().filter(function (n) { return /^\s*\[?1\]?\s*$/.test(textOf(n)) || textOf(n).indexOf('架构说明.md') >= 0; });
    let opened = false;
    for (const h of hits) {
      try {
        h.props.onClick({ preventDefault: function () {}, stopPropagation: function () {}, currentTarget: h, target: h });
        flush(); await sleep(120);
        if (allText().indexOf('原文') >= 0 || allText().indexOf('采集层负责把本地资料') >= 0 && allText().indexOf('架构说明.md') >= 0) { opened = true; break; }
      } catch (e) { console.log('   cite click err', e.message); }
    }
    assert(opened, 'citation click opened file modal');
    await waitFor(function () { return allText().indexOf('采集层负责把本地资料') >= 0; }, 'file modal content', 3000);
    await sleep(50);
  });

  await step('wiki: close modal with Escape', async function () {
    const set = docListeners['keydown'];
    if (set) set.forEach(function (fn) { fn({ key: 'Escape', preventDefault: function () {}, stopPropagation: function () {} }); });
    flush();
    await sleep(80);
  });

  await step('wiki: edit mode toggles and saves', async function () {
    click('编辑');
    await waitFor(function () { return renderedTree && (function () { let found = false; walk(renderedTree, function (n) { if (n.tag === 'textarea') found = true; }); return found; })(); }, 'textarea', 2000);
    click('保存');
    await sleep(300);
  });

  await step('wiki: history modal lists snapshots and previews older version', async function () {
    click('历史版本');
    await waitFor(function () { return allText().indexOf('的本地历史快照') >= 0 && allText().indexOf('当前版本') >= 0; }, 'history modal', 5000);
    assert(log.some(function (l) { return l.indexOf('GET /knowledge/kb_1/pages/') === 0 && /\/history$/.test(l); }), 'history requested');
    click('v1');
    await sleep(120);
    await waitFor(function () { return allText().indexOf('这是历史快照的旧版正文') >= 0; }, 'old snapshot content', 3000);
    click('关闭');
    await sleep(150);
    assert(allText().indexOf('这是历史快照的旧版正文') < 0, 'modal closed');
  });

  await step('navigate: search view with query via topbar search', async function () {
    setField('搜索', '采集层');
    submitByClass('zwby-top-search');
    await sleep(700);
    await waitFor(function () { return allText().indexOf('采集层负责把本地资料') >= 0; }, 'search auto results', 5000);
    const t = allText();
    assert(t.indexOf('Wiki') >= 0 || t.indexOf('知识页') >= 0, 'wiki group');
    assert(t.indexOf('架构说明.md') >= 0, 'file result');
  });

  await step('navigate: drafts view lists pending drafts', async function () {
    click('待确认');
    await waitFor(function () { return allText().indexOf('发布流程清单') >= 0 && allText().indexOf('新知识') >= 0; }, 'drafts', 6000);
    const t = allText();
    assert(t.indexOf('更新建议') >= 0, 'update draft');
    assert(t.indexOf('矛盾发现') >= 0, 'conflict draft');
  });

  await step('drafts: select update draft shows editor and slugExists warning', async function () {
    const nodes = clickables().filter(function (n) { return textOf(n).indexOf('产品架构总览（补充采集层细节）') >= 0; });
    if (nodes.length) { nodes.sort(function (a, b) { return textOf(a).length - textOf(b).length; }); const ev = { preventDefault: function () {}, stopPropagation: function () {}, currentTarget: nodes[0], target: nodes[0] }; nodes[0].props.onClick(ev); flush(); }
    await sleep(420);
    await waitFor(function () { return allText().indexOf('同名页面已存在') >= 0 || allText().indexOf('采纳更新') >= 0; }, 'draft detail', 5000);
    const t = allText();
    assert(t.indexOf('采纳更新') >= 0, 'update button');
  });

  await step('drafts: approve update draft (save + approve)', async function () {
    try { setField('zwby-draft-title', '产品架构总览（补充采集层与去重说明）'); } catch (e) { console.log('   (title field not set: ' + e.message + ')'); }
    click('采纳更新');
    await sleep(400);
    await waitFor(function () { return allText().indexOf('已采纳') >= 0 || allText().indexOf('已写入') >= 0 || allText().indexOf('查看页面') >= 0; }, 'approve result', 5000);
    assert(log.some(function (l) { return l.indexOf('PUT /knowledge/kb_1/drafts/dr_upd') === 0; }), 'PUT draft before approve');
    assert(log.some(function (l) { return l.indexOf('POST /knowledge/kb_1/drafts/dr_upd/approve') === 0; }), 'approve called');
  });

  await step('navigate: settings renders values and saves', async function () {
    click('设置');
    await waitFor(function () { return allText().indexOf('解析规则') >= 0 && allText().indexOf('模型配置') >= 0; }, 'settings', 5000);
    await sleep(250);
    const t = allText();
    assert(t.indexOf('跟随 DSH 默认') >= 0, 'model mode');
    assert(t.indexOf('deepseek-chat') >= 0, 'model shown');
    click('保存基本信息');
    await sleep(400);
    assert(log.some(function (l) { return l.indexOf('PATCH /knowledge/kb_1') === 0; }), 'kb PATCH');
    click('保存解析规则');
    await sleep(400);
    assert(log.some(function (l) { return l.indexOf('PUT /knowledge/kb_1/settings') === 0; }), 'settings PUT');
    click('保存模型配置');
    await sleep(400);
    await waitFor(function () { return allText().indexOf('已保存') >= 0 || allText().indexOf('已是最新') >= 0; }, 'settings saved toast', 4000);
  });

  await step('navigate: AI view renders task cards and plan', async function () {
    click('AI 加工');
    await waitFor(function () { return allText().indexOf('编译 Wiki') >= 0 && allText().indexOf('查看处理计划') >= 0; }, 'ai view', 5000);
    assert(allText().indexOf('重复检测') >= 0, 'dedupe task');
    click('查看处理计划');
    await waitFor(function () { return allText().indexOf('开始执行') >= 0; }, 'plan', 5000);
  });

  await step('AI: start job, poll to completion, result actions', async function () {
    click('开始执行');
    await sleep(500);
    await waitFor(function () { return activeJob && activeJob.status === 'completed'; }, 'job completed in mock', 15000);
    await sleep(1600);
    const t = allText();
    assert(t.indexOf('编译') >= 0, 'job shown');
  });

  await step('AI: dedupe job opens report dialog', async function () {
    click('重复检测');
    await sleep(300);
    click('查看处理计划');
    await sleep(700);
    console.log('   [dbg] ai text: ' + allText().slice(0, 420));
    console.log('   [dbg] recent api: ' + log.slice(-4).join(' | '));
    await waitFor(function () { return allText().indexOf('开始执行') >= 0; }, 'dedupe plan', 5000);
    click('开始执行');
    await sleep(500);
    await waitFor(function () { return activeJob && activeJob.id === 'job_2' && activeJob.status === 'completed'; }, 'dedupe completed', 15000);
    await sleep(1500);
    const t = allText();
    assert(t.indexOf('重复') >= 0, 'dedupe visible');
  });

  await step('overview: still renders after interactions', async function () {
    click('概览');
    await waitFor(function () { return allText().indexOf('知识页') >= 0; }, 'back to overview', 5000);
    await sleep(200);
  });

  await step('sources: clicking a source card filters the file list; show-all restores it', async function () {
    click('数据来源');
    await waitFor(function () { return allText().indexOf('已入库文件') >= 0 && allText().indexOf('周会记录.md') >= 0; }, 'file list with all sources', 5000);
    const listText = function () {
      let text = '';
      walk(renderedTree, function (n) {
        if (text) return;
        const cls = String((n.props && n.props.className) || '').split(/\s+/);
        if (cls.indexOf('zwby-filelist') >= 0) text = textOf(n);
      });
      return text;
    };
    const sourceBtn = function (name) {
      return clickables().filter(function (n) {
        return String((n.props && n.props.className) || '').indexOf('zwby-source__titlewrap') >= 0 && textOf(n).indexOf(name) >= 0;
      })[0];
    };
    assert(listText().indexOf('架构说明.md') >= 0 && listText().indexOf('周会记录.md') >= 0, 'all files listed initially');
    assert(allText().indexOf('当前来源') < 0, 'no source filter initially');
    const btn1 = sourceBtn('产品文档');
    assert(btn1, '产品文档 source card title is clickable');
    btn1.props.onClick({ preventDefault: function () {}, stopPropagation: function () {} });
    flush();
    await sleep(30);
    assert(listText().indexOf('架构说明.md') >= 0, 'clicked source keeps its files');
    assert(listText().indexOf('周会记录.md') < 0, 'clicked source hides files of other sources');
    assert(allText().indexOf('当前来源') >= 0 && allText().indexOf('显示 4 / 5 个文件') >= 0, 'source filter chip and counts shown');
    assert(allText().indexOf('显示全部文件') >= 0, 'show-all button appears');
    const btn3 = sourceBtn('笔记');
    assert(btn3, '笔记 source card title exists');
    btn3.props.onClick({ preventDefault: function () {}, stopPropagation: function () {} });
    flush();
    await sleep(30);
    assert(listText().indexOf('周会记录.md') >= 0 && listText().indexOf('架构说明.md') < 0, 'switching source refreshes list');
    click('显示全部文件');
    await sleep(30);
    assert(listText().indexOf('架构说明.md') >= 0 && listText().indexOf('周会记录.md') >= 0, 'show all restores every file');
    assert(allText().indexOf('当前来源') < 0, 'source filter cleared');
  });

  await step('sources: Shift-click / mouse-drag range selection + batch index removal', async function () {
    const btn = clickables().filter(function (n) {
      return String((n.props && n.props.className) || '').indexOf('zwby-source__titlewrap') >= 0 && textOf(n).indexOf('产品文档') >= 0;
    })[0];
    assert(btn, 'source card title exists');
    btn.props.onClick({ preventDefault: function () {}, stopPropagation: function () {} });
    flush();
    await sleep(30);
    const rows = function () {
      const out = [];
      walk(renderedTree, function (n) {
        const cls = String((n.props && n.props.className) || '').split(/\s+/);
        if (cls.indexOf('zwby-filerow') >= 0) out.push(n);
      });
      return out;
    };
    const boxOf = function (row) {
      let cb = null;
      walk(row, function (n) { if (!cb && n.tag === 'input' && n.props && n.props.type === 'checkbox') cb = n; });
      return cb;
    };
    const ev = function (extra) {
      return Object.assign({ shiftKey: false, ctrlKey: false, metaKey: false, button: 0, target: null, preventDefault: function () {}, stopPropagation: function () {} }, extra || {});
    };
    let list = rows();
    assert(list.length === 4, 'four rows visible for the source, got ' + list.length);
    // Shift 连选：先点第 1 行，再按住 Shift 点第 3 行 → 第 1~3 行选中（类似 Excel）。
    boxOf(list[0]).props.onClick(ev({}));
    flush();
    await sleep(20);
    assert(allText().indexOf('已选 1 个文件') >= 0, 'one file selected');
    list = rows();
    boxOf(list[2]).props.onClick(ev({ shiftKey: true }));
    flush();
    await sleep(20);
    assert(allText().indexOf('已选 3 个文件') >= 0, 'Shift-click selects the range 1..3');
    list = rows();
    const isSel = function (r) { return String(r.props.className || '').split(/\s+/).indexOf('is-selected') >= 0; };
    assert(list.filter(isSel).length === 3, 'three rows carry is-selected');
    // 再按住 Shift 点第 2 行：从锚点第 1 行到第 2 行 → 只有 2 个。
    boxOf(list[1]).props.onClick(ev({ shiftKey: true }));
    flush();
    await sleep(20);
    assert(allText().indexOf('已选 2 个文件') >= 0, 'Shift-click shrinks range to anchor..row2');
    // 清空后测试鼠标拖动连续选择：第 2 行按下 → 划到第 4 行 → 松开。
    click('清空选择');
    await sleep(20);
    assert(allText().indexOf('已选 ') < 0, 'selection cleared');
    list = rows();
    list[1].props.onMouseDown(ev({}));
    flush();
    list = rows();
    list[2].props.onMouseEnter();
    flush();
    await sleep(20);
    assert(allText().indexOf('已选 2 个文件') >= 0, 'dragging over row 3 selects rows 2..3');
    list = rows();
    assert(list.filter(function (r) { return String(r.props.className || '').split(/\s+/).indexOf('is-dragging') >= 0; }).length === 4, 'drag highlight on the list');
    list[3].props.onMouseEnter();
    flush();
    await sleep(20);
    assert(allText().indexOf('已选 3 个文件') >= 0, 'dragging over row 4 extends range to rows 2..4');
    (listeners.mouseup || new Set()).forEach(function (fn) { fn({}); });
    flush();
    await sleep(30);
    list = rows();
    assert(allText().indexOf('已选 3 个文件') >= 0, 'selection survives releasing the mouse');
    const selectedNames = list.filter(isSel).map(function (r) { return textOf(r); }).join(' | ');
    click('批量移除索引');
    flush();
    await waitFor(function () { return allText().indexOf('批量移除文件索引') >= 0; }, 'batch confirm', 3000);
    const confirmBtns = clickables().filter(function (n) {
      return String((n.props && n.props.className) || '').split(/\s+/).indexOf('zwby-btn--danger') >= 0 && textOf(n).indexOf('个索引') >= 0;
    });
    assert(confirmBtns.length > 0, 'confirm remove button exists');
    confirmBtns[0].props.onClick({ preventDefault: function () {}, stopPropagation: function () {} });
    flush();
    await sleep(300);
    assert(log.some(function (l) { return l.indexOf('DELETE /knowledge/kb_1/files') === 0; }), 'batch DELETE called');
    assert(deleteBodies.length > 0 && deleteBodies[deleteBodies.length - 1].length === 3, 'DELETE carries the three drag-selected ids: ' + JSON.stringify(deleteBodies));
    console.log('    drag-selected: ' + selectedNames);
  });

  await sleep(1200);
  const unhandled = errors.filter(function (e) { return !(e && e.name === 'AbortError'); });
  console.log('\n==== RESULT ====');
  console.log('steps: ' + steps.filter(function (s) { return s.ok; }).length + '/' + steps.length + ' passed');
  console.log('unhandled errors: ' + unhandled.length);
  unhandled.slice(0, 6).forEach(function (e) { console.log('  - ' + (e && e.message || e)); });
  steps.filter(function (s) { return !s.ok; }).forEach(function (s) { console.log('FAILED: ' + s.name + ' :: ' + (s.err && s.err.message || s.err)); });
  console.log('API calls: ' + log.length + ' (unique ' + [...new Set(log)].length + ')');
  console.log('--- final text (first 700) ---');
  console.log(allText().slice(0, 700));
  const failed = steps.filter(function (s) { return !s.ok; }).length + unhandled.length;
  process.exit(failed ? 1 : 0);
})().catch(function (e) { console.error('HARNESS CRASH', e); process.exit(2); });

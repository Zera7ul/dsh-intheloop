/*
 * In The Loop（知无不言）· DSH 知识库插件界面模块
 * ---------------------------------------------------------------------------
 * 自包含的浏览器模块（无构建步骤、无 JSX、无外部依赖），由 DSH 的客户端
 * module loader 通过 window.__ModuleLoader__.load({ id, factory }) 加载。
 * 仅依赖 require('react')；仅注册 sidebar.panellist 与 main 两个 slot。
 * 视觉全部使用宿主主题变量（--dsw-alias-*），样式作用域前缀 .zwby-*。
 */
window.__ModuleLoader__.load({
  id: 'dsh-intheloop',
  factory: function (require) {
    'use strict';

    var React = require('react');
    if (!React || typeof React.createElement !== 'function') {
      throw new Error('知无不言界面需要 React 才能运行');
    }
    var h = React.createElement;
    var useState = React.useState;
    var useEffect = React.useEffect;
    var useRef = React.useRef;
    var useMemo = React.useMemo;
    var useCallback = React.useCallback;
    var Fragment = React.Fragment;

    /* =====================================================================
     * 常量
     * ===================================================================== */

    var API_ROOT = '/api/intheloop';
    var KB_STORAGE_KEY = 'zwby.selectedKb';
    var STYLE_ID = 'zwby-style';
    var PLUGIN_ID = 'dsh-intheloop';
    var REQUEST_TIMEOUT = 30000;
    var LONG_TIMEOUT = 120000;
    var JOB_POLL_MS = 750;

    var CATEGORIES = [
      { id: 'projects', label: '项目' },
      { id: 'people', label: '人物' },
      { id: 'topics', label: '主题' },
      { id: 'events', label: '事件' },
      { id: 'notes', label: '笔记' }
    ];
    var CATEGORY_LABEL = {};
    CATEGORIES.forEach(function (c) { CATEGORY_LABEL[c.id] = c.label; });

    var TASKS = [
      {
        id: 'index', label: '建立索引', local: true, icon: 'inbox', eta: '本地处理', step: '第一步 · 本地',
        desc: '把已添加来源中的新文件、变更文件解析并收入知识库索引，不调用模型、不消耗 token。',
        unit: '个文件'
      },
      {
        id: 'summary', label: '生成摘要', local: false, icon: 'sparkles', eta: 'AI 生成', step: '第二步 · AI',
        desc: '为文件生成摘要、要点与标签，写入文件详情，方便后续检索与编译引用。',
        unit: '个文件'
      },
      {
        id: 'classify', label: '智能分类', local: false, icon: 'grid', eta: 'AI 生成', step: '第二步 · AI',
        desc: '判断每份资料所属的知识分类（项目 / 人物 / 主题 / 事件 / 笔记），用于后续整理。',
        unit: '个文件'
      },
      {
        id: 'compile', label: '编译 Wiki', local: false, icon: 'book', eta: '逐组生成 · 较慢', step: '第三步 · AI',
        desc: '把选中的资料按主题分组，编译成结构化的 Wiki 草稿；草稿不会直接生效，需要你逐篇确认。',
        unit: '个文件'
      },
      {
        id: 'relate', label: '发现关联', local: false, icon: 'link', eta: '逐组生成 · 较慢', step: '进阶 · AI',
        desc: '跨文件寻找主题、人物、项目之间的关联，产出 Wiki 草稿或关联建议供你确认。',
        unit: '个文件'
      },
      {
        id: 'conflicts', label: '检查冲突', local: false, icon: 'shield', eta: '逐组生成 · 较慢', step: '进阶 · AI',
        desc: '对比资料与已有 Wiki 页面，找出相互矛盾或过时的说法，生成「矛盾发现」草稿。',
        unit: '个文件'
      },
      {
        id: 'duplicates', label: '重复检测', local: true, icon: 'layers', eta: '本地处理', step: '随时 · 本地',
        desc: '按内容指纹找出内容相同的文件，报告重复组与保留项，不调用模型、不消耗 token。',
        unit: '个文件'
      }
    ];
    var TASK_META = {};
    TASKS.forEach(function (t) { TASK_META[t.id] = t; });

    var KIND_META = {
      new: { label: '新知识', tone: 'info', icon: 'sparkle' },
      update: { label: '更新建议', tone: 'warn', icon: 'refresh' },
      conflict: { label: '矛盾发现', tone: 'danger', icon: 'alertTriangle' },
      note: { label: '对话笔记', tone: 'neutral', icon: 'edit' }
    };
    var DRAFT_STATUS_META = {
      pending: { label: '待确认', tone: 'warn' },
      approved: { label: '已采纳', tone: 'success' },
      rejected: { label: '已忽略', tone: 'neutral' }
    };
    var ORIGIN_LABEL = { ai: 'AI 生成', chat: '对话提炼', human: '人工记录' };
    var JOB_STATUS_META = {
      queued: { label: '排队中', tone: 'neutral' },
      running: { label: '运行中', tone: 'info' },
      pausing: { label: '正在暂停', tone: 'warn' },
      paused: { label: '已暂停', tone: 'warn' },
      completed: { label: '已完成', tone: 'success' },
      failed: { label: '失败', tone: 'danger' },
      cancelled: { label: '已取消', tone: 'neutral' }
    };
    var SCAN_STATUS_META = {
      supported: { label: '可索引', tone: 'success' },
      already_indexed: { label: '已在库', tone: 'neutral' },
      duplicate: { label: '重复', tone: 'warn' },
      unsupported: { label: '暂不支持', tone: 'danger' },
      needs_ocr: { label: '预计 OCR', tone: 'info' }
    };
    var FILE_STATUS_META = {
      indexed: { label: '已索引', tone: 'success' },
      parsed: { label: '已解析', tone: 'success' },
      needs_ocr: { label: '待 OCR', tone: 'info' },
      pending: { label: '待处理', tone: 'neutral' },
      skipped: { label: '已跳过', tone: 'neutral' },
      duplicate: { label: '重复', tone: 'warn' },
      error: { label: '解析失败', tone: 'danger' },
      failed: { label: '解析失败', tone: 'danger' },
      unsupported: { label: '暂不支持', tone: 'danger' }
    };
    var JOB_ACTIVE_STATUSES = ['queued', 'running', 'pausing', 'paused'];
    var DEFAULT_LIMITS = { maxFiles: 5000, maxFileMb: 25 };

    /* =====================================================================
     * 基础工具
     * ===================================================================== */

    var uidSeq = 0;
    function nextUid(prefix) {
      uidSeq += 1;
      return (prefix || 'zwby') + '-' + uidSeq;
    }

    function cn() {
      var out = [];
      for (var i = 0; i < arguments.length; i++) {
        var a = arguments[i];
        if (a) out.push(a);
      }
      return out.join(' ');
    }

    function asArray(v) { return Array.isArray(v) ? v : []; }
    function asObject(v) { return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; }
    function num(v, d) { var n = Number(v); return isFinite(n) ? n : (d === undefined ? 0 : d); }
    function str(v) { return v == null ? '' : String(v); }
    function enc(v) { return encodeURIComponent(str(v)); }
    function clamp(n, lo, hi) { return Math.max(lo, Math.min(hi, n)); }

    function timeValue(iso) {
      if (!iso) return 0;
      var t = new Date(iso).getTime();
      return isFinite(t) ? t : 0;
    }
    function pad2(n) { return n < 10 ? '0' + n : String(n); }
    function fmtDate(iso, withTime) {
      var t = timeValue(iso);
      if (!t) return '—';
      var d = new Date(t);
      var base = d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
      if (!withTime) return base;
      return base + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
    }
    function fmtDateTime(iso) { return fmtDate(iso, true); }
    function relativeTime(iso) {
      var t = timeValue(iso);
      if (!t) return '—';
      var diff = Date.now() - t;
      if (diff < 0) return fmtDateTime(iso);
      if (diff < 60000) return '刚刚';
      if (diff < 3600000) return Math.floor(diff / 60000) + ' 分钟前';
      if (diff < 86400000) return Math.floor(diff / 3600000) + ' 小时前';
      if (diff < 172800000) return '昨天';
      if (diff < 604800000) return Math.floor(diff / 86400000) + ' 天前';
      return fmtDate(iso, false);
    }
    function fmtBytes(n) {
      var b = num(n, 0);
      if (b <= 0) return '0 B';
      if (b < 1024) return b + ' B';
      if (b < 1024 * 1024) return (b / 1024).toFixed(b < 10240 ? 1 : 0) + ' KB';
      if (b < 1024 * 1024 * 1024) return (b / (1024 * 1024)).toFixed(1) + ' MB';
      return (b / (1024 * 1024 * 1024)).toFixed(1) + ' GB';
    }
    function fmtNumber(n) {
      var v = Number(n);
      if (!isFinite(v)) return '—';
      return String(Math.round(v)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    }
    function fmtTokens(n) {
      var v = num(n, 0);
      if (v >= 1000000) return (v / 1000000).toFixed(v >= 10000000 ? 0 : 1) + 'M';
      if (v >= 1000) return (v / 1000).toFixed(v >= 100000 ? 0 : 1) + 'k';
      return String(Math.round(v));
    }
    function fmtCost(c) {
      var v = Number(c);
      if (!isFinite(v) || v <= 0) return null;
      return '$' + (v < 0.01 ? v.toFixed(4) : v.toFixed(2));
    }
    function shortPath(p, max) {
      var s = str(p);
      var m = max || 64;
      if (s.length <= m) return s;
      var head = Math.ceil((m - 1) * 0.4);
      var tail = m - 1 - head;
      return s.slice(0, head) + '…' + s.slice(s.length - tail);
    }
    function baseName(p) {
      var s = str(p).replace(/[\\/]+$/, '');
      var i = Math.max(s.lastIndexOf('\\'), s.lastIndexOf('/'));
      return i >= 0 ? s.slice(i + 1) : s;
    }
    function parentPath(p) {
      var s = str(p).replace(/[\\/]+$/, '');
      var i = Math.max(s.lastIndexOf('\\'), s.lastIndexOf('/'));
      if (i < 0) return '';
      var parent = s.slice(0, i);
      if (/^[A-Za-z]:$/.test(parent)) parent += '\\';
      return parent;
    }
    function dirOf(p) {
      var s = str(p);
      var i = Math.max(s.lastIndexOf('\\'), s.lastIndexOf('/'));
      return i >= 0 ? s.slice(0, i) : '';
    }
    function fileIdOf(f) {
      return str(f && (f.id || f.fileId));
    }
    /** 归一化用于比较的路径：统一分隔符、去掉末尾分隔符、小写（Windows 路径大小写不敏感）。 */
    function normComparePath(p) {
      return str(p).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
    }
    /** 判断已入库文件是否属于某个来源：优先使用后端返回的 sourceIds，缺失时按路径归属推断。 */
    function fileBelongsToSource(f, s) {
      if (!f || !s) return false;
      if (Array.isArray(f.sourceIds)) return f.sourceIds.indexOf(s.id) >= 0;
      var a = normComparePath(f.path);
      var b = normComparePath(s.path);
      if (!a || !b) return false;
      if (s.kind === 'file') return a === b;
      if (a.indexOf(b + '/') !== 0) return false;
      var rest = a.slice(b.length + 1);
      if (s.includeSubdirectories === false || s.includeSubdirs === false || s.recursive === false) return rest.indexOf('/') < 0;
      return true;
    }
    /** 三态复选框：支持全选/部分选中（indeterminate）；透传 click 事件（Shift 连选需要）。 */
    function TriCheckbox(props) {
      var ref = useRef(null);
      useEffect(function () {
        if (ref.current) ref.current.indeterminate = !!props.indeterminate;
      }, [props.indeterminate]);
      return h('input', {
        type: 'checkbox', ref: ref, checked: !!props.checked,
        'aria-label': props['aria-label'] || '', title: props.title || '',
        onClick: props.onClick ? function (e) { props.onClick(e); } : undefined,
        onChange: function (e) { if (props.onChange) props.onChange(e); }
      });
    }
    function joinPath(dir, name) {
      var d = str(dir);
      if (!d) return str(name);
      if (/[\\/]$/.test(d)) return d + name;
      return d + (d.indexOf('/') >= 0 && d.indexOf('\\') < 0 ? '/' : '\\') + name;
    }
    function isAbsPath(p) {
      var s = str(p).trim();
      return /^[A-Za-z]:[\\/]/.test(s) || /^\\\\[^\\]/.test(s) || s.charAt(0) === '/';
    }
    function isActiveJob(job) {
      return !!job && JOB_ACTIVE_STATUSES.indexOf(job.status) >= 0;
    }
    function jobIsActiveStatus(status) {
      return JOB_ACTIVE_STATUSES.indexOf(status) >= 0;
    }
    function normalizeJob(job) {
      if (!job || typeof job !== 'object') return null;
      var out = {};
      for (var k in job) { if (Object.prototype.hasOwnProperty.call(job, k)) out[k] = job[k]; }
      out.id = str(out.id);
      out.task = str(out.task);
      out.total = num(out.total, 0);
      out.completed = num(out.completed, 0);
      out.failed = num(out.failed, 0);
      out.skipped = num(out.skipped, 0);
      out.result = asObject(out.result);
      out.params = asObject(out.params);
      out.estimate = out.estimate && typeof out.estimate === 'object' ? out.estimate : null;
      out.status = JOB_STATUS_META[out.status] ? out.status : 'queued';
      out.label = str(out.label) || taskLabelOf(out.task);
      out.model = out.model && typeof out.model === 'object' ? out.model : null;
      if (out.currentItem == null && out.current != null) out.currentItem = out.current;
      return out;
    }
    function taskLabelOf(task) {
      return TASK_META[task] ? TASK_META[task].label : (str(task) || '任务');
    }
    function jobLabel(job) {
      if (!job) return '任务';
      return str(job.label) || taskLabelOf(job.task);
    }
    function limitText(model) {
      if (!model || (!model.provider && !model.model)) return '未配置模型';
      if (model.provider && model.model) return model.provider + ' / ' + model.model;
      return str(model.model || model.provider);
    }
    function modelIdOf(model) {
      if (!model) return '—';
      return str(model.model || model.name || model.id || model.provider || '—');
    }
    function truncate(s, n) {
      var t = str(s);
      if (t.length <= n) return t;
      return t.slice(0, n - 1) + '…';
    }
    function escapeRegExp(s) {
      return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }
    function buildTerms(query) {
      var raw = str(query).trim();
      if (!raw) return [];
      var seen = {};
      var out = [];
      function add(t) {
        if (!t) return;
        var v = String(t).trim();
        if (!v) return;
        var key = v.toLowerCase();
        if (seen[key]) return;
        seen[key] = true;
        out.push(v);
      }
      add(raw);
      raw.split(/\s+/).forEach(function (tok) {
        if (!tok) return;
        add(tok);
        var runs = tok.match(/[\u3400-\u9fff]+/g) || [];
        runs.forEach(function (run) {
          if (run.length >= 2) {
            add(run);
            for (var i = 0; i < run.length - 1; i++) add(run.slice(i, i + 2));
          }
        });
      });
      out.sort(function (a, b) { return b.length - a.length; });
      return out.slice(0, 24);
    }
    function textHasTerm(text, terms) {
      if (!terms || !terms.length) return false;
      var low = str(text).toLowerCase();
      for (var i = 0; i < terms.length; i++) {
        if (low.indexOf(String(terms[i]).toLowerCase()) >= 0) return true;
      }
      return false;
    }

    /* ---------------------------------------------------------------------
     * 存储（容错：某些环境禁用 localStorage 时静默降级）
     * ------------------------------------------------------------------- */
    function storageGet(key) {
      try { return window.localStorage.getItem(key); } catch (e) { return null; }
    }
    function storageSet(key, value) {
      try {
        if (value == null) window.localStorage.removeItem(key);
        else window.localStorage.setItem(key, value);
      } catch (e) { /* 忽略隐私模式等存储不可用 */ }
    }

    /* =====================================================================
     * 错误与请求封装
     * ===================================================================== */

    function ApiError(message, code, status, details, payload) {
      var err = Error.call(this, message);
      this.name = 'ApiError';
      this.message = message || '操作失败';
      this.code = code || 'ERROR';
      this.status = status || 0;
      this.details = details || null;
      this.payload = payload || null;
      if (err && err.stack) this.stack = err.stack;
    }
    ApiError.prototype = Object.create(Error.prototype);
    ApiError.prototype.constructor = ApiError;

    function isAbortError(e) {
      return !!e && (e.code === 'ABORTED' || e.name === 'AbortError');
    }
    function errText(e) {
      if (!e) return '操作失败，请稍后重试';
      if (typeof e === 'string') return e;
      if (e.message) return String(e.message);
      return '操作失败，请稍后重试';
    }
    function activeJobFromError(e) {
      if (!e) return null;
      var cand = null;
      if (e.payload) {
        cand = e.payload.activeJob || (e.payload.details && e.payload.details.activeJob);
      }
      if (!cand && e.details) cand = e.details.activeJob;
      if (!cand && e.activeJob) cand = e.activeJob;
      return normalizeJob(cand);
    }

    async function apiRequest(path, options) {
      options = options || {};
      var method = options.method || 'GET';
      var timeout = typeof options.timeout === 'number' ? options.timeout : REQUEST_TIMEOUT;
      var ctrl = new AbortController();
      var timedOut = false;
      var externalAborted = false;
      var timer = setTimeout(function () { timedOut = true; try { ctrl.abort(); } catch (e) {} }, timeout);
      var ext = options.signal;
      var onExtAbort = function () { externalAborted = true; try { ctrl.abort(); } catch (e) {} };
      if (ext) {
        if (ext.aborted) { clearTimeout(timer); throw new ApiError('已取消', 'ABORTED'); }
        ext.addEventListener('abort', onExtAbort, { once: true });
      }
      var res, text;
      try {
        var headers = { 'Accept': 'application/json' };
        var init = { method: method, headers: headers, signal: ctrl.signal, credentials: 'same-origin', cache: 'no-store' };
        if (options.body !== undefined) {
          headers['Content-Type'] = 'application/json';
          init.body = JSON.stringify(options.body);
        }
        res = await fetch(API_ROOT + path, init);
        text = await res.text();
      } catch (e) {
        if (externalAborted) throw new ApiError('已取消', 'ABORTED');
        if (timedOut) throw new ApiError('请求超时，请稍后重试', 'TIMEOUT');
        throw new ApiError('无法连接到知无不言服务，请确认插件已启用后重试', 'NETWORK');
      } finally {
        clearTimeout(timer);
        if (ext) { try { ext.removeEventListener('abort', onExtAbort); } catch (e) {} }
      }
      var data = null;
      if (text) {
        try { data = JSON.parse(text); } catch (e) { data = null; }
      }
      if (res.status === 409 && !data) {
        // 极少数情况下反向代理会吞掉响应体；仍然按冲突处理
        throw new ApiError('操作冲突，请刷新后重试', 'CONFLICT', 409);
      }
      if (!res.ok || (data && data.ok === false)) {
        var err = (data && data.error) || {};
        var msg = err.message || (res.status === 404 ? '请求的内容不存在' : ('请求失败（HTTP ' + res.status + '）'));
        throw new ApiError(msg, err.code || ('HTTP_' + res.status), res.status, err.details || null, data || null);
      }
      if (!data || typeof data !== 'object') {
        throw new ApiError('服务返回了无法识别的数据，请稍后重试', 'BAD_RESPONSE', res.status);
      }
      if (data.ok === undefined) data.ok = true;
      return data;
    }

    function qs(params) {
      var parts = [];
      for (var k in params) {
        if (!Object.prototype.hasOwnProperty.call(params, k)) continue;
        var v = params[k];
        if (v === undefined || v === null || v === '') continue;
        parts.push(enc(k) + '=' + enc(v));
      }
      return parts.length ? '?' + parts.join('&') : '';
    }

    var api = {
      bootstrap: function () { return apiRequest('/bootstrap'); },
      createKb: function (payload) { return apiRequest('/knowledge', { method: 'POST', body: payload }); },
      patchKb: function (id, payload) { return apiRequest('/knowledge/' + enc(id), { method: 'PATCH', body: payload }); },
      overview: function (id) { return apiRequest('/knowledge/' + enc(id) + '/overview'); },
      settings: function (id) { return apiRequest('/knowledge/' + enc(id) + '/settings'); },
      putSettings: function (id, payload) { return apiRequest('/knowledge/' + enc(id) + '/settings', { method: 'PUT', body: payload }); },
      browse: function (path, mode, signal) { return apiRequest('/fs/browse' + qs({ path: path || '', mode: mode || 'both' }), { signal: signal }); },
      scanSources: function (id, items) {
        return apiRequest('/knowledge/' + enc(id) + '/sources/scan', { method: 'POST', body: { items: items }, timeout: LONG_TIMEOUT });
      },
      commitScan: function (id, scanId) {
        return apiRequest('/knowledge/' + enc(id) + '/sources/commit', { method: 'POST', body: { scanId: scanId }, timeout: LONG_TIMEOUT });
      },
      sources: function (id, signal) { return apiRequest('/knowledge/' + enc(id) + '/sources', { signal: signal }); },
      removeSource: function (id, sourceId) {
        return apiRequest('/knowledge/' + enc(id) + '/sources/' + enc(sourceId), { method: 'DELETE', timeout: LONG_TIMEOUT });
      },
      rescan: function (id, sourceId) {
        var body = sourceId ? { sourceId: sourceId } : {};
        return apiRequest('/knowledge/' + enc(id) + '/rescan', { method: 'POST', body: body, timeout: LONG_TIMEOUT });
      },
      file: function (id, fileId, signal) {
        return apiRequest('/knowledge/' + enc(id) + '/files/' + enc(fileId), { signal: signal });
      },
      removeFile: function (id, fileId) {
        return apiRequest('/knowledge/' + enc(id) + '/files/' + enc(fileId), { method: 'DELETE', timeout: LONG_TIMEOUT });
      },
      removeFiles: function (id, fileIds) {
        return apiRequest('/knowledge/' + enc(id) + '/files', { method: 'DELETE', body: { fileIds: fileIds }, timeout: LONG_TIMEOUT });
      },
      dedupe: function (id) { return apiRequest('/knowledge/' + enc(id) + '/dedupe', { method: 'POST', body: {}, timeout: LONG_TIMEOUT }); },
      search: function (id, q, limit, signal) {
        return apiRequest('/knowledge/' + enc(id) + '/search' + qs({ q: q, limit: limit || 30 }), { signal: signal });
      },
      pages: function (id, signal) { return apiRequest('/knowledge/' + enc(id) + '/pages', { signal: signal }); },
      createPage: function (id, payload) { return apiRequest('/knowledge/' + enc(id) + '/pages', { method: 'POST', body: payload }); },
      page: function (id, slug, signal) { return apiRequest('/knowledge/' + enc(id) + '/pages/' + enc(slug), { signal: signal }); },
      updatePage: function (id, slug, payload) { return apiRequest('/knowledge/' + enc(id) + '/pages/' + enc(slug), { method: 'PUT', body: payload }); },
      deletePage: function (id, slug) { return apiRequest('/knowledge/' + enc(id) + '/pages/' + enc(slug), { method: 'DELETE', timeout: LONG_TIMEOUT }); },
      pageHistory: function (id, slug, signal) { return apiRequest('/knowledge/' + enc(id) + '/pages/' + enc(slug) + '/history', { signal: signal }); },
      drafts: function (id, status, signal) {
        return apiRequest('/knowledge/' + enc(id) + '/drafts' + qs({ status: status || 'pending' }), { signal: signal });
      },
      draft: function (id, draftId, signal) { return apiRequest('/knowledge/' + enc(id) + '/drafts/' + enc(draftId), { signal: signal }); },
      updateDraft: function (id, draftId, payload) { return apiRequest('/knowledge/' + enc(id) + '/drafts/' + enc(draftId), { method: 'PUT', body: payload }); },
      approveDraft: function (id, draftId, payload) { return apiRequest('/knowledge/' + enc(id) + '/drafts/' + enc(draftId) + '/approve', { method: 'POST', body: payload || {} }); },
      rejectDraft: function (id, draftId) { return apiRequest('/knowledge/' + enc(id) + '/drafts/' + enc(draftId) + '/reject', { method: 'POST', body: {} }); },
      reopenDraft: function (id, draftId) { return apiRequest('/knowledge/' + enc(id) + '/drafts/' + enc(draftId) + '/reopen', { method: 'POST', body: {} }); },
      planJob: function (id, payload) { return apiRequest('/knowledge/' + enc(id) + '/jobs/plan', { method: 'POST', body: payload }); },
      startJob: function (id, payload) { return apiRequest('/knowledge/' + enc(id) + '/jobs', { method: 'POST', body: payload }); },
      jobs: function (id, limit) { return apiRequest('/knowledge/' + enc(id) + '/jobs' + qs({ limit: limit || 8 })); },
      job: function (id, jobId) { return apiRequest('/knowledge/' + enc(id) + '/jobs/' + enc(jobId)); },
      jobAction: function (id, jobId, action) {
        return apiRequest('/knowledge/' + enc(id) + '/jobs/' + enc(jobId) + '/' + enc(action), { method: 'POST', body: {} });
      }
    };

    function jobPayload(draft) {
      // 从 plan/表单状态构造 POST /jobs 的 body（只带服务端认识的字段）
      var payload = { task: draft.task };
      if (draft.sourceIds && draft.sourceIds.length) payload.sourceIds = draft.sourceIds;
      if (draft.fileIds && draft.fileIds.length) payload.fileIds = draft.fileIds;
      if (draft.instructions) payload.instructions = draft.instructions;
      if (draft.targetSlug) payload.targetSlug = draft.targetSlug;
      return payload;
    }

    /* =====================================================================
     * 图标（全部内联 SVG；currentColor 描边，不依赖图标库）
     * ===================================================================== */

    function Icon(props) {
      var name = props.name;
      var size = props.size || 16;
      var sw = props.strokeWidth || 1.7;
      var kids = null;
      switch (name) {
        case 'book':
          kids = [
            h('path', { key: 'a', d: 'M12 6.5C10.6 5.2 8.8 4.5 6.5 4.5H3v14h3.5c2.3 0 4.1.7 5.5 2 1.4-1.3 3.2-2 5.5-2H21v-14h-3.5c-2.3 0-4.1.7-5.5 2z' }),
            h('path', { key: 'b', d: 'M12 6.5v14' }),
            h('path', { key: 'c', d: 'M6.4 8.6h2.9M14.7 8.6h2.9', strokeWidth: 1.3, opacity: 0.7 })
          ];
          break;
        case 'sparkles':
        case 'sparkle':
          kids = [
            h('path', { key: 'a', d: 'M10.5 3.5l1.7 4.7 4.7 1.7-4.7 1.7-1.7 4.7-1.7-4.7-4.7-1.7 4.7-1.7z' }),
            h('path', { key: 'b', d: 'M18.4 14l.9 2.4 2.4.9-2.4.9-.9 2.4-.9-2.4-2.4-.9 2.4-.9z' })
          ];
          break;
        case 'search':
          kids = [h('circle', { key: 'a', cx: 11, cy: 11, r: 6.5 }), h('path', { key: 'b', d: 'M20.5 20.5l-4.4-4.4' })];
          break;
        case 'refresh':
          kids = [h('path', { key: 'a', d: 'M20.5 12a8.5 8.5 0 1 1-2.5-6' }), h('path', { key: 'b', d: 'M20.5 3.5v5h-5' })];
          break;
        case 'plus':
          kids = [h('path', { key: 'a', d: 'M12 5v14M5 12h14' })];
          break;
        case 'x':
          kids = [h('path', { key: 'a', d: 'M6 6l12 12M18 6L6 18' })];
          break;
        case 'check':
          kids = [h('path', { key: 'a', d: 'M4.5 12.5l5 5 10-11' })];
          break;
        case 'chevronDown':
          kids = [h('path', { key: 'a', d: 'M6 9.5l6 6 6-6' })];
          break;
        case 'chevronRight':
          kids = [h('path', { key: 'a', d: 'M9.5 6l6 6-6 6' })];
          break;
        case 'chevronLeft':
          kids = [h('path', { key: 'a', d: 'M14.5 6l-6 6 6 6' })];
          break;
        case 'arrowLeft':
          kids = [h('path', { key: 'a', d: 'M19 12H5' }), h('path', { key: 'b', d: 'M11 6l-6 6 6 6' })];
          break;
        case 'arrowRight':
          kids = [h('path', { key: 'a', d: 'M5 12h14' }), h('path', { key: 'b', d: 'M13 6l6 6-6 6' })];
          break;
        case 'arrowUp':
          kids = [h('path', { key: 'a', d: 'M12 19V5' }), h('path', { key: 'b', d: 'M6 11l6-6 6 6' })];
          break;
        case 'stop':
          kids = [h('rect', { key: 'a', x: 6, y: 6, width: 12, height: 12, rx: 2 })];
          break;
        case 'folder':
          kids = [h('path', { key: 'a', d: 'M3 6.5A1.5 1.5 0 0 1 4.5 5h4l2 2.5h9A1.5 1.5 0 0 1 21 9v9.5A1.5 1.5 0 0 1 19.5 20h-15A1.5 1.5 0 0 1 3 18.5z' })];
          break;
        case 'folderOpen':
          kids = [
            h('path', { key: 'a', d: 'M3 7.5A1.5 1.5 0 0 1 4.5 6h4l2 2.5h9A1.5 1.5 0 0 1 21 10v1.5' }),
            h('path', { key: 'b', d: 'M3 8.5v10A1.5 1.5 0 0 0 4.5 20h14l2.5-8H6.4a1.5 1.5 0 0 0-1.4 1z' })
          ];
          break;
        case 'folderPlus':
          kids = [
            h('path', { key: 'a', d: 'M3 6.5A1.5 1.5 0 0 1 4.5 5h4l2 2.5h9A1.5 1.5 0 0 1 21 9v9.5A1.5 1.5 0 0 1 19.5 20h-15A1.5 1.5 0 0 1 3 18.5z' }),
            h('path', { key: 'b', d: 'M12 11v6M9 14h6' })
          ];
          break;
        case 'file':
          kids = [
            h('path', { key: 'a', d: 'M13.5 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8.5z' }),
            h('path', { key: 'b', d: 'M13.5 3v5.5H19' })
          ];
          break;
        case 'fileText':
          kids = [
            h('path', { key: 'a', d: 'M13.5 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8.5z' }),
            h('path', { key: 'b', d: 'M13.5 3v5.5H19' }),
            h('path', { key: 'c', d: 'M8.5 12.5h7M8.5 16h7M8.5 9h2' })
          ];
          break;
        case 'inbox':
          kids = [
            h('path', { key: 'a', d: 'M3.5 13.5l2.6-7A2 2 0 0 1 8 5h8a2 2 0 0 1 1.9 1.5l2.6 7' }),
            h('path', { key: 'b', d: 'M3.5 13.5V18a2 2 0 0 0 2 2h13a2 2 0 0 0 2-2v-4.5h-5.2l-1.2 2.4H9.9l-1.2-2.4z' })
          ];
          break;
        case 'home':
          kids = [h('path', { key: 'a', d: 'M3.5 11L12 4l8.5 7' }), h('path', { key: 'b', d: 'M5.5 9.5V20h13V9.5' }), h('path', { key: 'c', d: 'M10 20v-5.5h4V20' })];
          break;
        case 'layers':
          kids = [
            h('path', { key: 'a', d: 'M12 3.5l9 4.6-9 4.6-9-4.6z' }),
            h('path', { key: 'b', d: 'M3 12l9 4.6 9-4.6' }),
            h('path', { key: 'c', d: 'M3 16.4l9 4.6 9-4.6' })
          ];
          break;
        case 'list':
          kids = [h('path', { key: 'a', d: 'M8 6.5h12M8 12h12M8 17.5h12' }), h('circle', { key: 'b', cx: 4.2, cy: 6.5, r: 1, fill: 'currentColor', stroke: 'none' }), h('circle', { key: 'c', cx: 4.2, cy: 12, r: 1, fill: 'currentColor', stroke: 'none' }), h('circle', { key: 'd', cx: 4.2, cy: 17.5, r: 1, fill: 'currentColor', stroke: 'none' })];
          break;
        case 'eye':
          kids = [h('path', { key: 'a', d: 'M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z' }), h('circle', { key: 'b', cx: 12, cy: 12, r: 3 })];
          break;
        case 'edit':
          kids = [h('path', { key: 'a', d: 'M4 20h4l10.5-10.5a2.1 2.1 0 0 0-3-3L5 17v3z' }), h('path', { key: 'b', d: 'M14 6.5l3 3' })];
          break;
        case 'clock':
          kids = [h('circle', { key: 'a', cx: 12, cy: 12, r: 8.5 }), h('path', { key: 'b', d: 'M12 7.5V12l3 2' })];
          break;
        case 'tag':
          kids = [h('path', { key: 'a', d: 'M3.5 11.5V4.5h7l9.5 9.5-7 7z' }), h('circle', { key: 'b', cx: 7.5, cy: 8.5, r: 1.2, fill: 'currentColor', stroke: 'none' })];
          break;
        case 'link':
          kids = [h('path', { key: 'a', d: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1.5 1.5' }), h('path', { key: 'b', d: 'M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1.5-1.5' })];
          break;
        case 'externalLink':
          kids = [h('path', { key: 'a', d: 'M13 5h6v6' }), h('path', { key: 'b', d: 'M19 5l-8.5 8.5' }), h('path', { key: 'c', d: 'M18 14.5V18a1.5 1.5 0 0 1-1.5 1.5H6A1.5 1.5 0 0 1 4.5 18V7.5A1.5 1.5 0 0 1 6 6h3.5' })];
          break;
        case 'trash':
          kids = [h('path', { key: 'a', d: 'M4.5 7h15M9.5 7V4.8h5V7M6.5 7l.8 12a1.5 1.5 0 0 0 1.5 1.4h6.4a1.5 1.5 0 0 0 1.5-1.4l.8-12' }), h('path', { key: 'b', d: 'M10 11v5.5M14 11v5.5' })];
          break;
        case 'settings':
          kids = [
            h('path', { key: 'a', d: 'M4 7h9M17 7h3M4 17h3M11 17h9M4 12h5M13 12h7' }),
            h('circle', { key: 'b', cx: 15, cy: 7, r: 2 }),
            h('circle', { key: 'c', cx: 9, cy: 17, r: 2 }),
            h('circle', { key: 'd', cx: 11, cy: 12, r: 2 })
          ];
          break;
        case 'play':
          kids = [h('path', { key: 'a', d: 'M8 5.5l11 6.5-11 6.5z' })];
          break;
        case 'pause':
          kids = [h('rect', { key: 'a', x: 6.5, y: 5, width: 3.5, height: 14, rx: 1 }), h('rect', { key: 'b', x: 14, y: 5, width: 3.5, height: 14, rx: 1 })];
          break;
        case 'alertTriangle':
          kids = [h('path', { key: 'a', d: 'M12 3.8l9.2 15.8H2.8z' }), h('path', { key: 'b', d: 'M12 9.5v4.5' }), h('circle', { key: 'c', cx: 12, cy: 16.8, r: 0.9, fill: 'currentColor', stroke: 'none' })];
          break;
        case 'alertCircle':
          kids = [h('circle', { key: 'a', cx: 12, cy: 12, r: 8.5 }), h('path', { key: 'b', d: 'M12 7.5v5' }), h('circle', { key: 'c', cx: 12, cy: 16, r: 0.9, fill: 'currentColor', stroke: 'none' })];
          break;
        case 'info':
          kids = [h('circle', { key: 'a', cx: 12, cy: 12, r: 8.5 }), h('path', { key: 'b', d: 'M12 11v5' }), h('circle', { key: 'c', cx: 12, cy: 7.8, r: 0.9, fill: 'currentColor', stroke: 'none' })];
          break;
        case 'checkCircle':
          kids = [h('circle', { key: 'a', cx: 12, cy: 12, r: 8.5 }), h('path', { key: 'b', d: 'M8 12.3l2.8 2.8L16.2 9' })];
          break;
        case 'history':
          kids = [h('path', { key: 'a', d: 'M3.5 12a8.5 8.5 0 1 0 2.6-6.1' }), h('path', { key: 'b', d: 'M3.5 4v4.5H8' }), h('path', { key: 'c', d: 'M12 8v4.3l3 1.8' })];
          break;
        case 'shield':
          kids = [h('path', { key: 'a', d: 'M12 3l7.5 3v5.5c0 4.4-3 8-7.5 9.5-4.5-1.5-7.5-5.1-7.5-9.5V6z' }), h('path', { key: 'b', d: 'M8.8 12l2.3 2.3 4.2-4.6' })];
          break;
        case 'zap':
          kids = [h('path', { key: 'a', d: 'M13 2.5L4.5 13.5H11L10 21.5l8.5-11H12z' })];
          break;
        case 'cpu':
          kids = [h('rect', { key: 'a', x: 6.5, y: 6.5, width: 11, height: 11, rx: 2 }), h('rect', { key: 'b', x: 9.8, y: 9.8, width: 4.4, height: 4.4, rx: 0.8 }), h('path', { key: 'c', d: 'M9 3v3.5M15 3v3.5M9 17.5V21M15 17.5V21M3 9h3.5M3 15h3.5M17.5 9H21M17.5 15H21' })];
          break;
        case 'upload':
          kids = [h('path', { key: 'a', d: 'M12 16V4' }), h('path', { key: 'b', d: 'M7 9l5-5 5 5' }), h('path', { key: 'c', d: 'M4.5 16v2.5A1.5 1.5 0 0 0 6 20h12a1.5 1.5 0 0 0 1.5-1.5V16' })];
          break;
        case 'grid':
          kids = [h('rect', { key: 'a', x: 4, y: 4, width: 7, height: 7, rx: 1.5 }), h('rect', { key: 'b', x: 13, y: 4, width: 7, height: 7, rx: 1.5 }), h('rect', { key: 'c', x: 4, y: 13, width: 7, height: 7, rx: 1.5 }), h('rect', { key: 'd', x: 13, y: 13, width: 7, height: 7, rx: 1.5 })];
          break;
        case 'lock':
          kids = [h('rect', { key: 'a', x: 5, y: 10.5, width: 14, height: 10, rx: 2 }), h('path', { key: 'b', d: 'M8 10.5V7.5a4 4 0 0 1 8 0v3' })];
          break;
        case 'route':
          kids = [h('circle', { key: 'a', cx: 6, cy: 6, r: 2.2 }), h('circle', { key: 'b', cx: 18, cy: 18, r: 2.2 }), h('path', { key: 'c', d: 'M8 6h6a4 4 0 0 1 0 8h-4a4 4 0 0 0 0 8h3.5' })];
          break;
        case 'more':
          kids = [h('circle', { key: 'a', cx: 5, cy: 12, r: 1.4, fill: 'currentColor', stroke: 'none' }), h('circle', { key: 'b', cx: 12, cy: 12, r: 1.4, fill: 'currentColor', stroke: 'none' }), h('circle', { key: 'c', cx: 19, cy: 12, r: 1.4, fill: 'currentColor', stroke: 'none' })];
          break;
        case 'quote':
          kids = [h('path', { key: 'a', d: 'M9.5 6.5C6.5 8 5 10.3 5 13.5V18h5v-5H7.6c.1-1.6.8-2.8 2.4-3.8zM19 6.5c-3 1.5-4.5 3.8-4.5 7V18h5v-5h-2.4c.1-1.6.8-2.8 2.4-3.8z' })];
          break;
        case 'undo':
          kids = [h('path', { key: 'a', d: 'M9 5L4 10l5 5' }), h('path', { key: 'b', d: 'M4 10h9.5a5.5 5.5 0 0 1 0 11H10' })];
          break;
        case 'copy':
          kids = [h('rect', { key: 'a', x: 8.5, y: 8.5, width: 11, height: 11, rx: 2 }), h('path', { key: 'b', d: 'M15.5 5.5A3 3 0 0 0 13 4H6a2 2 0 0 0-2 2v7a3 3 0 0 0 1.5 2.6' })];
          break;
        default:
          kids = [h('circle', { key: 'a', cx: 12, cy: 12, r: 8 })];
      }
      return h('svg', {
        className: cn('zwby-ico', props.className),
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
        strokeWidth: sw, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': 'true', focusable: 'false'
      }, kids);
    }

    /* 侧栏入口图标与主区域品牌图标共用：书本 + 知识节点 */
    function KbIcon(props) {
      var size = (props && props.size) || 20;
      return h('svg', {
        className: 'zwby-ico zwby-kbicon', width: size, height: size, viewBox: '0 0 24 24',
        fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': 'true', focusable: 'false'
      }, [
        h('path', { key: 'a', d: 'M12 6.6C10.5 5.3 8.7 4.6 6.4 4.6H3v13.8h3.4c2.3 0 4.1.7 5.6 2 1.5-1.3 3.3-2 5.6-2H21V4.6h-3.4c-2.3 0-4.1.7-5.6 2z' }),
        h('path', { key: 'b', d: 'M12 6.6v13.8' }),
        h('path', { key: 'c', d: 'M6.3 8.8h2.9M14.8 8.8h2.9', strokeWidth: 1.25, opacity: 0.65 }),
        h('circle', { key: 'd', cx: 17.4, cy: 16.9, r: 1.35, fill: 'currentColor', stroke: 'none' }),
        h('path', { key: 'e', d: 'M17.4 15.5v-2.2', strokeWidth: 1.2, opacity: 0.7 })
      ]);
    }

    /* =====================================================================
     * 主题样式（内嵌，仅注入一次；作用域 .zwby-*，只用宿主主题变量）
     * ===================================================================== */

    var CSS = `
.zwby-app {
  --zwby-brand: var(--dsw-alias-brand-primary, Highlight);
  --zwby-on-brand: var(--dsw-alias-label-on-brand, Canvas);
  --zwby-bg: var(--dsw-alias-bg-base, Canvas);
  --zwby-layer1: var(--dsw-alias-bg-layer-1, transparent);
  --zwby-layer2: var(--dsw-alias-bg-layer-2, transparent);
  --zwby-layer3: var(--dsw-alias-bg-layer-3, transparent);
  --zwby-text: var(--dsw-alias-label-primary, CanvasText);
  --zwby-text2: var(--dsw-alias-label-secondary, currentColor);
  --zwby-text3: var(--dsw-alias-label-tertiary, currentColor);
  --zwby-text4: var(--dsw-alias-label-dimmed, currentColor);
  --zwby-border: var(--dsw-alias-border-l1, color-mix(in srgb, CanvasText 12%, transparent));
  --zwby-border2: var(--dsw-alias-border-l2, color-mix(in srgb, CanvasText 20%, transparent));
  --zwby-hover: var(--dsw-alias-interactive-bg-hover, color-mix(in srgb, CanvasText 6%, transparent));
  --zwby-hover2: var(--dsw-alias-interactive-bg-hover2, color-mix(in srgb, CanvasText 10%, transparent));
  --zwby-active: var(--dsw-alias-interactive-bg-active, color-mix(in srgb, CanvasText 8%, transparent));
  --zwby-brand-soft: var(--dsw-alias-brand-primary-soft, color-mix(in srgb, var(--zwby-brand) 12%, transparent));
  --zwby-brand-soft2: var(--dsw-alias-brand-primary-soft2, color-mix(in srgb, var(--zwby-brand) 20%, transparent));
  --zwby-brand-text: var(--dsw-alias-brand-text, var(--zwby-brand));
  --zwby-success: var(--dsw-alias-state-success-primary, currentColor);
  --zwby-warn: var(--dsw-alias-state-warn-primary, currentColor);
  --zwby-error: var(--dsw-alias-state-error-primary, currentColor);
  --zwby-brand-border: color-mix(in srgb, var(--zwby-brand) 38%, transparent);
  --zwby-success-soft: color-mix(in srgb, var(--zwby-success) 13%, transparent);
  --zwby-warn-soft: color-mix(in srgb, var(--zwby-warn) 14%, transparent);
  --zwby-error-soft: color-mix(in srgb, var(--zwby-error) 12%, transparent);
  --zwby-radius: 14px;
  --zwby-radius-sm: 10px;
  --zwby-mono: var(--dsw-font-family-code, ui-monospace, "Cascadia Code", Consolas, "SFMono-Regular", Menlo, monospace);
  --zwby-serif: var(--dsw-font-family-serif, "Noto Serif SC", "Songti SC", "STSong", Georgia, serif);
  --zwby-shadow: 0 18px 50px -18px color-mix(in srgb, CanvasText 28%, transparent), 0 2px 8px color-mix(in srgb, CanvasText 10%, transparent);
  position: relative;
  isolation: isolate;
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  overflow: hidden;
  font-family: var(--dsw-font-family, inherit);
  font-size: 14px;
  line-height: 1.55;
  color: var(--zwby-text);
  background:
    radial-gradient(1200px 520px at 8% -10%, color-mix(in srgb, var(--zwby-brand) 9%, transparent), transparent 70%),
    radial-gradient(900px 460px at 100% 0%, color-mix(in srgb, var(--zwby-brand) 6%, transparent), transparent 72%),
    var(--zwby-bg);
}
.zwby-app, .zwby-app *, .zwby-app *::before, .zwby-app *::after { box-sizing: border-box; }
.zwby-app h1, .zwby-app h2, .zwby-app h3, .zwby-app h4, .zwby-app p, .zwby-app figure, .zwby-app blockquote { margin: 0; }
.zwby-app button { font: inherit; color: inherit; background: none; border: 0; padding: 0; margin: 0; cursor: pointer; text-align: inherit; -webkit-appearance: none; appearance: none; }
.zwby-app button:disabled { cursor: not-allowed; }
.zwby-app input, .zwby-app textarea, .zwby-app select { font: inherit; color: inherit; }
.zwby-app a { color: var(--zwby-brand-text); }
.zwby-app svg { flex: none; }
.zwby-app :focus-visible { outline: 2px solid var(--zwby-brand); outline-offset: 2px; }
.zwby-app ::selection { background: color-mix(in srgb, var(--zwby-brand) 30%, transparent); }
.zwby-ico { display: inline-block; vertical-align: -0.16em; }
.zwby-mono { font-family: var(--zwby-mono); font-size: 0.92em; }
.zwby-serif { font-family: var(--zwby-serif); }
.zwby-num { font-variant-numeric: tabular-nums; font-feature-settings: "tnum"; }
.zwby-muted { color: var(--zwby-text2); }
.zwby-dim { color: var(--zwby-text3); }
.zwby-strong { font-weight: 600; }
.zwby-caption { font-size: 12px; color: var(--zwby-text3); line-height: 1.5; }
.zwby-eyebrow { font-size: 11.5px; letter-spacing: 0.14em; text-transform: uppercase; font-weight: 600; color: var(--zwby-text3); }
.zwby-spacer { flex: 1 1 auto; }
.zwby-nowrap { white-space: nowrap; }
.zwby-break { overflow-wrap: anywhere; word-break: break-word; }
.zwby-sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }

.zwby-app ::-webkit-scrollbar { width: 10px; height: 10px; }
.zwby-app ::-webkit-scrollbar-thumb { background: var(--dsw-alias-scrollbar-bg, color-mix(in srgb, currentColor 18%, transparent)); border-radius: 8px; border: 2px solid transparent; background-clip: padding-box; }
.zwby-app ::-webkit-scrollbar-thumb:hover { background: var(--dsw-alias-scrollbar-bg-hover, color-mix(in srgb, currentColor 30%, transparent)); background-clip: padding-box; border: 2px solid transparent; }
.zwby-app ::-webkit-scrollbar-track { background: transparent; }

/* ------------------------------- 顶部栏 ------------------------------- */
.zwby-topbar { position: relative; z-index: 30; flex: none; border-bottom: 1px solid var(--zwby-border); background: color-mix(in srgb, var(--zwby-layer1) 88%, transparent); backdrop-filter: blur(16px) saturate(1.15); }
.zwby-topbar-inner { max-width: 1280px; margin: 0 auto; padding: 9px 24px; display: flex; align-items: center; gap: 12px; min-height: 58px; }
.zwby-brand { display: inline-flex; align-items: center; gap: 9px; border-radius: 12px; padding: 4px 8px 4px 4px; flex: none; transition: background 0.15s ease; }
.zwby-brand:hover { background: var(--zwby-hover); }
.zwby-brand-mark { width: 34px; height: 34px; border-radius: 10px; display: grid; place-items: center; color: var(--zwby-on-brand); background: linear-gradient(145deg, var(--zwby-brand), color-mix(in srgb, var(--zwby-brand) 68%, Canvas)); box-shadow: 0 5px 14px -6px color-mix(in srgb, var(--zwby-brand) 70%, transparent), inset 0 1px 0 color-mix(in srgb, Canvas 26%, transparent); }
.zwby-brand-text { display: flex; flex-direction: column; line-height: 1.15; }
.zwby-brand-text strong { font-family: var(--zwby-serif); font-size: 17px; font-weight: 700; letter-spacing: 0.06em; }
.zwby-brand-sub { font-size: 10.5px; color: var(--zwby-text3); letter-spacing: 0.08em; margin-top: 2px; max-width: 120px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.zwby-kbswitch { position: relative; flex: none; }
.zwby-kbswitch-btn { display: inline-flex; align-items: center; gap: 6px; height: 34px; padding: 0 9px 0 12px; border-radius: 10px; border: 1px solid var(--zwby-border); background: var(--zwby-layer2); font-size: 13px; font-weight: 500; max-width: 190px; transition: border-color 0.15s ease, background 0.15s ease; }
.zwby-kbswitch-btn:hover { border-color: var(--zwby-border2); background: var(--zwby-hover); }
.zwby-kbswitch-btn > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.zwby-kbswitch-btn .zwby-ico { color: var(--zwby-text3); margin-left: 1px; }
.zwby-kbswitch-menu { position: absolute; top: calc(100% + 6px); left: 0; min-width: 250px; max-width: 320px; padding: 6px; border-radius: 14px; border: 1px solid var(--zwby-border2); background: var(--zwby-layer1); box-shadow: var(--zwby-shadow); z-index: 50; animation: zwby-pop 0.14s ease; }
.zwby-kbswitch-head { padding: 5px 9px 6px; font-size: 11px; letter-spacing: 0.1em; color: var(--zwby-text3); }
.zwby-kbswitch-item { width: 100%; display: flex; align-items: center; gap: 8px; padding: 8px 9px; border-radius: 9px; font-size: 13px; text-align: left; }
.zwby-kbswitch-item:hover { background: var(--zwby-hover); }
.zwby-kbswitch-item.is-active { background: var(--zwby-brand-soft); color: var(--zwby-brand-text); font-weight: 600; }
.zwby-kbswitch-item__body { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.zwby-kbswitch-item__body small { font-size: 11px; color: var(--zwby-text3); font-weight: 400; margin-top: 1px; }
.zwby-kbswitch-sep { height: 1px; background: var(--zwby-border); margin: 5px 6px; }
.zwby-kbswitch-new { width: 100%; display: flex; align-items: center; gap: 8px; padding: 8px 9px; border-radius: 9px; font-size: 13px; color: var(--zwby-brand-text); font-weight: 500; }
.zwby-kbswitch-new:hover { background: var(--zwby-brand-soft); }
.zwby-nav { display: flex; align-items: center; gap: 2px; margin-left: 4px; padding: 3px; border-radius: 12px; background: color-mix(in srgb, var(--zwby-hover) 70%, transparent); flex: 0 1 auto; min-width: 0; overflow: hidden; }
.zwby-nav-btn { position: relative; display: inline-flex; align-items: center; gap: 5px; height: 30px; padding: 0 10px; border-radius: 9px; font-size: 13px; color: var(--zwby-text2); white-space: nowrap; transition: background 0.15s ease, color 0.15s ease; }
.zwby-nav-btn:hover { color: var(--zwby-text); background: color-mix(in srgb, var(--zwby-layer1) 55%, transparent); }
.zwby-nav-btn.is-active { color: var(--zwby-text); background: var(--zwby-layer1); font-weight: 600; box-shadow: 0 1px 3px color-mix(in srgb, CanvasText 10%, transparent), 0 0 0 1px color-mix(in srgb, CanvasText 6%, transparent); }
.zwby-nav-btn .zwby-ico { color: var(--zwby-text3); }
.zwby-nav-btn.is-active .zwby-ico { color: var(--zwby-brand-text); }
.zwby-nav-count { display: inline-flex; align-items: center; justify-content: center; min-width: 18px; height: 18px; padding: 0 5px; border-radius: 9px; font-size: 10.5px; font-weight: 600; background: var(--zwby-brand); color: var(--zwby-on-brand); font-variant-numeric: tabular-nums; }
.zwby-nav-count--muted { background: var(--zwby-hover2); color: var(--zwby-text2); }
.zwby-run-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--zwby-warn); box-shadow: 0 0 0 3px color-mix(in srgb, var(--zwby-warn) 22%, transparent); animation: zwby-pulse 1.6s ease-in-out infinite; flex: none; }
.zwby-mobilenav { display: none; height: 34px; border-radius: 10px; border: 1px solid var(--zwby-border); background: var(--zwby-layer2); padding: 0 8px; font-size: 13px; max-width: 130px; flex: 0 1 auto; }
.zwby-top-actions { margin-left: auto; display: flex; align-items: center; gap: 6px; flex: none; }
.zwby-top-search { position: relative; width: 216px; flex: 0 1 216px; }
.zwby-top-search__icon { position: absolute; left: 10px; top: 50%; transform: translateY(-50%); color: var(--zwby-text3); pointer-events: none; }
.zwby-top-search input { width: 100%; height: 34px; padding: 0 10px 0 32px; border-radius: 10px; border: 1px solid var(--zwby-border); background: var(--zwby-layer2); font-size: 13px; outline: none; transition: border-color 0.15s ease, box-shadow 0.15s ease; }
.zwby-top-search input::placeholder { color: var(--zwby-text4); }
.zwby-top-search input:focus { border-color: var(--zwby-brand-border); box-shadow: 0 0 0 3px color-mix(in srgb, var(--zwby-brand) 14%, transparent); }
.zwby-top-searchbtn { display: none !important; }
.zwby-top-ai { height: 34px; padding: 0 12px; border-radius: 10px; }
.zwby-run-chip { display: inline-flex; align-items: center; gap: 6px; height: 30px; padding: 0 10px; border-radius: 9px; font-size: 12px; background: var(--zwby-warn-soft); color: var(--zwby-warn); border: 1px solid color-mix(in srgb, var(--zwby-warn) 30%, transparent); white-space: nowrap; }
.zwby-run-chip:hover { background: color-mix(in srgb, var(--zwby-warn) 20%, transparent); }

/* ------------------------------- 按钮 ------------------------------- */
.zwby-btn { display: inline-flex; align-items: center; justify-content: center; gap: 6px; height: 36px; padding: 0 14px; border-radius: 10px; border: 1px solid transparent; font-size: 13px; font-weight: 500; white-space: nowrap; transition: background 0.15s ease, border-color 0.15s ease, color 0.15s ease, box-shadow 0.15s ease, transform 0.08s ease; user-select: none; }
.zwby-btn:active:not(:disabled) { transform: translateY(0.5px); }
.zwby-btn:disabled { opacity: 0.48; }
.zwby-btn--primary { background: var(--zwby-brand); color: var(--zwby-on-brand); box-shadow: 0 6px 16px -8px color-mix(in srgb, var(--zwby-brand) 75%, transparent), inset 0 1px 0 color-mix(in srgb, Canvas 22%, transparent); }
.zwby-btn--primary:hover:not(:disabled) { background: color-mix(in srgb, var(--zwby-brand) 88%, CanvasText); }
.zwby-btn--outline { border-color: var(--zwby-border2); background: var(--zwby-layer1); color: var(--zwby-text); }
.zwby-btn--outline:hover:not(:disabled) { background: var(--zwby-hover); border-color: color-mix(in srgb, CanvasText 26%, transparent); }
.zwby-btn--ghost { color: var(--zwby-text2); }
.zwby-btn--ghost:hover:not(:disabled) { background: var(--zwby-hover); color: var(--zwby-text); }
.zwby-btn--soft { background: var(--zwby-brand-soft); color: var(--zwby-brand-text); }
.zwby-btn--soft:hover:not(:disabled) { background: var(--zwby-brand-soft2); }
.zwby-btn--danger { background: var(--zwby-error); color: var(--dsw-alias-label-on-brand, Canvas); }
.zwby-btn--danger:hover:not(:disabled) { background: color-mix(in srgb, var(--zwby-error) 86%, CanvasText); }
.zwby-btn--danger-outline { border-color: color-mix(in srgb, var(--zwby-error) 38%, transparent); color: var(--zwby-error); background: transparent; }
.zwby-btn--danger-outline:hover:not(:disabled) { background: var(--zwby-error-soft); }
.zwby-btn--link { height: auto; padding: 2px 2px; color: var(--zwby-brand-text); font-weight: 500; border-radius: 6px; }
.zwby-btn--link:hover:not(:disabled) { text-decoration: underline; text-underline-offset: 3px; }
.zwby-btn--sm { height: 30px; padding: 0 10px; font-size: 12.5px; border-radius: 9px; gap: 5px; }
.zwby-btn--lg { height: 42px; padding: 0 20px; font-size: 14px; border-radius: 12px; }
.zwby-btn--block { width: 100%; }
.zwby-btn--icon { width: 36px; padding: 0; }
.zwby-iconbtn { display: inline-flex; align-items: center; justify-content: center; width: 32px; height: 32px; border-radius: 9px; color: var(--zwby-text2); transition: background 0.15s ease, color 0.15s ease; flex: none; }
.zwby-iconbtn:hover:not(:disabled) { background: var(--zwby-hover); color: var(--zwby-text); }
.zwby-iconbtn:disabled { opacity: 0.42; }
.zwby-iconbtn--sm { width: 26px; height: 26px; border-radius: 7px; }
.zwby-iconbtn--danger:hover:not(:disabled) { background: var(--zwby-error-soft); color: var(--zwby-error); }
.zwby-spinner { display: inline-block; width: 14px; height: 14px; border-radius: 50%; border: 2px solid color-mix(in srgb, currentColor 26%, transparent); border-top-color: currentColor; animation: zwby-spin 0.7s linear infinite; flex: none; }
.zwby-spinner--lg { width: 22px; height: 22px; border-width: 2.5px; }
.zwby-linking { color: var(--zwby-brand-text); font-weight: 500; text-decoration: none; border-bottom: 1px dashed color-mix(in srgb, var(--zwby-brand) 45%, transparent); cursor: pointer; }

/* ------------------------------- 徽章 / 标签 ------------------------------- */
.zwby-badge { display: inline-flex; align-items: center; gap: 4px; height: 22px; padding: 0 8px; border-radius: 999px; font-size: 11.5px; font-weight: 500; white-space: nowrap; line-height: 1; border: 1px solid transparent; }
.zwby-badge .zwby-ico { vertical-align: 0; }
.zwby-badge--neutral { background: var(--zwby-hover); color: var(--zwby-text2); border-color: var(--zwby-border); }
.zwby-badge--info { background: var(--zwby-brand-soft); color: var(--zwby-brand-text); border-color: color-mix(in srgb, var(--zwby-brand) 22%, transparent); }
.zwby-badge--success { background: var(--zwby-success-soft); color: var(--zwby-success); border-color: color-mix(in srgb, var(--zwby-success) 24%, transparent); }
.zwby-badge--warn { background: var(--zwby-warn-soft); color: var(--zwby-warn); border-color: color-mix(in srgb, var(--zwby-warn) 26%, transparent); }
.zwby-badge--danger { background: var(--zwby-error-soft); color: var(--zwby-error); border-color: color-mix(in srgb, var(--zwby-error) 24%, transparent); }
.zwby-tags { display: flex; flex-wrap: wrap; gap: 5px; align-items: center; }
.zwby-tag { display: inline-flex; align-items: center; gap: 3px; height: 22px; padding: 0 8px; border-radius: 6px; font-size: 11.5px; color: var(--zwby-text2); background: color-mix(in srgb, var(--zwby-hover) 80%, transparent); border: 1px solid var(--zwby-border); white-space: nowrap; }
.zwby-tag--brand { color: var(--zwby-brand-text); background: var(--zwby-brand-soft); border-color: color-mix(in srgb, var(--zwby-brand) 20%, transparent); }
.zwby-tag--button { cursor: pointer; }
.zwby-tag--button:hover { border-color: var(--zwby-brand-border); color: var(--zwby-brand-text); }
.zwby-kbd { display: inline-flex; align-items: center; height: 20px; padding: 0 6px; border-radius: 5px; border: 1px solid var(--zwby-border2); background: var(--zwby-layer2); font-family: var(--zwby-mono); font-size: 10.5px; color: var(--zwby-text3); }
.zwby-mark { background: color-mix(in srgb, var(--zwby-warn) 30%, transparent); color: inherit; border-radius: 3px; padding: 0 1px; box-shadow: 0 0 0 1px color-mix(in srgb, var(--zwby-warn) 22%, transparent); }
.zwby-chip { display: inline-flex; align-items: center; gap: 5px; height: 28px; padding: 0 10px; border-radius: 8px; border: 1px solid var(--zwby-border); background: var(--zwby-layer1); font-size: 12px; color: var(--zwby-text2); white-space: nowrap; }
button.zwby-chip:hover { border-color: var(--zwby-border2); color: var(--zwby-text); background: var(--zwby-hover); }
.zwby-chip.is-on { background: var(--zwby-brand-soft); border-color: color-mix(in srgb, var(--zwby-brand) 38%, transparent); color: var(--zwby-brand-text); font-weight: 500; }
.zwby-chip__count { font-size: 10.5px; color: var(--zwby-text3); font-variant-numeric: tabular-nums; }
.zwby-chip__x { display: inline-flex; width: 15px; height: 15px; border-radius: 50%; align-items: center; justify-content: center; background: color-mix(in srgb, currentColor 14%, transparent); }
.zwby-chip__x:hover { background: color-mix(in srgb, currentColor 26%, transparent); }
.zwby-chip--add { border-style: dashed; color: var(--zwby-brand-text); }
.zwby-sourcechip { display: inline-flex; align-items: center; gap: 6px; height: 30px; max-width: 100%; padding: 0 10px; border-radius: 8px; border: 1px solid var(--zwby-border); background: var(--zwby-layer1); font-size: 12px; color: var(--zwby-text2); }
.zwby-sourcechip:hover { background: var(--zwby-hover); color: var(--zwby-text); }
.zwby-sourcechip.is-on { background: var(--zwby-brand-soft); border-color: color-mix(in srgb, var(--zwby-brand) 38%, transparent); color: var(--zwby-brand-text); font-weight: 500; }
.zwby-sourcechip__name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 190px; }
.zwby-sourcechip__meta { font-size: 10.5px; color: var(--zwby-text3); font-weight: 400; }
.zwby-sourcechip__box { width: 14px; height: 14px; border-radius: 4px; border: 1.5px solid color-mix(in srgb, currentColor 45%, transparent); display: inline-flex; align-items: center; justify-content: center; flex: none; }
.zwby-sourcechip.is-on .zwby-sourcechip__box { background: var(--zwby-brand); border-color: var(--zwby-brand); color: var(--zwby-on-brand); }

/* ------------------------------- 表单 ------------------------------- */
.zwby-field { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.zwby-field + .zwby-field { margin-top: 0; }
.zwby-label { font-size: 12.5px; font-weight: 600; color: var(--zwby-text); display: flex; align-items: center; gap: 6px; }
.zwby-label small { font-weight: 400; color: var(--zwby-text3); font-size: 11.5px; }
.zwby-hint { font-size: 11.5px; color: var(--zwby-text3); line-height: 1.5; }
.zwby-req { color: var(--zwby-error); font-weight: 400; }
.zwby-input, .zwby-textarea, .zwby-select { width: 100%; border-radius: 9px; border: 1px solid var(--zwby-border2); background: var(--zwby-layer1); color: var(--zwby-text); font-size: 13px; outline: none; transition: border-color 0.15s ease, box-shadow 0.15s ease, background 0.15s ease; }
.zwby-input { height: 36px; padding: 0 11px; }
.zwby-textarea { padding: 9px 11px; line-height: 1.6; resize: vertical; min-height: 78px; display: block; }
.zwby-select { height: 36px; padding: 0 30px 0 10px; cursor: pointer; -webkit-appearance: none; appearance: none; background-image: linear-gradient(45deg, transparent 50%, currentColor 50%), linear-gradient(135deg, currentColor 50%, transparent 50%); background-position: calc(100% - 15px) 50%, calc(100% - 10px) 50%; background-size: 5px 5px, 5px 5px; background-repeat: no-repeat; padding-right: 30px; }
.zwby-select option { background: var(--dsw-alias-bg-layer-1, Canvas); color: var(--dsw-alias-label-primary, CanvasText); }
.zwby-input::placeholder, .zwby-textarea::placeholder { color: var(--zwby-text4); }
.zwby-input:hover, .zwby-textarea:hover, .zwby-select:hover { border-color: color-mix(in srgb, CanvasText 26%, transparent); }
.zwby-input:focus, .zwby-textarea:focus, .zwby-select:focus { border-color: var(--zwby-brand-border); box-shadow: 0 0 0 3px color-mix(in srgb, var(--zwby-brand) 13%, transparent); background: var(--zwby-layer1); }
.zwby-input:disabled, .zwby-textarea:disabled, .zwby-select:disabled { opacity: 0.55; cursor: not-allowed; background: var(--zwby-hover); }
.zwby-input--mono { font-family: var(--zwby-mono); font-size: 12.5px; }
.zwby-input--sm { height: 30px; font-size: 12.5px; padding: 0 8px; border-radius: 8px; }
.zwby-textarea--mono { font-family: var(--zwby-mono); font-size: 12.5px; line-height: 1.7; }
.zwby-textarea--editor { min-height: 420px; font-family: var(--zwby-mono); font-size: 13px; line-height: 1.75; resize: vertical; white-space: pre-wrap; }
.zwby-form-row { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
.zwby-form-stack { display: flex; flex-direction: column; gap: 14px; }
.zwby-form-actions { display: flex; align-items: center; justify-content: flex-end; gap: 8px; flex-wrap: wrap; }
.zwby-error-text { display: flex; align-items: flex-start; gap: 6px; font-size: 12.5px; color: var(--zwby-error); line-height: 1.5; }
.zwby-switch { display: inline-flex; align-items: center; gap: 9px; cursor: pointer; font-size: 13px; border-radius: 8px; padding: 2px; }
.zwby-switch:disabled { opacity: 0.55; cursor: not-allowed; }
.zwby-switch__track { position: relative; width: 36px; height: 21px; border-radius: 999px; background: color-mix(in srgb, CanvasText 18%, transparent); transition: background 0.16s ease; flex: none; }
.zwby-switch__thumb { position: absolute; top: 2.5px; left: 2.5px; width: 16px; height: 16px; border-radius: 50%; background: var(--dsw-alias-bg-layer-1, Canvas); box-shadow: 0 1px 3px color-mix(in srgb, CanvasText 30%, transparent); transition: transform 0.16s ease; }
.zwby-switch[aria-checked="true"] .zwby-switch__track { background: var(--zwby-brand); }
.zwby-switch[aria-checked="true"] .zwby-switch__thumb { transform: translateX(15px); }
.zwby-checkrow { display: flex; align-items: flex-start; gap: 9px; cursor: pointer; font-size: 13px; line-height: 1.4; padding: 2px 0; }
.zwby-checkrow input[type="checkbox"] { width: 15px; height: 15px; margin: 1px 0 0; accent-color: var(--zwby-brand); flex: none; cursor: pointer; }
.zwby-inline-check { display: inline-flex; align-items: center; gap: 5px; font-size: 12px; color: var(--zwby-text2); }
.zwby-inline-check input { accent-color: var(--zwby-brand); width: 14px; height: 14px; margin: 0; }
.zwby-radio-cards { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
.zwby-radio-card { position: relative; display: flex; gap: 9px; align-items: flex-start; padding: 11px 12px; border-radius: 11px; border: 1px solid var(--zwby-border2); background: var(--zwby-layer1); cursor: pointer; transition: border-color 0.15s ease, background 0.15s ease; }
.zwby-radio-card:hover { background: var(--zwby-hover); }
.zwby-radio-card.is-on { border-color: var(--zwby-brand-border); background: var(--zwby-brand-soft); box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--zwby-brand) 22%, transparent); }
.zwby-radio-card input { margin: 3px 0 0; accent-color: var(--zwby-brand); flex: none; }
.zwby-radio-card__title { font-size: 13px; font-weight: 600; display: flex; align-items: center; gap: 5px; }
.zwby-radio-card__desc { font-size: 11.5px; color: var(--zwby-text3); margin-top: 2px; line-height: 1.5; }

/* ------------------------------- 卡片 / 区块 / 页头 ------------------------------- */
.zwby-card { border: 1px solid var(--zwby-border); border-radius: var(--zwby-radius); background: color-mix(in srgb, var(--zwby-layer1) 92%, transparent); }
.zwby-card--pad { padding: 18px 20px; }
.zwby-card--hover { transition: border-color 0.15s ease, background 0.15s ease, transform 0.15s ease, box-shadow 0.15s ease; }
.zwby-card--hover:hover { border-color: color-mix(in srgb, var(--zwby-brand) 26%, var(--zwby-border2)); background: color-mix(in srgb, var(--zwby-layer1) 96%, var(--zwby-brand) 4%); }
.zwby-card-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; margin-bottom: 12px; }
.zwby-card-title { font-size: 14px; font-weight: 600; letter-spacing: 0.01em; display: flex; align-items: center; gap: 7px; }
.zwby-card-title .zwby-ico { color: var(--zwby-brand-text); }
.zwby-card-sub { font-size: 12px; color: var(--zwby-text3); margin-top: 3px; line-height: 1.5; }
.zwby-section { margin-bottom: 22px; }
.zwby-section-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 11px; }
.zwby-section-title { font-size: 14px; font-weight: 600; display: flex; align-items: center; gap: 7px; }
.zwby-section-title .zwby-ico { color: var(--zwby-text3); }
.zwby-section-desc { font-size: 12px; color: var(--zwby-text3); }
.zwby-pagehead { display: flex; align-items: flex-start; justify-content: space-between; gap: 18px; flex-wrap: wrap; margin-bottom: 20px; }
.zwby-pagehead__titles { min-width: 0; flex: 1 1 320px; }
.zwby-pagehead__title { font-family: var(--zwby-serif); font-size: 25px; font-weight: 700; letter-spacing: 0.02em; line-height: 1.25; display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.zwby-pagehead__desc { color: var(--zwby-text2); font-size: 13px; margin-top: 6px; max-width: 720px; line-height: 1.6; }
.zwby-pagehead__actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; flex: 0 1 auto; }
.zwby-main { position: relative; flex: 1 1 auto; min-height: 0; overflow-y: auto; overflow-x: hidden; scroll-behavior: smooth; }
.zwby-view { max-width: 1200px; margin: 0 auto; padding: 24px 24px 56px; }
.zwby-view--narrow { max-width: 940px; }
.zwby-divider { height: 1px; background: var(--zwby-border); margin: 14px 0; border: 0; }
.zwby-kv { display: flex; align-items: baseline; gap: 10px; font-size: 12.5px; padding: 4px 0; min-width: 0; }
.zwby-kv__k { flex: none; color: var(--zwby-text3); min-width: 74px; }
.zwby-kv__v { color: var(--zwby-text); min-width: 0; overflow-wrap: anywhere; }
.zwby-kvs { display: flex; flex-wrap: wrap; gap: 2px 22px; align-items: center; font-size: 12.5px; color: var(--zwby-text3); }
.zwby-kvs b { color: var(--zwby-text); font-weight: 600; font-variant-numeric: tabular-nums; }
.zwby-dotsep { width: 3px; height: 3px; border-radius: 50%; background: var(--zwby-text4); display: inline-block; flex: none; }
.zwby-stack { display: flex; flex-direction: column; gap: 14px; }
.zwby-stack--sm { gap: 8px; }
.zwby-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.zwby-row--top { align-items: flex-start; }
.zwby-row--between { justify-content: space-between; }
.zwby-grow { flex: 1 1 auto; min-width: 0; }

/* ------------------------------- 空状态 / 骨架 / 提示条 ------------------------------- */
.zwby-empty { display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; padding: 40px 24px; border: 1px dashed var(--zwby-border2); border-radius: var(--zwby-radius); background: color-mix(in srgb, var(--zwby-layer1) 55%, transparent); }
.zwby-empty--compact { padding: 24px 18px; }
.zwby-empty__icon { width: 46px; height: 46px; border-radius: 14px; display: grid; place-items: center; color: var(--zwby-brand-text); background: var(--zwby-brand-soft); border: 1px solid color-mix(in srgb, var(--zwby-brand) 18%, transparent); margin-bottom: 12px; }
.zwby-empty__title { font-family: var(--zwby-serif); font-size: 17px; font-weight: 600; letter-spacing: 0.02em; }
.zwby-empty__text { color: var(--zwby-text3); font-size: 12.5px; max-width: 380px; margin-top: 6px; line-height: 1.65; }
.zwby-empty__actions { display: flex; gap: 8px; flex-wrap: wrap; justify-content: center; margin-top: 16px; }
.zwby-banner { display: flex; align-items: flex-start; gap: 9px; padding: 10px 12px; border-radius: 10px; font-size: 12.5px; line-height: 1.55; border: 1px solid var(--zwby-border); background: var(--zwby-hover); color: var(--zwby-text2); }
.zwby-banner .zwby-ico { margin-top: 1.5px; flex: none; }
.zwby-banner__body { min-width: 0; flex: 1 1 auto; overflow-wrap: anywhere; }
.zwby-banner__title { font-weight: 600; color: var(--zwby-text); }
.zwby-banner__actions { flex: none; display: flex; gap: 6px; align-items: center; }
.zwby-banner--warn { background: var(--zwby-warn-soft); border-color: color-mix(in srgb, var(--zwby-warn) 28%, transparent); color: var(--zwby-warn); }
.zwby-banner--warn .zwby-banner__title { color: var(--zwby-warn); }
.zwby-banner--danger { background: var(--zwby-error-soft); border-color: color-mix(in srgb, var(--zwby-error) 28%, transparent); color: var(--zwby-error); }
.zwby-banner--danger .zwby-banner__title { color: var(--zwby-error); }
.zwby-banner--info { background: var(--zwby-brand-soft); border-color: color-mix(in srgb, var(--zwby-brand) 20%, transparent); color: var(--zwby-brand-text); }
.zwby-banner--info .zwby-banner__title { color: var(--zwby-brand-text); }
.zwby-banner--success { background: var(--zwby-success-soft); border-color: color-mix(in srgb, var(--zwby-success) 24%, transparent); color: var(--zwby-success); }
.zwby-banner--success .zwby-banner__title { color: var(--zwby-success); }
.zwby-skel { border-radius: 7px; background: linear-gradient(90deg, color-mix(in srgb, CanvasText 5%, transparent) 20%, color-mix(in srgb, CanvasText 11%, transparent) 45%, color-mix(in srgb, CanvasText 5%, transparent) 70%); background-size: 300% 100%; animation: zwby-shimmer 1.5s ease-in-out infinite; }
.zwby-skel--line { height: 12px; margin: 7px 0; }
.zwby-skel--title { height: 24px; width: 42%; margin-bottom: 14px; }
.zwby-skel--card { height: 86px; border-radius: var(--zwby-radius); margin-bottom: 10px; }
.zwby-skel--pill { height: 22px; width: 64px; border-radius: 999px; display: inline-block; }
.zwby-skel--block { height: 180px; border-radius: var(--zwby-radius); }
.zwby-boot { flex: 1 1 auto; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 14px; padding: 40px; min-height: 0; }
.zwby-boot__mark { width: 48px; height: 48px; border-radius: 14px; display: grid; place-items: center; color: var(--zwby-on-brand); background: linear-gradient(145deg, var(--zwby-brand), color-mix(in srgb, var(--zwby-brand) 66%, Canvas)); box-shadow: 0 10px 24px -10px color-mix(in srgb, var(--zwby-brand) 80%, transparent); animation: zwby-breathe 1.8s ease-in-out infinite; }
.zwby-boot__text { font-size: 12.5px; color: var(--zwby-text3); letter-spacing: 0.06em; }
.zwby-boot__panel { max-width: 420px; text-align: center; display: flex; flex-direction: column; align-items: center; gap: 10px; padding: 28px; border: 1px solid var(--zwby-border); border-radius: var(--zwby-radius); background: var(--zwby-layer1); }
.zwby-boot__panel h2 { font-family: var(--zwby-serif); font-size: 18px; }
.zwby-boot__panel p { font-size: 12.5px; color: var(--zwby-text3); line-height: 1.6; }

/* ------------------------------- 弹窗 ------------------------------- */
.zwby-modal-layer { position: absolute; inset: 0; z-index: 100; display: flex; align-items: center; justify-content: center; padding: 22px; }
.zwby-modal-backdrop { position: absolute; inset: 0; background: color-mix(in srgb, CanvasText 42%, transparent); backdrop-filter: blur(3px); animation: zwby-fade 0.16s ease; }
.zwby-modal { position: relative; z-index: 1; display: flex; flex-direction: column; width: 100%; max-width: 620px; max-height: 100%; min-height: 0; border-radius: 18px; border: 1px solid var(--zwby-border2); background: var(--zwby-layer1); box-shadow: var(--zwby-shadow); animation: zwby-rise 0.2s cubic-bezier(0.2, 0.8, 0.2, 1); overflow: hidden; outline: none; }
.zwby-modal--sm { max-width: 440px; }
.zwby-modal--md { max-width: 560px; }
.zwby-modal--lg { max-width: 720px; }
.zwby-modal--xl { max-width: 920px; }
.zwby-modal--full { max-width: 1040px; height: 100%; }
.zwby-modal-head { display: flex; align-items: flex-start; gap: 11px; padding: 18px 18px 12px 22px; flex: none; }
.zwby-modal-head__icon { width: 34px; height: 34px; border-radius: 10px; display: grid; place-items: center; background: var(--zwby-brand-soft); color: var(--zwby-brand-text); flex: none; }
.zwby-modal-titles { flex: 1 1 auto; min-width: 0; padding-top: 1px; }
.zwby-modal-title { font-family: var(--zwby-serif); font-size: 18px; font-weight: 700; letter-spacing: 0.02em; line-height: 1.35; outline: none; overflow-wrap: anywhere; }
.zwby-modal-sub { font-size: 12px; color: var(--zwby-text3); margin-top: 3px; line-height: 1.5; }
.zwby-modal-close { margin: -3px -4px 0 0; flex: none; }
.zwby-modal-body { padding: 4px 22px 18px; overflow-y: auto; overflow-x: hidden; flex: 1 1 auto; min-height: 0; }
.zwby-modal-foot { display: flex; align-items: center; justify-content: flex-end; gap: 8px; flex-wrap: wrap; padding: 12px 22px 16px; border-top: 1px solid var(--zwby-border); flex: none; background: color-mix(in srgb, var(--zwby-layer1) 70%, transparent); }
.zwby-modal-foot__hint { margin-right: auto; font-size: 11.5px; color: var(--zwby-text3); display: flex; align-items: center; gap: 6px; }

/* ------------------------------- Toast ------------------------------- */
.zwby-toasts { position: absolute; z-index: 200; right: 18px; bottom: 18px; display: flex; flex-direction: column; align-items: flex-end; gap: 8px; max-width: min(440px, calc(100% - 36px)); pointer-events: none; }
.zwby-toast { pointer-events: auto; display: flex; align-items: flex-start; gap: 8px; padding: 10px 10px 10px 12px; border-radius: 12px; border: 1px solid var(--zwby-border2); background: var(--zwby-layer1); box-shadow: var(--zwby-shadow); font-size: 12.5px; line-height: 1.5; max-width: 100%; animation: zwby-toastin 0.22s cubic-bezier(0.2, 0.8, 0.2, 1); }
.zwby-toast__icon { margin-top: 1px; flex: none; }
.zwby-toast--success .zwby-toast__icon { color: var(--zwby-success); }
.zwby-toast--error .zwby-toast__icon { color: var(--zwby-error); }
.zwby-toast--info .zwby-toast__icon { color: var(--zwby-brand-text); }
.zwby-toast__text { flex: 1 1 auto; min-width: 0; overflow-wrap: anywhere; color: var(--zwby-text); padding-top: 1px; }
.zwby-toast__action { flex: none; align-self: center; height: 26px; padding: 0 8px; border-radius: 7px; font-size: 12px; font-weight: 600; color: var(--zwby-brand-text); background: var(--zwby-brand-soft); white-space: nowrap; }
.zwby-toast__action:hover { background: var(--zwby-brand-soft2); }
.zwby-toast__close { flex: none; width: 24px; height: 24px; border-radius: 7px; display: inline-flex; align-items: center; justify-content: center; color: var(--zwby-text3); }
.zwby-toast__close:hover { background: var(--zwby-hover); color: var(--zwby-text); }
.zwby-toast--error { border-color: color-mix(in srgb, var(--zwby-error) 30%, transparent); }
.zwby-toast--success { border-color: color-mix(in srgb, var(--zwby-success) 28%, transparent); }

/* ------------------------------- 主视觉 / 概览 ------------------------------- */
.zwby-hero { position: relative; overflow: hidden; border: 1px solid var(--zwby-border); border-radius: 18px; padding: 26px 28px; margin-bottom: 20px; background: linear-gradient(120deg, color-mix(in srgb, var(--zwby-brand) 10%, var(--zwby-layer1)), color-mix(in srgb, var(--zwby-layer1) 94%, transparent) 62%), var(--zwby-layer1); }
.zwby-hero::before { content: ""; position: absolute; right: -50px; top: -80px; width: 260px; height: 260px; border-radius: 50%; border: 1px solid color-mix(in srgb, var(--zwby-brand) 14%, transparent); box-shadow: 0 0 0 34px color-mix(in srgb, var(--zwby-brand) 4%, transparent), 0 0 0 70px color-mix(in srgb, var(--zwby-brand) 2.5%, transparent); pointer-events: none; }
.zwby-hero::after { content: ""; position: absolute; left: 0; top: 24px; bottom: 24px; width: 3px; border-radius: 0 3px 3px 0; background: linear-gradient(180deg, var(--zwby-brand), color-mix(in srgb, var(--zwby-brand) 30%, transparent)); }
.zwby-hero__eyebrow { display: inline-flex; align-items: center; gap: 6px; font-size: 11.5px; letter-spacing: 0.12em; color: var(--zwby-brand-text); font-weight: 600; margin-bottom: 9px; }
.zwby-hero__title { font-family: var(--zwby-serif); font-size: 27px; font-weight: 700; letter-spacing: 0.02em; line-height: 1.3; overflow-wrap: anywhere; }
.zwby-hero__title .zwby-hero__name { color: var(--zwby-brand-text); }
.zwby-hero__desc { color: var(--zwby-text2); font-size: 13px; margin-top: 8px; max-width: 620px; line-height: 1.7; overflow-wrap: anywhere; }
.zwby-hero__actions { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 16px; position: relative; z-index: 1; }
.zwby-hero__meta { display: flex; gap: 16px; flex-wrap: wrap; margin-top: 16px; font-size: 12px; color: var(--zwby-text3); position: relative; z-index: 1; }
.zwby-hero__meta b { color: var(--zwby-text); font-weight: 600; }
.zwby-stats { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 10px; margin-bottom: 20px; }
.zwby-stat { position: relative; display: flex; flex-direction: column; gap: 5px; padding: 14px 14px 13px; border-radius: 14px; border: 1px solid var(--zwby-border); background: color-mix(in srgb, var(--zwby-layer1) 88%, transparent); min-width: 0; }
button.zwby-stat { transition: border-color 0.15s ease, background 0.15s ease; }
button.zwby-stat:hover { border-color: color-mix(in srgb, var(--zwby-brand) 30%, var(--zwby-border2)); background: var(--zwby-layer1); }
.zwby-stat__top { display: flex; align-items: center; gap: 6px; color: var(--zwby-text3); font-size: 12px; }
.zwby-stat__top .zwby-ico { color: var(--zwby-text3); }
.zwby-stat__value { font-family: var(--zwby-serif); font-size: 28px; font-weight: 700; line-height: 1.15; letter-spacing: -0.01em; font-variant-numeric: tabular-nums; }
.zwby-stat__value--warn { color: var(--zwby-warn); }
.zwby-stat__value--brand { color: var(--zwby-brand-text); }
.zwby-stat__hint { font-size: 11px; color: var(--zwby-text3); min-height: 16px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.zwby-overview-grid { display: grid; grid-template-columns: minmax(0, 1.08fr) minmax(0, 0.92fr); gap: 16px; align-items: start; margin-bottom: 18px; }
.zwby-recent { display: flex; flex-direction: column; }
.zwby-recent__item { display: flex; align-items: flex-start; gap: 10px; padding: 9px 8px; margin: 0 -8px; border-radius: 10px; width: 100%; transition: background 0.14s ease; }
.zwby-recent__item:hover { background: var(--zwby-hover); }
.zwby-recent__icon { width: 30px; height: 30px; border-radius: 9px; display: grid; place-items: center; background: var(--zwby-hover); color: var(--zwby-text2); flex: none; margin-top: 1px; }
.zwby-recent__item--page .zwby-recent__icon { background: var(--zwby-brand-soft); color: var(--zwby-brand-text); }
.zwby-recent__item--draft .zwby-recent__icon { background: var(--zwby-warn-soft); color: var(--zwby-warn); }
.zwby-recent__body { flex: 1 1 auto; min-width: 0; }
.zwby-recent__title { font-size: 13px; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.zwby-recent__meta { font-size: 11.5px; color: var(--zwby-text3); margin-top: 2px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.zwby-recent__time { font-size: 11px; color: var(--zwby-text3); flex: none; white-space: nowrap; margin-top: 2px; font-variant-numeric: tabular-nums; }
.zwby-quick { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; margin-bottom: 18px; }
.zwby-quick__btn { display: flex; align-items: center; gap: 10px; padding: 12px 13px; border-radius: 13px; border: 1px solid var(--zwby-border); background: color-mix(in srgb, var(--zwby-layer1) 88%, transparent); text-align: left; transition: border-color 0.15s ease, background 0.15s ease, transform 0.15s ease; min-width: 0; }
.zwby-quick__btn:hover { border-color: color-mix(in srgb, var(--zwby-brand) 32%, var(--zwby-border2)); background: var(--zwby-layer1); transform: translateY(-1px); }
.zwby-quick__icon { width: 34px; height: 34px; border-radius: 10px; display: grid; place-items: center; background: var(--zwby-brand-soft); color: var(--zwby-brand-text); flex: none; }
.zwby-quick__label { font-size: 13px; font-weight: 600; line-height: 1.3; }
.zwby-quick__sub { font-size: 11px; color: var(--zwby-text3); margin-top: 2px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.zwby-tips { display: flex; flex-direction: column; gap: 9px; }
.zwby-tip { display: flex; align-items: flex-start; gap: 9px; font-size: 12.5px; color: var(--zwby-text2); line-height: 1.6; }
.zwby-tip__num { flex: none; width: 19px; height: 19px; border-radius: 6px; display: grid; place-items: center; font-size: 10.5px; font-weight: 700; font-family: var(--zwby-serif); color: var(--zwby-brand-text); background: var(--zwby-brand-soft); margin-top: 1px; }
.zwby-nojob { display: flex; flex-direction: column; align-items: flex-start; gap: 8px; padding: 6px 0 2px; }
.zwby-pinlist { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 4px; }

/* 无知识库空状态 */
.zwby-welcome { position: relative; flex: 1 1 auto; min-height: 0; overflow-y: auto; display: flex; align-items: center; justify-content: center; padding: 32px 24px 56px; }
.zwby-welcome__inner { width: 100%; max-width: 760px; text-align: center; }
.zwby-welcome__seal { width: 68px; height: 68px; margin: 0 auto 22px; border-radius: 20px; display: grid; place-items: center; color: var(--zwby-on-brand); background: linear-gradient(150deg, var(--zwby-brand), color-mix(in srgb, var(--zwby-brand) 60%, Canvas)); box-shadow: 0 18px 40px -18px color-mix(in srgb, var(--zwby-brand) 80%, transparent), inset 0 1px 0 color-mix(in srgb, Canvas 30%, transparent); position: relative; }
.zwby-welcome__seal::after { content: ""; position: absolute; inset: -10px; border-radius: 26px; border: 1px solid color-mix(in srgb, var(--zwby-brand) 20%, transparent); pointer-events: none; }
.zwby-welcome__eyebrow { font-size: 12px; letter-spacing: 0.26em; color: var(--zwby-brand-text); font-weight: 600; margin-bottom: 12px; }
.zwby-welcome__title { font-family: var(--zwby-serif); font-size: 34px; line-height: 1.3; font-weight: 700; letter-spacing: 0.03em; }
.zwby-welcome__title em { font-style: normal; color: var(--zwby-brand-text); }
.zwby-welcome__desc { max-width: 560px; margin: 14px auto 0; color: var(--zwby-text2); font-size: 14px; line-height: 1.8; }
.zwby-welcome__actions { margin-top: 26px; display: flex; gap: 10px; justify-content: center; flex-wrap: wrap; }
.zwby-welcome__features { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; margin-top: 40px; text-align: left; }
.zwby-feature { padding: 16px 16px 15px; border-radius: 14px; border: 1px solid var(--zwby-border); background: color-mix(in srgb, var(--zwby-layer1) 80%, transparent); }
.zwby-feature__icon { width: 32px; height: 32px; border-radius: 9px; display: grid; place-items: center; background: var(--zwby-brand-soft); color: var(--zwby-brand-text); margin-bottom: 10px; }
.zwby-feature__title { font-family: var(--zwby-serif); font-size: 14px; font-weight: 600; margin-bottom: 4px; }
.zwby-feature__text { font-size: 12px; color: var(--zwby-text3); line-height: 1.65; }

/* ------------------------------- 数据来源 ------------------------------- */
.zwby-source-stats { display: flex; align-items: center; gap: 4px 18px; flex-wrap: wrap; font-size: 12.5px; color: var(--zwby-text3); margin-bottom: 12px; }
.zwby-source-stats b { color: var(--zwby-text); font-weight: 600; font-family: var(--zwby-serif); font-size: 15px; margin-right: 2px; }
.zwby-source-card { padding: 15px 16px 13px; border-radius: var(--zwby-radius); border: 1px solid var(--zwby-border); background: color-mix(in srgb, var(--zwby-layer1) 90%, transparent); transition: border-color 0.15s ease, background 0.15s ease; }
.zwby-source-card + .zwby-source-card { margin-top: 10px; }
.zwby-source-card:hover { border-color: var(--zwby-border2); }
.zwby-source-card.is-missing { border-color: color-mix(in srgb, var(--zwby-warn) 36%, transparent); background: color-mix(in srgb, var(--zwby-warn-soft) 55%, var(--zwby-layer1)); }
.zwby-source-card__head { display: flex; align-items: flex-start; gap: 11px; }
.zwby-source-card__icon { width: 36px; height: 36px; border-radius: 10px; display: grid; place-items: center; background: var(--zwby-brand-soft); color: var(--zwby-brand-text); flex: none; margin-top: 1px; }
.zwby-source-card.is-missing .zwby-source-card__icon { background: var(--zwby-warn-soft); color: var(--zwby-warn); }
.zwby-source-card__titlewrap { flex: 1 1 auto; min-width: 0; }
.zwby-source-card__title { font-size: 14px; font-weight: 600; display: flex; align-items: center; gap: 7px; flex-wrap: wrap; line-height: 1.4; }
.zwby-source-card__path { font-family: var(--zwby-mono); font-size: 11.5px; color: var(--zwby-text3); margin-top: 3px; overflow-wrap: anywhere; line-height: 1.5; }
.zwby-source-card__actions { display: flex; align-items: center; gap: 2px; flex: none; }
.zwby-source-card__meta { display: flex; flex-wrap: wrap; gap: 6px 16px; align-items: center; margin-top: 10px; padding-left: 47px; font-size: 12px; color: var(--zwby-text3); }
.zwby-source-card__meta b { color: var(--zwby-text); font-weight: 600; font-variant-numeric: tabular-nums; }
.zwby-source-card__meta .zwby-badgewrap { display: inline-flex; gap: 4px; flex-wrap: wrap; }
.zwby-source-card__foot { display: flex; align-items: center; gap: 6px 14px; flex-wrap: wrap; margin-top: 8px; padding-left: 47px; font-size: 11.5px; color: var(--zwby-text3); }
.zwby-mini-stat { display: inline-flex; align-items: baseline; gap: 4px; }
.zwby-mini-stat--warn b { color: var(--zwby-warn); }
.zwby-mini-stat--danger b { color: var(--zwby-error); }
.zwby-source-config { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-top: 13px; padding: 12px 14px; border-radius: 10px; background: color-mix(in srgb, var(--zwby-hover) 60%, transparent); border: 1px solid var(--zwby-border); }
.zwby-source-config .zwby-field { gap: 5px; }

/* 添加来源 */
.zwby-tabs { display: inline-flex; align-items: center; gap: 2px; padding: 3px; border-radius: 10px; background: var(--zwby-hover); max-width: 100%; flex-wrap: wrap; }
.zwby-tab { display: inline-flex; align-items: center; gap: 5px; height: 28px; padding: 0 10px; border-radius: 8px; font-size: 12.5px; color: var(--zwby-text2); white-space: nowrap; transition: background 0.14s ease, color 0.14s ease; }
.zwby-tab:hover { color: var(--zwby-text); }
.zwby-tab.is-active { background: var(--zwby-layer1); color: var(--zwby-text); font-weight: 600; box-shadow: 0 1px 3px color-mix(in srgb, CanvasText 10%, transparent), 0 0 0 1px color-mix(in srgb, CanvasText 5%, transparent); }
.zwby-tab__count { font-size: 10.5px; color: var(--zwby-text3); font-weight: 500; font-variant-numeric: tabular-nums; }
.zwby-tab.is-active .zwby-tab__count { color: var(--zwby-brand-text); }
.zwby-add__intro { margin-bottom: 12px; }
.zwby-add__row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.zwby-add__row .zwby-select { flex: 1 1 200px; width: auto; }
.zwby-fs { border: 1px solid var(--zwby-border); border-radius: 12px; background: color-mix(in srgb, var(--zwby-layer1) 70%, transparent); overflow: hidden; margin-top: 12px; }
.zwby-fs__bar { display: flex; align-items: center; gap: 6px; padding: 7px 8px; border-bottom: 1px solid var(--zwby-border); background: color-mix(in srgb, var(--zwby-hover) 55%, transparent); min-height: 44px; }
.zwby-fs__path { flex: 1 1 auto; min-width: 0; font-family: var(--zwby-mono); font-size: 11.5px; color: var(--zwby-text2); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; padding: 0 6px; }
.zwby-fs__roots { display: flex; flex-wrap: wrap; gap: 5px; padding: 8px; border-bottom: 1px solid var(--zwby-border); }
.zwby-fs__root { display: inline-flex; align-items: center; gap: 4px; height: 26px; padding: 0 8px; border-radius: 7px; border: 1px solid var(--zwby-border); background: var(--zwby-layer1); font-size: 11.5px; color: var(--zwby-text2); max-width: 190px; }
.zwby-fs__root:hover { border-color: var(--zwby-brand-border); color: var(--zwby-brand-text); background: var(--zwby-brand-soft); }
.zwby-fs__root span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.zwby-fs__pathform { display: flex; gap: 6px; padding: 8px; border-bottom: 1px solid var(--zwby-border); }
.zwby-fs__pathform .zwby-input { height: 32px; font-family: var(--zwby-mono); font-size: 12px; flex: 1 1 auto; min-width: 0; }
.zwby-fs__list { max-height: 252px; min-height: 136px; overflow-y: auto; padding: 5px; }
.zwby-fs__item { display: flex; align-items: center; gap: 8px; width: 100%; padding: 6px 8px; border-radius: 8px; font-size: 12.5px; text-align: left; color: var(--zwby-text); }
.zwby-fs__item:hover { background: var(--zwby-hover); }
.zwby-fs__item.is-dir .zwby-fs__itemicon { color: var(--zwby-warn); }
.zwby-fs__item.is-file .zwby-fs__itemicon { color: var(--zwby-text3); }
.zwby-fs__item.is-disabled { opacity: 0.5; cursor: not-allowed; }
.zwby-fs__item input[type="checkbox"] { width: 14px; height: 14px; accent-color: var(--zwby-brand); margin: 0; flex: none; cursor: pointer; }
.zwby-fs__itemicon { flex: none; display: inline-flex; }
.zwby-fs__name { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.zwby-fs__meta { flex: none; font-size: 10.5px; color: var(--zwby-text3); font-variant-numeric: tabular-nums; }
.zwby-fs__item .zwby-ico.zwby-fs__enter { color: var(--zwby-text3); flex: none; opacity: 0.7; }
.zwby-fs__empty { padding: 28px 14px; text-align: center; font-size: 12px; color: var(--zwby-text3); display: flex; flex-direction: column; align-items: center; gap: 8px; }
.zwby-fs__err { padding: 10px 12px; font-size: 12px; color: var(--zwby-error); display: flex; gap: 6px; align-items: flex-start; }
.zwby-fs__count { padding: 6px 10px; border-top: 1px solid var(--zwby-border); font-size: 11px; color: var(--zwby-text3); display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
.zwby-chosen { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; }
.zwby-add__manual { margin-top: 10px; }
.zwby-add__fold { display: inline-flex; align-items: center; gap: 5px; font-size: 12px; color: var(--zwby-brand-text); margin-top: 10px; border-radius: 6px; }
.zwby-add__fold:hover { text-decoration: underline; text-underline-offset: 3px; }
.zwby-add__section { margin-top: 14px; }
.zwby-add__section-title { font-size: 12.5px; font-weight: 600; margin-bottom: 7px; display: flex; align-items: center; gap: 6px; }
.zwby-add__section-title small { font-weight: 400; color: var(--zwby-text3); font-size: 11px; }
.zwby-steps { display: flex; align-items: center; gap: 6px; margin-bottom: 14px; flex-wrap: wrap; }
.zwby-step { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: var(--zwby-text3); }
.zwby-step__num { width: 20px; height: 20px; border-radius: 50%; display: grid; place-items: center; font-size: 10.5px; font-weight: 700; border: 1px solid var(--zwby-border2); background: var(--zwby-layer1); }
.zwby-step.is-active { color: var(--zwby-text); font-weight: 600; }
.zwby-step.is-active .zwby-step__num { background: var(--zwby-brand); border-color: var(--zwby-brand); color: var(--zwby-on-brand); }
.zwby-step.is-done { color: var(--zwby-text2); }
.zwby-step.is-done .zwby-step__num { background: var(--zwby-success-soft); border-color: color-mix(in srgb, var(--zwby-success) 40%, transparent); color: var(--zwby-success); }
.zwby-step__line { width: 18px; height: 1px; background: var(--zwby-border2); flex: none; }
.zwby-scan__stats { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; margin: 12px 0 14px; }
.zwby-scanstat { padding: 10px 11px; border-radius: 11px; border: 1px solid var(--zwby-border); background: color-mix(in srgb, var(--zwby-layer1) 75%, transparent); min-width: 0; }
.zwby-scanstat__value { font-family: var(--zwby-serif); font-size: 21px; font-weight: 700; line-height: 1.2; font-variant-numeric: tabular-nums; }
.zwby-scanstat__label { font-size: 11px; color: var(--zwby-text3); margin-top: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.zwby-scanstat--warn .zwby-scanstat__value { color: var(--zwby-warn); }
.zwby-scanstat--danger .zwby-scanstat__value { color: var(--zwby-error); }
.zwby-scanstat--brand .zwby-scanstat__value { color: var(--zwby-brand-text); }
.zwby-scan__summary { font-size: 13px; line-height: 1.65; color: var(--zwby-text2); }
.zwby-scan__summary b { color: var(--zwby-text); }
.zwby-scanfiles { margin-top: 10px; border: 1px solid var(--zwby-border); border-radius: 11px; overflow: hidden; }
.zwby-scanfiles__head { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 8px 10px; font-size: 12px; background: color-mix(in srgb, var(--zwby-hover) 55%, transparent); border-bottom: 1px solid var(--zwby-border); }
.zwby-scanfiles__list { max-height: 240px; overflow-y: auto; }
.zwby-scanfile { display: flex; align-items: flex-start; gap: 8px; padding: 7px 10px; font-size: 12px; border-bottom: 1px solid color-mix(in srgb, var(--zwby-border) 60%, transparent); }
.zwby-scanfile:last-child { border-bottom: 0; }
.zwby-scanfile__body { flex: 1 1 auto; min-width: 0; }
.zwby-scanfile__name { font-family: var(--zwby-mono); font-size: 11.5px; overflow-wrap: anywhere; line-height: 1.45; }
.zwby-scanfile__reason { font-size: 11px; color: var(--zwby-text3); margin-top: 2px; overflow-wrap: anywhere; }
.zwby-pager { display: flex; align-items: center; justify-content: center; gap: 8px; padding: 8px; font-size: 11.5px; color: var(--zwby-text3); }

/* 原文 / 文件详情弹窗 */
.zwby-filemeta { display: flex; flex-wrap: wrap; gap: 6px 8px; align-items: center; margin-bottom: 12px; }
.zwby-filepath { font-family: var(--zwby-mono); font-size: 11.5px; color: var(--zwby-text3); overflow-wrap: anywhere; margin-bottom: 10px; line-height: 1.55; }
.zwby-insight { border: 1px solid var(--zwby-border); border-radius: 11px; padding: 11px 13px; background: color-mix(in srgb, var(--zwby-brand-soft) 45%, var(--zwby-layer1)); margin-bottom: 12px; }
.zwby-insight__head { display: flex; align-items: center; gap: 6px; font-size: 11.5px; font-weight: 600; color: var(--zwby-brand-text); margin-bottom: 5px; }
.zwby-insight__text { font-size: 12.5px; line-height: 1.65; color: var(--zwby-text); }
.zwby-insight__points { margin: 6px 0 0; padding-left: 18px; font-size: 12.5px; line-height: 1.65; color: var(--zwby-text2); }
.zwby-insight__points li { margin: 2px 0; }
.zwby-quotesnap { border-left: 3px solid var(--zwby-brand); border-radius: 4px 10px 10px 4px; padding: 8px 12px; background: color-mix(in srgb, var(--zwby-brand-soft) 55%, transparent); margin-bottom: 12px; }
.zwby-quotesnap__label { font-size: 10.5px; letter-spacing: 0.08em; color: var(--zwby-brand-text); font-weight: 600; margin-bottom: 3px; display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.zwby-quotesnap__text { font-size: 12.5px; line-height: 1.7; color: var(--zwby-text); white-space: pre-wrap; overflow-wrap: anywhere; }
.zwby-filescroll { border: 1px solid var(--zwby-border); border-radius: 11px; background: color-mix(in srgb, var(--zwby-hover) 40%, var(--zwby-layer1)); overflow: auto; max-height: 52vh; min-height: 120px; position: relative; }
.zwby-file-code { font-family: var(--zwby-mono); font-size: 12px; line-height: 1.7; padding: 8px 0; }
.zwby-file-line { display: flex; align-items: flex-start; min-width: 100%; width: max-content; padding: 0 14px 0 0; }
.zwby-file-line__no { flex: none; width: 52px; padding-right: 12px; text-align: right; color: var(--zwby-text4); user-select: none; font-variant-numeric: tabular-nums; font-size: 11px; line-height: 20.4px; }
.zwby-file-line__text { flex: 1 1 auto; white-space: pre; padding-right: 10px; }
.zwby-file-line.is-hl { background: color-mix(in srgb, var(--zwby-warn) 18%, transparent); box-shadow: inset 3px 0 0 var(--zwby-warn); }
.zwby-file-line.is-hl .zwby-file-line__no { color: var(--zwby-warn); font-weight: 600; }
.zwby-file-line.is-focus { background: color-mix(in srgb, var(--zwby-brand) 9%, transparent); }
.zwby-filescroll__err { padding: 24px 18px; }
.zwby-filescroll__loading { padding: 14px; }
.zwby-filefallback { border: 1px dashed var(--zwby-border2); border-radius: 11px; padding: 16px; background: color-mix(in srgb, var(--zwby-hover) 45%, transparent); }
.zwby-filefallback__title { font-weight: 600; font-size: 13px; display: flex; align-items: center; gap: 6px; margin-bottom: 6px; }
.zwby-fileraw { margin-top: 10px; border-top: 1px solid var(--zwby-border); padding-top: 9px; }
.zwby-fileraw__row { display: flex; gap: 8px; font-size: 12px; padding: 3px 0; }
.zwby-fileraw__k { flex: none; color: var(--zwby-text3); min-width: 64px; }
.zwby-fileraw__v { min-width: 0; overflow-wrap: anywhere; }

/* ------------------------------- AI 加工 ------------------------------- */
.zwby-ai-layout { display: grid; grid-template-columns: minmax(0, 1.32fr) minmax(0, 0.82fr); gap: 16px; align-items: start; }
.zwby-ai-main { min-width: 0; }
.zwby-ai-side { min-width: 0; display: flex; flex-direction: column; gap: 14px; }
.zwby-taskgrid { display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: 8px; }
.zwby-taskcard { display: flex; align-items: flex-start; gap: 9px; padding: 10px 11px; border-radius: 11px; border: 1px solid var(--zwby-border); background: color-mix(in srgb, var(--zwby-layer1) 75%, transparent); text-align: left; transition: border-color 0.15s ease, background 0.15s ease; min-width: 0; position: relative; }
.zwby-taskcard:hover { border-color: var(--zwby-border2); background: var(--zwby-layer1); }
.zwby-taskcard.is-selected { border-color: var(--zwby-brand-border); background: var(--zwby-brand-soft); box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--zwby-brand) 18%, transparent); }
.zwby-taskcard__icon { width: 30px; height: 30px; border-radius: 8px; display: grid; place-items: center; background: var(--zwby-hover); color: var(--zwby-text2); flex: none; }
.zwby-taskcard.is-selected .zwby-taskcard__icon { background: var(--zwby-brand); color: var(--zwby-on-brand); }
.zwby-taskcard__body { min-width: 0; flex: 1 1 auto; }
.zwby-taskcard__title { font-size: 13px; font-weight: 600; line-height: 1.35; display: flex; align-items: center; gap: 5px; flex-wrap: wrap; }
.zwby-taskcard__desc { font-size: 11px; color: var(--zwby-text3); margin-top: 2px; line-height: 1.5; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.zwby-taskcard__meta { display: inline-flex; align-items: center; gap: 4px; margin-top: 4px; font-size: 10.5px; color: var(--zwby-text3); }
.zwby-localdot { display: inline-block; width: 6px; height: 6px; border-radius: 50%; background: var(--zwby-success); flex: none; }
.zwby-aidot { display: inline-block; width: 6px; height: 6px; border-radius: 50%; background: var(--zwby-brand); flex: none; }
.zwby-taskdesc { display: flex; gap: 8px; align-items: flex-start; padding: 10px 12px; border-radius: 10px; background: color-mix(in srgb, var(--zwby-brand-soft) 55%, transparent); border: 1px solid color-mix(in srgb, var(--zwby-brand) 16%, transparent); font-size: 12.5px; line-height: 1.65; color: var(--zwby-text2); margin: 10px 0 14px; }
.zwby-taskdesc .zwby-ico { color: var(--zwby-brand-text); margin-top: 2px; }
.zwby-taskdesc b { color: var(--zwby-text); }
.zwby-ai-field { margin-top: 14px; }
.zwby-ai-field__head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 6px; flex-wrap: wrap; }
.zwby-ai-field__title { font-size: 12.5px; font-weight: 600; display: flex; align-items: center; gap: 6px; }
.zwby-ai-field__title small { font-weight: 400; color: var(--zwby-text3); font-size: 11px; }
.zwby-sourcechips { display: flex; flex-wrap: wrap; gap: 6px; }
.zwby-aifoot { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-top: 16px; padding-top: 14px; border-top: 1px solid var(--zwby-border); }
.zwby-aifoot__hint { font-size: 11.5px; color: var(--zwby-text3); margin-right: auto; display: flex; align-items: center; gap: 6px; line-height: 1.45; }
.zwby-plan { margin-top: 14px; border-radius: 13px; border: 1px solid color-mix(in srgb, var(--zwby-brand) 24%, var(--zwby-border)); background: linear-gradient(160deg, color-mix(in srgb, var(--zwby-brand-soft) 62%, var(--zwby-layer1)), var(--zwby-layer1) 72%); padding: 14px 15px; }
.zwby-plan__head { display: flex; align-items: center; gap: 7px; font-size: 13px; font-weight: 600; margin-bottom: 9px; }
.zwby-plan__head .zwby-ico { color: var(--zwby-brand-text); }
.zwby-plan__head small { font-weight: 400; color: var(--zwby-text3); font-size: 11px; margin-left: auto; display: inline-flex; align-items: center; gap: 4px; }
.zwby-plan__stats { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; }
.zwby-planstat { padding: 8px 9px; border-radius: 9px; background: color-mix(in srgb, var(--zwby-layer1) 72%, transparent); border: 1px solid var(--zwby-border); min-width: 0; }
.zwby-planstat__value { font-family: var(--zwby-serif); font-size: 19px; font-weight: 700; line-height: 1.25; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.zwby-planstat__value--text { font-family: inherit; font-size: 12px; font-weight: 600; line-height: 1.5; padding: 3px 0; }
.zwby-planstat__label { font-size: 10.5px; color: var(--zwby-text3); margin-top: 1px; }
.zwby-plan__note { font-size: 11px; color: var(--zwby-text3); margin-top: 8px; line-height: 1.55; }
.zwby-plan__warns { margin-top: 8px; display: flex; flex-direction: column; gap: 5px; }
.zwby-plan__warn { display: flex; align-items: flex-start; gap: 6px; font-size: 12px; color: var(--zwby-warn); line-height: 1.5; }
.zwby-plan__warn .zwby-ico { margin-top: 2px; }
.zwby-plan__reasons { font-size: 12px; color: var(--zwby-text2); margin-top: 8px; line-height: 1.6; }
.zwby-plan__actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-top: 12px; }
.zwby-plan__actions .zwby-caption { margin-right: auto; }

/* 任务进度 */
.zwby-job { padding: 15px 16px 14px; border-radius: var(--zwby-radius); border: 1px solid var(--zwby-border); background: color-mix(in srgb, var(--zwby-layer1) 92%, transparent); }
.zwby-job.is-running { border-color: color-mix(in srgb, var(--zwby-brand) 34%, var(--zwby-border)); }
.zwby-job.is-failed { border-color: color-mix(in srgb, var(--zwby-error) 34%, var(--zwby-border)); }
.zwby-job.is-done { border-color: color-mix(in srgb, var(--zwby-success) 28%, var(--zwby-border)); }
.zwby-job__head { display: flex; align-items: flex-start; gap: 9px; margin-bottom: 9px; }
.zwby-job__icon { width: 34px; height: 34px; border-radius: 10px; display: grid; place-items: center; background: var(--zwby-brand-soft); color: var(--zwby-brand-text); flex: none; }
.zwby-job.is-failed .zwby-job__icon { background: var(--zwby-error-soft); color: var(--zwby-error); }
.zwby-job.is-done .zwby-job__icon { background: var(--zwby-success-soft); color: var(--zwby-success); }
.zwby-job__titlewrap { flex: 1 1 auto; min-width: 0; }
.zwby-job__title { font-size: 14px; font-weight: 600; line-height: 1.4; display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.zwby-job__sub { font-size: 11.5px; color: var(--zwby-text3); margin-top: 2px; line-height: 1.5; overflow-wrap: anywhere; }
.zwby-job__progress { margin: 10px 0 4px; }
.zwby-progress { height: 8px; border-radius: 999px; background: var(--zwby-hover2); overflow: hidden; position: relative; }
.zwby-progress__bar { height: 100%; border-radius: 999px; background: linear-gradient(90deg, var(--zwby-brand), color-mix(in srgb, var(--zwby-brand) 62%, Canvas)); transition: width 0.45s ease; position: relative; overflow: hidden; }
.zwby-progress__bar.is-indeterminate { width: 38% !important; animation: zwby-indeterminate 1.4s ease-in-out infinite; }
.zwby-progress__bar.is-done { background: var(--zwby-success); }
.zwby-progress__bar.is-failed { background: var(--zwby-error); }
.zwby-progress__bar.is-paused { background: var(--zwby-warn); }
.zwby-progress__meta { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 11.5px; color: var(--zwby-text3); margin-top: 6px; flex-wrap: wrap; }
.zwby-progress__pct { font-weight: 600; color: var(--zwby-text2); font-variant-numeric: tabular-nums; }
.zwby-job__current { display: flex; align-items: flex-start; gap: 6px; font-size: 12px; color: var(--zwby-text2); margin-top: 8px; line-height: 1.55; overflow-wrap: anywhere; }
.zwby-job__current .zwby-ico { margin-top: 2px; color: var(--zwby-text3); }
.zwby-job__stats { display: flex; flex-wrap: wrap; gap: 4px 14px; font-size: 12px; color: var(--zwby-text3); margin-top: 9px; }
.zwby-job__stats b { color: var(--zwby-text); font-weight: 600; font-variant-numeric: tabular-nums; }
.zwby-job__stats .is-fail b { color: var(--zwby-error); }
.zwby-job__actions { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; margin-top: 12px; }
.zwby-job__actions .zwby-spacer { min-width: 0; }
.zwby-job__note { display: flex; align-items: center; gap: 6px; font-size: 11.5px; color: var(--zwby-warn); margin-top: 8px; }
.zwby-job__error { margin-top: 10px; }
.zwby-job__result { margin-top: 12px; padding-top: 11px; border-top: 1px solid var(--zwby-border); }
.zwby-job__result-title { font-size: 12px; font-weight: 600; display: flex; align-items: center; gap: 6px; margin-bottom: 7px; }
.zwby-resultgrid { display: flex; flex-wrap: wrap; gap: 8px; }
.zwby-resultchip { display: inline-flex; align-items: center; gap: 5px; height: 28px; padding: 0 9px; border-radius: 8px; border: 1px solid var(--zwby-border); background: var(--zwby-layer1); font-size: 12px; color: var(--zwby-text); }
.zwby-resultchip:hover { border-color: var(--zwby-brand-border); background: var(--zwby-brand-soft); color: var(--zwby-brand-text); }
.zwby-resultchip small { font-size: 10.5px; color: var(--zwby-text3); }
.zwby-result__advice { font-size: 12px; color: var(--zwby-text2); line-height: 1.6; margin-top: 7px; }
.zwby-jobitems { margin-top: 10px; border: 1px solid var(--zwby-border); border-radius: 10px; overflow: hidden; }
.zwby-jobitems__fold { display: flex; align-items: center; justify-content: space-between; gap: 8px; width: 100%; padding: 7px 10px; font-size: 11.5px; color: var(--zwby-text2); background: color-mix(in srgb, var(--zwby-hover) 50%, transparent); }
.zwby-jobitems__list { max-height: 170px; overflow-y: auto; }
.zwby-jobitem { display: flex; align-items: flex-start; gap: 7px; padding: 5px 10px; font-size: 11.5px; border-top: 1px solid color-mix(in srgb, var(--zwby-border) 60%, transparent); }
.zwby-jobitem__title { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.zwby-jobitem__err { color: var(--zwby-error); font-size: 11px; margin-top: 2px; white-space: normal; overflow-wrap: anywhere; }
.zwby-jobitem__state { flex: none; font-size: 10.5px; color: var(--zwby-text3); white-space: nowrap; }
.zwby-dot { display: inline-block; width: 7px; height: 7px; border-radius: 50%; background: currentColor; flex: none; margin-top: 5px; }
.zwby-dot--ok { color: var(--zwby-success); }
.zwby-dot--fail { color: var(--zwby-error); }
.zwby-dot--run { color: var(--zwby-brand); animation: zwby-pulse 1.3s ease-in-out infinite; }
.zwby-dot--idle { color: var(--zwby-text4); }
.zwby-history { padding: 4px 6px; }
.zwby-history__item { display: flex; align-items: center; gap: 8px; padding: 7px 8px; border-radius: 9px; width: 100%; text-align: left; font-size: 12px; }
.zwby-history__item:hover { background: var(--zwby-hover); }
.zwby-history__item.is-current { background: var(--zwby-brand-soft); }
.zwby-history__body { flex: 1 1 auto; min-width: 0; }
.zwby-history__title { font-weight: 500; display: flex; align-items: center; gap: 5px; }
.zwby-history__title span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.zwby-history__meta { font-size: 10.5px; color: var(--zwby-text3); margin-top: 1px; }
.zwby-history__empty { padding: 14px 10px; font-size: 12px; color: var(--zwby-text3); text-align: center; line-height: 1.6; }
.zwby-modelready { display: flex; align-items: center; gap: 8px; padding: 8px 10px; border-radius: 9px; background: var(--zwby-hover); font-size: 12px; color: var(--zwby-text2); line-height: 1.5; }
.zwby-modelready .zwby-ico { color: var(--zwby-brand-text); }
.zwby-modelready b { color: var(--zwby-text); font-weight: 600; overflow-wrap: anywhere; }

/* ------------------------------- Wiki / Markdown ------------------------------- */
.zwby-wiki { display: grid; grid-template-columns: minmax(250px, 316px) minmax(0, 1fr); gap: 18px; align-items: start; }
.zwby-wiki__side { min-width: 0; display: flex; flex-direction: column; gap: 10px; position: sticky; top: 0; }
.zwby-cats { display: flex; flex-wrap: wrap; gap: 4px; padding: 4px; border-radius: 11px; background: color-mix(in srgb, var(--zwby-hover) 70%, transparent); }
.zwby-cat { display: inline-flex; align-items: center; gap: 4px; height: 26px; padding: 0 8px; border-radius: 8px; font-size: 12px; color: var(--zwby-text2); white-space: nowrap; }
.zwby-cat:hover { color: var(--zwby-text); background: color-mix(in srgb, var(--zwby-layer1) 55%, transparent); }
.zwby-cat.is-active { background: var(--zwby-layer1); color: var(--zwby-text); font-weight: 600; box-shadow: 0 1px 3px color-mix(in srgb, CanvasText 10%, transparent); }
.zwby-cat__count { font-size: 10px; color: var(--zwby-text3); font-variant-numeric: tabular-nums; }
.zwby-cat.is-active .zwby-cat__count { color: var(--zwby-brand-text); }
.zwby-pagelist { display: flex; flex-direction: column; gap: 5px; max-height: 560px; overflow-y: auto; padding-right: 2px; }
.zwby-pageitem { display: flex; flex-direction: column; gap: 3px; padding: 10px 11px; border-radius: 11px; border: 1px solid transparent; text-align: left; width: 100%; transition: background 0.14s ease, border-color 0.14s ease; }
.zwby-pageitem:hover { background: var(--zwby-hover); }
.zwby-pageitem.is-active { background: var(--zwby-layer1); border-color: color-mix(in srgb, var(--zwby-brand) 28%, var(--zwby-border)); box-shadow: 0 4px 14px -10px color-mix(in srgb, CanvasText 30%, transparent); }
.zwby-pageitem__title { font-size: 13px; font-weight: 600; line-height: 1.45; display: flex; align-items: flex-start; gap: 5px; overflow-wrap: anywhere; }
.zwby-pageitem__title .zwby-ico { color: var(--zwby-brand-text); margin-top: 3px; }
.zwby-pageitem__summary { font-size: 11.5px; color: var(--zwby-text3); line-height: 1.55; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.zwby-pageitem__meta { display: flex; align-items: center; flex-wrap: wrap; gap: 5px; margin-top: 3px; font-size: 10.5px; color: var(--zwby-text3); }
.zwby-pageitem__tags { display: flex; flex-wrap: wrap; gap: 3px; margin-top: 1px; }
.zwby-pageitem__tag { font-size: 10px; padding: 1px 5px; border-radius: 4px; background: var(--zwby-hover); color: var(--zwby-text3); }
.zwby-reader { min-width: 0; border: 1px solid var(--zwby-border); border-radius: var(--zwby-radius); background: color-mix(in srgb, var(--zwby-layer1) 93%, transparent); padding: 22px 26px 26px; }
.zwby-reader__top { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin-bottom: 9px; }
.zwby-reader__top .zwby-spacer { min-width: 0; }
.zwby-reader__title { font-family: var(--zwby-serif); font-size: 25px; font-weight: 700; line-height: 1.35; letter-spacing: 0.02em; overflow-wrap: anywhere; margin-bottom: 9px; }
.zwby-reader__meta { display: flex; flex-wrap: wrap; gap: 5px 14px; align-items: center; font-size: 11.5px; color: var(--zwby-text3); margin-bottom: 14px; }
.zwby-reader__meta .zwby-tags { margin-left: 2px; }
.zwby-reader__divider { height: 1px; background: linear-gradient(90deg, color-mix(in srgb, var(--zwby-brand) 38%, transparent), var(--zwby-border) 40%, transparent); margin: 0 0 16px; }
.zwby-reader__body { min-width: 0; }
.zwby-reader__foot { margin-top: 22px; padding-top: 14px; border-top: 1px solid var(--zwby-border); display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.zwby-reader__foot .zwby-caption { margin-right: auto; }
.zwby-reader__loading { padding: 8px 0; }
.zwby-versions { margin-top: 10px; }
.zwby-versions summary { cursor: pointer; font-size: 12px; color: var(--zwby-text2); list-style: none; display: inline-flex; align-items: center; gap: 5px; border-radius: 6px; padding: 2px 0; }
.zwby-versions summary::-webkit-details-marker { display: none; }
.zwby-versions summary:hover { color: var(--zwby-brand-text); }
.zwby-versions__list { margin-top: 6px; display: flex; flex-direction: column; gap: 3px; }
.zwby-version { display: flex; align-items: center; gap: 8px; font-size: 11.5px; color: var(--zwby-text3); padding: 3px 0; }
.zwby-version b { color: var(--zwby-text2); font-weight: 600; }

/* Markdown 渲染（全部 React 元素；不注入 HTML） */
.zwby-md { font-size: 14px; line-height: 1.85; color: var(--zwby-text); overflow-wrap: anywhere; }
.zwby-md > *:first-child { margin-top: 0; }
.zwby-md > *:last-child { margin-bottom: 0; }
.zwby-md h1, .zwby-md h2, .zwby-md h3, .zwby-md h4 { font-family: var(--zwby-serif); font-weight: 700; line-height: 1.4; letter-spacing: 0.015em; margin: 1.35em 0 0.55em; scroll-margin-top: 12px; }
.zwby-md h1 { font-size: 21px; padding-bottom: 6px; border-bottom: 1px solid var(--zwby-border); }
.zwby-md h2 { font-size: 18px; }
.zwby-md h3 { font-size: 15.5px; }
.zwby-md h4 { font-size: 14px; }
.zwby-md p { margin: 0.72em 0; }
.zwby-md ul, .zwby-md ol { margin: 0.65em 0; padding-left: 1.5em; }
.zwby-md li { margin: 0.28em 0; }
.zwby-md li > p { margin: 0.25em 0; }
.zwby-md li::marker { color: var(--zwby-brand-text); }
.zwby-md blockquote { margin: 0.95em 0; padding: 9px 14px; border-left: 3px solid var(--zwby-brand); background: color-mix(in srgb, var(--zwby-brand-soft) 55%, transparent); border-radius: 4px 10px 10px 4px; color: var(--zwby-text2); }
.zwby-md blockquote p { margin: 0.3em 0; }
.zwby-md code { font-family: var(--zwby-mono); font-size: 0.88em; padding: 2px 5px; border-radius: 5px; background: color-mix(in srgb, CanvasText 8%, transparent); border: 1px solid color-mix(in srgb, CanvasText 7%, transparent); overflow-wrap: anywhere; }
.zwby-md pre { margin: 0.9em 0; padding: 12px 14px; border-radius: 11px; background: color-mix(in srgb, CanvasText 7%, transparent); border: 1px solid var(--zwby-border); overflow-x: auto; line-height: 1.65; }
.zwby-md pre code { padding: 0; border: 0; background: transparent; font-size: 12px; white-space: pre; overflow-wrap: normal; }
.zwby-md a { color: var(--zwby-brand-text); text-decoration: underline; text-decoration-color: color-mix(in srgb, var(--zwby-brand) 40%, transparent); text-underline-offset: 3px; overflow-wrap: anywhere; }
.zwby-md a:hover { text-decoration-color: currentColor; }
.zwby-md hr { border: 0; height: 1px; background: var(--zwby-border); margin: 1.4em 0; }
.zwby-md strong { font-weight: 650; color: var(--zwby-text); }
.zwby-md em { font-style: italic; }
.zwby-md del { color: var(--zwby-text3); }
.zwby-md .zwby-cite-ref { display: inline-flex; align-items: center; justify-content: center; min-width: 18px; height: 18px; padding: 0 4px; margin: 0 2px; border-radius: 5px; font-family: var(--zwby-mono); font-size: 10px; font-weight: 600; color: var(--zwby-brand-text); background: var(--zwby-brand-soft); border: 1px solid color-mix(in srgb, var(--zwby-brand) 22%, transparent); vertical-align: 1px; cursor: pointer; }
.zwby-md .zwby-cite-ref:hover { background: var(--zwby-brand); color: var(--zwby-on-brand); }
.zwby-md .zwby-cite-ref[aria-disabled="true"] { cursor: default; opacity: 0.65; }
.zwby-md table { width: 100%; border-collapse: collapse; margin: 0.9em 0; font-size: 12.5px; display: table; }
.zwby-md .zwby-md__tablewrap { overflow-x: auto; margin: 0.9em 0; border: 1px solid var(--zwby-border); border-radius: 10px; }
.zwby-md .zwby-md__tablewrap table { margin: 0; }
.zwby-md th, .zwby-md td { border-bottom: 1px solid var(--zwby-border); padding: 7px 10px; text-align: left; vertical-align: top; }
.zwby-md th { font-weight: 600; background: color-mix(in srgb, var(--zwby-hover) 60%, transparent); white-space: nowrap; }
.zwby-md tr:last-child td { border-bottom: 0; }
.zwby-md .zwby-md__imgph { display: inline-flex; align-items: center; gap: 5px; padding: 2px 8px; border-radius: 6px; background: var(--zwby-hover); font-size: 12px; color: var(--zwby-text2); }
.zwby-citations { margin-top: 18px; padding-top: 13px; border-top: 1px dashed var(--zwby-border2); }
.zwby-citations__title { font-size: 12px; font-weight: 600; letter-spacing: 0.04em; color: var(--zwby-text2); display: flex; align-items: center; gap: 6px; margin-bottom: 8px; }
.zwby-citations__title .zwby-ico { color: var(--zwby-brand-text); }
.zwby-cites { display: flex; flex-direction: column; gap: 6px; }
.zwby-cite { display: flex; align-items: flex-start; gap: 9px; width: 100%; padding: 9px 10px; border-radius: 10px; border: 1px solid var(--zwby-border); background: color-mix(in srgb, var(--zwby-layer1) 65%, transparent); font-size: 12px; text-align: left; transition: border-color 0.14s ease, background 0.14s ease; }
button.zwby-cite:hover { border-color: var(--zwby-brand-border); background: var(--zwby-brand-soft); }
.zwby-cite__ref { flex: none; min-width: 24px; height: 22px; padding: 0 5px; border-radius: 6px; display: inline-flex; align-items: center; justify-content: center; font-family: var(--zwby-mono); font-size: 10.5px; font-weight: 600; background: var(--zwby-brand-soft); color: var(--zwby-brand-text); border: 1px solid color-mix(in srgb, var(--zwby-brand) 20%, transparent); }
.zwby-cite__body { flex: 1 1 auto; min-width: 0; }
.zwby-cite__path { font-family: var(--zwby-mono); font-size: 11px; color: var(--zwby-text2); overflow-wrap: anywhere; line-height: 1.45; display: flex; align-items: center; gap: 5px; flex-wrap: wrap; }
.zwby-cite__lines { font-size: 10.5px; color: var(--zwby-text3); }
.zwby-cite__quote { font-size: 11.5px; color: var(--zwby-text3); line-height: 1.6; margin-top: 3px; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.zwby-cite__open { flex: none; color: var(--zwby-text3); align-self: center; }
.zwby-editor { display: flex; flex-direction: column; gap: 12px; }
.zwby-editor__bar { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; font-size: 11.5px; color: var(--zwby-text3); }
.zwby-editor__bar .zwby-spacer { min-width: 0; }
.zwby-editor__preview { margin-top: 4px; padding: 14px 16px; border: 1px dashed var(--zwby-border2); border-radius: 12px; background: color-mix(in srgb, var(--zwby-hover) 35%, transparent); }
.zwby-editor__preview-label { font-size: 11px; letter-spacing: 0.08em; color: var(--zwby-text3); margin-bottom: 8px; display: flex; align-items: center; gap: 5px; }

/* 重复报告 */
.zwby-dedupe__summary { font-size: 13px; line-height: 1.65; color: var(--zwby-text2); margin-bottom: 10px; }
.zwby-dedupe__summary b { color: var(--zwby-text); }
.zwby-dupegroup { border: 1px solid var(--zwby-border); border-radius: 11px; padding: 10px 12px; margin-bottom: 8px; }
.zwby-dupegroup__head { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; font-size: 12px; margin-bottom: 6px; }
.zwby-dupefile { display: flex; align-items: flex-start; gap: 7px; font-size: 12px; padding: 4px 0; line-height: 1.5; }
.zwby-dupefile__tag { flex: none; font-size: 10px; padding: 1px 5px; border-radius: 4px; background: var(--zwby-success-soft); color: var(--zwby-success); margin-top: 1px; }
.zwby-dupefile__tag--dup { background: var(--zwby-warn-soft); color: var(--zwby-warn); }
.zwby-dupefile__path { font-family: var(--zwby-mono); font-size: 11.5px; overflow-wrap: anywhere; }

/* ------------------------------- 搜索 ------------------------------- */
.zwby-searchbox { position: relative; display: flex; align-items: center; gap: 8px; padding: 6px 6px 6px 14px; border-radius: 16px; border: 1px solid var(--zwby-border2); background: var(--zwby-layer1); box-shadow: 0 10px 30px -22px color-mix(in srgb, CanvasText 40%, transparent); transition: border-color 0.15s ease, box-shadow 0.15s ease; }
.zwby-searchbox:focus-within { border-color: var(--zwby-brand-border); box-shadow: 0 0 0 4px color-mix(in srgb, var(--zwby-brand) 12%, transparent), 0 10px 30px -22px color-mix(in srgb, CanvasText 40%, transparent); }
.zwby-searchbox__icon { color: var(--zwby-text3); flex: none; }
.zwby-searchbox__input { flex: 1 1 auto; min-width: 0; height: 40px; border: 0; background: transparent; outline: none; font-size: 15px; color: var(--zwby-text); padding: 0; }
.zwby-searchbox__input::placeholder { color: var(--zwby-text4); }
.zwby-searchbox__input:focus-visible { outline: none; }
.zwby-searchbox__clear { flex: none; }
.zwby-searchmeta { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; margin: 14px 0 12px; }
.zwby-searchmeta__left { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.zwby-searchmeta__right { font-size: 11.5px; color: var(--zwby-text3); }
.zwby-resultgroups { display: flex; flex-direction: column; gap: 14px; }
.zwby-resultgroup { padding: 14px 16px 10px; border-radius: var(--zwby-radius); border: 1px solid var(--zwby-border); background: color-mix(in srgb, var(--zwby-layer1) 90%, transparent); }
.zwby-resultgroup__head { display: flex; align-items: center; gap: 7px; margin-bottom: 7px; }
.zwby-resultgroup__icon { color: var(--zwby-brand-text); }
.zwby-resultgroup__title { font-family: var(--zwby-serif); font-size: 15px; font-weight: 700; letter-spacing: 0.03em; }
.zwby-resultgroup__count { font-size: 10.5px; color: var(--zwby-text3); font-variant-numeric: tabular-nums; background: var(--zwby-hover); padding: 1px 6px; border-radius: 999px; }
.zwby-resultgroup__hint { font-size: 11px; color: var(--zwby-text3); margin-left: auto; }
.zwby-result { display: block; width: 100%; text-align: left; padding: 9px 10px; margin: 0 -2px; border-radius: 10px; transition: background 0.14s ease; }
button.zwby-result:hover { background: var(--zwby-hover); }
div.zwby-result { cursor: default; }
.zwby-result__head { display: flex; align-items: flex-start; gap: 7px; }
.zwby-result__title { font-size: 13px; font-weight: 600; line-height: 1.5; display: flex; align-items: center; gap: 6px; flex-wrap: wrap; min-width: 0; overflow-wrap: anywhere; }
.zwby-result__title .zwby-ico { color: var(--zwby-brand-text); }
.zwby-result__open { margin-left: auto; flex: none; color: var(--zwby-text3); }
.zwby-result__snippet { font-size: 12px; color: var(--zwby-text2); line-height: 1.65; margin-top: 3px; overflow-wrap: anywhere; }
.zwby-result__path { font-family: var(--zwby-mono); font-size: 11px; color: var(--zwby-text3); margin-top: 3px; overflow-wrap: anywhere; line-height: 1.5; }
.zwby-result__meta { display: flex; align-items: center; gap: 5px 10px; flex-wrap: wrap; font-size: 11px; color: var(--zwby-text3); margin-top: 3px; }
.zwby-hits { margin-top: 5px; display: flex; flex-direction: column; gap: 2px; }
.zwby-hit { display: flex; align-items: flex-start; gap: 8px; padding: 5px 8px; border-radius: 7px; border: 0; width: 100%; text-align: left; font-size: 11.5px; color: var(--zwby-text2); line-height: 1.6; background: transparent; }
button.zwby-hit:hover { background: var(--zwby-hover); color: var(--zwby-text); }
.zwby-hit__line { flex: none; font-family: var(--zwby-mono); font-size: 10px; color: var(--zwby-text4); min-width: 34px; text-align: right; padding-top: 1px; font-variant-numeric: tabular-nums; }
.zwby-hit__text { flex: 1 1 auto; min-width: 0; overflow-wrap: anywhere; }
.zwby-hit__go { flex: none; color: var(--zwby-text4); opacity: 0; transition: opacity 0.12s ease; }
button.zwby-hit:hover .zwby-hit__go { opacity: 1; }
.zwby-search-empty { margin-top: 6px; }

/* ------------------------------- 待确认 ------------------------------- */
.zwby-drafts { display: grid; grid-template-columns: minmax(280px, 352px) minmax(0, 1fr); gap: 18px; align-items: start; }
.zwby-drafts__side { min-width: 0; display: flex; flex-direction: column; gap: 9px; }
.zwby-drafts__filters { display: flex; flex-direction: column; gap: 8px; }
.zwby-drafts__tabsrow { display: flex; align-items: center; gap: 8px; justify-content: space-between; flex-wrap: wrap; }
.zwby-kindfilters { display: flex; flex-wrap: wrap; gap: 5px; }
.zwby-draftlist { display: flex; flex-direction: column; gap: 7px; max-height: 640px; overflow-y: auto; padding-right: 2px; }
.zwby-draftcard { display: flex; flex-direction: column; gap: 5px; width: 100%; text-align: left; padding: 11px 12px; border-radius: 12px; border: 1px solid var(--zwby-border); background: color-mix(in srgb, var(--zwby-layer1) 88%, transparent); transition: border-color 0.14s ease, background 0.15s ease, box-shadow 0.15s ease; }
.zwby-draftcard:hover { border-color: var(--zwby-border2); background: var(--zwby-layer1); }
.zwby-draftcard.is-active { border-color: color-mix(in srgb, var(--zwby-brand) 42%, var(--zwby-border)); background: var(--zwby-layer1); box-shadow: 0 6px 20px -16px color-mix(in srgb, CanvasText 40%, transparent), inset 0 0 0 1px color-mix(in srgb, var(--zwby-brand) 16%, transparent); }
.zwby-draftcard__top { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.zwby-draftcard__time { margin-left: auto; font-size: 10.5px; color: var(--zwby-text3); white-space: nowrap; }
.zwby-draftcard__title { font-family: var(--zwby-serif); font-size: 14px; font-weight: 700; line-height: 1.45; letter-spacing: 0.01em; overflow-wrap: anywhere; }
.zwby-draftcard__excerpt { font-size: 11.5px; color: var(--zwby-text3); line-height: 1.6; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere; }
.zwby-draftcard__meta { display: flex; align-items: center; gap: 5px 10px; flex-wrap: wrap; font-size: 10.5px; color: var(--zwby-text3); margin-top: 1px; }
.zwby-draftcard__meta b { color: var(--zwby-text2); font-weight: 500; }
.zwby-draftcard__conf { display: inline-flex; align-items: center; gap: 4px; }
.zwby-confbar { display: inline-block; width: 26px; height: 4px; border-radius: 2px; background: var(--zwby-hover2); overflow: hidden; vertical-align: middle; margin-right: 2px; }
.zwby-confbar i { display: block; height: 100%; background: var(--zwby-brand); border-radius: 2px; }
.zwby-detail { min-width: 0; border: 1px solid var(--zwby-border); border-radius: var(--zwby-radius); background: color-mix(in srgb, var(--zwby-layer1) 93%, transparent); padding: 20px 22px 20px; }
.zwby-detail__head { display: flex; align-items: flex-start; gap: 8px; flex-wrap: wrap; margin-bottom: 8px; }
.zwby-detail__head .zwby-spacer { min-width: 0; }
.zwby-detail__title { font-family: var(--zwby-serif); font-size: 23px; font-weight: 700; line-height: 1.35; letter-spacing: 0.02em; overflow-wrap: anywhere; margin-bottom: 8px; }
.zwby-detail__meta { display: flex; flex-wrap: wrap; gap: 5px 14px; align-items: center; font-size: 11.5px; color: var(--zwby-text3); margin-bottom: 12px; }
.zwby-detail__meta .zwby-tags { margin-left: 2px; }
.zwby-detail__meta b { color: var(--zwby-text2); font-weight: 500; }
.zwby-detail__target { display: flex; align-items: flex-start; gap: 7px; padding: 8px 11px; border-radius: 9px; background: var(--zwby-hover); border: 1px solid var(--zwby-border); font-size: 12px; line-height: 1.55; color: var(--zwby-text2); margin-bottom: 12px; }
.zwby-detail__target .zwby-ico { color: var(--zwby-brand-text); margin-top: 2px; }
.zwby-detail__target b { color: var(--zwby-text); font-weight: 600; overflow-wrap: anywhere; }
.zwby-detail__section { margin-top: 14px; }
.zwby-detail__sectionhead { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 7px; flex-wrap: wrap; }
.zwby-detail__sectiontitle { font-size: 12.5px; font-weight: 600; display: flex; align-items: center; gap: 6px; }
.zwby-detail__sectiontitle .zwby-ico { color: var(--zwby-text3); }
.zwby-detail__readonly { padding: 12px 14px; border-radius: 11px; border: 1px dashed var(--zwby-border2); background: color-mix(in srgb, var(--zwby-hover) 35%, transparent); font-size: 13.5px; line-height: 1.8; white-space: pre-wrap; overflow-wrap: anywhere; color: var(--zwby-text); }
.zwby-detail__actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-top: 18px; padding-top: 14px; border-top: 1px solid var(--zwby-border); }
.zwby-detail__actions .zwby-spacer { min-width: 0; }
.zwby-detail__hint { font-size: 11.5px; color: var(--zwby-text3); margin-top: 8px; line-height: 1.55; display: flex; align-items: flex-start; gap: 5px; }
.zwby-detail__hint .zwby-ico { margin-top: 2px; flex: none; }
.zwby-detail__placeholder { display: flex; align-items: center; justify-content: center; min-height: 320px; }
.zwby-detail__loading { padding: 8px 0; }
.zwby-drafttags { display: flex; flex-wrap: wrap; gap: 0; }

/* ------------------------------- 设置 ------------------------------- */
.zwby-settings { max-width: 920px; display: flex; flex-direction: column; gap: 14px; }
.zwby-settings-card { padding: 18px 20px; }
.zwby-settings-card__head { display: flex; align-items: flex-start; gap: 10px; margin-bottom: 14px; }
.zwby-settings-card__icon { width: 34px; height: 34px; border-radius: 10px; display: grid; place-items: center; background: var(--zwby-brand-soft); color: var(--zwby-brand-text); flex: none; margin-top: 1px; }
.zwby-settings-card__title { font-family: var(--zwby-serif); font-size: 16px; font-weight: 700; letter-spacing: 0.02em; }
.zwby-settings-card__desc { font-size: 12px; color: var(--zwby-text3); margin-top: 2px; line-height: 1.55; }
.zwby-kvlist { display: flex; flex-direction: column; gap: 0; }
.zwby-kvrow { display: flex; align-items: flex-start; gap: 12px; padding: 8px 0; border-bottom: 1px dashed color-mix(in srgb, var(--zwby-border) 80%, transparent); font-size: 12.5px; }
.zwby-kvrow:last-child { border-bottom: 0; }
.zwby-kvrow__k { flex: none; width: 96px; color: var(--zwby-text3); padding-top: 1px; }
.zwby-kvrow__v { flex: 1 1 auto; min-width: 0; overflow-wrap: anywhere; display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.zwby-kvrow__v .zwby-mono { font-size: 11.5px; color: var(--zwby-text2); }
.zwby-storage-note { display: flex; align-items: flex-start; gap: 7px; font-size: 11.5px; color: var(--zwby-text3); line-height: 1.6; margin-top: 8px; }
.zwby-storage-note .zwby-ico { margin-top: 2px; flex: none; }
.zwby-savebar { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin-top: 16px; padding-top: 13px; border-top: 1px solid var(--zwby-border); }
.zwby-savebar__hint { font-size: 11.5px; color: var(--zwby-text3); margin-right: auto; }


/* ------------------------------- 响应式 ------------------------------- */
@media (max-width: 1120px) {
  .zwby-nav-btn { padding: 0 8px; font-size: 12.5px; }
  .zwby-top-search { width: 180px; flex-basis: 180px; }
  .zwby-brand-sub { display: none; }
  .zwby-hero { padding: 22px 22px; }
  .zwby-stats { grid-template-columns: repeat(5, minmax(0, 1fr)); }
  .zwby-stat__value { font-size: 25px; }
}
@media (max-width: 1000px) {
  .zwby-nav { display: none; }
  .zwby-mobilenav { display: block; }
  .zwby-kbswitch { display: none; }
  .zwby-overview-grid { grid-template-columns: 1fr; }
  .zwby-ai-layout { grid-template-columns: 1fr; }
  .zwby-ai-side { order: 2; }
  .zwby-wiki { grid-template-columns: 1fr; }
  .zwby-wiki__side { position: static; }
  .zwby-pagelist { max-height: 270px; }
  .zwby-drafts { grid-template-columns: 1fr; }
  .zwby-draftlist { max-height: 320px; }
}
@media (max-width: 860px) {
  .zwby-topbar-inner { padding: 8px 14px; gap: 8px; flex-wrap: wrap; }
  .zwby-top-search { display: none; }
  .zwby-top-searchbtn { display: inline-flex !important; }
  .zwby-top-actions { gap: 2px; }
  .zwby-view { padding: 18px 14px 48px; }
  .zwby-stats { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  .zwby-quick { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .zwby-taskgrid { grid-template-columns: repeat(auto-fill, minmax(170px, 1fr)); }
  .zwby-plan__stats { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .zwby-scan__stats { grid-template-columns: repeat(4, minmax(0, 1fr)); }
  .zwby-hero__title { font-size: 23px; }
  .zwby-pagehead__title { font-size: 22px; }
  .zwby-reader { padding: 16px 15px 20px; }
  .zwby-detail { padding: 15px 14px 16px; }
  .zwby-welcome__features { grid-template-columns: 1fr; gap: 8px; }
  .zwby-welcome__title { font-size: 27px; }
  .zwby-modal-layer { padding: 10px; }
  .zwby-modal-head { padding: 14px 12px 10px 16px; }
  .zwby-modal-body { padding: 4px 16px 14px; }
  .zwby-modal-foot { padding: 10px 16px 12px; }
  .zwby-source-config { grid-template-columns: 1fr; }
  .zwby-form-row { grid-template-columns: 1fr; }
  .zwby-radio-cards { grid-template-columns: 1fr; }
  .zwby-config-note { display: none; }
}
@media (max-width: 600px) {
  .zwby-brand-text strong { font-size: 15px; }
  .zwby-brand-mark { width: 30px; height: 30px; border-radius: 9px; }
  .zwby-top-ai span { display: none; }
  .zwby-top-ai { width: 34px; padding: 0; }
  .zwby-stats { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .zwby-stat__value { font-size: 24px; }
  .zwby-quick { grid-template-columns: 1fr 1fr; gap: 7px; }
  .zwby-quick__btn { padding: 10px; gap: 8px; }
  .zwby-quick__icon { width: 30px; height: 30px; }
  .zwby-quick__sub { display: none; }
  .zwby-pagehead { gap: 10px; margin-bottom: 14px; }
  .zwby-pagehead__title { font-size: 20px; }
  .zwby-pagehead__desc { font-size: 12.5px; margin-top: 4px; }
  .zwby-source-card__meta, .zwby-source-card__foot { padding-left: 0; }
  .zwby-source-card__actions { margin-left: auto; }
  .zwby-source-card__head { flex-wrap: wrap; }
  .zwby-scan__stats { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .zwby-taskgrid { grid-template-columns: 1fr 1fr; }
  .zwby-hero { padding: 18px 16px; border-radius: 15px; }
  .zwby-hero__title { font-size: 21px; }
  .zwby-toasts { right: 10px; bottom: 10px; left: 10px; max-width: none; align-items: stretch; }
  .zwby-card--pad { padding: 14px 14px; }
  .zwby-settings-card { padding: 14px 14px; }
  .zwby-empty { padding: 28px 14px; }
  .zwby-modal--full { height: auto; }
  .zwby-filescroll { max-height: 46vh; }
  .zwby-file-line__no { width: 40px; padding-right: 8px; }
  .zwby-result__open { display: none; }
  .zwby-topbar-inner { row-gap: 6px; }
}
@media (max-width: 420px) {
  .zwby-taskgrid { grid-template-columns: 1fr; }
  .zwby-quick { grid-template-columns: 1fr; }
}

/* ------------------------------- 动效 ------------------------------- */
@keyframes zwby-spin { to { transform: rotate(360deg); } }
@keyframes zwby-shimmer { 0% { background-position: 120% 0; } 100% { background-position: -80% 0; } }
@keyframes zwby-pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.35; } }
@keyframes zwby-fade { from { opacity: 0; } to { opacity: 1; } }
@keyframes zwby-rise { from { opacity: 0; transform: translateY(10px) scale(0.985); } to { opacity: 1; transform: none; } }
@keyframes zwby-pop { from { opacity: 0; transform: translateY(-4px) scale(0.98); } to { opacity: 1; transform: none; } }
@keyframes zwby-toastin { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: none; } }
@keyframes zwby-fadein { from { opacity: 0; } to { opacity: 1; } }
@keyframes zwby-breathe { 0%, 100% { transform: scale(1); } 50% { transform: scale(0.94); } }
@keyframes zwby-indeterminate { 0% { transform: translateX(-120%); } 100% { transform: translateX(280%); } }
.zwby-view, .zwby-welcome__inner { animation: zwby-fadein 0.22s ease; }
@media (prefers-reduced-motion: reduce) {
  .zwby-app *, .zwby-app *::before, .zwby-app *::after { animation-duration: 0.001ms !important; animation-iteration-count: 1 !important; transition-duration: 0.001ms !important; scroll-behavior: auto !important; }
}
/* ============ 知无不言 · 补全样式（AI 加工 / 来源 / 待确认 / 设置 / 全局） ============ */

/* ---- AI 加工 ---- */
.zwby-ai-grid { display: grid; grid-template-columns: minmax(0, 1fr) 312px; gap: 16px; align-items: start; margin-top: 14px; }
.zwby-ai-main { min-width: 0; display: flex; flex-direction: column; gap: 14px; }
.zwby-ai-side { min-width: 0; display: flex; flex-direction: column; gap: 14px; }
.zwby-ainotes { list-style: none; margin: 9px 0 0; padding: 0; display: flex; flex-direction: column; gap: 7px; }
.zwby-ainotes li { position: relative; padding-left: 13px; font-size: 12px; line-height: 1.65; color: var(--zwby-text2); }
.zwby-ainotes li::before { content: ''; position: absolute; left: 1px; top: 8px; width: 4px; height: 4px; border-radius: 50%; background: var(--zwby-brand); opacity: 0.75; }
.zwby-ainotes li b { font-weight: 600; color: var(--zwby-text); }
.zwby-banner-list { margin: 4px 0 0; padding-left: 16px; display: flex; flex-direction: column; gap: 3px; font-size: 12px; line-height: 1.55; }
.zwby-chips { display: flex; flex-wrap: wrap; gap: 6px; }
.zwby-chip__label { max-width: 190px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.zwby-chip__n { font-size: 10px; line-height: 1.4; font-variant-numeric: tabular-nums; padding: 1px 5px; border-radius: 5px; background: color-mix(in srgb, currentColor 12%, transparent); color: var(--zwby-text3); }
.zwby-chipskel { display: flex; flex-wrap: wrap; gap: 6px; }
.zwby-skel--chip { display: inline-block; height: 28px; width: 96px; border-radius: 8px; }

.zwby-task { position: relative; display: flex; align-items: flex-start; gap: 9px; padding: 10px 11px; border-radius: 11px; border: 1px solid var(--zwby-border); background: color-mix(in srgb, var(--zwby-layer1) 76%, transparent); text-align: left; min-width: 0; color: var(--zwby-text); transition: border-color 0.15s ease, background 0.15s ease, box-shadow 0.15s ease; }
.zwby-task:hover { border-color: var(--zwby-border2); background: var(--zwby-hover); }
.zwby-task.is-active { border-color: var(--zwby-brand-border); background: var(--zwby-brand-soft); box-shadow: inset 0 0 0 1px var(--zwby-brand-soft2); }
.zwby-task.is-locked { opacity: 0.6; cursor: not-allowed; }
.zwby-task__icon { width: 32px; height: 32px; border-radius: 9px; display: grid; place-items: center; background: var(--zwby-hover); color: var(--zwby-text2); flex: none; }
.zwby-task.is-active .zwby-task__icon { background: var(--zwby-brand); color: var(--zwby-on-brand); }
.zwby-task__body { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
.zwby-task__name { font-size: 13px; font-weight: 600; line-height: 1.35; }
.zwby-task__meta { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 6px; font-size: 10.5px; line-height: 1.4; color: var(--zwby-text3); }
.zwby-task__tag { display: inline-flex; align-items: center; height: 17px; padding: 0 5px; border-radius: 5px; background: var(--zwby-brand-soft); color: var(--zwby-brand-text); font-size: 10px; font-weight: 500; }
.zwby-task__tag.is-local { background: var(--zwby-hover); color: var(--zwby-text3); }
.zwby-task__eta { white-space: nowrap; }
.zwby-task__check { position: absolute; top: 7px; right: 7px; width: 17px; height: 17px; border-radius: 50%; display: grid; place-items: center; background: var(--zwby-brand); color: var(--zwby-on-brand); }
.zwby-task__lock { position: absolute; top: 8px; right: 8px; color: var(--zwby-text3); }
.zwby-task-desc { display: flex; gap: 7px; align-items: flex-start; padding: 9px 11px; border-radius: 10px; background: color-mix(in srgb, var(--zwby-brand-soft) 58%, transparent); border: 1px solid color-mix(in srgb, var(--zwby-brand) 16%, transparent); font-size: 12.5px; line-height: 1.65; color: var(--zwby-text2); margin: 10px 0 0; }
.zwby-task-desc .zwby-ico { color: var(--zwby-brand-text); margin-top: 2px; flex: none; }

/* ---- 处理计划 ---- */
.zwby-plan-empty { display: flex; align-items: flex-start; gap: 10px; padding: 12px 0 2px; }
.zwby-plan-empty__icon { width: 36px; height: 36px; border-radius: 10px; display: grid; place-items: center; background: var(--zwby-hover); color: var(--zwby-text3); flex: none; }
.zwby-plan-empty b { display: block; font-size: 13px; font-weight: 600; }
.zwby-plan-empty p { margin: 3px 0 0; }
.zwby-plan-loading { display: flex; align-items: flex-start; gap: 9px; padding: 10px 0 4px; font-size: 12.5px; line-height: 1.6; }
.zwby-plan-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
.zwby-plan-stat { padding: 9px 10px; border-radius: 10px; border: 1px solid var(--zwby-border); background: color-mix(in srgb, var(--zwby-layer1) 80%, transparent); min-width: 0; }
.zwby-plan-stat__label { display: flex; align-items: center; gap: 4px; font-size: 10.5px; color: var(--zwby-text3); line-height: 1.4; }
.zwby-plan-stat__value { display: flex; align-items: baseline; gap: 4px; margin-top: 3px; flex-wrap: wrap; }
.zwby-plan-stat__value b { font-family: var(--zwby-serif); font-size: 19px; font-weight: 700; line-height: 1.2; font-variant-numeric: tabular-nums; }
.zwby-plan-stat__value span { font-size: 10.5px; color: var(--zwby-text3); }
.zwby-plan-rows { display: flex; flex-direction: column; gap: 6px; margin-top: 11px; }
.zwby-plan-row { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; font-size: 12px; line-height: 1.55; }
.zwby-plan-row > span { flex: none; color: var(--zwby-text3); }
.zwby-plan-row > b { font-weight: 500; color: var(--zwby-text); text-align: right; overflow-wrap: anywhere; min-width: 0; }
.zwby-plan-row--col { flex-direction: column; align-items: stretch; gap: 4px; }
.zwby-plan-groups { display: flex; flex-wrap: wrap; gap: 5px; }
.zwby-plan-group { display: inline-flex; align-items: center; gap: 4px; padding: 3px 7px; border-radius: 6px; background: var(--zwby-hover); font-size: 11px; color: var(--zwby-text2); }
.zwby-plan-items { margin-top: 10px; font-size: 12px; }
.zwby-plan-items summary { cursor: pointer; color: var(--zwby-text2); padding: 3px 0; font-size: 12px; }
.zwby-plan-items ul { list-style: none; margin: 5px 0 0; padding: 0; display: flex; flex-direction: column; gap: 3px; max-height: 180px; overflow-y: auto; }
.zwby-plan-items li { display: flex; align-items: baseline; gap: 7px; padding: 3px 4px; border-radius: 6px; line-height: 1.5; }
.zwby-plan-items li:hover { background: var(--zwby-hover); }
.zwby-plan-items__n { flex: none; font-size: 10px; color: var(--zwby-text3); min-width: 18px; text-align: right; font-variant-numeric: tabular-nums; }
.zwby-plan-note { display: flex; align-items: flex-start; gap: 5px; margin-top: 8px; }
.zwby-plan-note .zwby-ico { margin-top: 2px; flex: none; }
.zwby-plan-foot { margin-top: 10px; padding-top: 9px; border-top: 1px dashed var(--zwby-border); display: flex; align-items: flex-start; gap: 6px; line-height: 1.55; }
.zwby-plan-foot .zwby-ico { margin-top: 2px; flex: none; }
.zwby-plan-block { display: inline-flex; align-items: center; gap: 5px; }
.zwby-plan-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; margin-top: 13px; }

/* ---- 任务进度 / 结果 / 历史 ---- */
.zwby-job.is-live { border-color: var(--zwby-brand-border); box-shadow: 0 18px 44px -30px color-mix(in srgb, var(--zwby-brand) 60%, transparent); }
.zwby-job.is-paused { border-color: color-mix(in srgb, var(--zwby-warn) 34%, var(--zwby-border)); }
.zwby-job__heading { min-width: 0; flex: 1 1 auto; }
.zwby-job__badge { font-weight: 500; }
.zwby-job__meta { display: flex; flex-wrap: wrap; align-items: center; gap: 3px 12px; font-size: 11.5px; color: var(--zwby-text3); margin-top: 4px; line-height: 1.5; }
.zwby-job__meta > span { display: inline-flex; align-items: center; gap: 4px; min-width: 0; }
.zwby-job__icon.is-running { background: var(--zwby-brand-soft); color: var(--zwby-brand-text); }
.zwby-job__icon.is-paused { background: var(--zwby-warn-soft); color: var(--zwby-warn); }
.zwby-job__icon.is-failed { background: var(--zwby-error-soft); color: var(--zwby-error); }
.zwby-job__icon.is-completed { background: var(--zwby-success-soft); color: var(--zwby-success); }
.zwby-job__icon.is-cancelled, .zwby-job__icon.is-queued { background: var(--zwby-hover); color: var(--zwby-text3); }
.zwby-job__numbers { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 10px; margin-top: 7px; font-size: 11.5px; color: var(--zwby-text3); }
.zwby-job__num b { color: var(--zwby-text); font-weight: 600; font-variant-numeric: tabular-nums; }
.zwby-job__num--failed, .zwby-job__num--failed b { color: var(--zwby-error); }
.zwby-job__pct { margin-left: auto; font-family: var(--zwby-serif); font-size: 15px; font-weight: 700; color: var(--zwby-brand-text); font-variant-numeric: tabular-nums; }
.zwby-job__current { align-items: baseline; flex-wrap: nowrap; }
.zwby-job__current-label { flex: none; font-size: 10.5px; letter-spacing: 0.06em; color: var(--zwby-text3); background: var(--zwby-hover); border-radius: 5px; padding: 1px 6px; white-space: nowrap; }
.zwby-job__current-text { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--zwby-text2); }
.zwby-job__paused { display: flex; align-items: flex-start; gap: 6px; margin-top: 9px; padding: 8px 10px; border-radius: 9px; background: var(--zwby-warn-soft); color: var(--zwby-warn); font-size: 12px; line-height: 1.55; }
.zwby-job__paused .zwby-ico { margin-top: 2px; flex: none; }
.zwby-result-chips { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 8px; }
.zwby-result-chip { display: inline-flex; align-items: baseline; gap: 5px; padding: 5px 9px; border-radius: 8px; background: var(--zwby-hover); border: 1px solid var(--zwby-border); font-size: 11.5px; color: var(--zwby-text3); }
.zwby-result-chip b { font-family: var(--zwby-serif); font-size: 15px; font-weight: 700; color: var(--zwby-text); font-variant-numeric: tabular-nums; }
.zwby-job__drafts { margin-top: 10px; display: flex; flex-direction: column; gap: 4px; }
.zwby-job__draft { display: flex; align-items: center; gap: 7px; width: 100%; text-align: left; padding: 7px 9px; border-radius: 9px; border: 1px solid var(--zwby-border); background: var(--zwby-layer1); font-size: 12.5px; color: var(--zwby-text); transition: background 0.14s ease, border-color 0.14s ease; }
.zwby-job__draft:hover { background: var(--zwby-hover); border-color: var(--zwby-border2); }
.zwby-job__draft .zwby-ico { margin-left: auto; color: var(--zwby-text3); flex: none; }
.zwby-job__draft-title { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; }
.zwby-job__failed { margin-top: 10px; font-size: 12px; color: var(--zwby-text2); }
.zwby-job__failed summary { cursor: pointer; color: var(--zwby-text2); font-size: 12px; padding: 3px 0; }
.zwby-job__failed ul { list-style: none; margin: 4px 0 0; padding: 0 0 0 2px; display: flex; flex-direction: column; gap: 5px; max-height: 220px; overflow-y: auto; }
.zwby-job__failed li { display: flex; flex-direction: column; gap: 1px; padding: 6px 8px; border-radius: 7px; background: color-mix(in srgb, var(--zwby-error-soft) 42%, transparent); line-height: 1.5; }
.zwby-job__failed em { font-style: normal; color: var(--zwby-error); font-size: 11.5px; overflow-wrap: anywhere; }
.zwby-job__jump { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 11px; }
.zwby-joblist { list-style: none; margin: 4px 0 0; padding: 0; display: flex; flex-direction: column; gap: 3px; max-height: 380px; overflow-y: auto; }
.zwby-jobrow { display: flex; align-items: flex-start; gap: 8px; width: 100%; text-align: left; padding: 8px 9px; border-radius: 9px; border: 1px solid transparent; color: var(--zwby-text); transition: background 0.14s ease, border-color 0.14s ease; }
.zwby-jobrow:hover { background: var(--zwby-hover); }
.zwby-jobrow.is-current { background: var(--zwby-brand-soft); border-color: color-mix(in srgb, var(--zwby-brand) 30%, transparent); }
.zwby-jobrow__icon { flex: none; width: 24px; height: 24px; display: grid; place-items: center; color: var(--zwby-text3); }
.zwby-jobrow__body { min-width: 0; flex: 1 1 auto; display: flex; flex-direction: column; gap: 2px; }
.zwby-jobrow__title { display: flex; align-items: center; gap: 5px; font-size: 12.5px; font-weight: 600; }
.zwby-jobrow__name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.zwby-jobrow__meta { font-size: 10.5px; color: var(--zwby-text3); line-height: 1.5; overflow-wrap: anywhere; }

/* ---- 来源 ---- */
.zwby-sources { display: flex; flex-direction: column; gap: 10px; margin-top: 14px; }
.zwby-source { border: 1px solid var(--zwby-border); background: var(--zwby-layer1); border-radius: var(--zwby-radius); padding: 15px 17px; transition: border-color 0.15s ease, background 0.15s ease; cursor: pointer; }
.zwby-source:hover { border-color: var(--zwby-border2); }
.zwby-source.is-missing { border-color: color-mix(in srgb, var(--zwby-error) 32%, var(--zwby-border)); }
.zwby-source.is-active { border-color: var(--zwby-brand); background: color-mix(in srgb, var(--zwby-brand-soft) 42%, var(--zwby-layer1)); box-shadow: 0 0 0 1px var(--zwby-brand-border); }
.zwby-source__head { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px 14px; flex-wrap: wrap; }
.zwby-source__titlewrap { display: flex; align-items: flex-start; gap: 10px; min-width: 0; flex: 1 1 300px; padding: 0; border: 0; background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer; border-radius: 10px; }
.zwby-source__titlewrap:hover .zwby-source__basename { color: var(--zwby-brand-text); }
.zwby-source__titlewrap:focus-visible { outline: 2px solid var(--zwby-brand); outline-offset: 2px; }
.zwby-source__icon { width: 38px; height: 38px; border-radius: 11px; display: grid; place-items: center; background: var(--zwby-hover); color: var(--zwby-text2); flex: none; }
.zwby-source__icon.is-dir { background: var(--zwby-brand-soft); color: var(--zwby-brand-text); }
.zwby-source__titles { min-width: 0; flex: 1 1 auto; }
.zwby-source__name { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.zwby-source__basename { font-size: 14.5px; font-weight: 600; line-height: 1.45; overflow-wrap: anywhere; }
.zwby-source__path { font-size: 11.5px; color: var(--zwby-text3); margin-top: 4px; line-height: 1.55; overflow-wrap: anywhere; }
.zwby-source__actions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; flex: none; }
.zwby-source__stats { display: flex; flex-wrap: wrap; gap: 6px; margin: 12px 0 10px; }
.zwby-source__viewhint { margin-left: auto; display: inline-flex; align-items: center; gap: 4px; font-size: 11.5px; color: var(--zwby-brand-text); opacity: 0.88; align-self: center; }
.zwby-ministat { display: inline-flex; align-items: baseline; gap: 5px; padding: 4px 9px; border-radius: 8px; background: color-mix(in srgb, var(--zwby-layer2) 60%, transparent); border: 1px solid var(--zwby-border); font-size: 11px; color: var(--zwby-text3); line-height: 1.5; }
.zwby-ministat b { font-family: var(--zwby-serif); font-size: 15px; font-weight: 700; color: var(--zwby-text); font-variant-numeric: tabular-nums; }
.zwby-ministat--warn b { color: var(--zwby-warn); }
.zwby-ministat--danger b { color: var(--zwby-error); }
.zwby-ministat--brand b { color: var(--zwby-brand-text); }
.zwby-source__foot { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 14px; padding-top: 9px; border-top: 1px dashed var(--zwby-border); }
.zwby-source__meta { display: inline-flex; align-items: flex-start; gap: 4px; font-size: 11.5px; color: var(--zwby-text3); line-height: 1.5; min-width: 0; overflow-wrap: anywhere; }
.zwby-source__meta .zwby-ico { margin-top: 2px; flex: none; }
.zwby-source__missing { display: flex; align-items: flex-start; gap: 7px; margin-top: 10px; padding: 8px 10px; border-radius: 9px; background: var(--zwby-error-soft); color: var(--zwby-error); font-size: 12px; line-height: 1.55; }
.zwby-source__missing .zwby-ico { margin-top: 2px; flex: none; }
.zwby-source-summary { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 14px; font-size: 12px; color: var(--zwby-text3); padding: 2px 2px 10px; }
.zwby-source-summary__item { display: inline-flex; align-items: baseline; gap: 4px; }
.zwby-source-summary__item b { color: var(--zwby-text); font-family: var(--zwby-serif); font-size: 15px; font-weight: 700; font-variant-numeric: tabular-nums; }
.zwby-note { display: flex; align-items: flex-start; gap: 8px; margin-top: 14px; padding: 11px 13px; border-radius: 11px; background: color-mix(in srgb, var(--zwby-layer2) 50%, transparent); border: 1px dashed var(--zwby-border); color: var(--zwby-text3); }
.zwby-note > .zwby-ico { margin-top: 2px; flex: none; }
.zwby-note__title { font-size: 12px; font-weight: 600; color: var(--zwby-text2); }
.zwby-note__text { font-size: 11.5px; line-height: 1.65; margin-top: 2px; }
.zwby-fs__enterbtn, button.zwby-fs__name { flex: 1 1 auto; min-width: 0; text-align: left; height: auto; padding: 0; background: transparent; border: 0; color: inherit; font: inherit; font-size: inherit; cursor: pointer; border-radius: 6px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.zwby-fs__enterbtn:hover { color: var(--zwby-brand-text); }

/* ---- 来源文件列表卡片 ---- */
.zwby-filelistcard { margin-top: 14px; }
.zwby-filelistcard__q { width: 220px; max-width: 100%; flex: 0 1 220px; }
.zwby-filelist { display: flex; flex-direction: column; gap: 2px; margin-top: 2px; }
.zwby-filerow { display: flex; align-items: center; gap: 2px; width: 100%; padding: 2px 4px 2px 2px; border-radius: 9px; border: 1px solid transparent; color: var(--zwby-text); transition: background 0.14s ease, border-color 0.14s ease; min-width: 0; }
.zwby-filerow:hover { background: var(--zwby-hover); border-color: var(--zwby-border); }
.zwby-filerow__open { display: flex; align-items: center; gap: 9px; flex: 1 1 auto; min-width: 0; padding: 5px 6px; border: 0; border-radius: 7px; background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer; }
.zwby-filerow__open:focus-visible { outline: 2px solid var(--zwby-brand); outline-offset: -2px; }
.zwby-filerow__remove { flex: none; width: 30px; padding: 0; color: var(--zwby-text4); }
.zwby-filerow__remove:hover { color: var(--zwby-error); background: var(--zwby-error-soft); }
.zwby-filerow__icon { flex: none; width: 26px; height: 26px; border-radius: 7px; display: grid; place-items: center; background: var(--zwby-hover); color: var(--zwby-text3); }
.zwby-filerow__main { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
.zwby-filerow__name { font-size: 12.5px; font-weight: 500; line-height: 1.45; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.zwby-filerow__path { font-size: 10.5px; color: var(--zwby-text3); line-height: 1.45; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.zwby-filerow__lines, .zwby-filerow__size { display: none; }
.zwby-filerow__meta { flex: none; display: inline-flex; align-items: center; gap: 5px; font-size: 10.5px; color: var(--zwby-text3); white-space: nowrap; }
.zwby-filerow__meta .zwby-ico { color: var(--zwby-text4); }
.zwby-filelist__more { display: flex; justify-content: center; padding-top: 6px; }
.zwby-filetools { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.zwby-filefilter { display: flex; align-items: center; gap: 6px 8px; flex-wrap: wrap; margin: 0 0 6px; padding: 8px 10px; border: 1px solid var(--zwby-brand-border); border-radius: 10px; background: var(--zwby-brand-soft); font-size: 12px; color: var(--zwby-brand-text); }
.zwby-filefilter__label { color: var(--zwby-text2); }
.zwby-filefilter__name { font-weight: 600; overflow-wrap: anywhere; }
.zwby-filefilter__path { font-size: 11px; color: var(--zwby-text3); flex: 1 1 160px; min-width: 0; overflow-wrap: anywhere; }
.zwby-filefilter__count { font-size: 11.5px; white-space: nowrap; }
.zwby-filefilter__all { margin-left: auto; }
.zwby-filelist__empty { padding: 18px 8px; text-align: center; font-size: 12px; color: var(--zwby-text3); }
.zwby-batchbar__left input[type="checkbox"], .zwby-filerow input[type="checkbox"] { width: 14px; height: 14px; accent-color: var(--zwby-brand); margin: 0; flex: none; cursor: pointer; }
.zwby-batchbar__tip { font-size: 11px; color: var(--zwby-text4); }
.zwby-filerow { user-select: none; -webkit-user-select: none; }
.zwby-filerow.is-dragging { background: var(--zwby-brand-soft); border-color: var(--zwby-brand-border); }
.zwby-batchbar { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; padding: 7px 4px; font-size: 11.5px; color: var(--zwby-text3); }
.zwby-batchbar__left, .zwby-batchbar__actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.zwby-filerow.is-selected { background: var(--zwby-brand-soft); border-color: var(--zwby-brand-border); }
.zwby-batchlist { max-height: 180px; overflow-y: auto; background: var(--zwby-bg-soft); border: 1px solid var(--zwby-border); border-radius: 8px; padding: 8px 10px; font-size: 11px; line-height: 1.6; }
.zwby-batchlist__item { overflow-wrap: anywhere; }

/* ---- 页面标题区 ---- */
.zwby-view-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px 16px; flex-wrap: wrap; margin-bottom: 4px; }
.zwby-view__head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px 16px; flex-wrap: wrap; margin-bottom: 4px; }
.zwby-view-title, .zwby-view__title { font-family: var(--zwby-serif); font-size: 24px; font-weight: 700; letter-spacing: 0.02em; line-height: 1.3; color: var(--zwby-text); }
.zwby-view-sub { font-size: 12.5px; color: var(--zwby-text3); line-height: 1.65; margin-top: 6px; max-width: 660px; }
.zwby-view__sub { display: inline-block; margin-left: 8px; font-family: var(--zwby-sans, inherit); font-size: 12px; font-weight: 400; color: var(--zwby-text3); letter-spacing: 0; vertical-align: 2px; }
.zwby-view-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; flex: none; }
.zwby-view--ai { max-width: 1260px; }
.zwby-page { min-width: 0; }

/* ---- 通用小件 ---- */
.zwby-count { display: inline-flex; align-items: center; justify-content: center; min-width: 20px; height: 19px; padding: 0 6px; border-radius: 999px; background: var(--zwby-hover); color: var(--zwby-text3); font-family: var(--zwby-mono); font-size: 10.5px; font-weight: 600; font-variant-numeric: tabular-nums; vertical-align: 1px; letter-spacing: 0; }
.zwby-count--warn { background: var(--zwby-warn-soft); color: var(--zwby-warn); }
.zwby-ellipsis { display: inline-block; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; vertical-align: bottom; }
.zwby-lead { font-size: 13px; line-height: 1.75; color: var(--zwby-text2); margin: 10px 0 2px; }
.zwby-linkbtn { display: inline; height: auto; padding: 0 2px; background: transparent; border: 0; color: var(--zwby-brand-text); font-size: inherit; line-height: inherit; text-decoration: underline; text-decoration-style: dotted; text-underline-offset: 3px; border-radius: 4px; cursor: pointer; }
.zwby-linkbtn:hover { color: var(--zwby-brand); text-decoration-style: solid; }
.zwby-label__aside { margin-left: 6px; font-weight: 400; color: var(--zwby-text3); font-size: 11px; letter-spacing: 0; }
.zwby-label-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
.zwby-field--nested { margin-top: 4px; padding-left: 12px; border-left: 2px solid var(--zwby-brand-soft2); }
.zwby-switch__label { font-size: 12.5px; color: var(--zwby-text2); line-height: 1.45; }
.zwby-text-danger { color: var(--zwby-error) !important; }
.zwby-md__badlink { color: var(--zwby-text3); border-bottom: 1px dotted var(--zwby-border2); cursor: help; }
.zwby-inline-err { display: flex; align-items: flex-start; gap: 6px; padding: 8px 10px; border-radius: 9px; background: var(--zwby-error-soft); color: var(--zwby-error); font-size: 12px; line-height: 1.55; }
.zwby-inline-loading { display: flex; align-items: center; gap: 7px; padding: 8px 2px; font-size: 12px; color: var(--zwby-text3); line-height: 1.5; }
.zwby-kbicon { display: block; flex: none; }
.zwby-boot__brand { font-family: var(--zwby-serif); font-size: 21px; font-weight: 700; letter-spacing: 0.1em; color: var(--zwby-text); }
.zwby-boot__line { display: flex; align-items: center; gap: 7px; font-size: 12px; color: var(--zwby-text3); letter-spacing: 0.04em; line-height: 1.5; }
.zwby-boot__mark--err { background: var(--zwby-error); }
.zwby-btn--dangerhint { color: var(--zwby-text3); }
.zwby-btn--dangerhint:hover { color: var(--zwby-error); background: var(--zwby-error-soft); }
.zwby-pollbar { position: relative; z-index: 20; max-width: 1200px; margin: 0 auto; padding: 8px 24px 0; }
.zwby-draftlistwrap { min-height: 100px; }
.zwby-drafts__main { min-width: 0; }
.zwby-skel-stack { display: flex; flex-direction: column; gap: 8px; padding: 4px 0; }
.zwby-skel-stack .zwby-skel { margin: 0; }
.zwby-modal-note { margin-top: 10px; font-size: 11.5px; color: var(--zwby-text3); line-height: 1.6; }

/* ---- 设置 ---- */
.zwby-settings { display: flex; flex-direction: column; gap: 14px; margin-top: 14px; }
.zwby-settings__card { margin: 0; }
.zwby-settings__head { display: flex; align-items: flex-start; gap: 10px; margin-bottom: 14px; }
.zwby-settings__icon { width: 34px; height: 34px; border-radius: 10px; display: grid; place-items: center; background: var(--zwby-brand-soft); color: var(--zwby-brand-text); flex: none; }
.zwby-settings__heading { min-width: 0; }
.zwby-settings__title { font-family: var(--zwby-serif); font-size: 16px; font-weight: 700; letter-spacing: 0.02em; line-height: 1.4; color: var(--zwby-text); }
.zwby-settings__desc { font-size: 11.5px; color: var(--zwby-text3); line-height: 1.6; margin-top: 3px; }
.zwby-settings__foot { display: flex; align-items: center; justify-content: flex-end; gap: 10px; flex-wrap: wrap; margin-top: 14px; padding-top: 12px; border-top: 1px dashed var(--zwby-border); }
.zwby-settings__foot > .zwby-hint { margin-right: auto; }
.zwby-pathrow { display: flex; align-items: center; gap: 6px; }
.zwby-pathrow .zwby-input { flex: 1 1 auto; min-width: 0; }
.zwby-pathcode { font-size: 12px; }
.zwby-modelnow { display: flex; align-items: flex-start; gap: 10px; padding: 11px 12px; border-radius: 11px; border: 1px solid var(--zwby-border); background: color-mix(in srgb, var(--zwby-layer2) 50%, transparent); flex-wrap: wrap; }
.zwby-modelnow__icon { width: 30px; height: 30px; border-radius: 9px; display: grid; place-items: center; background: var(--zwby-brand-soft); color: var(--zwby-brand-text); flex: none; }
.zwby-modelnow__body { flex: 1 1 200px; min-width: 0; }
.zwby-modelnow__label { font-size: 10.5px; color: var(--zwby-text3); letter-spacing: 0.04em; }
.zwby-modelnow__value { display: flex; align-items: center; flex-wrap: wrap; gap: 4px; margin-top: 3px; font-size: 13px; font-weight: 600; line-height: 1.5; overflow-wrap: anywhere; }
.zwby-modelnow__sep { color: var(--zwby-text4); font-weight: 400; }
.zwby-modelnow__effective { flex: 1 1 100%; display: flex; align-items: center; flex-wrap: wrap; gap: 5px; padding-top: 8px; margin-top: 2px; border-top: 1px dashed var(--zwby-border); font-size: 11.5px; color: var(--zwby-text3); line-height: 1.5; overflow-wrap: anywhere; }
.zwby-modelnow__effective .zwby-ico { color: var(--zwby-brand-text); }

/* 单选：AI 加工是 button，设置里是 label + 隐藏 input */
.zwby-radio-group { display: flex; flex-direction: column; gap: 8px; margin-top: 12px; }
.zwby-radio-row { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.zwby-radio { position: relative; display: flex; align-items: flex-start; gap: 9px; width: 100%; min-width: 0; height: auto; padding: 10px 11px; border-radius: 11px; border: 1px solid var(--zwby-border2); background: var(--zwby-layer1); color: var(--zwby-text); font: inherit; font-size: 12.5px; text-align: left; cursor: pointer; transition: border-color 0.15s ease, background 0.15s ease, box-shadow 0.15s ease; }
.zwby-radio:hover { background: var(--zwby-hover); }
.zwby-radio.is-on { border-color: var(--zwby-brand-border); background: var(--zwby-brand-soft); box-shadow: inset 0 0 0 1px var(--zwby-brand-soft2); }
.zwby-radio:focus-visible { outline: 2px solid var(--zwby-brand); outline-offset: 2px; }
.zwby-radio input[type="radio"] { position: absolute; opacity: 0; width: 1px; height: 1px; margin: 0; pointer-events: none; }
.zwby-radio:has(input:focus-visible) { outline: 2px solid var(--zwby-brand); outline-offset: 2px; }
.zwby-radio__dot { flex: none; width: 16px; height: 16px; margin-top: 1px; border-radius: 50%; border: 1.5px solid var(--zwby-border2); display: grid; place-items: center; background: var(--zwby-layer1); transition: border-color 0.15s ease; }
.zwby-radio.is-on .zwby-radio__dot { border-color: var(--zwby-brand); }
.zwby-radio__dot > span { width: 8px; height: 8px; border-radius: 50%; background: var(--zwby-brand); }
.zwby-radio__body { min-width: 0; flex: 1 1 auto; display: flex; flex-direction: column; gap: 2px; }
.zwby-radio__body b { font-size: 12.5px; font-weight: 600; line-height: 1.45; }
.zwby-radio__body small { font-size: 11px; color: var(--zwby-text3); line-height: 1.55; }
.zwby-radio__text { min-width: 0; flex: 1 1 auto; display: flex; flex-direction: column; gap: 2px; }
.zwby-radio__title { display: flex; align-items: center; flex-wrap: wrap; gap: 5px; font-size: 12.5px; font-weight: 600; line-height: 1.45; }
.zwby-radio__tag { font-style: normal; font-size: 10px; font-weight: 500; line-height: 1.5; padding: 1px 5px; border-radius: 5px; background: var(--zwby-brand-soft); color: var(--zwby-brand-text); }
.zwby-radio__tag--plain { background: var(--zwby-hover); color: var(--zwby-text3); }
.zwby-radio__desc { font-size: 11px; color: var(--zwby-text3); line-height: 1.55; }

/* ---- 响应式补丁 ---- */
@media (max-width: 1000px) {
  .zwby-ai-grid { grid-template-columns: 1fr; }
  .zwby-ai-side { order: 2; }
}
@media (max-width: 860px) {
  .zwby-plan-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .zwby-radio-row { grid-template-columns: 1fr; }
  .zwby-view-title, .zwby-view__title { font-size: 21px; }
  .zwby-source { padding: 13px 14px; }
}
@media (max-width: 600px) {
  .zwby-plan-grid { grid-template-columns: 1fr; }
  .zwby-view-head, .zwby-view__head { flex-direction: column; align-items: stretch; }
  .zwby-view-actions { width: 100%; }
  .zwby-view__sub { display: block; margin-left: 0; margin-top: 3px; }
  .zwby-source__actions { width: 100%; }
  .zwby-filelistcard__q { flex: 1 1 100%; width: 100%; }
  .zwby-pollbar { padding: 8px 14px 0; }
}

/* =====================================================================
 * 视觉焕新 · 编辑感排版与推荐流程
 * 取「电子杂志 × 墨」的编辑气质：无衬线 UI 标题、轻字重大数字、
 * 衬线阅读正文；只调字体、字距、层级与节奏，不改布局骨架，沿用 DSH 主题色。
 * ===================================================================== */
.zwby-app {
  --zwby-sans: "Inter", "Segoe UI Variable Text", "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei UI", "Microsoft YaHei", "Noto Sans SC", system-ui, sans-serif;
  --zwby-display: "Inter", "Segoe UI Variable Display", "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei UI", "Microsoft YaHei", system-ui, sans-serif;
  --zwby-serif-read: "Source Serif 4", "Source Han Serif SC", "Noto Serif SC", "Songti SC", "STSong", "SimSun", "宋体", Georgia, serif;
  --zwby-serif: var(--zwby-display);
  --zwby-mono: "JetBrains Mono", "IBM Plex Mono", "Cascadia Code", "Cascadia Mono", Consolas, "SFMono-Regular", Menlo, monospace;
  --zwby-rule: color-mix(in srgb, CanvasText 9%, transparent);
  font-family: var(--zwby-sans);
  font-size: 14px;
  line-height: 1.6;
  letter-spacing: 0.005em;
  -webkit-font-smoothing: antialiased;
  text-rendering: optimizeLegibility;
  text-spacing-trim: normal;
  background:
    radial-gradient(1100px 480px at 6% -12%, color-mix(in srgb, var(--zwby-brand) 8%, transparent), transparent 70%),
    radial-gradient(880px 420px at 102% -4%, color-mix(in srgb, var(--zwby-brand) 5%, transparent), transparent 72%),
    linear-gradient(180deg, color-mix(in srgb, var(--zwby-layer1) 34%, transparent), transparent 260px),
    var(--zwby-bg);
}
.zwby-app::before { content: ""; position: absolute; left: 0; right: 0; top: 0; height: 2px; z-index: 40; pointer-events: none; background: linear-gradient(90deg, transparent, color-mix(in srgb, var(--zwby-brand) 70%, transparent) 22%, color-mix(in srgb, var(--zwby-brand) 70%, transparent) 78%, transparent); opacity: 0.55; }
.zwby-app input, .zwby-app textarea, .zwby-app select { font-family: var(--zwby-sans); letter-spacing: inherit; }
.zwby-app button { letter-spacing: inherit; }

/* 品牌与页头：更轻的字重、更紧的字距，标题不做中文正字距 */
.zwby-brand-mark { border-radius: 11px; }
.zwby-brand-text strong { font-family: var(--zwby-display); font-size: 16px; font-weight: 650; letter-spacing: 0.02em; }
.zwby-brand-sub { font-size: 10px; letter-spacing: 0.1em; color: var(--zwby-text3); }
.zwby-view { padding: 28px 28px 64px; }
.zwby-view-title, .zwby-view__title { font-family: var(--zwby-display); font-size: 26px; font-weight: 650; letter-spacing: -0.005em; line-height: 1.25; }
.zwby-view-sub { font-size: 12.5px; line-height: 1.65; color: var(--zwby-text3); margin-top: 6px; max-width: 70ch; }
.zwby-pagehead { margin-bottom: 22px; }
.zwby-pagehead__title { font-family: var(--zwby-display); font-size: 26px; font-weight: 650; letter-spacing: -0.005em; line-height: 1.25; }
.zwby-pagehead__desc { font-size: 13px; line-height: 1.65; color: var(--zwby-text2); }

/* 卡片：更克制的描边、柔和的层级阴影与悬停反馈 */
.zwby-card { border: 1px solid var(--zwby-rule); border-radius: 16px; background: color-mix(in srgb, var(--zwby-layer1) 94%, transparent); box-shadow: 0 1px 0 color-mix(in srgb, Canvas 30%, transparent) inset, 0 10px 28px -22px color-mix(in srgb, CanvasText 34%, transparent); }
.zwby-card--pad { padding: 18px 20px; }
.zwby-card-head { margin-bottom: 12px; }
.zwby-card-title { font-family: var(--zwby-display); font-size: 14px; font-weight: 640; letter-spacing: 0.005em; gap: 7px; }

/* 大数字与统计：轻字重、等宽数字、更明确的标签层级 */
.zwby-stat { border-radius: 15px; border-color: var(--zwby-rule); background: color-mix(in srgb, var(--zwby-layer1) 90%, transparent); padding: 15px 15px 14px; }
.zwby-stat__value { font-family: var(--zwby-display); font-size: 30px; font-weight: 560; letter-spacing: -0.02em; line-height: 1.12; }
.zwby-stat__top { font-size: 12px; letter-spacing: 0.04em; color: var(--zwby-text3); font-weight: 500; }
.zwby-scanstat__value { font-family: var(--zwby-display); font-weight: 560; letter-spacing: -0.015em; font-size: 22px; }
.zwby-planstat__value { font-family: var(--zwby-display); font-weight: 580; letter-spacing: -0.012em; font-size: 20px; }
.zwby-plan-stat__value b { font-family: var(--zwby-display); font-weight: 580; font-size: 20px; }
.zwby-result-chip b, .zwby-ministat b, .zwby-source-summary__item b, .zwby-source-stats b { font-family: var(--zwby-display); font-weight: 600; font-variant-numeric: tabular-nums; }
.zwby-job__pct { font-family: var(--zwby-display); font-weight: 600; letter-spacing: -0.01em; }

/* Hero 与欢迎页：杂志封面式的编辑感 */
.zwby-hero { border-radius: 20px; padding: 30px 30px 28px; border-color: var(--zwby-rule); background: linear-gradient(118deg, color-mix(in srgb, var(--zwby-brand) 11%, var(--zwby-layer1)), color-mix(in srgb, var(--zwby-layer1) 95%, transparent) 60%), var(--zwby-layer1); }
.zwby-hero__title { font-family: var(--zwby-serif-read); font-size: 31px; font-weight: 700; letter-spacing: 0.005em; line-height: 1.3; }
.zwby-welcome__title { font-family: var(--zwby-serif-read); font-size: 36px; font-weight: 700; letter-spacing: 0.005em; line-height: 1.28; }
.zwby-feature__title { font-family: var(--zwby-display); font-weight: 640; letter-spacing: 0.005em; }
.zwby-empty__title { font-family: var(--zwby-display); font-weight: 640; letter-spacing: 0.005em; }
.zwby-tip__num { font-family: var(--zwby-mono); font-weight: 600; }

/* 按钮：收一点圆角、加一点质量感，按下时轻微回弹 */
.zwby-btn { height: 36px; padding: 0 15px; border-radius: 10px; font-size: 13px; font-weight: 540; letter-spacing: 0.01em; }
.zwby-btn--primary { box-shadow: 0 8px 18px -10px color-mix(in srgb, var(--zwby-brand) 80%, transparent), inset 0 1px 0 color-mix(in srgb, Canvas 26%, transparent); }
.zwby-btn--outline { border-color: var(--zwby-border2); }
.zwby-btn--outline:hover:not(:disabled) { border-color: var(--zwby-brand-border); background: var(--zwby-brand-soft); color: var(--zwby-brand-text); }
.zwby-btn:active:not(:disabled) { transform: translateY(1px); }

/* 阅读面：正文用衬线，最大化可读性；标题与元信息留在无衬线体系 */
.zwby-reader { border-radius: 16px; border-color: var(--zwby-rule); }
.zwby-reader__title { font-family: var(--zwby-serif-read); font-size: 27px; font-weight: 700; letter-spacing: 0.005em; line-height: 1.36; }
.zwby-detail__title { font-family: var(--zwby-serif-read); font-size: 24px; font-weight: 700; letter-spacing: 0.005em; line-height: 1.38; }
.zwby-md { font-family: var(--zwby-serif-read); font-size: 15px; line-height: 1.9; letter-spacing: 0.008em; }
.zwby-md h1, .zwby-md h2, .zwby-md h3, .zwby-md h4 { font-family: var(--zwby-display); font-weight: 650; letter-spacing: 0; line-height: 1.4; }
.zwby-md h1 { font-size: 22px; }
.zwby-md h2 { font-size: 18px; }
.zwby-md h3 { font-size: 15.5px; }
.zwby-md p { margin: 0.78em 0; }
.zwby-md blockquote { font-style: normal; color: var(--zwby-text2); }
.zwby-md code, .zwby-md pre { font-family: var(--zwby-mono); letter-spacing: 0; }
.zwby-citations__title { font-family: var(--zwby-display); font-size: 12px; font-weight: 620; letter-spacing: 0.05em; }
.zwby-resultgroup__title, .zwby-draftcard__title, .zwby-modal-title, .zwby-settings-card__title, .zwby-settings__title { font-family: var(--zwby-display); font-weight: 640; letter-spacing: 0.005em; }
.zwby-boot__brand { font-family: var(--zwby-display); font-weight: 650; letter-spacing: 0.08em; }

/* 任务选择卡：加「步骤、建议下一步」引导 */
.zwby-taskgrid { gap: 9px; }
.zwby-task { padding: 11px 11px 10px; border-radius: 12px; gap: 10px; }
.zwby-task:hover:not(:disabled) { border-color: var(--zwby-border2); background: color-mix(in srgb, var(--zwby-layer1) 96%, transparent); }
.zwby-task.is-active { border-color: var(--zwby-brand-border); background: var(--zwby-brand-soft); box-shadow: inset 0 0 0 1px var(--zwby-brand-soft2), 0 8px 18px -16px color-mix(in srgb, var(--zwby-brand) 70%, transparent); }
.zwby-task.is-reco:not(.is-active) { border-color: color-mix(in srgb, var(--zwby-brand) 30%, var(--zwby-border)); box-shadow: 0 0 0 3px color-mix(in srgb, var(--zwby-brand) 7%, transparent); }
.zwby-task__icon { width: 34px; height: 34px; border-radius: 10px; }
.zwby-task__body { gap: 2px; }
.zwby-task__kicker { display: inline-flex; align-items: center; flex-wrap: wrap; gap: 5px; min-height: 14px; }
.zwby-task__step { font-family: var(--zwby-mono); font-size: 9.5px; font-weight: 600; letter-spacing: 0.06em; color: var(--zwby-text3); line-height: 1.4; }
.zwby-task.is-reco .zwby-task__step { color: var(--zwby-brand-text); }
.zwby-task__reco { display: inline-flex; align-items: center; height: 16px; padding: 0 6px; border-radius: 999px; background: var(--zwby-brand); color: var(--zwby-on-brand); font-size: 9.5px; font-weight: 600; letter-spacing: 0.03em; line-height: 1; }
.zwby-task__name { font-size: 13.5px; font-weight: 620; letter-spacing: 0.005em; }
.zwby-task__meta { font-size: 10.5px; gap: 3px 6px; }
.zwby-task-desc { margin-top: 11px; padding: 10px 12px; border-radius: 11px; background: color-mix(in srgb, var(--zwby-brand) 6%, transparent); border: 1px solid color-mix(in srgb, var(--zwby-brand) 15%, transparent); font-size: 12.5px; line-height: 1.65; color: var(--zwby-text2); }

/* 推荐流程卡：四步编辑式流程条 */
.zwby-flowcard { margin-bottom: 14px; padding: 16px 18px 14px; background: linear-gradient(112deg, color-mix(in srgb, var(--zwby-brand) 8%, var(--zwby-layer1)), color-mix(in srgb, var(--zwby-layer1) 96%, transparent) 58%), var(--zwby-layer1); border-color: color-mix(in srgb, var(--zwby-brand) 18%, var(--zwby-border)); }
.zwby-flowcard .zwby-card-head { margin-bottom: 12px; align-items: center; }
.zwby-flowcard__rec { display: inline-flex; align-items: center; gap: 5px; height: 25px; padding: 0 10px; border-radius: 999px; background: var(--zwby-brand); color: var(--zwby-on-brand); font-size: 11.5px; font-weight: 600; letter-spacing: 0.02em; white-space: nowrap; box-shadow: 0 6px 14px -8px color-mix(in srgb, var(--zwby-brand) 80%, transparent); }
.zwby-flowcard__rec.is-done { background: var(--zwby-success-soft); color: var(--zwby-text2); box-shadow: none; }
.zwby-flow { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; }
.zwby-flow__item { position: relative; min-width: 0; }
.zwby-flow__btn { display: flex; align-items: flex-start; gap: 9px; width: 100%; min-width: 0; padding: 9px 12px 9px 9px; border-radius: 11px; border: 1px solid transparent; text-align: left; transition: background 0.15s ease, border-color 0.15s ease; }
.zwby-flow__btn:hover:not(:disabled) { background: color-mix(in srgb, var(--zwby-layer1) 70%, transparent); border-color: var(--zwby-border); }
.zwby-flow__btn:disabled { opacity: 0.55; }
.zwby-flow__num { flex: none; width: 24px; height: 24px; border-radius: 50%; display: grid; place-items: center; font-family: var(--zwby-mono); font-size: 11px; font-weight: 600; line-height: 1; background: color-mix(in srgb, CanvasText 7%, transparent); color: var(--zwby-text2); margin-top: 1px; font-variant-numeric: tabular-nums; }
.zwby-flow__item.is-current .zwby-flow__btn { background: color-mix(in srgb, var(--zwby-layer1) 72%, transparent); border-color: var(--zwby-border2); }
.zwby-flow__item.is-done .zwby-flow__num { background: var(--zwby-success-soft); color: var(--zwby-success); }
.zwby-flow__item.is-rec .zwby-flow__num { background: var(--zwby-brand); color: var(--zwby-on-brand); box-shadow: 0 0 0 3px color-mix(in srgb, var(--zwby-brand) 16%, transparent); }
.zwby-flow__body { min-width: 0; display: flex; flex-direction: column; gap: 1px; }
.zwby-flow__title { display: flex; align-items: center; flex-wrap: wrap; gap: 5px; font-size: 13px; font-weight: 620; letter-spacing: 0.005em; line-height: 1.45; color: var(--zwby-text); }
.zwby-flow__badge { display: inline-flex; align-items: center; height: 16px; padding: 0 6px; border-radius: 999px; background: var(--zwby-brand-soft2); color: var(--zwby-brand-text); font-size: 9.5px; font-weight: 600; letter-spacing: 0.04em; line-height: 1; }
.zwby-flow__done { display: inline-flex; align-items: center; height: 16px; padding: 0 6px; border-radius: 999px; background: var(--zwby-success-soft); color: var(--zwby-text2); font-size: 9.5px; font-weight: 500; letter-spacing: 0.03em; line-height: 1; }
.zwby-flow__hint { font-size: 11px; color: var(--zwby-text3); line-height: 1.5; overflow-wrap: anywhere; }
.zwby-flow__arrow { position: absolute; right: -11px; top: 50%; transform: translateY(-50%); z-index: 1; width: 18px; height: 18px; display: grid; place-items: center; border-radius: 50%; background: var(--zwby-layer1); color: var(--zwby-text4); border: 1px solid var(--zwby-border); }
.zwby-flow__note { display: flex; align-items: flex-start; gap: 6px; margin-top: 10px; padding-top: 9px; border-top: 1px dashed var(--zwby-border); font-size: 11.5px; line-height: 1.6; color: var(--zwby-text3); }
.zwby-flow__note .zwby-ico { margin-top: 2px; color: var(--zwby-text3); }
.zwby-job__failed.zwby-job__skipped li { background: color-mix(in srgb, CanvasText 5%, transparent); color: var(--zwby-text2); }

@media (max-width: 860px) {
  .zwby-view { padding: 22px 18px 56px; }
  .zwby-view-title, .zwby-view__title, .zwby-pagehead__title { font-size: 23px; }
  .zwby-hero__title { font-size: 26px; }
  .zwby-welcome__title { font-size: 30px; }
  .zwby-flow { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .zwby-flow__arrow { display: none; }
  .zwby-flow__btn { background: color-mix(in srgb, var(--zwby-layer1) 55%, transparent); border-color: var(--zwby-border); }
}
@media (max-width: 520px) {
  .zwby-flow { grid-template-columns: 1fr; }
  .zwby-flowcard__rec { display: none; }
  .zwby-reader__title { font-size: 23px; }
  .zwby-md { font-size: 14.5px; }
}



`;
    function ensureStyle() {
      if (typeof document === 'undefined' || !document.head) return;
      var existing = document.getElementById(STYLE_ID);
      if (existing) {
        if (existing.getAttribute('data-zwby-built') === '1') return;
        existing.textContent = CSS;
        existing.setAttribute('data-zwby-built', '1');
        return;
      }
      var el = document.createElement('style');
      el.id = STYLE_ID;
      el.setAttribute('data-zwby-built', '1');
      el.textContent = CSS;
      document.head.appendChild(el);
    }

    /* =====================================================================
     * 通用小组件
     * ===================================================================== */

    function Spinner(props) {
      return h('span', { className: cn('zwby-spinner', props.className), role: 'status', 'aria-label': props.label || '加载中' });
    }

    function Badge(props) {
      return h('span', { className: cn('zwby-badge', 'zwby-badge--' + (props.tone || 'neutral'), props.className), title: props.title },
        props.icon ? h(Icon, { name: props.icon, size: 11 }) : null,
        h('span', {}, props.children)
      );
    }

    function EmptyState(props) {
      return h('div', { className: cn('zwby-empty', props.compact && 'zwby-empty--compact', props.className) },
        props.icon ? h('div', { className: 'zwby-empty__icon' }, h(Icon, { name: props.icon, size: 22 })) : null,
        h('div', { className: 'zwby-empty__title' }, props.title),
        props.text ? h('div', { className: 'zwby-empty__text' }, props.text) : null,
        props.actions ? h('div', { className: 'zwby-empty__actions' }, props.actions) : null
      );
    }

    function Banner(props) {
      return h('div', { className: cn('zwby-banner', 'zwby-banner--' + (props.tone || 'info'), props.className), role: props.tone === 'danger' ? 'alert' : undefined },
        h(Icon, { name: props.icon || (props.tone === 'danger' ? 'alertCircle' : props.tone === 'warn' ? 'alertTriangle' : props.tone === 'success' ? 'checkCircle' : 'info'), size: 15 }),
        h('div', { className: 'zwby-banner__body' }, props.title ? h('div', { className: 'zwby-banner__title' }, props.title) : null, props.children ? h('div', {}, props.children) : null),
        props.actions ? h('div', { className: 'zwby-banner__actions' }, props.actions) : null
      );
    }

    /* 文本高亮：按词切分后用 React spans 渲染（不拼 HTML，无 XSS 风险） */
    function Highlight(props) {
      var text = str(props.text);
      var terms = props.terms;
      if (!terms || !terms.length) return h('span', { className: props.className }, text);
      var re;
      try { re = new RegExp('(' + terms.map(escapeRegExp).join('|') + ')', 'gi'); } catch (e) { return h('span', { className: props.className }, text); }
      var parts = text.split(re);
      var out = [];
      for (var i = 0; i < parts.length; i++) {
        if (!parts[i]) continue;
        if (i % 2 === 1) out.push(h('mark', { key: i, className: 'zwby-mark' }, parts[i]));
        else out.push(parts[i]);
      }
      return h('span', { className: props.className }, out);
    }

    function useIsMountedRef() {
      var ref = useRef(true);
      useEffect(function () {
        ref.current = true;
        return function () { ref.current = false; };
      }, []);
      return ref;
    }

    /* 弹窗：焦点陷阱、Esc 关闭、点击遮罩关闭（busy 时禁止误关）、焦点归还 */
    function Modal(props) {
      var nodeRef = useRef(null);
      var closeRef = useRef(props.onClose);
      closeRef.current = props.onClose;
      var busyRef = useRef(!!props.busy);
      busyRef.current = !!props.busy;
      var titleIdRef = useRef(null);
      if (!titleIdRef.current) titleIdRef.current = nextUid('zwby-mtitle');
      useEffect(function () {
        var prev = document.activeElement;
        var node = nodeRef.current;
        function focusables() {
          if (!node) return [];
          var list = node.querySelectorAll('button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])');
          var out = [];
          for (var i = 0; i < list.length; i++) {
            var el = list[i];
            if (el.offsetParent === null && el !== document.activeElement) continue;
            out.push(el);
          }
          return out;
        }
        var t = setTimeout(function () {
          if (!node) return;
          var auto = node.querySelector('[data-autofocus="true"]');
          if (auto && auto.focus) { try { auto.focus(); } catch (e) {} return; }
          var els = focusables();
          if (els.length) { try { els[0].focus(); } catch (e) {} }
          else if (node.focus) { try { node.focus(); } catch (e) {} }
        }, 40);
        function onKey(e) {
          if (!node) return;
          if (e.key === 'Escape') {
            if (busyRef.current) return;
            e.preventDefault();
            e.stopPropagation();
            closeRef.current();
            return;
          }
          if (e.key === 'Tab') {
            var els = focusables();
            if (!els.length) { e.preventDefault(); return; }
            var first = els[0];
            var last = els[els.length - 1];
            var active = document.activeElement;
            if (e.shiftKey) {
              if (active === first || !node.contains(active)) { e.preventDefault(); try { last.focus(); } catch (err) {} }
            } else if (active === last || !node.contains(active)) {
              e.preventDefault();
              try { first.focus(); } catch (err) {}
            }
          }
        }
        document.addEventListener('keydown', onKey, true);
        return function () {
          clearTimeout(t);
          document.removeEventListener('keydown', onKey, true);
          if (prev && prev.focus && document.contains(prev)) { try { prev.focus(); } catch (e) {} }
        };
      }, []);
      var sid = props.subtitleId || undefined;
      return h('div', { className: 'zwby-modal-layer' },
        h('div', { className: 'zwby-modal-backdrop', 'aria-hidden': 'true', onClick: function () { if (!busyRef.current) closeRef.current(); } }),
        h('div', {
          className: cn('zwby-modal', 'zwby-modal--' + (props.size || 'md')),
          role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleIdRef.current, 'aria-describedby': sid,
          ref: nodeRef, tabIndex: -1
        },
          h('div', { className: 'zwby-modal-head' },
            props.icon ? h('div', { className: 'zwby-modal-head__icon' }, h(Icon, { name: props.icon, size: 18 })) : null,
            h('div', { className: 'zwby-modal-titles' },
              h('h2', { className: 'zwby-modal-title', id: titleIdRef.current }, props.title),
              props.subtitle ? h('p', { className: 'zwby-modal-sub', id: sid }, props.subtitle) : null
            ),
            h('button', { type: 'button', className: 'zwby-iconbtn zwby-modal-close', 'aria-label': '关闭弹窗', disabled: !!props.busy, onClick: function () { props.onClose(); } }, h(Icon, { name: 'x', size: 18 }))
          ),
          h('div', { className: 'zwby-modal-body' }, props.children),
          props.footer ? h('div', { className: 'zwby-modal-foot' }, props.footer) : null
        )
      );
    }

    function Toasts(props) {
      var list = asArray(props.toasts);
      return h('div', { className: 'zwby-toasts', role: 'region', 'aria-label': '通知', 'aria-live': 'polite' },
        list.map(function (t) {
          var tone = t.tone || 'info';
          var iconName = tone === 'success' ? 'checkCircle' : tone === 'error' ? 'alertCircle' : 'info';
          return h('div', { key: t.id, className: cn('zwby-toast', 'zwby-toast--' + tone), role: tone === 'error' ? 'alert' : 'status' },
            h('span', { className: 'zwby-toast__icon' }, h(Icon, { name: iconName, size: 16 })),
            h('div', { className: 'zwby-toast__text' }, t.message),
            t.action ? h('button', { type: 'button', className: 'zwby-toast__action', onClick: function () { props.onDismiss(t.id); if (t.action.onClick) t.action.onClick(); } }, t.action.label) : null,
            h('button', { type: 'button', className: 'zwby-toast__close', 'aria-label': '关闭通知', onClick: function () { props.onDismiss(t.id); } }, h(Icon, { name: 'x', size: 13 }))
          );
        })
      );
    }

    /* 二次确认弹窗：onConfirm 可以是同步或返回 Promise；成功后自动关闭 */
    function ConfirmDialog(props) {
      var [busy, setBusy] = useState(false);
      var [error, setError] = useState(null);
      var aliveRef = useIsMountedRef();
      function handle() {
        if (busy) return;
        var maybe;
        try { maybe = props.onConfirm ? props.onConfirm() : undefined; } catch (e) { setError(errText(e)); return; }
        if (maybe && typeof maybe.then === 'function') {
          setBusy(true); setError(null);
          maybe.then(function () { if (aliveRef.current) { setBusy(false); props.onCancel(); } })
            .catch(function (e) { if (aliveRef.current) { setBusy(false); setError(errText(e)); } });
        } else {
          props.onCancel();
        }
      }
      var footer = [
        h('button', { key: 'c', type: 'button', className: 'zwby-btn zwby-btn--ghost', disabled: busy, onClick: props.onCancel }, props.cancelLabel || '取消'),
        h('button', { key: 'ok', type: 'button', className: cn('zwby-btn', props.tone === 'danger' ? 'zwby-btn--danger' : 'zwby-btn--primary'), disabled: busy, onClick: handle }, busy ? h(Spinner) : null, props.confirmLabel || '确认')
      ];
      return h(Modal, { size: 'sm', title: props.title, icon: props.icon || (props.tone === 'danger' ? 'alertTriangle' : 'info'), onClose: props.onCancel, busy: busy, footer: footer },
        props.children ? h('div', { className: 'zwby-modal-note' }, props.children) : null,
        error ? h('div', { style: { marginTop: '10px' } }, h(Banner, { tone: 'danger' }, error)) : null
      );
    }

    function Switch(props) {
      return h('button', {
        type: 'button', role: 'switch', 'aria-checked': props.checked ? 'true' : 'false', 'aria-label': props.ariaLabel,
        className: cn('zwby-switch', props.className), disabled: !!props.disabled,
        onClick: function () { if (!props.disabled && props.onChange) props.onChange(!props.checked); }
      },
        h('span', { className: 'zwby-switch__track' }, h('span', { className: 'zwby-switch__thumb' })),
        props.children ? h('span', { className: 'zwby-switch__label' }, props.children) : null
      );
    }

    /* 顶部栏知识库切换器 */
    function KbSwitcher(props) {
      var [open, setOpen] = useState(false);
      var wrapRef = useRef(null);
      useEffect(function () {
        if (!open) return undefined;
        function onDoc(e) { if (wrapRef.current && !wrapRef.current.contains(e.target)) setOpen(false); }
        function onKey(e) { if (e.key === 'Escape') setOpen(false); }
        document.addEventListener('mousedown', onDoc, true);
        document.addEventListener('keydown', onKey, true);
        return function () {
          document.removeEventListener('mousedown', onDoc, true);
          document.removeEventListener('keydown', onKey, true);
        };
      }, [open]);
      var kbs = asArray(props.kbs);
      var current = props.current;
      return h('div', { className: 'zwby-kbswitch', ref: wrapRef },
        h('button', {
          type: 'button', className: 'zwby-kbswitch-btn', 'aria-haspopup': 'menu', 'aria-expanded': open ? 'true' : 'false',
          title: '切换知识库', onClick: function () { setOpen(function (v) { return !v; }); }
        },
          h('span', {}, current ? current.name : '知识库'),
          h(Icon, { name: 'chevronDown', size: 14 })
        ),
        open ? h('div', { className: 'zwby-kbswitch-menu', role: 'menu', 'aria-label': '知识库列表' },
          h('div', { className: 'zwby-kbswitch-head' }, '知识库'),
          kbs.map(function (k) {
            var active = !!(current && k.id === current.id);
            var c = asObject(k.counts);
            return h('button', {
              key: k.id, type: 'button', role: 'menuitemradio', 'aria-checked': active ? 'true' : 'false',
              className: cn('zwby-kbswitch-item', active && 'is-active'),
              onClick: function () { setOpen(false); if (!active) props.onSelect(k.id); }
            },
              h(Icon, { name: active ? 'check' : 'book', size: 14 }),
              h('span', { className: 'zwby-kbswitch-item__body' },
                h('span', { className: 'zwby-ellipsis' }, k.name),
                h('small', {}, num(c.pages) + ' 页 · ' + num(c.files) + ' 文件')
              )
            );
          }),
          h('div', { className: 'zwby-kbswitch-sep' }),
          h('button', { type: 'button', role: 'menuitem', className: 'zwby-kbswitch-new', onClick: function () { setOpen(false); props.onNew(); } },
            h(Icon, { name: 'plus', size: 14 }), h('span', {}, '新建知识库')
          )
        ) : null
      );
    }

    /* 顶部栏 */
    function Topbar(props) {
      var kb = props.currentKb;
      var active = props.activeJob;
      var navItems = [
        { id: 'overview', label: '概览', icon: 'home' },
        { id: 'sources', label: '数据来源', icon: 'layers' },
        { id: 'wiki', label: '知识 Wiki', icon: 'book' },
        { id: 'drafts', label: '待确认', icon: 'inbox' },
        { id: 'ai', label: 'AI 加工', icon: 'sparkles' },
        { id: 'settings', label: '设置', icon: 'settings' }
      ];
      var mobileItems = navItems.concat([{ id: 'search', label: '搜索', icon: 'search' }]);
      var pending = num(props.pendingCount, 0);
      var runLabel = active && active.status === 'paused' ? '任务已暂停' : active && active.status === 'pausing' ? '正在暂停' : '任务运行中';
      return h('header', { className: 'zwby-topbar' },
        h('div', { className: 'zwby-topbar-inner' },
          h('button', { type: 'button', className: 'zwby-brand', onClick: function () { props.onNavigate('overview'); }, title: '知无不言（In The Loop）· 回到概览' },
            h('span', { className: 'zwby-brand-mark' }, h(KbIcon, { size: 21 })),
            h('span', { className: 'zwby-brand-text' }, h('strong', {}, '知无不言'), h('span', { className: 'zwby-brand-sub' }, kb ? kb.name : 'In The Loop · 个人知识库'))
          ),
          kb ? h(KbSwitcher, { kbs: props.kbs, current: kb, onSelect: props.onSelectKb, onNew: props.onNewKb }) : null,
          kb ? h('nav', { className: 'zwby-nav', 'aria-label': '主导航' },
            navItems.map(function (item) {
              var isActive = props.nav === item.id;
              return h('button', {
                key: item.id, type: 'button', className: cn('zwby-nav-btn', isActive && 'is-active'),
                'aria-current': isActive ? 'page' : undefined, onClick: function () { props.onNavigate(item.id); }
              },
                h(Icon, { name: item.icon, size: 15 }),
                h('span', {}, item.label),
                item.id === 'drafts' && pending > 0 ? h('span', { className: 'zwby-nav-count' }, pending > 99 ? '99+' : String(pending)) : null,
                item.id === 'ai' && active ? h('span', { className: 'zwby-run-dot', title: runLabel }) : null
              );
            })
          ) : null,
          kb ? h('select', { className: 'zwby-select zwby-mobilenav', value: props.nav, 'aria-label': '主导航', onChange: function (e) { props.onNavigate(e.target.value); } },
            mobileItems.map(function (item) { return h('option', { key: item.id, value: item.id }, item.label); })
          ) : null,
          h('div', { className: 'zwby-top-actions' },
            kb ? h('form', { className: 'zwby-top-search', role: 'search', onSubmit: function (e) { e.preventDefault(); props.onSearchSubmit(); } },
              h('span', { className: 'zwby-top-search__icon' }, h(Icon, { name: 'search', size: 15 })),
              h('input', {
                type: 'search', value: props.searchInput, placeholder: '搜索知识、原文、草稿', 'aria-label': '全局搜索',
                onChange: function (e) { props.onSearchInput(e.target.value); },
                onKeyDown: function (e) { if (e.key === 'Enter') { e.preventDefault(); props.onSearchSubmit(); } }
              })
            ) : null,
            kb && active ? h('button', { type: 'button', className: 'zwby-run-chip', title: '查看正在运行的任务', onClick: function () { props.onNavigate('ai'); } },
              h('span', { className: 'zwby-run-dot' }), h('span', {}, runLabel)
            ) : null,
            kb ? h('button', { type: 'button', className: 'zwby-iconbtn zwby-top-searchbtn', 'aria-label': '搜索', title: '搜索', onClick: function () { props.onNavigate('search'); } }, h(Icon, { name: 'search', size: 17 })) : null,
            kb ? h('button', { type: 'button', className: 'zwby-iconbtn', 'aria-label': '刷新数据', title: '刷新数据', disabled: !!props.refreshing, onClick: props.onRefresh }, props.refreshing ? h(Spinner) : h(Icon, { name: 'refresh', size: 17 })) : null,
            kb ? h('button', { type: 'button', className: 'zwby-btn zwby-btn--primary zwby-btn--sm zwby-top-ai', title: 'AI 加工', onClick: function () { props.onNavigate('ai'); } },
              h(Icon, { name: 'sparkles', size: 15 }), h('span', {}, 'AI 加工')
            ) : null,
            !kb ? h('button', { type: 'button', className: 'zwby-btn zwby-btn--primary zwby-btn--sm', onClick: props.onNewKb }, h(Icon, { name: 'plus', size: 15 }), h('span', {}, '新建知识库')) : null
          )
        )
      );
    }

    /* =====================================================================
     * 新建 / 编辑知识库弹窗
     * ===================================================================== */

    function KbFormDialog(props) {
      var mode = props.mode || 'create';
      var kb = props.kb || null;
      var [name, setName] = useState(mode === 'edit' && kb ? str(kb.name) : '');
      var [description, setDescription] = useState(mode === 'edit' && kb ? str(kb.description) : '');
      var [storagePath, setStoragePath] = useState('');
      var [browsing, setBrowsing] = useState(false);
      var [busy, setBusy] = useState(false);
      var [error, setError] = useState(null);
      var aliveRef = useIsMountedRef();
      var uid = useRef(nextUid('zwby-kb')).current;
      var formId = uid + '-form';
      function submit(e) {
        if (e && e.preventDefault) e.preventDefault();
        if (busy) return;
        var nm = name.trim();
        if (!nm) { setError('请填写知识库名称'); return; }
        var payload = { name: nm, description: description.trim() };
        if (mode !== 'edit' && storagePath.trim()) payload.storagePath = storagePath.trim();
        setBusy(true); setError(null);
        var req = mode === 'edit' ? api.patchKb(kb.id, payload) : api.createKb(payload);
        req.then(function (d) {
          if (!aliveRef.current) return;
          setBusy(false);
          if (props.onSaved) props.onSaved(d && d.knowledge ? d.knowledge : null, { created: mode !== 'edit', name: nm, mode: mode });
        }).catch(function (e2) {
          if (!aliveRef.current) return;
          setBusy(false); setError(errText(e2));
        });
      }
      var footer = [
        h('button', { key: 'cancel', type: 'button', className: 'zwby-btn zwby-btn--ghost', disabled: busy, onClick: props.onClose }, '取消'),
        h('button', { key: 'ok', type: 'submit', form: formId, className: 'zwby-btn zwby-btn--primary', disabled: busy }, busy ? h(Spinner) : null, mode === 'edit' ? '保存修改' : '创建知识库')
      ];
      var storedPath = kb && kb.storagePath ? str(kb.storagePath) : '';
      return h(Modal, {
        title: mode === 'edit' ? '编辑知识库' : '新建知识库',
        subtitle: mode === 'edit' ? '修改名称与描述；存储位置创建后不可更改。' : '给知识库起个名字，稍后再把资料放进来。',
        icon: mode === 'edit' ? 'edit' : 'book', size: 'md', onClose: props.onClose, busy: busy, footer: footer
      },
        h('form', { id: formId, className: 'zwby-form-stack', onSubmit: submit, noValidate: true },
          h('div', { className: 'zwby-field' },
            h('label', { className: 'zwby-label', htmlFor: uid + '-name' }, '名称', h('span', { className: 'zwby-req' }, '*')),
            h('input', { id: uid + '-name', className: 'zwby-input', value: name, maxLength: 60, placeholder: '例如：产品知识库', 'data-autofocus': true, disabled: busy, onChange: function (e) { setName(e.target.value); } })
          ),
          h('div', { className: 'zwby-field' },
            h('label', { className: 'zwby-label', htmlFor: uid + '-desc' }, '描述', h('small', {}, '可选')),
            h('textarea', { id: uid + '-desc', className: 'zwby-textarea', rows: 3, value: description, maxLength: 300, placeholder: '一句话说明这个知识库收什么、给谁用', disabled: busy, onChange: function (e) { setDescription(e.target.value); } })
          ),
          mode === 'edit' ? h('div', { className: 'zwby-field' },
            h('div', { className: 'zwby-label' }, '存储位置'),
            h('div', { className: 'zwby-banner' }, h(Icon, { name: 'lock', size: 14 }), h('span', { className: 'zwby-banner__body zwby-mono zwby-break' }, storedPath || '—'))
          ) : h('div', { className: 'zwby-field' },
            h('label', { className: 'zwby-label', htmlFor: uid + '-path' }, '存储位置', h('small', {}, '可选 · 留空自动放置')),
            h('div', { className: 'zwby-row' },
              h('input', { id: uid + '-path', className: 'zwby-input zwby-input--mono zwby-grow', value: storagePath, placeholder: '留空 = 自动放置到默认位置', spellCheck: false, disabled: busy, onChange: function (e) { setStoragePath(e.target.value); } }),
              h('button', { type: 'button', className: 'zwby-btn zwby-btn--outline', 'aria-expanded': browsing ? 'true' : 'false', disabled: busy, onClick: function () { setBrowsing(function (v) { return !v; }); } },
                h(Icon, { name: browsing ? 'chevronDown' : 'folderOpen', size: 15 }), browsing ? '收起目录' : '浏览目录'
              )
            ),
            h('div', { className: 'zwby-hint' }, '建议留空：系统会把知识库存放到默认位置，之后可在「设置」查看实际路径。'),
            browsing ? h('div', { className: 'zwby-add__section' },
              h(FsBrowser, { mode: 'dir', multiple: false, value: storagePath.trim() ? [storagePath.trim()] : [], onChange: function (arr) { setStoragePath(arr[0] || ''); } }),
              h('div', { className: 'zwby-hint', style: { marginTop: '6px' } }, '在列表中进入目标目录后，点击「选取当前目录」；也可以直接在上方输入或粘贴绝对路径。')
            ) : null
          ),
          error ? h(Banner, { tone: 'danger' }, error) : null
        )
      );
    }

    /* =====================================================================
     * 目录 / 文件浏览器（后端 GET /fs/browse 驱动）
     * props: mode 'dir' | 'file'; multiple（默认 true）；value: string[]；onChange(paths)；
     *         startPath；maxSelectable?
     * ===================================================================== */
    function FsBrowser(props) {
      var mode = props.mode === 'file' ? 'file' : 'dir';
      var multiple = props.multiple !== false;
      var value = asArray(props.value);
      var onChangeRef = useRef(props.onChange);
      onChangeRef.current = props.onChange;
      var [path, setPath] = useState('');
      var [data, setData] = useState(null);
      var [loading, setLoading] = useState(false);
      var [error, setError] = useState(null);
      var [pathDraft, setPathDraft] = useState('');
      var ctrlRef = useRef(null);
      var seqRef = useRef(0);
      var aliveRef = useIsMountedRef();
      var startPath = props.startPath || '';
      var load = useCallback(function (p) {
        if (ctrlRef.current) { try { ctrlRef.current.abort(); } catch (e) {} }
        var ctrl = new AbortController();
        ctrlRef.current = ctrl;
        var seq = ++seqRef.current;
        setLoading(true); setError(null);
        api.browse(p || '', mode === 'dir' ? 'dirs' : 'both', ctrl.signal).then(function (d) {
          if (seq !== seqRef.current || !aliveRef.current) return;
          var obj = asObject(d);
          setData(obj);
          setLoading(false);
          var np = obj.path ? str(obj.path) : '';
          setPath(np); setPathDraft(np);
        }).catch(function (e) {
          if (seq !== seqRef.current || isAbortError(e) || !aliveRef.current) return;
          setLoading(false);
          setError(errText(e));
        });
      }, [mode, aliveRef]);
      useEffect(function () {
        load(startPath);
        return function () { if (ctrlRef.current) { try { ctrlRef.current.abort(); } catch (e) {} } };
      }, [startPath, load]);
      function go(p) { load(p); }
      function toggle(p) {
        var next;
        if (multiple) next = value.indexOf(p) >= 0 ? value.filter(function (x) { return x !== p; }) : value.concat([p]);
        else next = (value.length === 1 && value[0] === p) ? [] : [p];
        if (onChangeRef.current) onChangeRef.current(next);
      }
      var obj = asObject(data);
      var roots = asArray(obj.roots);
      var isRoots = !!data && !obj.path;
      var dirs = asArray(obj.dirs).slice();
      var files = mode === 'file' ? asArray(obj.files).slice() : [];
      dirs.sort(function (a, b) { return str(a.name).localeCompare(str(b.name), 'zh-Hans-CN'); });
      files.sort(function (a, b) { return str(a.name).localeCompare(str(b.name), 'zh-Hans-CN'); });
      if (isRoots) {
        dirs = roots.map(function (r) { return { name: r.name, path: r.path, isRoot: true }; });
        files = [];
      }
      var cur = obj.path ? str(obj.path) : '';
      var hasParent = data && obj.parent !== null && obj.parent !== undefined;
      function submitPath(e) {
        if (e && e.preventDefault) e.preventDefault();
        var p = pathDraft.trim();
        go(p);
      }
      var listNode;
      if (loading && !data) {
        listNode = h('div', { className: 'zwby-fs__list' },
          [0, 1, 2, 3, 4].map(function (i) { return h('div', { key: i, className: 'zwby-skel zwby-skel--line', style: { margin: '10px 12px', height: '18px', opacity: 1 - i * 0.14 } }); })
        );
      } else if (error && !data) {
        listNode = h('div', { className: 'zwby-fs__empty' },
          h(Icon, { name: 'alertCircle', size: 20 }),
          h('span', {}, error),
          h('button', { type: 'button', className: 'zwby-btn zwby-btn--outline zwby-btn--sm', onClick: function () { go(pathDraft || ''); } }, h(Icon, { name: 'refresh', size: 13 }), '重试')
        );
      } else if (!dirs.length && !files.length) {
        listNode = h('div', { className: 'zwby-fs__empty' },
          h(Icon, { name: 'folderOpen', size: 22 }),
          h('span', {}, loading ? '正在读取目录…' : (mode === 'file' ? '这个目录下没有可选文件，可以进入子目录或粘贴文件路径。' : '这个目录下没有可选子目录，可以直接选取当前目录。'))
        );
      } else {
        listNode = h('div', { className: 'zwby-fs__list', 'aria-busy': loading ? 'true' : 'false' },
          isRoots ? h('div', { className: 'zwby-fs__count', style: { borderTop: 0, borderBottom: '1px solid var(--zwby-border)', padding: '6px 10px' } }, '选择磁盘或主目录开始浏览') : null,
          dirs.map(function (d) {
            if (!d || !d.path) return null;
            var selected = value.indexOf(d.path) >= 0;
            if (!multiple) {
              return h('div', { key: 'd:' + d.path, className: 'zwby-fs__item is-dir' },
                h('span', { className: 'zwby-fs__itemicon' }, h(Icon, { name: 'folder', size: 16 })),
                h('button', { type: 'button', className: 'zwby-fs__name zwby-fs__enterbtn', title: '进入 ' + d.path, onClick: function () { go(d.path); } }, d.name),
                selected
                  ? h('span', { className: 'zwby-badge zwby-badge--success' }, h(Icon, { name: 'check', size: 11 }), '已选')
                  : h('button', { type: 'button', className: 'zwby-btn zwby-btn--outline zwby-btn--sm', onClick: function () { toggle(d.path); } }, '选择'),
                h('button', { type: 'button', className: 'zwby-iconbtn zwby-iconbtn--sm', 'aria-label': '进入 ' + d.name, title: '进入目录', onClick: function () { go(d.path); } }, h(Icon, { name: 'chevronRight', size: 15 }))
              );
            }
            return h('div', { key: 'd:' + d.path, className: 'zwby-fs__item is-dir' },
              h('input', { type: 'checkbox', checked: selected, 'aria-label': '选择目录 ' + d.path, onChange: function () { toggle(d.path); } }),
              h('span', { className: 'zwby-fs__itemicon' }, h(Icon, { name: 'folder', size: 16 })),
              h('button', { type: 'button', className: 'zwby-fs__name zwby-fs__enterbtn', title: '进入 ' + d.path, onClick: function () { go(d.path); } }, d.name),
              h('button', { type: 'button', className: 'zwby-iconbtn zwby-iconbtn--sm', 'aria-label': '进入 ' + d.name, title: '进入目录', onClick: function () { go(d.path); } }, h(Icon, { name: 'chevronRight', size: 15 }))
            );
          }),
          files.map(function (f) {
            if (!f || !f.path) return null;
            var fsel = value.indexOf(f.path) >= 0;
            var meta = [f.size != null ? fmtBytes(f.size) : '', str(f.ext || '').replace(/^\./, '')].filter(Boolean).join(' · ');
            return h('label', { key: 'f:' + f.path, className: 'zwby-fs__item is-file', title: f.path },
              h('input', { type: 'checkbox', checked: fsel, 'aria-label': '选择文件 ' + f.path, onChange: function () { toggle(f.path); } }),
              h('span', { className: 'zwby-fs__itemicon' }, h(Icon, { name: 'fileText', size: 15 })),
              h('span', { className: 'zwby-fs__name' }, f.name),
              meta ? h('span', { className: 'zwby-fs__meta' }, meta) : null
            );
          })
        );
      }
      return h('div', { className: 'zwby-fs' },
        h('div', { className: 'zwby-fs__bar' },
          h('button', { type: 'button', className: 'zwby-iconbtn zwby-iconbtn--sm', 'aria-label': '返回上一级', title: '返回上一级', disabled: !hasParent && !isRoots ? false : !hasParent && isRoots ? true : false, onClick: function () { if (hasParent) go(obj.parent); else go(''); } }, h(Icon, { name: 'arrowUp', size: 15 })),
          h('span', { className: 'zwby-fs__path', title: cur || '磁盘与主目录' }, cur || '磁盘与主目录'),
          loading && data ? h(Spinner) : null,
          cur ? h('button', { type: 'button', className: 'zwby-btn zwby-btn--ghost zwby-btn--sm', onClick: function () { go(''); } }, h(Icon, { name: 'home', size: 14 }), '根目录') : null
        ),
        roots.length && !isRoots ? h('div', { className: 'zwby-fs__roots', 'aria-label': '快速跳转' },
          roots.map(function (r) {
            return h('button', { key: 'root:' + r.path, type: 'button', className: 'zwby-fs__root', title: r.path, onClick: function () { go(r.path); } },
              h(Icon, { name: 'folder', size: 13 }), h('span', {}, r.name || r.path)
            );
          })
        ) : null,
        h('form', { className: 'zwby-fs__pathform', onSubmit: submitPath },
          h('input', { className: 'zwby-input', value: pathDraft, placeholder: '输入绝对路径后回车，例如 D:\\\\资料', 'aria-label': '输入目录路径', spellCheck: false, onChange: function (e) { setPathDraft(e.target.value); } }),
          h('button', { type: 'submit', className: 'zwby-btn zwby-btn--outline zwby-btn--sm', disabled: loading }, '前往')
        ),
        error && data ? h('div', { className: 'zwby-fs__err', role: 'alert' }, h(Icon, { name: 'alertCircle', size: 14 }), h('span', {}, error)) : null,
        listNode,
        h('div', { className: 'zwby-fs__count' },
          h('span', {}, '已选 ', h('b', { className: 'zwby-num' }, String(value.length)), ' 项', mode === 'file' ? '（勾选文件，可跨目录累计）' : '（勾选子目录，或选取当前目录）'),
          cur && mode === 'dir'
            ? h('button', { type: 'button', className: 'zwby-btn zwby-btn--soft zwby-btn--sm', onClick: function () { toggle(cur); } },
              value.indexOf(cur) >= 0 ? h(Icon, { name: 'check', size: 13 }) : h(Icon, { name: 'plus', size: 13 }),
              value.indexOf(cur) >= 0 ? '已选取当前目录' : '选取当前目录')
            : null
        )
      );
    }

    function tagLabel(t) {
      if (t == null) return '';
      if (typeof t === 'string') return t;
      return str(t.name || t.label || t.tag || t.title || '');
    }
    function normalizeTags(v) {
      if (typeof v === 'string') return v.split(/[,，;；]/).map(function (s) { return s.trim(); }).filter(Boolean);
      return asArray(v).map(tagLabel).filter(Boolean);
    }
    function parseList(text) {
      return str(text).split(/[\n,，;；]+/).map(function (s) { return s.trim(); }).filter(Boolean);
    }
    function parseManualPaths(text) {
      return str(text).split(/\r?\n/).map(function (s) { return s.trim(); }).filter(Boolean);
    }

    function normalizeScan(raw) {
      var s = asObject(raw);
      var files = asArray(s.files);
      var sum = asObject(s.summary);
      function cnt(status) {
        var c = 0;
        for (var i = 0; i < files.length; i++) if (files[i] && files[i].status === status) c++;
        return c;
      }
      function pick(key, status, fallback) {
        if (sum[key] !== undefined && sum[key] !== null) return num(sum[key], 0);
        if (status) return cnt(status);
        return fallback;
      }
      return {
        scanId: str(s.scanId || s.id || ''),
        files: files,
        summary: {
          discovered: pick('discovered', null, files.length),
          supported: pick('supported', 'supported', 0),
          alreadyIndexed: pick('alreadyIndexed', 'already_indexed', 0),
          duplicates: pick('duplicates', 'duplicate', 0),
          unsupported: pick('unsupported', 'unsupported', 0),
          needsOcr: pick('needsOcr', 'needs_ocr', 0),
          excluded: pick('excluded', null, 0)
        },
        warnings: asArray(s.warnings),
        items: asArray(s.items)
      };
    }
    function normalizeCommit(raw) {
      var r = asObject(raw);
      return {
        indexed: num(r.indexed, 0),
        skipped: num(r.skipped, 0),
        alreadyIndexed: num(r.alreadyIndexed, 0),
        duplicates: num(r.duplicates, 0),
        unsupported: num(r.unsupported, 0),
        needsOcr: num(r.needsOcr, 0),
        errors: asArray(r.errors)
      };
    }
    function msgOf(w) {
      if (w == null) return '';
      if (typeof w === 'string') return w;
      return str(w.message || w.warning || w.reason || w.path || '');
    }
    function nameOfPath(p) {
      var s = str(p).replace(/[\\/]+$/, '');
      if (!s) return str(p);
      var parts = s.split(/[\\/]/);
      return parts[parts.length - 1] || s;
    }

    /* =====================================================================
     * 添加来源：选择 → 扫描预览 → 确认建立索引 → 结果
     * ===================================================================== */
    function AddSourceDialog(props) {
      var kbId = props.kbId;
      var [step, setStep] = useState('select');
      var [mode, setMode] = useState(props.initialMode === 'file' ? 'file' : 'directory');
      var [selected, setSelected] = useState([]);
      var [manualOpen, setManualOpen] = useState(false);
      var [manual, setManual] = useState('');
      var [includeSub, setIncludeSub] = useState(true);
      var [exclude, setExclude] = useState('node_modules\n*.tmp');
      var [busy, setBusy] = useState(false);
      var [error, setError] = useState(null);
      var [scan, setScan] = useState(null);
      var [commitBusy, setCommitBusy] = useState(false);
      var [commitError, setCommitError] = useState(null);
      var [commitResult, setCommitResult] = useState(null);
      var [showFiles, setShowFiles] = useState(false);
      var [fileFilter, setFileFilter] = useState('all');
      var [page, setPage] = useState(0);
      var aliveRef = useIsMountedRef();
      var switchMode = function (m) {
        if (m === mode || busy) return;
        setMode(m); setSelected([]); setError(null); setFileFilter('all'); setPage(0);
      };
      var exclusions = parseList(exclude);
      var manualPaths = parseManualPaths(manual);
      function buildItems() {
        var items = [];
        var seen = {};
        var dirs = mode === 'directory';
        function add(p) {
          var path = str(p).trim();
          if (!path) return;
          var key = path.toLowerCase();
          if (seen[key]) return;
          seen[key] = true;
          var it = { kind: dirs ? 'directory' : 'file', path: path };
          if (dirs) {
            it.includeSubdirectories = !!includeSub;
            if (exclusions.length) it.excludePatterns = exclusions.slice();
          }
          items.push(it);
        }
        selected.forEach(add);
        manualPaths.forEach(add);
        return items;
      }
      var items = buildItems();
      var allPathsLower = {};
      items.forEach(function (it) { allPathsLower[it.path.toLowerCase()] = true; });
      function removeSelected(p) {
        setSelected(function (prev) { return prev.filter(function (x) { return x !== p; }); });
      }
      function removeManualPath(p) {
        setManual(function (prev) {
          return parseManualPaths(prev).filter(function (x) { return x !== p; }).join('\n');
        });
      }
      function doScan() {
        if (busy || commitBusy) return;
        var list = buildItems();
        if (!list.length) { setError('请先选择至少一个目录或文件，或在下方粘贴绝对路径。'); return; }
        var bad = list.filter(function (it) { return !isAbsPath(it.path); });
        if (bad.length) { setError('路径必须是绝对路径：' + bad[0].path); setManualOpen(true); return; }
        setBusy(true); setError(null);
        api.scanSources(kbId, list).then(function (d) {
          if (!aliveRef.current) return;
          var raw = asObject(d.scan);
          if (!raw.scanId && !raw.id && d.scanId) raw.scanId = d.scanId;
          var sc = normalizeScan(raw);
          setScan(sc);
          setBusy(false);
          setStep('scan');
          setShowFiles(false); setFileFilter('all'); setPage(0);
          setCommitError(null); setCommitResult(null);
        }).catch(function (e) {
          if (!aliveRef.current) return;
          setBusy(false); setError(errText(e));
        });
      }
      function doCommit() {
        if (commitBusy || busy || !scan) return;
        if (!scan.scanId) { setCommitError('扫描结果缺少标识（scanId），请返回重新扫描。'); return; }
        setCommitBusy(true); setCommitError(null);
        api.commitScan(kbId, scan.scanId).then(function (d) {
          if (!aliveRef.current) return;
          setCommitBusy(false);
          setCommitResult(normalizeCommit(d));
          if (props.onChanged) props.onChanged();
          if (props.toast) props.toast('success', '索引已建立，来源列表已更新');
        }).catch(function (e) {
          if (!aliveRef.current) return;
          setCommitBusy(false); setCommitError(errText(e));
        });
      }
      function backToSelect() {
        if (commitBusy) return;
        setStep('select'); setError(null); setCommitError(null); setShowFiles(false);
      }
      function finish() {
        if (props.onClose) props.onClose();
      }
      var modalBusy = busy || commitBusy;
      var title, subtitle, icon;
      if (commitResult) { title = '索引已建立'; subtitle = '来源已保存，索引与知识概览已刷新。'; icon = 'checkCircle'; }
      else if (step === 'scan') { title = '扫描预览'; subtitle = '核对扫描结果后，再确认建立索引；现在还没有写入任何内容。'; icon = 'search'; }
      else if (mode === 'file') { title = '添加文件'; subtitle = '选择要加入知识库的具体文件，可跨目录多选。'; icon = 'fileText'; }
      else { title = '添加目录'; subtitle = '选择要加入知识库的目录，可跨磁盘多选。'; icon = 'folderPlus'; }

      var stepsNode = h('div', { className: 'zwby-steps', 'aria-label': '添加来源步骤' },
        h('span', { className: cn('zwby-step', step === 'select' && !commitResult && 'is-active', (step !== 'select' || commitResult) && 'is-done') },
          h('span', { className: 'zwby-step__num' }, (step !== 'select' || commitResult) ? h(Icon, { name: 'check', size: 11 }) : '1'), '选择来源'),
        h('span', { className: 'zwby-step__line' }),
        h('span', { className: cn('zwby-step', step === 'scan' && !commitResult && 'is-active', commitResult && 'is-done') },
          h('span', { className: 'zwby-step__num' }, commitResult ? h(Icon, { name: 'check', size: 11 }) : '2'), '扫描预览'),
        h('span', { className: 'zwby-step__line' }),
        h('span', { className: cn('zwby-step', commitResult && 'is-active') },
          h('span', { className: 'zwby-step__num' }, '3'), '建立索引')
      );

      var body = null;
      var footer = null;

      if (commitResult) {
        var resStats = [
          { label: '已索引', value: commitResult.indexed, tone: 'brand' },
          { label: '跳过', value: commitResult.skipped, tone: '' },
          { label: '已在库', value: commitResult.alreadyIndexed, tone: '' },
          { label: '重复', value: commitResult.duplicates, tone: 'warn' },
          { label: '暂不支持', value: commitResult.unsupported, tone: 'danger' },
          { label: '预计 OCR', value: commitResult.needsOcr, tone: 'brand' }
        ];
        body = h('div', null,
          stepsNode,
          commitResult.errors.length
            ? h(Banner, { tone: 'warn', title: '部分文件未能索引', children: '有 ' + commitResult.errors.length + ' 项在解析或写入时出错，可稍后在来源列表中重新扫描。' })
            : h(Banner, { tone: 'success', title: '来源与索引已写入', children: '接下来可以到「待确认」查看 AI 生成的草稿，或在「知识 Wiki」阅读页面。' }),
          h('div', { className: 'zwby-scan__stats', style: { marginTop: '12px' } },
            resStats.map(function (s, i) {
              return h('div', { key: i, className: cn('zwby-scanstat', s.tone && 'zwby-scanstat--' + s.tone) },
                h('div', { className: 'zwby-scanstat__value' }, fmtNumber(s.value)),
                h('div', { className: 'zwby-scanstat__label' }, s.label)
              );
            })
          ),
          commitResult.errors.length ? h('div', { className: 'zwby-scanfiles' },
            h('div', { className: 'zwby-scanfiles__head' }, h('span', { className: 'zwby-strong' }, '错误明细'), h('span', { className: 'zwby-caption' }, commitResult.errors.length + ' 项')),
            h('div', { className: 'zwby-scanfiles__list' },
              commitResult.errors.map(function (er, i) {
                var msg = msgOf(er);
                var p = er && typeof er === 'object' ? str(er.path || er.file || '') : '';
                return h('div', { key: i, className: 'zwby-scanfile' },
                  h(Icon, { name: 'alertCircle', size: 14 }),
                  h('div', { className: 'zwby-scanfile__body' },
                    p ? h('div', { className: 'zwby-scanfile__name' }, p) : null,
                    h('div', { className: 'zwby-scanfile__reason' }, msg || '处理失败')
                  )
                );
              })
            )
          ) : null
        );
        footer = h(Fragment, null,
          h('span', { className: 'zwby-modal-foot__hint' }, h(Icon, { name: 'info', size: 13 }), '索引写入完成；原始文件未被移动或修改'),
          h('button', { type: 'button', className: 'zwby-btn zwby-btn--primary', onClick: finish }, '完成')
        );
      } else if (step === 'scan' && scan) {
        var sum = scan.summary;
        var statDefs = [
          { label: '发现', value: sum.discovered, tone: '' },
          { label: '可索引', value: sum.supported, tone: 'brand' },
          { label: '已在库', value: sum.alreadyIndexed, tone: '' },
          { label: '重复', value: sum.duplicates, tone: 'warn' },
          { label: '暂不支持', value: sum.unsupported, tone: 'danger' },
          { label: '预计 OCR', value: sum.needsOcr, tone: 'brand' },
          { label: '已排除', value: sum.excluded, tone: '' }
        ];
        var files = scan.files;
        var countBy = { all: files.length };
        files.forEach(function (f) { var st = f && f.status ? f.status : 'unknown'; countBy[st] = (countBy[st] || 0) + 1; });
        var filterDefs = [{ id: 'all', label: '全部', count: files.length }];
        ['supported', 'already_indexed', 'duplicate', 'unsupported', 'needs_ocr'].forEach(function (k) { if (countBy[k]) filterDefs.push({ id: k, label: (SCAN_STATUS_META[k] || {}).label || k, count: countBy[k] }); });
        var filtered = fileFilter === 'all' ? files : files.filter(function (f) { return f && f.status === fileFilter; });
        var pageSize = 12;
        var pageCount = Math.max(1, Math.ceil(filtered.length / pageSize));
        var curPage = clamp(page, 0, pageCount - 1);
        var slice = filtered.slice(curPage * pageSize, curPage * pageSize + pageSize);
        var missingItems = scan.items.filter(function (it) { return it && it.exists === false; });
        var warnList = scan.warnings.map(msgOf).filter(Boolean);
        body = h('div', null,
          stepsNode,
          h(Banner, { tone: 'info', icon: 'info' }, '扫描只读取文件信息，尚未建立索引。确认下方结果后，点击「确认建立索引」才会解析并写入知识库。'),
          missingItems.length || warnList.length ? h('div', { style: { marginTop: '10px', display: 'flex', flexDirection: 'column', gap: '6px' } },
            missingItems.map(function (it, i) { return h(Banner, { key: 'mi' + i, tone: 'warn', title: '路径不可用', children: str(it.path) + (it.warning ? '：' + msgOf(it) : '（不存在或无法访问）') }); }),
            warnList.map(function (w, i) { return h(Banner, { key: 'w' + i, tone: 'warn', children: w }); })
          ) : null,
          h('div', { className: 'zwby-scan__stats' },
            statDefs.map(function (s, i) {
              return h('div', { key: i, className: cn('zwby-scanstat', s.tone && 'zwby-scanstat--' + s.tone) },
                h('div', { className: 'zwby-scanstat__value' }, fmtNumber(s.value)),
                h('div', { className: 'zwby-scanstat__label' }, s.label)
              );
            })
          ),
          h('div', { className: 'zwby-scan__summary' },
            '预计新增或更新 ', h('b', {}, fmtNumber(Math.max(0, sum.supported - sum.alreadyIndexed - sum.duplicates))), ' 个文件；',
            sum.alreadyIndexed > 0 ? h(Fragment, null, '已在库的 ', h('b', {}, fmtNumber(sum.alreadyIndexed)), ' 个文件不会重复写入；') : null,
            sum.duplicates > 0 ? h(Fragment, null, ' ', h('b', {}, fmtNumber(sum.duplicates)), ' 个重复文件会被跳过；') : null,
            sum.unsupported > 0 ? h(Fragment, null, ' ', h('b', {}, fmtNumber(sum.unsupported)), ' 个文件暂不支持解析；') : null,
            sum.needsOcr > 0 ? h(Fragment, null, ' ', h('b', {}, fmtNumber(sum.needsOcr)), ' 个文件预计需要 OCR（若当前未启用 OCR 可能会被跳过）。') : null,
            sum.excluded > 0 ? h(Fragment, null, ' 已按排除规则排除 ', h('b', {}, fmtNumber(sum.excluded)), ' 个文件。') : null
          ),
          files.length ? h('div', { className: 'zwby-scanfiles' },
            h('button', { type: 'button', className: 'zwby-scanfiles__head', style: { width: '100%' }, 'aria-expanded': showFiles ? 'true' : 'false', onClick: function () { setShowFiles(function (v) { return !v; }); } },
              h('span', { className: 'zwby-row' }, h(Icon, { name: showFiles ? 'chevronDown' : 'chevronRight', size: 14 }), h('span', { className: 'zwby-strong' }, '文件明细'), h('span', { className: 'zwby-caption' }, files.length + ' 个文件')),
              h('span', { className: 'zwby-caption' }, showFiles ? '收起' : '展开查看')
            ),
            showFiles ? h('div', null,
              h('div', { className: 'zwby-scanfile', style: { flexWrap: 'wrap', gap: '6px' } },
                filterDefs.map(function (fd) {
                  return h('button', { key: fd.id, type: 'button', className: cn('zwby-chip', fileFilter === fd.id && 'is-on'), onClick: function () { setFileFilter(fd.id); setPage(0); } },
                    h('span', {}, fd.label), h('span', { className: 'zwby-chip__count' }, String(fd.count))
                  );
                })
              ),
              h('div', { className: 'zwby-scanfiles__list' },
                slice.length ? slice.map(function (f, i) {
                  var st = f && f.status ? f.status : 'unknown';
                  var meta = SCAN_STATUS_META[st] || { label: st === 'unknown' ? '未知' : st, tone: 'neutral' };
                  var fp = f && (f.path || f.file || f.name) ? str(f.path || f.file || f.name) : '';
                  var reason = f && (f.reason || f.message || f.error) ? str(f.reason || f.message || f.error) : '';
                  return h('div', { key: (f && f.path ? f.path : 'f' + i), className: 'zwby-scanfile' },
                    h(Badge, { tone: meta.tone }, meta.label),
                    h('div', { className: 'zwby-scanfile__body' },
                      h('div', { className: 'zwby-scanfile__name' }, fp || '（无路径信息）'),
                      reason ? h('div', { className: 'zwby-scanfile__reason' }, reason) : null
                    )
                  );
                }) : h('div', { className: 'zwby-empty zwby-empty--compact', style: { border: 0 } }, h('div', { className: 'zwby-empty__text' }, '该状态没有文件。'))
              ),
              pageCount > 1 ? h('div', { className: 'zwby-pager' },
                h('button', { type: 'button', className: 'zwby-btn zwby-btn--ghost zwby-btn--sm', disabled: curPage <= 0, onClick: function () { setPage(curPage - 1); } }, h(Icon, { name: 'chevronLeft', size: 13 }), '上一页'),
                h('span', { className: 'zwby-num' }, '第 ' + (curPage + 1) + ' / ' + pageCount + ' 页'),
                h('button', { type: 'button', className: 'zwby-btn zwby-btn--ghost zwby-btn--sm', disabled: curPage >= pageCount - 1, onClick: function () { setPage(curPage + 1); } }, '下一页', h(Icon, { name: 'chevronRight', size: 13 }))
              ) : null
            ) : null
          ) : h('div', { className: 'zwby-hint', style: { marginTop: '8px' } }, '扫描结果未包含文件明细，仍可根据上方统计确认建立索引。'),
          commitError ? h('div', { style: { marginTop: '10px' } }, h(Banner, { tone: 'danger', title: '建立索引失败', children: commitError })) : null
        );
        footer = h(Fragment, null,
          h('span', { className: 'zwby-modal-foot__hint' }, h(Icon, { name: 'info', size: 13 }), '共 ' + items.length + ' 项来源 · 索引尚未写入'),
          h('button', { type: 'button', className: 'zwby-btn zwby-btn--ghost', disabled: commitBusy, onClick: function () { setStep('select'); setError(null); } }, '返回修改'),
          h('button', { type: 'button', className: 'zwby-btn zwby-btn--ghost', disabled: commitBusy, onClick: finish }, '取消'),
          h('button', { type: 'button', className: 'zwby-btn zwby-btn--primary', disabled: commitBusy || !scan.scanId, title: scan.scanId ? '' : '扫描结果缺少标识，请返回重新扫描', onClick: doCommit }, commitBusy ? h(Spinner) : h(Icon, { name: 'check', size: 15 }), commitBusy ? '正在建立索引…' : '确认建立索引')
        );
      } else {
        // 选择来源
        var selectedChips = selected.map(function (p) {
          return h('span', { key: p, className: 'zwby-chip', title: p },
            h(Icon, { name: mode === 'file' ? 'fileText' : 'folder', size: 13 }),
            h('span', { style: { maxWidth: '260px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, shortPath(p, 48)),
            h('button', { type: 'button', className: 'zwby-chip__x', 'aria-label': '移除 ' + p, onClick: function () { removeSelected(p); } }, h(Icon, { name: 'x', size: 11 }))
          );
        });
        var manualChips = manualPaths.filter(function (p) { return selected.indexOf(p) < 0; }).map(function (p) {
          return h('span', { key: 'm:' + p, className: 'zwby-chip', title: p },
            h(Icon, { name: 'edit', size: 12 }),
            h('span', { style: { maxWidth: '260px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, shortPath(p, 48)),
            h('button', { type: 'button', className: 'zwby-chip__x', 'aria-label': '移除 ' + p, onClick: function () { removeManualPath(p); } }, h(Icon, { name: 'x', size: 11 }))
          );
        });
        body = h('div', null,
          stepsNode,
          h('div', { className: 'zwby-tabs', role: 'tablist', 'aria-label': '来源类型', style: { marginBottom: '4px' } },
            h('button', { type: 'button', role: 'tab', 'aria-selected': mode === 'directory' ? 'true' : 'false', className: cn('zwby-tab', mode === 'directory' && 'is-active'), disabled: busy, onClick: function () { switchMode('directory'); } }, h(Icon, { name: 'folder', size: 14 }), '添加目录'),
            h('button', { type: 'button', role: 'tab', 'aria-selected': mode === 'file' ? 'true' : 'false', className: cn('zwby-tab', mode === 'file' && 'is-active'), disabled: busy, onClick: function () { switchMode('file'); } }, h(Icon, { name: 'fileText', size: 14 }), '添加文件')
          ),
          h('div', { className: 'zwby-add__intro' },
            h('div', { className: 'zwby-caption' }, mode === 'directory' ? '进入目录后勾选要收录的目录（可跨位置多选）；也可直接选取当前目录。' : '进入目录后勾选要收录的文件（可跨目录多选）；也可以直接粘贴绝对路径。')
          ),
          h(FsBrowser, { key: mode, mode: mode === 'file' ? 'file' : 'dir', multiple: true, value: selected, onChange: setSelected, startPath: '' }),
          h('div', { className: 'zwby-add__section' },
            h('button', { type: 'button', className: 'zwby-add__fold', 'aria-expanded': manualOpen ? 'true' : 'false', onClick: function () { setManualOpen(function (v) { return !v; }); } },
              h(Icon, { name: manualOpen ? 'chevronDown' : 'chevronRight', size: 13 }), '手动编辑 / 粘贴绝对路径', h('span', { className: 'zwby-caption' }, '（每行一个，可多个）')
            ),
            manualOpen ? h('div', { className: 'zwby-add__manual' },
              h('textarea', { className: 'zwby-textarea zwby-textarea--mono', rows: 3, value: manual, placeholder: mode === 'directory' ? 'D:\\资料\\项目文档\nD:\\资料\\会议记录' : 'C:\\Users\\me\\Documents\\report.pdf\nC:\\Users\\me\\Documents\\notes.md', 'aria-label': '手动输入绝对路径', spellCheck: false, disabled: busy, onChange: function (e) { setManual(e.target.value); } }),
              h('div', { className: 'zwby-hint', style: { marginTop: '5px' } }, mode === 'directory' ? '按目录处理；每行一个绝对路径（Windows 盘符路径或 UNC 路径）。' : '按文件处理；每行一个绝对路径。不存在或格式错误的路径会在扫描时被标注。')
            ) : null
          ),
          (selectedChips.length || manualChips.length) ? h('div', { className: 'zwby-add__section' },
            h('div', { className: 'zwby-add__section-title' }, '将添加的' + (mode === 'directory' ? '目录' : '文件'), h('small', {}, '共 ' + items.length + ' 项 · 点击 × 移除')),
            h('div', { className: 'zwby-chosen' }, selectedChips, manualChips)
          ) : null,
          mode === 'directory' ? h('div', { className: 'zwby-add__section zwby-source-config', style: { marginTop: '14px' } },
            h('div', { className: 'zwby-field' },
              h('div', { className: 'zwby-label' }, '包含子目录'),
              h(Switch, { checked: includeSub, onChange: setIncludeSub, disabled: busy, ariaLabel: '包含子目录' }, includeSub ? '收录目录下的所有子目录' : '只收录所选目录这一层')
            ),
            h('div', { className: 'zwby-field' },
              h('label', { className: 'zwby-label', htmlFor: 'zwby-add-exclude' }, '排除规则', h('small', {}, 'globs · 换行或逗号分隔')),
              h('textarea', { id: 'zwby-add-exclude', className: 'zwby-textarea zwby-textarea--mono', rows: 2, value: exclude, placeholder: 'node_modules\n*.tmp', spellCheck: false, disabled: busy, onChange: function (e) { setExclude(e.target.value); } }),
              h('div', { className: 'zwby-hint' }, '示例：node_modules、.git、*.tmp、*.log。被排除的文件不计入发现数，会显示为「已排除」。')
            )
          ) : h('div', { className: 'zwby-hint', style: { marginTop: '12px' } }, '文件来源会按所选文件逐个处理，不受「包含子目录 / 排除规则」影响。'),
          error ? h('div', { style: { marginTop: '10px' } }, h(Banner, { tone: 'danger', role: 'alert', children: error })) : null
        );
        footer = h(Fragment, null,
          h('span', { className: 'zwby-modal-foot__hint' }, h(Icon, { name: 'info', size: 13 }), items.length ? ('已选 ' + items.length + ' 项 · 先扫描预览，不会直接写入') : '至少选择 1 项来源'),
          h('button', { type: 'button', className: 'zwby-btn zwby-btn--ghost', disabled: busy, onClick: finish }, '取消'),
          h('button', { type: 'button', className: 'zwby-btn zwby-btn--primary', disabled: busy || !items.length, onClick: doScan }, busy ? h(Spinner) : h(Icon, { name: 'search', size: 15 }), busy ? '正在扫描…' : '扫描并预览')
        );
      }
      return h(Modal, { title: title, subtitle: subtitle, icon: icon, size: 'lg', onClose: finish, busy: modalBusy, footer: footer }, body);
    }

    /* =====================================================================
     * Markdown 安全渲染（仅构造 React 元素；不注入 HTML；链接仅 http/https）
     * ===================================================================== */
    function safeHttpUrl(raw) {
      var u = str(raw).trim();
      if (!/^https?:\/\//i.test(u)) return null;
      try {
        var parsed = new URL(u);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
        return parsed.href;
      } catch (e) { return null; }
    }
    var INLINE_SRC = '`([^`]+)`|\\[(\\d+)\\]|\\[([^\\]]+)\\]\\(([^)\\s]+)\\)|\\*\\*([^*]+)\\*\\*|__([^_]+)__|\\*([^*\\n]+)\\*|_([^_\\n]+)_|~~([^~]+)~~';
    function renderInline(text, ctx, depth) {
      var s = str(text);
      var d = depth || 0;
      var out = [];
      if (d > 4) return [s];
      var re = new RegExp(INLINE_SRC, 'g');
      var m;
      var last = 0;
      var seq = 0;
      while ((m = re.exec(s)) !== null) {
        if (m.index > last) out.push(s.slice(last, m.index));
        var key = ctx.key + '-' + seq;
        seq++;
        if (m[1] !== undefined) {
          out.push(h('code', { key: key }, m[1]));
        } else if (m[2] !== undefined) {
          var idx = m[2];
          var hasCite = typeof ctx.onCite === 'function';
          out.push(h('button', {
            key: key, type: 'button', className: 'zwby-cite-ref', title: '查看引用来源 [' + idx + ']',
            'aria-label': '查看引用来源 ' + idx + ' 对应的原文',
            onClick: hasCite ? function () { ctx.onCite(idx); } : undefined,
            disabled: !hasCite
          }, '[' + idx + ']'));
        } else if (m[3] !== undefined) {
          var href = safeHttpUrl(m[4]);
          var label = renderInline(m[3], { onCite: ctx.onCite, key: key + '-l' }, d + 1);
          if (href) out.push(h('a', { key: key, href: href, target: '_blank', rel: 'noopener noreferrer', title: href }, label));
          else out.push(h('span', { key: key, className: 'zwby-md__badlink', title: '仅支持 http/https 链接' }, label));
        } else if (m[5] !== undefined || m[6] !== undefined) {
          out.push(h('strong', { key: key }, renderInline(m[5] !== undefined ? m[5] : m[6], { onCite: ctx.onCite, key: key + '-b' }, d + 1)));
        } else if (m[7] !== undefined || m[8] !== undefined) {
          out.push(h('em', { key: key }, renderInline(m[7] !== undefined ? m[7] : m[8], { onCite: ctx.onCite, key: key + '-e' }, d + 1)));
        } else if (m[9] !== undefined) {
          out.push(h('del', { key: key }, renderInline(m[9], { onCite: ctx.onCite, key: key + '-d' }, d + 1)));
        }
        last = m.index + m[0].length;
      }
      if (last < s.length) out.push(s.slice(last));
      return out;
    }
    function parseMarkdown(src) {
      var text = str(src).replace(/\r\n?/g, '\n');
      var lines = text.split('\n');
      var n = lines.length;
      var i = 0;
      var blocks = [];
      function isFence(l) { return /^\s*(```|~~~)/.test(l); }
      function isTableSep(l) { return /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l); }
      function splitRow(l) {
        return l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(function (c) { return c.trim(); });
      }
      while (i < n) {
        var line = lines[i];
        if (/^\s*$/.test(line)) { i++; continue; }
        var fenceM = line.match(/^\s*(```|~~~)\s*([\w+#.-]*)/);
        if (fenceM) {
          var fence = fenceM[1];
          var lang = fenceM[2] || '';
          var endRe = new RegExp('^\\s*' + (fence === '```' ? '```' : '~~~'));
          i++;
          var buf = [];
          while (i < n && !endRe.test(lines[i])) { buf.push(lines[i]); i++; }
          if (i < n) i++;
          blocks.push({ type: 'code', lang: lang, text: buf.join('\n') });
          continue;
        }
        var hm = line.match(/^\s{0,3}(#{1,4})\s+(.*)$/);
        if (hm) {
          blocks.push({ type: 'heading', level: hm[1].length, text: hm[2].replace(/\s+#+\s*$/, '') });
          i++;
          continue;
        }
        if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) { blocks.push({ type: 'hr' }); i++; continue; }
        if (/^\s{0,3}>\s?/.test(line)) {
          var q = [];
          while (i < n && /^\s{0,3}>\s?/.test(lines[i])) { q.push(lines[i].replace(/^\s{0,3}>\s?/, '')); i++; }
          blocks.push({ type: 'quote', text: q.join('\n') });
          continue;
        }
        if (/^\s{0,3}([-*+]|\d+[.)])\s+/.test(line)) {
          var ordered = /^\s{0,3}\d+[.)]\s+/.test(line);
          var items = [];
          while (i < n && /^\s{0,3}([-*+]|\d+[.)])\s+/.test(lines[i])) {
            items.push(lines[i].replace(/^\s{0,3}([-*+]|\d+[.)])\s+/, ''));
            i++;
          }
          blocks.push({ type: 'list', ordered: ordered, items: items });
          continue;
        }
        if (line.indexOf('|') >= 0 && i + 1 < n && isTableSep(lines[i + 1])) {
          var header = splitRow(line);
          i += 2;
          var rows = [];
          while (i < n && lines[i].indexOf('|') >= 0 && !/^\s*$/.test(lines[i])) { rows.push(splitRow(lines[i])); i++; }
          blocks.push({ type: 'table', header: header, rows: rows });
          continue;
        }
        var para = [];
        while (i < n && !/^\s*$/.test(lines[i]) && !isFence(lines[i]) && !/^\s{0,3}(#{1,4})\s+/.test(lines[i]) && !/^\s{0,3}>\s?/.test(lines[i]) && !/^\s{0,3}([-*+]|\d+[.)])\s+/.test(lines[i]) && !(lines[i].indexOf('|') >= 0 && i + 1 < n && isTableSep(lines[i + 1]))) {
          para.push(lines[i]); i++;
        }
        if (!para.length) { para.push(lines[i]); i++; }
        blocks.push({ type: 'paragraph', text: para.join('\n') });
      }
      return blocks;
    }
    function Markdown(props) {
      var blocks = parseMarkdown(str(props.content));
      var onCite = props.onCite;
      var nodes = blocks.map(function (b, bi) {
        if (b.type === 'heading') {
          var tag = 'h' + clamp(b.level, 1, 4);
          return h(tag, { key: 'b' + bi }, renderInline(b.text, { onCite: onCite, key: 'h' + bi }, 0));
        }
        if (b.type === 'paragraph') return h('p', { key: 'b' + bi }, renderInline(b.text, { onCite: onCite, key: 'p' + bi }, 0));
        if (b.type === 'list') {
          var ltag = b.ordered ? 'ol' : 'ul';
          return h(ltag, { key: 'b' + bi }, b.items.map(function (it, ii) {
            return h('li', { key: ii }, renderInline(it, { onCite: onCite, key: 'l' + bi + '-' + ii }, 0));
          }));
        }
        if (b.type === 'code') return h('pre', { key: 'b' + bi }, h('code', { key: 'c' }, b.text));
        if (b.type === 'quote') {
          return h('blockquote', { key: 'b' + bi }, b.text.split(/\n{2,}/).map(function (seg, si) {
            return h('p', { key: si }, renderInline(seg, { onCite: onCite, key: 'q' + bi + '-' + si }, 0));
          }));
        }
        if (b.type === 'hr') return h('hr', { key: 'b' + bi });
        if (b.type === 'table') {
          return h('div', { key: 'b' + bi, className: 'zwby-md__tablewrap' },
            h('table', null,
              h('thead', null, h('tr', null, b.header.map(function (c, ci) {
                return h('th', { key: ci }, renderInline(c, { onCite: onCite, key: 'th' + bi + '-' + ci }, 0));
              }))),
              h('tbody', null, b.rows.map(function (row, ri) {
                return h('tr', { key: ri }, row.map(function (c, ci) {
                  return h('td', { key: ci }, renderInline(c, { onCite: onCite, key: 'td' + bi + '-' + ri + '-' + ci }, 0));
                }));
              }))
            )
          );
        }
        return null;
      });
      return h('div', { className: 'zwby-md' }, nodes);
    }

    /* =====================================================================
     * 原文查看弹窗（高亮并滚动到 quote 所在行；支持已删除文件的快照回退）
     * ===================================================================== */
    function FileModal(props) {
      var fileId = props.fileId == null ? '' : str(props.fileId);
      var kbId = props.kbId;
      var quote = str(props.quote);
      var lineStart = props.lineStart == null ? null : num(props.lineStart, null);
      var lineEnd = props.lineEnd == null ? null : num(props.lineEnd, null);
      var [data, setData] = useState(null);
      var [loading, setLoading] = useState(true);
      var [error, setError] = useState(null);
      var [reloadTick, setReloadTick] = useState(0);
      var scrollRef = useRef(null);
      var aliveRef = useIsMountedRef();
      useEffect(function () {
        if (!fileId) { setData(null); setLoading(false); setError(null); return undefined; }
        var ctrl = new AbortController();
        setLoading(true); setError(null); setData(null);
        api.file(kbId, fileId, ctrl.signal).then(function (d) {
          if (!aliveRef.current) return;
          var obj = asObject(d);
          var fs = obj.file && typeof obj.file === 'object' ? obj.file : obj;
          var f = {};
          for (var fk in fs) { if (Object.prototype.hasOwnProperty.call(fs, fk)) f[fk] = fs[fk]; }
          if (f.content == null && obj.content != null) f.content = obj.content;
          if (f.truncated == null && obj.truncated != null) f.truncated = obj.truncated;
          setData(f); setLoading(false);
        }).catch(function (e) {
          if (!aliveRef.current || isAbortError(e)) return;
          setData(null); setError(e); setLoading(false);
        });
        return function () { ctrl.abort(); };
      }, [kbId, fileId, reloadTick, aliveRef]);
      var file = asObject(data);
      var contentRaw = file.content != null ? file.content : (file.text != null ? file.text : (file.extractedText != null ? file.extractedText : file.extracted));
      var hasContent = contentRaw !== undefined && contentRaw !== null;
      var content = str(contentRaw);
      var allLines = hasContent ? content.replace(/\r\n?/g, '\n').split('\n') : [];
      var hlSet = {};
      var qlines = quote.split(/\r?\n/).map(function (s) { return s.trim(); }).filter(function (s) { return s.length >= 2; });
      for (var li = 0; li < allLines.length; li++) {
        var t = allLines[li].trim();
        if (lineStart != null && (li + 1) >= lineStart && (li + 1) <= (lineEnd == null ? lineStart : lineEnd)) hlSet[li] = true;
        if (t && qlines.length) {
          for (var qi = 0; qi < qlines.length; qi++) {
            var ql = qlines[qi];
            if (t.indexOf(ql) >= 0 || (ql.indexOf(t) >= 0 && t.length >= 6)) { hlSet[li] = true; break; }
          }
        }
      }
      var firstHl = -1;
      for (var hi = 0; hi < allLines.length; hi++) { if (hlSet[hi]) { firstHl = hi; break; } }
      var WINDOW = 1800;
      var windowStart = 0;
      if (allLines.length > WINDOW + 300) {
        if (firstHl > 300) windowStart = Math.max(0, Math.min(firstHl - 160, allLines.length - WINDOW));
      }
      var shownLines = allLines.slice(windowStart, windowStart + WINDOW);
      useEffect(function () {
        if (loading || !data) return undefined;
        var tmr = setTimeout(function () {
          var box = scrollRef.current;
          if (!box) return;
          var el = box.querySelector('.zwby-file-line.is-hl');
          if (el && el.scrollIntoView) { try { el.scrollIntoView({ block: 'center', inline: 'nearest' }); } catch (e) { box.scrollTop = Math.max(0, el.offsetTop - box.clientHeight / 3); } }
        }, 70);
        return function () { clearTimeout(tmr); };
      }, [data, loading, quote, lineStart, lineEnd]);
      var filePath = str(file.path || file.filePath || props.pathFallback || '');
      var name = str(file.name) || nameOfPath(filePath) || '原文';
      var summaryText = str(file.summary || (file.ai && file.ai.summary) || '');
      var tags = normalizeTags(file.tags || (file.ai && file.ai.tags));
      var keyPoints = asArray(file.keyPoints || file.points || file.highlights || (file.ai && (file.ai.keyPoints || file.ai.points)));
      var category = str(file.category || (file.ai && file.ai.category));
      var is404 = !!(error && (e404(error)));
      function e404(e) { return e && (e.status === 404 || e.code === 'NOT_FOUND' || e.code === 'FILE_NOT_FOUND' || e.code === 'HTTP_404'); }
      var body = null;
      if (loading) {
        body = h('div', null,
          h('div', { className: 'zwby-skel zwby-skel--line', style: { width: '38%', height: '16px' } }),
          h('div', { className: 'zwby-skel zwby-skel--line', style: { width: '72%' } }),
          h('div', { className: 'zwby-skel zwby-skel--line', style: { width: '64%' } }),
          h('div', { className: 'zwby-skel', style: { height: '240px', marginTop: '16px', borderRadius: '12px' } })
        );
      } else if (!fileId || error || !data) {
        body = h('div', null,
          h('div', { className: 'zwby-filefallback' },
            h('div', { className: 'zwby-filefallback__title' }, h(Icon, { name: 'alertTriangle', size: 16 }), !fileId ? '缺少原文标识' : (is404 ? '原文文件已被移除或尚未索引' : '暂时无法读取原文')),
            h('p', { className: 'zwby-caption', style: { marginBottom: '8px' } }, is404 || !fileId ? '原始文件可能已被删除、移动或重新扫描。以下为引用时保留的来源路径与原文快照（如有）。' : '读取原文时发生错误，可重试；以下为引用时保留的来源路径与原文快照（如有）。'),
            filePath ? h('div', { className: 'zwby-filepath', style: { marginBottom: '10px' } }, [h(Icon, { key: 'i', name: 'file', size: 13 }), ' ', filePath]) : null,
            quote ? h('div', { className: 'zwby-quotesnap', style: { marginBottom: '0' } },
              h('div', { className: 'zwby-quotesnap__label' }, h(Icon, { name: 'quote', size: 12 }), '引用快照', (lineStart != null) ? (' · 第 ' + lineStart + (lineEnd != null && lineEnd !== lineStart ? '–' + lineEnd : '') + ' 行') : null),
              h('div', { className: 'zwby-quotesnap__text' }, quote)
            ) : null,
            error && !is404 ? h('div', { style: { marginTop: '10px' } }, h(Banner, { tone: 'danger', children: errText(error) })) : null
          ),
          error && !is404 ? h('div', { style: { marginTop: '10px' } }, h('button', { type: 'button', className: 'zwby-btn zwby-btn--outline zwby-btn--sm', onClick: function () { setReloadTick(function (x) { return x + 1; }); } }, h(Icon, { name: 'refresh', size: 13 }), '重新读取')) : null
        );
      } else {
        body = h('div', null,
          h('div', { className: 'zwby-filepath' }, h(Icon, { name: 'file', size: 13 }), ' ', filePath || name),
          h('div', { className: 'zwby-filemeta' },
            file.status ? h(Badge, { tone: (FILE_STATUS_META[file.status] || {}).tone || 'neutral', icon: 'fileText' }, (FILE_STATUS_META[file.status] || {}).label || file.status) : null,
            file.ext ? h('span', { className: 'zwby-tag' }, str(file.ext).replace(/^\./, '').toUpperCase()) : null,
            file.size != null ? h('span', { className: 'zwby-tag' }, fmtBytes(file.size)) : null,
            category ? h('span', { className: 'zwby-tag zwby-tag--brand' }, (CATEGORY_LABEL[category] || category)) : null,
            file.updatedAt ? h('span', { className: 'zwby-caption' }, '更新于 ' + fmtDateTime(file.updatedAt)) : null,
            file.modifiedAt ? h('span', { className: 'zwby-caption' }, '文件修改于 ' + fmtDateTime(file.modifiedAt)) : null
          ),
          (summaryText || tags.length || keyPoints.length) ? h('div', { className: 'zwby-insight' },
            h('div', { className: 'zwby-insight__head' }, h(Icon, { name: 'sparkles', size: 13 }), 'AI 摘要与标签'),
            summaryText ? h('div', { className: 'zwby-insight__text' }, summaryText) : null,
            keyPoints.length ? h('ul', { className: 'zwby-insight__points' }, keyPoints.map(function (p, i) { return h('li', { key: i }, typeof p === 'string' ? p : str(p && (p.text || p.point || p.title || ''))); })) : null,
            tags.length ? h('div', { className: 'zwby-tags', style: { marginTop: '8px' } }, tags.map(function (tg, i) { return h('span', { key: i, className: 'zwby-tag zwby-tag--brand' }, h(Icon, { name: 'tag', size: 11 }), tg); })) : null
          ) : null,
          quote ? h('div', { className: 'zwby-quotesnap' },
            h('div', { className: 'zwby-quotesnap__label' },
              h(Icon, { name: 'quote', size: 12 }), '引用片段',
              (lineStart != null) ? (' · 第 ' + lineStart + (lineEnd != null && lineEnd !== lineStart ? '–' + lineEnd : '') + ' 行') : null,
              firstHl < 0 ? h('span', { className: 'zwby-tag', style: { marginLeft: '4px' } }, '未在正文中精确匹配，可能来自摘要或旧版本') : null
            ),
            h('div', { className: 'zwby-quotesnap__text' }, quote)
          ) : null,
          !hasContent ? h('div', { className: 'zwby-filefallback' },
            h('div', { className: 'zwby-filefallback__title' }, h(Icon, { name: 'fileText', size: 16 }), '暂无提取文本'),
            h('p', { className: 'zwby-caption' }, '这个文件可能尚未完成解析、是暂不支持的格式，或需要 OCR。可在「数据来源」中重新扫描。')
          ) : (
            windowStart > 0 || allLines.length > WINDOW
              ? h('div', { className: 'zwby-caption', style: { marginBottom: '6px' } }, '共 ' + allLines.length + ' 行' + (windowStart > 0 ? '，当前从第 ' + (windowStart + 1) + ' 行开始显示' : '，仅显示前 ' + Math.min(WINDOW, allLines.length) + ' 行') + (firstHl >= 0 ? '，已定位到引用所在行' : ''))
              : null
            ,
            h('div', { className: 'zwby-filescroll', ref: scrollRef, tabIndex: 0, 'aria-label': '提取原文' },
              h('div', { className: 'zwby-file-code' },
                content === '' ? h('div', { className: 'zwby-filescroll__loading zwby-caption' }, '提取到的文本为空。') :
                shownLines.map(function (ln, idx) {
                  var g = windowStart + idx;
                  return h('div', { key: g, className: cn('zwby-file-line', hlSet[g] && 'is-hl') },
                    h('span', { className: 'zwby-file-line__no', 'aria-hidden': 'true' }, String(g + 1)),
                    h('span', { className: 'zwby-file-line__text' }, ln === '' ? ' ' : ln)
                  );
                })
              )
            )
          ),
          file.error ? h('div', { style: { marginTop: '10px' } }, h(Banner, { tone: 'warn', title: '解析提示', children: str(file.error) })) : null
        );
      }
      var footer = h(Fragment, null,
        h('span', { className: 'zwby-modal-foot__hint' }, h(Icon, { name: 'info', size: 13 }), hasContent && !loading && data ? ('共 ' + allLines.length + ' 行 · 仅用于阅读，原文不会被修改') : '引用快照会保留来源路径与原文片段'),
        h('button', { type: 'button', className: 'zwby-btn zwby-btn--primary', onClick: props.onClose }, '关闭')
      );
      return h(Modal, {
        title: name, subtitle: loading ? '正在读取提取原文…' : (quote ? '已定位到引用所在行，高亮区域即引用片段' : '文件提取原文'),
        icon: 'fileText', size: 'full', onClose: props.onClose, footer: footer
      }, body);
    }

    /* =====================================================================
     * 重复组报告弹窗
     * ===================================================================== */
    function normalizeDedupe(raw) {
      var root = asObject(raw);
      var rep = asObject(root.report || root.result || root);
      var rawGroups = asArray(rep.groups);
      if (!rawGroups.length && Array.isArray(rep.duplicateGroups)) rawGroups = rep.duplicateGroups;
      function fileOf(f) {
        if (f == null) return null;
        if (typeof f === 'string') return { id: '', path: f, name: nameOfPath(f), size: null };
        var o = asObject(f);
        var p = str(o.path || o.filePath || o.name || '');
        return { id: str(o.id || o.fileId || ''), path: p, name: str(o.name) || nameOfPath(p), size: o.size != null ? num(o.size, 0) : null };
      }
      var groups = [];
      rawGroups.forEach(function (g) {
        if (!g) return;
        if (Array.isArray(g)) g = { files: g };
        var o = asObject(g);
        var keep = fileOf(o.keep || o.keepFile || o.canonical || o.original || null);
        var dupIn = asArray(o.duplicates || o.duplicatesFiles || o.extra || o.copies);
        var filesIn = asArray(o.files || o.items || o.members);
        if (!keep && filesIn.length) {
          keep = fileOf(filesIn[0]);
          dupIn = filesIn.slice(1);
          if (o.keep !== undefined && typeof o.keep === 'number' && filesIn[o.keep]) { keep = fileOf(filesIn[o.keep]); dupIn = filesIn.filter(function (_, i) { return i !== o.keep; }); }
        }
        var dups = dupIn.map(fileOf).filter(Boolean);
        if (keep || dups.length) groups.push({ keep: keep, duplicates: dups, hash: str(o.hash || o.fingerprint || ''), size: o.size != null ? num(o.size, 0) : null });
      });
      var dupCount = 0;
      var reclaim = 0;
      groups.forEach(function (g) {
        dupCount += g.duplicates.length;
        var sz = g.size != null ? g.size : (g.keep && g.keep.size != null ? g.keep.size : 0);
        reclaim += sz * g.duplicates.length;
      });
      return {
        groups: groups,
        checked: num(rep.filesChecked != null ? rep.filesChecked : (rep.checked != null ? rep.checked : (rep.filesScanned != null ? rep.filesScanned : rep.scanned)), 0),
        duplicateGroups: num(rep.duplicateGroups != null ? rep.duplicateGroups : rep.groupCount, groups.length),
        duplicateFiles: num(rep.duplicateFiles != null ? rep.duplicateFiles : rep.duplicates, dupCount),
        reclaimableBytes: num(rep.reclaimableBytes != null ? rep.reclaimableBytes : rep.wastedBytes, reclaim),
        raw: rep
      };
    }
    function DedupeDialog(props) {
      var [report, setReport] = useState(null);
      var [loading, setLoading] = useState(true);
      var [error, setError] = useState(null);
      var [tick, setTick] = useState(0);
      var aliveRef = useIsMountedRef();
      useEffect(function () {
        var ctrl = new AbortController();
        setLoading(true); setError(null);
        api.dedupe(props.kbId).then(function (d) {
          if (!aliveRef.current) return;
          setReport(normalizeDedupe(d)); setLoading(false);
        }).catch(function (e) {
          if (!aliveRef.current || isAbortError(e)) return;
          setError(errText(e)); setLoading(false);
        });
        return function () { ctrl.abort(); };
      }, [props.kbId, tick, aliveRef]);
      var body;
      if (loading) {
        body = h('div', null,
          h('div', { className: 'zwby-skel zwby-skel--line', style: { width: '68%' } }),
          h('div', { className: 'zwby-skel', style: { height: '86px', margin: '12px 0', borderRadius: '12px' } }),
          h('div', { className: 'zwby-skel', style: { height: '86px', margin: '12px 0', borderRadius: '12px' } }),
          h('div', { className: 'zwby-caption' }, '正在本地比较文件指纹，不会调用模型…')
        );
      } else if (error) {
        body = h('div', null,
          h(Banner, { tone: 'danger', title: '重复检测失败', children: error }),
          h('div', { style: { marginTop: '10px' } }, h('button', { type: 'button', className: 'zwby-btn zwby-btn--outline zwby-btn--sm', onClick: function () { setTick(function (x) { return x + 1; }); } }, h(Icon, { name: 'refresh', size: 13 }), '重试'))
        );
      } else if (!report || !report.groups.length) {
        body = h('div', null,
          h(EmptyState, { icon: 'checkCircle', title: '没有发现重复文件', text: '按内容指纹比较完成，当前知识库中没有内容完全相同的文件。' + (report && report.checked ? '本次共检查 ' + fmtNumber(report.checked) + ' 个文件。' : '') })
        );
      } else {
        var r = report;
        body = h('div', null,
          h('div', { className: 'zwby-dedupe__summary' },
            '已检查 ', h('b', {}, fmtNumber(r.checked)), ' 个文件，发现 ', h('b', {}, fmtNumber(r.groups.length)), ' 组重复、', h('b', {}, fmtNumber(r.duplicateFiles)), ' 个重复文件',
            r.reclaimableBytes > 0 ? h(Fragment, null, '，重复内容约 ', h('b', {}, fmtBytes(r.reclaimableBytes))) : null, '。'
          ),
          r.groups.map(function (g, gi) {
            var hasKeepId = g.keep && g.keep.id;
            return h('div', { key: gi, className: 'zwby-dupegroup' },
              h('div', { className: 'zwby-dupegroup__head' },
                h('span', { className: 'zwby-strong' }, '重复组 ' + (gi + 1)),
                g.size ? h('span', { className: 'zwby-tag' }, '每个 ' + fmtBytes(g.size)) : null,
                h('span', { className: 'zwby-caption' }, g.keep && g.keep.size != null ? ('大小 ' + fmtBytes(g.keep.size)) : ''),
                h('span', { className: 'zwby-spacer' }),
                h('span', { className: 'zwby-caption' }, '保留 1 个 · 重复 ' + g.duplicates.length + ' 个')
              ),
              g.keep ? h('div', { className: 'zwby-dupefile' },
                h('span', { className: 'zwby-dupefile__tag' }, '保留'),
                hasKeepId ? h('button', { type: 'button', className: 'zwby-btn zwby-btn--link zwby-dupefile__path', title: '查看原文', onClick: function () { props.onOpenFile(g.keep.id, g.keep.path); } }, g.keep.path || g.keep.name) : h('span', { className: 'zwby-dupefile__path' }, g.keep.path || g.keep.name)
              ) : null,
              g.duplicates.map(function (f, fi) {
                return h('div', { key: fi, className: 'zwby-dupefile' },
                  h('span', { className: 'zwby-dupefile__tag zwby-dupefile__tag--dup' }, '重复'),
                  f.id ? h('button', { type: 'button', className: 'zwby-btn zwby-btn--link zwby-dupefile__path', title: '查看原文', onClick: function () { props.onOpenFile(f.id, f.path); } }, f.path || f.name) : h('span', { className: 'zwby-dupefile__path' }, f.path || f.name)
                );
              })
            );
          }),
          h('div', { className: 'zwby-detail__hint' }, h(Icon, { name: 'info', size: 13 }), '重复检测只在本地按内容指纹比较。这里只是报告，不会自动删除任何文件，也不会改动来源。如需整理，可到「数据来源」中移除相应来源或文件。')
        );
      }
      var footer = h(Fragment, null,
        h('span', { className: 'zwby-modal-foot__hint' }, h(Icon, { name: 'cpu', size: 13 }), '本地任务 · 不调用模型、不消耗 token'),
        h('button', { type: 'button', className: 'zwby-btn zwby-btn--primary', onClick: props.onClose }, '关闭')
      );
      return h(Modal, { title: '重复组报告', subtitle: '内容指纹相同的文件会被归为一组', icon: 'layers', size: 'lg', onClose: props.onClose, footer: footer },
        body
      );
    }

    /* =====================================================================
     * AI 加工
     * ===================================================================== */

    function modelState(model) {
      var m = asObject(model);
      var has = !!(str(m.provider) || str(m.model));
      var reason = str(m.reason || m.error || '');
      var unavailable = m.available === false || m.configured === false || m.ok === false;
      if (!has) {
        return {
          ready: false,
          label: '未配置模型',
          reason: reason || '当前没有可用的 DSH 默认模型。你仍可运行「建立索引」「重复检测」等本地任务，或到「设置」中配置自定义模型。'
        };
      }
      if (unavailable) {
        return {
          ready: false,
          label: limitText(m),
          reason: reason || '当前模型暂不可用，请检查 DSH 默认模型，或在「设置」中切换自定义模型。'
        };
      }
      return { ready: true, label: limitText(m), reason: '' };
    }

    function planOptNum() {
      for (var i = 0; i < arguments.length; i++) {
        var v = arguments[i];
        if (v !== undefined && v !== null && v !== '' && isFinite(Number(v))) return Number(v);
      }
      return NaN;
    }

    function normalizePlan(raw) {
      var d = asObject(raw);
      var p = asObject(d.plan || d);
      var est = asObject(p.estimate);
      var sel = asObject(p.selection);
      var groups = asArray(p.groups).map(function (g, i) {
        var x = asObject(g);
        return {
          index: num(x.index, i + 1),
          fileCount: num(x.fileCount, 0),
          chars: num(x.chars, 0),
          titles: asArray(x.titles).map(function (t) { return str(t); }).filter(Boolean)
        };
      });
      var items = asArray(p.items || d.items).map(function (it, i) {
        var x = asObject(it);
        return {
          index: num(x.index, i + 1),
          title: str(x.title || x.label || x.path || x.fileId || ('第 ' + (i + 1) + ' 项')),
          path: str(x.path || ''),
          fileId: str(x.fileId || '')
        };
      });
      var warnings = [];
      asArray(p.warnings).concat(asArray(d.warnings)).forEach(function (w) {
        var t = msgOf(w);
        if (t && warnings.indexOf(t) < 0) warnings.push(t);
      });
      var reasons = [];
      asArray(p.reasons).forEach(function (w) {
        var t = msgOf(w);
        if (t && reasons.indexOf(t) < 0) reasons.push(t);
      });
      var task = str(p.task || d.task || '');
      var meta = TASK_META[task] || {};
      return {
        task: task,
        label: str(p.label || meta.label || '任务'),
        description: str(p.description || meta.desc || ''),
        requiresModel: typeof p.requiresModel === 'boolean' ? p.requiresModel : !meta.local,
        model: p.model && typeof p.model === 'object' ? p.model : null,
        itemCount: planOptNum(p.itemCount, sel.fileCount, p.fileCount),
        unit: str(p.unit || meta.unit || '项'),
        fileCount: planOptNum(sel.fileCount, p.fileCount, p.itemCount),
        groups: groups,
        items: items,
        calls: planOptNum(est.calls, est.modelCalls, est.callCount),
        inputTokens: planOptNum(est.inputTokens, est.tokensIn),
        outputTokens: planOptNum(est.outputTokens, est.tokensOut),
        totalTokens: planOptNum(est.totalTokens, est.tokens, est.total),
        note: str(est.note || ''),
        targetSlug: str(p.targetSlug || ''),
        targetTitle: str(p.targetTitle || ''),
        warnings: warnings,
        reasons: reasons,
        canRun: p.canRun !== false,
        raw: p
      };
    }

    function draftRefsFrom(job) {
      var r = asObject(job && job.result);
      return asArray(r.drafts).map(function (d, i) {
        var x = asObject(d);
        return {
          id: str(x.id || x.draftId),
          title: str(x.title || '未命名草稿'),
          slug: str(x.slug || ''),
          kind: str(x.kind || 'new')
        };
      }).filter(function (d) { return !!d.id; });
    }

    function jobResultChips(job) {
      var r = asObject(job && job.result);
      var chips = [];
      function add(label, vals) {
        for (var i = 0; i < vals.length; i++) {
          var v = vals[i];
          if (v === undefined || v === null || v === '' || Array.isArray(v)) continue;
          if (!isFinite(Number(v))) continue;
          chips.push({ label: label, value: Number(v) });
          return;
        }
      }
      add('已索引', [r.indexed, r.indexedFiles]);
      add('新增', [r.added]);
      add('更新', [r.updated]);
      add('移除', [r.removed]);
      add('跳过', [r.skipped]);
      add('重复文件', [r.duplicateFiles, r.duplicates]);
      add('生成草稿', [Array.isArray(r.drafts) ? r.drafts.length : r.draftsCreated, r.draftsCreated]);
      add('矛盾发现', [r.conflicts, r.conflictCount]);
      add('预计 OCR', [r.needsOcr]);
      add('暂不支持', [r.unsupported]);
      return chips;
    }

    function AITaskView(props) {
      var kbId = props.kbId;
      var model = props.model;
      var version = props.version;
      var liveJob = props.activeJob || null;
      var jobs = asArray(props.jobs);
      var ov = asObject(props.overview);
      var ovCounts = asObject(ov.counts || ov.stats);
      var toast = props.toast || function () {};
      var aliveRef = useIsMountedRef();
      var [task, setTask] = useState('compile');
      var [selected, setSelected] = useState([]);
      var [instructions, setInstructions] = useState('');
      var [compileMode, setCompileMode] = useState('new');
      var [targetSlug, setTargetSlug] = useState('');
      var [sources, setSources] = useState([]);
      var [sourcesLoading, setSourcesLoading] = useState(true);
      var [sourcesError, setSourcesError] = useState(null);
      var [srcTick, setSrcTick] = useState(0);
      var [pages, setPages] = useState([]);
      var [pagesLoading, setPagesLoading] = useState(false);
      var [plan, setPlan] = useState(null);
      var [planning, setPlanning] = useState(false);
      var [planError, setPlanError] = useState(null);
      var [starting, setStarting] = useState(false);
      var [startError, setStartError] = useState(null);
      var [pickedJob, setPickedJob] = useState(null);
      var [actionBusy, setActionBusy] = useState('');
      var [historyOpen, setHistoryOpen] = useState(false);
      var [cancelTarget, setCancelTarget] = useState(null);
      var [skipTarget, setSkipTarget] = useState(null);
      var taskTouchedRef = useRef(false);

      var ms = modelState(model);
      var liveActive = isActiveJob(liveJob);
      var currentJob = pickedJob || liveJob;
      var currentIsLive = !!(liveJob && currentJob && currentJob.id === liveJob.id);
      var meta = TASK_META[task] || {};
      var localTask = !!meta.local;
      var needsModel = !localTask;

      /* 推荐流程：先索引 → 再理解 → 再编译 → 人工审核（依据概览统计与最近任务） */
      var wfFiles = firstNum(ovCounts.files, 0);
      var wfPages = firstNum(ovCounts.pages, 0);
      var wfPending = firstNum(ovCounts.pendingDrafts, props.pendingCount || 0);
      var wfSummarized = firstNum(ovCounts.summarized, 0);
      var wfClassified = firstNum(ovCounts.classified, 0);
      var wfDone = {};
      jobs.forEach(function (j) { if (j && j.task && j.status === 'completed') wfDone[j.task] = true; });
      var wfIndexDone = wfFiles > 0 || !!wfDone.index;
      var wfUnderstandDone = wfSummarized > 0 || wfClassified > 0 || !!wfDone.summary || !!wfDone.classify;
      var wfCompileDone = wfPages > 0 || wfPending > 0 || !!wfDone.compile || !!wfDone.relate || !!wfDone.conflicts;
      var wfReviewDone = wfCompileDone && wfPending === 0;
      var wfSteps = [
        { key: 'index', n: '1', title: '建立索引', sub: '本地解析文件、建立全文索引，不消耗 token', done: wfIndexDone,
          hint: wfIndexDone ? ('已索引 ' + fmtNumber(wfFiles) + ' 个文件') : '先做这一步：本地解析，不消耗 token', task: 'index' },
        { key: 'understand', n: '2', title: '理解资料', sub: '生成摘要、智能分类，让 AI 读懂每份文件', done: wfUnderstandDone,
          hint: wfUnderstandDone ? (wfSummarized > 0 ? ('已生成摘要 ' + fmtNumber(wfSummarized) + ' 篇') : '已完成摘要 / 分类') : 'AI 理解：摘要、要点、标签与分类',
          task: wfSummarized > 0 && wfClassified === 0 ? 'classify' : 'summary' },
        { key: 'compile', n: '3', title: '编译 Wiki', sub: '跨文件归纳成专题草稿，保留原文引用', done: wfCompileDone,
          hint: wfCompileDone ? (wfPages > 0 ? ('已有 ' + fmtNumber(wfPages) + ' 篇正式 Wiki') : '已有草稿产出') : 'AI 归纳：按主题分组编译，生成带来源的草稿', task: 'compile' },
        { key: 'review', n: '4', title: '人工审核', sub: '在「待确认」里逐篇修改、采纳或忽略草稿', done: wfReviewDone,
          hint: wfPending > 0 ? ('有 ' + fmtNumber(wfPending) + ' 篇待确认，采纳后才会写入正式 Wiki') : (wfReviewDone ? '草稿已全部处理，正式 Wiki 已更新' : '草稿不会自动写入正式 Wiki'), action: 'drafts' }
      ];
      var wfRecommendedKey = '';
      if (!wfIndexDone) wfRecommendedKey = 'index';
      else if (wfPending > 0) wfRecommendedKey = 'review';
      else if (!wfUnderstandDone) wfRecommendedKey = 'understand';
      else if (!wfCompileDone) wfRecommendedKey = 'compile';
      var wfRecommendedTask = '';
      if (wfRecommendedKey === 'index') wfRecommendedTask = 'index';
      else if (wfRecommendedKey === 'understand') wfRecommendedTask = wfSummarized > 0 && wfClassified === 0 ? 'classify' : 'summary';
      else if (wfRecommendedKey === 'compile') wfRecommendedTask = 'compile';
      var wfRecommendedLabel = '';
      if (wfRecommendedKey === 'review') wfRecommendedLabel = '人工审核草稿';
      else if (wfRecommendedKey) wfRecommendedLabel = (TASK_META[wfRecommendedTask] || {}).label || '';

      /* 来源范围（用于 chips） */
      useEffect(function () {
        if (!kbId) return undefined;
        var alive = true;
        var ctrl = new AbortController();
        setSourcesLoading(true);
        setSourcesError(null);
        api.sources(kbId, ctrl.signal).then(function (d) {
          if (!alive) return;
          var list = asArray(asObject(d).sources).map(function (s) {
            var x = asObject(s);
            return {
              id: str(x.id || x.sourceId),
              path: str(x.path),
              kind: str(x.kind || x.type || 'directory'),
              fileCount: firstNum(x.fileCount, x.indexedCount, 0)
            };
          }).filter(function (s) { return !!s.id; });
          setSources(list);
          setSourcesLoading(false);
        }).catch(function (e) {
          if (!alive || e.name === 'AbortError') return;
          setSourcesError(errText(e));
          setSourcesLoading(false);
        });
        return function () { alive = false; ctrl.abort(); };
      }, [kbId, version, srcTick]);

      /* 范围失效清理 */
      useEffect(function () {
        setSelected(function (prev) {
          if (!prev.length) return prev;
          var ids = {};
          sources.forEach(function (s) { ids[s.id] = 1; });
          var next = prev.filter(function (id) { return ids[id]; });
          return next.length === prev.length ? prev : next;
        });
      }, [sources]);

      /* 编译目标页面列表 */
      useEffect(function () {
        if (!kbId || task !== 'compile' || compileMode !== 'update') return undefined;
        var alive = true;
        var ctrl = new AbortController();
        setPagesLoading(true);
        api.pages(kbId, ctrl.signal).then(function (d) {
          if (!alive) return;
          var list = asArray(asObject(d).pages).map(function (p) {
            var x = asObject(p);
            return { slug: str(x.slug), title: str(x.title || x.slug), category: str(x.category || '') };
          }).filter(function (p) { return !!p.slug; });
          setPages(list);
          setPagesLoading(false);
          setTargetSlug(function (prev) {
            if (prev && list.some(function (p) { return p.slug === prev; })) return prev;
            return list.length ? list[0].slug : '';
          });
        }).catch(function (e) {
          if (!alive || e.name === 'AbortError') return;
          setPages([]);
          setPagesLoading(false);
        });
        return function () { alive = false; ctrl.abort(); };
      }, [kbId, task, compileMode, version]);

      /* 输入变化后旧计划作废 */
      useEffect(function () {
        setPlan(null);
        setPlanError(null);
        setStartError(null);
      }, [task, selected, compileMode, targetSlug, instructions]);

      /* 切换知识库时重置 */
      useEffect(function () {
        setSelected([]);
        setInstructions('');
        setCompileMode('new');
        setTargetSlug('');
        setPlan(null);
        setPlanError(null);
        setStartError(null);
        setPickedJob(null);
        setHistoryOpen(false);
        setCancelTarget(null);
        setSkipTarget(null);
        setActionBusy('');
        taskTouchedRef.current = false;
        setTask('compile');
      }, [kbId]);

      /* 当前任务换了（例如新任务开始）就回到实时任务 */
      useEffect(function () {
        setPickedJob(null);
      }, [liveJob ? liveJob.id : '']);

      /* 新手引导：用户还没手动选过任务时，自动跟随推荐步骤 */
      useEffect(function () {
        if (taskTouchedRef.current || liveActive) return;
        if (!wfRecommendedTask) return;
        var rm = TASK_META[wfRecommendedTask];
        if (rm && !rm.local && !ms.ready) return;
        if (task !== wfRecommendedTask) setTask(wfRecommendedTask);
      }, [kbId, wfRecommendedTask, liveActive, ms.ready]);

      function handleNavigate(id) { if (props.onNavigate) props.onNavigate(id); }

      function buildPayload() {
        var payload = { task: task };
        if (selected.length) payload.sourceIds = selected.slice();
        if (instructions.trim()) payload.instructions = instructions.trim();
        if (task === 'compile' && compileMode === 'update' && targetSlug) payload.targetSlug = targetSlug;
        return payload;
      }

      function handlePlan() {
        if (planning || starting) return;
        if (needsModel && !ms.ready) {
          setPlanError({ message: ms.reason, code: 'MODEL_UNAVAILABLE' });
          return;
        }
        setPlanning(true);
        setPlanError(null);
        setStartError(null);
        api.planJob(kbId, buildPayload()).then(function (d) {
          if (!aliveRef.current) return;
          setPlanning(false);
          setPlan(normalizePlan(d));
        }).catch(function (e) {
          if (!aliveRef.current) return;
          setPlanning(false);
          setPlan(null);
          var aj = null;
          try { aj = activeJobFromError(e); } catch (err) { aj = null; }
          if (aj && props.onAdoptJob) props.onAdoptJob(aj);
          setPlanError(e);
        });
      }

      function handleStart() {
        if (!plan || starting || planning) return;
        if (needsModel && !ms.ready) {
          setStartError({ message: ms.reason, code: 'MODEL_UNAVAILABLE' });
          return;
        }
        if (!plan.canRun) {
          setStartError({ message: (plan.reasons && plan.reasons.length) ? plan.reasons.join('；') : '当前条件不满足，请调整后重新查看计划。' });
          return;
        }
        setStarting(true);
        setStartError(null);
        api.startJob(kbId, buildPayload()).then(function (d) {
          if (!aliveRef.current) return;
          setStarting(false);
          setPlan(null);
          var j = normalizeJob(d && d.job ? d.job : d);
          if (j && props.onAdoptJob) props.onAdoptJob(j);
          if (props.onRefreshJobs) props.onRefreshJobs();
          toast('info', '任务已开始：' + jobLabel(j || { label: plan.label }));
        }).catch(function (e) {
          if (!aliveRef.current) return;
          setStarting(false);
          var aj = null;
          try { aj = activeJobFromError(e); } catch (err) { aj = null; }
          if (aj && props.onAdoptJob) props.onAdoptJob(aj);
          setStartError(e);
          toast('error', '无法开始任务：' + errText(e));
        });
      }

      function handleAction(job, action) {
        if (actionBusy || !job) return Promise.resolve();
        setActionBusy(action);
        return props.onJobAction(job.id, action).then(function () {
          if (!aliveRef.current) return;
          setActionBusy('');
          if (action === 'pause') toast('info', '已请求暂停，当前调用结束后会停在断点');
          else if (action === 'resume') toast('info', '任务已继续');
          else if (action === 'cancel') toast('info', '任务已取消');
        }).catch(function () {
          if (!aliveRef.current) return;
          setActionBusy('');
        });
      }

      /* 跳过失败项：失败/已取消的任务可收尾，编译任务会用已生成的资料继续补全剩余步骤 */
      function handleSkipConfirm() {
        var job = skipTarget;
        if (!job || actionBusy === 'skip') return Promise.resolve();
        setActionBusy('skip');
        return props.onJobAction(job.id, 'skip').then(function (j) {
          if (!aliveRef.current) return;
          setActionBusy('');
          setSkipTarget(null);
          var stillLive = !!(j && isActiveJob(j));
          toast('success', stillLive ? '已跳过失败项，正在用已有资料继续生成剩余步骤…' : '已跳过失败项，任务已收尾');
        }).catch(function (e) {
          if (!aliveRef.current) return;
          setActionBusy('');
          throw e;
        });
      }

      /* ------------------------- 渲染：任务选择 ------------------------- */
      var recommendedTaskId = liveActive ? '' : wfRecommendedTask;
      var taskCards = TASKS.map(function (t) {
        var active = task === t.id;
        var locked = !t.local && !ms.ready;
        var isReco = recommendedTaskId === t.id && !locked;
        return h('button', {
          key: t.id,
          type: 'button',
          role: 'radio',
          'aria-checked': active,
          className: cn('zwby-task', active && 'is-active', locked && 'is-locked', isReco && 'is-reco'),
          disabled: locked || starting,
          title: locked ? '需要先配置可用模型才能运行此任务' : t.desc,
          onClick: function () { if (!locked) { taskTouchedRef.current = true; setTask(t.id); } }
        },
          h('span', { className: 'zwby-task__icon' }, h(Icon, { name: t.icon, size: 18 })),
          h('span', { className: 'zwby-task__body' },
            h('span', { className: 'zwby-task__kicker' },
              h('span', { className: 'zwby-task__step' }, t.step || ''),
              isReco ? h('span', { className: 'zwby-task__reco' }, '建议下一步') : null
            ),
            h('span', { className: 'zwby-task__name' }, t.label),
            h('span', { className: 'zwby-task__meta' },
              h('span', { className: cn('zwby-task__tag', t.local && 'is-local') },
                h(Icon, { name: t.local ? 'cpu' : 'sparkles', size: 11 }),
                t.local ? '本地 · 不耗 token' : 'AI · 消耗 token'
              ),
              h('span', { className: 'zwby-task__eta' }, t.eta)
            )
          ),
          active ? h('span', { className: 'zwby-task__check' }, h(Icon, { name: 'check', size: 12 })) : null,
          locked ? h('span', { className: 'zwby-task__lock', title: '需要可用模型' }, h(Icon, { name: 'lock', size: 12 })) : null
        );
      });

      var taskCard = h('section', { className: 'zwby-card zwby-card--pad' },
        h('div', { className: 'zwby-card-head' },
          h('div', { className: 'zwby-card-title' }, h(Icon, { name: 'sparkles', size: 15 }), '选择任务'),
          h('span', { className: 'zwby-caption' }, '一次只运行一个任务')
        ),
        h('div', { className: 'zwby-taskgrid', role: 'radiogroup', 'aria-label': '选择 AI 或本地任务' }, taskCards),
        h('div', { className: 'zwby-task-desc' },
          h(Icon, { name: 'info', size: 14 }),
          h('span', null, (meta.desc || '') + (localTask ? ' 本任务完全在本地执行，不调用模型、不消耗 token。' : ''))
        )
      );

      /* ------------------------- 渲染：推荐流程 ------------------------- */
      var workflowCard = h('section', { className: 'zwby-card zwby-card--pad zwby-flowcard', 'aria-label': '推荐流程' },
        h('div', { className: 'zwby-card-head' },
          h('div', { className: 'zwby-card-title' }, h(Icon, { name: 'route', size: 15 }), '推荐流程',
            h('span', { className: 'zwby-caption' }, '第一次用？按 1 → 4 走一遍：索引 → 理解 → 编译 → 审核')
          ),
          wfRecommendedLabel
            ? h('span', { className: 'zwby-flowcard__rec' }, h(Icon, { name: 'sparkles', size: 12 }), '建议下一步：' + wfRecommendedLabel)
            : (wfCompileDone ? h('span', { className: 'zwby-flowcard__rec is-done' }, h(Icon, { name: 'checkCircle', size: 12 }), '主流程已完成') : null)
        ),
        h('ol', { className: 'zwby-flow' },
          wfSteps.map(function (s, i) {
            var rec = wfRecommendedKey === s.key;
            var done = s.done;
            var rm = s.task ? TASK_META[s.task] : null;
            var clickable = s.action === 'drafts' ? true : !!(rm && (rm.local || ms.ready));
            var isCurrent = s.task ? task === s.task : false;
            return h('li', { key: s.key, className: cn('zwby-flow__item', done && 'is-done', rec && 'is-rec', isCurrent && 'is-current') },
              h('button', {
                type: 'button', className: 'zwby-flow__btn', disabled: !clickable, title: s.sub,
                'aria-current': rec ? 'step' : undefined,
                onClick: function () {
                  if (!clickable) return;
                  if (s.action === 'drafts') { handleNavigate('drafts'); return; }
                  if (!isCurrent) { taskTouchedRef.current = true; setTask(s.task); }
                }
              },
                h('span', { className: 'zwby-flow__num' }, done ? h(Icon, { name: 'check', size: 13 }) : s.n),
                h('span', { className: 'zwby-flow__body' },
                  h('span', { className: 'zwby-flow__title' }, s.title,
                    rec ? h('span', { className: 'zwby-flow__badge' }, '下一步') : null,
                    done ? h('span', { className: 'zwby-flow__done' }, '已完成') : null
                  ),
                  h('span', { className: 'zwby-flow__hint' }, s.hint)
                )
              ),
              i < wfSteps.length - 1 ? h('span', { className: 'zwby-flow__arrow', 'aria-hidden': 'true' }, h(Icon, { name: 'chevronRight', size: 14 })) : null
            );
          })
        ),
        h('div', { className: 'zwby-flow__note' },
          h(Icon, { name: 'shield', size: 13 }),
          h('span', null, '第 2、3 步会消耗模型 token；AI 产出默认进入「待确认」，你在那里采纳后才会写入正式 Wiki。')
        )
      );

      /* ------------------------- 渲染：来源范围与参数 ------------------------- */
      var totalFiles = sources.reduce(function (sum, s) { return sum + num(s.fileCount, 0); }, 0);
      var sourceChips = null;
      if (sourcesLoading && !sources.length) {
        sourceChips = h('div', { className: 'zwby-chipskel' },
          [0, 1, 2, 3].map(function (i) { return h('span', { key: i, className: 'zwby-skel zwby-skel--chip' }); })
        );
      } else if (sourcesError) {
        sourceChips = h('div', { className: 'zwby-inline-err' },
          h(Icon, { name: 'alertCircle', size: 14 }),
          h('span', null, '来源加载失败：' + sourcesError),
          h('button', { type: 'button', className: 'zwby-btn zwby-btn--ghost zwby-btn--sm', onClick: function () { setSrcTick(function (x) { return x + 1; }); } }, '重试')
        );
      } else if (!sources.length) {
        sourceChips = h('div', { className: 'zwby-hint' }, '还没有已添加的来源。', h('button', { type: 'button', className: 'zwby-linkbtn', onClick: function () { handleNavigate('sources'); } }, '去添加来源'), ' 后再回来选择范围；目前任务会覆盖全部已索引文件。');
      } else {
        sourceChips = h('div', { className: 'zwby-chips', role: 'group', 'aria-label': '选择任务覆盖的来源' },
          h('button', {
            type: 'button', role: 'checkbox', 'aria-checked': selected.length === 0,
            className: cn('zwby-chip', selected.length === 0 && 'is-on'),
            title: '不勾选任何来源时，任务覆盖全部已索引文件',
            onClick: function () { setSelected([]); }
          },
            selected.length === 0 ? h(Icon, { name: 'check', size: 12 }) : null,
            h('span', null, '全部来源'),
            h('span', { className: 'zwby-chip__n' }, fmtNumber(totalFiles))
          ),
          sources.map(function (s) {
            var on = selected.indexOf(s.id) >= 0;
            return h('button', {
              key: s.id, type: 'button', role: 'checkbox', 'aria-checked': on,
              className: cn('zwby-chip', on && 'is-on'), title: s.path,
              onClick: function () {
                setSelected(function (prev) {
                  var i = prev.indexOf(s.id);
                  if (i >= 0) { var nx = prev.slice(); nx.splice(i, 1); return nx; }
                  return prev.concat([s.id]);
                });
              }
            },
              on ? h(Icon, { name: 'check', size: 12 }) : null,
              h('span', { className: 'zwby-chip__label' }, nameOfPath(s.path) || s.path),
              s.fileCount ? h('span', { className: 'zwby-chip__n' }, fmtNumber(s.fileCount)) : null
            );
          })
        );
      }

      var compileBlock = null;
      if (task === 'compile') {
        compileBlock = h(Fragment, null,
          h('div', { className: 'zwby-field' },
            h('div', { className: 'zwby-label' }, '写入方式'),
            h('div', { className: 'zwby-radio-row', role: 'radiogroup', 'aria-label': '编译写入方式' },
              h('button', {
                type: 'button', role: 'radio', 'aria-checked': compileMode === 'new',
                className: cn('zwby-radio', compileMode === 'new' && 'is-on'),
                onClick: function () { setCompileMode('new'); }
              },
                h('span', { className: 'zwby-radio__dot' }, compileMode === 'new' ? h('span', null) : null),
                h('span', { className: 'zwby-radio__body' },
                  h('b', null, '新建 Wiki 草稿'),
                  h('small', null, '生成新页面草稿；采纳后创建新页面（若同名页面已存在，会更新并保留旧版快照）。')
                )
              ),
              h('button', {
                type: 'button', role: 'radio', 'aria-checked': compileMode === 'update',
                className: cn('zwby-radio', compileMode === 'update' && 'is-on'),
                onClick: function () { setCompileMode('update'); }
              },
                h('span', { className: 'zwby-radio__dot' }, compileMode === 'update' ? h('span', null) : null),
                h('span', { className: 'zwby-radio__body' },
                  h('b', null, '更新已有页面'),
                  h('small', null, '生成更新建议草稿；采纳后写入所选页面，并把旧版本留档。')
                )
              )
            )
          ),
          compileMode === 'update' ? h('div', { className: 'zwby-field zwby-field--nested' },
            h('label', { className: 'zwby-label', htmlFor: 'zwby-ai-target' }, '目标页面'),
            pagesLoading ? h('div', { className: 'zwby-inline-loading' }, h(Spinner), '正在读取 Wiki 页面…')
              : pages.length ? h('select', {
                  id: 'zwby-ai-target', className: 'zwby-input zwby-select', value: targetSlug,
                  onChange: function (e) { setTargetSlug(e.target.value); }
                },
                  pages.map(function (p) { return h('option', { key: p.slug, value: p.slug }, p.title + '（' + p.slug + '）'); })
                )
              : h('div', { className: 'zwby-hint' }, '知识 Wiki 里还没有页面，暂时只能新建草稿。')
          ) : null
        );
      }

      var configCard = h('section', { className: 'zwby-card zwby-card--pad' },
        h('div', { className: 'zwby-card-head' },
          h('div', { className: 'zwby-card-title' }, h(Icon, { name: 'list', size: 15 }), '处理范围与指令'),
          h('span', { className: 'zwby-caption' }, selected.length ? '已选 ' + selected.length + ' 个来源' : '默认全部来源')
        ),
        h('div', { className: 'zwby-field' },
          h('div', { className: 'zwby-label-row' },
            h('div', { className: 'zwby-label' }, '来源范围', h('span', { className: 'zwby-label__aside' }, '不选 = 全部来源')),
            selected.length ? h('button', { type: 'button', className: 'zwby-linkbtn', onClick: function () { setSelected([]); } }, '清除选择') : null
          ),
          sourceChips
        ),
        compileBlock,
        h('div', { className: 'zwby-field' },
          h('label', { className: 'zwby-label', htmlFor: 'zwby-ai-inst' }, '补充指令', h('span', { className: 'zwby-label__aside' }, '可选 · ' + instructions.length + ' / 1000')),
          h('textarea', {
            id: 'zwby-ai-inst', className: 'zwby-input zwby-textarea', rows: 3, maxLength: 1000,
            placeholder: '例如：重点整理项目背景、关键决策与待办；术语保留英文原名；面向新成员阅读。',
            value: instructions,
            onChange: function (e) { setInstructions(e.target.value); }
          }),
          h('div', { className: 'zwby-hint' }, '补充指令会随任务一起发送给模型，只影响本次生成，不会写入设置。')
        )
      );

      /* ------------------------- 渲染：处理计划 ------------------------- */
      function renderPlanBody() {
        if (planning) {
          return h('div', { className: 'zwby-plan-loading' },
            h(Spinner),
            h('div', null,
              h('b', null, '正在生成处理计划…'),
              h('div', { className: 'zwby-hint' }, '正在统计涉及的文件并估算模型调用次数，不会开始执行。')
            )
          );
        }
        if (planError) {
          var pe = asObject(planError);
          return h(Banner, {
            tone: 'danger', title: '无法生成计划', icon: 'alertCircle',
            actions: h('button', { type: 'button', className: 'zwby-btn zwby-btn--outline zwby-btn--sm', onClick: handlePlan }, h(Icon, { name: 'refresh', size: 13 }), '重试')
          },
            h('div', null, errText(planError)),
            pe.code === 'NO_FILES' ? h('div', { className: 'zwby-hint' }, '所选范围内没有可处理的文件。可以调整来源范围，或先到「数据来源」添加并索引文件。') : null,
            pe.code === 'MODEL_UNAVAILABLE' ? h('div', { className: 'zwby-hint' }, '请到「设置」检查模型配置，或改用「建立索引」「重复检测」等本地任务。') : null
          );
        }
        if (!plan) {
          return h('div', { className: 'zwby-plan-empty' },
            h('span', { className: 'zwby-plan-empty__icon' }, h(Icon, { name: 'route', size: 20 })),
            h('div', null,
              h('b', null, '先看计划，再开始执行'),
              h('p', { className: 'zwby-hint' }, '「查看处理计划」只统计数据量并估算模型调用与 token，不会执行任务，也不消耗 token；确认后再点击「开始执行」。本地任务不调用模型。')
            )
          );
        }
        var estLocal = !plan.requiresModel;
        var planStats = [
          { key: 'files', label: '涉及文件', value: isFinite(plan.fileCount) ? fmtNumber(plan.fileCount) : '—', unit: '个', icon: 'fileText' },
          { key: 'calls', label: estLocal ? '模型调用' : '预计模型调用', value: estLocal ? '0' : (isFinite(plan.calls) ? fmtNumber(plan.calls) : '—'), unit: estLocal ? '次（本地）' : '次', icon: 'cpu' },
          { key: 'tokens', label: '估算 token', value: estLocal ? '0' : (isFinite(plan.totalTokens) ? fmtTokens(plan.totalTokens) : '—'), unit: estLocal ? '不消耗' : '粗略估算', icon: 'zap' }
        ];
        return h(Fragment, null,
          h('div', { className: 'zwby-plan-grid' },
            planStats.map(function (s) {
              return h('div', { key: s.key, className: 'zwby-plan-stat' },
                h('div', { className: 'zwby-plan-stat__label' }, h(Icon, { name: s.icon, size: 13 }), s.label),
                h('div', { className: 'zwby-plan-stat__value' }, h('b', null, s.value), h('span', null, s.unit))
              );
            })
          ),
          h('div', { className: 'zwby-plan-rows' },
            h('div', { className: 'zwby-plan-row' }, h('span', null, '任务'), h('b', null, plan.label)),
            isFinite(plan.itemCount) ? h('div', { className: 'zwby-plan-row' }, h('span', null, '预计处理量'), h('b', null, fmtNumber(plan.itemCount) + ' ' + plan.unit)) : null,
            plan.groups.length ? h('div', { className: 'zwby-plan-row zwby-plan-row--col' },
              h('span', null, '分组预览'),
              h('div', { className: 'zwby-plan-groups' },
                plan.groups.slice(0, 8).map(function (g) {
                  return h('span', { key: g.index, className: 'zwby-plan-group', title: g.titles.join('、') },
                    '第 ' + g.index + ' 组 · ' + g.fileCount + ' 个文件' + (g.chars ? ' · 约 ' + fmtNumber(g.chars) + ' 字' : '')
                  );
                }),
                plan.groups.length > 8 ? h('span', { className: 'zwby-hint' }, '… 共 ' + plan.groups.length + ' 组') : null
              )
            ) : null,
            plan.targetSlug ? h('div', { className: 'zwby-plan-row' }, h('span', null, '写入目标'), h('b', null, '更新「' + (plan.targetTitle || plan.targetSlug) + '」')) : (plan.task === 'compile' ? h('div', { className: 'zwby-plan-row' }, h('span', null, '写入目标'), h('b', null, '新建 Wiki 草稿')) : null),
            plan.requiresModel ? h('div', { className: 'zwby-plan-row' }, h('span', null, '使用模型'), h('b', null, limitText(plan.model || model))) : h('div', { className: 'zwby-plan-row' }, h('span', null, '使用模型'), h('b', null, '本地处理 · 不调用模型')),
            plan.requiresModel && (isFinite(plan.inputTokens) || isFinite(plan.outputTokens)) ? h('div', { className: 'zwby-plan-row' }, h('span', null, '估算明细'), h('b', null, '输入约 ' + (isFinite(plan.inputTokens) ? fmtTokens(plan.inputTokens) : '—') + ' · 输出约 ' + (isFinite(plan.outputTokens) ? fmtTokens(plan.outputTokens) : '—'))) : null
          ),
          plan.items.length ? h('details', { className: 'zwby-plan-items' },
            h('summary', null, '查看涉及的 ' + plan.items.length + ' 项'),
            h('ul', null,
              plan.items.slice(0, 60).map(function (it) {
                return h('li', { key: it.index + '-' + (it.fileId || it.title), title: it.path || it.title },
                  h('span', { className: 'zwby-plan-items__n' }, it.index),
                  h('span', { className: 'zwby-break' }, it.title)
                );
              }),
              plan.items.length > 60 ? h('li', { className: 'zwby-hint' }, '… 其余 ' + (plan.items.length - 60) + ' 项未列出') : null
            )
          ) : null,
          plan.note ? h('div', { className: 'zwby-hint zwby-plan-note' }, h(Icon, { name: 'info', size: 13 }), h('span', null, plan.note)) : null,
          plan.warnings.length ? h(Banner, { tone: 'warn', title: '注意', icon: 'alertTriangle' },
            h('ul', { className: 'zwby-banner-list' }, plan.warnings.map(function (w, i) { return h('li', { key: i }, w); }))
          ) : null,
          !plan.canRun ? h(Banner, { tone: 'danger', title: '当前无法执行', icon: 'alertCircle' },
            h('ul', { className: 'zwby-banner-list' },
              (plan.reasons.length ? plan.reasons : ['当前条件不满足，请调整后重试。']).map(function (r, i) { return h('li', { key: i }, r); })
            )
          ) : null,
          h('div', { className: 'zwby-plan-foot' },
            h('span', { className: 'zwby-hint' },
              plan.requiresModel
                ? 'token 为粗略估算，实际用量以模型返回为准；开始后可在上方查看进度，离开本页任务也会继续。'
                : '本地任务不调用模型、不消耗 token；开始后可在上方查看进度。'
            )
          )
        );
      }

      var planCard = h('section', { className: 'zwby-card zwby-card--pad zwby-plan' },
        h('div', { className: 'zwby-card-head' },
          h('div', { className: 'zwby-card-title' }, h(Icon, { name: 'route', size: 15 }), '处理计划'),
          h('span', { className: 'zwby-caption' }, '先估算，再执行')
        ),
        renderPlanBody(),
        startError ? h(Banner, { tone: 'danger', title: '无法开始执行', icon: 'alertCircle' }, h('div', { className: 'zwby-break' }, errText(startError))) : null,
        h('div', { className: 'zwby-plan-actions' },
          plan ? h('button', { type: 'button', className: 'zwby-btn zwby-btn--primary', disabled: starting || planning || !plan.canRun, onClick: handleStart },
            starting ? h(Spinner) : h(Icon, { name: 'play', size: 14 }), starting ? '正在开始…' : '开始执行'
          ) : h('button', {
            type: 'button', className: 'zwby-btn zwby-btn--primary',
            disabled: planning || starting || (needsModel && !ms.ready),
            onClick: handlePlan
          },
            planning ? h(Spinner) : h(Icon, { name: 'list', size: 15 }), planning ? '正在生成计划…' : '查看处理计划'
          ),
          plan ? h('button', { type: 'button', className: 'zwby-btn zwby-btn--outline', disabled: planning || starting, onClick: handlePlan },
            planning ? h(Spinner) : h(Icon, { name: 'refresh', size: 14 }), '重新估算'
          ) : null,
          plan ? h('button', { type: 'button', className: 'zwby-btn zwby-btn--ghost', disabled: planning || starting, onClick: function () { setPlan(null); } }, '收起计划') : null,
          liveActive ? h('span', { className: 'zwby-hint zwby-plan-block' }, h(Icon, { name: 'clock', size: 13 }), '有任务进行中，完成或取消后才能开始新任务') : null
        )
      );

      /* ------------------------- 渲染：任务进度 / 结果 ------------------------- */
      function renderJob(job, isLive) {
        if (!job) return null;
        var st = job.status || 'queued';
        var sm = JOB_STATUS_META[st] || JOB_STATUS_META.queued;
        var jmeta = TASK_META[job.task] || {};
        var running = isActiveJob(job);
        var total = Math.max(0, num(job.total, 0));
        var completed = num(job.completed, 0);
        var failed = num(job.failed, 0);
        var skipped = num(job.skipped, 0);
        var done = completed + failed + skipped;
        if (total > 0 && done > total) done = total;
        var pct = total > 0 ? Math.max(0, Math.min(100, Math.round((done / total) * 100))) : (running ? 0 : 100);
        var terminal = st === 'completed' || st === 'failed' || st === 'cancelled';
        var draftRefs = draftRefsFrom(job);
        var chips = jobResultChips(job);
        var r = asObject(job.result);
        var resWarnings = [];
        asArray(r.warnings).forEach(function (w) { var t = msgOf(w); if (t && resWarnings.indexOf(t) < 0) resWarnings.push(t); });
        var items = asArray(job.items);
        var failedItems = items.filter(function (it) { var x = asObject(it); return x.status === 'failed' || !!x.error; });
        var skippedItems = items.filter(function (it) { var x = asObject(it); return x.status === 'skipped'; });
        var showResume = st === 'paused' || ((st === 'completed' || st === 'failed') && (failed > 0 || st === 'failed'));
        var canPause = (st === 'running' || st === 'queued') && !jmeta.local;
        var canCancel = st === 'queued' || st === 'running' || st === 'pausing' || st === 'paused';
        var canSkip = failed > 0 && (st === 'failed' || st === 'completed') && !liveActive;
        var jumpButtons = [];
        if (job.task === 'duplicates') {
          jumpButtons.push(h('button', { key: 'dedupe', type: 'button', className: 'zwby-btn zwby-btn--outline zwby-btn--sm', onClick: function () { if (props.onOpenDedupe) props.onOpenDedupe(); } }, h(Icon, { name: 'layers', size: 13 }), '查看重复组报告'));
        }
        if (draftRefs.length || job.task === 'compile' || job.task === 'relate' || job.task === 'conflicts') {
          jumpButtons.push(h('button', {
            key: 'drafts', type: 'button', className: 'zwby-btn zwby-btn--outline zwby-btn--sm',
            onClick: function () {
              if (!props.onOpenDrafts) return;
              props.onOpenDrafts({
                status: 'pending',
                kind: job.task === 'conflicts' ? 'conflict' : '',
                draftId: draftRefs.length === 1 ? draftRefs[0].id : ''
              });
            }
          }, h(Icon, { name: 'edit', size: 13 }), '查看草稿'));
        }
        if (job.task === 'index') {
          jumpButtons.push(h('button', { key: 'sources', type: 'button', className: 'zwby-btn zwby-btn--outline zwby-btn--sm', onClick: function () { handleNavigate('sources'); } }, h(Icon, { name: 'inbox', size: 13 }), '查看来源'));
        }
        if (job.task !== 'duplicates' && job.task !== 'index') {
          jumpButtons.push(h('button', { key: 'ov', type: 'button', className: 'zwby-btn zwby-btn--ghost zwby-btn--sm', onClick: function () { handleNavigate('overview'); } }, h(Icon, { name: 'home', size: 13 }), '查看概览'));
        }

        var actions = [];
        if (canPause) {
          actions.push(h('button', { key: 'pause', type: 'button', className: 'zwby-btn zwby-btn--outline zwby-btn--sm', disabled: !!actionBusy, onClick: function () { handleAction(job, 'pause'); } },
            actionBusy === 'pause' ? h(Spinner) : h(Icon, { name: 'pause', size: 13 }), '暂停'
          ));
        }
        if (showResume) {
          actions.push(h('button', { key: 'resume', type: 'button', className: 'zwby-btn zwby-btn--primary zwby-btn--sm', disabled: !!actionBusy, onClick: function () { handleAction(job, 'resume'); } },
            actionBusy === 'resume' ? h(Spinner) : h(Icon, { name: 'play', size: 13 }), st === 'paused' ? '继续' : '重试失败项'
          ));
        }
        if (canSkip) {
          actions.push(h('button', { key: 'skip', type: 'button', className: 'zwby-btn zwby-btn--outline zwby-btn--sm', disabled: !!actionBusy, title: '把失败项标记为已跳过；编译任务会用已生成的资料继续补全 Wiki 草稿', onClick: function () { setSkipTarget(job); } },
            h(Icon, { name: 'arrowRight', size: 13 }), '跳过失败项'
          ));
        }
        if (canCancel) {
          actions.push(h('button', { key: 'cancel', type: 'button', className: 'zwby-btn zwby-btn--ghost zwby-btn--sm zwby-btn--danger', disabled: !!actionBusy, onClick: function () { setCancelTarget(job); } },
            h(Icon, { name: 'stop', size: 13 }), '取消任务'
          ));
        }
        if (!isLive && liveJob) {
          actions.push(h('button', { key: 'back', type: 'button', className: 'zwby-btn zwby-btn--ghost zwby-btn--sm', onClick: function () { setPickedJob(null); } }, h(Icon, { name: 'arrowLeft', size: 13 }), '返回当前任务'));
        }

        var statusIcon = running
          ? h(Spinner)
          : h(Icon, { name: st === 'completed' ? 'checkCircle' : (st === 'failed' ? 'alertCircle' : (st === 'cancelled' ? 'stop' : 'clock')), size: 18 });

        return h('section', { key: job.id || 'job', className: cn('zwby-card zwby-card--pad zwby-job', isLive && running && 'is-live') },
          h('div', { className: 'zwby-job__head' },
            h('div', { className: 'zwby-job__titlewrap' },
              h('span', { className: cn('zwby-job__icon', 'is-' + st) }, statusIcon),
              h('div', { className: 'zwby-job__heading' },
                h('div', { className: 'zwby-job__title' },
                  h('span', null, jobLabel(job)),
                  h(Badge, { tone: sm.tone, className: 'zwby-job__badge' }, sm.label),
                  !isLive ? h(Badge, { tone: 'neutral' }, '历史任务') : null
                ),
                h('div', { className: 'zwby-job__meta' },
                  h('span', null, h(Icon, { name: 'clock', size: 12 }), ' 创建于 ' + fmtDateTime(job.createdAt)),
                  job.finishedAt ? h('span', null, '结束于 ' + fmtDateTime(job.finishedAt)) : null,
                  h('span', null, h(Icon, { name: 'cpu', size: 12 }), ' ' + (jmeta.local ? '本地处理' : (job.model ? limitText(job.model) : '跟随 DSH 默认模型')))
                )
              )
            ),
            actions.length ? h('div', { className: 'zwby-job__actions' }, actions) : null
          ),
          h('div', { className: 'zwby-job__progress' },
            h('div', {
              className: 'zwby-progress', role: 'progressbar',
              'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': pct,
              'aria-label': jobLabel(job) + ' 任务进度'
            }, h('div', { className: cn('zwby-progress__bar', st === 'failed' && 'is-failed', st === 'completed' && 'is-done'), style: { width: pct + '%' } })),
            h('div', { className: 'zwby-job__numbers' },
              h('span', { className: 'zwby-job__num' }, h('b', null, fmtNumber(completed)), ' / ', fmtNumber(total), ' 已完成'),
              failed > 0 ? h('span', { className: 'zwby-job__num zwby-job__num--failed' }, '失败 ', h('b', null, fmtNumber(failed))) : h('span', { className: 'zwby-job__num' }, '失败 0'),
              skipped > 0 ? h('span', { className: 'zwby-job__num' }, '跳过 ', fmtNumber(skipped)) : null,
              h('span', { className: 'zwby-job__pct' }, pct + '%')
            )
          ),
          running ? h('div', { className: 'zwby-job__current' },
            h('span', { className: 'zwby-job__current-label' }, st === 'paused' ? '已暂停' : (st === 'pausing' ? '正在暂停' : '当前处理')),
            h('span', { className: 'zwby-job__current-text zwby-break' }, str(job.currentItem) || (st === 'queued' ? '排队等待开始…' : '正在准备…'))
          ) : null,
          st === 'paused' ? h('div', { className: 'zwby-job__paused' }, h(Icon, { name: 'pause', size: 13 }), h('span', null, '任务已暂停。点击「继续」从断点恢复；已完成的项目不会重做。')) : null,
          job.error ? h(Banner, { tone: 'danger', title: '任务出错', icon: 'alertCircle' }, h('div', { className: 'zwby-break' }, str(job.error))) : null,
          st === 'cancelled' ? h('div', { className: 'zwby-job__paused' }, h(Icon, { name: 'info', size: 13 }), h('span', null, '任务已取消；已完成的项目与已产出的草稿会保留，未完成的项目不会继续执行。')) : null,
          terminal && (chips.length || draftRefs.length || resWarnings.length || job.error || draftRefs.length === 0) ? h('div', { className: 'zwby-job__result' },
            chips.length ? h('div', { className: 'zwby-result-chips' },
              chips.map(function (c) {
                return h('span', { key: c.label, className: 'zwby-result-chip' }, h('span', null, c.label), h('b', null, fmtNumber(c.value)));
              })
            ) : null,
            draftRefs.length ? h('div', { className: 'zwby-job__drafts' },
              h('div', { className: 'zwby-label' }, '产出的草稿', h('span', { className: 'zwby-label__aside' }, '待你确认后才会写入 Wiki')),
              draftRefs.map(function (d) {
                var km = KIND_META[d.kind] || KIND_META.new;
                return h('button', {
                  key: d.id, type: 'button', className: 'zwby-job__draft',
                  onClick: function () { if (props.onOpenDrafts) props.onOpenDrafts({ draftId: d.id, kind: d.kind, status: 'pending' }); }
                },
                  h(Badge, { tone: km.tone }, km.label),
                  h('span', { className: 'zwby-job__draft-title' }, d.title),
                  h(Icon, { name: 'arrowRight', size: 13 })
                );
              })
            ) : null,
            resWarnings.length ? h(Banner, { tone: 'warn', title: '提示', icon: 'alertTriangle' },
              h('ul', { className: 'zwby-banner-list' }, resWarnings.map(function (w, i) { return h('li', { key: i }, w); }))
            ) : null,
            failedItems.length ? h('details', { className: 'zwby-job__failed' },
              h('summary', null, '查看失败项（' + failedItems.length + '）'),
              h('ul', null, failedItems.slice(0, 20).map(function (it, i) {
                var x = asObject(it);
                var label = str(x.title || x.label || x.path || ('第 ' + num(x.idx, i + 1) + ' 项'));
                return h('li', { key: i }, h('span', { className: 'zwby-break' }, label), x.error ? h('em', { className: 'zwby-break' }, str(x.error)) : null);
              }))
            ) : null,
            skippedItems.length ? h('details', { className: 'zwby-job__failed zwby-job__skipped' },
              h('summary', null, '查看已跳过项（' + skippedItems.length + '）'),
              h('ul', null, skippedItems.slice(0, 20).map(function (it, i) {
                var x = asObject(it);
                var label = str(x.title || x.label || x.path || ('第 ' + num(x.idx, i + 1) + ' 项'));
                return h('li', { key: i }, h('span', { className: 'zwby-break' }, label));
              }))
            ) : null,
            jumpButtons.length ? h('div', { className: 'zwby-job__jump' }, jumpButtons) : null
          ) : null
        );
      }

      /* ------------------------- 渲染：历史与侧栏 ------------------------- */
      var historyCard = h('section', { className: 'zwby-card zwby-card--pad' },
        h('div', { className: 'zwby-card-head' },
          h('div', { className: 'zwby-card-title' }, h(Icon, { name: 'history', size: 15 }), '任务历史', h('span', { className: 'zwby-count' }, fmtNumber(jobs.length))),
          h('button', {
            type: 'button', className: 'zwby-btn zwby-btn--ghost zwby-btn--sm', 'aria-expanded': historyOpen,
            onClick: function () { setHistoryOpen(function (x) { return !x; }); }
          }, historyOpen ? '收起' : '展开')
        ),
        !historyOpen
          ? h('div', { className: 'zwby-hint' }, jobs.length ? '最近 ' + jobs.length + ' 个任务已折叠。展开可查看进度、结果，或重试失败项。' : '还没有任务记录。执行一次任务后会显示在这里。')
          : (!jobs.length
            ? h('div', { className: 'zwby-hint' }, '还没有任务记录。执行一次任务后会显示在这里。')
            : h('ul', { className: 'zwby-joblist' },
                jobs.map(function (j) {
                  var jm = JOB_STATUS_META[j.status] || JOB_STATUS_META.queued;
                  var isCur = !!currentJob && currentJob.id === j.id;
                  var isLiveRow = !!liveJob && liveJob.id === j.id;
                  return h('li', { key: j.id },
                    h('button', {
                      type: 'button', className: cn('zwby-jobrow', isCur && 'is-current'),
                      'aria-current': isCur ? 'true' : undefined,
                      onClick: function () { setPickedJob(isLiveRow ? null : j); }
                    },
                      h('span', { className: 'zwby-jobrow__icon' },
                        isActiveJob(j) ? h(Spinner) : h(Icon, { name: j.status === 'completed' ? 'checkCircle' : (j.status === 'failed' ? 'alertCircle' : (j.status === 'cancelled' ? 'stop' : 'clock')), size: 15 })
                      ),
                      h('span', { className: 'zwby-jobrow__body' },
                        h('span', { className: 'zwby-jobrow__title' },
                          h('span', { className: 'zwby-jobrow__name' }, jobLabel(j)),
                          isLiveRow && isActiveJob(j) ? h('span', { className: 'zwby-dot', title: '当前运行中' }) : null
                        ),
                        h('span', { className: 'zwby-jobrow__meta' },
                          h('span', null, jm.label), ' · 已完成 ' + fmtNumber(num(j.completed, 0)) + '/' + fmtNumber(num(j.total, 0)),
                          num(j.failed, 0) ? ' · 失败 ' + fmtNumber(num(j.failed, 0)) : '',
                          num(j.skipped, 0) ? ' · 跳过 ' + fmtNumber(num(j.skipped, 0)) : '',
                          ' · ' + relativeTime(j.updatedAt || j.createdAt)
                        )
                      )
                    )
                  );
                })
              )
          )
      );

      var noteCard = h('section', { className: 'zwby-card zwby-card--pad' },
        h('div', { className: 'zwby-card-title' }, h(Icon, { name: 'shield', size: 15 }), '关于执行'),
        h('ul', { className: 'zwby-ainotes' },
          h('li', null, '一次只运行一个任务；离开「AI 加工」后任务仍在后台继续，顶部会显示运行标记。'),
          h('li', null, 'AI 生成的摘要、分类与 Wiki 草稿都会先进入「待确认」，不会直接改写正式 Wiki。'),
          h('li', null, '「建立索引」「重复检测」完全在本地执行，不调用模型、不消耗 token。'),
          h('li', null, '暂停会中止当前调用并把当前项放回待处理；继续时从断点恢复，已完成项不会重做。')
        )
      );

      var modelBanner = !ms.ready
        ? h(Banner, {
            tone: 'warn', title: '当前没有可用模型', icon: 'lock',
            actions: h('button', { type: 'button', className: 'zwby-btn zwby-btn--outline zwby-btn--sm', onClick: function () { handleNavigate('settings'); } }, h(Icon, { name: 'settings', size: 13 }), '去设置')
          },
            h('div', null, ms.reason),
            h('div', { className: 'zwby-hint' }, 'AI 任务已暂时锁定；仍可运行「建立索引」「重复检测」两个本地任务。')
          )
        : null;

      var head = h('div', { className: 'zwby-view-head' },
        h('div', null,
          h('h1', { className: 'zwby-view-title' }, 'AI 加工'),
          h('p', { className: 'zwby-view-sub' }, '把资料变成可检索、可引用的 Wiki 知识。先看处理计划与估算，再开始执行；一次只运行一个任务，离开本页也会继续。')
        ),
        h('div', { className: 'zwby-view-actions' },
          h('button', { type: 'button', className: 'zwby-btn zwby-btn--ghost', onClick: function () { handleNavigate('drafts'); } },
            h(Icon, { name: 'edit', size: 14 }), '待确认',
            props.pendingCount ? h('span', { className: 'zwby-count zwby-count--warn' }, fmtNumber(props.pendingCount)) : null
          ),
          h('button', { type: 'button', className: 'zwby-btn zwby-btn--ghost', onClick: function () { handleNavigate('settings'); } }, h(Icon, { name: 'cpu', size: 14 }), ms.ready ? '模型设置' : '配置模型')
        )
      );

      var jobPanel = currentJob ? renderJob(currentJob, currentIsLive) : null;

      var cancelNode = cancelTarget ? h(ConfirmDialog, {
        title: '取消这个任务？',
        icon: 'stop',
        confirmLabel: '取消任务',
        cancelLabel: '继续运行',
        onCancel: function () { setCancelTarget(null); },
        onConfirm: function () {
          return props.onJobAction(cancelTarget.id, 'cancel').then(function () {
            if (aliveRef.current) {
              setCancelTarget(null);
              toast('info', '任务已取消');
            }
          });
        }
      },
        h('div', null, '将取消「', h('b', null, jobLabel(cancelTarget)), '」。已完成的项目与已生成的草稿会保留，未完成的项目不会继续执行。')
      ) : null;

      var skipNode = skipTarget ? (function () {
        var stag = skipTarget;
        var stagItems = asArray(stag.items);
        var stagFailed = stagItems.filter(function (it) { var x = asObject(it); return x.status === 'failed' || !!x.error; });
        var stagRequeues = stag.task === 'compile' && stagFailed.some(function (it) { return asObject(it).stage === 'compose'; });
        var stagN = stagFailed.length || num(stag.failed, 0);
        return h(ConfirmDialog, {
          title: '跳过失败项？',
          icon: 'alertTriangle',
          confirmLabel: '跳过失败项',
          cancelLabel: '先不处理',
          onCancel: function () { setSkipTarget(null); },
          onConfirm: handleSkipConfirm
        },
          stagRequeues
            ? h('div', null, '「', h('b', null, jobLabel(stag)), '」的 Wiki 汇总步骤没有成功（共 ', h('b', null, fmtNumber(stagN)), ' 个失败项）。跳过不会丢失已生成的资料：失败项会标记为「已跳过」，系统会用已经生成的笔记继续补全剩余 Wiki 草稿；已完成的内容不会重做。')
            : h('div', null, '将把「', h('b', null, jobLabel(stag)), '」中的 ', h('b', null, fmtNumber(stagN)), ' 个失败项标记为「已跳过」，任务按已完成收尾。已完成的结果与已生成的草稿都会保留。')
        );
      })() : null;

      return h(Fragment, null,
        h('div', { className: 'zwby-view zwby-view--ai' },
          head,
          modelBanner,
          workflowCard,
          jobPanel,
          h('div', { className: 'zwby-ai-grid' },
            h('div', { className: 'zwby-ai-main' },
              taskCard,
              configCard,
              planCard
            ),
            h('aside', { className: 'zwby-ai-side' },
              historyCard,
              noteCard
            )
          )
        ),
        cancelNode,
        skipNode
      );
    }


    /*__ZWBY_COMPONENTS_4__*/

    /* =====================================================================
     * 无知识库欢迎页
     * ===================================================================== */
    function Welcome(props) {
      function feature(icon, title, text) {
        return h('div', { key: icon, className: 'zwby-feature' },
          h('div', { className: 'zwby-feature__icon' }, h(Icon, { name: icon, size: 16 })),
          h('div', { className: 'zwby-feature__title' }, title),
          h('div', { className: 'zwby-feature__text' }, text)
        );
      }
      return h('div', { className: 'zwby-welcome' },
        h('div', { className: 'zwby-welcome__inner' },
          h('div', { className: 'zwby-welcome__seal' }, h(KbIcon, { size: 34 })),
          h('div', { className: 'zwby-welcome__eyebrow' }, '知无不言 · IN THE LOOP'),
          h('h1', { className: 'zwby-welcome__title' }, '让资料有处可去，让知识', h('em', {}, '有迹可循'), '。'),
          h('p', { className: 'zwby-welcome__desc' }, '把散落在电脑里的文件与目录收进来。原文留在原处，知无不言为你建立索引，并和你一起把资料编译成可检索、可引用的 Wiki。'),
          h('div', { className: 'zwby-welcome__actions' },
            h('button', { type: 'button', className: 'zwby-btn zwby-btn--primary zwby-btn--lg', onClick: props.onCreate }, h(Icon, { name: 'plus', size: 17 }), '创建第一个知识库')
          ),
          h('div', { className: 'zwby-welcome__features' },
            feature('inbox', '收进来', '添加文件或目录，先扫描预览，确认后才会建立索引。'),
            feature('sparkles', '读成知识', 'AI 生成摘要、分类并编译 Wiki，所有草稿都要你确认。'),
            feature('quote', '有据可查', '每个结论都能回到原文的对应行；原文不会搬动或修改。')
          )
        )
      );
    }

    /* =====================================================================
     * 概览
     * ===================================================================== */
    function OverviewView(props) {
      var kb = props.kb || {};
      var raw = asObject(props.overview);
      var counts = asObject(raw.counts);
      var recent = asArray(raw.recent);
      var pending = props.pendingCount != null ? num(props.pendingCount, 0) : num(counts.draftsPending != null ? counts.draftsPending : counts.pending, 0);
      var conflicts = num(counts.conflictsPending != null ? counts.conflictsPending : (counts.conflicts != null ? counts.conflicts : 0), 0);
      var job = props.activeJob && isActiveJob(props.activeJob) ? props.activeJob : null;
      if (!props.overview && props.loading) {
        return h('div', { className: 'zwby-view' },
          h('div', { className: 'zwby-skel zwby-skel--block', style: { height: '168px', marginBottom: '16px' } }),
          h('div', { className: 'zwby-stats' }, [0, 1, 2, 3, 4].map(function (i) { return h('div', { key: i, className: 'zwby-skel', style: { height: '104px', borderRadius: '14px' } }); })),
          h('div', { className: 'zwby-overview-grid' },
            h('div', { className: 'zwby-skel zwby-skel--block', style: { height: '260px' } }),
            h('div', { className: 'zwby-skel zwby-skel--block', style: { height: '260px' } })
          )
        );
      }
      if (!props.overview && props.error) {
        return h('div', { className: 'zwby-view' },
          h(EmptyState, {
            icon: 'alertCircle', title: '概览加载失败', text: errText(props.error),
            actions: h('button', { type: 'button', className: 'zwby-btn zwby-btn--primary', onClick: props.onRetry }, h(Icon, { name: 'refresh', size: 15 }), '重试')
          })
        );
      }
      var files = num(counts.files, 0);
      var pages = num(counts.pages, 0);
      var sources = num(counts.sources, 0);
      var stats = [
        { key: 'files', label: '文件', value: files, icon: 'fileText', hint: sources ? ('来自 ' + sources + ' 个来源') : '已收入索引的文本', tone: '', onClick: function () { props.onNavigate('sources'); } },
        { key: 'pages', label: '知识页', value: pages, icon: 'book', hint: 'Wiki 页面', tone: '', onClick: function () { props.onNavigate('wiki'); } },
        { key: 'pending', label: '待确认', value: pending, icon: 'inbox', hint: pending > 0 ? '草稿等待你确认' : '暂时没有待确认草稿', tone: pending > 0 ? 'warn' : '', onClick: function () { props.onOpenDrafts({ status: 'pending' }); } },
        { key: 'conflicts', label: '矛盾', value: conflicts, icon: 'alertTriangle', hint: conflicts > 0 ? '需要核实的分歧' : '未发现待核实的矛盾', tone: conflicts > 0 ? 'danger' : '', onClick: function () { props.onOpenDrafts({ status: 'pending', kind: 'conflict' }); } },
        { key: 'sources', label: '来源', value: sources, icon: 'layers', hint: '目录与文件来源', tone: '', onClick: function () { props.onNavigate('sources'); } }
      ];
      var quicks = [
        { label: '添加来源', sub: '添加目录或文件', icon: 'plus', onClick: function () { props.onAdd('directory'); } },
        { label: 'AI 编译', sub: '先看计划再执行', icon: 'sparkles', onClick: function () { props.onNavigate('ai'); } },
        { label: '待确认', sub: pending > 0 ? (pending + ' 篇草稿等你确认') : '查看 AI 草稿', icon: 'inbox', onClick: function () { props.onOpenDrafts({ status: 'pending' }); } },
        { label: '搜索', sub: '知识、原文、草稿', icon: 'search', onClick: function () { props.onNavigate('search'); } }
      ];

      function recentItem(r, i) {
        var kind = str(r && (r.kind || r.type) || '');
        var title = str(r && (r.title || r.name || r.label) || '未命名');
        var when = r && (r.updatedAt || r.createdAt || r.at || r.time || r.modifiedAt);
        var category = r && r.category ? (CATEGORY_LABEL[r.category] || r.category) : '';
        var iconName = 'fileText';
        var meta = '更新';
        var cls = 'zwby-recent__item';
        var onClick = null;
        var titleAttr = '';
        if (kind === 'page') {
          iconName = 'book'; cls += ' zwby-recent__item--page';
          meta = '知识页' + (category ? ' · ' + category : '');
          var slug = str(r && (r.slug || r.subtitle) || '');
          if (slug) { onClick = function () { props.onOpenWiki(slug); }; titleAttr = '打开「' + title + '」'; }
        } else if (kind === 'draft') {
          iconName = 'inbox'; cls += ' zwby-recent__item--draft';
          var dk = r && (r.draftKind || r.subkind) ? str(r.draftKind || r.subkind) : '';
          meta = '草稿' + (KIND_META[dk] ? ' · ' + KIND_META[dk].label : '');
          var did = r && (r.id || r.draftId) ? str(r.id || r.draftId) : '';
          if (did) { onClick = function () { props.onOpenDrafts({ draftId: did, status: 'pending' }); }; titleAttr = '查看草稿「' + title + '」'; }
        } else if (kind === 'file') {
          iconName = 'fileText';
          meta = '文件' + (r && r.path ? ' · ' + shortPath(r.path, 44) : '');
          var fid = r && (r.fileId || r.id) ? str(r.fileId || r.id) : '';
          if (fid) { onClick = function () { props.onOpenFile(fid, r && r.path ? str(r.path) : '', '', null, null); }; titleAttr = '查看原文'; }
        } else if (kind === 'source') {
          iconName = 'folder';
          meta = '来源' + (r && r.path ? ' · ' + shortPath(r.path, 44) : '');
          onClick = function () { props.onNavigate('sources'); };
        } else {
          meta = category ? ('知识页 · ' + category) : '最近更新';
        }
        var inner = [
          h('span', { key: 'ic', className: 'zwby-recent__icon' }, h(Icon, { name: iconName, size: 15 })),
          h('span', { key: 'b', className: 'zwby-recent__body' },
            h('span', { className: 'zwby-recent__title', style: { display: 'block' } }, title),
            h('span', { className: 'zwby-recent__meta', style: { display: 'block' } }, meta)
          ),
          h('span', { key: 't', className: 'zwby-recent__time' }, relativeTime(when))
        ];
        if (onClick) {
          return h('button', { key: (r && r.id ? r.id : 'r') + '-' + i, type: 'button', className: cls, title: titleAttr, onClick: onClick }, inner);
        }
        return h('div', { key: (r && r.id ? r.id : 'r') + '-' + i, className: cls }, inner);
      }

      var recentNode;
      if (!recent.length) {
        recentNode = h(EmptyState, {
          compact: true, icon: 'fileText', title: '还没有最近更新',
          text: '添加来源并运行 AI 编译后，最近更新的页面与草稿会出现在这里。',
          actions: h('button', { type: 'button', className: 'zwby-btn zwby-btn--outline zwby-btn--sm', onClick: function () { props.onAdd('directory'); } }, h(Icon, { name: 'plus', size: 14 }), '添加来源')
        });
      } else {
        recentNode = h('div', { className: 'zwby-recent' }, recent.slice(0, 8).map(recentItem));
      }

      var jobNode;
      if (job) {
        var jm = JOB_STATUS_META[job.status] || { label: job.status, tone: 'neutral' };
        var total = num(job.total, 0);
        var completed = num(job.completed, 0);
        var pct = total > 0 ? clamp(Math.round(completed / total * 100), 0, 100) : 0;
        jobNode = h('div', { className: 'zwby-card zwby-card--pad' },
          h('div', { className: 'zwby-card-head' },
            h('div', { className: 'zwby-card-title' }, h(Icon, { name: 'zap', size: 15 }), '当前任务'),
            h(Badge, { tone: jm.tone, icon: job.status === 'paused' ? 'pause' : 'cpu' }, jm.label)
          ),
          h('div', { className: 'zwby-row', style: { marginBottom: '8px' } },
            h('span', { className: 'zwby-strong' }, jobLabel(job)),
            h('span', { className: 'zwby-caption' }, job.model ? limitText(job.model) : (TASK_META[job.task] && TASK_META[job.task].local ? '本地任务' : ''))
          ),
          h('div', { className: 'zwby-progress', role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': pct }, h('div', { className: 'zwby-progress__bar', style: { width: pct + '%' } })),
          h('div', { className: 'zwby-progress__meta' },
            h('span', {}, '已完成 ', h('b', { className: 'zwby-num' }, completed + ' / ' + total), ' 项', num(job.failed, 0) > 0 ? (' · 失败 ' + num(job.failed, 0) + ' 项') : ''),
            h('span', { className: 'zwby-progress__pct' }, total > 0 ? pct + '%' : '准备中')
          ),
          job.current ? h('div', { className: 'zwby-job__current' }, h(Icon, { name: 'clock', size: 13 }), h('span', { className: 'zwby-break' }, '正在处理：' + (typeof job.current === 'string' ? job.current : str(job.current.title || job.current.name || job.current.label || '')))) : null,
          h('div', { className: 'zwby-row', style: { marginTop: '12px' } },
            h('button', { type: 'button', className: 'zwby-btn zwby-btn--primary zwby-btn--sm', onClick: function () { props.onNavigate('ai'); } }, h(Icon, { name: 'sparkles', size: 14 }), '前往 AI 加工'),
            h('span', { className: 'zwby-caption' }, '离开此页后任务仍会继续在后台推进')
          )
        );
      } else {
        jobNode = h('div', { className: 'zwby-card zwby-card--pad' },
          h('div', { className: 'zwby-card-head' },
            h('div', { className: 'zwby-card-title' }, h(Icon, { name: 'zap', size: 15 }), '当前任务'),
            h(Badge, { tone: 'neutral' }, '空闲')
          ),
          h('div', { className: 'zwby-nojob' },
            h('div', { className: 'zwby-muted', style: { fontSize: '13px', lineHeight: 1.65 } }, '现在没有运行中的任务。AI 编译会先给出处理计划与用量估算，你确认后才开始执行。'),
            h('button', { type: 'button', className: 'zwby-btn zwby-btn--outline zwby-btn--sm', onClick: function () { props.onNavigate('ai'); }, style: { marginTop: '4px' } }, h(Icon, { name: 'sparkles', size: 14 }), '去 AI 加工')
          )
        );
      }

      return h('div', { className: 'zwby-view' },
        h('section', { className: 'zwby-hero' },
          h('div', { className: 'zwby-hero__eyebrow' }, h(Icon, { name: 'book', size: 13 }), '知识库概览'),
          h('h1', { className: 'zwby-hero__title' }, '在 ', h('span', { className: 'zwby-hero__name' }, '「' + str(kb.name || '知识库') + '」'), ' 里，把资料读成知识'),
          h('p', { className: 'zwby-hero__desc' }, str(kb.description) || '把本地资料收进来，交给 AI 整理成可检索、可引用的 Wiki；所有采纳都由你确认，原文始终留在原处。'),
          h('div', { className: 'zwby-hero__actions' },
            h('button', { type: 'button', className: 'zwby-btn zwby-btn--primary', onClick: function () { props.onAdd('directory'); } }, h(Icon, { name: 'plus', size: 15 }), '添加来源'),
            h('button', { type: 'button', className: 'zwby-btn zwby-btn--outline', onClick: function () { props.onNavigate('ai'); } }, h(Icon, { name: 'sparkles', size: 15 }), 'AI 编译 Wiki'),
            h('button', { type: 'button', className: 'zwby-btn zwby-btn--ghost', onClick: function () { props.onNavigate('search'); } }, h(Icon, { name: 'search', size: 15 }), '搜索')
          )
        ),
        h('div', { className: 'zwby-stats' },
          stats.map(function (s) {
            return h('button', { key: s.key, type: 'button', className: 'zwby-stat', onClick: s.onClick, title: '查看' + s.label },
              h('div', { className: 'zwby-stat__top' }, h(Icon, { name: s.icon, size: 14 }), h('span', {}, s.label)),
              h('div', { className: cn('zwby-stat__value', s.tone && 'zwby-stat__value--' + s.tone) }, fmtNumber(s.value)),
              h('div', { className: 'zwby-stat__hint' }, s.hint)
            );
          })
        ),
        h('div', { className: 'zwby-quick' },
          quicks.map(function (q) {
            return h('button', { key: q.label, type: 'button', className: 'zwby-quick__btn', onClick: q.onClick },
              h('span', { className: 'zwby-quick__icon' }, h(Icon, { name: q.icon, size: 17 })),
              h('span', { className: 'zwby-grow' },
                h('span', { className: 'zwby-quick__label', style: { display: 'block' } }, q.label),
                h('span', { className: 'zwby-quick__sub', style: { display: 'block' } }, q.sub)
              )
            );
          })
        ),
        h('div', { className: 'zwby-overview-grid' },
          h('section', { className: 'zwby-card zwby-card--pad' },
            h('div', { className: 'zwby-card-head' },
              h('div', null,
                h('div', { className: 'zwby-card-title' }, h(Icon, { name: 'clock', size: 15 }), '最近更新'),
                h('div', { className: 'zwby-card-sub' }, '知识页、草稿与文件的最新变化')
              ),
              h('button', { type: 'button', className: 'zwby-btn zwby-btn--ghost zwby-btn--sm', onClick: props.onRefresh, disabled: !!props.refreshing }, props.refreshing ? h(Spinner) : h(Icon, { name: 'refresh', size: 13 }), '刷新')
            ),
            recentNode
          ),
          h('div', { className: 'zwby-ai-side' },
            jobNode,
            h('section', { className: 'zwby-card zwby-card--pad' },
              h('div', { className: 'zwby-card-head' },
                h('div', { className: 'zwby-card-title' }, h(Icon, { name: 'sparkles', size: 15 }), '使用小提示')
              ),
              h('div', { className: 'zwby-tips' },
                h('div', { className: 'zwby-tip' }, h('span', { className: 'zwby-tip__num' }, '1'), h('span', {}, 'AI 生成的内容会先进入「待确认」，由你逐篇采纳后才会写入知识 Wiki。')),
                h('div', { className: 'zwby-tip' }, h('span', { className: 'zwby-tip__num' }, '2'), h('span', {}, '原文不会搬动，只读取内容建立索引；引用可以回到原文所在行。')),
                h('div', { className: 'zwby-tip' }, h('span', { className: 'zwby-tip__num' }, '3'), h('span', {}, '更新已有页面时会保留旧版快照，采纳前可先查看草稿与来源。'))
              )
            )
          )
        )
      );
    }

    function firstNum() {
      for (var i = 0; i < arguments.length; i++) {
        var v = arguments[i];
        if (v !== undefined && v !== null && v !== '' && isFinite(Number(v))) return Number(v);
      }
      return 0;
    }
    function sourceStats(s) {
      var o = asObject(s);
      var st = asObject(o.stats || o.counts || {});
      var total = firstNum(st.total, st.files, st.fileCount, o.fileCount, o.totalFiles, 0);
      var indexed = firstNum(st.indexed, st.indexedCount, o.indexedCount, 0);
      var dup = firstNum(st.duplicates, st.duplicate, st.dup, o.duplicateCount, 0);
      var unsupported = firstNum(st.unsupported, o.unsupportedCount, 0);
      var ocr = firstNum(st.ocr, st.needsOcr, st.ocrPending, o.needsOcr, o.needsOcrCount, 0);
      return { total: total, indexed: indexed, dup: dup, unsupported: unsupported, ocr: ocr };
    }
    function summarizeRescan(d) {
      var s = asObject(d && d.summary ? d.summary : d);
      var parts = [];
      var scanned = firstNum(s.scanned, s.discovered, NaN);
      if (isFinite(scanned) && scanned > 0) parts.push('扫描 ' + scanned + ' 个文件');
      var indexed = firstNum(s.indexed, NaN);
      if (isFinite(indexed) && indexed > 0) parts.push('索引 ' + indexed + ' 个');
      var added = firstNum(s.added, s.newFiles, NaN);
      if (isFinite(added) && added > 0) parts.push('新增 ' + added + ' 个');
      var updated = firstNum(s.updated, s.changed, NaN);
      if (isFinite(updated) && updated > 0) parts.push('更新 ' + updated + ' 个');
      var removed = firstNum(s.removed, s.deleted, NaN);
      if (isFinite(removed) && removed > 0) parts.push('移除 ' + removed + ' 个');
      var skipped = firstNum(s.skipped, NaN);
      if (isFinite(skipped) && skipped > 0) parts.push('跳过 ' + skipped + ' 个');
      var unchanged = firstNum(s.unchanged, NaN);
      if (isFinite(unchanged) && unchanged > 0) parts.push('未变化 ' + unchanged + ' 个');
      if (s.errors) {
        var errN = Array.isArray(s.errors) ? s.errors.length : firstNum(s.errors, 0);
        if (errN > 0) parts.push('错误 ' + errN + ' 个');
      }
      if (!parts.length) return '重新扫描完成，来源列表已刷新';
      return '重新扫描完成：' + parts.join('，');
    }

    /* =====================================================================
     * 数据来源
     * ===================================================================== */
    function SourcesView(props) {
      var kbId = props.kbId;
      var [sources, setSources] = useState([]);
      var [loading, setLoading] = useState(true);
      var [error, setError] = useState(null);
      var [tick, setTick] = useState(0);
      var [rescanAllBusy, setRescanAllBusy] = useState(false);
      var [busyId, setBusyId] = useState('');
      var [confirmSource, setConfirmSource] = useState(null);
      var [confirmFile, setConfirmFile] = useState(null);
      var [files, setFiles] = useState([]);
      var [listStats, setListStats] = useState(null);
      var [fileQuery, setFileQuery] = useState('');
      var [fileModal, setFileModal] = useState(null);
      var [dedupeOpen, setDedupeOpen] = useState(false);
      var [showAllFiles, setShowAllFiles] = useState(false);
      var [activeSourceId, setActiveSourceId] = useState('');
      var [dragging, setDragging] = useState(false);
      var [selectedIds, setSelectedIds] = useState({});
      var [confirmBatch, setConfirmBatch] = useState(null);
      var [batchBusy, setBatchBusy] = useState(false);
      var anchorIdRef = useRef(null);
      var dragRef = useRef(null);
      var suppressClickRef = useRef(false);
      var aliveRef = useIsMountedRef();
      var version = props.version;
      useEffect(function () {
        if (!kbId) return undefined;
        var alive = true;
        setLoading(true);
        api.sources(kbId).then(function (d) {
          if (!alive) return;
          setSources(asArray(d.sources));
          setFiles(asArray(d.files));
          setListStats(asObject(d.stats));
          setError(null); setLoading(false);
        }).catch(function (e) {
          if (!alive) return;
          setError(e); setLoading(false);
        });
        return function () { alive = false; };
      }, [kbId, version, tick]);
      useEffect(function () {
        setSelectedIds(function (prev) {
          var keys = Object.keys(prev);
          if (!keys.length) return prev;
          var valid = {};
          files.forEach(function (f) { var id = fileIdOf(f); if (id && prev[id]) valid[id] = true; });
          return Object.keys(valid).length === keys.length ? prev : valid;
        });
      }, [files]);
      useEffect(function () {
        setActiveSourceId(function (prev) {
          if (!prev) return prev;
          return sources.some(function (s) { return s && s.id === prev; }) ? prev : '';
        });
      }, [sources]);
      // 鼠标可能在文件列表外松开：在 window 上收尾，避免“粘住”的拖动选择。
      useEffect(function () {
        function endDrag() {
          var drag = dragRef.current;
          if (!drag) return;
          dragRef.current = null;
          setDragging(false);
          if (drag.moved) {
            suppressClickRef.current = true;
            setTimeout(function () { suppressClickRef.current = false; }, 0);
          }
        }
        window.addEventListener('mouseup', endDrag);
        window.addEventListener('blur', endDrag);
        return function () {
          window.removeEventListener('mouseup', endDrag);
          window.removeEventListener('blur', endDrag);
        };
      }, []);
      function resetSelection() {
        dragRef.current = null;
        suppressClickRef.current = false;
        anchorIdRef.current = null;
        setDragging(false);
        setSelectedIds({});
      }
      function selectSource(sid) {
        var next = activeSourceId === sid ? '' : sid;
        if (next === activeSourceId) return;
        resetSelection();
        setActiveSourceId(next);
        setShowAllFiles(false);
      }
      function showAllSources() {
        if (!activeSourceId) return;
        resetSelection();
        setActiveSourceId('');
        setShowAllFiles(false);
      }
      function applyRangeSelection(fromIdx, toIdx, additive) {
        var list = visibleFiles;
        if (!list.length) return;
        var lo = Math.max(0, Math.min(fromIdx, toIdx));
        var hi = Math.min(list.length - 1, Math.max(fromIdx, toIdx));
        setSelectedIds(function (prev) {
          var next = additive ? Object.assign({}, prev) : {};
          for (var i = lo; i <= hi; i++) { var id = fileIdOf(list[i]); if (id) next[id] = true; }
          return next;
        });
      }
      // 类似 Excel 的 Shift 连选：从上次点击的锚点行到当前行整段选中（Ctrl/Meta 时追加）。
      function selectRangeTo(index, additive) {
        var list = visibleFiles;
        if (!list.length) return;
        var to = Math.max(0, Math.min(list.length - 1, index));
        var targetId = fileIdOf(list[to]);
        var anchorId = anchorIdRef.current;
        var fromIdx = -1;
        for (var i = 0; i < list.length; i++) { if (fileIdOf(list[i]) === anchorId) { fromIdx = i; break; } }
        if (fromIdx < 0) { fromIdx = to; anchorIdRef.current = targetId; }
        applyRangeSelection(fromIdx, to, additive);
      }
      // 勾选框：普通点击切换选中；按住 Shift 点击按区间连选。
      function handleCheckToggle(e, fid, idx) {
        var shift = !!(e && (e.shiftKey || (e.ctrlKey && e.shiftKey) || (e.metaKey && e.shiftKey) || (e.nativeEvent && e.nativeEvent.shiftKey)));
        var additive = !!(e && (e.ctrlKey || e.metaKey));
        if (suppressClickRef.current) { suppressClickRef.current = false; return; }
        if (shift) { selectRangeTo(idx, additive); return; }
        anchorIdRef.current = fid;
        toggleFile(fid);
      }
      // 行内按下鼠标：先记为“待定拖动”，真正划过其它行才进入连续选择，普通点击行为保持不变。
      function handleRowMouseDown(e, idx) {
        if (e && typeof e.button === 'number' && e.button !== 0) return;
        var target = e && e.target;
        if (target && target.closest && target.closest('.zwby-filerow__remove')) return;
        var id = fileIdOf(visibleFiles[idx]);
        if (!id) return;
        if (e && e.shiftKey) {
          selectRangeTo(idx, !!(e.ctrlKey || e.metaKey));
          return;
        }
        dragRef.current = { baseId: id, lastIndex: idx, moved: false, additive: !!(e && (e.ctrlKey || e.metaKey)) };
      }
      function handleRowMouseEnter(idx) {
        var drag = dragRef.current;
        if (!drag) return;
        var list = visibleFiles;
        var baseIdx = -1;
        for (var i = 0; i < list.length; i++) { if (fileIdOf(list[i]) === drag.baseId) { baseIdx = i; break; } }
        if (baseIdx < 0) { dragRef.current = null; return; }
        if (!drag.moved && idx === baseIdx) return;
        if (drag.moved && idx === drag.lastIndex) return;
        drag.moved = true;
        drag.lastIndex = idx;
        if (!dragging) setDragging(true);
        applyRangeSelection(baseIdx, idx, drag.additive);
      }
      // 点击文件行（打开原文）：拖动结束后的那次点击不打开；Shift 点击则只做连选。
      function handleRowOpen(e, targetModal, idx) {
        if (suppressClickRef.current) { suppressClickRef.current = false; return; }
        if (e && e.shiftKey) { selectRangeTo(idx, !!(e.ctrlKey || e.metaKey)); return; }
        setFileModal(targetModal);
      }
      function toggleFile(fid) {
        setSelectedIds(function (prev) {
          var next = Object.assign({}, prev);
          if (next[fid]) delete next[fid]; else next[fid] = true;
          return next;
        });
      }
      function setManySelected(list, on) {
        setSelectedIds(function (prev) {
          var next = Object.assign({}, prev);
          for (var i = 0; i < list.length; i++) {
            var id = fileIdOf(list[i]);
            if (!id) continue;
            if (on) next[id] = true; else delete next[id];
          }
          return next;
        });
      }
      function doRescan(sourceId) {
        if (rescanAllBusy || busyId) return;
        if (sourceId) setBusyId(sourceId); else setRescanAllBusy(true);
        api.rescan(kbId, sourceId || '').then(function (d) {
          if (!aliveRef.current) return;
          setBusyId(''); setRescanAllBusy(false);
          if (props.toast) props.toast('success', summarizeRescan(d));
          if (props.onChanged) props.onChanged();
        }).catch(function (e) {
          if (!aliveRef.current) return;
          setBusyId(''); setRescanAllBusy(false);
          if (props.toast) props.toast('error', '重新扫描失败：' + errText(e));
        });
      }
      function miniStat(label, value, tone) {
        return h('span', { className: cn('zwby-ministat', tone && 'zwby-ministat--' + tone) },
          h('b', {}, fmtNumber(value)), h('span', {}, label)
        );
      }
      function renderSource(s, i) {
        var kind = s && s.kind === 'file' ? 'file' : 'directory';
        var isActive = !!(s && s.id && activeSourceId === s.id);
        var path = str(s && (s.path || s.label) || '');
        var st = sourceStats(s);
        var missing = !!s && (s.exists === false || s.missing === true || s.available === false);
        var busy = busyId === s.id || rescanAllBusy;
        var rawExcl = s && s.excludePatterns;
        var excl = typeof rawExcl === 'string' ? parseList(rawExcl) : asArray(rawExcl).map(function (x) { return str(x); }).filter(Boolean);
        var lastScan = s && (s.lastScanAt || s.scannedAt || s.scanAt || s.lastScan);
        var lastErr = s && (s.lastScanError || s.error);
        return h('article', {
          key: (s && s.id ? s.id : 's' + i),
          className: cn('zwby-source', missing && 'is-missing', isActive && 'is-active'),
          'data-source-id': s && s.id ? s.id : undefined,
          onClick: function (e) {
            var t = e && e.target;
            if (t && t.closest && t.closest('button')) return; // 标题按钮与操作按钮各自处理
            if (s && s.id) selectSource(s.id);
          }
        },
          h('div', { className: 'zwby-source__head' },
            h('button', {
              type: 'button', className: 'zwby-source__titlewrap',
              'aria-pressed': isActive ? 'true' : 'false',
              title: isActive ? '再次点击返回显示全部来源的文件' : '点击在下方查看该来源的已入库文件',
              onClick: function () { selectSource(s.id); }
            },
              h('span', { className: cn('zwby-source__icon', kind === 'directory' && 'is-dir') }, h(Icon, { name: kind === 'directory' ? 'folder' : 'fileText', size: 17 })),
              h('div', { className: 'zwby-source__titles' },
                h('div', { className: 'zwby-source__name' },
                  h('span', { className: 'zwby-source__basename' }, nameOfPath(path) || (kind === 'directory' ? '目录来源' : '文件来源')),
                  h(Badge, { tone: 'neutral' }, kind === 'directory' ? '目录' : '文件'),
                  kind === 'directory' && s.includeSubdirectories === false ? h(Badge, { tone: 'neutral' }, '仅当前层') : null,
                  kind === 'directory' && s.includeSubdirectories !== false ? h(Badge, { tone: 'brand' }, '含子目录') : null,
                  missing ? h(Badge, { tone: 'danger', icon: 'alertTriangle' }, '路径缺失') : null
                ),
                h('div', { className: 'zwby-source__path zwby-mono zwby-break' }, path || '—')
              )
            ),
            h('div', { className: 'zwby-source__actions' },
              h('button', { type: 'button', className: 'zwby-btn zwby-btn--outline zwby-btn--sm', disabled: busy, title: '重新扫描这个来源', onClick: function () { doRescan(s.id); } },
                busy ? h(Spinner) : h(Icon, { name: 'refresh', size: 13 }), busy ? '扫描中…' : '重新扫描'
              ),
              h('button', { type: 'button', className: 'zwby-btn zwby-btn--ghost zwby-btn--sm zwby-btn--dangerhint', title: '移除来源', 'aria-label': '移除来源 ' + path, onClick: function () { setConfirmSource(s); } },
                h(Icon, { name: 'trash', size: 14 }), '移除'
              )
            )
          ),
          h('div', { className: 'zwby-source__stats' },
            miniStat('文件', st.total),
            miniStat('已索引', st.indexed),
            miniStat('重复', st.dup, st.dup > 0 ? 'warn' : ''),
            miniStat('暂不支持', st.unsupported, st.unsupported > 0 ? 'danger' : ''),
            miniStat('OCR', st.ocr, st.ocr > 0 ? 'brand' : ''),
            h('span', { className: 'zwby-source__viewhint' },
              h(Icon, { name: isActive ? 'eye' : 'folderOpen', size: 13 }),
              isActive ? '正在下方查看，点击可取消' : '点击卡片查看该来源的文件'
            )
          ),
          h('div', { className: 'zwby-source__foot' },
            h('span', { className: 'zwby-source__meta' }, h(Icon, { name: 'filter', size: 12 }), excl.length ? ('排除：' + excl.join('、')) : '无排除规则'),
            h('span', { className: 'zwby-source__meta' }, h(Icon, { name: 'clock', size: 12 }), lastScan ? ('上次扫描 ' + relativeTime(lastScan)) : '尚未扫描'),
            lastErr ? h('span', { className: 'zwby-source__meta zwby-text-danger' }, h(Icon, { name: 'alertCircle', size: 12 }), str(lastErr)) : null
          ),
          missing ? h('div', { className: 'zwby-source__missing', role: 'status' },
            h(Icon, { name: 'alertTriangle', size: 14 }),
            h('span', {}, '路径当前不可用：可能被移动、删除，或所在磁盘未连接。请检查后重新扫描，或移除该来源（不会影响原始文件）。')
          ) : null
        );
      }
      function retry() { setTick(function (x) { return x + 1; }); }
      var st0 = asObject(listStats);
      var fq = str(fileQuery).trim().toLowerCase();
      var filesSorted = files.slice().sort(function (a, b) { return str((a && a.path) || '').localeCompare(str((b && b.path) || ''), 'zh'); });
      // 当前选中的来源（来源已被移除时自动回落到“全部文件”）
      var activeSource = null;
      for (var asi = 0; asi < sources.length; asi++) {
        if (sources[asi] && sources[asi].id === activeSourceId) { activeSource = sources[asi]; break; }
      }
      var scopeFiles = activeSource ? filesSorted.filter(function (f) { return fileBelongsToSource(f, activeSource); }) : filesSorted;
      var filteredFiles = fq ? scopeFiles.filter(function (f) { var o = asObject(f); return (str(o.path) + ' ' + str(o.name)).toLowerCase().indexOf(fq) >= 0; }) : scopeFiles;
      var filesLimit = showAllFiles ? filteredFiles.length : 14;
      var visibleFiles = filteredFiles.slice(0, filesLimit);
      var selectedCount = Object.keys(selectedIds).length;
      var selectedScopeFiles = filteredFiles.filter(function (f) { return selectedIds[fileIdOf(f)]; });
      var allScopeSelected = filteredFiles.length > 0 && selectedScopeFiles.length === filteredFiles.length;
      var totals = { sources: sources.length, files: 0, indexed: 0, missing: 0 };
      sources.forEach(function (s) {
        var st = sourceStats(s);
        totals.files += st.total; totals.indexed += st.indexed;
        if (s && (s.exists === false || s.missing === true || s.available === false)) totals.missing++;
      });
      if (!totals.files) totals.files = firstNum(st0.discovered, st0.files, files.length);
      if (!totals.indexed) totals.indexed = firstNum(st0.indexed, 0);
      var content;
      if (loading && !sources.length) {
        content = h('div', null, [0, 1, 2].map(function (i) { return h('div', { key: i, className: 'zwby-skel', style: { height: '150px', borderRadius: '14px', marginBottom: '12px' } }); }));
      } else if (error && !sources.length) {
        content = h(EmptyState, {
          icon: 'alertCircle', title: '来源列表加载失败', text: errText(error),
          actions: h('button', { type: 'button', className: 'zwby-btn zwby-btn--primary', onClick: retry }, h(Icon, { name: 'refresh', size: 15 }), '重试')
        });
      } else if (!sources.length) {
        content = h(EmptyState, {
          icon: 'layers', title: '还没有数据来源',
          text: '添加一个目录或几个文件，把资料收进知识库。原始文件不会被移动或修改，这里只保存来源与索引。',
          actions: h(Fragment, null,
            h('button', { type: 'button', className: 'zwby-btn zwby-btn--primary', onClick: function () { props.onAdd('directory'); } }, h(Icon, { name: 'folderPlus', size: 15 }), '添加目录'),
            h('button', { type: 'button', className: 'zwby-btn zwby-btn--outline', onClick: function () { props.onAdd('file'); } }, h(Icon, { name: 'fileText', size: 15 }), '添加文件')
          )
        });
      } else {
        content = h('div', null,
          error ? h('div', { style: { marginBottom: '10px' } }, h(Banner, { tone: 'danger', title: '刷新来源列表失败', children: errText(error), actions: h('button', { type: 'button', className: 'zwby-btn zwby-btn--outline zwby-btn--sm', onClick: retry }, '重试') })) : null,
          h('div', { className: 'zwby-source-summary' },
            h('span', { className: 'zwby-source-summary__item' }, h('b', { className: 'zwby-num' }, String(totals.sources)), ' 个来源'),
            h('span', { className: 'zwby-source-summary__item' }, h('b', { className: 'zwby-num' }, fmtNumber(totals.files)), ' 个文件'),
            h('span', { className: 'zwby-source-summary__item' }, h('b', { className: 'zwby-num' }, fmtNumber(totals.indexed)), ' 个已索引'),
            totals.missing > 0 ? h('span', { className: 'zwby-source-summary__item zwby-text-danger' }, h(Icon, { name: 'alertTriangle', size: 13 }), h('b', { className: 'zwby-num' }, String(totals.missing)), ' 个来源路径缺失') : null,
            h('span', { className: 'zwby-spacer' }),
            loading ? h('span', { className: 'zwby-caption zwby-row' }, h(Spinner), '正在刷新…') : null
          ),
          h('div', { className: 'zwby-sources' }, sources.map(renderSource)),
          h('div', { className: 'zwby-note' },
            h(Icon, { name: 'info', size: 15 }),
            h('div', null,
              h('div', { className: 'zwby-note__title' }, '扫描与索引的关系'),
              h('div', { className: 'zwby-note__text' }, '添加来源时会先生成扫描预览，确认后才建立索引。重新扫描会检查文件的新增、变更与移除并刷新已索引内容，不会移动或修改你的原始文件。解析大小与文本上限可在「设置」中调整。')
            )
          )
        );
      }
      var confirmNode = confirmSource ? h(ConfirmDialog, {
        title: '移除来源', icon: 'trash', tone: 'danger', confirmLabel: '移除来源', cancelLabel: '保留',
        onCancel: function () { setConfirmSource(null); },
        onConfirm: function () {
          return api.removeSource(kbId, confirmSource.id).then(function () {
            if (aliveRef.current) setConfirmSource(null);
            if (props.toast) props.toast('success', '来源已移除，原始文件未被改动');
            if (props.onChanged) props.onChanged();
          });
        }
      },
        h('div', null,
          h('div', { style: { marginBottom: '8px' } }, '将从知识库中移除下面的来源：'),
          h('div', { className: 'zwby-mono zwby-break', style: { color: 'var(--zwby-text)', background: 'var(--zwby-bg-soft)', border: '1px solid var(--zwby-border)', borderRadius: '8px', padding: '8px 10px', marginBottom: '10px' } }, str(confirmSource.path)),
          h('div', null, '只移除来源记录与对应索引，', h('b', {}, '不会删除或修改原始文件'), '。若这些文件仍被其他来源引用，它们的索引会保留。')
        )
      ) : null;
      var confirmFileNode = confirmFile ? h(ConfirmDialog, {
        title: '移除文件索引', icon: 'trash', tone: 'danger', confirmLabel: '移除索引', cancelLabel: '保留',
        onCancel: function () { setConfirmFile(null); },
        onConfirm: function () {
          return api.removeFile(kbId, confirmFile.fileId).then(function () {
            if (props.toast) props.toast('success', '已移除该文件的索引，原始文件未被改动');
            if (props.onChanged) props.onChanged();
          });
        }
      },
        h('div', null,
          h('div', { style: { marginBottom: '8px' } }, '将从知识库中移除下面文件的索引：'),
          h('div', { className: 'zwby-mono zwby-break', style: { color: 'var(--zwby-text)', background: 'var(--zwby-bg-soft)', border: '1px solid var(--zwby-border)', borderRadius: '8px', padding: '8px 10px', marginBottom: '10px' } }, str(confirmFile.path)),
          h('div', null, '只删除索引、解析缓存和 AI 分析结果，', h('b', {}, '不会删除或修改原始文件'), '。所在目录来源会自动排除这个文件，之后「重新扫描」不会再次收录它；如需重新收录，可移除该目录来源后重新添加。')
        )
      ) : null;
      function doBatchRemove() {
        var ids = asArray(confirmBatch && confirmBatch.ids);
        if (!ids.length || batchBusy) return Promise.resolve();
        setBatchBusy(true);
        return api.removeFiles(kbId, ids).then(function (d) {
          if (!aliveRef.current) return;
          setBatchBusy(false);
          resetSelection();
          setConfirmBatch(null);
          var fail = asArray(d && d.failures);
          var done = asArray(d && d.removed);
          if (fail.length && props.toast) props.toast('error', '已移除 ' + done.length + ' 个索引，' + fail.length + ' 个失败');
          else if (props.toast) props.toast('success', '已移除 ' + (done.length || ids.length) + ' 个文件的索引，原始文件未被改动');
          if (props.onChanged) props.onChanged();
        }).catch(function (e) {
          if (!aliveRef.current) return;
          setBatchBusy(false);
          if (props.toast) props.toast('error', '批量移除失败：' + errText(e));
        });
      }
      var batchNames = asArray(confirmBatch && confirmBatch.names);
      var confirmBatchNode = confirmBatch ? h(ConfirmDialog, {
        title: '批量移除文件索引', icon: 'trash', tone: 'danger',
        confirmLabel: '移除 ' + batchNames.length + ' 个索引', cancelLabel: '保留',
        onCancel: function () { if (!batchBusy) setConfirmBatch(null); },
        onConfirm: doBatchRemove
      },
        h('div', null,
          h('div', { style: { marginBottom: '8px' } }, '将从知识库中移除以下 ', h('b', {}, String(batchNames.length)), ' 个文件的索引：'),
          h('div', { className: 'zwby-batchlist zwby-mono' }, batchNames.slice(0, 8).map(function (p, i) { return h('div', { key: i, className: 'zwby-batchlist__item' }, str(p)); })),
          batchNames.length > 8 ? h('div', { className: 'zwby-caption', style: { marginTop: '4px' } }, '… 以及另外 ' + (batchNames.length - 8) + ' 个文件') : null,
          h('div', { style: { marginTop: '10px' } }, '只删除索引、解析缓存和 AI 分析结果，', h('b', {}, '不会删除或修改原始文件'), '。所在目录来源会自动排除这些文件，之后「重新扫描」不会再次收录。')
        )
      ) : null;
      return h(Fragment, null,
        h('div', { className: 'zwby-view' },
          h('div', { className: 'zwby-view-head' },
            h('div', null,
              h('h1', { className: 'zwby-view-title' }, '数据来源'),
              h('p', { className: 'zwby-view-sub' }, '把本地文件与目录收进知识库。原文留在原处，这里只建立索引；添加来源后可运行 AI 编译、检索原文。')
            ),
            h('div', { className: 'zwby-view-actions' },
              h('button', { type: 'button', className: 'zwby-btn zwby-btn--outline', onClick: function () { props.onAdd('file'); } }, h(Icon, { name: 'fileText', size: 15 }), '添加文件'),
              h('button', { type: 'button', className: 'zwby-btn zwby-btn--primary', onClick: function () { props.onAdd('directory'); } }, h(Icon, { name: 'folderPlus', size: 15 }), '添加目录'),
              h('button', { type: 'button', className: 'zwby-btn zwby-btn--outline', disabled: rescanAllBusy || !!busyId || !sources.length, onClick: function () { doRescan(''); } },
                rescanAllBusy ? h(Spinner) : h(Icon, { name: 'refresh', size: 15 }), rescanAllBusy ? '正在重新扫描…' : '重新扫描全部'
              ),
              h('button', { type: 'button', className: 'zwby-btn zwby-btn--ghost', disabled: !sources.length, title: '在本地按内容指纹比较文件，找出重复组', onClick: function () { setDedupeOpen(true); } }, h(Icon, { name: 'layers', size: 15 }), '重复检测')
            )
          ),
          content,
          files.length ? h('div', { className: 'zwby-card zwby-card--pad zwby-filelistcard' },
            h('div', { className: 'zwby-card-head' },
              h('div', null,
                h('div', { className: 'zwby-card-title' }, h(Icon, { name: 'fileText', size: 15 }), '已入库文件',
                  h('span', { className: 'zwby-count' }, activeSource ? (scopeFiles.length + ' / ' + files.length) : String(files.length))),
                h('div', { className: 'zwby-card-sub' }, activeSource
                  ? ('正在查看来源「' + (nameOfPath(str(activeSource.path || activeSource.label)) || '未命名来源') + '」的已入库文件，共 ' + scopeFiles.length + ' 个。点击其他来源卡片可切换，或选择“显示全部文件”。')
                  : '点击上方来源卡片，下方只显示该来源的已入库文件；也可以直接查看全部文件。点击文件查看提取后的原文；勾选文件可批量移除索引；按住鼠标左键拖动或按住 Shift 点击可连续多选。只删除索引，不会删除原始文件。')
              ),
              h('div', { className: 'zwby-filetools' },
                files.length > 10 ? h('input', {
                  className: 'zwby-input zwby-input--sm zwby-filelistcard__q', type: 'search', placeholder: '筛选路径或文件名…',
                  value: fileQuery, 'aria-label': '筛选已入库文件',
                  onChange: function (e) { setFileQuery(e.target.value); setShowAllFiles(false); }
                }) : null
              )
            ),
            h('div', { className: 'zwby-filepane' },
              activeSource ? h('div', { className: 'zwby-filefilter' },
                h(Icon, { name: 'folderOpen', size: 14 }),
                h('span', { className: 'zwby-filefilter__label' }, '当前来源'),
                h('span', { className: 'zwby-filefilter__name' }, nameOfPath(str(activeSource.path || activeSource.label)) || '未命名来源'),
                h('span', { className: 'zwby-filefilter__path zwby-mono' }, str(activeSource.path || activeSource.label)),
                h('span', { className: 'zwby-filefilter__count' }, scopeFiles.length + ' / ' + files.length + ' 个文件'),
                h('button', {
                  type: 'button', className: 'zwby-btn zwby-btn--outline zwby-btn--sm zwby-filefilter__all',
                  title: '取消来源筛选，显示全部来源的已入库文件', onClick: showAllSources
                }, h(Icon, { name: 'layers', size: 13 }), '显示全部文件')
              ) : null,
              h('div', { className: 'zwby-batchbar' },
                h('div', { className: 'zwby-batchbar__left' },
                  h(TriCheckbox, {
                    checked: allScopeSelected,
                    indeterminate: selectedScopeFiles.length > 0 && !allScopeSelected,
                    'aria-label': activeSource ? '全选当前来源的文件' : '全选当前列出的文件',
                    title: '全选/取消当前列出的文件（共 ' + filteredFiles.length + ' 个）',
                    onChange: function () { setManySelected(filteredFiles, !allScopeSelected); }
                  }),
                  h('span', null, selectedCount > 0 ? ('已选 ' + selectedCount + ' 个文件') : ('显示 ' + filteredFiles.length + ' / ' + files.length + ' 个文件'))
                ),
                h('div', { className: 'zwby-batchbar__actions' },
                  h('span', { className: 'zwby-batchbar__tip' }, '按住鼠标左键拖动，或按住 Shift 点击，可连续多选'),
                  selectedCount > 0 ? h('button', { type: 'button', className: 'zwby-btn zwby-btn--ghost zwby-btn--sm', onClick: function () { resetSelection(); } }, '清空选择') : null,
                  selectedCount > 0 ? h('button', {
                    type: 'button', className: 'zwby-btn zwby-btn--danger zwby-btn--sm',
                    onClick: function () {
                      var chosen = files.filter(function (f) { return selectedIds[fileIdOf(f)]; });
                      setConfirmBatch({
                        ids: chosen.map(fileIdOf),
                        names: chosen.map(function (f) { return str(f && f.path); })
                      });
                    }
                  }, h(Icon, { name: 'trash', size: 13 }), '批量移除索引 (' + selectedCount + ')') : null
                )
              ),
              filteredFiles.length ? h('div', { className: cn('zwby-filelist', dragging && 'is-dragging') }, visibleFiles.map(function (f, i) {
                var fo = asObject(f);
                var fid = fileIdOf(f);
                var stMeta = FILE_STATUS_META[fo.status] || {};
                return h('div', {
                  key: fid || 'f' + i,
                  className: cn('zwby-filerow', selectedIds[fid] && 'is-selected', dragging && 'is-dragging'),
                  onMouseDown: function (e) { handleRowMouseDown(e, i); },
                  onMouseEnter: function () { handleRowMouseEnter(i); }
                },
                  h('span', { onMouseDown: function (e) { e.stopPropagation(); } },
                    h(TriCheckbox, {
                      checked: !!selectedIds[fid], 'aria-label': '选择文件 ' + str(fo.path),
                      title: '勾选可批量移除；按住 Shift 点击可连续选择一段',
                      onClick: function (e) { handleCheckToggle(e, fid, i); }
                    })
                  ),
                  h('button', {
                    type: 'button', className: 'zwby-filerow__open', draggable: false,
                    title: '查看原文：' + str(fo.path),
                    onMouseDown: function (e) { if (e && e.preventDefault) e.preventDefault(); },
                    onClick: function (e) { handleRowOpen(e, { fileId: fid, path: str(fo.path), name: str(fo.name) }, i); }
                  },
                    h('span', { className: 'zwby-filerow__icon' }, h(Icon, { name: 'fileText', size: 15 })),
                    h('span', { className: 'zwby-filerow__main' },
                      h('span', { className: 'zwby-filerow__name' }, str(fo.name || nameOfPath(fo.path)) || '未命名文件'),
                      h('span', { className: 'zwby-filerow__path zwby-mono' }, str(fo.path) || '—')
                    ),
                    h('span', { className: 'zwby-filerow__meta' },
                      fo.needsOcr ? h(Badge, { tone: 'brand' }, 'OCR') : null,
                      stMeta.label ? h(Badge, { tone: stMeta.tone || 'neutral' }, stMeta.label) : null,
                      fo.lineCount != null ? h('span', { className: 'zwby-filerow__lines' }, fmtNumber(fo.lineCount) + ' 行') : null,
                      fo.size != null ? h('span', { className: 'zwby-filerow__size' }, fmtBytes(fo.size)) : null,
                      h(Icon, { name: 'chevronRight', size: 14 })
                    )
                  ),
                  h('button', {
                    type: 'button', className: 'zwby-btn zwby-btn--ghost zwby-btn--sm zwby-btn--dangerhint zwby-filerow__remove',
                    title: '从知识库移除该文件的索引（不删除原文件）',
                    'aria-label': '移除文件 ' + str(fo.path),
                    onClick: function () { setConfirmFile({ fileId: fid, path: str(fo.path), name: str(fo.name || nameOfPath(fo.path)) }); }
                  }, h(Icon, { name: 'trash', size: 14 }))
                );
              })) : h('div', { className: 'zwby-filelist__empty' }, activeSource ? '该来源下没有匹配的已入库文件。' : '没有匹配的已入库文件。'),
              filteredFiles.length > 14 ? h('div', { className: 'zwby-filelist__more' },
                h('button', { type: 'button', className: 'zwby-btn zwby-btn--ghost zwby-btn--sm', onClick: function () { setShowAllFiles(function (v) { return !v; }); } },
                  h(Icon, { name: showAllFiles ? 'chevronUp' : 'chevronDown', size: 13 }),
                  showAllFiles ? '收起，只显示前 14 个' : '显示全部 ' + filteredFiles.length + ' 个文件'
                )
              ) : null
            )
          ) : null
        ),        confirmNode,
        confirmFileNode,
        confirmBatchNode,
        fileModal ? h(FileModal, { kbId: kbId, fileId: fileModal.fileId, pathFallback: fileModal.path, onClose: function () { setFileModal(null); } }) : null,
        dedupeOpen ? h(DedupeDialog, { kbId: kbId, onClose: function () { setDedupeOpen(false); } }) : null
      );
    }

        /* =====================================================================
     * 知识 Wiki
     * ===================================================================== */

    function wikiPageOf(p) {
      var x = asObject(p);
      var cat = str(x.category || '');
      return {
        id: str(x.id),
        slug: str(x.slug),
        title: str(x.title || x.slug || '未命名页面'),
        category: cat,
        categoryLabel: str(x.categoryLabel || CATEGORY_LABEL[cat] || (cat ? cat : '未分类')),
        tags: normalizeTags(x.tags),
        summary: str(x.summary || ''),
        sourceCount: firstNum(x.sourceCount, 0),
        createdAt: str(x.createdAt || ''),
        updatedAt: str(x.updatedAt || ''),
        version: firstNum(x.version, 1),
        filePath: str(x.filePath || ''),
        content: typeof x.content === 'string' ? x.content : '',
        citations: asArray(x.citations)
      };
    }

    function wikiCitationOf(c) {
      var x = asObject(c);
      return {
        ref: firstNum(x.ref, 0),
        fileId: str(x.fileId || ''),
        path: str(x.path || ''),
        startLine: firstNum(x.startLine, 0),
        endLine: firstNum(x.endLine, 0),
        quote: str(x.quote || ''),
        note: str(x.note || '')
      };
    }

    function wikiCategoryTabs(pages) {
      var map = {};
      var arr = [];
      asArray(pages).forEach(function (p) {
        var id = p.category || 'uncategorized';
        if (!map[id]) {
          map[id] = { id: id, label: p.categoryLabel || CATEGORY_LABEL[id] || id, count: 0, order: 99 };
          arr.push(map[id]);
        }
        map[id].count += 1;
      });
      CATEGORIES.forEach(function (c, i) {
        if (map[c.id]) map[c.id].order = i;
      });
      arr.sort(function (a, b) { return a.order - b.order; });
      return arr;
    }

    function wikiCategoryChoices(pages, current) {
      var out = CATEGORIES.map(function (c) { return { id: c.id, label: c.label }; });
      var seen = {};
      out.forEach(function (c) { seen[c.id] = true; });
      asArray(pages).forEach(function (p) {
        if (p.category && !seen[p.category]) {
          seen[p.category] = true;
          out.push({ id: p.category, label: p.categoryLabel || p.category });
        }
      });
      if (current && !seen[current]) {
        seen[current] = true;
        out.push({ id: current, label: CATEGORY_LABEL[current] || current });
      }
      return out;
    }

    function WikiView(props) {
      var kbId = props.kbId;
      var toast = props.toast;
      var onChanged = props.onChanged;
      var version = props.version;
      var aliveRef = useIsMountedRef();

      var [pages, setPages] = useState([]);
      var [loading, setLoading] = useState(true);
      var [error, setError] = useState(null);
      var [tick, setTick] = useState(0);
      var [activeCategory, setActiveCategory] = useState('all');
      var [pageQuery, setPageQuery] = useState('');
      var [selectedSlug, setSelectedSlug] = useState('');
      var [detail, setDetail] = useState(null);
      var [detailLoading, setDetailLoading] = useState(false);
      var [detailError, setDetailError] = useState(null);
      var [detailTick, setDetailTick] = useState(0);
      var [mode, setMode] = useState('read'); // read | edit | create
      var [draft, setDraft] = useState(null);
      var [saveError, setSaveError] = useState(null);
      var [saving, setSaving] = useState(false);
      var [fileModal, setFileModal] = useState(null);
      var [historyOpen, setHistoryOpen] = useState(false);
      var [historyList, setHistoryList] = useState([]);
      var [historyLoading, setHistoryLoading] = useState(false);
      var [historyError, setHistoryError] = useState(null);
      var [historyPick, setHistoryPick] = useState('');
      var [confirmDelete, setConfirmDelete] = useState(false);

      var creating = mode === 'create';
      var editing = mode === 'edit';

      /* ---- 页面列表 ---- */
      useEffect(function () {
        var alive = true;
        var ctrl = new AbortController();
        setLoading(true);
        setError(null);
        api.pages(kbId, ctrl.signal).then(function (d) {
          if (!alive) return;
          var list = asArray(d.pages).map(wikiPageOf).filter(function (p) { return !!p.slug; });
          setPages(list);
          setLoading(false);
        }).catch(function (e) {
          if (!alive || isAbortError(e)) return;
          setError(e);
          setLoading(false);
        });
        return function () { alive = false; ctrl.abort(); };
      }, [kbId, version, tick]);

      /* ---- 从搜索 / 最近更新 / 概览跳转过来时，定位到指定页面 ---- */
      var focusWantedRef = useRef('');
      useEffect(function () {
        var slug = str(props.focusSlug);
        if (!slug) return;
        focusWantedRef.current = slug;
        setMode('read');
        setDraft(null);
        setSaveError(null);
        setActiveCategory('all');
        setPageQuery('');
        setDetail(null);
        setDetailError(null);
        setSelectedSlug(slug);
      }, [props.focusSlug, props.focusSeq]);

      /* ---- 当前分类没有选中页时，自动选中该分类第一篇 ---- */
      useEffect(function () {
        var filtered = activeCategory === 'all' ? pages : pages.filter(function (p) {
          return (p.category || 'uncategorized') === activeCategory;
        });
        if (!filtered.length) return;
        var want = focusWantedRef.current;
        if (want) {
          var hasWant = false;
          for (var w = 0; w < filtered.length; w++) if (filtered[w].slug === want) { hasWant = true; break; }
          if (hasWant) {
            focusWantedRef.current = '';
            setSelectedSlug(want);
            return;
          }
          if (loading) return;
          /* 目标页面已经不存在：清除定位意图，回落到已加载的页面 */
          focusWantedRef.current = '';
        }
        var ok = false;
        for (var i = 0; i < filtered.length; i++) if (filtered[i].slug === selectedSlug) { ok = true; break; }
        if (!ok) setSelectedSlug(filtered[0].slug);
      }, [pages, activeCategory, loading]);

      /* ---- 当前页面详情 ---- */
      useEffect(function () {
        if (creating) return undefined;
        if (!selectedSlug) {
          setDetail(null);
          setDetailLoading(false);
          setDetailError(null);
          return undefined;
        }
        var alive = true;
        var ctrl = new AbortController();
        setDetailLoading(true);
        setDetailError(null);
        api.page(kbId, selectedSlug, ctrl.signal).then(function (d) {
          if (!alive) return;
          var p = wikiPageOf(d.page || d);
          if (!p.slug) p.slug = selectedSlug;
          setDetail(p);
          setDetailLoading(false);
        }).catch(function (e) {
          if (!alive || isAbortError(e)) return;
          setDetail(null);
          setDetailError(e);
          setDetailLoading(false);
        });
        return function () { alive = false; ctrl.abort(); };
      }, [kbId, selectedSlug, version, detailTick, creating]);

      function chooseCategory(cat) {
        if (editing) {
          if (toast) toast('info', '正在编辑页面，请先保存或取消');
          return;
        }
        if (creating) {
          setMode('read');
          setDraft(null);
          setSaveError(null);
        }
        setActiveCategory(cat);
      }

      function choosePage(p) {
        if (p.slug === selectedSlug && !creating) return;
        if (editing) {
          if (toast) toast('info', '正在编辑页面，请先保存或取消');
          return;
        }
        if (creating) {
          setMode('read');
          setDraft(null);
          setSaveError(null);
        }
        setDetail(null);
        setDetailError(null);
        setSelectedSlug(p.slug);
      }

      function startCreate() {
        if (editing && toast) {
          toast('info', '正在编辑页面，请先保存或取消');
          return;
        }
        setDraft({
          title: '',
          category: activeCategory !== 'all' && CATEGORY_LABEL[activeCategory] ? activeCategory : 'topics',
          tags: '',
          summary: '',
          content: ''
        });
        setSaveError(null);
        setDetail(null);
        setDetailError(null);
        setMode('create');
      }

      function startEdit() {
        if (!detail) return;
        setDraft({
          title: detail.title,
          category: detail.category || 'topics',
          tags: detail.tags.join(', '),
          summary: detail.summary,
          content: detail.content
        });
        setSaveError(null);
        setMode('edit');
      }

      function cancelEditor() {
        if (saving) return;
        setMode('read');
        setDraft(null);
        setSaveError(null);
      }

      function deletePage() {
        if (!selectedSlug) return Promise.resolve();
        return api.deletePage(kbId, selectedSlug).then(function () {
          if (!aliveRef.current) return;
          setConfirmDelete(false);
          setDetail(null);
          setDetailError(null);
          setDetailTick(function (t) { return t + 1; });
          setMode('read');
          setDraft(null);
          setSelectedSlug('');
          if (toast) toast('success', '页面已删除，历史快照仍保留在 history/ 目录');
          if (onChanged) onChanged();
          else setTick(function (t) { return t + 1; });
        });
      }

      function patchDraft(key, value) {
        setDraft(function (prev) {
          var next = {};
          for (var k in prev) if (Object.prototype.hasOwnProperty.call(prev, k)) next[k] = prev[k];
          next[key] = value;
          return next;
        });
        if (saveError) setSaveError(null);
      }

      function handleSave() {
        if (saving || !draft) return;
        var d = asObject(draft);
        var payload = {
          title: str(d.title).trim(),
          category: str(d.category || 'topics'),
          tags: normalizeTags(d.tags),
          summary: str(d.summary).trim(),
          content: str(d.content)
        };
        if (!payload.title) {
          setSaveError('请先填写页面标题');
          return;
        }
        if (!payload.content.trim()) {
          setSaveError('请填写页面正文（支持 Markdown，可保留 [1] 引用标记）');
          return;
        }
        var wasCreate = mode === 'create';
        setSaving(true);
        setSaveError(null);
        var req = wasCreate ? api.createPage(kbId, payload) : api.updatePage(kbId, selectedSlug, payload);
        req.then(function (res) {
          if (!aliveRef.current) return;
          setSaving(false);
          var saved = wikiPageOf(res.page || {});
          setDetail(saved);
          setMode('read');
          setDraft(null);
          var newSlug = saved.slug || selectedSlug;
          if (wasCreate) {
            setActiveCategory('all');
            setPageQuery('');
          }
          if (newSlug) setSelectedSlug(newSlug);
          if (toast) toast('success', wasCreate ? '页面已创建并写入 Wiki' : '页面已保存，旧版本已留档');
          if (onChanged) onChanged();
          else setTick(function (t) { return t + 1; });
        }).catch(function (e) {
          if (!aliveRef.current) return;
          setSaving(false);
          setSaveError(e);
        });
      }

      function openHistory() {
        if (!selectedSlug) return;
        setHistoryOpen(true);
        setHistoryLoading(true);
        setHistoryError(null);
        setHistoryList([]);
        setHistoryPick('');
        api.pageHistory(kbId, selectedSlug).then(function (d) {
          if (!aliveRef.current) return;
          var arr = asArray(d && d.history).map(function (x) {
            var y = asObject(x);
            return {
              version: firstNum(y.version, 0), file: str(y.file || ''), at: str(y.at || ''), bytes: firstNum(y.bytes, 0),
              title: str(y.title || ''), summary: str(y.summary || ''), tags: normalizeTags(y.tags), content: str(y.content || '')
            };
          });
          setHistoryList(arr);
          setHistoryPick(arr.length ? str(arr[0].file) : '');
          setHistoryLoading(false);
        }).catch(function (e) {
          if (!aliveRef.current) return;
          setHistoryError(e);
          setHistoryLoading(false);
        });
      }

      function openCitation(c) {
        setFileModal({
          fileId: c.fileId,
          quote: c.quote,
          pathFallback: c.path,
          lineStart: c.startLine || null,
          lineEnd: c.endLine || null
        });
      }

      function handleCiteRef(idx) {
        var list = detail ? detail.citations : [];
        var target = null;
        for (var i = 0; i < list.length; i++) {
          var c = wikiCitationOf(list[i]);
          if (c.ref === idx) { target = c; break; }
        }
        if (!target && idx >= 1 && idx <= list.length) target = wikiCitationOf(list[idx - 1]);
        if (target) openCitation(target);
        else if (toast) toast('info', '这条引用没有对应的来源记录');
      }

      /* ---- 左侧：分类 + 页面列表 ---- */
      var tabs = wikiCategoryTabs(pages);
      var inCat = activeCategory === 'all' ? pages : pages.filter(function (p) {
        return (p.category || 'uncategorized') === activeCategory;
      });
      var q = pageQuery.trim().toLowerCase();
      var listed = q ? inCat.filter(function (p) {
        var hay = (p.title + ' ' + p.summary + ' ' + p.tags.join(' ') + ' ' + p.categoryLabel).toLowerCase();
        return hay.indexOf(q) >= 0;
      }) : inCat;

      var sideNode = h('aside', { className: 'zwby-wiki__side', 'aria-label': 'Wiki 页面导航' },
        h('div', { className: 'zwby-cats', role: 'tablist', 'aria-label': '页面分类' },
          h('button', {
            type: 'button', role: 'tab', 'aria-selected': activeCategory === 'all' ? 'true' : 'false',
            className: 'zwby-cat' + (activeCategory === 'all' ? ' is-active' : ''),
            onClick: function () { chooseCategory('all'); }
          }, '全部', h('span', { className: 'zwby-cat__count' }, String(pages.length))),
          tabs.map(function (c) {
            return h('button', {
              key: c.id, type: 'button', role: 'tab', 'aria-selected': activeCategory === c.id ? 'true' : 'false',
              className: 'zwby-cat' + (activeCategory === c.id ? ' is-active' : ''),
              onClick: function () { chooseCategory(c.id); }
            }, c.label, h('span', { className: 'zwby-cat__count' }, String(c.count)));
          })
        ),
        h('div', { className: 'zwby-row' },
          h('div', { style: { flex: '1 1 auto', minWidth: 0, position: 'relative' } },
            h('input', {
              type: 'search', className: 'zwby-input zwby-input--sm', style: { paddingLeft: '28px' },
              placeholder: '按标题、摘要或标签筛选…', 'aria-label': '筛选 Wiki 页面',
              value: pageQuery, onChange: function (ev) { setPageQuery(ev.target.value); }
            }),
            h('span', { style: { position: 'absolute', left: '8px', top: '50%', transform: 'translateY(-50%)', display: 'inline-flex', pointerEvents: 'none' }, className: 'zwby-muted' }, h(Icon, { name: 'search', size: 13 }))
          ),
          h('button', { type: 'button', className: 'zwby-btn zwby-btn--primary zwby-btn--sm', onClick: startCreate, title: '新建一个 Wiki 页面' }, h(Icon, { name: 'plus', size: 14 }), '新建页面')
        ),
        editing ? h('div', { className: 'zwby-hint', style: { display: 'flex', alignItems: 'flex-start', gap: '5px' } }, h(Icon, { name: 'edit', size: 13 }), '正在编辑页面，保存或取消后可切换其它页面。') : null,
        loading && !pages.length
          ? h('div', { className: 'zwby-stack' }, [0, 1, 2, 3].map(function (i) {
            return h('div', { key: i, className: 'zwby-skel zwby-skel--card', style: { height: '58px' } });
          }))
          : error
            ? h(Banner, {
              tone: 'danger', title: '页面列表加载失败',
              actions: h('button', { type: 'button', className: 'zwby-btn zwby-btn--outline zwby-btn--sm', onClick: function () { setTick(function (t) { return t + 1; }); } }, '重试')
            }, h('div', null, errText(error)))
            : listed.length
              ? h('div', { className: 'zwby-pagelist', role: 'list' },
                listed.map(function (p) {
                  var active = p.slug === selectedSlug && !creating;
                  return h('button', {
                    key: p.slug, type: 'button', role: 'listitem',
                    className: 'zwby-pageitem' + (active ? ' is-active' : ''),
                    'aria-current': active ? 'true' : undefined,
                    onClick: function () { choosePage(p); }
                  },
                    h('span', { className: 'zwby-pageitem__title' },
                      h(Icon, { name: 'fileText', size: 13 }),
                      h('span', null, p.title)
                    ),
                    p.summary ? h('span', { className: 'zwby-pageitem__summary' }, p.summary) : null,
                    p.tags.length ? h('span', { className: 'zwby-pageitem__tags' }, p.tags.slice(0, 4).map(function (t, ti) {
                      return h('span', { key: ti, className: 'zwby-pageitem__tag' }, '#' + t);
                    })) : null,
                    h('span', { className: 'zwby-pageitem__meta' },
                      h('span', null, p.categoryLabel),
                      h('span', { 'aria-hidden': 'true' }, '·'),
                      h('span', null, p.sourceCount + ' 个来源'),
                      h('span', { 'aria-hidden': 'true' }, '·'),
                      h('span', null, relativeTime(p.updatedAt))
                    )
                  );
                })
              )
              : pages.length
                ? h('div', { className: 'zwby-hint', style: { padding: '18px 6px', textAlign: 'center' } }, q ? '没有匹配「' + pageQuery.trim() + '」的页面。' : '这个分类下还没有页面。')
                : null
      );

      /* ---- 右侧：编辑器 ---- */
      var editorNode = null;
      if (draft && (editing || creating)) {
        var catChoices = wikiCategoryChoices(pages, draft.category);
        editorNode = h('div', { className: 'zwby-reader' },
          h('div', { className: 'zwby-editor__bar' },
            h(Icon, { name: creating ? 'plus' : 'edit', size: 13 }),
            h('span', null, creating ? '新建页面 · 保存后直接写入正式 Wiki' : '编辑页面 · 保存时旧版本会留档'),
            h('span', { className: 'zwby-spacer' }),
            creating ? h('span', null, 'slug 将由系统根据标题生成') : h('span', { className: 'zwby-mono' }, selectedSlug)
          ),
          h('div', { className: 'zwby-editor' },
            h('label', { className: 'zwby-field' },
              h('span', { className: 'zwby-label' }, '标题', h('span', { className: 'zwby-req' }, '*')),
              h('input', {
                type: 'text', className: 'zwby-input', value: draft.title, maxLength: 160,
                placeholder: '用一句话概括这页知识', 'aria-label': '页面标题',
                'data-autofocus': creating ? 'true' : undefined,
                onChange: function (ev) { patchDraft('title', ev.target.value); }
              })
            ),
            h('div', { className: 'zwby-form-row' },
              h('label', { className: 'zwby-field' },
                h('span', { className: 'zwby-label' }, '分类'),
                h('select', {
                  className: 'zwby-select', value: draft.category || 'topics', 'aria-label': '页面分类',
                  onChange: function (ev) { patchDraft('category', ev.target.value); }
                }, catChoices.map(function (c) { return h('option', { key: c.id, value: c.id }, c.label); }))
              ),
              h('label', { className: 'zwby-field' },
                h('span', { className: 'zwby-label' }, '标签', h('small', null, '用逗号分隔')),
                h('input', {
                  type: 'text', className: 'zwby-input', value: draft.tags,
                  placeholder: '例如：项目复盘, 部署', 'aria-label': '页面标签',
                  onChange: function (ev) { patchDraft('tags', ev.target.value); }
                })
              )
            ),
            h('label', { className: 'zwby-field' },
              h('span', { className: 'zwby-label' }, '摘要', h('small', null, '在列表中展示，留空则由系统生成')),
              h('textarea', {
                className: 'zwby-textarea', rows: 2, value: draft.summary, maxLength: 400,
                placeholder: '一两句话说明这页讲了什么', 'aria-label': '页面摘要',
                onChange: function (ev) { patchDraft('summary', ev.target.value); }
              })
            ),
            h('label', { className: 'zwby-field' },
              h('span', { className: 'zwby-label' }, '正文（Markdown）', h('small', null, '保留 [1] 这样的引用标记，它们会对应到文末来源')),
              h('textarea', {
                className: 'zwby-textarea zwby-textarea--editor', value: draft.content,
                spellCheck: false, 'aria-label': '页面正文 Markdown',
                placeholder: '## 小节标题\n\n正文段落……[1]',
                onChange: function (ev) { patchDraft('content', ev.target.value); }
              })
            ),
            saveError ? h(Banner, { tone: 'danger', title: '保存失败' }, h('div', null, errText(saveError))) : null,
            h('div', { className: 'zwby-savebar' },
              h('span', { className: 'zwby-savebar__hint' }, creating ? '创建后可随时编辑；历史版本会保留。' : '保存会生成新版本；旧版本可在「历史版本」中查看。'),
              h('button', { type: 'button', className: 'zwby-btn zwby-btn--ghost', onClick: cancelEditor, disabled: saving }, '取消'),
              h('button', {
                type: 'button', className: 'zwby-btn zwby-btn--primary', onClick: handleSave,
                disabled: saving || !str(draft.title).trim()
              }, saving ? h(Spinner) : h(Icon, { name: 'check', size: 15 }), saving ? '正在保存…' : (creating ? '创建页面' : '保存修改'))
            )
          )
        );
      }

      /* ---- 右侧：阅读 ---- */
      var readerNode = null;
      if (!editorNode) {
        if (!pages.length && !loading) {
          readerNode = h('div', { className: 'zwby-reader' },
            h(EmptyState, {
              icon: 'book',
              title: 'Wiki 还是空白',
              text: '让 AI 把已索引的资料编译成带引用的知识页，或者亲自写下第一页。每一条结论都能回到原文所在行。',
              actions: h(Fragment, null,
                h('button', { type: 'button', className: 'zwby-btn zwby-btn--primary', onClick: startCreate }, h(Icon, { name: 'plus', size: 15 }), '新建第一页'),
                h('button', { type: 'button', className: 'zwby-btn zwby-btn--outline', onClick: function () { if (props.onNavigate) props.onNavigate('ai'); } }, h(Icon, { name: 'sparkles', size: 15 }), '去 AI 加工编译')
              )
            })
          );
        } else if (detailLoading && !detail) {
          readerNode = h('div', { className: 'zwby-reader zwby-reader__loading', 'aria-busy': 'true' },
            h('div', { className: 'zwby-skel zwby-skel--title', style: { width: '52%', height: '28px', marginBottom: '14px' } }),
            h('div', { className: 'zwby-skel zwby-skel--line', style: { width: '38%' } }),
            h('div', { className: 'zwby-skel zwby-skel--line', style: { width: '92%', marginTop: '18px' } }),
            h('div', { className: 'zwby-skel zwby-skel--line', style: { width: '84%' } }),
            h('div', { className: 'zwby-skel zwby-skel--line', style: { width: '88%' } }),
            h('div', { className: 'zwby-skel zwby-skel--line', style: { width: '60%' } })
          );
        } else if (detailError) {
          readerNode = h('div', { className: 'zwby-reader' },
            h(Banner, {
              tone: 'danger', title: '页面详情加载失败',
              actions: h('button', { type: 'button', className: 'zwby-btn zwby-btn--outline zwby-btn--sm', onClick: function () { setDetailTick(function (t) { return t + 1; }); } }, '重试')
            }, h('div', null, errText(detailError)))
          );
        } else if (detail) {
          var cites = detail.citations.map(wikiCitationOf);
          readerNode = h('article', { className: 'zwby-reader', 'aria-label': 'Wiki 页面：' + detail.title },
            h('div', { className: 'zwby-reader__top' },
              h(Badge, { tone: 'brand', icon: 'book' }, detail.categoryLabel),
              detail.tags.slice(0, 1).map(function (t, i) { return h(Badge, { key: 't' + i, tone: 'neutral', icon: 'tag' }, t); }),
              h('span', { className: 'zwby-spacer' }),
              detailLoading ? h('span', { className: 'zwby-caption zwby-row' }, h(Spinner), '更新中…') : null,
              h('button', { type: 'button', className: 'zwby-btn zwby-btn--ghost zwby-btn--sm', title: '查看这页的历史快照（只读）', onClick: openHistory, disabled: saving }, h(Icon, { name: 'history', size: 13 }), '历史版本'),
              h('button', { type: 'button', className: 'zwby-btn zwby-btn--outline zwby-btn--sm', onClick: startEdit, disabled: saving }, h(Icon, { name: 'edit', size: 13 }), '编辑'),
              h('button', { type: 'button', className: 'zwby-btn zwby-btn--ghost zwby-btn--sm zwby-btn--dangerhint', title: '从正式 Wiki 中删除这页（历史快照会保留）', onClick: function () { setConfirmDelete(true); }, disabled: saving }, h(Icon, { name: 'trash', size: 13 }), '删除'),
              h('button', { type: 'button', className: 'zwby-btn zwby-btn--primary zwby-btn--sm', onClick: startCreate, disabled: saving }, h(Icon, { name: 'plus', size: 14 }), '新建页面')
            ),
            h('h2', { className: 'zwby-reader__title' }, detail.title),
            h('div', { className: 'zwby-reader__meta' },
              h('span', { className: 'zwby-row', title: detail.updatedAt || undefined }, h(Icon, { name: 'clock', size: 13 }), '更新于 ' + (detail.updatedAt ? relativeTime(detail.updatedAt) : '刚刚')),
              h('span', null, '版本 v' + detail.version),
              h('span', null, detail.sourceCount + ' 个来源'),
              h('span', null, fmtNumber(detail.content.replace(/\s+/g, '').length) + ' 字'),
              detail.tags.length ? h('span', { className: 'zwby-tags' }, detail.tags.map(function (t, ti) {
                return h('span', { key: ti, className: 'zwby-tag' }, '#' + t);
              })) : null
            ),
            h('div', { className: 'zwby-reader__divider' }),
            detail.summary ? h('p', { className: 'zwby-lead' }, detail.summary) : null,
            h('div', { className: 'zwby-reader__body' },
              h(Markdown, { content: detail.content, onCite: handleCiteRef })
            ),
            cites.length ? h('div', { className: 'zwby-citations' },
              h('div', { className: 'zwby-citations__title' }, h(Icon, { name: 'quote', size: 14 }), '引用来源', h('span', { className: 'zwby-muted', style: { fontWeight: 400, letterSpacing: 0 } }, '（点击可查看原文并定位到引用行）')),
              h('div', { className: 'zwby-cites' }, cites.map(function (c, ci) {
                return h('button', {
                  key: ci, type: 'button', className: 'zwby-cite', title: '查看原文',
                  onClick: function () { openCitation(c); }
                },
                  h('span', { className: 'zwby-cite__ref' }, '[' + (c.ref || ci + 1) + ']'),
                  h('div', { className: 'zwby-cite__body' },
                    h('div', { className: 'zwby-cite__path' },
                      h(Icon, { name: 'fileText', size: 13 }),
                      h('span', null, shortPath(c.path || '来源路径已不可用', 78))
                    ),
                    (c.startLine || c.endLine) ? h('div', { className: 'zwby-cite__lines' }, '第 ' + (c.startLine || '?') + '–' + (c.endLine || c.startLine || '?') + ' 行') : null,
                    c.quote ? h('div', { className: 'zwby-cite__quote' }, '“' + c.quote + '”') : null
                  ),
                  h(Icon, { name: 'chevronRight', size: 14, className: 'zwby-cite__open' })
                );
              }))
            ) : null,
            h('div', { className: 'zwby-reader__foot' },
              h('span', { className: 'zwby-caption zwby-row' }, h(Icon, { name: 'info', size: 13 }), 'AI 整理的内容仅供参考，引用处可回到原文核对；原文不会被修改。'),
              h('button', { type: 'button', className: 'zwby-btn zwby-btn--ghost zwby-btn--sm', onClick: startEdit }, h(Icon, { name: 'edit', size: 13 }), '编辑这页')
            )
          );
        } else if (!loading && !error) {
          readerNode = h('div', { className: 'zwby-reader' },
            h(EmptyState, {
              compact: true, icon: 'book',
              title: listed.length ? '从左侧选择一页开始阅读' : '没有符合条件的页面',
              text: listed.length ? '或者新建一页，把已经确认的知识写下来。' : '可以清除筛选条件，或者新建一页。',
              actions: h('button', { type: 'button', className: 'zwby-btn zwby-btn--primary', onClick: startCreate }, h(Icon, { name: 'plus', size: 15 }), '新建页面')
            })
          );
        }
      }

      /* ---- 历史版本弹窗（只读快照） ---- */
      var historyNode = null;
      if (historyOpen) {
        var picked = null;
        for (var hi = 0; hi < historyList.length; hi++) if (historyList[hi].file === historyPick) { picked = historyList[hi]; break; }
        if (!picked && historyList.length) picked = historyList[0];
        var historyBody = null;
        if (historyLoading) {
          historyBody = h('div', { className: 'zwby-stack', style: { padding: '8px 2px' } },
            h('div', { className: 'zwby-row' }, h(Spinner), h('span', { className: 'zwby-muted' }, '正在读取历史快照…')),
            h('div', { className: 'zwby-skel zwby-skel--line', style: { width: '70%' } }),
            h('div', { className: 'zwby-skel zwby-skel--line', style: { width: '92%' } })
          );
        } else if (historyError) {
          historyBody = h(Banner, { tone: 'danger', title: '历史版本加载失败',
            actions: h('button', { type: 'button', className: 'zwby-btn zwby-btn--outline zwby-btn--sm', onClick: openHistory }, '重试') }, h('div', null, errText(historyError)));
        } else if (!historyList.length) {
          historyBody = h(EmptyState, { compact: true, icon: 'history', title: '还没有历史快照', text: '每次新建或保存页面时，系统都会在知识库的 history/ 目录保留一份快照。' });
        } else {
          historyBody = h('div', { className: 'zwby-row', style: { alignItems: 'stretch', gap: '14px' } },
            h('div', { className: 'zwby-history', style: { width: '230px', flex: '0 0 230px', maxHeight: '420px', overflowY: 'auto', padding: '4px 6px', borderRight: '1px solid rgba(127,127,127,.2)' } },
              historyList.map(function (it, ii) {
                var cur = it.version && detail && it.version === detail.version;
                var isPick = picked && picked.file === it.file;
                return h('button', { key: it.file || ii, type: 'button', className: 'zwby-history__item' + (isPick ? ' is-current' : ''), 'aria-pressed': isPick ? 'true' : 'false', onClick: function () { setHistoryPick(it.file); } },
                  h(Icon, { name: isPick ? 'check' : 'history', size: 13 }),
                  h('span', { className: 'zwby-history__body' },
                    h('span', { className: 'zwby-history__title' }, h('span', null, 'v' + (it.version || '?') + (cur ? ' · 当前版本' : '')), it.title ? h('span', { className: 'zwby-muted' }, ' · ' + it.title) : null),
                    h('span', { className: 'zwby-history__meta' }, (it.at ? fmtDateTime(it.at) : '') + (it.bytes ? ' · ' + fmtNumber(it.bytes) + ' 字节' : ''))
                  )
                );
              })
            ),
            h('div', { style: { flex: '1 1 auto', minWidth: 0, maxHeight: '420px', overflowY: 'auto', paddingRight: '4px' } },
              picked ? h(Fragment, null,
                h('div', { className: 'zwby-row', style: { flexWrap: 'wrap', gap: '6px', marginBottom: '8px' } },
                  h(Badge, { tone: 'brand' }, '版本 v' + (picked.version || '?')),
                  detail && picked.version === detail.version ? h(Badge, { tone: 'neutral' }, '当前版本') : null,
                  picked.tags.slice(0, 4).map(function (t, ti) { return h('span', { key: 'ht' + ti, className: 'zwby-tag' }, '#' + t); })
                ),
                picked.summary ? h('p', { className: 'zwby-lead' }, picked.summary) : null,
                h('div', { className: 'zwby-reader__body', style: { padding: 0 } }, h(Markdown, { content: picked.content, onCite: function () {} })),
                h('div', { className: 'zwby-hint', style: { marginTop: '12px' } }, '历史快照为只读。如需恢复旧版内容，可复制上面的正文到编辑器中保存；保存时会生成新的版本并继续保留这份快照。')
              ) : null
            )
          );
        }
        historyNode = h(Modal, {
          title: '历史版本', subtitle: detail ? '《' + detail.title + '》的本地历史快照' : '', icon: 'history', size: 'lg',
          onClose: function () { setHistoryOpen(false); },
          footer: h(Fragment, null,
            h('span', { className: 'zwby-modal-foot__hint' }, h(Icon, { name: 'info', size: 13 }), '快照保存在知识库 history/ 目录，可脱离 DSH 直接阅读'),
            h('button', { type: 'button', className: 'zwby-btn zwby-btn--outline', onClick: function () { setHistoryOpen(false); } }, '关闭')
          )
        }, historyBody);
      }

      /* ---- 删除页面二次确认 ---- */
      var deleteNode = confirmDelete && detail ? h(ConfirmDialog, {
        title: '删除页面', icon: 'trash', tone: 'danger', confirmLabel: '删除页面', cancelLabel: '保留',
        onCancel: function () { setConfirmDelete(false); },
        onConfirm: deletePage
      },
        h('div', null,
          h('div', { style: { marginBottom: '8px' } }, '将从正式 Wiki 中删除页面：'),
          h('div', { className: 'zwby-mono zwby-break', style: { color: 'var(--zwby-text)', background: 'var(--zwby-bg-soft)', border: '1px solid var(--zwby-border)', borderRadius: '8px', padding: '8px 10px', marginBottom: '10px' } }, '《' + detail.title + '》'),
          detail.filePath ? h('div', { style: { marginBottom: '8px' } }, '页面文件 ', h('span', { className: 'zwby-mono' }, detail.filePath), ' 以及它的全文索引会被移除，指向它的链接与引用将失效。') : h('div', { style: { marginBottom: '8px' } }, '页面文件以及它的全文索引会被移除，指向它的链接与引用将失效。'),
          h('div', null, h('b', {}, '历史快照仍会保留'), '在知识库 history/ 目录中（可手动找回）；', h('b', {}, '原始来源文件不会被修改'), '。')
        )
      ) : null;

      return h(Fragment, null,
        h('div', { className: 'zwby-view' },
          h('div', { className: 'zwby-view-head' },
            h('div', null,
              h('h1', { className: 'zwby-view-title' }, '知识 Wiki'),
              h('p', { className: 'zwby-view-sub' }, '把散落在资料里的知识整理成可读、可引用、可修订的页面。正文中的 [1] 是引用标记，点击即可回到原文所在行。')
            ),
            h('div', { className: 'zwby-view-actions' },
              h('button', { type: 'button', className: 'zwby-btn zwby-btn--outline', onClick: function () { setTick(function (t) { return t + 1; }); }, disabled: loading }, loading ? h(Spinner) : h(Icon, { name: 'refresh', size: 15 }), '刷新页面'),
              h('button', { type: 'button', className: 'zwby-btn zwby-btn--primary', onClick: startCreate }, h(Icon, { name: 'plus', size: 15 }), '新建页面')
            )
          ),
          h('div', { className: 'zwby-wiki' }, sideNode, editorNode || readerNode)
        ),
        fileModal ? h(FileModal, {
          kbId: kbId, fileId: fileModal.fileId, quote: fileModal.quote,
          pathFallback: fileModal.pathFallback, lineStart: fileModal.lineStart, lineEnd: fileModal.lineEnd,
          onClose: function () { setFileModal(null); }
        }) : null,
        historyNode
        , deleteNode
      );
    }

    /* =====================================================================
     * 全局搜索
     * ===================================================================== */

    function normalizeSearchItem(it, group) {
      var x = asObject(it);
      var hits = asArray(x.hits).map(function (hh) {
        var y = asObject(hh);
        return { line: firstNum(y.line, 0), excerpt: str(y.excerpt || '') };
      }).filter(function (hh) { return !!(hh.excerpt || hh.line); });
      var item = {
        group: group,
        id: str(x.id || ''),
        slug: str(x.slug || (group === 'wiki' ? x.id : '') || ''),
        title: str(x.title || x.name || x.path || ''),
        category: str(x.category || ''),
        categoryLabel: str(x.categoryLabel || CATEGORY_LABEL[x.category] || ''),
        path: str(x.path || ''),
        name: str(x.name || ''),
        ext: str(x.ext || ''),
        kind: str(x.kind || ''),
        status: str(x.status || ''),
        line: firstNum(x.line, 0),
        excerpt: str(x.excerpt || ''),
        score: firstNum(x.score, 0),
        hits: hits
      };
      if (!item.hits.length && (item.excerpt || item.line)) {
        item.hits = [{ line: item.line, excerpt: item.excerpt || (item.line ? '第 ' + item.line + ' 行命中' : '') }];
      }
      return item;
    }

    function normalizeSearch(raw) {
      var d = asObject(raw);
      var g = asObject(d.groups);
      return {
        wiki: asArray(g.wiki).map(function (x) { return normalizeSearchItem(x, 'wiki'); }),
        files: asArray(g.files).map(function (x) { return normalizeSearchItem(x, 'files'); }),
        drafts: asArray(g.drafts).map(function (x) { return normalizeSearchItem(x, 'drafts'); }),
        total: firstNum(d.total, 0),
        tookMs: firstNum(d.tookMs, 0)
      };
    }

    function SearchView(props) {
      var kbId = props.kbId;
      var toast = props.toast;
      var version = props.version;
      var initialQuery = str(props.initialQuery || '').trim();
      var aliveRef = useIsMountedRef();
      var inputRef = useRef(null);
      var runSeq = useRef(0);
      var immediateRef = useRef(!!initialQuery);
      var seqInitRef = useRef(props.searchSeq);

      var [query, setQuery] = useState(initialQuery);
      var [searched, setSearched] = useState('');
      var [data, setData] = useState(null);
      var [loading, setLoading] = useState(false);
      var [error, setError] = useState(null);
      var [scope, setScope] = useState('all');
      var [tick, setTick] = useState(0);
      var [fileModal, setFileModal] = useState(null);

      useEffect(function () {
        if (inputRef.current) {
          try { inputRef.current.focus(); } catch (e) {}
        }
      }, []);

      /* 顶部搜索框提交或带词跳转时，同步输入并立即搜索 */
      useEffect(function () {
        if (seqInitRef.current === props.searchSeq) return;
        seqInitRef.current = props.searchSeq;
        var q = str(props.initialQuery || '').trim();
        setQuery(q);
        setScope('all');
        if (q) {
          immediateRef.current = true;
          setTick(function (t) { return t + 1; });
        } else {
          setData(null);
          setSearched('');
          setError(null);
        }
      }, [props.searchSeq]);

      /* 输入防抖搜索（约 420ms）；回车/按钮立即触发 */
      useEffect(function () {
        var q = query.trim();
        if (!q) {
          runSeq.current += 1;
          setData(null);
          setSearched('');
          setError(null);
          setLoading(false);
          return undefined;
        }
        var alive = true;
        var ctrl = new AbortController();
        var seq = ++runSeq.current;
        var delay = immediateRef.current ? 0 : 420;
        immediateRef.current = false;
        setLoading(true);
        setError(null);
        var tmr = setTimeout(function () {
          api.search(kbId, q, 30, ctrl.signal).then(function (res) {
            if (!alive || seq !== runSeq.current || !aliveRef.current) return;
            setData(normalizeSearch(res));
            setSearched(q);
            setLoading(false);
          }).catch(function (e) {
            if (!alive || isAbortError(e) || seq !== runSeq.current || !aliveRef.current) return;
            setError(e);
            setData(null);
            setSearched(q);
            setLoading(false);
          });
        }, delay);
        return function () {
          alive = false;
          clearTimeout(tmr);
          ctrl.abort();
        };
      }, [query, kbId, version, tick]);

      function submitNow() {
        var q = query.trim();
        if (!q) {
          if (inputRef.current) { try { inputRef.current.focus(); } catch (e) {} }
          return;
        }
        immediateRef.current = true;
        setTick(function (t) { return t + 1; });
      }

      function clearAll() {
        setQuery('');
        setScope('all');
        if (inputRef.current) { try { inputRef.current.focus(); } catch (e) {} }
      }

      function openWiki(it) {
        if (props.onOpenWiki) props.onOpenWiki(it.slug || it.id);
        else if (toast) toast('info', '请从左侧进入「知识 Wiki」查看页面');
      }

      function openDraft(it) {
        if (props.onOpenDrafts) {
          props.onOpenDrafts({
            draftId: it.id,
            kind: it.kind || 'all',
            status: it.status === 'pending' || !it.status ? 'pending' : 'all'
          });
        } else if (toast) {
          toast('info', '请从左侧进入「待确认」查看草稿');
        }
      }

      function openFile(it, hit) {
        var line = hit && hit.line ? hit.line : (it.line || null);
        setFileModal({
          fileId: it.id,
          pathFallback: it.path || it.name || '',
          quote: hit && hit.excerpt ? hit.excerpt : '',
          lineStart: line,
          lineEnd: line
        });
      }

      var terms = buildTerms(searched || query);
      var groups = [
        { key: 'wiki', title: 'Wiki 页面', icon: 'book', hint: '点击进入阅读', items: data ? data.wiki : [] },
        { key: 'files', title: '文件原文', icon: 'fileText', hint: '点击命中行查看原文', items: data ? data.files : [] },
        { key: 'drafts', title: '待确认草稿', icon: 'inbox', hint: '点击查看草稿详情', items: data ? data.drafts : [] }
      ];
      var counts = { wiki: groups[0].items.length, files: groups[1].items.length, drafts: groups[2].items.length };
      var totalCount = counts.wiki + counts.files + counts.drafts;
      var scopes = [
        { id: 'all', label: '全部', icon: 'search', count: totalCount },
        { id: 'wiki', label: 'Wiki', icon: 'book', count: counts.wiki },
        { id: 'files', label: '文件', icon: 'fileText', count: counts.files },
        { id: 'drafts', label: '草稿', icon: 'inbox', count: counts.drafts }
      ];
      var visibleGroups = scope === 'all' ? groups : groups.filter(function (g) { return g.key === scope; });

      function renderHits(it) {
        return it.hits.map(function (hit, hi) {
          return h('div', { key: hi, className: 'zwby-hit' },
            h('span', { className: 'zwby-hit__line' }, hit.line ? '第 ' + hit.line + ' 行' : '摘录'),
            h('span', { className: 'zwby-hit__text' }, h(Highlight, { text: hit.excerpt || '（无摘录）', terms: terms }))
          );
        });
      }

      function renderGroup(group) {
        if (!group.items.length) return null;
        return h('section', { key: group.key, className: 'zwby-resultgroup', 'aria-label': group.title },
          h('div', { className: 'zwby-resultgroup__head' },
            h(Icon, { name: group.icon, size: 16, className: 'zwby-resultgroup__icon' }),
            h('h2', { className: 'zwby-resultgroup__title', style: { margin: 0 } }, group.title),
            h('span', { className: 'zwby-resultgroup__count' }, String(group.items.length)),
            h('span', { className: 'zwby-resultgroup__hint' }, group.hint)
          ),
          h('div', null, group.items.map(function (it, idx) {
            if (group.key === 'wiki') {
              return h('button', {
                key: 'w' + idx, type: 'button', className: 'zwby-result', title: '打开 Wiki 页面：' + it.title,
                onClick: function () { openWiki(it); }
              },
                h('div', { className: 'zwby-result__head' },
                  h('div', { className: 'zwby-result__title' },
                    h(Icon, { name: 'book', size: 14 }),
                    h(Highlight, { text: it.title || '未命名页面', terms: terms }),
                    it.categoryLabel ? h('span', { className: 'zwby-tag' }, it.categoryLabel) : null
                  ),
                  h(Icon, { name: 'arrowRight', size: 14, className: 'zwby-result__open' })
                ),
                it.hits.length ? h('div', { className: 'zwby-hits' }, renderHits(it)) : null,
                it.path ? h('div', { className: 'zwby-result__path' }, it.path) : null,
                h('div', { className: 'zwby-result__meta' }, h('span', null, 'Wiki 页面'), h('span', null, '点击进入阅读'))
              );
            }
            if (group.key === 'files') {
              return h('div', { key: 'f' + idx, className: 'zwby-result' },
                h('div', { className: 'zwby-result__head' },
                  h('div', { className: 'zwby-result__title' },
                    h(Icon, { name: 'fileText', size: 14 }),
                    h(Highlight, { text: it.name || baseName(it.path) || '未命名文件', terms: terms }),
                    it.ext ? h('span', { className: 'zwby-tag' }, str(it.ext).replace(/^\./, '').toUpperCase()) : null
                  ),
                  h('button', {
                    type: 'button', className: 'zwby-btn zwby-btn--ghost zwby-btn--sm', style: { marginLeft: 'auto', flex: 'none' },
                    onClick: function () { openFile(it, null); }, title: '查看原文全文'
                  }, h(Icon, { name: 'eye', size: 13 }), '查看原文')
                ),
                it.hits.length
                  ? h('div', { className: 'zwby-hits' }, it.hits.map(function (hit, hi) {
                    return h('button', {
                      key: hi, type: 'button', className: 'zwby-hit',
                      onClick: function () { openFile(it, hit); }, title: '查看原文并定位到第 ' + (hit.line || '?') + ' 行'
                    },
                      h('span', { className: 'zwby-hit__line' }, hit.line ? '第 ' + hit.line + ' 行' : '摘录'),
                      h('span', { className: 'zwby-hit__text' }, h(Highlight, { text: hit.excerpt || '（无摘录）', terms: terms })),
                      h(Icon, { name: 'arrowRight', size: 12, className: 'zwby-hit__go' })
                    );
                  }))
                  : null,
                it.path ? h('div', { className: 'zwby-result__path' }, it.path) : null,
                h('div', { className: 'zwby-result__meta' }, h('span', null, '文件原文'), hitMetaText(it))
              );
            }
            /* drafts */
            var km = KIND_META[it.kind] || KIND_META.new;
            return h('button', {
              key: 'd' + idx, type: 'button', className: 'zwby-result', title: '查看草稿：' + (it.title || ''),
              onClick: function () { openDraft(it); }
            },
              h('div', { className: 'zwby-result__head' },
                h('div', { className: 'zwby-result__title' },
                  h(Icon, { name: 'inbox', size: 14 }),
                  h(Highlight, { text: it.title || '未命名草稿', terms: terms }),
                  h(Badge, { tone: km.tone, icon: km.icon }, km.label),
                  it.status === 'approved' ? h(Badge, { tone: 'success' }, '已采纳') : (it.status === 'rejected' ? h(Badge, { tone: 'neutral' }, '已忽略') : null)
                ),
                h(Icon, { name: 'arrowRight', size: 14, className: 'zwby-result__open' })
              ),
              it.hits.length ? h('div', { className: 'zwby-hits' }, renderHits(it)) : null,
              h('div', { className: 'zwby-result__meta' }, h('span', null, '草稿'), h('span', null, '点击查看详情'))
            );
          }))
        );
      }

      function hitMetaText(it) {
        return h('span', null, it.hits.length ? (it.hits.length > 1 ? '命中 ' + it.hits.length + ' 处' : '命中 1 处') : '');
      }

      var content = null;
      if (loading) {
        content = h('div', { className: 'zwby-stack', 'aria-busy': 'true', 'aria-label': '正在搜索' },
          [0, 1, 2].map(function (i) {
            return h('div', { key: i, className: 'zwby-card zwby-card--pad' },
              h('div', { className: 'zwby-skel zwby-skel--title', style: { width: '36%', marginBottom: '10px' } }),
              h('div', { className: 'zwby-skel zwby-skel--line', style: { width: '88%' } }),
              h('div', { className: 'zwby-skel zwby-skel--line', style: { width: '64%' } })
            );
          })
        );
      } else if (error) {
        content = h(Banner, {
          tone: 'danger', title: '搜索失败',
          actions: h('button', { type: 'button', className: 'zwby-btn zwby-btn--outline zwby-btn--sm', onClick: submitNow }, h(Icon, { name: 'refresh', size: 13 }), '重试')
        }, h('div', null, errText(error)));
      } else if (!searched) {
        content = h('div', { className: 'zwby-card zwby-card--pad' },
          h(EmptyState, {
            icon: 'search',
            title: '搜索整个知识库',
            text: '输入关键词，同时搜索 Wiki 页面、已索引的文件原文与待确认草稿。支持中文与英文；多个关键词用空格分隔，会同时匹配。',
            actions: query.trim() ? h('button', { type: 'button', className: 'zwby-btn zwby-btn--primary', onClick: submitNow }, h(Icon, { name: 'search', size: 15 }), '搜索「' + query.trim() + '」') : null
          })
        );
      } else if (!data || !totalCount) {
        content = h('div', { className: 'zwby-card zwby-card--pad zwby-search-empty' },
          h(EmptyState, {
            icon: 'search',
            title: '没有找到相关内容',
            text: '没有找到与「' + searched + '」相关的 Wiki、文件或草稿。可以换个关键词、减少关键词数量，或先添加来源并建立索引。',
            actions: h(Fragment, null,
              h('button', { type: 'button', className: 'zwby-btn zwby-btn--primary', onClick: clearAll }, h(Icon, { name: 'edit', size: 14 }), '换个关键词'),
              h('button', { type: 'button', className: 'zwby-btn zwby-btn--outline', onClick: function () { if (props.onNavigate) props.onNavigate('sources'); } }, h(Icon, { name: 'folderPlus', size: 15 }), '去添加来源')
            )
          })
        );
      } else {
        var anyVisible = visibleGroups.some(function (g) { return g.items.length > 0; });
        content = h(Fragment, null,
          h('div', { className: 'zwby-searchmeta' },
            h('div', { className: 'zwby-searchmeta__left', role: 'tablist', 'aria-label': '搜索范围' },
              scopes.map(function (sc) {
                return h('button', {
                  key: sc.id, type: 'button', role: 'tab', 'aria-selected': scope === sc.id ? 'true' : 'false',
                  className: 'zwby-tab' + (scope === sc.id ? ' is-active' : ''),
                  onClick: function () { setScope(sc.id); }
                }, h(Icon, { name: sc.icon, size: 13 }), sc.label, h('span', { className: 'zwby-tab__count' }, String(sc.count)));
              })
            ),
            h('div', { className: 'zwby-searchmeta__right' },
              '找到 ', h('b', { className: 'zwby-num' }, String(totalCount)), ' 条结果',
              data.tookMs ? ' · 用时 ' + data.tookMs + ' ms' : '',
              loading ? ' · 更新中…' : ''
            )
          ),
          anyVisible
            ? h('div', { className: 'zwby-resultgroups', style: loading ? { opacity: 0.65, transition: 'opacity .15s ease' } : undefined }, visibleGroups.map(renderGroup))
            : h('div', { className: 'zwby-card zwby-card--pad' },
              h(EmptyState, {
                compact: true, icon: 'search', title: '这个范围里没有结果',
                text: '当前只在「' + (scopes.filter(function (s) { return s.id === scope; })[0] || {}).label + '」中搜索。切换回「全部」可以看到其它分组的结果。',
                actions: h('button', { type: 'button', className: 'zwby-btn zwby-btn--outline', onClick: function () { setScope('all'); } }, '查看全部结果')
              })
            )
        );
      }

      return h(Fragment, null,
        h('div', { className: 'zwby-view' },
          h('div', { className: 'zwby-view-head' },
            h('div', null,
              h('h1', { className: 'zwby-view-title' }, '全局搜索'),
              h('p', { className: 'zwby-view-sub' }, '一次搜索 Wiki 页面、文件原文与待确认草稿。结果里的关键词会高亮显示；文件命中可直接回到原文所在行。')
            )
          ),
          h('form', {
            className: 'zwby-searchbox', role: 'search',
            onSubmit: function (ev) { ev.preventDefault(); submitNow(); }
          },
            h('span', { className: 'zwby-searchbox__icon' }, h(Icon, { name: 'search', size: 18 })),
            h('input', {
              ref: inputRef, type: 'search', className: 'zwby-searchbox__input', value: query,
              placeholder: '搜索页面、原文与草稿…（回车搜索）', 'aria-label': '搜索关键词',
              autoComplete: 'off', spellCheck: false,
              onChange: function (ev) { setQuery(ev.target.value); }
            }),
            query ? h('button', {
              type: 'button', className: 'zwby-iconbtn zwby-iconbtn--sm zwby-searchbox__clear',
              'aria-label': '清空搜索', title: '清空', onClick: clearAll
            }, h(Icon, { name: 'x', size: 14 })) : null,
            h('button', { type: 'submit', className: 'zwby-btn zwby-btn--primary zwby-btn--sm', style: { flex: 'none' }, disabled: !query.trim() || loading },
              loading ? h(Spinner) : h(Icon, { name: 'search', size: 14 }), '搜索')
          ),
          h('div', { style: { marginTop: '14px' }, 'aria-live': 'polite' }, content)
        ),
        fileModal ? h(FileModal, {
          kbId: kbId, fileId: fileModal.fileId, quote: fileModal.quote,
          pathFallback: fileModal.pathFallback, lineStart: fileModal.lineStart, lineEnd: fileModal.lineEnd,
          onClose: function () { setFileModal(null); }
        }) : null
      );
    }

    /* ============================================================
     * 待确认（DraftsView）：草稿列表 + 详情编辑 / 采纳 / 忽略 / 重新打开
     * ============================================================ */
    function draftKindMeta(kind) {
      return KIND_META[kind] || { label: str(kind) || '草稿', tone: 'neutral', icon: 'fileText' };
    }

    function draftStatusMeta(status) {
      return DRAFT_STATUS_META[status] || { label: str(status) || '未知', tone: 'neutral' };
    }

    function draftDefaultCategory(detail) {
      if (!detail) return 'topics';
      if (detail.category) return detail.category;
      return detail.kind === 'note' ? 'notes' : 'topics';
    }

    function draftSummaryOf(raw) {
      var d = asObject(raw);
      var km = draftKindMeta(d.kind);
      var sm = draftStatusMeta(d.status || 'pending');
      var conf = null;
      if (typeof d.confidence === 'number' && isFinite(d.confidence)) conf = d.confidence;
      else if (d.confidence != null && d.confidence !== '' && isFinite(Number(d.confidence))) conf = Number(d.confidence);
      return {
        id: str(d.id || ''),
        kind: str(d.kind || 'new'),
        kindLabel: str(d.kindLabel || km.label),
        kindTone: km.tone,
        kindIcon: km.icon,
        title: str(d.title || '未命名草稿'),
        summary: str(d.summary || ''),
        excerpt: str(d.excerpt || d.summary || ''),
        status: str(d.status || 'pending'),
        statusLabel: str(d.statusLabel || sm.label),
        statusTone: sm.tone,
        origin: str(d.origin || ''),
        originLabel: str(d.originLabel || ORIGIN_LABEL[d.origin] || '人工记录'),
        category: str(d.category || ''),
        categoryLabel: str(d.categoryLabel || (d.category ? tagLabel(d.category) : '')),
        targetSlug: str(d.targetSlug || d.slug || ''),
        targetTitle: str(d.targetTitle || ''),
        slug: str(d.slug || ''),
        slugExists: !!d.slugExists,
        tags: normalizeTags(d.tags).map(function (t) { return str(t); }).filter(Boolean),
        sourceCount: firstNum(d.sourceCount, 0),
        confidence: conf,
        createdAt: str(d.createdAt || ''),
        updatedAt: str(d.updatedAt || ''),
        reviewedAt: str(d.reviewedAt || '')
      };
    }

    function draftDetailOf(raw, fallback) {
      var d = asObject(raw);
      var fb = asObject(fallback);
      var merged = {};
      Object.keys(fb).forEach(function (k) { merged[k] = fb[k]; });
      Object.keys(d).forEach(function (k) {
        if (d[k] !== undefined && d[k] !== null) merged[k] = d[k];
      });
      var out = draftSummaryOf(merged);
      out.content = str(merged.content != null ? merged.content : '');
      out.citations = asArray(merged.citations).map(wikiCitationOf);
      out.filePath = str(merged.filePath || '');
      out.version = firstNum(merged.version, 0);
      out.meta = asObject(merged.meta);
      if (!out.targetTitle) out.targetTitle = out.title;
      return out;
    }

    function draftStamp(d) {
      if (!d) return '';
      return [d.id, d.status, d.updatedAt, d.version, d.content ? d.content.length : 0].join('|');
    }

    function draftFormOf(detail) {
      return {
        _stamp: draftStamp(detail),
        _id: detail.id,
        title: str(detail.title || ''),
        category: detail.kind === 'update' ? str(detail.category || '') : draftDefaultCategory(detail),
        tags: asArray(detail.tags).join(', '),
        summary: str(detail.summary || ''),
        content: str(detail.content || '')
      };
    }

    function splitDraftTags(text) {
      var seen = {};
      var out = [];
      str(text).split(/[\uFF0C,、;；\n]+/).forEach(function (part) {
        var t = part.trim().replace(/^#+/, '');
        if (!t) return;
        if (seen[t]) return;
        seen[t] = true;
        out.push(t);
      });
      return out;
    }

    function draftConfidencePct(c) {
      if (c == null || !isFinite(Number(c))) return null;
      var n = Number(c);
      if (n <= 1) n = n * 100;
      return Math.max(0, Math.min(100, Math.round(n)));
    }

    function DraftsView(props) {
      var kbId = props.kbId;
      var toast = props.toast || function () {};
      var version = props.version || 0;
      var onChanged = props.onChanged || function () {};
      var onNavigate = props.onNavigate || function () {};
      var initial = props.initial || null;
      var initialSeq = props.initialSeq || 0;
      var mountedRef = useIsMountedRef();

      var _status = useState('pending');
      var statusMode = _status[0], setStatusMode = _status[1];
      var _kind = useState('all');
      var kind = _kind[0], setKind = _kind[1];
      var _all = useState([]);
      var allDrafts = _all[0], setAllDrafts = _all[1];
      var _counts = useState({ pending: 0, approved: 0, rejected: 0 });
      var counts = _counts[0], setCounts = _counts[1];
      var _listLoading = useState(true);
      var listLoading = _listLoading[0], setListLoading = _listLoading[1];
      var _listError = useState(null);
      var listError = _listError[0], setListError = _listError[1];
      var _sel = useState('');
      var selectedId = _sel[0], setSelectedId = _sel[1];
      var _detail = useState(null);
      var detail = _detail[0], setDetail = _detail[1];
      var _detailLoading = useState(false);
      var detailLoading = _detailLoading[0], setDetailLoading = _detailLoading[1];
      var _detailError = useState(null);
      var detailError = _detailError[0], setDetailError = _detailError[1];
      var _form = useState(null);
      var form = _form[0], setForm = _form[1];
      var _busy = useState(null);
      var busy = _busy[0], setBusy = _busy[1];
      var _actionError = useState(null);
      var actionError = _actionError[0], setActionError = _actionError[1];
      var _result = useState(null);
      var resultState = _result[0], setResultState = _result[1];
      var _confirmReject = useState(false);
      var confirmReject = _confirmReject[0], setConfirmReject = _confirmReject[1];
      var _modal = useState(null);
      var modal = _modal[0], setModal = _modal[1];
      var _listTick = useState(0);
      var listTick = _listTick[0], setListTick = _listTick[1];
      var _detailTick = useState(0);
      var detailTick = _detailTick[0], setDetailTick = _detailTick[1];

      /* 列表加载 */
      useEffect(function () {
        var alive = true;
        var ac = typeof AbortController !== 'undefined' ? new AbortController() : null;
        setListError(null);
        api.drafts(kbId, statusMode === 'pending' ? 'pending' : 'all', ac ? ac.signal : undefined).then(function (res) {
          if (!alive) return;
          var raw = asObject(res);
          var arr = asArray(raw.drafts || raw.items || raw.list).map(draftSummaryOf);
          setAllDrafts(arr);
          var c = asObject(raw.counts);
          if (Object.keys(c).length) {
            setCounts({
              pending: firstNum(c.pending, 0),
              approved: firstNum(c.approved, 0),
              rejected: firstNum(c.rejected, 0),
              new: firstNum(c['new'], 0),
              update: firstNum(c.update, 0),
              conflict: firstNum(c.conflict, 0),
              note: firstNum(c.note, 0)
            });
          } else if (statusMode !== 'pending') {
            var calc = { pending: 0, approved: 0, rejected: 0 };
            arr.forEach(function (d) { if (calc[d.status] != null) calc[d.status] += 1; });
            setCounts(calc);
          }
          setListLoading(false);
        }).catch(function (e) {
          if (!alive || isAbortError(e)) return;
          setListLoading(false);
          setListError(errText(e));
        });
        return function () { alive = false; try { ac && ac.abort(); } catch (e) {} };
      }, [kbId, statusMode, version, listTick]);

      /* 外部定位：从 AI 结果 / 搜索跳到某条草稿 */
      useEffect(function () {
        if (!initialSeq) return;
        var it = asObject(initial);
        setResultState(null);
        setActionError(null);
        setForm(null);
        if (it.draftId) {
          setStatusMode('all');
          setKind('all');
          setSelectedId(str(it.draftId));
        } else {
          setStatusMode('pending');
          if (it.kind) setKind(str(it.kind));
        }
      }, [initialSeq]);

      /* 计算筛选结果 */
      var statusFiltered = useMemo(function () {
        return allDrafts.filter(function (d) {
          if (statusMode === 'pending') return d.status === 'pending';
          if (statusMode === 'done') return d.status !== 'pending';
          return true;
        });
      }, [allDrafts, statusMode]);

      var kindCounts = useMemo(function () {
        var c = { all: statusFiltered.length };
        ['new', 'update', 'conflict', 'note'].forEach(function (k) { c[k] = 0; });
        statusFiltered.forEach(function (d) { if (c[d.kind] != null) c[d.kind] += 1; });
        return c;
      }, [statusFiltered]);

      var visible = useMemo(function () {
        return statusFiltered.filter(function (d) { return kind === 'all' || d.kind === kind; });
      }, [statusFiltered, kind]);

      var visibleKey = visible.map(function (d) { return d.id; }).join('|');

      /* 自动选择（仅列表状态变化时） */
      useEffect(function () {
        if (resultState) return;
        if (listLoading) return;
        if (!visible.length) {
          setSelectedId('');
          return;
        }
        var exists = false;
        for (var i = 0; i < visible.length; i++) { if (visible[i].id === selectedId) { exists = true; break; } }
        if (!exists) setSelectedId(visible[0].id);
        /* eslint-disable-next-line react-hooks/exhaustive-deps */
      }, [visibleKey, listLoading, resultState]);

      /* 详情加载 */
      useEffect(function () {
        if (!selectedId) { setDetail(null); setDetailError(null); setDetailLoading(false); return; }
        var alive = true;
        var ac = typeof AbortController !== 'undefined' ? new AbortController() : null;
        setDetailLoading(true);
        setDetailError(null);
        api.draft(kbId, selectedId, ac ? ac.signal : undefined).then(function (res) {
          if (!alive) return;
          var raw = asObject(res);
          var d = asObject(raw.draft) && (raw.draft.id || raw.draft.title || raw.draft.kind) ? raw.draft : (raw.id || raw.title ? raw : null);
          if (!d) throw new Error('草稿内容为空');
          setDetail(draftDetailOf(d));
          setDetailLoading(false);
        }).catch(function (e) {
          if (!alive || isAbortError(e)) return;
          setDetailLoading(false);
          setDetailError(errText(e));
        });
        return function () { alive = false; try { ac && ac.abort(); } catch (e) {} };
      }, [kbId, selectedId, version, detailTick]);

      /* 表单随详情同步：未保存的修改不会被详情刷新覆盖（版本戳相同时保留） */
      useEffect(function () {
        if (!detail) { setForm(null); return; }
        if (detail.status !== 'pending') { setForm(null); return; }
        var stamp = draftStamp(detail);
        setForm(function (prev) {
          if (prev && prev._id === detail.id && prev._stamp === stamp) return prev;
          return draftFormOf(detail);
        });
      }, [detail]);

      /* 当前详情被外部/列表刷新后：若详情已不是待处理，清掉表单 */
      var readOnly = !!resultState || (detail ? detail.status !== 'pending' : false);

      function isDirty() {
        if (!form || !detail) return false;
        var kindNow = detail.kind || 'new';
        if (str(form.title) !== str(detail.title || '')) return true;
        if (asArray(detail.tags).join('\u0001') !== splitDraftTags(form.tags).join('\u0001')) return true;
        if (str(form.summary) !== str(detail.summary || '')) return true;
        if (str(form.content) !== str(detail.content || '')) return true;
        if (kindNow !== 'conflict') {
          var baseCat = kindNow === 'update' ? str(detail.category || '') : draftDefaultCategory(detail);
          if (str(form.category || '') !== baseCat) return true;
        }
        return false;
      }

      function chooseDraft(id) {
        if (!id) return;
        setResultState(null);
        setActionError(null);
        setSelectedId(id);
      }

      function chooseStatus(mode) {
        if (statusMode === mode && !resultState) return;
        setResultState(null);
        setActionError(null);
        setStatusMode(mode);
      }

      function chooseKind(k) {
        if (kind === k && !resultState) return;
        setResultState(null);
        setActionError(null);
        setKind(k);
      }

      function patchField(key, value) {
        setForm(function (prev) {
          if (!prev) return prev;
          var next = Object.assign({}, prev);
          next[key] = value;
          return next;
        });
      }

      function openCitation(c) {
        if (!c) return;
        if (c.fileId) {
          setModal({ fileId: c.fileId, path: c.path, quote: c.quote, startLine: c.startLine, endLine: c.endLine });
        } else {
          setModal({ fileId: '', path: c.path || '（来源文件已删除）', quote: c.quote || '', startLine: c.startLine || 0, endLine: c.endLine || 0, snapshotOnly: true });
        }
      }

      function handleCiteRef(num) {
        if (!detail) return;
        var cites = detail.citations || [];
        var hit = null;
        for (var i = 0; i < cites.length; i++) {
          if (Number(cites[i].ref) === Number(num)) { hit = cites[i]; break; }
        }
        if (!hit && cites[num - 1]) hit = cites[num - 1];
        if (hit) openCitation(hit);
      }

      function goPage(slug) {
        if (!slug) return;
        onNavigate('wiki', { pageSlug: str(slug), seq: Date.now() });
      }

      function handleSave() {
        if (!form || !detail || busy) return;
        var title = str(form.title).trim();
        if (!title) { setActionError('标题不能为空'); return; }
        var payload = {
          title: title,
          tags: splitDraftTags(form.tags),
          summary: str(form.summary).trim(),
          content: form.content || ''
        };
        if (detail.kind !== 'conflict' && form.category) payload.category = form.category;
        setBusy('save');
        setActionError(null);
        (async function () {
          try {
            var res = await api.updateDraft(kbId, detail.id, payload);
            var raw = asObject(res);
            var candidate = asObject(raw.draft) && (raw.draft.id || raw.draft.title || raw.draft.kind) ? raw.draft : (raw.id ? raw : null);
            if (!mountedRef.current) return;
            var next = Object.assign({}, detail, {
              title: title,
              tags: payload.tags,
              summary: payload.summary,
              content: payload.content,
              category: payload.category != null ? payload.category : detail.category
            });
            if (candidate) next = Object.assign({}, next, candidate);
            var nd = draftDetailOf(next);
            setDetail(nd);
            setForm(draftFormOf(nd));
            setListTick(function (t) { return t + 1; });
            onChanged();
            toast('success', '草稿修改已保存');
          } catch (e) {
            if (!mountedRef.current) return;
            setActionError(errText(e));
          } finally {
            if (mountedRef.current) setBusy(null);
          }
        })();
      }

      function handleApprove() {
        if (!form || !detail || busy) return;
        var kindNow = detail.kind || 'new';
        var title = str(form.title).trim();
        if (!title) { setActionError('标题不能为空'); return; }
        if (kindNow !== 'conflict' && !str(form.content).trim()) { setActionError('正文不能为空，请先填写再采纳'); return; }
        var payload = {
          title: title,
          tags: splitDraftTags(form.tags),
          summary: str(form.summary).trim(),
          content: form.content || ''
        };
        if (kindNow !== 'conflict' && form.category) payload.category = form.category;
        var d = detail;
        var wasDirty = isDirty();
        setBusy('approve');
        setActionError(null);
        (async function () {
          try {
            if (wasDirty) {
              try {
                await api.updateDraft(kbId, d.id, payload);
              } catch (e) {
                if (mountedRef.current) {
                  setActionError('保存修改时出错：' + errText(e));
                  setBusy(null);
                }
                return;
              }
            }
            var res = await api.approveDraft(kbId, d.id, payload);
            if (!mountedRef.current) return;
            var raw = asObject(res);
            var rd = asObject(raw.draft);
            var pg = asObject(raw.page);
            var mode = str(raw.mode || raw.result || rd.mode || '');
            if (mode !== 'created' && mode !== 'updated' && mode !== 'acknowledged') {
              mode = kindNow === 'conflict' ? 'acknowledged' : (d.slugExists ? 'updated' : 'created');
            }
            var slug = str(pg.slug || rd.slug || rd.targetSlug || d.slug || d.targetSlug || '');
            var ptitle = str(pg.title || rd.title || title);
            var merged = Object.assign({}, d, {
              title: title,
              tags: payload.tags,
              summary: payload.summary,
              content: payload.content,
              status: 'approved',
              statusLabel: DRAFT_STATUS_META.approved.label
            });
            if (payload.category != null) merged.category = payload.category;
            if (rd.id || rd.title || rd.kind) merged = Object.assign(merged, rd);
            if (slug) { merged.slug = slug; if (!merged.targetSlug) merged.targetSlug = slug; }
            setDetail(draftDetailOf(merged, d));
            setForm(null);
            setResultState({ mode: mode, slug: slug, title: ptitle, draftId: d.id, kind: kindNow });
            setListTick(function (t) { return t + 1; });
            onChanged();
            if (mode === 'acknowledged') toast('success', '矛盾发现已确认，结论已归档');
            else if (mode === 'updated') toast('success', '已采纳更新，Wiki 页面已更新并保留旧版快照');
            else toast('success', '已采纳并写入 Wiki');
          } catch (e) {
            if (!mountedRef.current) return;
            setActionError(errText(e));
          } finally {
            if (mountedRef.current) setBusy(null);
          }
        })();
      }

      function handleReject() {
        if (!detail || busy) return Promise.reject(new Error('正在处理中'));
        setBusy('reject');
        setActionError(null);
        return api.rejectDraft(kbId, detail.id).then(function (res) {
          var raw = asObject(res);
          var rd = asObject(raw.draft);
          var merged = Object.assign({}, detail, { status: 'rejected', statusLabel: DRAFT_STATUS_META.rejected.label });
          if (rd.status || rd.id) merged = Object.assign(merged, rd);
          setDetail(draftDetailOf(merged, detail));
          setForm(null);
          setResultState({ mode: 'rejected', slug: '', title: detail.title, draftId: detail.id, kind: detail.kind });
          setListTick(function (t) { return t + 1; });
          onChanged();
          toast('info', '已忽略这条草稿，不会写入 Wiki');
          return res;
        }).catch(function (e) {
          throw e;
        }).then(function (v) {
          setBusy(null);
          return v;
        }, function (e) {
          setBusy(null);
          setActionError(errText(e));
          throw e;
        });
      }

      function handleReopen() {
        if (!detail || busy) return;
        setBusy('reopen');
        setActionError(null);
        api.reopenDraft(kbId, detail.id).then(function (res) {
          if (!mountedRef.current) return;
          var raw = asObject(res);
          var rd = asObject(raw.draft);
          var merged = Object.assign({}, detail, {
            status: 'pending',
            statusLabel: DRAFT_STATUS_META.pending.label,
            reviewedAt: ''
          });
          if (rd.status || rd.id) merged = Object.assign(merged, rd, { status: 'pending' });
          var nd = draftDetailOf(merged, detail);
          setResultState(null);
          setStatusMode('all');
          setKind('all');
          setDetail(nd);
          setForm(draftFormOf(nd));
          setListTick(function (t) { return t + 1; });
          onChanged();
          toast('success', '已重新打开为待确认，可以继续编辑');
        }).catch(function (e) {
          if (mountedRef.current) setActionError(errText(e));
        }).then(function () {
          if (mountedRef.current) setBusy(null);
        });
      }

      /* 列表面板 */
      var statusTabs = [
        { id: 'pending', label: '待处理', count: counts.pending },
        { id: 'done', label: '已处理', count: (counts.approved || 0) + (counts.rejected || 0) },
        { id: 'all', label: '全部', count: (counts.pending || 0) + (counts.approved || 0) + (counts.rejected || 0) }
      ];
      var kindTabs = [
        { id: 'all', label: '全部类型' },
        { id: 'new', label: '新知识' },
        { id: 'update', label: '更新建议' },
        { id: 'conflict', label: '矛盾发现' },
        { id: 'note', label: '对话笔记' }
      ];

      var listBody = null;
      if (listLoading && !allDrafts.length) {
        listBody = h('div', { className: 'zwby-skel-stack', 'aria-hidden': 'true' },
          [0, 1, 2].map(function (i) {
            return h('div', { key: i, className: 'zwby-skel zwby-skel--card', style: { height: '104px' } });
          })
        );
      } else if (listError && !allDrafts.length) {
        listBody = h(EmptyState, {
          compact: true, icon: 'alertCircle', title: '草稿列表暂时无法加载', text: listError,
          actions: h('button', { type: 'button', className: 'zwby-btn zwby-btn--outline zwby-btn--sm', onClick: function () { setListTick(function (t) { return t + 1; }); } }, h(Icon, { name: 'refresh', size: 13 }), '重试')
        });
      } else if (!visible.length) {
        var emptyTitle = '没有待确认的草稿';
        var emptyText = 'AI 编译 Wiki、发现关联或对话提炼产生的内容会先出现在这里，确认之后才会写入知识 Wiki。';
        var emptyActions = null;
        if (kind !== 'all' || statusMode === 'done') {
          emptyTitle = '当前筛选下没有草稿';
          emptyText = '可以切换状态或类型查看其他草稿。';
          emptyActions = h('button', { type: 'button', className: 'zwby-btn zwby-btn--outline zwby-btn--sm', onClick: function () { setStatusMode('pending'); setKind('all'); setResultState(null); } }, h(Icon, { name: 'list', size: 13 }), '查看全部待确认');
        } else if (statusMode === 'all' && !allDrafts.length) {
          emptyTitle = '还没有任何草稿';
          emptyText = '去「AI 加工」发起一次编译或摘要任务，生成的新知识会先以待确认草稿的形式出现。';
          emptyActions = h('button', { type: 'button', className: 'zwby-btn zwby-btn--primary zwby-btn--sm', onClick: function () { onNavigate('ai'); } }, h(Icon, { name: 'sparkles', size: 14 }), '去 AI 加工');
        } else if (statusMode === 'pending') {
          emptyActions = h('button', { type: 'button', className: 'zwby-btn zwby-btn--primary zwby-btn--sm', onClick: function () { onNavigate('ai'); } }, h(Icon, { name: 'sparkles', size: 14 }), '去 AI 加工');
        }
        listBody = h(EmptyState, { compact: true, icon: statusMode === 'pending' ? 'checkCircle' : 'inbox', title: emptyTitle, text: emptyText, actions: emptyActions });
      } else {
        listBody = h('div', { className: 'zwby-draftlist', role: 'list' },
          visible.map(function (d) {
            var pct = draftConfidencePct(d.confidence);
            return h('button', {
              key: d.id, type: 'button', role: 'listitem',
              className: 'zwby-draftcard' + (d.id === selectedId && !resultState ? ' is-active' : ''),
              'aria-current': d.id === selectedId && !resultState ? 'true' : undefined,
              onClick: function () { chooseDraft(d.id); }
            },
              h('div', { className: 'zwby-draftcard__top' },
                h(Badge, { tone: d.kindTone, icon: d.kindIcon }, d.kindLabel),
                d.status !== 'pending' ? h(Badge, { tone: d.statusTone }, d.statusLabel) : null,
                h('span', { className: 'zwby-draftcard__time' }, relativeTime(d.updatedAt || d.createdAt))
              ),
              h('div', { className: 'zwby-draftcard__title' }, d.title),
              d.excerpt ? h('div', { className: 'zwby-draftcard__excerpt' }, d.excerpt) : null,
              h('div', { className: 'zwby-draftcard__meta' },
                h('span', { className: 'zwby-row' }, h(Icon, { name: 'fileText', size: 12 }), d.sourceCount + ' 个来源'),
                d.targetTitle ? h('span', { className: 'zwby-ellipsis', style: { maxWidth: '150px' }, title: '目标：' + d.targetTitle }, h(Icon, { name: 'route', size: 12 }), ' ' + d.targetTitle) : null,
                pct != null ? h('span', { className: 'zwby-draftcard__conf', title: '置信度（仅供参考）' },
                  h('span', { className: 'zwby-confbar', 'aria-hidden': 'true' }, h('i', { style: { width: Math.max(4, pct) + '%' } })),
                  pct + '%'
                ) : null
              )
            );
          })
        );
      }

      /* 详情面板 */
      var detailNode = null;
      if (!selectedId) {
        detailNode = h('div', { className: 'zwby-card zwby-card--pad zwby-detail' },
          h(EmptyState, {
            icon: 'shield',
            title: allDrafts.length ? '从左侧选择一条草稿' : '待确认的草稿会出现在这里',
            text: '每一条草稿都保留了 AI 生成时的来源引用；确认、修改或忽略都在你的掌控之内。'
          })
        );
      } else if (detailLoading && !detail) {
        detailNode = h('div', { className: 'zwby-card zwby-card--pad zwby-detail', 'aria-busy': 'true' },
          h('div', { className: 'zwby-skel', style: { height: '30px', width: '55%', marginBottom: '14px' } }),
          h('div', { className: 'zwby-skel', style: { height: '14px', width: '80%', marginBottom: '8px' } }),
          h('div', { className: 'zwby-skel', style: { height: '14px', width: '62%', marginBottom: '8px' } }),
          h('div', { className: 'zwby-skel', style: { height: '220px', width: '100%', marginTop: '18px' } })
        );
      } else if (detailError && !detail) {
        detailNode = h('div', { className: 'zwby-card zwby-card--pad zwby-detail' },
          h(EmptyState, {
            compact: true, icon: 'alertCircle', title: '草稿详情加载失败', text: detailError,
            actions: h('button', { type: 'button', className: 'zwby-btn zwby-btn--outline zwby-btn--sm', onClick: function () { setDetailTick(function (t) { return t + 1; }); } }, h(Icon, { name: 'refresh', size: 13 }), '重试')
          })
        );
      } else if (!detail) {
        detailNode = null;
      } else if (readOnly) {
        /* ---- 只读态 ---- */
        var km = draftKindMeta(detail.kind);
        var sm = draftStatusMeta(resultState && resultState.mode === 'rejected' ? 'rejected' : (detail.status || 'approved'));
        var pageSlug = str((resultState && resultState.slug) || detail.slug || detail.targetSlug || '');
        var canOpenPage = detail.kind !== 'conflict' && !!pageSlug && (detail.status === 'approved' || (resultState && (resultState.mode === 'created' || resultState.mode === 'updated')));
        var banner2 = null;
        if (resultState && (resultState.mode === 'created' || resultState.mode === 'updated')) {
          banner2 = h(Banner, {
            tone: 'success', icon: 'checkCircle',
            title: resultState.mode === 'created' ? '已采纳并写入 Wiki' : '已采纳更新',
            actions: canOpenPage ? h('button', { type: 'button', className: 'zwby-btn zwby-btn--outline zwby-btn--sm', onClick: function () { goPage(pageSlug); } }, h(Icon, { name: 'book', size: 13 }), '查看页面') : null
          }, (resultState.mode === 'created'
            ? '《' + (resultState.title || detail.title) + '》已建立为新的 Wiki 页面'
            : '《' + (resultState.title || detail.title) + '》的更新已写入 Wiki，旧版本已保留快照') + '。你可以继续在「知识 Wiki」中阅读或编辑。');
        } else if (resultState && resultState.mode === 'acknowledged') {
          banner2 = h(Banner, { tone: 'success', icon: 'checkCircle', title: '已确认该矛盾发现' },
            '你的确认已记录并归档；这只是一条提醒，不会改写任何 Wiki 页面。');
        } else if (resultState && resultState.mode === 'rejected') {
          banner2 = h(Banner, { tone: 'neutral', icon: 'x', title: '已忽略这条草稿' },
            '它不会写入 Wiki。需要的话可以在「已处理」中重新打开。');
        } else if (detail.status === 'approved') {
          banner2 = h(Banner, {
            tone: 'success', icon: 'checkCircle', title: '该草稿已采纳',
            actions: canOpenPage ? h('button', { type: 'button', className: 'zwby-btn zwby-btn--outline zwby-btn--sm', onClick: function () { goPage(pageSlug); } }, h(Icon, { name: 'book', size: 13 }), '查看页面') : null
          }, '已处理草稿为只读；需要时可以先「重新打开」，再修改并再次采纳。');
        } else if (detail.status === 'rejected') {
          banner2 = h(Banner, { tone: 'neutral', icon: 'x', title: '该草稿已被忽略' },
            '它不会写入 Wiki。需要的话可以先「重新打开」，再修改并采纳。');
        }
        var cites2 = detail.citations || [];
        detailNode = h('div', { className: 'zwby-card zwby-card--pad zwby-detail' },
          banner2 ? h('div', { style: { marginBottom: '14px' } }, banner2) : null,
          h('div', { className: 'zwby-detail__head' },
            h('div', { className: 'zwby-row', style: { flexWrap: 'wrap', gap: '6px' } },
              h(Badge, { tone: km.tone, icon: km.icon }, detail.kindLabel),
              h(Badge, { tone: sm.tone }, detail.statusLabel),
              h(Badge, { tone: detail.origin === 'ai' ? 'info' : 'neutral', icon: detail.origin === 'ai' ? 'sparkles' : 'edit' }, detail.originLabel)
            ),
            h('div', { className: 'zwby-detail__meta' },
              detail.categoryLabel ? h('span', null, '分类：', h('b', {}, detail.categoryLabel)) : null,
              h('span', null, '创建于 ', h('b', {}, fmtDateTime(detail.createdAt))),
              detail.updatedAt ? h('span', null, '更新于 ', h('b', {}, fmtDateTime(detail.updatedAt))) : null,
              detail.sourceCount ? h('span', null, '引用来源 ', h('b', {}, detail.sourceCount + ' 处')) : null,
              detail.reviewedAt ? h('span', null, '处理于 ', h('b', {}, fmtDateTime(detail.reviewedAt))) : null
            )
          ),
          h('h2', { className: 'zwby-detail__title' }, detail.title),
          detail.tags.length ? h('div', { className: 'zwby-tags', style: { marginBottom: '12px' } }, detail.tags.map(function (t, ti) {
            return h('span', { key: ti, className: 'zwby-tag' }, '#' + t);
          })) : null,
          (detail.slugExists || detail.kind === 'update' || detail.targetTitle) && detail.kind !== 'conflict' ? h('div', { className: 'zwby-detail__target' },
            h(Icon, { name: 'route', size: 14 }),
            h('div', null,
              detail.kind === 'update'
                ? h(Fragment, null, '更新目标：', h('b', {}, detail.targetTitle || detail.targetSlug || '已有页面'), detail.targetSlug ? h('span', { className: 'zwby-mono', style: { marginLeft: '6px', fontSize: '11px' } }, '/' + detail.targetSlug) : null)
                : (detail.slugExists
                  ? h(Fragment, null, '同名页面已存在：', h('b', {}, detail.targetTitle || detail.targetSlug || '已有页面'), '。采纳时更新了现有页面并保留旧版快照。')
                  : h(Fragment, null, '写入目标：', h('b', {}, detail.targetTitle || detail.targetSlug || detail.title)))
            )
          ) : null,
          h('div', { className: 'zwby-detail__section' },
            h('div', { className: 'zwby-detail__sectiontitle' }, h(Icon, { name: 'fileText', size: 14 }), '正文'),
            h('div', { className: 'zwby-detail__readonly', style: { whiteSpace: 'normal' } },
              detail.content ? h(Markdown, { content: detail.content, onCite: handleCiteRef }) : h('span', { className: 'zwby-muted' }, '（正文为空）')
            )
          ),
          cites2.length ? h('div', { className: 'zwby-detail__section' },
            h('div', { className: 'zwby-detail__sectionhead' },
              h('div', { className: 'zwby-detail__sectiontitle' }, h(Icon, { name: 'quote', size: 14 }), '引用来源', h('span', { className: 'zwby-count' }, String(cites2.length))),
              h('span', { className: 'zwby-hint', style: { marginTop: 0 } }, '点击引用可回到原文并定位到引用行')
            ),
            h('div', { className: 'zwby-cites' }, cites2.map(function (c, ci) {
              return h('button', {
                key: (c.ref || ci) + '-' + ci, type: 'button', className: 'zwby-cite', title: '查看原文',
                onClick: function () { openCitation(c); }
              },
                h('span', { className: 'zwby-cite__ref' }, '[' + (c.ref || ci + 1) + ']'),
                h('div', { className: 'zwby-cite__body' },
                  h('div', { className: 'zwby-cite__path' }, h(Icon, { name: 'fileText', size: 13 }), h('span', null, shortPath(c.path || '来源路径已不可用', 78))),
                  (c.startLine || c.endLine) ? h('div', { className: 'zwby-cite__lines' }, '第 ' + (c.startLine || '?') + '–' + (c.endLine || c.startLine || '?') + ' 行') : null,
                  c.quote ? h('div', { className: 'zwby-cite__quote' }, '“' + c.quote + '”') : null
                ),
                h(Icon, { name: 'chevronRight', size: 14, className: 'zwby-cite__open' })
              );
            }))
          ) : null,
          actionError ? h('div', { style: { marginTop: '12px' } }, h(Banner, { tone: 'danger', icon: 'alertCircle' }, actionError)) : null,
          h('div', { className: 'zwby-detail__actions' },
            h('button', {
              type: 'button', className: 'zwby-btn zwby-btn--outline',
              disabled: !!busy, onClick: handleReopen,
              title: '重新打开为待确认，可继续编辑并再次采纳'
            },
              busy === 'reopen' ? h(Spinner) : h(Icon, { name: 'undo', size: 14 }),
              busy === 'reopen' ? '正在重新打开…' : '重新打开'
            ),
            canOpenPage ? h('button', { type: 'button', className: 'zwby-btn zwby-btn--primary', onClick: function () { goPage(pageSlug); } }, h(Icon, { name: 'book', size: 14 }), '查看页面') : null,
            h('span', { style: { marginLeft: 'auto', fontSize: '12px', color: 'var(--zwby-text3)' } }, '只读 · 已处理草稿保留原始引用与结论')
          ),
          h('div', { className: 'zwby-detail__hint' }, h(Icon, { name: 'info', size: 13 }), h('span', null, '草稿是 AI 的整理与建议，采纳或忽略的决定权始终在你。'))
        );
      } else if (!form) {
        detailNode = h('div', { className: 'zwby-card zwby-card--pad zwby-detail' },
          h('div', { className: 'zwby-detail__loading' }, h(Spinner), '正在准备草稿内容…')
        );
      } else {
        /* ---- 编辑态 ---- */
        var kindNow = detail.kind || 'new';
        var km2 = draftKindMeta(kindNow);
        var isConflict = kindNow === 'conflict';
        var dirty = isDirty();
        var detailErrBanner = detailError ? h('div', { style: { marginBottom: '10px' } }, h(Banner, { tone: 'warn', icon: 'alertTriangle', title: '草稿详情刷新失败' }, detailError + '（下面显示的是上次加载的内容）')) : null;
        var slugBanner = (detail.slugExists && !isConflict) ? h('div', { style: { marginBottom: '12px' } }, h(Banner, { tone: 'warn', icon: 'alertTriangle', title: '同名页面已存在' },
          '采纳将更新现有页面并保留旧版快照；不会覆盖历史版本。')) : null;
        var targetInfo = null;
        if (isConflict) {
          targetInfo = h('div', { className: 'zwby-detail__target' },
            h(Icon, { name: 'alertTriangle', size: 14 }),
            h('div', null, detail.targetTitle
              ? h(Fragment, null, '关联页面：', h('b', {}, detail.targetTitle))
              : '这条矛盾发现尚未关联到具体页面；确认后只归档结论，不会改写 Wiki 页面。')
          );
        } else if (kindNow === 'update' || detail.slugExists || detail.targetTitle) {
          targetInfo = h('div', { className: 'zwby-detail__target' },
            h(Icon, { name: 'route', size: 14 }),
            h('div', null,
              kindNow === 'update' || detail.slugExists
                ? h(Fragment, null, '更新目标：', h('b', {}, detail.targetTitle || detail.targetSlug || '已有页面'), detail.targetSlug ? h('span', { className: 'zwby-mono', style: { marginLeft: '6px', fontSize: '11px' } }, '/' + detail.targetSlug) : null)
                : h(Fragment, null, '写入目标：', h('b', {}, detail.targetTitle || detail.targetSlug || detail.title))
            )
          );
        }
        var editableCategoryOptions = null;
        if (!isConflict) {
          editableCategoryOptions = [];
          if (kindNow === 'update') editableCategoryOptions.push(h('option', { key: '__keep', value: '' }, '保持目标页面原分类'));
          CATEGORIES.forEach(function (c) {
            editableCategoryOptions.push(h('option', { key: c.id, value: c.id }, c.label));
          });
          if (form.category && !CATEGORIES.some(function (c) { return c.id === form.category; })) {
            editableCategoryOptions.push(h('option', { key: '__cur', value: form.category }, tagLabel(form.category)));
          }
        }
        detailNode = h('div', { className: 'zwby-card zwby-card--pad zwby-detail' },
          detailErrBanner,
          slugBanner,
          h('div', { className: 'zwby-detail__head' },
            h('div', { className: 'zwby-row', style: { flexWrap: 'wrap', gap: '6px' } },
              h(Badge, { tone: km2.tone, icon: km2.icon }, detail.kindLabel),
              h(Badge, { tone: 'warn' }, detail.statusLabel || '待确认'),
              h(Badge, { tone: detail.origin === 'ai' ? 'info' : 'neutral', icon: detail.origin === 'ai' ? 'sparkles' : 'edit' }, detail.originLabel)
            ),
            h('div', { className: 'zwby-detail__meta' },
              h('span', null, '创建于 ', h('b', {}, fmtDateTime(detail.createdAt))),
              detail.sourceCount ? h('span', null, '引用来源 ', h('b', {}, detail.sourceCount + ' 处')) : null,
              detail.categoryLabel && kindNow !== 'update' ? h('span', null, '当前分类：', h('b', {}, detail.categoryLabel)) : null,
              dirty ? h('span', { style: { color: 'var(--zwby-warn)' } }, h(Icon, { name: 'edit', size: 12 }), ' 有未保存的修改') : null
            )
          ),
          targetInfo,
          h('div', { className: 'zwby-form-stack' },
            h('div', { className: 'zwby-field' },
              h('label', { className: 'zwby-label', htmlFor: 'zwby-draft-title' }, '标题', h('span', { className: 'zwby-req' }, ' *')),
              h('input', {
                id: 'zwby-draft-title', className: 'zwby-input', type: 'text', maxLength: 200,
                value: form.title, disabled: !!busy, placeholder: '这条知识叫什么？', autoComplete: 'off',
                onChange: function (e) { patchField('title', e.target.value); }
              })
            ),
            h('div', { className: 'zwby-form-row' },
              !isConflict ? h('div', { className: 'zwby-field' },
                h('label', { className: 'zwby-label', htmlFor: 'zwby-draft-cat' }, '分类'),
                h('select', {
                  id: 'zwby-draft-cat', className: 'zwby-select', value: form.category, disabled: !!busy,
                  onChange: function (e) { patchField('category', e.target.value); }
                }, editableCategoryOptions),
                h('div', { className: 'zwby-hint' }, kindNow === 'update' ? '采纳更新时可顺便调整分类；留空表示保持目标页面原分类。' : '写入 Wiki 后，可按分类浏览与筛选。')
              ) : h('div', { className: 'zwby-field' },
                h('div', { className: 'zwby-label' }, '类型'),
                h('div', { style: { fontSize: '12.5px', color: 'var(--zwby-text2)', paddingTop: '7px', lineHeight: 1.6 } }, '矛盾发现只记录确认结论，不写入 Wiki，也不调整分类。')
              ),
              h('div', { className: 'zwby-field' },
                h('label', { className: 'zwby-label', htmlFor: 'zwby-draft-tags' }, '标签'),
                h('input', {
                  id: 'zwby-draft-tags', className: 'zwby-input', type: 'text',
                  value: form.tags, disabled: !!busy, placeholder: '用逗号分隔，例如：项目复盘, 检索',
                  autoComplete: 'off', onChange: function (e) { patchField('tags', e.target.value); }
                }),
                h('div', { className: 'zwby-hint' }, '标签用于搜索与归类，留空表示不加标签。')
              )
            ),
            h('div', { className: 'zwby-field' },
              h('label', { className: 'zwby-label', htmlFor: 'zwby-draft-summary' }, '摘要'),
              h('textarea', {
                id: 'zwby-draft-summary', className: 'zwby-textarea', rows: 2,
                value: form.summary, disabled: !!busy, placeholder: '一两句话概括这条知识，会显示在页面列表里',
                onChange: function (e) { patchField('summary', e.target.value); }
              })
            ),
            h('div', { className: 'zwby-field' },
              h('div', { className: 'zwby-row', style: { justifyContent: 'space-between', alignItems: 'baseline' } },
                h('label', { className: 'zwby-label', htmlFor: 'zwby-draft-content' }, '正文', h('span', { className: 'zwby-req' }, ' *')),
                h('span', { className: 'zwby-hint', style: { marginTop: 0 } }, 'Markdown · 保留 [1] 这类引用标记')
              ),
              h('textarea', {
                id: 'zwby-draft-content', className: 'zwby-textarea zwby-textarea--editor',
                value: form.content, disabled: !!busy, spellCheck: false, wrap: 'off',
                placeholder: '正文内容……', onChange: function (e) { patchField('content', e.target.value); }
              }),
              h('div', { className: 'zwby-detail__hint' }, h(Icon, { name: 'info', size: 13 }),
                h('span', null, isConflict
                  ? '标题与正文可在这里修正；「标记已确认」只记录你的确认，不会改写 Wiki 页面。'
                  : (kindNow === 'update'
                    ? '正文中的 [1]、[2] 对应下方引用来源；采纳时会连同你的修改一起写入目标页面，并保留旧版快照。'
                    : '正文中的 [1]、[2] 对应下方引用来源；采纳时会连同你的修改一起写入 Wiki。'))
              )
            )
          ),
          !isConflict ? (function () {
            var cites = detail.citations || [];
            if (!cites.length) return null;
            return h('div', { className: 'zwby-detail__section' },
              h('div', { className: 'zwby-detail__sectionhead' },
                h('div', { className: 'zwby-detail__sectiontitle' }, h(Icon, { name: 'quote', size: 14 }), '引用来源', h('span', { className: 'zwby-count' }, String(cites.length))),
                h('span', { className: 'zwby-hint', style: { marginTop: 0 } }, '点击可在原文中定位')
              ),
              h('div', { className: 'zwby-cites' }, cites.map(function (c, ci) {
                return h('button', {
                  key: (c.ref || ci) + '-' + ci, type: 'button', className: 'zwby-cite', title: '查看原文',
                  onClick: function () { openCitation(c); }
                },
                  h('span', { className: 'zwby-cite__ref' }, '[' + (c.ref || ci + 1) + ']'),
                  h('div', { className: 'zwby-cite__body' },
                    h('div', { className: 'zwby-cite__path' }, h(Icon, { name: 'fileText', size: 13 }), h('span', null, shortPath(c.path || '来源路径已不可用', 78))),
                    (c.startLine || c.endLine) ? h('div', { className: 'zwby-cite__lines' }, '第 ' + (c.startLine || '?') + '–' + (c.endLine || c.startLine || '?') + ' 行') : null,
                    c.quote ? h('div', { className: 'zwby-cite__quote' }, '“' + c.quote + '”') : null
                  ),
                  h(Icon, { name: 'chevronRight', size: 14, className: 'zwby-cite__open' })
                );
              }))
            );
          })() : null,
          actionError ? h('div', { style: { marginTop: '12px' } }, h(Banner, { tone: 'danger', icon: 'alertCircle' }, actionError)) : null,
          h('div', { className: 'zwby-detail__actions' },
            h('button', {
              type: 'button', className: 'zwby-btn zwby-btn--primary',
              disabled: !!busy || !str(form.title).trim() || (!isConflict && !str(form.content).trim()),
              onClick: handleApprove,
              title: isConflict ? '确认这条矛盾发现（仅归档结论）' : (dirty ? '先保存当前修改，再采纳' : '采纳并写入 Wiki')
            },
              busy === 'approve' ? h(Spinner) : h(Icon, { name: isConflict ? 'checkCircle' : 'check', size: 15 }),
              busy === 'approve' ? '正在采纳…' : (isConflict ? '标记已确认' : (kindNow === 'update' ? '采纳更新' : '采纳并写入 Wiki'))
            ),
            h('button', {
              type: 'button', className: 'zwby-btn zwby-btn--outline',
              disabled: !!busy || !dirty, onClick: handleSave,
              title: dirty ? '保存修改，不改变草稿状态' : '当前没有未保存的修改'
            },
              busy === 'save' ? h(Spinner) : h(Icon, { name: 'edit', size: 14 }),
              busy === 'save' ? '正在保存…' : '保存修改'
            ),
            h('button', {
              type: 'button', className: 'zwby-btn zwby-btn--danger-outline',
              disabled: !!busy, onClick: function () { setActionError(null); setConfirmReject(true); },
              title: '忽略这条草稿，不写入 Wiki'
            }, h(Icon, { name: 'x', size: 14 }), '忽略'),
            h('span', { style: { marginLeft: 'auto', fontSize: '12px', color: 'var(--zwby-text3)' } }, dirty ? '采纳时会先保存你的修改' : '修改后请保存，或直接采纳')
          ),
          h('div', { className: 'zwby-detail__hint' }, h(Icon, { name: 'sparkle', size: 13 }), h('span', null, 'AI 内容先以草稿呈现；原文不会被搬动或修改。'))
        );
      }

      return h('div', { className: 'zwby-page zwby-view' },
        h('div', { className: 'zwby-view__head' },
          h('div', null,
            h('div', { className: 'zwby-eyebrow' }, h(Icon, { name: 'shield', size: 13 }), 'REVIEW'),
            h('h1', { className: 'zwby-view__title' }, '待确认',
              h('span', { className: 'zwby-count' + (counts.pending ? ' zwby-count--warn' : '') }, String(counts.pending || 0)),
              h('span', { className: 'zwby-view__sub' }, 'AI 只负责起草，写入 Wiki 之前由你确认')
            )
          ),
          h('div', { className: 'zwby-row' },
            h('button', {
              type: 'button', className: 'zwby-btn zwby-btn--ghost zwby-btn--sm', disabled: listLoading,
              onClick: function () { setListTick(function (t) { return t + 1; }); },
              title: '刷新草稿列表与计数'
            }, h(Icon, { name: 'refresh', size: 13 }), listLoading ? '加载中…' : '刷新')
          )
        ),
        h('div', { className: 'zwby-drafts' },
          h('div', { className: 'zwby-drafts__side' },
            h('div', { className: 'zwby-drafts__filters' },
              h('div', { className: 'zwby-drafts__tabsrow' },
                h('div', { className: 'zwby-tabs', role: 'tablist', 'aria-label': '草稿处理状态' },
                  statusTabs.map(function (t) {
                    return h('button', {
                      key: t.id, type: 'button', role: 'tab', 'aria-selected': statusMode === t.id,
                      className: 'zwby-tab' + (statusMode === t.id ? ' is-active' : ''),
                      onClick: function () { chooseStatus(t.id); }
                    }, t.label, h('span', { className: 'zwby-tab__count' }, String(t.count || 0)));
                  })
                )
              ),
              h('div', { className: 'zwby-kindfilters', role: 'group', 'aria-label': '按类型筛选' },
                kindTabs.map(function (k) {
                  var cnt = k.id === 'all' ? kindCounts.all : (kindCounts[k.id] || 0);
                  return h('button', {
                    key: k.id, type: 'button',
                    className: 'zwby-chip' + (kind === k.id ? ' is-on' : ''),
                    'aria-pressed': kind === k.id,
                    onClick: function () { chooseKind(k.id); }
                  }, k.label, h('span', { className: 'zwby-chip__count' }, String(cnt || 0)));
                })
              )
            ),
            h('div', { className: 'zwby-draftlistwrap', 'aria-busy': listLoading ? 'true' : 'false' }, listBody)
          ),
          h('div', { className: 'zwby-drafts__main', 'aria-live': 'polite' }, detailNode)
        ),
        confirmReject ? h(ConfirmDialog, {
          title: '忽略这条草稿？', icon: 'x', tone: 'danger',
          confirmLabel: '确认忽略', cancelLabel: '再想想',
          onCancel: function () { setConfirmReject(false); },
          onConfirm: handleReject
        }, '忽略后草稿会标记为「已忽略」，不会写入 Wiki。之后仍可在「已处理」中重新打开并再次采纳。') : null,
        modal ? h(FileModal, {
          kbId: kbId, fileId: modal.fileId, pathFallback: modal.path || '', quote: modal.quote || '',
          lineStart: modal.startLine || null, lineEnd: modal.endLine || null,
          onClose: function () { setModal(null); }
        }) : null
      );
    }

/*__ZWBY_VIEWS_4__*/

    /* ============================================================
     * 设置（SettingsView）：知识库信息 / 存储位置 / 解析规则 / 模型
     * ============================================================ */
    function settingsModelOf(m) {
      var x = asObject(m);
      if (x.selection) x = asObject(x.selection);
      var provider = str(x.provider || '');
      var model = str(x.model || '');
      if (!provider && !model) return null;
      return { provider: provider, model: model };
    }

    function SettingsView(props) {
      var kb = asObject(props.kb);
      var kbId = kb.id;
      var toast = props.toast || function () {};
      var onChanged = props.onChanged || function () {};
      var limits = asObject(props.limits);

      var _data = useState(null);
      var data = _data[0], setData = _data[1];
      var _loading = useState(true);
      var loading = _loading[0], setLoading = _loading[1];
      var _error = useState(null);
      var error = _error[0], setError = _error[1];
      var _tick = useState(0);
      var tick = _tick[0], setTick = _tick[1];
      var _busy = useState(null);
      var busy = _busy[0], setBusy = _busy[1];
      var _err = useState(null);
      var err = _err[0], setErr = _err[1];
      var _form = useState({ name: str(kb.name || ''), description: str(kb.description || ''), maxFileMb: '', maxTextChars: '', aiMode: 'inherit', aiProvider: '', aiModel: '' });
      var form = _form[0], setForm = _form[1];
      var mountedRef = useIsMountedRef();
      var lastKbRef = useRef(null);

      function formFrom(settings, knowledge) {
        var st = asObject(settings);
        var parse = asObject(st.parse);
        var ai = asObject(st.ai);
        var k = asObject(knowledge);
        return {
          name: str(k.name != null ? k.name : kb.name || ''),
          description: str(k.description != null ? k.description : kb.description || ''),
          maxFileMb: parse.maxFileMb != null ? String(parse.maxFileMb) : '',
          maxTextChars: parse.maxTextChars != null ? String(parse.maxTextChars) : '',
          aiMode: ai.mode === 'custom' ? 'custom' : 'inherit',
          aiProvider: str(ai.provider || ''),
          aiModel: str(ai.model || '')
        };
      }

      useEffect(function () {
        var alive = true;
        setLoading(true);
        setError(null);
        api.settings(kbId).then(function (res) {
          if (!alive) return;
          var raw = asObject(res);
          var st = asObject(raw.settings);
          var avail = settingsModelOf(raw.availableModel !== undefined ? raw.availableModel : st.availableModel);
          var next = {
            settings: {
              parse: {
                maxFileMb: firstNum(asObject(st.parse).maxFileMb, 0),
                maxTextChars: firstNum(asObject(st.parse).maxTextChars, 0)
              },
              ai: {
                mode: asObject(st.ai).mode === 'custom' ? 'custom' : 'inherit',
                provider: str(asObject(st.ai).provider || ''),
                model: str(asObject(st.ai).model || '')
              }
            },
            availableModel: avail,
            storagePath: str(raw.storagePath || kb.storagePath || kb.storageDir || ''),
            configPath: str(raw.configPath || '')
          };
          setData(next);
          setForm(formFrom(next.settings, kb));
          setLoading(false);
        }).catch(function (e) {
          if (!alive || isAbortError(e)) return;
          setLoading(false);
          setError(errText(e));
        });
        return function () { alive = false; };
      }, [kbId, tick]);

      /* 知识库在外部被改名时（未保存编辑除外）同步名称/描述 */
      useEffect(function () {
        var changed = lastKbRef.current !== kbId;
        lastKbRef.current = kbId;
        if (changed) return;
        setForm(function (prev) {
          if (!data) return prev;
          var cur = formFrom(data.settings, kb);
          if (prev.name === cur.name && prev.description === cur.description) return prev;
          if (prev.name === (kb.name || '') && prev.description === (kb.description || '')) return prev;
          return prev;
        });
      }, [kb.name, kb.description, kbId]);

      function patch(key, value) {
        setForm(function (prev) {
          var next = Object.assign({}, prev);
          next[key] = value;
          return next;
        });
        if (err) setErr(null);
      }

      function copyValue(text, label) {
        var val = str(text);
        if (!val) return;
        var done = function () { toast('success', label + '已复制到剪贴板'); };
        var fallback = function () {
          try {
            var ta = document.createElement('textarea');
            ta.value = val;
            ta.setAttribute('readonly', 'readonly');
            ta.style.position = 'fixed';
            ta.style.top = '-1000px';
            ta.style.opacity = '0';
            document.body.appendChild(ta);
            ta.select();
            var ok = document.execCommand('copy');
            document.body.removeChild(ta);
            if (ok) done();
            else toast('info', '复制失败，请手动选中路径复制');
          } catch (e) {
            toast('info', '复制失败，请手动选中路径复制');
          }
        };
        try {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(val).then(done, fallback);
          } else fallback();
        } catch (e) { fallback(); }
      }

      function applyResponse(res) {
        var raw = asObject(res);
        var st = asObject(raw.settings);
        if (Object.keys(st).length) {
          setData(function (prev) {
            var base = prev || {};
            return {
              settings: {
                parse: Object.assign({}, asObject(base.settings).parse, asObject(st.parse)),
                ai: Object.assign({}, asObject(base.settings).ai, asObject(st.ai))
              },
              availableModel: raw.availableModel !== undefined ? settingsModelOf(raw.availableModel) : base.availableModel,
              storagePath: base.storagePath || '',
              configPath: base.configPath || ''
            };
          });
        } else if (raw.availableModel !== undefined) {
          setData(function (prev) { return prev ? Object.assign({}, prev, { availableModel: settingsModelOf(raw.availableModel) }) : prev; });
        }
      }

      var savedParse = data ? asObject(asObject(data.settings).parse) : {};
      var savedAi = data ? asObject(asObject(data.settings).ai) : {};
      var savedName = str(kb.name || '');
      var savedDesc = str(kb.description || '');
      var infoDirty = form.name !== savedName || form.description !== savedDesc;
      var parseDirty = String(form.maxFileMb) !== String(savedParse.maxFileMb != null ? savedParse.maxFileMb : '') || String(form.maxTextChars) !== String(savedParse.maxTextChars != null ? savedParse.maxTextChars : '');
      var aiDirty = form.aiMode !== (savedAi.mode === 'custom' ? 'custom' : 'inherit')
        || (form.aiMode === 'custom' && (str(form.aiProvider).trim() !== str(savedAi.provider || '') || str(form.aiModel).trim() !== str(savedAi.model || '')));
      var available = data ? data.availableModel : null;

      function saveInfo() {
        if (busy) return;
        var name = str(form.name).trim();
        if (!name) { setErr({ where: 'info', msg: '知识库名称不能为空' }); return; }
        if (name.length > 60) { setErr({ where: 'info', msg: '知识库名称请控制在 60 个字符以内' }); return; }
        setBusy('info');
        setErr(null);
        api.patchKb(kbId, { name: name, description: str(form.description).trim() }).then(function (res) {
          if (!mountedRef.current) return;
          var raw = asObject(res);
          var k = asObject(raw.knowledge || raw.kb || raw.item);
          var merged = Object.assign({}, kb, { name: name, description: str(form.description).trim() });
          if (k.id || k.name) merged = Object.assign(merged, k);
          setForm(function (prev) { return Object.assign({}, prev, { name: merged.name, description: merged.description || '' }); });
          onChanged(merged);
          toast('success', '知识库信息已保存');
        }).catch(function (e) {
          if (mountedRef.current) setErr({ where: 'info', msg: errText(e) });
        }).then(function () {
          if (mountedRef.current) setBusy(null);
        });
      }

      function saveParse() {
        if (busy) return;
        var maxMb = Number(form.maxFileMb);
        var maxChars = Number(form.maxTextChars);
        if (form.maxFileMb === '' || !isFinite(maxMb) || maxMb <= 0) { setErr({ where: 'parse', msg: '单个文件大小上限需要是大于 0 的数字（单位 MB）' }); return; }
        if (form.maxTextChars === '' || !isFinite(maxChars) || maxChars <= 0) { setErr({ where: 'parse', msg: '单文件最大字符数需要是大于 0 的数字' }); return; }
        if (Math.floor(maxChars) !== maxChars) { setErr({ where: 'parse', msg: '单文件最大字符数需要是整数' }); return; }
        if (Math.abs(maxChars) > 100000000) { setErr({ where: 'parse', msg: '单文件最大字符数看起来过大，请检查' }); return; }
        var payload = { parse: { maxFileMb: maxMb, maxTextChars: maxChars } };
        setBusy('parse');
        setErr(null);
        api.putSettings(kbId, payload).then(function (res) {
          if (!mountedRef.current) return;
          applyResponse(res);
          setForm(function (prev) {
            return Object.assign({}, prev, { maxFileMb: String(maxMb), maxTextChars: String(maxChars) });
          });
          toast('success', '解析规则已保存，新的扫描与提取会按新规则执行');
        }).catch(function (e) {
          if (mountedRef.current) setErr({ where: 'parse', msg: errText(e) });
        }).then(function () {
          if (mountedRef.current) setBusy(null);
        });
      }

      function saveAi() {
        if (busy) return;
        var mode = form.aiMode === 'custom' ? 'custom' : 'inherit';
        var payload = { ai: { mode: mode } };
        if (mode === 'custom') {
          var prov = str(form.aiProvider).trim();
          var mod = str(form.aiModel).trim();
          if (!prov || !mod) { setErr({ where: 'ai', msg: '自定义模式需要同时填写 provider 与 model' }); return; }
          payload.ai.provider = prov;
          payload.ai.model = mod;
        }
        setBusy('ai');
        setErr(null);
        api.putSettings(kbId, payload).then(function (res) {
          if (!mountedRef.current) return;
          applyResponse(res);
          var raw = asObject(res);
          var st = asObject(asObject(raw.settings).ai);
          if (st.mode || st.provider || st.model) {
            setForm(function (prev) {
              return Object.assign({}, prev, {
                aiMode: st.mode === 'custom' ? 'custom' : 'inherit',
                aiProvider: str(st.provider != null ? st.provider : prev.aiProvider),
                aiModel: str(st.model != null ? st.model : prev.aiModel)
              });
            });
          }
          toast('success', mode === 'inherit' ? '已保存：模型将跟随 DSH 默认' : '已保存：使用自定义模型');
        }).catch(function (e) {
          if (mountedRef.current) setErr({ where: 'ai', msg: errText(e) });
        }).then(function () {
          if (mountedRef.current) setBusy(null);
        });
      }

      function errBox(where) {
        if (!err || err.where !== where) return null;
        return h('div', { style: { marginBottom: '12px' } }, h(Banner, { tone: 'danger', icon: 'alertCircle' }, err.msg));
      }

      var body = null;
      if (loading && !data) {
        body = h('div', { className: 'zwby-settings', 'aria-busy': 'true' },
          [0, 1, 2].map(function (i) { return h('div', { key: i, className: 'zwby-skel', style: { height: '150px', borderRadius: '18px' } }); })
        );
      } else if (error && !data) {
        body = h('div', { className: 'zwby-card zwby-card--pad' },
          h(EmptyState, {
            icon: 'alertCircle', title: '设置暂时无法加载', text: error,
            actions: h('button', { type: 'button', className: 'zwby-btn zwby-btn--primary', onClick: function () { setTick(function (t) { return t + 1; }); } }, h(Icon, { name: 'refresh', size: 14 }), '重试')
          })
        );
      } else if (data) {
        var storagePath = str(data.storagePath || '');
        var configPath = str(data.configPath || '');
        var effectiveText = '未配置';
        if (savedAi.mode === 'custom' && (savedAi.provider || savedAi.model)) {
          effectiveText = '自定义 · ' + (savedAi.provider || '?') + ' / ' + (savedAi.model || '?');
        } else if (available) {
          effectiveText = '跟随 DSH 默认 · ' + (available.provider || '?') + ' / ' + (available.model || '?');
        } else {
          effectiveText = '跟随 DSH 默认 · 当前没有可用的模型';
        }

        body = h('div', { className: 'zwby-settings' },
          /* 基本信息 */
          h('section', { className: 'zwby-card zwby-card--pad zwby-settings__card', 'aria-labelledby': 'zwby-set-info' },
            h('div', { className: 'zwby-settings__head' },
              h('div', { className: 'zwby-settings__icon' }, h(Icon, { name: 'book', size: 18 })),
              h('div', { className: 'zwby-settings__heading' },
                h('h2', { className: 'zwby-settings__title', id: 'zwby-set-info' }, '知识库信息'),
                h('p', { className: 'zwby-settings__desc' }, '名称会显示在顶部切换器里；描述用于说明这个知识库的用途与边界。')
              )
            ),
            errBox('info'),
            h('div', { className: 'zwby-form-stack' },
              h('div', { className: 'zwby-field' },
                h('label', { className: 'zwby-label', htmlFor: 'zwby-set-name' }, '名称', h('span', { className: 'zwby-req' }, ' *')),
                h('input', {
                  id: 'zwby-set-name', className: 'zwby-input', type: 'text', maxLength: 60, autoComplete: 'off',
                  value: form.name, disabled: !!busy, placeholder: '给知识库起个名字',
                  onChange: function (e) { patch('name', e.target.value); }
                })
              ),
              h('div', { className: 'zwby-field' },
                h('label', { className: 'zwby-label', htmlFor: 'zwby-set-desc' }, '描述'),
                h('textarea', {
                  id: 'zwby-set-desc', className: 'zwby-textarea', rows: 2, maxLength: 400,
                  value: form.description, disabled: !!busy, placeholder: '这个知识库收录什么、不收录什么（可选）',
                  onChange: function (e) { patch('description', e.target.value); }
                })
              )
            ),
            h('div', { className: 'zwby-settings__foot' },
              h('span', { className: 'zwby-hint', style: { marginTop: 0 } }, infoDirty ? '有未保存的修改' : '名称与描述已是最新'),
              h('button', {
                type: 'button', className: 'zwby-btn zwby-btn--primary', disabled: !!busy || !infoDirty, onClick: saveInfo
              }, busy === 'info' ? h(Spinner) : h(Icon, { name: 'check', size: 14 }), busy === 'info' ? '正在保存…' : '保存基本信息')
            )
          ),

          /* 存储位置 */
          h('section', { className: 'zwby-card zwby-card--pad zwby-settings__card', 'aria-labelledby': 'zwby-set-storage' },
            h('div', { className: 'zwby-settings__head' },
              h('div', { className: 'zwby-settings__icon' }, h(Icon, { name: 'folderOpen', size: 18 })),
              h('div', { className: 'zwby-settings__heading' },
                h('h2', { className: 'zwby-settings__title', id: 'zwby-set-storage' }, '存储位置'),
                h('p', { className: 'zwby-settings__desc' }, '知识库的 Wiki 页面、索引与草稿保存在这里；原始资料始终留在原处，不会被移动。')
              )
            ),
            h('div', { className: 'zwby-form-stack' },
              h('div', { className: 'zwby-field' },
                h('label', { className: 'zwby-label', htmlFor: 'zwby-set-storage-path' }, '存储位置（只读）'),
                h('div', { className: 'zwby-pathrow' },
                  h('input', { id: 'zwby-set-storage-path', className: 'zwby-input zwby-mono zwby-pathcode', type: 'text', readOnly: true, value: storagePath || '（由系统默认位置保存）', onFocus: function (e) { try { e.target.select(); } catch (err2) {} } }),
                  h('button', { type: 'button', className: 'zwby-btn zwby-btn--outline zwby-btn--sm', disabled: !storagePath, onClick: function () { copyValue(storagePath, '存储位置'); } }, h(Icon, { name: 'copy', size: 13 }), '复制')
                )
              ),
              h('div', { className: 'zwby-field' },
                h('label', { className: 'zwby-label', htmlFor: 'zwby-set-config-path' }, '配置文件路径（只读）'),
                h('div', { className: 'zwby-pathrow' },
                  h('input', { id: 'zwby-set-config-path', className: 'zwby-input zwby-mono zwby-pathcode', type: 'text', readOnly: true, value: configPath || '（暂无配置文件）', onFocus: function (e) { try { e.target.select(); } catch (err2) {} } }),
                  h('button', { type: 'button', className: 'zwby-btn zwby-btn--outline zwby-btn--sm', disabled: !configPath, onClick: function () { copyValue(configPath, '配置文件路径'); } }, h(Icon, { name: 'copy', size: 13 }), '复制')
                )
              )
            ),
            h('div', { className: 'zwby-detail__hint' }, h(Icon, { name: 'lock', size: 13 }), h('span', null, '存储位置在创建知识库时选定，创建后不能在此修改；如需迁移，请将整个知识库目录一并移动。'))
          ),

          /* 解析规则 */
          h('section', { className: 'zwby-card zwby-card--pad zwby-settings__card', 'aria-labelledby': 'zwby-set-parse' },
            h('div', { className: 'zwby-settings__head' },
              h('div', { className: 'zwby-settings__icon' }, h(Icon, { name: 'fileText', size: 18 })),
              h('div', { className: 'zwby-settings__heading' },
                h('h2', { className: 'zwby-settings__title', id: 'zwby-set-parse' }, '解析规则'),
                h('p', { className: 'zwby-settings__desc' }, '控制单个文件的读取上限，避免超大文件拖慢索引或撑爆模型上下文。修改后对新扫描与提取生效。')
              )
            ),
            errBox('parse'),
            h('div', { className: 'zwby-form-row' },
              h('div', { className: 'zwby-field' },
                h('label', { className: 'zwby-label', htmlFor: 'zwby-set-maxmb' }, '单个文件大小上限（MB）'),
                h('input', {
                  id: 'zwby-set-maxmb', className: 'zwby-input', type: 'number', min: 0.1, step: 0.1, inputMode: 'decimal',
                  value: form.maxFileMb, disabled: !!busy, placeholder: '例如 25',
                  onChange: function (e) { patch('maxFileMb', e.target.value); }
                }),
                h('div', { className: 'zwby-hint' }, '超过该大小的文件会在扫描预览中列为「暂不支持」并跳过。' + (limits.maxFileMb ? '系统限制：最多 ' + limits.maxFileMb + ' MB。' : ''))
              ),
              h('div', { className: 'zwby-field' },
                h('label', { className: 'zwby-label', htmlFor: 'zwby-set-maxchars' }, '单个文件最大字符数'),
                h('input', {
                  id: 'zwby-set-maxchars', className: 'zwby-input', type: 'number', min: 1, step: 1, inputMode: 'numeric',
                  value: form.maxTextChars, disabled: !!busy, placeholder: '例如 200000',
                  onChange: function (e) { patch('maxTextChars', e.target.value); }
                }),
                h('div', { className: 'zwby-hint' }, '提取的文本超过该长度会被截断；摘要、分类等 AI 任务也会参考这个上限。')
              )
            ),
            h('div', { className: 'zwby-settings__foot' },
              h('span', { className: 'zwby-hint', style: { marginTop: 0 } }, parseDirty ? '有未保存的修改' : '解析规则已是最新'),
              h('button', {
                type: 'button', className: 'zwby-btn zwby-btn--primary', disabled: !!busy || !parseDirty, onClick: saveParse
              }, busy === 'parse' ? h(Spinner) : h(Icon, { name: 'check', size: 14 }), busy === 'parse' ? '正在保存…' : '保存解析规则')
            )
          ),

          /* 模型配置 */
          h('section', { className: 'zwby-card zwby-card--pad zwby-settings__card', 'aria-labelledby': 'zwby-set-ai' },
            h('div', { className: 'zwby-settings__head' },
              h('div', { className: 'zwby-settings__icon' }, h(Icon, { name: 'cpu', size: 18 })),
              h('div', { className: 'zwby-settings__heading' },
                h('h2', { className: 'zwby-settings__title', id: 'zwby-set-ai' }, '模型配置'),
                h('p', { className: 'zwby-settings__desc' }, '需要模型的任务（生成摘要、智能分类、编译 Wiki、发现关联、检查冲突）会使用这里的模型；建立索引、重复检测等本地任务不消耗 token。')
              )
            ),
            errBox('ai'),
            h('div', { className: 'zwby-modelnow' },
              h('div', { className: 'zwby-modelnow__icon' }, h(Icon, { name: 'sparkles', size: 16 })),
              h('div', { className: 'zwby-modelnow__body' },
                h('div', { className: 'zwby-modelnow__label' }, '当前 DSH 默认模型'),
                h('div', { className: 'zwby-modelnow__value' },
                  available
                    ? h(Fragment, null,
                      h('span', { className: 'zwby-mono' }, available.provider || '（未注明 provider）'),
                      h('span', { className: 'zwby-modelnow__sep' }, '/'),
                      h('span', { className: 'zwby-mono' }, available.model || '（未注明 model）'))
                    : h('span', { className: 'zwby-muted' }, '未检测到可用的默认模型')
                )
              ),
              available ? h(Badge, { tone: 'success', icon: 'checkCircle' }, '可用') : h(Badge, { tone: 'warn', icon: 'alertTriangle' }, '未配置')
            ),
            !available ? h('div', { style: { marginTop: '12px' } }, h(Banner, { tone: 'warn', icon: 'alertTriangle', title: '当前没有可用的默认模型' },
              'DSH 的默认模型未配置或不可用时，需要模型的任务无法运行；你可以选择「自定义」填写 provider 与 model，或先在 DSH 中设置默认模型。本地任务不受影响。')) : null,
            h('div', { className: 'zwby-radio-group', role: 'radiogroup', 'aria-label': '模型来源' },
              h('label', { className: 'zwby-radio' + (form.aiMode === 'inherit' ? ' is-on' : '') },
                h('input', {
                  type: 'radio', name: 'zwby-ai-mode', value: 'inherit', checked: form.aiMode === 'inherit', disabled: !!busy,
                  onChange: function () { patch('aiMode', 'inherit'); }
                }),
                h('span', { className: 'zwby-radio__text' },
                  h('span', { className: 'zwby-radio__title' }, '跟随 DSH 默认', h('em', { className: 'zwby-radio__tag' }, '推荐')),
                  h('span', { className: 'zwby-radio__desc' }, '零额外配置，使用 DSH 当前默认模型；切换默认模型时自动跟随，不需要回到这里修改。')
                )
              ),
              h('label', { className: 'zwby-radio' + (form.aiMode === 'custom' ? ' is-on' : '') },
                h('input', {
                  type: 'radio', name: 'zwby-ai-mode', value: 'custom', checked: form.aiMode === 'custom', disabled: !!busy,
                  onChange: function () { patch('aiMode', 'custom'); }
                }),
                h('span', { className: 'zwby-radio__text' },
                  h('span', { className: 'zwby-radio__title' }, '自定义', h('em', { className: 'zwby-radio__tag zwby-radio__tag--plain' }, '高级')),
                  h('span', { className: 'zwby-radio__desc' }, '为这个知识库单独指定 provider 与 model；如果 Host 拒绝该路由，任务会失败并在任务卡中显示原因，此时可切回跟随默认。')
                )
              )
            ),
            form.aiMode === 'custom' ? h('div', { className: 'zwby-form-row', style: { marginTop: '12px' } },
              h('div', { className: 'zwby-field' },
                h('label', { className: 'zwby-label', htmlFor: 'zwby-set-provider' }, 'Provider', h('span', { className: 'zwby-req' }, ' *')),
                h('input', {
                  id: 'zwby-set-provider', className: 'zwby-input zwby-mono', type: 'text', autoComplete: 'off', spellCheck: false,
                  value: form.aiProvider, disabled: !!busy, placeholder: '输入 provider 标识',
                  onChange: function (e) { patch('aiProvider', e.target.value); }
                })
              ),
              h('div', { className: 'zwby-field' },
                h('label', { className: 'zwby-label', htmlFor: 'zwby-set-model' }, 'Model', h('span', { className: 'zwby-req' }, ' *')),
                h('input', {
                  id: 'zwby-set-model', className: 'zwby-input zwby-mono', type: 'text', autoComplete: 'off', spellCheck: false,
                  value: form.aiModel, disabled: !!busy, placeholder: '输入模型 ID',
                  onChange: function (e) { patch('aiModel', e.target.value); }
                })
              )
            ) : null,
            h('div', { className: 'zwby-modelnow__effective' }, h(Icon, { name: 'zap', size: 13 }), h('span', null, '当前生效：' + effectiveText)),
            h('div', { className: 'zwby-settings__foot' },
              h('span', { className: 'zwby-hint', style: { marginTop: 0 } }, aiDirty ? '有未保存的修改' : '模型配置已是最新'),
              h('button', {
                type: 'button', className: 'zwby-btn zwby-btn--primary', disabled: !!busy || !aiDirty, onClick: saveAi
              }, busy === 'ai' ? h(Spinner) : h(Icon, { name: 'check', size: 14 }), busy === 'ai' ? '正在保存…' : '保存模型配置')
            )
          )
        );
      }

      return h('div', { className: 'zwby-page zwby-view' },
        h('div', { className: 'zwby-view__head' },
          h('div', null,
            h('div', { className: 'zwby-eyebrow' }, h(Icon, { name: 'settings', size: 13 }), 'SETTINGS'),
            h('h1', { className: 'zwby-view__title' }, '设置',
              h('span', { className: 'zwby-view__sub' }, '调整知识库信息、解析规则与模型偏好')
            )
          ),
          h('div', { className: 'zwby-row' },
            h('button', {
              type: 'button', className: 'zwby-btn zwby-btn--ghost zwby-btn--sm', disabled: loading,
              onClick: function () { setTick(function (t) { return t + 1; }); },
              title: '重新读取设置'
            }, h(Icon, { name: 'refresh', size: 13 }), loading ? '读取中…' : '重新读取')
          )
        ),
        body
      );
    }

/*__ZWBY_VIEWS_5__*/


    /* =====================================================================
 * 应用外壳与全局状态（知识库切换、导航、AI 任务轮询、Toast）
 * ===================================================================== */

var ZWBY_VIEW_IDS = ['overview', 'sources', 'wiki', 'drafts', 'ai', 'search', 'settings'];

function readStored(key) {
  try {
    if (typeof window !== 'undefined' && window.localStorage) return window.localStorage.getItem(key) || '';
  } catch (e) { /* 存储不可用时静默降级 */ }
  return '';
}
function writeStored(key, value) {
  try {
    if (typeof window !== 'undefined' && window.localStorage) window.localStorage.setItem(key, value);
  } catch (e) { /* 忽略隐私模式下的存储异常 */ }
}

function normalizeKbInfo(k) {
  var x = asObject(k);
  var out = {};
  for (var key in x) { if (Object.prototype.hasOwnProperty.call(x, key)) out[key] = x[key]; }
  out.id = str(x.id);
  out.name = str(x.name) || '未命名知识库';
  out.description = str(x.description);
  out.storagePath = str(x.storagePath);
  out.counts = asObject(x.counts);
  return out;
}

function withJobCurrent(job) {
  if (!job) return null;
  if (job.currentItem == null && job.current != null) job.currentItem = job.current;
  if (job.current == null && job.currentItem != null) job.current = job.currentItem;
  return job;
}

/* 把后端 overview 的 { stats, recent, activeJob } 规整成视图直接可用的结构 */
function normalizeOverviewPayload(raw) {
  var d = asObject(raw);
  var st = asObject(d.stats || (d.overview && d.overview.stats) || d.counts);
  var pd = firstNum(st.pendingDrafts, st.draftsPending, st.pending, 0);
  var pc = firstNum(st.pendingConflicts, st.conflictsPending, st.conflicts, 0);
  var counts = {
    files: firstNum(st.files, 0),
    pages: firstNum(st.pages, 0),
    sources: firstNum(st.sources, 0),
    pendingDrafts: pd,
    draftsPending: pd,
    pendingConflicts: pc,
    conflictsPending: pc,
    conflicts: pc,
    words: firstNum(st.words, 0),
    totalChars: firstNum(st.totalChars, 0),
    summarized: firstNum(st.summarized, 0),
    classified: firstNum(st.classified, 0),
    indexedAt: st.indexedAt || null,
    storageBytes: firstNum(st.storageBytes, 0)
  };
  var recent = [];
  asArray(d.recent).forEach(function (r) {
    var x = asObject(r);
    var type = str(x.type || x.kind || '');
    var item = {
      type: type,
      kind: type,
      id: str(x.id || x.fileId || x.draftId || ''),
      title: str(x.title || x.name || x.label || ''),
      at: x.at || x.updatedAt || x.createdAt || null,
      subtitle: str(x.subtitle || ''),
      path: str(x.path || ''),
      slug: str(x.slug || ''),
      draftKind: str(x.draftKind || x.draft_type || '')
    };
    if (type === 'page' && !item.slug && item.subtitle) item.slug = item.subtitle;
    recent.push(item);
  });
  var knowledge = null;
  if (d.knowledge && typeof d.knowledge === 'object' && Object.keys(d.knowledge).length) knowledge = d.knowledge;
  return {
    knowledge: knowledge,
    counts: counts,
    stats: counts,
    recent: recent,
    activeJob: d.activeJob ? withJobCurrent(normalizeJob(d.activeJob)) : null
  };
}

function KnowledgeApp() {
  /* ------------------------------ 状态 ------------------------------ */
  var [boot, setBoot] = useState({ loading: true, error: null });
  var [bootTick, setBootTick] = useState(0);
  var [kbs, setKbs] = useState([]);
  var [model, setModel] = useState(null);
  var [limits, setLimits] = useState(null);
  var [kbId, setKbId] = useState(function () { return readStored('zwby.selectedKb'); });
  var [nav, setNav] = useState(function () {
    var n = readStored('zwby.nav');
    return ZWBY_VIEW_IDS.indexOf(n) >= 0 ? n : 'overview';
  });
  var [version, setVersion] = useState(0);
  var [ovNonce, setOvNonce] = useState(0);
  var [jobsNonce, setJobsNonce] = useState(0);
  var [overview, setOverview] = useState(null);
  var [ovLoading, setOvLoading] = useState(false);
  var [ovError, setOvError] = useState(null);
  var [activeJob, setActiveJob] = useState(null);
  var [jobs, setJobs] = useState([]);
  var [jobPollError, setJobPollError] = useState('');
  var [refreshing, setRefreshing] = useState(false);
  var [toasts, setToasts] = useState([]);
  var [searchInput, setSearchInput] = useState('');
  var [searchSeed, setSearchSeed] = useState(null);
  var [pageFocus, setPageFocus] = useState(null);
  var [draftSeed, setDraftSeed] = useState(null);
  var [dedupeOpen, setDedupeOpen] = useState(false);
  var [fileModal, setFileModal] = useState(null);
  var [addSource, setAddSource] = useState(null);
  var [kbDialog, setKbDialog] = useState(null);

  /* ------------------------------ 引用 ------------------------------ */
  var aliveRef = useIsMountedRef();
  var kbIdRef = useRef(kbId);
  kbIdRef.current = kbId;
  var activeJobRef = useRef(null);
  activeJobRef.current = activeJob;
  var searchSeedRef = useRef(null);
  searchSeedRef.current = searchSeed;
  var toastSeqRef = useRef(0);
  var toastTimersRef = useRef({});
  var mainRef = useRef(null);

  /* ------------------------- 小工具（闭包内） ------------------------- */
  function dismissToast(id) {
    if (toastTimersRef.current[id]) {
      clearTimeout(toastTimersRef.current[id]);
      delete toastTimersRef.current[id];
    }
    setToasts(function (list) { return list.filter(function (t) { return t.id !== id; }); });
  }

  function toast(tone, message, opts) {
    if (message == null || message === '') return;
    var t = (tone === 'success' || tone === 'error' || tone === 'info') ? tone : 'info';
    toastSeqRef.current += 1;
    var id = 't' + toastSeqRef.current;
    var o = asObject(opts);
    var action = null;
    if (o.action && typeof o.action.onClick === 'function') {
      action = { label: str(o.action.label) || '查看', onClick: o.action.onClick };
    }
    var item = { id: id, tone: t, message: String(message), action: action };
    setToasts(function (list) {
      var next = list.concat([item]);
      return next.length > 4 ? next.slice(next.length - 4) : next;
    });
    var ms = o.duration || (t === 'error' ? 6500 : (action ? 7500 : 4200));
    toastTimersRef.current[id] = setTimeout(function () {
      delete toastTimersRef.current[id];
      if (!aliveRef.current) return;
      setToasts(function (list) { return list.filter(function (x) { return x.id !== id; }); });
    }, ms);
  }

  function bumpVersion() {
    setVersion(function (v) { return v + 1; });
  }

  function mergeActive(next) {
    if (!next || !next.id) return;
    setActiveJob(function (prev) {
      if (!prev) return next;
      if (prev.id === next.id) {
        if (!isActiveJob(prev) && isActiveJob(next)) return prev;
        return next;
      }
      return isActiveJob(next) ? next : prev;
    });
  }

  function applyKbUpdate(patch, fallbackId) {
    var p = asObject(patch);
    var id = str(p.id) || str(fallbackId);
    if (!id) return false;
    setKbs(function (list) {
      var found = false;
      var next = list.map(function (x) {
        if (x.id !== id) return x;
        found = true;
        var merged = Object.assign({}, x);
        if (p.name != null && str(p.name)) merged.name = str(p.name);
        if (p.description != null) merged.description = str(p.description);
        if (p.storagePath != null && str(p.storagePath)) merged.storagePath = str(p.storagePath);
        if (p.counts && typeof p.counts === 'object' && Object.keys(p.counts).length) merged.counts = p.counts;
        merged.id = id;
        return merged;
      });
      if (!found) {
        var created = normalizeKbInfo(p);
        created.id = id;
        next = next.concat([created]);
      }
      return next;
    });
    return true;
  }

  /* --------------------------- 操作与跳转 --------------------------- */
  function navigate(id, params) {
    id = str(id) || 'overview';
    if (ZWBY_VIEW_IDS.indexOf(id) < 0) id = 'overview';
    var p = asObject(params);
    if (id === 'wiki') {
      setPageFocus({ slug: str(p.pageSlug), seq: p.seq || Date.now() });
    }
    if (id === 'search') {
      var q = str(searchInput).trim();
      var prevSeed = searchSeedRef.current;
      if (q && (!prevSeed || prevSeed.q !== q)) setSearchSeed({ q: q, seq: Date.now() });
    }
    if (id !== 'sources') setDedupeOpen(false);
    setFileModal(null);
    setNav(id);
  }

  function openWiki(slug) {
    navigate('wiki', { pageSlug: str(slug), seq: Date.now() });
  }

  function openDrafts(opts) {
    var o = asObject(opts);
    setDraftSeed({
      draftId: str(o.draftId || ''),
      kind: str(o.kind || ''),
      status: str(o.status || 'pending'),
      seq: Date.now()
    });
    setDedupeOpen(false);
    setFileModal(null);
    setNav('drafts');
  }

  function openAdd(mode) {
    setAddSource({ mode: mode === 'file' ? 'file' : 'directory' });
  }

  function openFile(fileId, path, quote, lineStart, lineEnd) {
    setFileModal({
      fileId: str(fileId || ''),
      path: str(path || ''),
      quote: str(quote || ''),
      startLine: lineStart == null ? null : lineStart,
      endLine: lineEnd == null ? null : lineEnd
    });
  }

  function openDedupeFromJob() {
    setDedupeOpen(true);
    setNav('sources');
  }

  function handleSearchSubmit() {
    var q = str(searchInput).trim();
    setSearchSeed({ q: q, seq: Date.now() });
    if (nav !== 'search') {
      setDedupeOpen(false);
      setFileModal(null);
      setNav('search');
    }
  }

  function handleSearchInput(v) {
    setSearchInput(str(v));
    if (nav === 'search') {
      /* 顶部搜索框与搜索视图是同一个查询：输入时同步种子，避免两处内容不一致 */
      setSearchSeed({ q: str(v), seq: Date.now() });
    }
  }

  function retryBoot() {
    setBoot({ loading: true, error: null });
    setBootTick(function (t) { return t + 1; });
  }

  function selectKb(id) {
    if (!id || id === kbIdRef.current) return;
    setKbId(id);
    writeStored('zwby.selectedKb', id);
    setNav('overview');
    setOverview(null);
    setOvError(null);
    setOvLoading(false);
    setActiveJob(null);
    setJobs([]);
    setJobPollError('');
    setSearchInput('');
    setSearchSeed(null);
    setPageFocus(null);
    setDraftSeed(null);
    setDedupeOpen(false);
    setFileModal(null);
    setAddSource(null);
    setKbDialog(null);
    setToasts(function () { return []; });
    bumpVersion();
  }

  function openNewKb() {
    setKbDialog({ mode: 'create', kb: null });
  }

  function handleKbSaved(knowledge, info) {
    var created = !!(info && info.created);
    var k = asObject(knowledge);
    var kid = str(k.id);
    var prevId = kbIdRef.current;
    setKbDialog(null);
    if (created) {
      if (kid) {
        applyKbUpdate(k, '');
        setKbId(kid);
        writeStored('zwby.selectedKb', kid);
        setNav('overview');
        setOverview(null);
        setOvError(null);
        setJobs([]);
        setActiveJob(null);
        setJobPollError('');
        setSearchInput('');
        setSearchSeed(null);
        setPageFocus(null);
        setDraftSeed(null);
        setDedupeOpen(false);
        setFileModal(null);
        setAddSource(null);
        toast('success', '知识库「' + (str(k.name) || (info && info.name) || '新知识库') + '」已创建，先添加一个数据来源吧');
      } else {
        setBootTick(function (t) { return t + 1; });
        toast('success', '知识库已创建');
      }
    } else {
      var patch = Object.keys(k).length ? Object.assign({}, k, { id: kid || prevId }) : { id: prevId, name: (info && info.name) || '' };
      applyKbUpdate(patch, prevId);
      toast('success', '知识库信息已保存');
    }
    bumpVersion();
  }

  function handleSettingsChanged(merged) {
    applyKbUpdate(merged, kbIdRef.current);
    bumpVersion();
  }

  function adoptJob(raw) {
    var j = withJobCurrent(normalizeJob(raw));
    if (!j || !j.id) return;
    setActiveJob(j);
    setJobPollError('');
    bumpVersion();
  }

  function refreshJobs() {
    setJobsNonce(function (n) { return n + 1; });
  }

  function retryOverview() {
    setOvNonce(function (n) { return n + 1; });
  }

  function softRefresh() {
    if (refreshing) return;
    setRefreshing(true);
    bumpVersion();
    setOvNonce(function (n) { return n + 1; });
    setJobsNonce(function (n) { return n + 1; });
  }

  function jobFinished(job) {
    if (!job) return;
    setJobPollError('');
    bumpVersion();
    var st = job.status;
    if (st === 'completed') {
      if (job.task === 'compile' || job.task === 'relate' || job.task === 'conflicts') {
        toast('success', jobLabel(job) + ' 已完成，AI 草稿已放入「待确认」', {
          action: { label: '查看草稿', onClick: function () { openDrafts({ status: 'pending' }); } }
        });
      } else {
        toast('success', jobLabel(job) + ' 已完成');
      }
    } else if (st === 'failed') {
      toast('error', jobLabel(job) + ' 未能完成：' + (msgOf(job.error) || '可查看任务面板后重试失败项'));
    } else if (st === 'cancelled') {
      toast('info', jobLabel(job) + ' 已取消，已完成的部分已保留');
    }
  }

  function handleJobAction(jobId, action) {
    var id = kbIdRef.current;
    return api.jobAction(kbIdRef.current, jobId, action).then(function (d) {
      var data = asObject(d);
      var j = withJobCurrent(normalizeJob(data.job || data));
      if (j && j.id) {
        j.items = asArray(data.items || j.items);
      }
      if (j && j.id && kbIdRef.current === id) {
        if (isActiveJob(j)) setActiveJob(j);
        else setActiveJob(function (prev) { return prev && prev.id === j.id ? j : prev; });
        setJobs(function (list) { return list.map(function (x) { return x.id === j.id ? j : x; }); });
        if (!isActiveJob(j)) bumpVersion();
      } else if (kbIdRef.current === id) {
        bumpVersion();
      }
      return j;
    }).catch(function (e) {
      if (kbIdRef.current === id) {
        var verb = action === 'pause' ? '暂停' : (action === 'resume' ? '继续' : (action === 'skip' ? '跳过失败项' : '取消'));
        toast('error', (action === 'skip' ? verb + '失败：' : verb + '任务失败：') + errText(e));
      }
      throw e;
    });
  }

  /* ------------------------------ 副作用 ------------------------------ */

  /* 1) 启动：拉取知识库列表、默认模型与限制 */
  useEffect(function () {
    var alive = true;
    setBoot({ loading: true, error: null });
    api.bootstrap().then(function (d) {
      if (!alive) return;
      var data = asObject(d);
      var list = [];
      asArray(data.knowledgeBases).forEach(function (k) {
        var info = normalizeKbInfo(k);
        if (info.id) list.push(info);
      });
      setKbs(list);
      var m = asObject(data.model);
      setModel(m && (m.provider || m.model) ? m : null);
      setLimits(asObject(data.limits));
      setBoot({ loading: false, error: null });
      setKbId(function (prev) {
        if (prev && list.some(function (k) { return k.id === prev; })) return prev;
        return list.length ? list[0].id : '';
      });
    }).catch(function (e) {
      if (!alive) return;
      setBoot({ loading: false, error: e });
    });
    return function () { alive = false; };
  }, [bootTick]);

  /* 2) 记住上次选择的知识库与视图 */
  useEffect(function () {
    if (kbId) writeStored('zwby.selectedKb', kbId);
  }, [kbId]);
  useEffect(function () {
    writeStored('zwby.nav', nav);
  }, [nav]);

  /* 3) 概览（统计、最近更新、当前任务） */
  useEffect(function () {
    if (!kbId) {
      setOverview(null);
      setOvLoading(false);
      setOvError(null);
      return undefined;
    }
    var alive = true;
    setOvLoading(true);
    api.overview(kbId).then(function (d) {
      if (!alive) return;
      var norm = normalizeOverviewPayload(d);
      setOverview(norm);
      setOvError(null);
      setOvLoading(false);
      if (norm.activeJob) mergeActive(norm.activeJob);
    }).catch(function (e) {
      if (!alive) return;
      setOvError(e);
      setOvLoading(false);
    });
    return function () { alive = false; };
  }, [kbId, version, ovNonce]);

  /* 4) 最近任务（最近 8 个） */
  useEffect(function () {
    if (!kbId) {
      setJobs([]);
      return undefined;
    }
    var alive = true;
    api.jobs(kbId, 8).then(function (d) {
      if (!alive) return;
      var data = asObject(d);
      var list = [];
      asArray(data.jobs).forEach(function (x) {
        var j = withJobCurrent(normalizeJob(x));
        if (j && j.id) list.push(j);
      });
      setJobs(list);
      if (data.activeJob) mergeActive(withJobCurrent(normalizeJob(data.activeJob)));
    }).catch(function (e) {
      if (!alive) return;
      if (e && e.code === 'JOB_NOT_FOUND') return;
      /* 任务列表加载失败不阻塞主界面：AI 面板自身会展示错误并提供刷新 */
    });
    return function () { alive = false; };
  }, [kbId, version, jobsNonce]);

  /* 5) 刷新按钮的短暂 loading 态 */
  useEffect(function () {
    if (!refreshing) return undefined;
    var t = setTimeout(function () {
      if (aliveRef.current) setRefreshing(false);
    }, 900);
    return function () { clearTimeout(t); };
  }, [refreshing]);

  /* 6) 卸载时清理全部 Toast 定时器 */
  useEffect(function () {
    var timers = toastTimersRef.current;
    return function () {
      Object.keys(timers).forEach(function (k) { clearTimeout(timers[k]); });
    };
  }, []);

  /* 7) 切换视图 / 知识库时把内容区滚回顶部 */
  useEffect(function () {
    if (mainRef.current) {
      try { mainRef.current.scrollTop = 0; } catch (e) { /* 忽略 */ }
    }
  }, [nav, kbId]);

  /* 8) 顶层 AI 任务轮询：不随子视图切换而中断 */
  var activeJobId = activeJob && activeJob.id ? str(activeJob.id) : '';
  var activeJobLive = !!(activeJob && isActiveJob(activeJob));
  var jobLiveKey = activeJobId ? (activeJobId + ':' + (activeJobLive ? 'live' : 'done')) : '';

  useEffect(function () {
    if (!kbId || !activeJobId || !activeJobLive) return undefined;
    var alive = true;
    var stopped = false;
    var timer = null;
    var fails = 0;
    var authKb = kbId;
    var authJob = activeJobId;

    function schedule(delay) {
      if (stopped || !alive) return;
      timer = setTimeout(tick, delay);
    }

    function tick() {
      if (stopped || !alive) return;
      api.job(authKb, authJob).then(function (d) {
        if (stopped || !alive) return;
        var data = asObject(d);
        var j = withJobCurrent(normalizeJob(data.job || data));
        if (!j || !j.id) {
          var prev = activeJobRef.current;
          j = withJobCurrent(normalizeJob(Object.assign({}, prev || {}, { id: authJob })));
        }
        if (data.items) j.items = asArray(data.items);
        else j.items = asArray(j.items);
        fails = 0;
        if (kbIdRef.current !== authKb) return;
        setJobPollError('');
        var prevJob = activeJobRef.current;
        var stale = prevJob && prevJob.id === j.id && !isActiveJob(prevJob) && isActiveJob(j);
        if (stale) return; /* 本地已经拿到终态：忽略迟到的旧响应，结束轮询 */
        if (!prevJob || prevJob.id !== j.id || isActiveJob(prevJob) || isActiveJob(j)) {
          setActiveJob(j);
        }
        if (!isActiveJob(j)) {
          jobFinished(j);
          return;
        }
        schedule(j.status === 'paused' ? 1300 : 750);
      }).catch(function (e) {
        if (stopped || !alive || isAbortError(e)) return;
        if (e && (e.code === 'JOB_NOT_FOUND' || e.code === 'NOT_FOUND' || e.status === 404)) {
          if (kbIdRef.current === authKb) {
            setActiveJob(function (prev) { return prev && prev.id === authJob ? null : prev; });
            setJobPollError('');
            bumpVersion();
            toast('info', '这个任务已不存在，可能已被清理');
          }
          return;
        }
        fails += 1;
        if (kbIdRef.current === authKb) {
          setJobPollError(errText(e));
          if (fails === 2) toast('error', '获取任务进度失败，正在自动重试：' + errText(e));
        }
        schedule(Math.min(1200 + fails * 500, 4000));
      });
    }

    schedule(300);
    return function () {
      stopped = true;
      alive = false;
      if (timer) clearTimeout(timer);
    };
  }, [kbId, jobLiveKey]);

  /* ------------------------------ 渲染 ------------------------------ */
  var currentKb = null;
  for (var ki = 0; ki < kbs.length; ki++) {
    if (kbs[ki].id === kbId) { currentKb = kbs[ki]; break; }
  }
  var pendingCount = overview
    ? num(overview.counts.pendingDrafts, 0)
    : (currentKb && currentKb.counts ? firstNum(currentKb.counts.draftsPending, currentKb.counts.pending, 0) : 0);

  var kbDialogNode = kbDialog ? h(KbFormDialog, {
    key: 'kb-' + kbDialog.mode + '-' + (kbDialog.kb ? kbDialog.kb.id : 'new'),
    mode: kbDialog.mode,
    kb: kbDialog.kb,
    onClose: function () { setKbDialog(null); },
    onSaved: handleKbSaved
  }) : null;

  var addSourceNode = addSource && currentKb ? h(AddSourceDialog, {
    key: 'add-' + addSource.mode,
    kbId: currentKb.id,
    initialMode: addSource.mode,
    toast: toast,
    onChanged: bumpVersion,
    onClose: function () { setAddSource(null); }
  }) : null;

  var fileModalNode = fileModal ? h(FileModal, {
    key: 'filemodal-' + fileModal.fileId + '-' + (fileModal.startLine == null ? '' : fileModal.startLine),
    kbId: kbId,
    fileId: fileModal.fileId,
    pathFallback: fileModal.path,
    quote: fileModal.quote,
    lineStart: fileModal.startLine,
    lineEnd: fileModal.endLine,
    onClose: function () { setFileModal(null); }
  }) : null;

  var toastsNode = h(Toasts, { toasts: toasts, onDismiss: dismissToast });

  /* 引导中：只有还没有任何知识库数据时才显示全屏载入态 */
  if (boot.loading && !kbs.length) {
    return h('div', { className: 'zwby-app', 'data-zwby': 'boot' },
      h('div', { className: 'zwby-boot', role: 'status', 'aria-live': 'polite' },
        h('span', { className: 'zwby-boot__mark' }, h(KbIcon, { size: 28 })),
        h('div', { className: 'zwby-boot__brand' }, '知无不言'),
        h('div', { className: 'zwby-boot__line' }, h(Spinner), '正在整理你的知识库…')
      )
    );
  }

  if (boot.error && !kbs.length) {
    return h('div', { className: 'zwby-app', 'data-zwby': 'boot-error' },
      h('div', { className: 'zwby-boot' },
        h('div', { className: 'zwby-boot__panel', role: 'alert' },
          h('span', { className: 'zwby-boot__mark zwby-boot__mark--err' }, h(Icon, { name: 'alertCircle', size: 24 })),
          h('div', { className: 'zwby-boot__brand' }, '无法载入知无不言'),
          h('p', {}, errText(boot.error)),
          h('button', { type: 'button', className: 'zwby-btn zwby-btn--primary', onClick: retryBoot }, h(Icon, { name: 'refresh', size: 15 }), '重新载入')
        )
      )
    );
  }

  /* 空状态：还没有任何知识库 */
  if (!kbs.length) {
    return h('div', { className: 'zwby-app', 'data-zwby': 'welcome' },
      h(Welcome, { onCreate: openNewKb }),
      kbDialogNode,
      toastsNode
    );
  }

  /* 有知识库但选中项尚未就绪（极短暂的过渡） */
  if (!currentKb) {
    return h('div', { className: 'zwby-app', 'data-zwby': 'boot' },
      h('div', { className: 'zwby-boot', role: 'status', 'aria-live': 'polite' },
        h('span', { className: 'zwby-boot__mark' }, h(KbIcon, { size: 28 })),
        h('div', { className: 'zwby-boot__line' }, h(Spinner), '正在打开知识库…')
      )
    );
  }

  var viewNode = null;
  if (nav === 'overview') {
    viewNode = h(OverviewView, {
      kb: currentKb,
      overview: overview,
      pendingCount: pendingCount,
      activeJob: activeJob,
      loading: ovLoading,
      error: ovError,
      onRetry: retryOverview,
      onNavigate: navigate,
      onOpenDrafts: openDrafts,
      onAdd: openAdd,
      onOpenWiki: openWiki,
      onOpenFile: openFile,
      onRefresh: softRefresh,
      refreshing: refreshing
    });
  } else if (nav === 'sources') {
    viewNode = h(SourcesView, {
      kbId: kbId,
      version: version,
      toast: toast,
      onChanged: bumpVersion,
      onAdd: openAdd,
      onOpenFile: openFile,
      dedupeOpen: dedupeOpen,
      onDedupeClose: function () { setDedupeOpen(false); }
    });
  } else if (nav === 'ai') {
    viewNode = h(AITaskView, {
      kbId: kbId,
      model: model,
      version: version,
      overview: overview,
      activeJob: activeJob,
      jobs: jobs,
      toast: toast,
      pendingCount: pendingCount,
      onAdoptJob: adoptJob,
      onJobAction: handleJobAction,
      onRefreshJobs: refreshJobs,
      onNavigate: navigate,
      onOpenDedupe: openDedupeFromJob,
      onOpenDrafts: openDrafts
    });
  } else if (nav === 'wiki') {
    viewNode = h(WikiView, {
      kbId: kbId,
      version: version,
      toast: toast,
      onChanged: bumpVersion,
      focusSlug: pageFocus ? str(pageFocus.slug) : '',
      focusSeq: pageFocus ? pageFocus.seq : 0,
      onNavigate: navigate
    });
  } else if (nav === 'search') {
    viewNode = h(SearchView, {
      kbId: kbId,
      version: version,
      toast: toast,
      initialQuery: searchSeed ? str(searchSeed.q) : '',
      searchSeq: searchSeed ? searchSeed.seq : 0,
      onOpenWiki: openWiki,
      onOpenDrafts: openDrafts,
      onNavigate: navigate
    });
  } else if (nav === 'drafts') {
    viewNode = h(DraftsView, {
      kbId: kbId,
      version: version,
      toast: toast,
      onChanged: bumpVersion,
      onNavigate: navigate,
      initial: draftSeed ? { draftId: draftSeed.draftId, kind: draftSeed.kind, status: draftSeed.status } : null,
      initialSeq: draftSeed ? draftSeed.seq : 0
    });
  } else if (nav === 'settings') {
    viewNode = h(SettingsView, {
      kb: currentKb,
      limits: limits,
      toast: toast,
      onChanged: handleSettingsChanged
    });
  }

  return h('div', { className: 'zwby-app', 'data-zwby': 'ready', 'data-nav': nav },
    h(Topbar, {
      currentKb: currentKb,
      kbs: kbs,
      activeJob: activeJobLive ? activeJob : null,
      pendingCount: pendingCount,
      nav: nav,
      searchInput: searchInput,
      refreshing: refreshing,
      onNavigate: navigate,
      onSelectKb: selectKb,
      onNewKb: openNewKb,
      onSearchInput: handleSearchInput,
      onSearchSubmit: handleSearchSubmit,
      onRefresh: softRefresh
    }),
    h('div', { className: 'zwby-main', ref: mainRef },
      (jobPollError && activeJobLive) ? h('div', { className: 'zwby-pollbar' },
        h(Banner, {
          tone: 'warn',
          icon: 'alertTriangle',
          title: '任务进度暂时无法更新',
          actions: h('button', {
            type: 'button',
            className: 'zwby-btn zwby-btn--outline zwby-btn--sm',
            onClick: function () { setJobPollError(''); bumpVersion(); }
          }, h(Icon, { name: 'refresh', size: 13 }), '立即重试')
        }, '正在自动重试：' + jobPollError)
      ) : null,
      viewNode
    ),
    kbDialogNode,
    addSourceNode,
    fileModalNode,
    toastsNode
  );
}



    /* =====================================================================
     * 插件导出
     * ===================================================================== */

    var plugin = {
      isPlugin: true,
      inject: ['slots'],
      apply: function (ctx) {
        if (typeof document !== 'undefined') ensureStyle();
        ctx.slots.inject('sidebar.panellist', function () {
          return ctx.slots.register({ name: 'sidebar.panellist', id: 'intheloop', order: 7, label: function () { return '知识库'; } }, KbIcon);
        });
        ctx.slots.inject('main', function () {
          return ctx.slots.register({ name: 'main', key: 'intheloop' }, KnowledgeApp);
        });
      }
    };

    return plugin;
  }
});

/* ============================================================
 * deadclick.js —— 4.4.0 死点击计数（C1）
 *
 * 判定：
 *   点击后 800ms 内 DOM / 路由 / 滚动都没变化 → suspect（疑似，不进 Top5）
 *   2s 内仍然没有任何变化              → dead（确认，进 Top5）
 *   任一信号命中即算“有响应”：
 *     1. MutationObserver 看到结构、类名、属性、文本变化
 *     2. history.pushState/replaceState/popstate/hashchange
 *     3. 页面滚动
 *
 * 白名单（不记）：输入框、媒体、播放器容器、[data-no-deadclick]
 * 只记“看起来能点”的元素，避免把正文点击算进来。
 *
 * 存储：localStorage['lvDeadV1']，按 sel 聚合，最多 80 个选择器。
 * 只在本机，不上传，不参与任何决策。
 *
 * 兼容 Chromium 74：不用可选链、空值合并、箭头函数、Array.at。
 * ============================================================ */
(function () {
  'use strict';
  if (window.LVDeadClick) return;

  var K = 'lvDeadV1';
  var MAX = 80;
  var SOFT = 800;
  var HARD = 2000;

  var lastMut = 0;
  var lastScroll = 0;
  var routeSeq = 0;
  var seq = 0;
  var started = false;

  function on() {
    try { return window.LVFlags ? LVFlags.get('deadclick') : true; } catch (e) { return true; }
  }
  function read() {
    try {
      var j = JSON.parse(localStorage.getItem(K) || 'null');
      if (j && j.items) return j;
    } catch (e) {}
    return { v: 1, at: 0, items: {} };
  }
  function save(d) {
    try { localStorage.setItem(K, JSON.stringify(d)); } catch (e) {}
  }
  function now() { return Date.now(); }

  /* ---------------- 页面名 ---------------- */
  var PAGE_NAMES = {
    'page-home': '首页',
    'page-search': '搜索',
    'page-settings': '设置',
    'page-history': '历史',
    'page-favorites': '收藏',
    'page-category-view': '分类',
    'page-detail': '详情'
  };
  function pageName() {
    try {
      if (/player\.html/.test(location.pathname || '')) return '播放';
      var els = document.querySelectorAll('.page-content');
      for (var i = 0; i < els.length; i++) {
        var el = els[i];
        if (!el || el.classList.contains('hidden')) continue;
        var n = PAGE_NAMES[el.id];
        if (n) return n;
      }
    } catch (e) {}
    return '首页';
  }

  /* ---------------- 选择器 / 文案 ---------------- */
  var ATTRS = ['data-toggle', 'data-wtoggle', 'data-flag', 'data-more', 'data-wmore',
    'data-act', 'data-action', 'data-fsdir', 'data-web', 'data-id'];
  function selOf(el) {
    if (!el || el.nodeType !== 1) return '';
    if (el.id) return '#' + el.id;
    for (var i = 0; i < ATTRS.length; i++) {
      var v = el.getAttribute ? el.getAttribute(ATTRS[i]) : '';
      if (v) return el.tagName.toLowerCase() + '[' + ATTRS[i] + '="' + String(v).slice(0, 40) + '"]';
    }
    var cls = '';
    try {
      var raw = String(el.className || '').trim();
      if (raw) cls = '.' + raw.split(/\s+/)[0];
    } catch (e) {}
    var s = el.tagName.toLowerCase() + cls;
    if (s === 'div') {
      /* 纯 div 不给 nth-of-type，避免导出里出现一堆 div:nth-of-type(7) */
      var p = el.parentNode;
      if (p && p.id) s = '#' + p.id + ' > div';
    }
    return s;
  }
  function labelOf(el) {
    try {
      var t = el.getAttribute('aria-label') || el.getAttribute('title') || '';
      if (!t) t = String(el.textContent || '').replace(/\s+/g, ' ').trim();
      if (!t) t = el.tagName.toLowerCase();
      return t.slice(0, 16);
    } catch (e) { return '元素'; }
  }
  function isTv() {
    try { return !!(window.LVFlags && LVFlags.isTv && LVFlags.isTv()); } catch (e) { return false; }
  }

  /* ---------------- 白名单 ---------------- */
  function skip(el) {
    if (!el || el.nodeType !== 1) return true;
    if (!el.closest) return false;
    if (el.closest('[data-no-deadclick],input,textarea,select,[contenteditable="true"]')) return true;
    if (el.closest('video,audio,.dplayer,#player,#lvDplayer')) return true;
    return false;
  }
  var CAND = 'button,a,[role="button"],[onclick],[data-action],[data-toggle],[data-wtoggle],' +
    '[data-flag],[data-more],[data-wmore],[data-act],[data-fsdir],[data-web],.lvf-card,.lv-src-row,.tab';
  function candidate(el) {
    try { return el.closest(CAND); } catch (e) { return null; }
  }

  /* ---------------- 记录 ---------------- */
  function bump(sel, label, page, level) {
    var d = read();
    var it = d.items[sel];
    if (!it) {
      it = d.items[sel] = { sel: sel, el: label, page: page, suspect: 0, dead: 0, last: 0 };
    }
    it.el = label || it.el;
    it.page = page || it.page;
    if (level === 'suspect') it.suspect++;
    else {
      it.dead++;
      if (it.suspect > 0) it.suspect--;
    }
    it.last = now();
    d.at = it.last;
    var keys = Object.keys(d.items);
    if (keys.length > MAX) {
      keys.sort(function (a, b) { return (d.items[a].last || 0) - (d.items[b].last || 0); });
      while (keys.length > MAX) {
        var k = keys.shift();
        delete d.items[k];
      }
    }
    save(d);
    try { if (window.LVDiagDirty) LVDiagDirty.flush(); } catch (e) {}
  }
  function soften(sel) {
    var d = read();
    var it = d.items[sel];
    if (!it || it.suspect <= 0) return;
    it.suspect--;
    save(d);
  }

  /* ---------------- 点击 ---------------- */
  function bindClick() {
    document.addEventListener('click', function (e) {
      if (!on()) return;
      var el = e.target;
      if (!el || skip(el)) return;
      var node = candidate(el);
      if (!node) return;
      var sel = selOf(node);
      if (!sel) return;
      var label = labelOf(node);
      var page = pageName();
      var id = ++seq;
      var t0 = now();
      var mut0 = lastMut;
      var scroll0 = lastScroll;
      var route0 = routeSeq;

      function responded() {
        if (lastMut > t0) return true;
        if (lastScroll > t0) return true;
        if (routeSeq !== route0) return true;
        return false;
      }
      var recorded = '';

      setTimeout(function () {
        if (responded()) return;
        bump(sel, label, page, 'suspect');
        recorded = 'suspect';
        /* 过了 800ms 才响应（比如 1s 后才 toast）：把刚才的疑似的扣回来 */
        setTimeout(function () {
          if (recorded === 'suspect' && responded()) {
            soften(sel);
            recorded = '';
          }
        }, HARD - SOFT);
      }, SOFT);

      setTimeout(function () {
        if (recorded === 'dead') return;
        if (responded()) {
          if (recorded === 'suspect') { soften(sel); recorded = ''; }
          return;
        }
        if (recorded !== 'dead') {
          bump(sel, label, page, 'dead');
          recorded = 'dead';
        }
      }, HARD);
    }, true);
  }

  /* ---------------- 生命信号 ---------------- */
  function bindSignals() {
    try {
      if (window.MutationObserver) {
        var mo = new MutationObserver(function () { lastMut = now(); });
        mo.observe(document.documentElement, {
          subtree: true, childList: true, attributes: true, characterData: true
        });
      }
    } catch (e) {}
    try {
      window.addEventListener('scroll', function () { lastScroll = now(); }, true);
    } catch (e) {}
    try {
      var ps = history.pushState;
      var rs = history.replaceState;
      history.pushState = function () { routeSeq++; return ps.apply(history, arguments); };
      history.replaceState = function () { routeSeq++; return rs.apply(history, arguments); };
      window.addEventListener('popstate', function () { routeSeq++; });
      window.addEventListener('hashchange', function () { routeSeq++; });
    } catch (e2) {}
  }

  /* ---------------- 汇总 ---------------- */
  function top(n) {
    var d = read();
    var arr = [];
    for (var k in d.items) {
      if (!d.items.hasOwnProperty(k)) continue;
      arr.push(d.items[k]);
    }
    arr.sort(function (a, b) {
      if ((b.dead || 0) !== (a.dead || 0)) return (b.dead || 0) - (a.dead || 0);
      return (b.suspect || 0) - (a.suspect || 0);
    });
    return arr.slice(0, n || 5);
  }
  function summary() {
    var d = read();
    var dead = 0, suspect = 0, sels = 0;
    for (var k in d.items) {
      if (!d.items.hasOwnProperty(k)) continue;
      sels++;
      dead += d.items[k].dead || 0;
      suspect += d.items[k].suspect || 0;
    }
    return { at: d.at || 0, sels: sels, dead: dead, suspect: suspect, top: top(5) };
  }
  function line() {
    var s = summary();
    if (!s.dead && !s.suspect) return '';
    var parts = [];
    for (var i = 0; i < s.top.length; i++) {
      var it = s.top[i];
      var c = (it.dead || 0) > 0 ? it.dead : it.suspect;
      var tag = (it.dead || 0) > 0 ? '×' : '疑似×';
      parts.push((it.el || it.sel) + ' ' + tag + c);
    }
    return parts.join(' · ');
  }
  function dump() {
    try { return JSON.stringify(read()); } catch (e) { return '{}'; }
  }
  function clear() {
    try { localStorage.removeItem(K); } catch (e) {}
  }
  function start() {
    if (started) return;
    started = true;
    bindSignals();
    bindClick();
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }

  window.LVDeadClick = {
    summary: summary,
    top: top,
    line: line,
    dump: dump,
    clear: clear,
    selOf: selOf,
    _isTv: isTv
  };
})();

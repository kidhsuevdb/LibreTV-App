/* ============================================================
 * 性能埋点 v1（4.1.0）
 *
 * 只采三个动作：起播、换源、卡顿。不采片名、不采 URL、不采搜索词。
 * 存 localStorage['lvPerfV1']，环形 300 条 / ≤256KB，默认开（lvFlags.perf=false 可关）。
 * 导出：设置 → 关于 → 性能诊断 → 复制 JSON。
 *
 * 时间基准：performance.timeOrigin + performance.now()，跨文档可比。
 * 兼容 Chromium 74：不用可选链、不用空值合并。
 * ============================================================ */
(function () {
  'use strict';
  if (window.LVPerf) return;

  var K = 'lvPerfV1';
  var K_FLAGS = 'lvFlags';
  var K_DID = 'lvDid';
  var MAX = 300;
  var MAX_BYTES = 256 * 1024;

  function now() {
    try {
      if (window.performance && performance.timeOrigin && performance.now) {
        return performance.timeOrigin + performance.now();
      }
    } catch (e) {}
    return Date.now();
  }
  function readJSON(k, dft) {
    try {
      var v = JSON.parse(localStorage.getItem(k) || 'null');
      return v === null ? dft : v;
    } catch (e) { return dft; }
  }
  function writeJSON(k, v) {
    try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {}
  }
  function enabled() {
    var f = readJSON(K_FLAGS, {}) || {};
    return f.perf !== false;
  }
  function did() {
    var d = localStorage.getItem(K_DID);
    if (!d) {
      d = Math.random().toString(36).slice(2, 10);
      try { localStorage.setItem(K_DID, d); } catch (e) {}
    }
    return d;
  }
  function sid() {
    try {
      var s = sessionStorage.getItem('lvPerfSid');
      if (!s) {
        s = Math.random().toString(36).slice(2, 8);
        sessionStorage.setItem('lvPerfSid', s);
      }
      return s;
    } catch (e) { return 'x'; }
  }
  function bucket() {
    try {
      var c = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
      if (!c) return '';
      var t = c.effectiveType || '';
      var d = c.downlink ? (Math.round(c.downlink * 10) / 10) : '';
      return t + (d !== '' ? ('|' + d) : '');
    } catch (e) { return ''; }
  }

  var cur = null;
  var playedOnce = false;
  var lastMark = 0;
  var sw = null;
  var stallAt = 0;

  function push(ev) {
    if (!enabled()) return;
    try {
      var list = readJSON(K, []);
      if (!Array.isArray(list)) list = [];
      list.push(ev);
      if (list.length > MAX) list = list.slice(list.length - MAX);
      var s = JSON.stringify(list);
      if (s.length > MAX_BYTES) {
        /* 超了就从最旧的丢，直到回到预算内 */
        while (list.length > 1 && JSON.stringify(list).length > MAX_BYTES) list.shift();
      }
      writeJSON(K, list);
    } catch (e) {}
  }

  /* 点集数时调用：把点击时刻写进 sessionStorage，播放页读它算 nav */
  function click(ctx) {
    if (!enabled()) return;
    try {
      sessionStorage.setItem('lvPerfClick', JSON.stringify({
        at: now(),
        id: (ctx && ctx.id) || '',
        title: (ctx && ctx.title) || '',
        source: (ctx && ctx.source) || ''
      }));
    } catch (e) {}
  }

  /* 播放页第一行调用 */
  function boot() {
    if (!enabled()) return;
    var clickInfo = null;
    try { clickInfo = JSON.parse(sessionStorage.getItem('lvPerfClick') || 'null'); } catch (e) {}
    var swInfo = null;
    try { swInfo = JSON.parse(sessionStorage.getItem('lvPerfSwitch') || 'null'); } catch (e) {}
    try { sessionStorage.removeItem('lvPerfSwitch'); } catch (e) {}
    var t0 = (swInfo && swInfo.at) || (clickInfo && clickInfo.at) || now();
    cur = {
      v: 1, ts: Math.round(t0), sid: sid(), did: did(),
      id: (swInfo && swInfo.id) || (clickInfo && clickInfo.id) || '',
      source: (swInfo && swInfo.source) || (clickInfo && clickInfo.source) || '',
      bucket: bucket(),
      kind: swInfo ? 'switch' : 'play',
      ph: {},
      bytes: 0, dur: 0, stall: 0, err: ''
    };
    lastMark = t0;
    cur.ph.nav = Math.round(now() - t0);
    lastMark = now();
  }

  function mark(name) {
    if (!cur) return;
    try {
      var n = now();
      cur.ph[name] = Math.round(n - lastMark);
      lastMark = n;
    } catch (e) {}
  }

  function frag(data) {
    if (!cur) return;
    try {
      mark('frag');
      var st = data && data.frag && data.frag.stats;
      if (st && st.loaded) cur.bytes = st.loaded;
      if (data && data.frag && data.frag.duration) cur.dur = data.frag.duration;
    } catch (e) {}
  }

  function finish(err) {
    if (!cur) return;
    try {
      cur.ttff = Math.round(now() - cur.ts);
      if (err) cur.err = String(err);
      push(cur);
      cur = null;
      playedOnce = true;
    } catch (e) {}
  }

  function switchStart(ctx) {
    if (!enabled()) return;
    sw = { at: now(), id: (ctx && ctx.id) || '', source: (ctx && ctx.source) || '' };
    try { sessionStorage.setItem('lvPerfSwitch', JSON.stringify(sw)); } catch (e) {}
  }

  function switchDone() {
    if (!sw) return;
    var ev = {
      v: 1, ts: Math.round(sw.at), sid: sid(), did: did(),
      id: sw.id, source: sw.source, bucket: bucket(),
      kind: 'switch', ttff: Math.round(now() - sw.at), ph: {}, bytes: 0, dur: 0, stall: 0, err: ''
    };
    push(ev);
    sw = null;
  }

  function stallStart() {
    if (!enabled() || !playedOnce) return;
    if (!stallAt) stallAt = now();
  }
  function stallEnd() {
    if (!stallAt) return;
    var ms = Math.round(now() - stallAt);
    stallAt = 0;
    if (ms < 300) return;
    push({
      v: 1, ts: Math.round(now() - ms), sid: sid(), did: did(), id: '', source: '',
      bucket: bucket(), kind: 'stall', ttff: 0, ph: {}, bytes: 0, dur: 0, stall: ms, err: ''
    });
  }

  function dump() {
    try { return JSON.stringify(readJSON(K, [])); } catch (e) { return '[]'; }
  }
  function clear() {
    try { localStorage.removeItem(K); } catch (e) {}
  }

  window.LVPerf = {
    click: click, boot: boot, mark: mark, frag: frag, finish: finish,
    switchStart: switchStart, switchDone: switchDone,
    stallStart: stallStart, stallEnd: stallEnd,
    dump: dump, clear: clear, enabled: enabled
  };
})();

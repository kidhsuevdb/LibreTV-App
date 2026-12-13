/* ============================================================
 * 性能埋点 v2（4.2.0）
 *
 * 事件（kind）：
 *   attempt         起播 / 换源开始（成功率的分母），of=play|switch
 *   play / switch   完成：ok=1 有画面；ok=0 失败（err 记原因）
 *   abort           起播被中止（用户退出，不计入分母）
 *   stall           卡顿（每段 ≥300ms）
 *   search          一次搜索汇总：t_first_backend / t_first_paint / t_all / ph
 *   search_backend  单源明细：ms / 状态 / http 状态码
 *   detail          点卡 → 详情可点：t_ready / hops
 *   nav             进页面：冷启到首帧（t_dom）
 *
 * 存 localStorage['lvPerfV1']，环形 300 条 / ≤256KB，默认开（lvFlags.perf=false 可关）。
 * 导出：设置 → 关于 → 性能诊断（手机复制 JSON、两端都上屏摘要）。
 * 兼容 Chromium 74：不用可选链、不用空值合并。
 * ============================================================ */
(function () {
  'use strict';
  if (window.LVPerf) return;

  var K = 'lvPerfV1';
  var K_FLAGS = 'lvFlags';
  var K_DID = 'lvDid';
  var MAX = 600;
  var MAX_BYTES = 256 * 1024;
  /* 页面加载离点击超过这个时间，就不再当成一次换源（防 4.1.1 那种 25s nav） */
  var STALE_MS = 15000;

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
  function ver() {
    /* SITE_CONFIG 是顶层 const，不在 window 上，写成 window.SITE_CONFIG 永远是空 */
    try { return (typeof SITE_CONFIG !== 'undefined' && SITE_CONFIG && SITE_CONFIG.version) || ''; } catch (e) { return ''; }
  }
  function flagSnap() {
    try { return window.LVFlags && LVFlags.all ? LVFlags.all() : {}; } catch (e) { return {}; }
  }
  function base() {
    return { ver: ver(), sid: sid(), did: did(), bucket: bucket(), flags: flagSnap() };
  }
  function aid() {
    return 'a' + Math.random().toString(36).slice(2, 8);
  }

  function push(ev) {
    if (!enabled()) return;
    try {
      var list = readJSON(K, []);
      if (!Array.isArray(list)) list = [];
      var o = base();
      for (var k in o) { if (ev[k] === undefined || ev[k] === '') ev[k] = o[k]; }
      list.push(ev);
      if (list.length > MAX) list = list.slice(list.length - MAX);
      var s = JSON.stringify(list);
      if (s.length > MAX_BYTES) {
        /* 超了就从最旧的丢，直到回到预算内 */
        while (list.length > 1 && JSON.stringify(list).length > MAX_BYTES) list.shift();
      }
      writeJSON(K, list);
      rollup(ev);
    } catch (e) {}
  }

  /* ---------------- 30 天日汇总 ----------------
     原始环形只有 600 条，跑几天就被挤掉；日汇总只留每天的分位数样本
     （搜索/起播最多各 30 个、详情 15 个）和计数，用来跨版本看趋势。
     不参与任何决策，只给「高级诊断 / 体检卡」读。 */
  var K_DAYS = 'lvPerfDays';
  var DAY_KEEP = 30;
  function bjDay(ts) {
    try { return new Date(Number(ts) + 8 * 3600 * 1000).toISOString().slice(0, 10); } catch (e) { return ''; }
  }
  function rollup(ev) {
    if (!ev) return;
    var day = bjDay(ev.ts || now());
    if (!day) return;
    var days = readJSON(K_DAYS, {}) || {};
    var d = days[day];
    if (!d) d = days[day] = { se: [], tt: [], det: [], ok: 0, fail: 0, ab: 0, st: 0 };
    if (ev.kind === 'search' && ev.t_first_paint) { d.se.push(ev.t_first_paint); if (d.se.length > 30) d.se.shift(); }
    if (ev.kind === 'play' || ev.kind === 'switch') {
      if (ev.ok === 0) d.fail++;
      else if (ev.ttff) { d.ok++; d.tt.push(ev.ttff); if (d.tt.length > 30) d.tt.shift(); }
    }
    if (ev.kind === 'abort') d.ab++;
    if (ev.kind === 'stall') d.st++;
    if (ev.kind === 'detail' && ev.t_ready) { d.det.push(ev.t_ready); if (d.det.length > 15) d.det.shift(); }
    var keys = Object.keys(days).sort();
    while (keys.length > DAY_KEEP) delete days[keys.shift()];
    writeJSON(K_DAYS, days);
  }
  function days() { return readJSON(K_DAYS, {}) || {}; }

  /* ---------------- 起播 / 换源 ---------------- */
  var cur = null;
  var playedOnce = false;
  var lastMark = 0;
  var sw = null;
  var stallAt = 0;

  function beginAttempt(of, t0, ctx) {
    var id = aid();
    ctx = ctx || {};
    push({
      kind: 'attempt', of: of, a: id, ts: Math.round(t0),
      id: ctx.id || '', source: ctx.source || '', src: ctx.src || ''
    });
    cur = {
      kind: of, ts: Math.round(t0), a: id,
      id: ctx.id || '', source: ctx.source || '', src: ctx.src || '',
      ph: {}, bytes: 0, dur: 0, stall: 0, err: ''
    };
    lastMark = t0;
    cur.ph.nav = Math.round(now() - t0);
    lastMark = now();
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
    /* 陈旧标记：隔了 15s 以上才加载，说明不是这次换源，退回按普通起播算 */
    if (swInfo && !(now() - (swInfo.at || 0) <= STALE_MS)) swInfo = null;
    if (clickInfo && !(now() - (clickInfo.at || 0) <= 10 * 60 * 1000)) clickInfo = null;
    var src = swInfo || clickInfo || {};
    var t0 = src.at || now();
    beginAttempt(swInfo ? 'switch' : 'play', t0, {
      id: src.id || '', source: src.source || '', src: src.page || ''
    });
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

  function settle(err) {
    if (!cur) return;
    var ev = cur;
    cur = null;
    try {
      ev.kind = ev.kind === 'switch' ? 'switch' : 'play';
      ev.ttff = Math.round(now() - ev.ts);
      ev.ok = err ? 0 : 1;
      if (err) ev.err = String(err);
      /* 分段之和与 ttff 对不上，说明埋点丢了事件，标出来别当慢 */
      var sum = 0, k;
      for (k in ev.ph) { if (ev.ph.hasOwnProperty(k)) sum += ev.ph[k]; }
      if (Math.abs(ev.ttff - sum) > 200) ev.bad = 1;
      push(ev);
      playedOnce = true;
    } catch (e) {}
  }

  function finish(err) {
    if (!cur) return;
    settle(err ? err : '');
  }

  function switchStart(ctx) {
    if (!enabled()) return;
    sw = { at: now(), id: (ctx && ctx.id) || '', source: (ctx && ctx.source) || '' };
    try { sessionStorage.setItem('lvPerfSwitch', JSON.stringify(sw)); } catch (e) {}
  }

  /* 原地换源成功：从这里开始真正计时，等新源 playing 再落一条完整事件。
     4.1.1 的错误是这里立刻 push 一条 ttff=6ms 的空事件，且不清标记。 */
  function switchBegin() {
    if (!enabled()) return;
    /* 原地换源说明上一路没出画面：把它收成一次失败，别留一个永远不结算的分母 */
    if (cur) settle('switched_away');
    var ctx = sw || { at: now(), id: '', source: '' };
    sw = null;
    try { sessionStorage.removeItem('lvPerfSwitch'); } catch (e) {}
    beginAttempt('switch', ctx.at, { id: ctx.id, source: ctx.source });
  }

  /* 兜底：换源没成功（要整页重载前）清掉标记，把已有采样收成失败 */
  function switchDone() {
    sw = null;
    try { sessionStorage.removeItem('lvPerfSwitch'); } catch (e) {}
    if (cur && cur.kind === 'switch') settle('switch_not_started');
  }

  /* 页面走了还没出画面：有首片算失败，没首片算中止（不进分母） */
  function onHide() {
    if (!cur) return;
    var ev = cur;
    cur = null;
    try {
      if (ev.ph && ev.ph.frag) {
        ev.kind = ev.kind === 'switch' ? 'switch' : 'play';
        ev.ttff = Math.round(now() - ev.ts);
        ev.ok = 0;
        ev.err = 'left_before_playing';
        push(ev);
      } else {
        push({ kind: 'abort', of: ev.kind, a: ev.a, ts: ev.ts, id: ev.id, source: ev.source });
      }
    } catch (e) {}
  }
  try {
    window.addEventListener('pagehide', onHide);
  } catch (e) {}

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
      kind: 'stall', ts: Math.round(now() - ms), ttff: 0, ph: {},
      bytes: 0, dur: 0, stall: ms, err: ''
    });
  }

  /* ---------------- 搜索 ---------------- */
  var s = null;

  function searchStart() {
    if (!enabled()) return;
    s = { t0: now(), first: 0, paint: 0, ph: {}, n: 0, ok: 0, fail: 0 };
  }
  function searchPhase(name) {
    if (!s || !name) return;
    s.ph[name] = Math.round(now() - s.t0);
  }
  function searchBackend(id, ms, status, http, page) {
    if (!s) return;
    s.n++;
    if (status === 'ok') s.ok++;
    else if (status === 'timeout' || status === 'error') s.fail++;
    if (!s.first) s.first = Math.round(now() - s.t0);
    /* 正常的快源不落盘：一条搜索 14 个源，全存会把环形挤爆，把 search 事件冲掉。
       只留失败的和慢的（>2.5s），够定位问题，也不占预算。 */
    var st = String(status || '');
    if (st === 'ok' && !(ms > 2500)) return;
    push({
      kind: 'search_backend', ts: Math.round(now()), id: String(id || ''),
      ms: Math.round(ms || 0), st: st, http: String(http || ''), page: page || 1
    });
  }
  function searchPaint() {
    if (!s || s.paint) return;
    s.paint = Math.round(now() - s.t0);
  }
  function searchDone(state) {
    if (!s) return;
    var ev = {
      kind: 'search', ts: Math.round(s.t0),
      t_first_backend: s.first, t_first_paint: s.paint,
      t_all: Math.round(now() - s.t0),
      n: s.n, ok: s.ok, fail: s.fail,
      cards: (state && state.shows && state.shows.length) || 0,
      page2: (state && state.page2) || 0,
      ph: s.ph
    };
    s = null;
    push(ev);
  }
  function searchAbort(reason) {
    if (!s) return;
    var ev = { kind: 'search', ts: Math.round(s.t0), t_all: Math.round(now() - s.t0), aborted: String(reason || '') };
    s = null;
    push(ev);
  }

  /* 空态：只记为什么空，不记搜了什么（隐私） */
  function empty(reason) {
    if (!enabled()) return;
    push({ kind: 'empty', ts: Math.round(now()), reason: String(reason || '').slice(0, 20), page: 'search' });
  }

  /* ---------------- 详情 / 进页面 ---------------- */
  var d = null;
  function detailStart(id, source) {
    if (!enabled()) return;
    d = { t0: now(), id: id || '', source: source || '' };
  }
  function detailReady(hops) {
    if (!d) return;
    var ev = {
      kind: 'detail', ts: Math.round(d.t0), t_ready: Math.round(now() - d.t0),
      hops: Math.round(hops || 1), id: d.id, source: d.source
    };
    d = null;
    push(ev);
  }
  function nav(page) {
    if (!enabled()) return;
    try {
      var t = 0;
      if (window.performance && performance.now) t = Math.round(performance.now());
      push({
        kind: 'nav', ts: Math.round(now() - t), page: String(page || ''),
        t_dom: t, scripts: document.scripts ? document.scripts.length : 0
      });
    } catch (e) {}
  }

  /* ---------------- 导出 / 汇总 ---------------- */
  function dump() {
    try { return JSON.stringify(readJSON(K, [])); } catch (e) { return '[]'; }
  }
  function clear() {
    try { localStorage.removeItem(K); } catch (e) {}
    try { localStorage.removeItem(K_DAYS); } catch (e) {}
  }
  function pct(a, p) {
    if (!a.length) return 0;
    var b = a.slice().sort(function (x, y) { return x - y; });
    var i = Math.round((b.length - 1) * p);
    if (i < 0) i = 0;
    if (i >= b.length) i = b.length - 1;
    return b[i];
  }
  /* 7 天滚动窗口：发版不再清零，跨版本也能比 */
  var WINDOW = 7 * 86400000;
  function summary() {
    var list = readJSON(K, []);
    if (!Array.isArray(list)) list = [];
    var se = [], tt = [], det = [], navT = [], ok = 0, fail = 0, ab = 0, st = 0;
    var empty = { unreach: 0, noresult: 0, filtered: 0, nosource: 0, other: 0 };
    var cut = Date.now() - WINDOW;
    var nWin = 0;
    list.forEach(function (e) {
      if (!e) return;
      if ((e.ts || 0) < cut) return;
      nWin++;
      if (e.kind === 'search' && e.t_first_paint) se.push(e.t_first_paint);
      if (e.kind === 'play' || e.kind === 'switch') {
        if (e.ok === 0) fail++;
        else if (e.ttff) { ok++; tt.push(e.ttff); }
      }
      if (e.kind === 'abort') ab++;
      if (e.kind === 'stall') st++;
      if (e.kind === 'detail' && e.t_ready) det.push(e.t_ready);
      if (e.kind === 'nav' && e.t_dom) navT.push(e.t_dom);
      if (e.kind === 'empty') {
        if (e.reason === 'all_failed') empty.unreach++;
        else if (e.reason === 'filtered') empty.filtered++;
        else if (e.reason === 'no_backends') empty.nosource++;
        else if (e.reason === 'no_content') empty.noresult++;
        else empty.other++;
      }
    });
    return {
      n: nWin,
      nTotal: list.length,
      search: { n: se.length, p50: pct(se, 0.5), p95: pct(se, 0.95) },
      ttff: { n: tt.length, p50: pct(tt, 0.5), p95: pct(tt, 0.95) },
      play: {
        ok: ok, fail: fail, abort: ab,
        rate: (ok + fail) ? Math.round(ok * 1000 / (ok + fail)) / 10 : 0
      },
      detail: { n: det.length, p50: pct(det, 0.5) },
      nav: { n: navT.length, p50: pct(navT, 0.5) },
      stall: st,
      empty: empty
    };
  }

  /* 环境指纹：取最近一条带 bucket 的样本，拼成「4G · 晚高峰 · 下行 9.9Mbps」 */
  function env() {
    var list = readJSON(K, []);
    if (!Array.isArray(list)) return '';
    for (var i = list.length - 1; i >= 0; i--) {
      var e = list[i];
      if (!e || !e.bucket) continue;
      var p = String(e.bucket).split('|');
      var net = p[0] || '';
      var down = p[1] || '';
      var h = 0;
      try { h = new Date(Number(e.ts || Date.now()) + 8 * 3600 * 1000).getUTCHours(); } catch (e2) {}
      var slot = (h >= 19 && h <= 23) ? '晚高峰' : (h >= 0 && h <= 6 ? '凌晨' : (h >= 7 && h <= 9 ? '早高峰' : '平峰'));
      var out = [];
      if (net) out.push(net === '4g' ? '4G' : (net === '3g' ? '3G' : (net === '2g' ? '2G' : net)));
      out.push(slot);
      if (down) out.push('下行 ' + down + 'Mbps');
      return out.join(' · ');
    }
    return '';
  }

  function exportText() {
    var ps = summary();
    var lines = [];
    lines.push('LibreTV 诊断摘要 · v' + (ver() || '?') + ' · 本机 ' + new Date().toISOString().slice(0, 16).replace('T', ' '));
    lines.push('样本：近 7 天 ' + ps.n + ' 条（环形共 ' + ps.nTotal + ' 条）');
    if (ps.ttff.n) lines.push('起播：P50 ' + Math.round(ps.ttff.p50) + 'ms · P95 ' + Math.round(ps.ttff.p95) + 'ms · n=' + ps.ttff.n);
    else lines.push('起播：暂无样本（需要至少 3 次起播）');
    if (ps.play.ok + ps.play.fail) lines.push('起播成功率：' + ps.play.rate + '%（成 ' + ps.play.ok + ' / 败 ' + ps.play.fail + ' / 中止 ' + ps.play.abort + '）');
    else lines.push('起播成功率：暂无样本');
    lines.push('卡顿：' + ps.stall + ' 次（每段 ≥300ms）');
    lines.push('空态原因：源不可达 ' + ps.empty.unreach + ' · 源里没有 ' + ps.empty.noresult + ' · 被过滤 ' + ps.empty.filtered + ' · 无可用源 ' + ps.empty.nosource);
    try { if (window.LVFunnel) lines.push('操作链：' + (LVFunnel.line() || '暂无完整链')); } catch (e) {}
    try { if (window.LVDeadClick) { var dl = LVDeadClick.line(); if (dl) lines.push('死点击：' + dl); } } catch (e2) {}
    try { if (window.LVFlags) lines.push('配置：' + LVFlags.line()); } catch (e3) {}
    try { var ev = env(); if (ev) lines.push('样本环境：' + ev); } catch (e4) {}
    return lines.join('\n');
  }

  window.LVPerf = {
    empty: empty,
    env: env,
    exportText: exportText,
    click: click, boot: boot, mark: mark, frag: frag, finish: finish,
    switchStart: switchStart, switchBegin: switchBegin, switchDone: switchDone,
    stallStart: stallStart, stallEnd: stallEnd,
    searchStart: searchStart, searchPhase: searchPhase, searchBackend: searchBackend,
    searchPaint: searchPaint, searchDone: searchDone, searchAbort: searchAbort,
    detailStart: detailStart, detailReady: detailReady, nav: nav,
    dump: dump, summary: summary, clear: clear, enabled: enabled, days: days
  };

  /* 冷启到首帧：只在首页记一条，播放页由 boot 承担 */
  try {
    if (typeof location !== 'undefined' && !/player\.html|about\.html/.test(location.pathname || '')) {
      if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', function () { nav('home'); });
      } else {
        nav('home');
      }
    }
  } catch (e) {}
})();

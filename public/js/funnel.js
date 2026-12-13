/* ============================================================
 * funnel.js —— 4.4.0 操作链漏斗（C2）
 *
 * 用同一个 sid 串四个点：
 *   card_click → detail_ready → play_attempt → playing
 *
 * 跨页面靠 sessionStorage（首页点卡 → player.html 起播），播放结束落一条完整链。
 * 缺任何一段就不落库；汇总时 n 只算完整链，不猜。
 *
 * 存储：localStorage['lvFunnelV1']，最多 50 条完整链。
 * 只在本机，不上传，不参与任何决策。
 *
 * 兼容 Chromium 74。
 * ============================================================ */
(function () {
  'use strict';
  if (window.LVFunnel) return;

  var K = 'lvFunnelV1';
  var K_CUR = 'lvFunnelCur';
  var MAX = 50;
  var STALE = 10 * 60 * 1000;

  function on() {
    try { return window.LVFlags ? LVFlags.get('funnel') : true; } catch (e) { return true; }
  }
  function now() { return Date.now(); }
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
  function readCur() {
    try {
      var j = JSON.parse(sessionStorage.getItem(K_CUR) || 'null');
      if (j && j.at) return j;
    } catch (e) {}
    return null;
  }
  function writeCur(c) {
    try {
      if (!c) sessionStorage.removeItem(K_CUR);
      else sessionStorage.setItem(K_CUR, JSON.stringify(c));
    } catch (e) {}
  }
  function readList() {
    try {
      var j = JSON.parse(localStorage.getItem(K) || 'null');
      if (j && Array.isArray(j.list)) return j;
    } catch (e) {}
    return { v: 1, at: 0, list: [] };
  }
  function saveList(d) {
    try { localStorage.setItem(K, JSON.stringify(d)); } catch (e) {}
  }
  function fresh(c) {
    return c && c.at && (now() - c.at) <= STALE;
  }
  function ensure() {
    var c = readCur();
    if (!fresh(c)) { c = null; writeCur(null); }
    return c;
  }

  function cardClick(ctx) {
    if (!on()) return;
    ctx = ctx || {};
    writeCur({
      sid: sid(), at: now(), cardAt: now(),
      title: String(ctx.title || '').slice(0, 40),
      id: ctx.id || '', source: ctx.source || '',
      detailAt: 0, attemptAt: 0
    });
  }
  function detailReady() {
    if (!on()) return;
    var c = ensure();
    if (!c || !c.cardAt || c.detailAt) return;
    c.detailAt = now();
    writeCur(c);
  }
  function playAttempt() {
    if (!on()) return;
    var c = ensure();
    if (!c || !c.cardAt) return;
    if (c.attemptAt) return;
    c.attemptAt = now();
    writeCur(c);
  }
  function playing() {
    if (!on()) return;
    var c = ensure();
    if (!c || !c.cardAt || !c.detailAt || !c.attemptAt) return;
    var t = now();
    if (t < c.attemptAt) return;
    var rec = {
      sid: c.sid, at: t,
      title: c.title, id: c.id, source: c.source,
      c2d: Math.max(0, c.detailAt - c.cardAt),
      d2p: Math.max(0, c.attemptAt - c.detailAt),
      p2s: Math.max(0, t - c.attemptAt),
      total: Math.max(0, t - c.cardAt)
    };
    var d = readList();
    d.list.push(rec);
    if (d.list.length > MAX) d.list = d.list.slice(d.list.length - MAX);
    d.at = t;
    saveList(d);
    writeCur(null);
    try { if (window.LVDiagDirty) LVDiagDirty.flush(); } catch (e) {}
  }

  function median(a) {
    if (!a || !a.length) return 0;
    var b = a.slice().sort(function (x, y) { return x - y; });
    var i = Math.round((b.length - 1) * 0.5);
    return b[i];
  }
  function summary() {
    var d = readList();
    var week = now() - 7 * 86400000;
    var c2d = [], d2p = [], p2s = [], total = [];
    for (var i = 0; i < d.list.length; i++) {
      var r = d.list[i];
      if (!r || r.at < week) continue;
      c2d.push(r.c2d); d2p.push(r.d2p); p2s.push(r.p2s); total.push(r.total);
    }
    return {
      n: c2d.length,
      c2d: median(c2d), d2p: median(d2p), p2s: median(p2s), total: median(total),
      at: d.at || 0
    };
  }
  function fmt(ms) {
    ms = Number(ms) || 0;
    if (!ms) return '0ms';
    return ms >= 1000 ? (Math.round(ms / 100) / 10) + 's' : Math.round(ms) + 'ms';
  }
  function line() {
    var s = summary();
    if (!s.n) return '';
    return '点卡 ' + fmt(s.c2d) + ' → 详情 ' + fmt(s.d2p) + ' → 起播 ' + fmt(s.p2s) + '（n=' + s.n + '）';
  }
  function dump() {
    try { return JSON.stringify(readList()); } catch (e) { return '{}'; }
  }
  function clear() {
    try { localStorage.removeItem(K); } catch (e) {}
    try { sessionStorage.removeItem(K_CUR); } catch (e) {}
  }

  window.LVFunnel = {
    cardClick: cardClick,
    detailReady: detailReady,
    playAttempt: playAttempt,
    playing: playing,
    summary: summary,
    line: line,
    dump: dump,
    clear: clear,
    cur: readCur
  };
})();

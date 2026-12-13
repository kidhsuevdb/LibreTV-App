/* ============================================================
 * src_health.js —— 源健康台账（4.3.2）
 *
 * 只记录，不决策：
 *   · 搜索/起播/换源/体检 的每一次观测都写进来
 *   · 绝不自动改 selectedAPIs / 网页源启停
 *   · 真正改配置只发生在用户点「体检」之后（check_all.js）
 *
 * 记录什么（每源）：
 *   ok_at / fail_at / streak / ok_streak / n / nfail / 最近 20 次耗时 / 失败原因
 * 事件流（最多 40 条）：down（第一次失败）/ up（失败后第一次成功）
 *
 * 兼容 Chromium 74：不用可选链、不用空值合并、不用箭头函数。
 * ============================================================ */
(function () {
  'use strict';
  if (window.LVSrcHealth) return;

  var K = 'lvSrcHealthV1';
  var MAX_MS = 20;
  var MAX_EV = 40;
  var D = null;

  function now() { return Date.now(); }

  function read() {
    if (D) return D;
    try {
      var j = JSON.parse(localStorage.getItem(K) || 'null');
      if (j && j.src) { D = j; return D; }
    } catch (e) {}
    D = { v: 1, at: 0, src: {}, ev: [] };
    return D;
  }
  function save() {
    try { localStorage.setItem(K, JSON.stringify(D)); } catch (e) {}
  }
  function blank() {
    return { ok_at: 0, fail_at: 0, streak: 0, ok_streak: 0, n: 0, nfail: 0, ms: [], reason: '', kind: '', days: {} };
  }
  function dayKey(t) {
    try { return new Date(Number(t) + 8 * 3600 * 1000).toISOString().slice(0, 10); } catch (e) { return ''; }
  }
  function bumpDay(r, ok, t) {
    var k = dayKey(t);
    if (!k) return;
    if (!r.days) r.days = {};
    var d = r.days[k] || (r.days[k] = { ok: 0, fail: 0 });
    if (ok) d.ok++; else d.fail++;
    var keys = Object.keys(r.days).sort();
    while (keys.length > 8) delete r.days[keys.shift()];
  }
  function win7(r) {
    var out = { ok: 0, fail: 0 };
    if (!r || !r.days) return out;
    var cut = dayKey(now() - 7 * 86400000);
    for (var k in r.days) {
      if (!r.days.hasOwnProperty(k) || k < cut) continue;
      out.ok += r.days[k].ok || 0;
      out.fail += r.days[k].fail || 0;
    }
    return out;
  }
  function statusOf(r) {
    if (!r) return '样本不足';
    var w = win7(r);
    var n = w.ok + w.fail;
    var rate = n ? Math.round(w.ok * 1000 / n) / 10 : -1;
    if ((r.streak || 0) >= 2) return '持续失败';
    if (r.nfail && (r.ok_streak || 0) >= 1 && rate >= 80) return '已恢复';
    if (n < 3) return '样本不足';
    if (rate >= 90) return '稳定';
    if (rate >= 50) return '偶发失败';
    return '持续失败';
  }
  function rec(id) {
    var d = read();
    if (!d.src[id]) d.src[id] = blank();
    return d.src[id];
  }
  function pushEv(d, ev) {
    if (!d.ev) d.ev = [];
    d.ev.push(ev);
    if (d.ev.length > MAX_EV) d.ev = d.ev.slice(d.ev.length - MAX_EV);
  }
  function pct(arr, p) {
    if (!arr || !arr.length) return 0;
    var b = arr.slice().sort(function (x, y) { return x - y; });
    var i = Math.round((b.length - 1) * p);
    if (i < 0) i = 0;
    if (i >= b.length) i = b.length - 1;
    return b[i];
  }
  function isFail(status) { return status === 'timeout' || status === 'error' || status === 'bad'; }

  var H = (window.LVSrcHealth = {
    /* 观测一次。status: ok / empty / timeout / error；kind: search / web / play / switch / probe */
    observe: function (id, kind, status, ms, http, reason) {
      id = String(id || '');
      if (!id) return;
      var d = read();
      var r = rec(id);
      var t = now();
      bumpDay(r, !isFail(status), t);
      if (isFail(status)) {
        r.fail_at = t;
        r.streak = (r.streak || 0) + 1;
        r.ok_streak = 0;
        r.nfail = (r.nfail || 0) + 1;
        r.reason = String(reason || status || '') + (http && String(http) !== '0' ? ' ' + http : '');
        if (r.streak === 1) pushEv(d, { t: t, id: id, k: 'down', why: r.reason.slice(0, 32) });
      } else {
        var wasDown = r.streak > 0 || (r.fail_at && r.fail_at > (r.ok_at || 0));
        r.ok_at = t;
        r.streak = 0;
        r.ok_streak = (r.ok_streak || 0) + 1;
        r.n = (r.n || 0) + 1;
        if (typeof ms === 'number' && ms > 0) {
          r.ms.push(Math.round(ms));
          if (r.ms.length > MAX_MS) r.ms.shift();
        }
        if (wasDown && r.ok_streak === 1) pushEv(d, { t: t, id: id, k: 'up', why: kind || 'ok' });
      }
      r.kind = kind || r.kind || '';
      d.at = t;
      save();
    },

    /* 手动体检的一条结果：{id, ok, ms, reason, step} */
    probe: function (r) {
      if (!r || !r.id) return;
      H.observe(r.id, 'probe', r.ok ? 'ok' : (r.reason === '超时' ? 'timeout' : 'error'),
        r.ok ? r.ms : 0, '', r.ok ? '' : (r.reason || r.step || '不可用'));
    },

    get: function (id) {
      var r = read().src[String(id || '')];
      if (!r) return null;
      var out = {};
      for (var k in r) out[k] = r[k];
      out.p50 = pct(r.ms, 0.5);
      out.p95 = pct(r.ms, 0.95);
      out.down = (r.streak || 0) >= 2;
      var w = win7(r);
      out.ok7 = w.ok;
      out.fail7 = w.fail;
      out.rate7 = (w.ok + w.fail) ? Math.round(w.ok * 1000 / (w.ok + w.fail)) / 10 : -1;
      out.status = statusOf(r);
      return out;
    },

    ids: function () {
      var d = read();
      return Object.keys(d.src || {});
    },

    /* 汇总：给体检卡 / 高级诊断用 */
    summary: function () {
      var d = read();
      var ids = Object.keys(d.src || {});
      var ok = 0, down = 0, fast = [], slow = [], downs = [], ups = [], rows = [];
      for (var i = 0; i < ids.length; i++) {
        var id = ids[i];
        var r = d.src[id];
        if (!r) continue;
        if ((r.streak || 0) >= 2) { down++; downs.push({ id: id, at: r.fail_at, why: r.reason || '' }); }
        else if (r.ok_at) ok++;
        if (r.ms && r.ms.length >= 2) {
          var v = { id: id, p50: pct(r.ms, 0.5), n: r.ms.length };
          fast.push(v);
          slow.push(v);
        }
        var w = win7(r);
        rows.push({
          id: id, p50: pct(r.ms, 0.5), n: (r.ms || []).length,
          ok7: w.ok, fail7: w.fail, total7: w.ok + w.fail,
          rate7: (w.ok + w.fail) ? Math.round(w.ok * 1000 / (w.ok + w.fail)) / 10 : -1,
          status: statusOf(r), down: (r.streak || 0) >= 2, why: r.reason || ''
        });
      }
      fast.sort(function (a, b) { return a.p50 - b.p50; });
      slow.sort(function (a, b) { return b.p50 - a.p50; });
      var ev = (d.ev || []).slice(-MAX_EV);
      var week = now() - 7 * 86400000;
      for (var j = 0; j < ev.length; j++) {
        if (ev[j].t < week) continue;
        if (ev[j].k === 'up') ups.push(ev[j]);
      }
      return {
        at: d.at || 0,
        total: ids.length,
        ok: ok,
        down: down,
        fastest: fast.slice(0, 3),
        slowest: slow.slice(0, 3),
        downs: downs.slice(0, 6),
        ups: ups.slice(-6),
        events: ev,
        rows: rows
      };
    },

    /* 一行话；没数据返回空串 */
    line: function () {
      var s = H.summary();
      if (!s.total) return '';
      var out = s.total + ' 个源有记录';
      if (s.down) out += ' · ' + s.down + ' 个最近不通';
      if (s.fastest.length) {
        var v = s.fastest[0].p50;
        out += ' · 最快 ' + (v >= 1000 ? (Math.round(v / 100) / 10) + 's' : v + 'ms');
      }
      return out;
    },

    clear: function () {
      D = { v: 1, at: 0, src: {}, ev: [] };
      try { localStorage.removeItem(K); } catch (e) {}
    },

    /* 外部改完 selectedAPIs 后让缓存失效，下次读重新解析 */
    clearCache: function () { D = null; },

    _debug: function () { return read(); }
  });
})();

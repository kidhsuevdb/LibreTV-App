/* ============================================================
 * src_state.js —— 4.4.0 源三态（B 的冲突保护）
 *
 * 每个源有一个“所有权”：
 *   manual_on   用户手动开。体检发现不可用也不许自动关，只标「体检失败·可疑」
 *   manual_off  用户手动关。体检通过也不许自动开，只标「体检通过，可手动开启」
 *   auto        用户从没碰过。体检可自由开关
 *   legacy      4.4.0 之前就存在、来源不可考。默认一个都不动，首次体检时由用户确认后转 auto
 *
 * 关键：legacy 只影响体检行为，不影响搜索。升级后没进设置页的用户，源照常参与搜索。
 *
 * 存储：localStorage['lvSrcStateV1']
 * 兼容 Chromium 74。
 * ============================================================ */
(function () {
  'use strict';
  if (window.LVSrcState) return;

  var K = 'lvSrcStateV1';
  var V = 1;

  function readJSON(k, dft) {
    try {
      var v = JSON.parse(localStorage.getItem(k) || 'null');
      return v === null ? dft : v;
    } catch (e) { return dft; }
  }
  function writeJSON(k, v) {
    try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {}
  }
  function read() {
    var d = readJSON(K, null);
    if (d && d.v === V && d.map) return d;
    return null;
  }
  function save(d) {
    d.v = V;
    d.at = Date.now();
    writeJSON(K, d);
  }
  function selList() {
    var a = readJSON('selectedAPIs', null);
    return Array.isArray(a) ? a : [];
  }
  function writeSel(a) {
    writeJSON('selectedAPIs', a);
    try { if (typeof selectedAPIs !== 'undefined') selectedAPIs = a; } catch (e) {}
  }

  /* 首次运行：现有启用状态全部记成 legacy（不区分是谁开的，因为 4.3.3 没有 provenance） */
  function ensure() {
    var d = read();
    if (d) return d;
    d = { v: V, at: 0, legacy: 0, map: {} };
    var sel = selList();
    for (var i = 0; i < sel.length; i++) d.map[sel[i]] = 'legacy';
    try {
      var web = window.LVWebSites && LVWebSites.list ? LVWebSites.list() : [];
      for (var j = 0; j < web.length; j++) {
        if (web[j] && web[j].on) d.map[String(web[j].url || '')] = 'legacy';
      }
    } catch (e) {}
    d.legacy = 1;
    save(d);
    return d;
  }

  function stateOf(id) {
    var d = ensure();
    return d.map[id] || 'auto';
  }
  function setUser(id, on) {
    if (!id) return;
    var d = ensure();
    d.map[id] = on ? 'manual_on' : 'manual_off';
    save(d);
  }
  function setAuto(id) {
    var d = ensure();
    d.map[id] = 'auto';
    save(d);
  }
  function pendingLegacy() {
    var d = ensure();
    var out = [];
    for (var k in d.map) {
      if (d.map.hasOwnProperty(k) && d.map[k] === 'legacy') out.push(k);
    }
    return out;
  }
  function hasLegacy() { return pendingLegacy().length > 0; }

  /* 用户确认后：全部 legacy 转 auto；他勾选“停止使用”的那些转 manual_off */
  function confirmLegacy(disableIds) {
    var d = ensure();
    var off = {};
    (disableIds || []).forEach(function (id) { off[id] = 1; });
    var keys = Object.keys(d.map);
    for (var i = 0; i < keys.length; i++) {
      if (d.map[keys[i]] !== 'legacy') continue;
      d.map[keys[i]] = off[keys[i]] ? 'manual_off' : 'auto';
    }
    d.legacy = 0;
    save(d);
    /* 用户勾选“停用”的要真的从启用列表里移除，不能只改状态 */
    if (disableIds && disableIds.length) {
      var sel = selList().filter(function (id) { return !off[id]; });
      writeSel(sel);
      try {
        if (window.LVWebSites && LVWebSites.toggle) {
          for (var j = 0; j < disableIds.length; j++) {
            if (String(disableIds[j]).indexOf('http') === 0) LVWebSites.toggle(disableIds[j], false);
          }
        }
      } catch (e) {}
    }
  }

  /* ---------------- 应用体检结果（只动 auto） ---------------- */
  function applySources(results, skipIds) {
    var skip = {};
    (skipIds || []).forEach(function (id) { skip[id] = 1; });
    var usable = 0;
    for (var i = 0; i < results.length; i++) if (results[i] && results[i].ok) usable++;
    if (usable < 3) {
      return { ok: false, reason: '通过的源太少，判定为网络异常，未改动', enabled: [], disabled: [], unchanged: [], suggestions: [] };
    }
    var d = ensure();
    var sel = selList();
    var before = sel.slice();
    var enabled = [], disabled = [], unchanged = [], suggestions = [];

    function add(id) { if (sel.indexOf(id) < 0) sel.push(id); }
    function del(id) { var k = sel.indexOf(id); if (k >= 0) sel.splice(k, 1); }

    for (var j = 0; j < results.length; j++) {
      var r = results[j];
      if (!r || !r.id) continue;
      if (/^custom_\d+$/.test(r.id)) continue;      /* 自定义源永远归用户 */
      var st = d.map[r.id] || 'auto';
      var was = before.indexOf(r.id) >= 0;
      if (st === 'auto') {
        /* 本轮刚从 legacy 转 auto 的，不在这一轮动：用户确认时默认“一个都没动” */
        if (skip[r.id]) { unchanged.push(r.id); continue; }
        if (r.ok) {
          add(r.id);
          if (was) unchanged.push(r.id); else enabled.push(r.id);
        } else {
          del(r.id);
          if (was) disabled.push(r.id); else unchanged.push(r.id);
        }
      } else if (st === 'manual_on') {
        add(r.id);
        if (r.ok) unchanged.push(r.id);
        else suggestions.push({ id: r.id, kind: 'manual_on_fail', text: '体检失败·可疑（保留你的选择）', reason: r.reason || '' });
      } else if (st === 'manual_off') {
        del(r.id);
        if (r.ok) suggestions.push({ id: r.id, kind: 'manual_off_ok', text: '体检通过，可手动开启', reason: '' });
        else unchanged.push(r.id);
      } else {
        /* legacy：一律不动 */
        unchanged.push(r.id);
        if (!r.ok) suggestions.push({ id: r.id, kind: 'legacy_fail', text: '未确认前不动，可在首次体检确认里处理', reason: r.reason || '' });
      }
    }
    writeSel(sel);
    try {
      if (typeof window.LVSourcePool !== 'undefined' && LVSourcePool.markKnown) {
        LVSourcePool.markKnown(sel.filter(function (id) { return String(id).indexOf('custom_') !== 0; }));
      }
    } catch (e) {}
    try { if (window.LVSrcHealth && LVSrcHealth.clearCache) LVSrcHealth.clearCache(); } catch (e2) {}
    return { ok: true, enabled: enabled, disabled: disabled, unchanged: unchanged, suggestions: suggestions, before: before, after: sel.slice() };
  }

  /* 网页源：同样只动 auto */
  function applyWeb(results) {
    var enabled = [], disabled = [], unchanged = [], suggestions = [];
    var d = ensure();
    for (var i = 0; i < results.length; i++) {
      var r = results[i];
      if (!r || !r.url) continue;
      var url = String(r.url);
      var st = d.map[url] || 'auto';
      var site = null;
      try {
        var arr = window.LVWebSites && LVWebSites.list ? LVWebSites.list() : [];
        for (var j = 0; j < arr.length; j++) {
          if (String(arr[j].url || '').replace(/\/+$/, '') === url.replace(/\/+$/, '')) { site = arr[j]; break; }
        }
      } catch (e) {}
      if (!site) continue;
      var was = !!site.on;
      if (st === 'auto') {
        if (r.ok && !was) { LVWebSites.toggle(url, true); enabled.push(url); }
        else if (!r.ok && was) { LVWebSites.toggle(url, false); disabled.push(url); }
        else unchanged.push(url);
      } else if (st === 'manual_off') {
        if (r.ok) suggestions.push({ url: url, kind: 'manual_off_ok', text: '体检通过，可手动开启' });
        else unchanged.push(url);
      } else if (st === 'manual_on') {
        if (!r.ok) suggestions.push({ url: url, kind: 'manual_on_fail', text: '体检失败·可疑（保留你的选择）' });
        else unchanged.push(url);
      } else {
        unchanged.push(url);
      }
    }
    return { enabled: enabled, disabled: disabled, unchanged: unchanged, suggestions: suggestions };
  }

  /* ---------------- 撤销快照 ---------------- */
  function snapshot() {
    var d = ensure();
    var web = [];
    try {
      var arr = window.LVWebSites && LVWebSites.list ? LVWebSites.list() : [];
      web = arr.map(function (s) { return { url: s.url, on: !!s.on }; });
    } catch (e) {}
    var map = {};
    for (var k in d.map) if (d.map.hasOwnProperty(k)) map[k] = d.map[k];
    return { at: Date.now(), sel: selList(), web: web, map: map };
  }
  function restore(s) {
    if (!s) return false;
    writeSel(s.sel || []);
    var d = ensure();
    d.map = s.map || {};
    save(d);
    try {
      if (s.web && window.LVWebSites && LVWebSites.toggle) {
        for (var i = 0; i < s.web.length; i++) {
          LVWebSites.toggle(s.web[i].url, !!s.web[i].on);
        }
      }
    } catch (e) {}
    return true;
  }

  function label(st) {
    if (st === 'manual_on') return '手动开';
    if (st === 'manual_off') return '手动关';
    if (st === 'legacy') return '待确认';
    return '自动';
  }

  window.LVSrcState = {
    ensure: ensure,
    stateOf: stateOf,
    setUser: setUser,
    setAuto: setAuto,
    pendingLegacy: pendingLegacy,
    hasLegacy: hasLegacy,
    confirmLegacy: confirmLegacy,
    applySources: applySources,
    applyWeb: applyWeb,
    snapshot: snapshot,
    restore: restore,
    label: label,
    _read: function () { return ensure(); }
  };
})();

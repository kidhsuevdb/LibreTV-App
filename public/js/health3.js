/* ============================================================
 * health3.js —— 4.4.0 三段式体检（B）
 *
 * 一次点击跑完：
 *   第 1 段 采集源：全池深测 → 按三态自动处置（只动 auto）
 *   第 2 段 网页源：逐个探活 → 可搜 / 不可达 / 需登录
 *   第 3 段 关联诊断：刷新体检卡、源台账、四指标
 *
 * 规则：
 *   · legacy 首次体检：列具体源名+原因，默认一个都不勾，勾了才停用；确认后 legacy → auto
 *   · manual_on / manual_off 永不覆盖，只给建议
 *   · 可中断、可重入；中断 = 本轮不应用
 *   · 结果落盘：lvHealthRunV1（上次时间 + 结论）
 *
 * 兼容 Chromium 74。
 * ============================================================ */
(function () {
  'use strict';
  if (window.LVHealth3) return;

  var K_RUN = 'lvHealthRunV1';
  var K_UNDO = 'lvCheckUndoV2';
  var running = false;
  var cancelled = false;
  var traceLog = [];
  function note(s) {
    try { traceLog.push({ t: Date.now(), s: String(s) }); } catch (e) {}
    if (traceLog.length > 400) traceLog = traceLog.slice(traceLog.length - 400);
  }

  function $(id) { return document.getElementById(id); }
  function toast(m, t) { if (typeof showToast === 'function') showToast(m, t || 'info'); }
  function readJSON(k, dft) {
    try {
      var v = JSON.parse(localStorage.getItem(k) || 'null');
      return v === null ? dft : v;
    } catch (e) { return dft; }
  }
  function writeJSON(k, v) {
    try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {}
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }
  function fmt(ms) {
    ms = Number(ms) || 0;
    return ms >= 1000 ? (Math.round(ms / 100) / 10) + 's' : Math.round(ms) + 'ms';
  }
  function nameOf(id) {
    try { if (window.LVSourcePool && LVSourcePool.nameOf) return LVSourcePool.nameOf(id); } catch (e) {}
    return id;
  }
  function on() {
    try { return window.LVFlags ? LVFlags.get('health3') : true; } catch (e) { return true; }
  }
  function netHint() {
    try {
      var c = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
      return (c && c.effectiveType) ? String(c.effectiveType) : '';
    } catch (e) { return ''; }
  }

  /* ---------------- 进度面板 ---------------- */
  var ui = null;
  function panel() {
    if (ui) return ui;
    var mask = document.createElement('div');
    mask.id = 'lvH3Mask';
    mask.style.cssText = 'position:fixed;left:0;top:0;right:0;bottom:0;background:rgba(0,0,0,.62);z-index:2147483600;display:flex;align-items:flex-end;justify-content:center';
    mask.innerHTML = '<div style="width:100%;max-width:640px;max-height:82vh;overflow:auto;background:#141414;border:1px solid #2c2c2c;border-radius:16px 16px 0 0;padding:14px;color:#eee;box-sizing:border-box">'
      + '<div style="display:flex;align-items:center;justify-content:space-between;font-size:14px;margin-bottom:8px">'
      + '<span id="lvH3Title">体检</span>'
      + '<button type="button" id="lvH3X" style="background:none;border:0;color:#93a3bd;font-size:13px">关闭</button></div>'
      + '<div id="lvH3Meta" style="font-size:12px;color:#9aa4b5;margin-bottom:6px">准备中…</div>'
      + '<div style="height:5px;background:#232b3a;border-radius:3px;overflow:hidden;margin:6px 0 10px"><i id="lvH3Bar" style="display:block;height:100%;width:0;background:#ec4899;transition:width .2s"></i></div>'
      + '<div id="lvH3Log" style="font-size:11.5px;line-height:1.7;max-height:44vh;overflow:auto;color:#9aa4b5"></div>'
      + '<div style="display:flex;gap:8px;margin-top:10px"><button type="button" id="lvH3Cancel" style="flex:1;padding:9px;border-radius:8px;border:1px solid #2d3748;background:#1e2534;color:#dbe3f0;font-size:13px">取消</button></div>'
      + '</div>';
    document.body.appendChild(mask);
    ui = {
      mask: mask,
      title: mask.querySelector('#lvH3Title'),
      meta: mask.querySelector('#lvH3Meta'),
      bar: mask.querySelector('#lvH3Bar'),
      log: mask.querySelector('#lvH3Log'),
      cancel: mask.querySelector('#lvH3Cancel')
    };
    ui.cancel.addEventListener('click', function () {
      cancelled = true;
      try { if (window.LVSourcePool && LVSourcePool._cancel) LVSourcePool._cancel(); } catch (e) {}
      ui.meta.textContent = '正在停止…';
    });
    mask.querySelector('#lvH3X').addEventListener('click', function () {
      cancelled = true;
      try { if (window.LVSourcePool && LVSourcePool._cancel) LVSourcePool._cancel(); } catch (e) {}
    });
    return ui;
  }
  function setStage(n, text) {
    var u = panel();
    u.title.textContent = '体检 · 第 ' + n + '/3 段';
    note('== 第 ' + n + '/3 段');
    if (text) { u.meta.textContent = text; note(text); }
  }
  function setProgress(done, total, current) {
    var u = panel();
    u.bar.style.width = total ? Math.round(done / total * 100) + '%' : '0%';
    u.meta.textContent = '第 ' + done + '/' + total + ' 个' + (current ? ' · ' + current : '');
  }
  function logLine(text, ok) {
    note(text);
    var u = panel();
    var d = document.createElement('div');
    d.style.color = ok === true ? '#34d399' : (ok === false ? '#f87171' : '#9aa4b5');
    d.textContent = text;
    u.log.appendChild(d);
    u.log.scrollTop = u.log.scrollHeight;
  }
  function closePanel() {
    if (ui && ui.mask && ui.mask.parentNode) ui.mask.parentNode.removeChild(ui.mask);
    ui = null;
  }

  /* ---------------- 通用小面板 ---------------- */
  function simpleSheet(title, html, onMount) {
    var mask = document.createElement('div');
    mask.id = 'lvH3Sheet';
    mask.style.cssText = 'position:fixed;left:0;top:0;right:0;bottom:0;background:rgba(0,0,0,.62);z-index:2147483601;display:flex;align-items:flex-end;justify-content:center';
    mask.innerHTML = '<div style="width:100%;max-width:640px;max-height:86vh;overflow:auto;background:#141414;border:1px solid #2c2c2c;border-radius:16px 16px 0 0;padding:14px;color:#eee;box-sizing:border-box">'
      + '<div style="display:flex;align-items:center;justify-content:space-between;font-size:14px;margin-bottom:10px">'
      + '<span>' + esc(title) + '</span><button type="button" data-x style="background:none;border:0;color:#93a3bd;font-size:13px">关闭</button></div>'
      + html + '</div>';
    document.body.appendChild(mask);
    function close() { if (mask.parentNode) mask.parentNode.removeChild(mask); }
    mask.querySelector('[data-x]').addEventListener('click', close);
    if (onMount) onMount(mask, close);
    return { el: mask, close: close };
  }

  /* ---------------- 费用确认 ---------------- */
  function costSheet(srcN, webN, cb) {
    var et = netHint();
    var html = '<div style="font-size:13px;color:#c7d0de;line-height:1.7">'
      + '本次将探测 <b>' + srcN + '</b> 个采集源 + <b>' + webN + '</b> 个网页源，'
      + '要拉列表、m3u8 和首分片，约消耗 <b>30–60MB</b> 流量。'
      + (et ? '<br>当前网络类型：<b>' + esc(et) + '</b>（WebView 分不出 WiFi/4G，建议在 WiFi 下跑）' : '')
      + '<br>跑完只按三态规则改「自动」的源；你手动开关过的只会收到建议。</div>'
      + '<div style="display:flex;gap:8px;margin-top:14px"><button type="button" data-no style="flex:1;padding:9px;border-radius:8px;border:1px solid #2d3748;background:#1e2534;color:#dbe3f0;font-size:13px">取消</button>'
      + '<button type="button" data-yes style="flex:1;padding:9px;border-radius:8px;border:1px solid #be185d;background:#be185d;color:#fff;font-size:13px">开始体检</button></div>';
    var started = false;
    var s = simpleSheet('体检前确认', html, function (m, close) {
      m.querySelector('[data-no]').addEventListener('click', function () { close(); running = false; });
      m.querySelector('[data-x]').addEventListener('click', function () { if (!started) running = false; });
      m.querySelector('[data-yes]').addEventListener('click', function () { started = true; close(); cb(); });
    });
    return s;
  }

  /* ---------------- legacy 确认 ---------------- */
  function legacySheet(fails, cb) {
    var rows = '';
    if (!fails.length) {
      rows = '<div style="font-size:12px;color:#9aa4b5">这次没有发现失败的待确认源。</div>';
    }
    for (var i = 0; i < fails.length; i++) {
      var f = fails[i];
      rows += '<label style="display:flex;align-items:flex-start;gap:10px;padding:9px 0;border-bottom:1px solid #1f2733">'
        + '<input type="checkbox" data-off="' + esc(f.id) + '" style="margin-top:2px">'
        + '<span style="flex:1;min-width:0;font-size:12.5px;color:#e5e7eb">' + esc(nameOf(f.id))
        + '<span style="display:block;font-size:11px;color:#8b96a7;margin-top:2px">' + esc(f.reason || '不可用') + '</span></span>'
        + '<span style="font-size:11px;color:#f87171;flex:0 0 auto">停用</span></label>';
    }
    var html = '<div style="font-size:12.5px;color:#c7d0de;line-height:1.7">'
      + '这些源是 4.4.0 之前就在的，分不清是体检关的还是你手动关的。'
      + '<b>默认一个都不动</b>；想停用哪个就勾哪个，不勾＝保持现状。'
      + '<br>确认后它们转为「自动」，以后体检按三态管理。</div>'
      + '<div style="margin-top:10px">' + rows + '</div>'
      + '<div style="display:flex;gap:8px;margin-top:14px">'
      + '<button type="button" data-skip style="flex:1;padding:9px;border-radius:8px;border:1px solid #2d3748;background:#1e2534;color:#dbe3f0;font-size:13px">先不处理</button>'
      + '<button type="button" data-ok style="flex:1;padding:9px;border-radius:8px;border:1px solid #be185d;background:#be185d;color:#fff;font-size:13px">完成</button></div>';
    var answered = false;
    simpleSheet('首次体检 · 待确认 ' + fails.length + ' 个源', html, function (m, close) {
      m.querySelector('[data-x]').addEventListener('click', function () {
        if (!answered) { answered = true; cb(null); }
      });
      m.querySelector('[data-skip]').addEventListener('click', function () { answered = true; close(); cb(null); });
      m.querySelector('[data-ok]').addEventListener('click', function () {
        answered = true;
        var ids = [];
        var boxes = m.querySelectorAll('[data-off]');
        for (var k = 0; k < boxes.length; k++) {
          if (boxes[k].checked) ids.push(boxes[k].getAttribute('data-off'));
        }
        close();
        cb(ids);
      });
    });
  }

  /* ---------------- 主流程 ---------------- */
  function finish(run, applied, webRes) {
    running = false;
    if (cancelled) {
      closePanel();
      toast('体检已取消，本次没有改任何源', 'info');
      writeJSON(K_RUN, {
        at: Date.now(), cancelled: true,
        text: '已取消，未应用任何改动',
        stage1: null, stage2: null
      });
      refreshDiagnostics();
      return;
    }
    var s1 = applied && applied.ok
      ? ('启用 ' + applied.enabled.length + ' / 停用 ' + applied.disabled.length + ' / 不变 ' + applied.unchanged.length)
      : (applied && applied.reason ? applied.reason : '采集源未改动');
    var s2 = webRes && webRes.total
      ? ('网页源 可搜 ' + webRes.ok + ' / 不可达 ' + webRes.unreachable + ' / 需登录 ' + webRes.login)
      : '网页源 未探测';
    var text = s1 + ' · ' + s2;
    note('完成：' + text);
    var suggestions = (applied && applied.suggestions) || [];
    writeJSON(K_RUN, {
      at: Date.now(), cancelled: false, text: text,
      stage1: applied ? {
        ok: !!applied.ok, enabled: applied.enabled.length, disabled: applied.disabled.length,
        unchanged: applied.unchanged.length, suggestions: suggestions
      } : null,
      stage2: webRes || null
    });
    closePanel();

    /* 结果面板：三段都给出数字，外加建议 */
    var html = '<div style="font-size:13px;color:#e5e7eb;line-height:1.8">'
      + '<div><b>第 1 段 · 采集源</b><br>' + esc(s1) + '</div>'
      + '<div style="margin-top:8px"><b>第 2 段 · 网页源</b><br>' + esc(s2) + '</div>'
      + '<div style="margin-top:8px"><b>第 3 段 · 关联诊断</b><br>体检卡、源台账、四指标已刷新</div>';
    if (suggestions.length) {
      html += '<div style="margin-top:10px;font-size:12px;color:#fbbf24">只给建议，不会自动执行：</div>';
      for (var i = 0; i < suggestions.length && i < 5; i++) {
        html += '<div style="font-size:12px;color:#fbbf24;line-height:1.7">· ' + esc(nameOf(suggestions[i].id || suggestions[i].url)) + '：' + esc(suggestions[i].text) + '</div>';
      }
    }
    html += '</div><div style="display:flex;gap:8px;margin-top:14px">'
      + '<button type="button" data-undo style="flex:1;padding:9px;border-radius:8px;border:1px solid #7f1d1d;background:#2a1215;color:#fca5a5;font-size:13px">恢复体检前状态</button>'
      + '<button type="button" data-x2 style="flex:1;padding:9px;border-radius:8px;border:1px solid #2d3748;background:#1e2534;color:#dbe3f0;font-size:13px">完成</button></div>';
    simpleSheet('体检完成', html, function (m, close) {
      m.querySelector('[data-x2]').addEventListener('click', close);
      m.querySelector('[data-undo]').addEventListener('click', function () {
        var u = readJSON(K_UNDO, null);
        if (!u) { toast('没有可恢复的快照', 'info'); return; }
        try { LVSrcState.restore(u); } catch (e) {}
        try { localStorage.removeItem(K_UNDO); } catch (e2) {}
        try { if (window.LVSourceSettings && LVSourceSettings.reloadSel) LVSourceSettings.reloadSel(); } catch (e3) {}
        try { if (window.LVSourceSettings && LVSourceSettings.render) LVSourceSettings.render(); } catch (e4) {}
        close();
        toast('已恢复体检前的源状态', 'success');
        refreshDiagnostics();
      });
    });
    toast('体检完成：' + s1, 'success');
    refreshDiagnostics();
    if (run && run.onDone) run.onDone(applied, webRes);
  }

  function refreshDiagnostics() {
    try { if (window.LVHealth && LVHealth.regen) LVHealth.regen(); } catch (e) {}
    try { if (window.LVSettingsPage && LVSettingsPage.refreshDiag) LVSettingsPage.refreshDiag(); } catch (e2) {}
    try { if (window.LVSourceSettings && LVSourceSettings.render) LVSourceSettings.render(); } catch (e3) {}
  }

  function run(opts) {
    opts = opts || {};
    if (running) return false;
    if (!on()) {
      /* 关掉 = 旧路径：交给 check_all 的老逻辑 */
      return false;
    }
    if (!window.LVSourcePool || !LVSourcePool.testAll) { toast('源模块还没加载好', 'warning'); return false; }
    running = true;
    cancelled = false;
    var ids = LVSourcePool.allIds();
    var webList = [];
    try { webList = window.LVWebSites && LVWebSites.enabled ? LVWebSites.enabled() : []; } catch (e) {}
    costSheet(ids.length, webList.length, function () {
      stage1(ids, opts);
    });
    return true;
  }

  function stage1(ids, opts) {
    setStage(1, '准备探测 ' + ids.length + ' 个采集源…');
    var results = [];
    var done = 0;
    var t0 = Date.now();
    LVSourcePool.testAll(function (d, t, id, r) {
      results.push(r);
      done = d;
      setProgress(d, t, nameOf(id));
      logLine((r.ok ? '✓ ' : '✗ ') + nameOf(id) + ' · ' + (r.ok ? fmt(r.ms) : (r.reason || '不可用')), r.ok);
    }, 6).then(function (res) {
      if (cancelled) { finish({ onDone: opts.onDone }, null, null); return; }
      results = res.results || results;
      logLine('第 1 段完成：' + results.length + ' 个源，' + ms(t0) + '，通过 ' + results.filter(function (x) { return x.ok; }).length + ' 个', true);
      stage2(webOn(), results, opts);
    }).catch(function (e) {
      logLine('第 1 段出错：' + (e && e.message ? e.message : e), false);
      stage2(webOn(), results, opts);
    });
  }

  function webOn() {
    try { return window.LVWebSites && LVWebSites.enabled ? LVWebSites.enabled() : []; } catch (e) { return []; }
  }

  function stage2(sites, srcResults, opts) {
    setStage(2, '准备探测 ' + sites.length + ' 个网页源…');
    var out = { total: sites.length, ok: 0, unreachable: 0, login: 0, rows: [] };
    var i = 0;
    function step() {
      if (cancelled) { finish({ onDone: opts.onDone }, null, out); return; }
      if (i >= sites.length) {
        stage3(srcResults, out, opts);
        return;
      }
      var s = sites[i++];
      setProgress(i, sites.length, s.name || s.url);
      var p = (window.LVWebSites && LVWebSites.probe)
        ? LVWebSites.probe(s)
        : Promise.resolve({ ok: false, status: 'unreachable' });
      p.then(function (r) {
        out.rows.push({ url: s.url, name: s.name, ok: !!r.ok, status: r.status || (r.ok ? 'ok' : 'unreachable') });
        if (r.ok) out.ok++;
        else if (r.status === 'login') out.login++;
        else out.unreachable++;
        logLine((r.ok ? '✓ ' : '✗ ') + (s.name || s.url) + ' · ' + (r.ok ? '可搜' : (r.status === 'login' ? '需登录' : '不可达')), !!r.ok);
        step();
      }).catch(function () {
        out.unreachable++;
        logLine('✗ ' + (s.name || s.url) + ' · 不可达', false);
        step();
      });
    }
    step();
  }

  function stage3(srcResults, webRes, opts) {
    setStage(3, '刷新体检卡与源台账…');
    try {
      var before = LVSrcState.snapshot();
      writeJSON(K_UNDO, before);
    } catch (e) {}

    var legacyFails = [];
    var legacyIds = [];
    try {
      var legacy = LVSrcState.pendingLegacy();
      legacyIds = legacy.slice();
      var byId = {};
      for (var i = 0; i < srcResults.length; i++) byId[srcResults[i].id] = srcResults[i];
      for (var j = 0; j < legacy.length; j++) {
        var id = legacy[j];
        if (String(id).indexOf('http') === 0) continue;
        var r = byId[id];
        if (r && !r.ok) legacyFails.push({ id: id, reason: r.reason || '不可用' });
      }
    } catch (eL) {}

    function apply(disableIds) {
      var applied = null;
      try {
        if (disableIds) {
          LVSrcState.confirmLegacy(disableIds);
        }
        applied = LVSrcState.applySources(srcResults, legacyIds);
        try { LVSrcState.applyWeb(webRes.rows || []); } catch (eW) {}
        try { if (window.LVSourceSettings && LVSourceSettings.reloadSel) LVSourceSettings.reloadSel(); } catch (eS) {}
        try { if (window.LVSourceSettings && LVSourceSettings.render) LVSourceSettings.render(); } catch (eR) {}
      } catch (e2) {
        applied = { ok: false, reason: '应用失败：' + (e2 && e2.message ? e2.message : e2), enabled: [], disabled: [], unchanged: [], suggestions: [] };
      }
      finish({ onDone: opts.onDone }, applied, webRes);
    }

    if (legacyFails.length) {
      legacySheet(legacyFails, function (ids) {
        if (ids === null) {
          /* 先不处理：本轮不改任何源，legacy 保持待确认 */
          finish({ onDone: opts.onDone }, { ok: false, reason: '待确认源未处理，本轮未改动', enabled: [], disabled: [], unchanged: [], suggestions: [] }, webRes);
          return;
        }
        apply(ids);
      });
    } else {
      apply(null);
    }
  }

  function ms(t0) {
    var v = Date.now() - t0;
    return v >= 1000 ? (Math.round(v / 100) / 10) + 's' : v + 'ms';
  }

  function lastRun() { return readJSON(K_RUN, null); }
  function isRunning() { return running; }

  window.LVHealth3 = {
    run: run,
    lastRun: lastRun,
    isRunning: isRunning,
    trace: function () { return traceLog.slice(); },
    cancel: function () { cancelled = true; try { if (window.LVSourcePool && LVSourcePool._cancel) LVSourcePool._cancel(); } catch (e) {} },
    costText: function () {
      var a = 0, b = 0;
      try { a = LVSourcePool.allIds().length; } catch (e) {}
      try { b = window.LVWebSites && LVWebSites.enabled ? LVWebSites.enabled().length : 0; } catch (e2) {}
      return '本次将探测 ' + a + ' 个采集源 + ' + b + ' 个网页源，约消耗 30–60MB';
    }
  };
})();

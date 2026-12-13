/* ============================================================
 * check_all.js —— 统一体检入口（4.3.2）
 *
 * 一个按钮，两类源：
 *   1. 采集源：全池深度测（搜索 → m3u8 → 首分片）
 *   2. 网页源：suggest 探活
 * 全部跑完才应用；应用后给「本次变更」提示 + 撤销（1 小时内有效）。
 * 中途取消 = 整轮不应用。
 *
 * 搜索/起播时的观测只进 LVSrcHealth 台账，永远不在这里改配置。
 * 兼容 Chromium 74。
 * ============================================================ */
(function () {
  'use strict';
  var K_NOTICE = 'lvCheckNoticeV1';
  var K_UNDO = 'lvCheckUndoV1';
  var running = false;

  function $(id) { return document.getElementById(id); }
  function toast(m, t) { if (typeof showToast === 'function') showToast(m, t || 'info'); }
  function lsGet(k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return null; } }
  function lsDel(k) { try { localStorage.removeItem(k); } catch (e) {} }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }

  function hideNotice() {
    var box = $('lvCheckNotice');
    if (box) { box.style.display = 'none'; box.innerHTML = ''; }
  }

  function renderNotice(n) {
    var box = $('lvCheckNotice');
    if (!box || !n) return;
    var d = new Date(n.at + 8 * 3600 * 1000);
    var stamp = d.toISOString().slice(5, 16).replace('T', ' ');
    box.style.display = 'block';
    box.innerHTML = ''
      + '<div class="lv-set-row" style="border-bottom:0"><div style="min-width:0">'
      + '<div class="lv-set-name">' + (n.cancelled ? '体检已取消' : '上次体检') + ' · ' + esc(stamp) + '</div>'
      + '<div class="lv-set-sub">' + esc(n.text) + '</div></div>'
      + (n.canUndo ? '<button class="lv-set-btn" id="lvCheckUndo" type="button">撤销</button>' : '')
      + '</div>';
    var un = $('lvCheckUndo');
    if (un) un.addEventListener('click', undo);
  }

  function undo() {
    var u = lsGet(K_UNDO);
    if (!u) { toast('没有可撤销的变更', 'info'); return; }
    if (Date.now() - (u.at || 0) > 3600000) { lsDel(K_UNDO); toast('撤销已过期（超过 1 小时）', 'warning'); hideNotice(); return; }
    try {
      localStorage.setItem('selectedAPIs', JSON.stringify(u.sel || []));
      localStorage.setItem('lvSrcKnownV1', JSON.stringify(u.known || []));
      if (u.testedAt) localStorage.setItem('lvSrcTestedAtV1', String(u.testedAt));
      else localStorage.removeItem('lvSrcTestedAtV1');
    } catch (e) {}
    lsDel(K_UNDO);
    try {
      if (window.LVSourceSettings && LVSourceSettings.reloadSel) LVSourceSettings.reloadSel();
      if (window.LVSourceSettings && LVSourceSettings.render) LVSourceSettings.render();
    } catch (e2) {}
    hideNotice();
    toast('已恢复体检前的启用状态', 'success');
  }

  function done(poolRes, webRes) {
    running = false;
    var btn = $('lvCheckAll');
    if (btn) { btn.disabled = false; btn.textContent = '体检'; }
    var before = (poolRes && poolRes.before) || [];
    var after = (poolRes && poolRes.after) || [];
    var added = after.filter(function (x) { return before.indexOf(x) < 0; });
    var removed = before.filter(function (x) { return after.indexOf(x) < 0; });
    var parts = [];
    if (poolRes && poolRes.applied && poolRes.applied.ok) {
      parts.push('采集源可播 ' + poolRes.applied.usable.length + ' 个');
      if (added.length) parts.push('新启用 ' + added.length);
      if (removed.length) parts.push('停用 ' + removed.length);
    } else if (poolRes && poolRes.applied) {
      parts.push(poolRes.applied.reason || '采集源未改动');
    }
    if (webRes && webRes.total) parts.push('网页源 ' + webRes.ok + '/' + webRes.total + ' 可搜');
    var text = parts.join(' · ') || '没有可应用的结果';
    var n = { at: Date.now(), text: text, canUndo: !!(added.length || removed.length), cancelled: false };
    try { localStorage.setItem(K_NOTICE, JSON.stringify(n)); } catch (e) {}
    renderNotice(n);
  }

  function run() {
    if (running) return;
    /* 4.4.0：三段式开关打开时，整轮交给 health3（采集源 → 网页源 → 诊断） */
    try {
      if (window.LVHealth3 && window.LVFlags && LVFlags.get('health3')) {
        if (LVHealth3.isRunning()) return;
        var started = LVHealth3.run({});
        if (started) return;
      }
    } catch (e0) {}
    if (!window.LVSourceSettings || !LVSourceSettings.updateAll) { toast('源模块还没加载好', 'warning'); return; }
    running = true;
    var btn = $('lvCheckAll');
    if (btn) { btn.disabled = true; btn.textContent = '体检中…'; }
    hideNotice();
    var p;
    try {
      p = LVSourceSettings.updateAll({
        onDone: function (r) {
          if (!r || r.cancelled) {
            running = false;
            if (btn) { btn.disabled = false; btn.textContent = '体检'; }
            var n0 = { at: Date.now(), text: '采集源体检被取消，未应用任何改动', canUndo: false, cancelled: true };
            renderNotice(n0);
            return;
          }
          toast('采集源测完，接着测网页源…', 'info');
          var wp = (window.LVWebSites && LVWebSites.checkAll)
            ? LVWebSites.checkAll(true)
            : Promise.resolve({ ok: 0, total: 0 });
          wp.then(function (w) { done(r, w); }).catch(function () { done(r, { ok: 0, total: 0 }); });
        }
      });
    } catch (e) {
      running = false;
      if (btn) { btn.disabled = false; btn.textContent = '体检'; }
      toast('体检没启动：' + (e && e.message ? e.message : e), 'error');
      return;
    }
    if (p === null) {
      running = false;
      if (btn) { btn.disabled = false; btn.textContent = '体检'; }
    } else if (p && p.then) {
      /* 采集源那边已经在跑：等它结束，别把按钮永远卡在「体检中」 */
      p.then(function (r) {
        if (!r && running) { running = false; if (btn) { btn.disabled = false; btn.textContent = '体检'; } }
      });
    }
  }

  function boot() {
    var btn = $('lvCheckAll');
    if (btn) btn.addEventListener('click', run);
    var old = lsGet(K_NOTICE);
    if (old && Date.now() - (old.at || 0) < 86400000) renderNotice(old);
  }

  window.LVCheckAll = { run: run, undo: undo };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();

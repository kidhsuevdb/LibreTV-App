/* ============================================================
 * LibreTV 3.1 · 换源面板 + 自动换源（测速版）
 * - 面板：一行一个源 —— 名称 · 320ms · 4.2Mbps · 36集
 * - 自动：起播由 player_gate.js 选最优；播放中卡死 5 秒按测速顺序顺延
 * - 手动：面板里选任意源，保留集数与进度，之后卡死仍会顺延
 * ============================================================ */
(function () {
  'use strict';
  var qs = new URLSearchParams(location.search);
  var TITLE = (qs.get('title') || '').trim();
  var CUR_SRC = (qs.get('source') || '').trim();
  var CUR_SRC_ID = (qs.get('source_id') || qs.get('source_code') || '').trim();
  // 起播测速页（player_gate.js）会置 __lvGateActive，此时面板/看门狗都不该启动
  if (window.LVFailover || window.__lvGateActive) return;

  var STALL_MS = 5000;      // 卡死判定
  var LOAD_MS = 12000;      // 首画面看门狗
  var TICK = 500;

  var state = {
    items: null,
    partial: {},
    building: null,
    tried: {},
    excluded: {},
    switching: false,
    autoCount: 0,
    stalled: false
  };

  (qs.get('exclude') || '').split(',').forEach(function (x) {
    if (x) state.excluded[x] = 1;
  });
  try {
    var ac = parseInt(sessionStorage.getItem('lvauto:' + TITLE) || '0', 10);
    if (ac > 0 && !qs.get('picked')) state.autoCount = ac;
  } catch (e) {}

  function log() {
    try { console.log.apply(console, ['[lvfail]'].concat([].slice.call(arguments))); } catch (e) {}
  }
  function toast(msg, ms) {
    try { if (typeof window.__lvToast === 'function') return window.__lvToast(msg, ms); } catch (e) {}
    try { if (typeof showToast === 'function') return showToast(msg, 'info'); } catch (e) {}
  }
  function curTitle() {
    try { if (typeof currentVideoTitle !== 'undefined' && currentVideoTitle) return currentVideoTitle; } catch (e) {}
    return TITLE;
  }
  function curIndex() {
    try { if (typeof currentEpisodeIndex === 'number' && currentEpisodeIndex >= 0) return currentEpisodeIndex; } catch (e) {}
    var i = parseInt(qs.get('index') || '0', 10);
    return isNaN(i) ? 0 : i;
  }
  function curPosition() {
    try {
      var d = window.__lvdp;
      if (d && d.video && isFinite(d.video.currentTime)) return Math.floor(d.video.currentTime);
    } catch (e) {}
    return 0;
  }
  function lvplay() { return window.LVPlay || null; }

  function fmtMs(ms) { return ms ? (ms >= 1000 ? (ms / 1000).toFixed(1) + 's' : ms + 'ms') : ''; }
  function fmtSpeed(mbps) { return mbps ? mbps.toFixed(1) + 'Mbps' : ''; }

  function ensureBuild(force) {
    if (!lvplay()) return Promise.resolve([]);
    if (state.items && !force) return Promise.resolve(state.items);
    if (state.building) return state.building;
    var title = curTitle();
    if (!title) return Promise.resolve([]);
    state.building = lvplay().build(title, {
      needIndex: curIndex(),
      force: !!force,
      onProgress: function (done, total, item) {
        state.partial[item.sourceId || item.sourceName] = item;
        if (document.getElementById('lv-src-mask')) renderList();
      }
    }).then(function (items) {
      state.items = items || [];
      state.building = null;
      log('build done', state.items.length);
      if (document.getElementById('lv-src-mask')) renderList();
      return state.items;
    }).catch(function () {
      state.building = null;
      return state.items || [];
    });
    return state.building;
  }

  /* ---------------- 切换 ---------------- */
  function switchTo(item, opts) {
    opts = opts || {};
    if (!item || !item.eps || !item.eps.length) return false;
    var idx = curIndex();
    if (idx < 0) idx = 0;
    if (idx > item.eps.length - 1) idx = item.eps.length - 1;
    var pos = opts.keepPosition === false ? 0 : curPosition();
    var url = (item.mediaUrl && (item.probedIndex === undefined || item.probedIndex === idx))
      ? item.mediaUrl
      : (item.eps[idx] || item.eps[0]);
    try { localStorage.setItem('currentEpisodes', JSON.stringify(item.eps)); } catch (e) {}
    state.switching = true;
    closeSheet();
    var ex = Object.keys(state.excluded);
    var curId = CUR_SRC_ID || item.sourceId;
    if (opts.auto && curId && ex.indexOf(curId) < 0) ex.push(curId);
    var next = 'player.html?url=' + encodeURIComponent(url) +
      '&title=' + encodeURIComponent(curTitle()) +
      '&index=' + idx +
      '&position=' + pos +
      '&source=' + encodeURIComponent(item.sourceName || '') +
      '&source_id=' + encodeURIComponent(item.sourceId || '') +
      (opts.auto ? '&auto=0&picked=1' : '&auto=0&manual=1') +
      (ex.length ? ('&exclude=' + encodeURIComponent(ex.join(','))) : '');
    try { sessionStorage.setItem('lvauto:' + TITLE, String(state.autoCount)); } catch (e) {}
    toast(opts.auto ? ('已自动换到 ' + (item.sourceName || '备用源')) : ('正在切换到 ' + (item.sourceName || '')), 1800);
    setTimeout(function () { location.href = next; }, 160);
    return true;
  }

  /* ---------------- 自动换源 ---------------- */
  function failQueue() {
    var items = state.items || [];
    var curId = CUR_SRC_ID || '';
    var curName = CUR_SRC || '';
    return items.filter(function (it) {
      if (!it.ok || !it.eps || !it.eps.length) return false;
      if (it.sourceId && it.sourceId === curId) return false;
      if (!it.sourceId && it.sourceName === curName) return false;
      var key = it.sourceId || it.sourceName;
      if (state.tried[key]) return false;
      if (lvplay() && lvplay().isBlocked(it.sourceId)) return false;
      if (state.excluded[it.sourceId] || state.excluded[it.sourceName]) return false;
      return true;
    });
  }
  function pickNext() {
    var q = failQueue();
    return q.length ? q[0] : null;
  }
  function markCurrentFailed() {
    var lp = lvplay();
    if (!lp) return;
    var id = CUR_SRC_ID;
    if (!id) {
      (lp.sources() || []).forEach(function (s) { if (!id && s.name === CUR_SRC) id = s.id; });
    }
    if (id) lp.markHealth(id, false, 0, 0);
  }

  function fail(reason) {
    if (state.switching || state.stalled) return 'switching';
    state.stalled = true;
    markCurrentFailed();
    state.autoCount++;
    log('fail', reason, 'auto#' + state.autoCount);
    try { sessionStorage.setItem('lvauto:' + TITLE, String(state.autoCount)); } catch (e) {}
    if (state.items) {
      var next = pickNext();
      if (next) {
        state.tried[next.sourceId || next.sourceName] = 1;
        switchTo(next, { auto: true });
        return 'switching';
      }
      toast('一圈源都试过了 · 打开换源面板看看', 2600);
      setTimeout(openSheet, 800);
      return 'none';
    }
    toast('这个源播不了，正在找备用源…', 2200);
    ensureBuild().then(function () {
      if (state.switching) return;
      var n = pickNext();
      if (n) {
        state.tried[n.sourceId || n.sourceName] = 1;
        switchTo(n, { auto: true });
      } else {
        toast('一圈源都试过了 · 打开换源面板看看', 2600);
        setTimeout(openSheet, 800);
      }
    });
    return 'waiting';
  }

  /** 兼容旧钩子：播放器 fatal error 时调用 */
  window.__lvPlayFail = function (reason) { return fail(reason || '播放错误'); };

  /* ---------------- 卡死监控 ---------------- */
  function startStallWatch() {
    var t0 = Date.now();
    var lastTime = -1, lastMove = Date.now();
    var lastBuf = -1, bufMove = Date.now();
    var started = false;
    function reset() {
      lastMove = Date.now();
      bufMove = Date.now();
    }
    var timer = setInterval(function () {
      var dp = window.__lvdp;
      var v = dp && dp.video;
      if (!v) return;
      if (v.error) { fail('播放器报错 ' + (v.error.code || '')); return; }
      if (document.hidden || v.paused || v.seeking || state.switching) {
        reset();
        return;
      }
      var now = Date.now();
      if (v.currentTime > lastTime + 0.15) {
        lastTime = v.currentTime;
        lastMove = now;
      }
      var bufEnd = 0;
      try { if (v.buffered && v.buffered.length) bufEnd = v.buffered.end(v.buffered.length - 1); } catch (e) {}
      if (bufEnd > lastBuf + 0.1) {
        lastBuf = bufEnd;
        bufMove = now;
      }
      if (!started) {
        if (v.readyState >= 2 && v.currentTime > 0) started = true;
        reset();
        if (now - t0 > LOAD_MS) fail('12 秒没有画面');
        return;
      }
      var still = Math.min(now - lastMove, now - bufMove);
      if (still >= STALL_MS && v.readyState < 3) {
        fail('卡住 ' + Math.round(still / 1000) + ' 秒');
      }
    }, TICK);
    try { window.addEventListener('pagehide', function () { clearInterval(timer); }); } catch (e) {}
  }

  /* ---------------- 换源面板 ---------------- */
  var STYLE_ID = 'lv-failover-style';
  function injectStyle() {
    if (document.getElementById(STYLE_ID)) return;
    var css = [
      '.lv-src-mask{position:fixed;inset:0;background:rgba(0,0,0,.72);z-index:9998;display:flex;align-items:flex-end;justify-content:center}',
      '.lv-src-panel{width:100%;max-width:720px;max-height:82vh;overflow:auto;background:#141414;border:1px solid #2c2c2c;border-radius:16px 16px 0 0;padding:14px 14px 18px;color:#eee;box-sizing:border-box}',
      '.lv-src-head{display:flex;justify-content:space-between;align-items:center;font-weight:600;font-size:15px;margin-bottom:6px}',
      '.lv-sheet-x{background:#222;border:1px solid #333;color:#ccc;border-radius:8px;padding:4px 10px;font-size:13px}',
      '.lv-src-title{color:#8b8b8b;font-size:12px;line-height:1.5;margin:2px 0 10px}',
      '.lv-src-item{padding:12px;border-radius:10px;background:#1d1d1d;margin-bottom:8px;border:1px solid transparent;color:#eee;font:inherit;text-align:left;width:100%;display:flex;justify-content:space-between;align-items:center;gap:12px}',
      '.lv-src-item:focus{outline:none}',
      '.lv-src-item.tv-focus{outline:3px solid #f5c518 !important;outline-offset:-3px;background:#262626}',
      '.lv-src-item.lv-ok .lv-src-state{color:#63d471}',
      '.lv-src-item.lv-ok.lv-slow .lv-src-state{color:#f5c518}',
      '.lv-src-item.lv-bad{opacity:.5}',
      '.lv-src-item.lv-current{border-color:rgba(0,204,255,.55);background:rgba(0,204,255,.08)}',
      '.lv-src-item b{font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.lv-src-state{color:#8b8b8b;font-size:12px;flex-shrink:0;text-align:right}',
      '.lv-src-sub{color:#7d7d7d;font-size:11px;margin-top:3px}',
      '.lv-src-auto{color:#f5c518;font-size:12px;padding:2px 2px 8px}',
      '.lv-src-foot{color:#777;font-size:11px;padding-top:8px;border-top:1px solid #262626}'
    ].join('\n');
    var s = document.createElement('style');
    s.id = STYLE_ID;
    s.textContent = css;
    document.head.appendChild(s);
  }

  function closeSheet() {
    var m = document.getElementById('lv-src-mask');
    if (m && m.parentNode) m.parentNode.removeChild(m);
  }
  window.lvCloseDrawer = closeSheet;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function rowFor(item, opts) {
    opts = opts || {};
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'lv-src-item';
    var name = item.sourceName || item.source_name || '源';
    var parts = [];
    if (item.ok) {
      var meta = [];
      if (item.ms) meta.push(fmtMs(item.ms));
      if (item.mbps) meta.push(fmtSpeed(item.mbps));
      meta.push((item.eps ? item.eps.length : 0) + ' 集');
      parts.push(meta.join(' · '));
    } else {
      parts.push(item.failReason || '不可用');
    }
    var stateText = parts.join(' ');
    if (opts.current) {
      stateText = '正在用' + (item.ms ? ' · ' + fmtMs(item.ms) : '');
    }
    if (item.blocked) stateText = (stateText ? stateText + ' · ' : '') + '已降权';
    b.innerHTML = '<span style="min-width:0"><b>' + esc(name) + '</b><div class="lv-src-sub">' +
      esc(item.groupName || '') + '</div></span>' +
      '<span class="lv-src-state">' + esc(stateText) + '</span>';
    if (opts.current) b.classList.add('lv-current');
    if (item.ok) {
      b.classList.add('lv-ok');
      if (item.mbps && item.mbps < 1.2) b.classList.add('lv-slow');
    } else if (item.failReason) b.classList.add('lv-bad');
    b.disabled = !item.ok;
    b.onclick = function () {
      if (!item.ok) return;
      switchTo(item, { auto: false });
    };
    return b;
  }

  function renderList() {
    var listEl = document.getElementById('lv-src-list');
    var autoEl = document.getElementById('lv-src-auto');
    if (!listEl) return;
    var items = state.items || [];
    var partial = Object.keys(state.partial).map(function (k) { return state.partial[k]; });
    if (!items.length && partial.length) {
      items = lvplay() ? lvplay().rank(partial) : partial;
    }
    listEl.innerHTML = '';
    if (!items.length) {
      listEl.innerHTML = '<div class="lv-src-title">' +
        (state.building ? '正在测速各源…（首次约 3–8 秒）' : '没有勾选视频源，或全部源都没有这部片。') + '</div>';
    } else {
      var lp = lvplay();
      var curRow = null;
      items.forEach(function (it) {
        if (lp && it.ok && lp.isBlocked(it.sourceId)) it.blocked = true;
        var isCur = (it.sourceId && it.sourceId === CUR_SRC_ID) || (!CUR_SRC_ID && it.sourceName === CUR_SRC);
        var row = rowFor(it, { current: isCur });
        if (isCur) curRow = row;
        listEl.appendChild(row);
      });
      if (curRow && window.__tvFocus) setTimeout(function () { window.__tvFocus(curRow); }, 50);
    }
    if (autoEl) {
      var done = Object.keys(state.partial).length;
      var txt = '自动换源：已顺延 ' + state.autoCount + ' 次';
      if (state.building) txt += ' · 测速中 ' + done + '/?';
      autoEl.textContent = txt;
    }
  }

  function openSheet() {
    if (document.getElementById('lv-src-mask')) return;
    injectStyle();
    var mask = document.createElement('div');
    mask.id = 'lv-src-mask';
    mask.className = 'lv-src-mask';
    var panel = document.createElement('div');
    panel.className = 'lv-src-panel';
    panel.innerHTML = '<div class="lv-src-head"><span>换源 · ' + esc(curTitle() || '当前视频') + '</span>' +
      '<button class="lv-sheet-x" type="button">关闭</button></div>' +
      '<div class="lv-src-title">停在第 ' + (curIndex() + 1) + ' 集、保留进度；按速度排序，Mbps 越高越不容易卡。</div>' +
      '<div class="lv-src-auto" id="lv-src-auto"></div>' +
      '<div class="lv-src-list" id="lv-src-list"></div>' +
      '<div class="lv-src-foot">当前：' + esc(CUR_SRC || '未知') + ' · 测速结果 10 分钟内复用</div>';
    mask.appendChild(panel);
    mask.addEventListener('click', function (e) { if (e.target === mask) closeSheet(); });
    panel.querySelector('.lv-sheet-x').onclick = closeSheet;
    document.body.appendChild(mask);

    var cached = lvplay() ? lvplay().cacheGet(curTitle()) : null;
    if (cached && cached.length && !state.items) state.items = cached;
    renderList();
    if (!state.items) ensureBuild().then(renderList);
  }

  /* 后台预热：播放 2.5 秒后开始测，失败时可直接切 */
  function warm() {
    if (!lvplay()) return;
    setTimeout(function () {
      if (state.items || state.building) return;
      ensureBuild().catch(function () {});
    }, 2500);
  }

  window.LVFailover = {
    open: openSheet,
    close: closeSheet,
    switchTo: switchTo,
    ensureBuild: ensureBuild,
    pickNext: pickNext,
    fail: fail,
    state: state
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { warm(); startStallWatch(); });
  } else {
    warm();
    startStallWatch();
  }
  // 起播测速页留下的一句话（已选 X · 780ms · 5.1Mbps）
  try {
    var pickMsg = sessionStorage.getItem('lvpickmsg');
    if (pickMsg) {
      sessionStorage.removeItem('lvpickmsg');
      setTimeout(function () { toast(pickMsg, 2600); }, 900);
    }
  } catch (e) {}
  log('ready', TITLE, CUR_SRC);
})();

/* ============================================================
 * LibreTV 3.5.0 · 换源面板（余量排序 + 镜像折叠）· 卡顿只提示不换源
 * - 面板：一行一个源 —— 名称 · 谷值 · 码率 · 余量 · 集数
 * - 起播：player_gate.js 测速后选源（3 秒软超时，超时先用当前源）
 * - 播放中卡死：底部提示条 +「换个源」按钮，绝不自动切
 * ============================================================ */
(function () {
  'use strict';
  var qs = new URLSearchParams(location.search);
  if (qs.get('local') === '1') {
    window.LVFailover = { open: function () {} };
    return;
  }
  var TITLE = (qs.get('title') || '').trim();
  var CUR_SRC = (qs.get('source') || '').trim();
  var CUR_SRC_ID = (qs.get('source_id') || qs.get('source_code') || '').trim();
  // 起播测速页（player_gate.js）会置 __lvGateActive，此时面板/看门狗都不该启动
  if (window.LVFailover || window.__lvGateActive) return;

  var STALL_MS = 5000;      // 卡死判定
  var LOAD_MS = 12000;      // 首画面看门狗
  try { if (window.LVFlags && !LVFlags.get('timeout')) LOAD_MS = 20000; } catch (eT) {}
  var TICK = 500;

  var state = {
    items: null,
    partial: {},
    building: null,
    tried: {},
    excluded: {},
    switching: false,
    autoCount: 0,
    stalled: false,
    stalls: 0,
    famOpen: {}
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

  function ensureBuild(force, opts) {
    if (!lvplay()) return Promise.resolve([]);
    if (state.items && !force) return Promise.resolve(state.items);
    if (state.building) return state.building;
    var title = curTitle();
    if (!title) return Promise.resolve([]);
    state.building = lvplay().build(title, {
      needIndex: curIndex(),
      force: !!force,
      concurrency: (opts && opts.concurrency) || 4,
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
    try { if (window.LVPerf) LVPerf.switchStart({ id: item.sourceId, source: item.sourceName }); } catch (e) {}

    /* 4.1.0：单文档换源。先原地换，失败才整页重载。 */
    var inPlace = false;
    try {
      inPlace = window.lvSwitchToSource
        ? window.lvSwitchToSource(url, idx, pos, item.sourceName, item.sourceId, item.eps)
        : false;
    } catch (e) { inPlace = false; }
    if (inPlace) {
      CUR_SRC = item.sourceName || '';
      CUR_SRC_ID = item.sourceId || '';
      state.switching = false;
      try { if (window.LVPerf) LVPerf.switchBegin(); } catch (e) {}
      toast(opts.auto ? ('已自动换到 ' + (item.sourceName || '备用源')) : ('已切换到 ' + (item.sourceName || '')), 1800);
      return true;
    }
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
    if (state.switching) return 'switching';
    // 卡死监控每 500ms 会重复触发，8 秒内只算一次，避免提示条疯狂累加
    var now = Date.now();
    if (now - (state.lastFailAt || 0) < 8000) return 'hint';
    state.lastFailAt = now;
    markCurrentFailed();
    state.stalls = (state.stalls || 0) + 1;
    log('stall', reason, '#' + state.stalls);
    // 3.5.0：卡一下不自动换。只有「这个源根本没起来」（12 秒无画面 / 播放器报错）
    // 且本机判定它不可达、又有可达备选时，才顺延一次；只跳一次，不来回折腾。
    if (!state.autoSwitched && /12\s*秒(没有)?画面|播放器报错/.test(String(reason))) {
      var alt = pickReachableAlt();
      if (alt) {
        state.autoSwitched = true;
        log('auto-switch →', alt.sourceId || alt.sourceName);
        switchTo(alt, { auto: true });
        return 'switching';
      }
    }
    showStallHint(reason);
    return 'hint';
  }

  /** 可达备选：面板列表里已有、非当前、测速通过、且本机判定可达的第一个 */
  function pickReachableAlt() {
    if (!window.LVReach || !state.items) return null;
    for (var i = 0; i < state.items.length; i++) {
      var it = state.items[i];
      if (!it || !it.ok || isCurrent(it)) continue;
      if (window.LVReach.status(it.sourceId) === 'ok') return it;
    }
    return null;
  }

  /** 底部提示条：这一集卡了几次 + 一个「换个源」按钮 */
  function showStallHint(reason) {
    /* 4.4.2：电视端不再挂一个点不到的底部浮条，统一进入 HUD 的可达按钮。 */
    if (window.__TV_MODE && window.LVTVHUD && typeof window.LVTVHUD.onStall === 'function') {
      window.LVTVHUD.onStall(reason, state.stalls);
      return;
    }
    injectStyle();
    var el = document.getElementById('lv-stall-hint');
    if (!el) {
      el = document.createElement('div');
      el.id = 'lv-stall-hint';
      el.className = 'lv-stall-hint';
      el.innerHTML = '<span class="lv-sh-txt"></span>' +
        '<button type="button" class="lv-sh-go">换个源</button>' +
        '<button type="button" class="lv-sh-x">×</button>';
      el.querySelector('.lv-sh-go').onclick = function () { openSheet(); };
      el.querySelector('.lv-sh-x').onclick = function () {
        if (el.parentNode) el.parentNode.removeChild(el);
      };
      (document.body || document.documentElement).appendChild(el);
    }
    el.querySelector('.lv-sh-txt').textContent =
      '这一集卡了 ' + state.stalls + ' 次' + (reason ? '（' + reason + '）' : '') + '，建议换个源';
    clearTimeout(showStallHint._t);
    showStallHint._t = setTimeout(function () {
      try { if (el.parentNode) el.parentNode.removeChild(el); } catch (e) {}
    }, 12000);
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
      /* 4.4.1：弹层层级只由 player_extras.js 一处定义（2147483647）。
         这里重复定义会盖掉它，全屏播放器 z-index:100000 会把整个面板压到下面，
         表现就是点“换源”没反应。删掉这条，别再抄回来。 */
      '.lv-src-panel{width:100%;max-width:720px;max-height:82vh;overflow:auto;background:#141414;border:1px solid #2c2c2c;border-radius:16px 16px 0 0;padding:14px 14px 18px;color:#eee;box-sizing:border-box}',
      '.lv-src-head{display:flex;justify-content:space-between;align-items:center;font-weight:600;font-size:15px;margin-bottom:6px}',
      '.lv-sheet-x{background:#222;border:1px solid #333;color:#ccc;border-radius:8px;padding:4px 10px;font-size:13px}',
      '.lv-src-title{color:#8b8b8b;font-size:12px;line-height:1.5;margin:2px 0 10px}',
      '.lv-src-item{padding:14px 12px;min-height:52px;border-radius:10px;background:#1d1d1d;margin-bottom:8px;border:1px solid transparent;color:#eee;font:inherit;text-align:left;width:100%;display:flex;justify-content:space-between;align-items:center;gap:12px}',
      '.lv-src-item:focus{outline:none}',
      '.lv-src-item.tv-focus{outline:3px solid #f5c518 !important;outline-offset:-3px;background:#262626}',
      '.lv-src-item.lv-ok .lv-src-state{color:#63d471}',
      '.lv-src-item.lv-ok.lv-slow .lv-src-state{color:#f5c518}',
      '.lv-src-item.lv-risky .lv-src-state{color:#ff7b72}',
      '.lv-src-item.lv-no-reach{opacity:.6}',
      '.lv-src-item.lv-no-reach .lv-src-state{color:#ff9b93}',
      '.lv-src-item.v-ok{border-color:rgba(99,212,113,.30)}',
      '.lv-src-item.v-warn{border-color:rgba(245,197,24,.32)}',
      '.lv-src-item.v-bad{border-color:rgba(255,123,114,.30)}',
      '.lv-vd{display:inline-block;padding:1px 7px;border-radius:6px;font-size:11px;font-weight:700;margin-right:7px;vertical-align:2px}',
      '.v-ok .lv-vd{background:rgba(99,212,113,.16);color:#63d471}',
      '.v-warn .lv-vd{background:rgba(245,197,24,.16);color:#f5c518}',
      '.v-bad .lv-vd{background:rgba(255,123,114,.16);color:#ff7b72}',
      '.v-ok .lv-src-state{color:#9fe0a8}',
      '.v-warn .lv-src-state{color:#f5c518}',
      '.v-bad .lv-src-state{color:#ff9c94}',
      '.lv-cur-dot{font-size:11px;color:#00ccff;margin-right:7px;border:1px solid rgba(0,204,255,.5);border-radius:6px;padding:1px 6px}',
      '.lv-src-family{width:100%;margin:-2px 0 8px;padding:8px 12px;border-radius:8px;background:#171717;border:1px dashed #2f2f2f;color:#8b8b8b;font:inherit;font-size:11px;text-align:left}',
      '.lv-src-family:active{background:#1f1f1f}',
      '.lv-src-foot{display:flex;justify-content:space-between;align-items:center;gap:10px;color:#777;font-size:11px;padding-top:8px;border-top:1px solid #262626}',
      '.lv-retest{background:#222;border:1px solid #3a3a3a;color:#cfcfcf;border-radius:8px;padding:5px 10px;font:inherit;font-size:12px;flex-shrink:0}',
      '.lv-retest[disabled]{opacity:.5}',
      '.lv-stall-hint{position:fixed;left:10px;right:10px;bottom:calc(16px + env(safe-area-inset-bottom));z-index:2147483645;display:flex;align-items:center;gap:8px;padding:10px 12px;border-radius:12px;background:rgba(32,32,32,.96);border:1px solid #3a3a3a;color:#e8e8e8;font:13px/1.4 system-ui,-apple-system,"PingFang SC",sans-serif;box-shadow:0 8px 24px rgba(0,0,0,.5)}',
      '.lv-stall-hint .lv-sh-txt{flex:1;min-width:0}',
      '.lv-stall-hint .lv-sh-go{background:#00ccff;border:0;color:#04222b;border-radius:8px;padding:6px 12px;font:inherit;font-weight:600;flex-shrink:0}',
      '.lv-stall-hint .lv-sh-x{background:transparent;border:0;color:#8b8b8b;font-size:18px;line-height:1;padding:0 4px}',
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

  function marginOf(it) {
    return (it && it.ok && it.bitrate > 0 && it.mbps > 0) ? (it.mbps / it.bitrate) : 0;
  }

  /** 一句话结论：流畅 / 一般 / 拥堵（余量为主，起播为辅） */
  function verdictOf(it) {
    if (!it || !it.ok) return { key: 'bad', text: '拥堵', cls: 'v-bad' };
    var mg = marginOf(it);
    var slowStart = (it.ms || 0) > 1500;
    if (mg >= 1.5 && !slowStart) return { key: 'ok', text: '流畅', cls: 'v-ok' };
    if (mg >= 1.2) return { key: 'warn', text: '一般', cls: 'v-warn' };
    return { key: 'bad', text: '拥堵', cls: 'v-bad' };
  }

  function rowFor(item, opts) {
    opts = opts || {};
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'lv-src-item';
    var name = item.sourceName || item.source_name || '源';
    var mg = marginOf(item);
    var v = verdictOf(item);
    var stateText = '', subText = '';
    if (item.ok) {
      var meta = [];
      if (item.mbps) meta.push('谷值 ' + item.mbps.toFixed(1));
      if (item.bitrate) meta.push('码率 ' + item.bitrate.toFixed(1));
      if (mg) meta.push(mg.toFixed(1) + '×');
      stateText = meta.join(' · ');
      var sub = [];
      if (item.eps && item.eps.length) sub.push(item.eps.length + ' 集');
      if (item.segDur) sub.push(item.segDur + 's/片');
      if (item.ms) sub.push(fmtMs(item.ms) + ' 起播');
      subText = sub.join(' · ');
    } else {
      stateText = item.failReason || '不可用';
    }
    if (item.blocked) stateText += ' · 已降权';
    // 可达性是公共判据：任何类别的源都同一套标记
    if (window.LVReach && window.LVReach.isBad(item.sourceId || item.id)) {
      stateText = '本机连不上' + (stateText ? ' · ' + stateText : '');
      b.classList.add('lv-no-reach');
    }
    b.classList.add(v.cls);
    b.innerHTML = '<span style="min-width:0"><span class="lv-vd">' + v.text + '</span>' +
      (opts.current ? '<span class="lv-cur-dot">正在用</span>' : '') +
      '<b>' + esc(name) + '</b>' +
      (subText ? '<div class="lv-src-sub">' + esc(subText) + '</div>' : '') + '</span>' +
      '<span class="lv-src-state">' + esc(stateText) + '</span>';
    if (opts.current) b.classList.add('lv-current');
    b.disabled = !item.ok;
    b.onclick = function () {
      if (!item.ok) return;
      switchTo(item, { auto: false });
    };
    return b;
  }

  function isCurrent(it) {
    return (it.sourceId && it.sourceId === CUR_SRC_ID) || (!CUR_SRC_ID && it.sourceName === CUR_SRC);
  }
  function srcName(it) { return it.sourceName || it.source_name || '源'; }
  function freshnessText() {
    var lp = lvplay();
    var age = lp && lp.cacheAge ? lp.cacheAge(curTitle()) : -1;
    if (age < 0) return '还没测过速';
    var s = Math.round(age / 1000);
    if (s < 60) return '测速于 ' + s + ' 秒前 · 不是实时';
    return '测速于 ' + Math.round(s / 60) + ' 分钟前 · 不是实时';
  }

  function renderList() {
    var listEl = document.getElementById('lv-src-list');
    var autoEl = document.getElementById('lv-src-auto');
    if (!listEl) return;
    var items = state.items || [];
    var partial = Object.keys(state.partial).map(function (k) { return state.partial[k]; });
    if (!state.items && partial.length) items = partial;
    var lp = lvplay();
    items = lp ? lp.rank(items) : items;
    listEl.innerHTML = '';
    if (!items.length) {
      listEl.innerHTML = '<div class="lv-src-title">' +
        (state.building ? '正在测速各源…（首次约 3–8 秒）' : '没有勾选视频源，或全部源都没有这部片。') + '</div>';
    } else {
      var curRow = null;
      var groups = {}, order = [];
      items.forEach(function (it) {
        if (lp && it.ok && lp.isBlocked(it.sourceId)) it.blocked = true;
        // 指纹相同 = 同一套切片（同一后端换域名），折叠到一组
        var k = it.sig || ('n:' + srcName(it));
        if (!groups[k]) { groups[k] = []; order.push(k); }
        groups[k].push(it);
      });
      order.forEach(function (k) {
        var g = groups[k];
        var head = g[0], rest = g.slice(1);
        var row = rowFor(head, { current: isCurrent(head) });
        if (isCurrent(head)) curRow = row;
        listEl.appendChild(row);
        if (rest.length) {
          var more = document.createElement('button');
          more.type = 'button';
          more.className = 'lv-src-family';
          more.textContent = '另有 ' + rest.length + ' 个源共用同一套切片（' +
            rest.map(srcName).join(' / ') + '）' + (state.famOpen[k] ? ' 收起' : ' 展开');
          more.onclick = function () { state.famOpen[k] = !state.famOpen[k]; renderList(); };
          listEl.appendChild(more);
          if (state.famOpen[k]) {
            rest.forEach(function (it2) {
              var r2 = rowFor(it2, { current: isCurrent(it2) });
              if (isCurrent(it2)) curRow = r2;
              listEl.appendChild(r2);
            });
          }
        }
      });
      if (curRow && window.__tvFocus) setTimeout(function () { window.__tvFocus(curRow); }, 50);
    }
    if (autoEl) {
      var done = Object.keys(state.partial).length;
      autoEl.textContent = state.building ? ('测速中 ' + done + '/?') : freshnessText();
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
    panel.innerHTML = '<div class="lv-src-head"><span>换源 · ' + esc(curTitle() || '当前视频') +
      '（第 ' + (curIndex() + 1) + ' 集）</span>' +
      '<button class="lv-sheet-x" type="button">关闭</button></div>' +
      '<div class="lv-src-title"><span style="color:#63d471">流畅</span> ＝ 余量≥1.5× 且起播≤1.5s；' +
      '<span style="color:#f5c518">一般</span> ＝ 余量 1.2–1.5×；' +
      '<span style="color:#ff7b72">拥堵</span> ＝ 余量&lt;1.2× 或拉不动。' +
      '余量 = 谷值 ÷ 码率。换源停在当前集、当前进度。</div>' +
      '<div class="lv-src-auto" id="lv-src-auto"></div>' +
      '<div class="lv-src-list" id="lv-src-list"></div>' +
      '<div class="lv-src-foot"><span id="lv-src-ft">当前：' + esc(CUR_SRC || '未知') + '</span>' +
      '<button type="button" class="lv-retest" id="lv-retest">重新测速</button></div>';
    mask.appendChild(panel);
    mask.addEventListener('click', function (e) { if (e.target === mask) closeSheet(); });
    panel.querySelector('.lv-sheet-x').onclick = closeSheet;
    document.body.appendChild(mask);

    var cached = lvplay() ? lvplay().cacheGet(curTitle()) : null;
    if (cached && cached.length && !state.items) state.items = cached;
    renderList();

    var retest = document.getElementById('lv-retest');
    if (retest) retest.onclick = function () {
      if (state.building) return;
      retest.disabled = true;
      retest.textContent = '测速中…';
      state.partial = {};
      ensureBuild(true).then(function () {
        retest.disabled = false;
        retest.textContent = '重新测速';
        renderList();
      });
    };

    var age = (lvplay() && lvplay().cacheAge) ? lvplay().cacheAge(curTitle()) : -1;
    if (!state.items) {
      ensureBuild().then(renderList);
    } else if (age < 0 || age > 3 * 60 * 1000) {
      // 先给旧结果，同时静默重测（不挡操作、不弹窗）
      setTimeout(function () {
        if (!document.getElementById('lv-src-mask')) return;
        ensureBuild(true).then(renderList);
      }, 150);
    }
  }

  /* 后台预热：3.5.0 起挪到开播 12 秒后、并发 2。
     原来的 2.5 秒 + 全并发会在正片刚起播、缓冲最薄的时候把带宽抢走——
     实测这是「一开播就卡一下」的直接来源之一。buffer 已经大于 15 秒就不测了。 */
  function warm() {
    if (!lvplay()) return;
    setTimeout(function () {
      if (state.items || state.building) return;
      try {
        var v = window.__lvdp && window.__lvdp.video;
        if (v && v.buffered && v.buffered.length) {
          var end = v.buffered.end(v.buffered.length - 1);
          if (end - v.currentTime > 15) return;
        }
      } catch (e) {}
      ensureBuild(null, { concurrency: 2 }).catch(function () {});
    }, 12000);
  }

  /* 单文档换源后同步「当前源」，否则面板会把旧源标成当前 */
  document.addEventListener('lv:source-changed', function (e) {
    var d = (e && e.detail) || {};
    if (d.id) CUR_SRC_ID = d.id;
    if (d.name) CUR_SRC = d.name;
    try { if (document.getElementById('lv-src-mask')) renderList(); } catch (e2) {}
  });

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

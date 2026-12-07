/* ============================================================
 * LibreTV TV 2.1.0 · 换源面板 + 自动换源
 * - 面板：一行一个源，按钮元素（遥控器可聚焦），显示线路/延迟/集数/原因
 * - 自动：播放失败或 12s 看门狗触发时，按测速顺序切到下一个可用源
 * - 手动：面板里选任意源，保留集数与进度
 * ============================================================ */
(function () {
  'use strict';
  if (window.LVFailover) return;

  var qs = new URLSearchParams(location.search);
  var TITLE = (qs.get('title') || '').trim();
  var CUR_SRC = (qs.get('source') || '').trim();
  var CUR_SRC_ID = (qs.get('source_id') || qs.get('source_code') || '').trim();

  var state = {
    items: null,
    building: null,
    tried: {},
    excluded: {},
    switching: false,
    autoCount: 0
  };

  (qs.get('exclude') || '').split(',').forEach(function (x) {
    if (x) state.excluded[x] = 1;
  });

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

  function ensureBuild(force) {
    if (!lvplay()) return Promise.resolve([]);
    if (state.items && !force) return Promise.resolve(state.items);
    if (state.building) return state.building;
    var title = curTitle();
    if (!title) return Promise.resolve([]);
    state.building = lvplay().build(title, { needIndex: curIndex(), force: !!force }).then(function (items) {
      state.items = items || [];
      state.building = null;
      log('build done', state.items.length);
      return state.items;
    }).catch(function () {
      state.building = null;
      return state.items || [];
    });
    return state.building;
  }

  /* ---------------- 切换 ---------------- */
  function switchTo(item) {
    if (!item || !item.eps || !item.eps.length) return false;
    var idx = curIndex();
    if (idx < 0) idx = 0;
    if (idx > item.eps.length - 1) idx = item.eps.length - 1;
    var pos = curPosition();
    // 探测过的那一集直接用已解析的 media 地址，少一次 master→media 往返
    var url = (item.mediaUrl && (item.probedIndex === undefined || item.probedIndex === idx))
      ? item.mediaUrl
      : (item.eps[idx] || item.eps[0]);
    try { localStorage.setItem('currentEpisodes', JSON.stringify(item.eps)); } catch (e) {}
    var title = curTitle();
    state.switching = true;
    closeSheet();
    var next = 'player.html?url=' + encodeURIComponent(url) +
      '&title=' + encodeURIComponent(title) +
      '&index=' + idx +
      '&position=' + pos +
      '&source=' + encodeURIComponent(item.sourceName || '') +
      '&source_id=' + encodeURIComponent(item.sourceId || '') +
      (item.auto ? '&auto=1' : '') +
      (function () {
        var ex = Object.keys(state.excluded);
        if (item.auto && CUR_SRC_ID && ex.indexOf(CUR_SRC_ID) < 0) ex.push(CUR_SRC_ID);
        return ex.length ? ('&exclude=' + encodeURIComponent(ex.join(','))) : '';
      })();
    toast(item.auto ? ('已自动换到 ' + (item.sourceName || '备用源')) : ('正在切换到 ' + (item.sourceName || '')), 1800);
    setTimeout(function () { location.href = next; }, 120);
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
      if (state.tried[it.sourceId || it.sourceName]) return false;
      if (lvplay() && lvplay().isBlocked(it.sourceId)) return false;
      if (state.excluded[it.sourceId] || state.excluded[it.sourceName]) return false;
      return true;
    });
  }

  function pickNext() {
    var q = failQueue();
    return q.length ? q[0] : null;
  }

  function markCurrentFailed(reason) {
    var lp = lvplay();
    if (!lp) return;
    var id = CUR_SRC_ID;
    if (!id) {
      (lp.sources() || []).forEach(function (s) {
        if (!id && s.name === CUR_SRC) id = s.id;
      });
    }
    if (id) lp.markHealth(id, false, 0);
  }

  /** 播放器上报：致命错误 / 超时。返回 'switching' | 'none' | 'waiting' */
  window.__lvPlayFail = function (reason) {
    if (state.switching) return 'switching';
    markCurrentFailed(reason);
    state.autoCount++;
    if (state.items) {
      var next = pickNext();
      if (next) {
        state.tried[next.sourceId || next.sourceName] = 1;
        log('auto switch', next.sourceName, reason);
        switchTo(Object.assign({}, next, { auto: true }));
        return 'switching';
      }
      toast('没有可用的备用源 · 打开换源面板看看原因', 2600);
      setTimeout(openSheet, 900);
      return 'none';
    }
    // 候选还没测完：最多等 4 秒
    toast('这个源播不了，正在找备用源…', 2200);
    ensureBuild().then(function () {
      if (state.switching) return;
      var n = pickNext();
      if (n) {
        state.tried[n.sourceId || n.sourceName] = 1;
        switchTo(Object.assign({}, n, { auto: true }));
      } else {
        toast('没有可用的备用源 · 打开换源面板看看原因', 2600);
        setTimeout(openSheet, 900);
      }
    });
    return 'waiting';
  };

  /* ---------------- 换源面板 ---------------- */
  var STYLE_ID = 'lv-failover-style';
  function injectStyle() {
    if (document.getElementById(STYLE_ID)) return;
    var css = [
      '.lv-src-item{padding:12px;border-radius:10px;background:#1d1d1d;margin-bottom:8px;border:1px solid transparent;color:#eee;font:inherit;text-align:left;width:100%;display:flex;justify-content:space-between;align-items:center;gap:12px}',
      '.lv-src-item:focus{outline:none}',
      '.lv-src-item.tv-focus{outline:3px solid #f5c518 !important;outline-offset:-3px;background:#262626}',
      '.lv-src-item.lv-ok .lv-src-state{color:#63d471}',
      '.lv-src-item.lv-bad{opacity:.55}',
      '.lv-src-item.lv-current{border-color:rgba(0,204,255,.55);background:rgba(0,204,255,.08)}',
      '.lv-src-item b{font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.lv-src-state{color:#8b8b8b;font-size:12px;flex-shrink:0}',
      '.lv-src-sub{color:#8b8b8b;font-size:12px;margin-top:4px}',
      '.lv-src-auto{color:#f5c518;font-size:12px;padding:4px 2px 8px}'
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

  function rowFor(item, opts) {
    opts = opts || {};
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'lv-src-item';
    var name = item.sourceName || item.souceName || '源';
    var stateText = '检测中…';
    if (item.ok) {
      stateText = (item.ms ? (item.ms + 'ms · ') : '') + (item.eps ? (item.eps.length + ' 集') : '可用');
    } else if (item.failReason) {
      stateText = item.failReason;
    }
    if (opts.current) stateText = '正在用' + (item.ms ? ' · ' + item.ms + 'ms' : '');
    b.innerHTML = '<span><b>' + esc(name) + '</b><div class="lv-src-sub">' +
      (item.groupName ? esc(item.groupName) : '') + '</div></span>' +
      '<span class="lv-src-state">' + esc(stateText) + '</span>';
    if (opts.current) b.classList.add('lv-current');
    if (item.ok) b.classList.add('lv-ok'); else if (item.failReason) b.classList.add('lv-bad');
    b.disabled = !item.ok;
    b.onclick = function () {
      if (!item.ok) return;
      switchTo(item);
    };
    return b;
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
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
      '<div class="lv-src-title">停在第 ' + (curIndex() + 1) + ' 集，保留播放进度；数字越小起播越快。</div>' +
      '<div class="lv-src-auto"></div><div class="lv-src-list"></div>' +
      '<div class="lv-src-foot">当前：' + esc(CUR_SRC || '未知') + '</div>';
    mask.appendChild(panel);
    mask.addEventListener('click', function (e) { if (e.target === mask) closeSheet(); });
    panel.querySelector('.lv-sheet-x').onclick = closeSheet;
    document.body.appendChild(mask);

    var listEl = panel.querySelector('.lv-src-list');
    var autoEl = panel.querySelector('.lv-src-auto');

    function render(items) {
      listEl.innerHTML = '';
      if (!items || !items.length) {
        listEl.innerHTML = '<div class="lv-src-title">' +
          (!items ? '正在检测各源…（大约 3–8 秒）' : '没有勾选视频源，或全部源都没有这部片。') +
          '</div>';
        return;
      }
      var curRow = null;
      items.forEach(function (it) {
        var isCur = (it.sourceId && it.sourceId === CUR_SRC_ID) || (!CUR_SRC_ID && it.sourceName === CUR_SRC);
        var row = rowFor(it, { current: isCur });
        if (isCur) curRow = row;
        listEl.appendChild(row);
      });
      autoEl.textContent = '自动换源：已尝试 ' + state.autoCount + ' 次' + (state.building ? ' · 后台检测中…' : '');
      // 焦点：当前源 → 第一个可用
      setTimeout(function () {
        var target = curRow || listEl.querySelector('.lv-src-item.lv-ok') || listEl.querySelector('button');
        if (target && window.__tvFocus) window.__tvFocus(target);
      }, 60);
    }

    var cached = lvplay() ? lvplay().cacheGet(curTitle()) : null;
    if (cached && cached.length) {
      state.items = cached;
      render(cached);
      return;
    }
    render(state.items || []);
    ensureBuild().then(render);
  }

  /* 后台预热：播放 2.5 秒后开始测，失败时可直接切 */
  function warm() {
    if (!lvplay()) return;
    setTimeout(function () {
      if (state.items) return;
      ensureBuild().catch(function () {});
    }, 2500);
  }

  window.LVFailover = {
    open: openSheet,
    close: closeSheet,
    switchTo: switchTo,
    ensureBuild: ensureBuild,
    pickNext: pickNext,
    state: state
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', warm);
  } else {
    warm();
  }
  log('ready', TITLE, CUR_SRC);
})();

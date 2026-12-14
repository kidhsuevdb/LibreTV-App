/* ============================================================
 * LibreTV 播放页增强补丁 v1.0.26
 * - 全屏顶栏：返回 / 标题+集数 / 选集 / 换源
 * - 底栏：上一集 / 播放暂停 / 下一集（第一集、最后一集置灰）
 * - 播放中 3 秒自动隐藏控制栏，点一下再出
 * - 换源保留当前集与播放进度；选集用底部抽屉
 * - 只依赖 DOM，任何一步失败都不影响播放
 * ============================================================ */
(function () {
  'use strict';
  if (window.__LvPlayerExtras) return;
  window.__LvPlayerExtras = true;

  var log = function () { try { console.log.apply(console, ['[playerext]'].concat([].slice.call(arguments))); } catch (e) {} };
  var qs = new URLSearchParams(location.search);
  var TITLE = (qs.get('title') || '').trim();
  var CUR_URL = qs.get('url') || '';
  var CUR_SRC = qs.get('source') || '';

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
  }
  function curEpisodes() { try { return (typeof currentEpisodes !== 'undefined' && currentEpisodes) ? currentEpisodes : []; } catch (e) { return []; } }
  function curIndex() { try { return (typeof currentEpisodeIndex === 'number') ? currentEpisodeIndex : 0; } catch (e) { return 0; } }
  function curTitle() { try { return (typeof currentVideoTitle !== 'undefined' && currentVideoTitle) ? currentVideoTitle : TITLE; } catch (e) { return TITLE; } }

  function invokeFn() {
    try { if (window.__TAURI__ && window.__TAURI__.core && window.__TAURI__.core.invoke) return window.__TAURI__.core.invoke; } catch (e) {}
    try { if (window.__TAURI_INTERNALS__ && window.__TAURI_INTERNALS__.invoke) return window.__TAURI_INTERNALS__.invoke; } catch (e) {}
    return null;
  }
  function httpText(url, ms) {
    var inv = invokeFn();
    if (!inv) return Promise.reject(new Error('no tauri'));
    return inv('make_http_request', {
      options: { url: url, method: 'GET', headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36', Accept: 'application/json' }, timeout_secs: Math.max(4, Math.round((ms || 8000) / 1000)) }
    }).then(function (r) { return (r && r.status < 400) ? r.body : null; }).catch(function () { return null; });
  }

  /* ---------------- 换源：搜索 ---------------- */
  function cfgSources() {
    var out = [];
    try {
      var sel = JSON.parse(localStorage.getItem('selectedAPIs') || '[]');
      var custom = JSON.parse(localStorage.getItem('customAPIs') || '[]');
      var sites = (typeof API_SITES !== 'undefined' && API_SITES) ? API_SITES : {};
      sel.forEach(function (id) {
        if (String(id).indexOf('custom_') === 0) {
          var c = custom[parseInt(String(id).slice(7), 10)];
          if (c && c.url) out.push({ name: c.name || '自定义源', url: c.url });
        } else if (sites[id] && sites[id].api) {
          out.push({ name: sites[id].name || id, url: sites[id].api });
        }
      });
    } catch (e) {}
    return out;
  }
  function apiVariants(base) {
    var b = String(base || '').replace(/\/+$/, '');
    var list = [];
    if (/api\.php|json\.html|\/provide\//.test(b)) {
      list.push(b + (b.indexOf('?') >= 0 ? '&' : '?') + 'ac=videolist&wd=');
      if (b.indexOf('?') < 0) list.push(b + '/api.php/provide/vod/?ac=videolist&wd=');
    } else {
      list.push(b + '/api.php/provide/vod/?ac=videolist&wd=');
      list.push(b + (b.indexOf('?') >= 0 ? '&' : '?') + 'ac=videolist&wd=');
    }
    return list;
  }
  function norm(s) { return String(s || '').replace(/[\s\-_:：·,，.。!！?？()（）\[\]【】]/g, '').toLowerCase(); }

  // 从 vod_play_url 里取“集数最多且带 m3u8 的那一组”，保留每一集的地址
  function episodesOf(v) {
    var raw = String(v.vod_play_url || '');
    if (!raw) return [];
    var groups = raw.split('$$$');
    var best = [];
    for (var g = 0; g < groups.length; g++) {
      var items = (groups[g] || '').split('#');
      var out = [];
      for (var i = 0; i < items.length; i++) {
        var item = items[i] || '';
        var p = item.split('$');
        var u = (p.length > 1 ? p[1] : p[0] || '').trim();
        if (/\.m3u8(\?|$)/i.test(u)) out.push(u);
      }
      if (out.length > best.length) best = out;
    }
    return best;
  }

  function searchSource(src) {
    var q = encodeURIComponent(TITLE);
    var variants = apiVariants(src.url);
    var i = 0;
    function step() {
      if (i >= variants.length) return Promise.resolve(null);
      var url = variants[i++] + q;
      return httpText(url, 8000).then(function (txt) {
        if (!txt) return step();
        var j = null;
        try { j = JSON.parse(String(txt).replace(/^\uFEFF/, '')); } catch (e) { return step(); }
        var list = (j && j.list) || [];
        if (!list.length) return step();
        var hit = null, t = norm(TITLE);
        for (var k = 0; k < list.length; k++) {
          if (norm(list[k].vod_name) === t) { hit = list[k]; break; }
        }
        if (!hit) { for (var k2 = 0; k2 < list.length; k2++) { if (norm(list[k2].vod_name).indexOf(t) >= 0) { hit = list[k2]; break; } } }
        if (!hit) hit = list[0];
        var eps = episodesOf(hit);
        if (!eps.length) return null;
        return { name: src.name, episodes: eps, remarks: String(hit.vod_remarks || '') };
      });
    }
    return step();
  }

  /* ---------------- 样式 ---------------- */
  var STYLE = [
    /* 抽屉（换源 / 选集共用） */
    '.lv-src-mask{position:fixed;inset:0;z-index:2147483647;background:rgba(0,0,0,.62);display:flex;align-items:flex-end}',
    /* 4.4.1 手机版：面板占 72vh，底部留安全区；按钮热区按 48px 起，手指好点 */
    '.lv-src-panel{width:100%;max-height:72vh;overflow:auto;background:#141414;border-radius:16px 16px 0 0;padding:8px 12px calc(16px + env(safe-area-inset-bottom));color:#eee;font-size:14px;box-shadow:0 -8px 30px rgba(0,0,0,.5)}',
    '.lv-src-head{display:flex;justify-content:space-between;align-items:center;padding:6px 2px 10px;color:#ddd;font-size:14px;position:sticky;top:0;background:#141414;z-index:1}',
    '.lv-sheet-x{background:transparent;border:1px solid #3a3a3a;color:#aaa;border-radius:999px;padding:4px 12px;font-size:12px}',
    '.lv-src-title{padding:8px 2px 10px;color:#999;font-size:13px;line-height:1.6}',
    '.lv-src-list{display:flex;flex-direction:column}',
    '.lv-src-item{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:12px;border-radius:10px;background:#1d1d1d;margin-bottom:8px;border:1px solid transparent}',
    '.lv-src-item:active{background:#262626}',
    '.lv-src-item b{font-weight:600;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '.lv-src-state{color:#8b8b8b;font-size:12px;flex-shrink:0}',
    '.lv-src-item.lv-ok .lv-src-state{color:#63d471}',
    '.lv-src-item.lv-bad{opacity:.55}',
    '.lv-src-item.lv-current{border-color:rgba(0,204,255,.55);background:rgba(0,204,255,.08)}',
    '.lv-src-foot{padding:6px 2px 0;color:#777;font-size:12px}',
    /* 选集网格 */
    '.lv-ep-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(88px,1fr));gap:10px;padding:4px 0 8px}',
    '.lv-ep-item{padding:14px 0;min-height:48px;border-radius:10px;background:#1d1d1d;color:#ddd;font-size:15px;border:1px solid transparent}',
    '.lv-ep-item:active{background:#262626}',
    '.lv-ep-item.lv-current{border-color:#00ccff;color:#00ccff;background:rgba(0,204,255,.12)}',
    /* 全屏顶栏 */
    '.lv-topbar{position:absolute;left:0;right:0;top:0;z-index:30;display:none;align-items:center;gap:10px;padding:8px calc(12px + env(safe-area-inset-right)) 24px calc(12px + env(safe-area-inset-left));background:linear-gradient(180deg,rgba(0,0,0,.78),rgba(0,0,0,0));transition:opacity .25s ease,transform .25s ease}',
    '.dplayer.dplayer-fulled .lv-topbar{display:flex}',
    '.dplayer.dplayer-hide-controller .lv-topbar{opacity:0;pointer-events:none;transform:translateY(-8px)}',
    '.lv-tb-back{flex-shrink:0;width:36px;height:36px;border-radius:50%;border:1px solid rgba(255,255,255,.28);background:rgba(0,0,0,.4);color:#fff;font-size:20px;line-height:1;display:flex;align-items:center;justify-content:center}',
    '.lv-tb-title{flex:1;min-width:0}',
    '.lv-tb-name{color:#fff;font-size:14px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '.lv-tb-sub{color:rgba(255,255,255,.66);font-size:11px;margin-top:2px}',
    '.lv-tb-actions{display:flex;gap:8px;flex-shrink:0}',
    '.lv-tb-btn{border:1px solid rgba(255,255,255,.3);background:rgba(0,0,0,.38);color:#fff;border-radius:999px;padding:7px 14px;font-size:13px;line-height:1}',
    '.lv-tb-ic{flex-shrink:0;width:36px;height:36px;border-radius:50%;border:1px solid rgba(255,255,255,.28);background:rgba(0,0,0,.4);color:#fff;display:flex;align-items:center;justify-content:center;padding:0}',
    '.lv-tb-ic svg{width:18px;height:18px}',
    /* 竖屏全屏：窄屏把顶栏收一收，标题别被挤没 */
    '.dplayer.lv-fs-portrait .lv-topbar{padding-top:calc(10px + env(safe-area-inset-top))}',
    '.dplayer.lv-fs-portrait .lv-tb-btn{padding:6px 10px;font-size:12px}',
    '.dplayer.lv-fs-portrait .lv-tb-name{font-size:13px}',
    /* 上一集 / 下一集 */
    '.dplayer .lv-prev.lv-disabled,.dplayer .lv-next.lv-disabled{opacity:.28;pointer-events:none}'
  ].join('\n');

  function injectStyle() {
    if (document.getElementById('lv-extras-style')) return;
    var s = document.createElement('style');
    s.id = 'lv-extras-style';
    s.textContent = STYLE;
    document.head.appendChild(s);
  }

  function closeSheet(mask) { try { if (mask && mask.parentNode) mask.remove(); } catch (e) {} }

  /* ---------------- 选集抽屉 ---------------- */
  function openEpisodeSheet() {
    if (document.getElementById('lv-ep-mask')) return;
    var eps = curEpisodes();
    var idx = curIndex();
    var mask = document.createElement('div');
    mask.id = 'lv-ep-mask';
    mask.className = 'lv-src-mask';
    var html = '<div class="lv-src-panel"><div class="lv-src-head"><span>选集 · 共 ' + eps.length + ' 集</span><button class="lv-sheet-x" type="button">关闭</button></div>';
    if (!eps.length) {
      html += '<div class="lv-src-title">还没有集数信息（有些源只给单集地址）</div>';
    } else {
      html += '<div class="lv-ep-grid">';
      for (var i = 0; i < eps.length; i++) {
        html += '<button type="button" class="lv-ep-item' + (i === idx ? ' lv-current' : '') + '" data-i="' + i + '">' + (typeof lvEpisodeLabel === 'function' ? lvEpisodeLabel(i) : ('第' + (i + 1) + '集')) + '</button>';
      }
      html += '</div>';
    }
    html += '</div>';
    mask.innerHTML = html;
    mask.addEventListener('click', function (e) { if (e.target === mask) closeSheet(mask); });
    document.body.appendChild(mask);
    mask.querySelector('.lv-sheet-x').onclick = function () { closeSheet(mask); };
    mask.querySelectorAll('.lv-ep-item').forEach(function (b) {
      b.onclick = function () {
        var i = parseInt(b.dataset.i, 10);
        closeSheet(mask);
        try { if (typeof playEpisode === 'function') playEpisode(i); } catch (e) {}
      };
    });
    setTimeout(function () {
      var cur = mask.querySelector('.lv-ep-item.lv-current');
      if (cur && cur.scrollIntoView) cur.scrollIntoView({ block: 'center' });
    }, 30);
  }

  /* ---------------- 换源抽屉 ---------------- */
  function openSourceSheet() {
    // 3.1：换源面板交给 player_failover.js（测速排序 + 卡死顺延），两端同一套
    if (window.LVFailover && typeof window.LVFailover.open === 'function') {
      return window.LVFailover.open();
    }
    if (document.getElementById('lv-src-mask')) return;
    var sources = cfgSources();
    var mask = document.createElement('div');
    mask.id = 'lv-src-mask';
    mask.className = 'lv-src-mask';
    mask.innerHTML = '<div class="lv-src-panel">' +
      '<div class="lv-src-head"><span>换源 · ' + esc(TITLE || curTitle() || '当前视频') + '</span><button class="lv-sheet-x" type="button">关闭</button></div>' +
      '<div class="lv-src-title">换源会停在当前集、当前进度；标“正在用”的是当前源。</div>' +
      '<div class="lv-src-list"></div>' +
      '<div class="lv-src-foot">当前：' + esc(CUR_SRC || '未知') + '</div>' +
      '</div>';
    mask.addEventListener('click', function (e) { if (e.target === mask) closeSheet(mask); });
    document.body.appendChild(mask);
    mask.querySelector('.lv-sheet-x').onclick = function () { closeSheet(mask); };

    var listEl = mask.querySelector('.lv-src-list');
    if (!sources.length) {
      listEl.innerHTML = '<div class="lv-src-title">还没有勾选视频源。回首页 → 设置里勾几个再试。</div>';
      return;
    }

    var rows = {};
    sources.forEach(function (src) {
      var row = document.createElement('div');
      row.className = 'lv-src-item';
      row.innerHTML = '<b>' + esc(src.name) + '</b><span class="lv-src-state">检测中…</span>';
      row.onclick = function () { if (row.__item) switchSource(row.__item); };
      listEl.appendChild(row);
      rows[src.name] = row;
    });

    function applyItem(item, unavailable) {
      var row = rows[item.name];
      if (!row) return;
      var st = row.querySelector('.lv-src-state');
      if (unavailable || !item.episodes || !item.episodes.length) {
        row.classList.add('lv-bad');
        st.textContent = '不可用';
        row.__item = null;
        return;
      }
      row.__item = item;
      row.classList.add('lv-ok');
      row.classList.toggle('lv-current', item.name === CUR_SRC);
      st.textContent = '可用 · ' + item.episodes.length + ' 集' + (item.name === CUR_SRC ? ' · 正在用' : '');
    }

    var cacheKey = 'lvswitch:v2:' + TITLE;
    var cached = null;
    try { cached = JSON.parse(sessionStorage.getItem(cacheKey) || 'null'); } catch (e) {}
    var fresh = cached && cached.at && (Date.now() - cached.at < 10 * 60 * 1000);
    if (fresh && cached.items && cached.items.length) {
      var byName = {};
      cached.items.forEach(function (it) { byName[it.name] = it; });
      sources.forEach(function (src) { applyItem(byName[src.name] || { name: src.name, episodes: [] }, !byName[src.name]); });
      return;
    }

    var done = 0, all = [];
    sources.forEach(function (src) {
      searchSource(src).then(function (item) {
        applyItem(item || { name: src.name, episodes: [] }, !item);
        all.push(item || { name: src.name, episodes: [] });
      }).catch(function () {
        applyItem({ name: src.name, episodes: [] }, true);
        all.push({ name: src.name, episodes: [] });
      }).then(function () {
        done++;
        if (done === sources.length) {
          try { sessionStorage.setItem(cacheKey, JSON.stringify({ at: Date.now(), items: all })); } catch (e) {}
        }
      });
    });
  }

  function switchSource(item) {
    var eps = item.episodes || [];
    if (!eps.length) return;
    var idx = curIndex();
    if (idx < 0) idx = 0;
    if (idx > eps.length - 1) idx = eps.length - 1;
    var pos = 0;
    try {
      var d = window.__lvdp;
      if (d && d.video && isFinite(d.video.currentTime)) pos = Math.floor(d.video.currentTime);
    } catch (e) {}
    try { localStorage.setItem('currentEpisodes', JSON.stringify(eps)); } catch (e) {}
    var title = TITLE || curTitle();
    closeSheet(document.getElementById('lv-src-mask'));
    location.href = 'player.html?url=' + encodeURIComponent(eps[idx]) +
      '&title=' + encodeURIComponent(title) +
      '&index=' + idx + '&position=' + pos +
      '&source=' + encodeURIComponent(item.name);
  }

  /* ---------------- 全屏：唯一入口 = DPlayer 的 web 全屏 ---------------- */
  var fsOn = false;
  function setNativeMode(mode) {
    var inv = invokeFn();
    if (!inv) return;
    try { inv('set_ui_mode', { mode: mode }).catch(function () {}); } catch (e) {}
  }

  /* ---------------- 全屏方向：竖屏片竖着全屏 ----------------
   * 判据是解码后的画面宽高（高 > 宽 = 竖屏），跟内容类别无关。
   * 顺序：手动「转一下」> 全局设置 > 实测 > 上次实测缓存 > 默认横屏。
   * 竖屏全屏不转屏，只隐藏系统栏，画面靠 CSS object-fit 铺满。
   */
  var FS_DIR_KEY = 'lv-fs-dir';            // auto | portrait | landscape
  var FS_OVR_PREFIX = 'lv-fs-ovr:';        // 手动「转一下」，按剧名
  var FS_CACHE_PREFIX = 'lv-fs-cache:';    // 实测缓存，按剧名
  var fsDirApplied = '';
  var fsUserFlipped = false;
  var fsProbeTimers = [];

  function lsRead(k) { try { return localStorage.getItem(k) || ''; } catch (e) { return ''; } }
  function lsWrite(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }

  /** 剧名归一化：去掉「第N集 / HD / 全集」这类尾巴，换源换入口还能认成同一部。 */
  function fsTitleKey(t) {
    var s = String(t == null ? '' : t).replace(/\s+/g, '');
    s = s.replace(/第\s*\d+\s*[集话期回]/g, '');
    s = s.replace(/[（(\[【]\s*(全集|完结|HD|高清|蓝光|4K|1080P|720P|枪版|抢先版)\s*[）)\]】]/gi, '');
    s = s.replace(/(全集|完结|高清|HD|4K|1080P|720P)$/gi, '');
    return s.toLowerCase() || 'unknown';
  }
  function fsKey() { return fsTitleKey(TITLE || curTitle()); }

  function fsSetting() {
    var v = lsRead(FS_DIR_KEY);
    return (v === 'portrait' || v === 'landscape') ? v : 'auto';
  }
  function fsOverride() {
    var v = lsRead(FS_OVR_PREFIX + fsKey());
    return (v === 'portrait' || v === 'landscape') ? v : '';
  }
  function fsCache() {
    var v = lsRead(FS_CACHE_PREFIX + fsKey());
    return (v === 'portrait' || v === 'landscape') ? v : '';
  }

  /** 解码后的帧尺寸才是事实；接近正方形（差 2% 内）按竖屏处理，不折腾转屏。 */
  function fsMeasured(dp) {
    var v = dp && dp.video;
    if (!v) return '';
    var w = v.videoWidth | 0, h = v.videoHeight | 0;
    if (!w || !h) return '';
    if (Math.abs(w - h) <= Math.max(w, h) * 0.02) return 'portrait';
    return h > w ? 'portrait' : 'landscape';
  }

  function fsDecide(dp) {
    var o = fsOverride();
    if (o) return { dir: o, from: 'override' };
    var s = fsSetting();
    if (s !== 'auto') return { dir: s, from: 'setting' };
    var m = fsMeasured(dp);
    if (m) { lsWrite(FS_CACHE_PREFIX + fsKey(), m); return { dir: m, from: 'measure' }; }
    var c = fsCache();
    if (c) return { dir: c, from: 'cache' };
    return { dir: 'landscape', from: 'default' };
  }

  function fsApply(dp, dir) {
    if (!dp || !dp.container) return;
    fsDirApplied = dir;
    try { dp.container.classList.toggle('lv-fs-portrait', dir === 'portrait'); } catch (e) {}
    setNativeMode(dir === 'portrait' ? 'fullscreen_portrait' : 'fullscreen');
    var btn = dp.container.querySelector('.lv-tb-flip');
    if (btn) {
      var label = dir === 'portrait' ? '切到横屏' : '切到竖屏';
      btn.setAttribute('aria-label', label);
      btn.setAttribute('data-balloon', label);
    }
  }

  function fsClearProbe() {
    for (var i = 0; i < fsProbeTimers.length; i++) clearTimeout(fsProbeTimers[i]);
    fsProbeTimers = [];
  }

  /** 元数据慢：先按已有信息进，最多等 3 秒，实测出来不同才纠正一次。 */
  function fsArmProbe(dp) {
    fsClearProbe();
    var n = 0;
    var tick = function () {
      if (!fsOn || fsUserFlipped) return;
      var m = fsMeasured(dp);
      if (m) {
        lsWrite(FS_CACHE_PREFIX + fsKey(), m);
        if (m !== fsDirApplied && fsSetting() === 'auto' && !fsOverride()) fsApply(dp, m);
        return;
      }
      if (++n >= 12) return;
      fsProbeTimers.push(setTimeout(tick, 250));
    };
    fsProbeTimers.push(setTimeout(tick, 250));
  }

  /** 顶栏「转一下」：即时切方向，并按剧名记住。 */
  function fsFlip(dp) {
    var next = fsDirApplied === 'portrait' ? 'landscape' : 'portrait';
    fsUserFlipped = true;
    fsClearProbe();
    fsApply(dp, next);
    lsWrite(FS_OVR_PREFIX + fsKey(), next);
    try { dp.notice('已切到' + (next === 'portrait' ? '竖屏' : '横屏') + '全屏，记住这部剧', 1800); } catch (e) {}
    setTimeout(function () { showControls(dp); }, 120);
  }

  /* ---------------- 自动隐藏控制栏（4.3.3 单一事实源） ----------------
     计时器只在 player_controls.js 里有一份，4 秒；这里只做转发。 */
  function scheduleHide(dp) {
    if (window.LVControls) LVControls.schedule(dp);
  }
  function showControls(dp) {
    if (window.LVControls) LVControls.show(dp);
  }

  function updateTopBar(dp) {
    try {
      var name = dp.container.querySelector('.lv-tb-name');
      var sub = dp.container.querySelector('.lv-tb-sub');
      if (name) name.textContent = curTitle() || TITLE || '正在播放';
      if (sub) {
        var i = curIndex(), len = curEpisodes().length;
        sub.textContent = len > 0 ? ((typeof lvEpisodeLabel === 'function' ? lvEpisodeLabel(i) : ('第 ' + (i + 1) + ' 集')) + ' / 共 ' + len + ' 集') : '';
      }
    } catch (e) {}
  }

  function addTopBar(dp) {
    if (dp.container.querySelector('.lv-topbar')) return;
    var bar = document.createElement('div');
    bar.className = 'lv-topbar';
    bar.innerHTML = '<button class="lv-tb-back" type="button" aria-label="退出全屏">‹</button>' +
      '<div class="lv-tb-title"><div class="lv-tb-name"></div><div class="lv-tb-sub"></div></div>' +
      '<div class="lv-tb-actions">' +
      '<button class="lv-tb-ic lv-tb-flip" type="button" aria-label="切换横竖屏" data-balloon="切换横竖屏" data-balloon-pos="down">' +
      '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
      '<path d="M23 4v6h-6"/><path d="M1 20v-6h6"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10"/><path d="M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/></svg>' +
      '</button>' +
      '<button class="lv-tb-btn" type="button" data-act="episodes">选集</button>' +
      '<button class="lv-tb-btn" type="button" data-act="sources">换源</button>' +
      '</div>';
    bar.querySelector('.lv-tb-back').addEventListener('click', function (e) {
      e.preventDefault(); e.stopPropagation();
      try { dp.fullScreen.toggle('web'); } catch (_) {}
    });
    bar.querySelector('.lv-tb-flip').addEventListener('click', function (e) {
      e.preventDefault(); e.stopPropagation();
      fsFlip(dp);
    });
    bar.querySelector('[data-act="episodes"]').addEventListener('click', function (e) {
      e.preventDefault(); e.stopPropagation();
      openEpisodeSheet();
    });
    bar.querySelector('[data-act="sources"]').addEventListener('click', function (e) {
      e.preventDefault(); e.stopPropagation();
      openSourceSheet();
    });
    dp.container.appendChild(bar);
    updateTopBar(dp);
  }

  function makeNavBtn(kind, label) {
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'dplayer-icon lv-' + kind;
    b.setAttribute('data-balloon', label);
    b.setAttribute('data-balloon-pos', 'up');
    b.innerHTML = '<span class="dplayer-icon-content"><svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor"><path d="' +
      (kind === 'prev' ? 'M6 4h2v16H6V4zm13 0v16L9 12l10-8z' : 'M5 4l10 8-10 8V4zm12 0h2v16h-2V4z') +
      '"/></svg></span>';
    b.addEventListener('click', function (e) {
      e.preventDefault(); e.stopPropagation();
      if (b.classList.contains('lv-disabled')) return;
      try {
        if (kind === 'prev') { if (typeof playPreviousEpisode === 'function') playPreviousEpisode(); }
        else { if (typeof playNextEpisode === 'function') playNextEpisode(); }
      } catch (_) {}
    });
    return b;
  }

  function refreshNav(dp) {
    try {
      var len = curEpisodes().length, i = curIndex();
      var p = dp.container.querySelector('.lv-prev');
      var n = dp.container.querySelector('.lv-next');
      if (p) p.classList.toggle('lv-disabled', len > 0 && i <= 0);
      if (n) n.classList.toggle('lv-disabled', len > 0 && i >= len - 1);
    } catch (e) {}
  }

  function addNavButtons(dp) {
    try {
      var left = dp.container.querySelector('.dplayer-icons-left');
      var play = left && left.querySelector('.dplayer-play-icon');
      if (!left || !play) return;
      if (!left.querySelector('.lv-prev')) left.insertBefore(makeNavBtn('prev', '上一集'), play);
      if (!left.querySelector('.lv-next')) left.insertBefore(makeNavBtn('next', '下一集'), play.nextSibling);
      refreshNav(dp);
    } catch (e) {}
  }

  function bindPlayer(dp) {
    if (!dp || !dp.container || dp.__lvBound) return;
    dp.__lvBound = true;

    dp.on('webfullscreen', function () {
      fsOn = true;
      fsUserFlipped = false;
      fsClearProbe();
      var decision = fsDecide(dp);
      fsApply(dp, decision.dir);
      if (decision.from === 'default') fsArmProbe(dp);
      // 锁定状态进全屏会没有解锁入口，直接解除
      try { if (typeof controlsLocked !== 'undefined' && controlsLocked && typeof toggleControlsLock === 'function') toggleControlsLock(); } catch (e) {}
      setTimeout(function () { showControls(dp); }, 200);
    });
    dp.on('webfullscreen_cancel', function () {
      fsOn = false;
      fsClearProbe();
      fsDirApplied = '';
      try { dp.container.classList.remove('lv-fs-portrait'); } catch (e) {}
      setNativeMode('normal');
      setTimeout(function () { showControls(dp); }, 150);
    });

    dp.on('play', function () { scheduleHide(dp); });
    dp.on('pause', function () {
      if (window.LVControls) LVControls.show(dp, 0);
    });
    dp.on('loadedmetadata', function () {
      refreshNav(dp);
      updateTopBar(dp);
      var m = fsMeasured(dp);
      if (m) lsWrite(FS_CACHE_PREFIX + fsKey(), m);
      if (fsOn && m && !fsUserFlipped && m !== fsDirApplied && fsSetting() === 'auto' && !fsOverride()) fsApply(dp, m);
    });

    // 两个全屏图标统一走 web 全屏；#player 容器换集时复用，监听只挂一次
    if (!dp.container.__lvFsClick) {
      dp.container.__lvFsClick = true;
      dp.container.addEventListener('click', function (e) {
        var t = e.target;
        if (!t || !t.closest) return;
        if (!t.closest('.dplayer-full-in-icon, .dplayer-full-icon')) return;
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        try {
          var d = window.__lvdp;
          if (d && d.fullScreen) d.fullScreen.toggle('web');
        } catch (_) {}
      }, true);
    }

    // 单击：控制栏出现后 3.2 秒自动收；拖进度条时暂停计时
    if (!dp.container.__lvCtrlClick) {
      dp.container.__lvCtrlClick = true;
      dp.container.addEventListener('click', function () {
        setTimeout(function () {
          var d = window.__lvdp;
          if (!d || !d.controller) return;
          try {
            if (d.controller.isShow()) scheduleHide(d);
            else if (window.LVControls) LVControls.clear();
          } catch (e) {}
        }, 0);
      });
    }
    var bar = dp.container.querySelector('.dplayer-controller');
    if (bar && !bar.__lvAutoHide) {
      bar.__lvAutoHide = true;
      ['touchstart', 'mousedown'].forEach(function (ev) {
        bar.addEventListener(ev, function () { if (window.LVControls) LVControls.clear(); }, { passive: true });
      });
      ['touchend', 'mouseup', 'touchcancel'].forEach(function (ev) {
        bar.addEventListener(ev, function () { scheduleHide(dp); }, { passive: true });
      });
    }

    addTopBar(dp);
    addNavButtons(dp);
  }

  // 换集会销毁并重建播放器：带着全屏 class 重建会布局错乱，先退出全屏
  function exitFsIfNeeded() {
    if (!fsOn) return;
    try { var d = window.__lvdp; if (d && d.fullScreen) d.fullScreen.cancel('web'); } catch (e) {}
  }
  function wrapEpisodeSwitch() {
    var orig = window.playEpisode;
    if (typeof orig !== 'function' || orig.__lvWrapped) return;
    var wrapped = function () {
      exitFsIfNeeded();
      return orig.apply(this, arguments);
    };
    wrapped.__lvWrapped = true;
    window.playEpisode = wrapped;
  }

  // 返回键/侧滑：全屏时先退出全屏，不离开播放页
  window.addEventListener('popstate', function () {
    if (fsOn) {
      var dp = window.__lvdp;
      try { if (dp && dp.fullScreen) dp.fullScreen.toggle('web'); } catch (e) {}
      try { history.pushState({ lvfs: 1 }, ''); } catch (e) {}
    }
  });

  window.lvOpenSources = openSourceSheet;
  window.lvOpenEpisodes = openEpisodeSheet;

  function boot() {
    injectStyle();
    setNativeMode('normal');
    wrapEpisodeSwitch();
    setInterval(function () {
      var dp = window.__lvdp;
      if (dp && dp.container) bindPlayer(dp);
    }, 500);
    log('已加载，标题=', TITLE);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();

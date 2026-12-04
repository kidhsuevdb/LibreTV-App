/* ============================================================
 * LibreTV 播放页增强补丁（换源 + 全屏修复）
 * 只依赖 DOM，不改 App 原有逻辑：任何一步失败都不影响播放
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

  function invokeFn() {
    try { if (window.__TAURI__ && window.__TAURI__.core && window.__TAURI__.core.invoke) return window.__TAURI__.core.invoke; } catch (e) {}
    try { if (window.__TAURI_INTERNALS__ && window.__TAURI_INTERNALS__.invoke) return window.__TAURI_INTERNALS__.invoke; } catch (e) {}
    return null;
  }
  function httpText(url, ms) {
    var inv = invokeFn();
    if (!inv) return Promise.reject(new Error('no tauri'));
    return inv('make_http_request', {
      options: { url: url, method: 'GET', headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36', Accept: 'application/json' }, timeout_secs: Math.max(4, Math.round((ms || 9000) / 1000)) }
    }).then(function (r) { return (r && r.status < 400) ? r.body : null; }).catch(function () { return null; });
  }

  /* ---------------- 换源 ---------------- */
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
  function firstPlay(v) {
    var raw = String(v.vod_play_url || '');
    var first = raw.split('#')[0] || '';
    var u = first.split('$')[1] || '';
    return u.trim();
  }

  function searchSource(src) {
    var q = encodeURIComponent(TITLE);
    var variants = apiVariants(src.url);
    var i = 0;
    function step() {
      if (i >= variants.length) return Promise.resolve(null);
      var url = variants[i++] + q;
      return httpText(url, 9000).then(function (txt) {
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
        var play = firstPlay(hit);
        if (!play) return null;
        return { name: src.name, url: play, remarks: String(hit.vod_remarks || ''), isM3u8: /\.m3u8/.test(play) };
      });
    }
    return step();
  }

  var STYLE = [
    '.lv-fs-exit{position:fixed;right:12px;top:12px;z-index:99999;background:rgba(0,0,0,.55);color:#fff;border:1px solid rgba(255,255,255,.35);border-radius:999px;padding:6px 12px;font-size:13px;backdrop-filter:blur(4px)}',
    'body.lv-fs .lv-src-btn{display:none}',
    'body.lv-fs .dplayer-web-fullscreen-fix{background:#000!important}',
    'body.lv-fs .dplayer-video-wrap video{width:100%!important;height:100%!important;object-fit:contain!important}',
    '.lv-src-btn{position:fixed;right:14px;bottom:86px;z-index:99998;background:rgba(0,0,0,.55);color:#fff;border:1px solid rgba(255,255,255,.35);border-radius:999px;padding:6px 12px;font-size:13px;backdrop-filter:blur(4px)}',
    '.lv-src-mask{position:fixed;inset:0;z-index:100000;background:rgba(0,0,0,.6);display:flex;align-items:flex-end}',
    '.lv-src-panel{width:100%;max-height:70vh;overflow:auto;background:#141414;border-radius:16px 16px 0 0;padding:10px 10px 18px;color:#eee;font-size:14px}',
    '.lv-src-title{padding:8px 6px 10px;color:#aaa;font-size:13px}',
    '.lv-src-item{display:flex;justify-content:space-between;align-items:center;padding:12px 10px;border-radius:10px;background:#1d1d1d;margin-bottom:8px}',
    '.lv-src-item:active{background:#262626}',
    '.lv-src-item b{font-weight:600}.lv-src-item span{color:#8b8b8b;font-size:12px}',
    '.lv-src-close{text-align:center;padding:12px;color:#888}'
  ].join('\n');

  function injectStyle() {
    if (document.getElementById('lv-extras-style')) return;
    var s = document.createElement('style');
    s.id = 'lv-extras-style';
    s.textContent = STYLE;
    document.head.appendChild(s);
  }

  function addSourceButton() {
    var btn = document.createElement('button');
    btn.className = 'lv-src-btn';
    btn.textContent = '换源';
    btn.onclick = openSourcePanel;
    document.body.appendChild(btn);
  }

  function openSourcePanel() {
    if (document.getElementById('lv-src-mask')) return;
    var mask = document.createElement('div');
    mask.id = 'lv-src-mask';
    mask.className = 'lv-src-mask';
    mask.innerHTML = '<div class="lv-src-panel"><div class="lv-src-title">正在检测各源…</div></div>';
    mask.addEventListener('click', function (e) { if (e.target === mask) mask.remove(); });
    document.body.appendChild(mask);
    renderSources(mask);
  }

  function renderSources(mask) {
    var panel = mask.querySelector('.lv-src-panel');
    var cacheKey = 'lvswitch:' + TITLE;
    var cached = null;
    try { cached = JSON.parse(sessionStorage.getItem(cacheKey) || 'null'); } catch (e) {}
    var fresh = cached && cached.at && (Date.now() - cached.at < 10 * 60 * 1000);
    var job = fresh ? Promise.resolve(cached.items) : Promise.all(cfgSources().map(searchSource)).then(function (arr) {
      var items = arr.filter(Boolean);
      try { sessionStorage.setItem(cacheKey, JSON.stringify({ at: Date.now(), items: items })); } catch (e) {}
      return items;
    });

    job.then(function (items) {
      var list = (items || []).filter(function (x) { return x.isM3u8; });
      if (!list.length) {
        panel.innerHTML = '<div class="lv-src-title">没有找到可切换的源（同名资源都不带 m3u8 直链）</div><div class="lv-src-close">点空白处关闭</div>';
        return;
      }
      var html = '<div class="lv-src-title">' + (TITLE || '当前视频') + ' · 共 ' + list.length + ' 个源，选一个试试</div>';
      list.forEach(function (x, i) {
        html += '<div class="lv-src-item" data-i="' + i + '"><b>' + x.name + (x.name === CUR_SRC ? ' · 正在用' : '') + '</b><span>' + (x.remarks || '') + '</span></div>';
      });
      html += '<div class="lv-src-close">点空白处关闭</div>';
      panel.innerHTML = html;
      panel.querySelectorAll('.lv-src-item').forEach(function (el) {
        el.onclick = function () {
          var x = list[parseInt(el.dataset.i, 10)];
          if (!x) return;
          if (x.name === CUR_SRC) { mask.remove(); return; }
          location.href = 'player.html?url=' + encodeURIComponent(x.url) + '&title=' + encodeURIComponent(TITLE) + '&index=0&source=' + encodeURIComponent(x.name);
        };
      });
    }).catch(function () {
      panel.innerHTML = '<div class="lv-src-title">换源失败，网络或源没响应</div><div class="lv-src-close">点空白处关闭</div>';
    });
  }

  /* ---------------- 全屏 ---------------- */
  function dpEl() { return document.querySelector('.dplayer'); }
  function isFs() {
    if (document.fullscreenElement) return true;
    var el = dpEl();
    if (!el) return false;
    if (el.classList.contains('dplayer-web-fullscreen-fix') || el.classList.contains('dplayer-webfullscreen')) return true;
    var r = el.getBoundingClientRect();
    return r.width >= window.innerWidth - 2 && r.height >= window.innerHeight - 2;
  }
  function tauriWindow() {
    try {
      var w = window.__TAURI__ && window.__TAURI__.window;
      if (!w) return null;
      if (typeof w.getCurrentWindow === 'function') return w.getCurrentWindow();
      if (typeof w.getCurrent === 'function') return w.getCurrent();
      return null;
    } catch (e) { return null; }
  }
  function setSystemBars(hide) {
    try {
      var win = tauriWindow();
      if (win && typeof win.setFullscreen === 'function') {
        win.setFullscreen(!!hide).catch(function () {});
      }
    } catch (e) {}
    // 老桥：直接调窗口命令
    try {
      var inv = invokeFn();
      if (inv) {
        inv('plugin:window|set_fullscreen', { label: 'main', value: !!hide }).catch(function () {});
      }
    } catch (e) {}
  }
  function lockLandscape() {
    try {
      if (screen.orientation && screen.orientation.lock) {
        screen.orientation.lock('landscape').catch(function () {});
        return;
      }
    } catch (e) {}
    try { if (screen.lockOrientation) screen.lockOrientation('landscape'); } catch (e) {}
  }
  function unlockOrientation() {
    try { if (screen.orientation && screen.orientation.unlock) screen.orientation.unlock(); } catch (e) {}
    try { if (screen.unlockOrientation) screen.unlockOrientation(); } catch (e) {}
  }
  function clickFullToggle() {
    var el = document.querySelector('.dplayer-full-in-icon') || document.querySelector('.dplayer-full-icon') || document.querySelector('.dplayer-full .dplayer-icon');
    if (el) { el.click(); return true; }
    return false;
  }
  function exitFs() {
    if (document.fullscreenElement) { document.exitFullscreen().catch(function () {}); }
    else if (!clickFullToggle()) { document.exitFullscreen && document.exitFullscreen().catch(function () {}); }
  }

  var fsOn = false;
  function enterFsUI() {
    if (fsOn) return;
    fsOn = true;
    document.body.classList.add('lv-fs');
    setSystemBars(true);
    lockLandscape();
    try { if (!(history.state && history.state.lvfs)) history.pushState({ lvfs: 1 }, ''); } catch (e) {}
    if (!document.getElementById('lv-fs-exit')) {
      var b = document.createElement('button');
      b.id = 'lv-fs-exit';
      b.className = 'lv-fs-exit';
      b.textContent = '退出全屏';
      b.onclick = function () { exitFs(); };
      document.body.appendChild(b);
    }
  }
  function leaveFsUI() {
    if (!fsOn) return;
    fsOn = false;
    document.body.classList.remove('lv-fs');
    setSystemBars(false);
    unlockOrientation();
    var b = document.getElementById('lv-fs-exit');
    if (b) b.remove();
  }
  function watchFs() {
    var last = false;
    setInterval(function () {
      var now = isFs();
      if (now !== last) {
        last = now;
        if (now) enterFsUI(); else leaveFsUI();
      }
    }, 400);
    document.addEventListener('fullscreenchange', function () {
      var now = isFs();
      if (now) enterFsUI(); else leaveFsUI();
    });
  }
  // 返回键 / 侧滑：全屏时先退全屏，不直接离开页面
  window.addEventListener('popstate', function () {
    if (isFs()) {
      exitFs();
      try { history.pushState({ lvfs: 1 }, ''); } catch (e) {}
    }
  });

  function boot() {
    injectStyle();
    if (TITLE && CUR_URL) addSourceButton();
    watchFs();
    log('已加载，标题=', TITLE);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();

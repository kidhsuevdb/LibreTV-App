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

  /* ---------------- 全屏：跟随 DPlayer 的状态去驱动原生 ---------------- */
  var fsOn = false;
  function setNativeMode(mode) {
    var inv = invokeFn();
    if (!inv) return;
    try { inv('set_ui_mode', { mode: mode }).catch(function () {}); } catch (e) {}
  }
  function watchDPlayerFullscreen() {
    try {
      new MutationObserver(function () {
        var on = document.body.classList.contains('dplayer-web-fullscreen-fix') || !!document.fullscreenElement;
        if (on === fsOn) return;
        fsOn = on;
        setNativeMode(on ? 'fullscreen' : 'normal');
      }).observe(document.body, { attributes: true, attributeFilter: ['class'] });
    } catch (e) {}
  }
  window.addEventListener('popstate', function () {
    if (fsOn) {
      var el = document.querySelector('.dplayer-full-in-icon');
      if (el) el.click();
      try { history.pushState({ lvfs: 1 }, ''); } catch (e) {}
    }
  });

  /* ---------------- 触控：单击出控制栏，双击暂停 ---------------- */
  function bindTaps() {
    var container = document.querySelector('.dplayer');
    if (!container) return;
    var lastTap = 0, singleTimer = null;
    function inControlBar(t) {
      return !!(t && t.closest && t.closest('.dplayer-controller, .dplayer-menu, .dplayer-setting, .dplayer-notice, .dplayer-comment, .dplayer-full, .dplayer-icons'));
    }
    function toggleControls() {
      var el = document.querySelector('.dplayer');
      if (el) el.classList.toggle('dplayer-hide-controller');
    }
    function togglePlay() {
      var v = document.querySelector('.dplayer video');
      if (!v) return;
      if (v.paused) { var p = v.play(); if (p && p.catch) p.catch(function () {}); }
      else v.pause();
    }
    container.addEventListener('click', function (e) {
      if (inControlBar(e.target)) return;
      var now = Date.now();
      e.stopPropagation();
      e.preventDefault();
      if (now - lastTap < 320) {
        lastTap = 0;
        if (singleTimer) { clearTimeout(singleTimer); singleTimer = null; }
        togglePlay();
        return;
      }
      lastTap = now;
      singleTimer = setTimeout(function () { singleTimer = null; toggleControls(); }, 280);
    }, true);
    // 阻止 App 里“双击切全屏”的绑定
    container.addEventListener('dblclick', function (e) { e.stopPropagation(); e.preventDefault(); }, true);
  }

  function boot() {
    injectStyle();
    if (TITLE && CUR_URL) addSourceButton();
    watchDPlayerFullscreen();
    // 播放器节点是动态生成的，等它出来再挂触控
    (function waitPlayer(n) {
      if (document.querySelector('.dplayer')) { bindTaps(); return; }
      if (n > 40) return;
      setTimeout(function () { waitPlayer(n + 1); }, 250);
    })(0);
    log('已加载，标题=', TITLE);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();

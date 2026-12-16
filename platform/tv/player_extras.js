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
  var log = function () {
    try {
      console.log.apply(console, ['[playerext]'].concat([].slice.call(arguments)));
    } catch (e) {}
  };
  var qs = new URLSearchParams(location.search);
  var TITLE = (qs.get('title') || '').trim();
  var CUR_URL = qs.get('url') || '';
  var CUR_SRC = qs.get('source') || '';
  /* 3.4.2：换源也别把封面和 source_code 弄丢 */
  var PIC = qs.get('pic') || '';
  var SRC_CODE = qs.get('source_code') || '';
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return {
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;'
      }[c];
    });
  }
  function curEpisodes() {
    try {
      return typeof currentEpisodes !== 'undefined' && currentEpisodes ? currentEpisodes : [];
    } catch (e) {
      return [];
    }
  }
  function curIndex() {
    try {
      return typeof currentEpisodeIndex === 'number' ? currentEpisodeIndex : 0;
    } catch (e) {
      return 0;
    }
  }
  function curTitle() {
    try {
      return typeof currentVideoTitle !== 'undefined' && currentVideoTitle ? currentVideoTitle : TITLE;
    } catch (e) {
      return TITLE;
    }
  }
  function invokeFn() {
    try {
      if (window.__TAURI__ && window.__TAURI__.core && window.__TAURI__.core.invoke) return window.__TAURI__.core.invoke;
    } catch (e) {}
    try {
      if (window.__TAURI_INTERNALS__ && window.__TAURI_INTERNALS__.invoke) return window.__TAURI_INTERNALS__.invoke;
    } catch (e) {}
    return null;
  }
  function httpText(url, ms) {
    var inv = invokeFn();
    if (!inv) return Promise.reject(new Error('no tauri'));
    return inv('make_http_request', {
      options: {
        url: url,
        method: 'GET',
        headers: {
          'User-Agent': 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36',
          Accept: 'application/json'
        },
        timeout_secs: Math.max(4, Math.round((ms || 8000) / 1000))
      }
    }).then(function (r) {
      return r && r.status < 400 ? r.body : null;
    }).catch(function () {
      return null;
    });
  }

  /* ---------------- 换源：搜索 ---------------- */
  function cfgSources() {
    var out = [];
    try {
      var sel = JSON.parse(localStorage.getItem('selectedAPIs') || '[]');
      var custom = JSON.parse(localStorage.getItem('customAPIs') || '[]');
      var sites = typeof API_SITES !== 'undefined' && API_SITES ? API_SITES : {};
      sel.forEach(function (id) {
        if (String(id).indexOf('custom_') === 0) {
          var c = custom[parseInt(String(id).slice(7), 10)];
          if (c && c.url) out.push({
            name: c.name || '自定义源',
            url: c.url
          });
        } else if (sites[id] && sites[id].api) {
          out.push({
            name: sites[id].name || id,
            url: sites[id].api
          });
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
  function norm(s) {
    return String(s || '').replace(/[\s\-_:：·,，.。!！?？()（）\[\]【】]/g, '').toLowerCase();
  }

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
        try {
          j = JSON.parse(String(txt).replace(/^\uFEFF/, ''));
        } catch (e) {
          return step();
        }
        var list = j && j.list || [];
        if (!list.length) return step();
        var hit = null,
          t = norm(TITLE);
        for (var k = 0; k < list.length; k++) {
          if (norm(list[k].vod_name) === t) {
            hit = list[k];
            break;
          }
        }
        if (!hit) {
          for (var k2 = 0; k2 < list.length; k2++) {
            if (norm(list[k2].vod_name).indexOf(t) >= 0) {
              hit = list[k2];
              break;
            }
          }
        }
        if (!hit) hit = list[0];
        var eps = episodesOf(hit);
        if (!eps.length) return null;
        return {
          name: src.name,
          episodes: eps,
          remarks: String(hit.vod_remarks || '')
        };
      });
    }
    return step();
  }

  /* 4.4.1 电视版：全屏 HUD + 右侧抽屉；本文件只在电视包里使用 */
  var TVFS = true;

  /* ---------------- 样式（Chrome 74：不用 inset 简写） ---------------- */
  var STYLE = [
    /* 电视播放页：页面本体全部让位给视频 */
    'html.lv-tv-immersive,html.lv-tv-immersive body{background:#000;overflow:hidden}',
    'html.lv-tv-immersive body>header,html.lv-tv-immersive body>footer,html.lv-tv-immersive #mobileBottomNav{display:none!important}',
    'html.lv-tv-immersive main{padding:0!important;margin:0!important;max-width:none!important}',
    'html.lv-tv-immersive main>.player-container:not(#playerContainer){display:none!important}',
    'html.lv-tv-immersive #playerContainer{position:fixed!important;top:0;left:0;right:0;bottom:0;z-index:99999;margin:0!important;padding:0!important;max-width:none!important;background:#000}',
    'html.lv-tv-immersive #playerContainer>.relative,html.lv-tv-immersive #player{height:100%!important}',
    'html.lv-tv-immersive .dplayer,html.lv-tv-immersive .dplayer-video-wrap,html.lv-tv-immersive .dplayer-video{width:100%!important;height:100%!important}',
    'html.lv-tv-immersive body.tv-player:not(.tv-cinema) #player video{max-height:none!important}',
    'html.lv-tv-immersive .dplayer-controller,html.lv-tv-immersive .dplayer-mobile-play{display:none!important}',
    'body.tv-cinema .dplayer-controller,body.tv-cinema .dplayer-mobile-play{display:none!important}',

    /* 右侧抽屉：宽 42%，画面上还能看到正在播的剧 */
    '.lv-src-mask{position:fixed;top:0;right:0;bottom:0;left:0;z-index:2147483647;background:rgba(0,0,0,.66);display:flex;align-items:stretch;justify-content:flex-end}',
    '.lv-src-panel{width:42%;max-width:600px;height:100%;max-height:none;overflow:auto;background:#141414;border-left:1px solid #2a2a2a;border-radius:0;padding:22px 22px 30px;color:#eee;font-size:16px;box-shadow:-8px 0 30px rgba(0,0,0,.5);box-sizing:border-box}',
    '.lv-src-head{display:flex;justify-content:space-between;align-items:center;padding:2px 0 14px;color:#fff;font-size:20px;font-weight:600;position:sticky;top:0;background:#141414;z-index:1}',
    '.lv-sheet-x{background:#222;border:1px solid #3a3a3a;color:#ccc;border-radius:8px;padding:8px 16px;font-size:15px}',
    '.lv-src-title{padding:6px 0 12px;color:#9a9a9a;font-size:14px;line-height:1.6}',
    '.lv-src-list{display:flex;flex-direction:column}',
    '.lv-src-item{display:flex;justify-content:space-between;align-items:center;min-height:62px;padding:12px 16px;margin-bottom:8px;border-radius:10px;background:#1d1d1d;border:1px solid transparent;color:#eee;font-size:18px}',
    '.lv-src-item b{font-weight:600;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '.lv-src-state{color:#8b8b8b;font-size:14px;flex-shrink:0}',
    '.lv-src-item.lv-ok .lv-src-state{color:#63d471}',
    '.lv-src-item.lv-bad{opacity:.55}',
    '.lv-src-item.lv-current{border-color:rgba(0,204,255,.55);background:rgba(0,204,255,.08)}',
    '.lv-src-foot{padding:10px 0 0;color:#777;font-size:13px}',
    '.lv-src-item.tv-focus,.lv-ep-item.tv-focus,.lv-sheet-x.tv-focus,.lv-retest.tv-focus{outline:3px solid #f5c518!important;outline-offset:-3px;background:#262626}',
    '.lv-ep-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;padding:4px 0 12px}',
    '.lv-ep-item{min-height:54px;padding:8px 0;border-radius:10px;background:#1d1d1d;color:#ddd;font-size:18px;border:1px solid transparent}',
    '.lv-ep-item.lv-current{border-color:#00ccff;color:#00ccff;background:rgba(0,204,255,.12)}',
    /* player_failover 会再注入一份 .lv-src-panel（底部 720px 宽）；
       电视端用更高优先级把它按回右侧抽屉 */
    'body.tv-cinema .lv-src-panel,html.lv-tv-immersive .lv-src-panel{width:42%!important;max-width:600px!important;height:100%!important;max-height:none!important;border:0!important;border-left:1px solid #2a2a2a!important;border-radius:0!important;padding:22px 22px 30px!important;box-sizing:border-box!important}',
    'body.tv-cinema .lv-src-head,html.lv-tv-immersive .lv-src-head{font-size:20px!important;padding:2px 0 14px!important}',
    'body.tv-cinema .lv-src-item,html.lv-tv-immersive .lv-src-item{min-height:62px!important;font-size:18px!important}',

    /* 全屏 HUD：顶部信息 + 底部六个按钮 */
    '.lv-tvhud{position:absolute;top:0;right:0;bottom:0;left:0;z-index:60;display:none;pointer-events:none;font-family:system-ui,-apple-system,"PingFang SC","Noto Sans CJK SC",sans-serif}',
    '.lv-tvhud.show{display:block}',
    '.lv-tvhud-top{position:absolute;left:0;right:0;top:0;padding:26px 46px 70px;background:linear-gradient(180deg,rgba(0,0,0,.84),rgba(0,0,0,0));display:flex;align-items:flex-end}',
    '.lv-tvhud-name{font-size:30px;font-weight:700;color:#fff;max-width:52%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '.lv-tvhud-sub{font-size:18px;color:rgba(255,255,255,.76);padding-bottom:4px;margin-left:18px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '.lv-tvhud-time{margin-left:auto;font-size:18px;color:rgba(255,255,255,.85);padding-bottom:4px;flex-shrink:0}',
    '.lv-tvhud-bottom{position:absolute;left:0;right:0;bottom:0;padding:70px 46px 40px;background:linear-gradient(0deg,rgba(0,0,0,.88),rgba(0,0,0,0));pointer-events:auto}',
    '.lv-tvhud-bar-wrap{height:4px;border-radius:2px;background:rgba(255,255,255,.22);overflow:hidden;margin-bottom:24px}',
    '.lv-tvhud-bar{display:block;height:100%;width:0;background:#00ccff}',
    '.lv-tvhud-stall{display:none;align-items:center;justify-content:center;margin:0 0 18px;padding:9px 16px;border:1px solid rgba(245,197,24,.38);border-radius:12px;background:rgba(0,0,0,.58)}',
    '.lv-tvhud-stall.show{display:flex}',
    '.lv-tvhud-stall-txt{font-size:18px;line-height:1.3;color:#fde68a}',
    '.lv-tvhud-btn.lv-tvhud-stall-go{min-width:120px;height:50px;margin-left:16px;font-size:19px;background:rgba(245,197,24,.18);border-color:rgba(245,197,24,.52)}',
    '.lv-tvhud-btns{display:flex;justify-content:center}',
    '.lv-tvhud-btn{min-width:140px;height:60px;margin:0 7px;padding:0 20px;border-radius:12px;border:1px solid rgba(255,255,255,.24);background:rgba(20,20,20,.76);color:#fff;font-size:20px;line-height:1;box-sizing:border-box}',
    '.lv-tvhud-btn.tv-focus{outline:3px solid #f5c518!important;outline-offset:-3px;background:rgba(245,197,24,.2)}',
    'body.tv-cinema .lv-tvhud .tv-focus{outline:3px solid #f5c518!important;box-shadow:none}',

    /* 片尾连播倒计时 */
    '.lv-tv-next{position:absolute;right:46px;bottom:150px;z-index:70;width:420px;padding:22px 24px;border-radius:14px;background:rgba(16,16,16,.95);border:1px solid #333;color:#eee;display:none;box-sizing:border-box}',
    '.lv-tv-next.show{display:block}',
    '.lv-tv-next-txt{font-size:20px;line-height:1.4}',
    '.lv-tv-next-tip{margin-top:8px;font-size:15px;color:#9a9a9a}',
    '.lv-tv-next-bar{height:4px;border-radius:2px;background:#2a2a2a;overflow:hidden;margin-top:14px}',
    '.lv-tv-next-bar i{display:block;height:100%;width:0;background:#00ccff}'
  ].join('\n');

  function injectStyle() {
    if (document.getElementById('lv-extras-style')) return;
    var s = document.createElement('style');
    s.id = 'lv-extras-style';
    s.textContent = STYLE;
    document.head.appendChild(s);
  }
  function closeSheet(mask) {
    try {
      if (mask && mask.parentNode) mask.remove();
    } catch (e) {}
  }

  /* ---------------- 选集抽屉（右侧） ---------------- */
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
        html += '<button type="button" class="lv-ep-item' + (i === idx ? ' lv-current' : '') + '" data-i="' + i + '">第' + (i + 1) + '集</button>';
      }
      html += '</div>';
    }
    html += '</div>';
    mask.innerHTML = html;
    mask.addEventListener('click', function (e) {
      if (e.target === mask) closeSheet(mask);
    });
    document.body.appendChild(mask);
    mask.querySelector('.lv-sheet-x').onclick = function () {
      closeSheet(mask);
    };
    var items = mask.querySelectorAll('.lv-ep-item');
    for (var k = 0; k < items.length; k++) {
      items[k].onclick = function () {
        var n = parseInt(this.getAttribute('data-i'), 10);
        closeSheet(mask);
        try {
          if (typeof playEpisode === 'function') playEpisode(n);
        } catch (e) {}
        setTimeout(function () { showHud(false, 3000); }, 700);
      };
    }
    setTimeout(function () {
      var cur = mask.querySelector('.lv-ep-item.lv-current') || items[0];
      if (cur && window.__tvFocus) window.__tvFocus(cur);
    }, 60);
  }

  /* ---------------- 换源抽屉（复用 player_failover 的测速排序） ---------------- */
  function openSourceSheet() {
    if (window.LVFailover && typeof window.LVFailover.open === 'function') {
      window.LVFailover.open();
      setTimeout(function () {
        var m = document.getElementById('lv-src-mask');
        if (!m || !window.__tvFocus) return;
        var row = m.querySelector('.lv-src-item.lv-current') || m.querySelector('.lv-src-item') || m.querySelector('.lv-sheet-x');
        if (row) window.__tvFocus(row);
      }, 420);
      return;
    }
    if (typeof showToast === 'function') showToast('换源面板还没准备好，稍等再试', 'info');
  }

  /* ---------------- 全屏：DPlayer web 全屏 ---------------- */
  var fsOn = false;
  function setNativeMode(mode) {
    var inv = invokeFn();
    if (!inv) return;
    try {
      inv('set_ui_mode', { mode: mode }).catch(function () {});
    } catch (e) {}
  }
  function inFull() {
    try {
      var d = window.__lvdp;
      return !!(d && d.fullScreen && d.fullScreen.isFullScreen && d.fullScreen.isFullScreen('web'));
    } catch (e) {
      return false;
    }
  }
  function requestFs(dp) {
    if (!dp || !dp.fullScreen) return;
    try {
      var already = false;
      if (dp.fullScreen.isFullScreen) already = !!dp.fullScreen.isFullScreen('web');
      if (!already) dp.fullScreen.request('web');
    } catch (e) {}
  }
  function isPlaying() {
    try {
      var d = window.__lvdp;
      return !!(d && d.video && !d.video.paused);
    } catch (e) {
      return false;
    }
  }
  function fmtTime(sec) {
    var s = Math.max(0, Math.floor(Number(sec) || 0));
    var h = Math.floor(s / 3600);
    var m = Math.floor((s % 3600) / 60);
    var r = s % 60;
    function p2(n) { return (n < 10 ? '0' : '') + n; }
    return h > 0 ? h + ':' + p2(m) + ':' + p2(r) : p2(m) + ':' + p2(r);
  }
  function curSrcName() {
    try {
      var s = new URLSearchParams(location.search).get('source');
      return s || CUR_SRC || '';
    } catch (e) {
      return CUR_SRC || '';
    }
  }

  /* ---------------- 全屏 HUD ---------------- */
  var hud = null;
  var hudBtns = [];
  var hudShown = false;
  var hudFocusIdx = -1;
  var hudTimer = null;
  var hudLastPaint = 0;

  function buildHud() {
    var dp = window.__lvdp;
    if (!dp || !dp.container) return null;
    if (hud && hud.parentNode === dp.container) return hud;
    hud = null;
    hudBtns = [];
    hudShown = false;
    hudFocusIdx = -1;
    hud = document.createElement('div');
    hud.className = 'lv-tvhud';
    hud.innerHTML =
      '<div class="lv-tvhud-top">' +
        '<div class="lv-tvhud-name"></div>' +
        '<div class="lv-tvhud-sub"></div>' +
        '<div class="lv-tvhud-time"></div>' +
      '</div>' +
      '<div class="lv-tvhud-bottom">' +
        '<div class="lv-tvhud-bar-wrap"><i class="lv-tvhud-bar"></i></div>' +
        '<div class="lv-tvhud-stall"><span class="lv-tvhud-stall-txt"></span>' +
          '<button class="lv-tvhud-btn lv-tvhud-stall-go" type="button" data-act="sources">换个源</button></div>' +
        '<div class="lv-tvhud-btns">' +
          '<button class="lv-tvhud-btn" type="button" data-act="toggle">暂停</button>' +
          '<button class="lv-tvhud-btn" type="button" data-act="prev">上一集</button>' +
          '<button class="lv-tvhud-btn" type="button" data-act="next">下一集</button>' +
          '<button class="lv-tvhud-btn" type="button" data-act="episodes">选集</button>' +
          '<button class="lv-tvhud-btn" type="button" data-act="sources">换源</button>' +
          '<button class="lv-tvhud-btn" type="button" data-act="exit">退出</button>' +
        '</div>' +
      '</div>';
    dp.container.appendChild(hud);
    var list = hud.querySelectorAll('.lv-tvhud-btn');
    for (var i = 0; i < list.length; i++) {
      hudBtns.push(list[i]);
      list[i].onclick = function () {
        onHudAct(this.getAttribute('data-act'));
      };
    }
    return hud;
  }

  function updateHud() {
    if (!hud) return;
    var d = window.__lvdp;
    var v = d && d.video;
    var len = curEpisodes().length;
    var i = curIndex();
    var name = hud.querySelector('.lv-tvhud-name');
    var sub = hud.querySelector('.lv-tvhud-sub');
    var time = hud.querySelector('.lv-tvhud-time');
    var bar = hud.querySelector('.lv-tvhud-bar');
    var cur = v ? (v.currentTime || 0) : 0;
    var dur = v ? (v.duration || 0) : 0;
    if (name) name.textContent = curTitle() || TITLE || '正在播放';
    if (sub) sub.textContent = '第 ' + (i + 1) + ' 集' + (len > 1 ? (' / 共 ' + len + ' 集') : '') + (curSrcName() ? (' · ' + curSrcName()) : '');
    if (time) time.textContent = fmtTime(cur) + ' / ' + fmtTime(dur);
    if (bar) bar.style.width = (dur > 0 ? Math.min(100, (cur / dur) * 100) : 0) + '%';
    var tb = hud.querySelector('[data-act="toggle"]');
    if (tb) tb.textContent = (v && !v.paused) ? '暂停' : '播放';
  }

  function clearHudTimer() {
    if (hudTimer) {
      clearTimeout(hudTimer);
      hudTimer = null;
    }
  }
  function hudBtnVisible(b) {
    return !!(b && b.offsetParent !== null);
  }
  function firstVisibleHudIndex() {
    for (var i = 0; i < hudBtns.length; i++) if (hudBtnVisible(hudBtns[i])) return i;
    return -1;
  }
  function focusHudBtn(i) {
    if (i < 0) i = 0;
    var b = null, at = -1;
    for (var k = 0; k < hudBtns.length; k++) {
      var n = (i + k) % hudBtns.length;
      if (hudBtnVisible(hudBtns[n])) { b = hudBtns[n]; at = n; break; }
    }
    if (!b) return;
    i = at;
    hudFocusIdx = i;
    if (window.__tvFocus) window.__tvFocus(b);
    else {
      try { b.focus(); } catch (e) {}
    }
  }
  function showHud(focus, ms) {
    if (!inFull() && !TVFS) return;
    buildHud();
    if (!hud) return;
    updateHud();
    hud.classList.add('show');
    hudShown = true;
    clearHudTimer();
    if (focus) {
      focusHudBtn(hudFocusIdx >= 0 ? hudFocusIdx : firstVisibleHudIndex());
      return;
    }
    hudFocusIdx = -1;
    /* 自动亮起的 HUD 一律限时收起：不聚焦、不依赖当前是否已出画面。
       以前只有 isPlaying() 才计时，源还在缓冲时控制栏会一直挂在屏幕上。 */
    clearHudTimer();
    hudTimer = setTimeout(function () { hideHud(); }, ms || 4000);
  }
  function hideHud() {
    clearHudTimer();
    if (hud) hud.classList.remove('show');
    hudShown = false;
    hudFocusIdx = -1;
    var d = window.__lvdp;
    if (d && d.container && window.__tvFocus) window.__tvFocus(d.container);
  }
  function moveHud(dir) {
    if (!hudShown) return false;
    if (dir === 'up') {
      hideHud();
      return true;
    }
    if (dir === 'down') return true;
    if (hudFocusIdx < 0) {
      focusHudBtn(firstVisibleHudIndex());
      return true;
    }
    var n = hudFocusIdx;
    var found = -1;
    for (var k = 1; k <= hudBtns.length; k++) {
      n = hudFocusIdx + (dir === 'left' ? -k : k);
      if (n < 0 || n >= hudBtns.length) break;
      if (hudBtnVisible(hudBtns[n])) { found = n; break; }
    }
    if (found >= 0) focusHudBtn(found);
    return true;
  }
  function onHudAct(act) {
    var d = window.__lvdp;
    if (act === 'toggle') {
      try {
        if (d && d.video) {
          if (d.video.paused) d.play();
          else d.pause();
        }
      } catch (e) {}
      if (isPlaying()) {
        hudFocusIdx = -1;
        clearHudTimer();
        hudTimer = setTimeout(function () { hideHud(); }, 2000);
      } else {
        showHud(true);
      }
      return;
    }
    if (act === 'prev' || act === 'next') {
      try {
        if (act === 'prev') {
          if (typeof playPreviousEpisode === 'function') playPreviousEpisode();
        } else {
          if (typeof playNextEpisode === 'function') playNextEpisode();
        }
      } catch (e) {}
      setTimeout(function () { showHud(true); }, 700);
      return;
    }
    if (act === 'episodes') {
      openEpisodeSheet();
      return;
    }
    if (act === 'sources') {
      openSourceSheet();
      return;
    }
    if (act === 'exit') leavePlayer();
  }
  function leavePlayer() {
    try {
      sessionStorage.setItem('lvTvReturnFocus', String(curIndex()));
    } catch (e) {}
    try {
      if (history.length > 1) history.back();
      else location.href = 'index.html';
    } catch (e) {
      location.href = 'index.html';
    }
  }

  /* 卡顿提示并入 HUD：不自动切源，也不抢当前焦点；按“下”才进入。 */
  function onStall(reason, count) {
    buildHud();
    if (!hud) return;
    var row = hud.querySelector('.lv-tvhud-stall');
    if (!row) return;
    row.classList.add('show');
    var txt = hud.querySelector('.lv-tvhud-stall-txt');
    if (txt) {
      txt.textContent = '这一集卡了 ' + (count || 1) + ' 次' + (reason ? '（' + reason + '）' : '') + '，建议换个源';
    }
    if (!hudShown) {
      showHud(false, 10000);
    } else {
      clearHudTimer();
      if (isPlaying() && hudFocusIdx < 0) {
        hudTimer = setTimeout(function () { hideHud(); }, 10000);
      }
    }
    updateHud();
  }
  function clearStall() {
    if (!hud) return;
    var row = hud.querySelector('.lv-tvhud-stall');
    if (row) row.classList.remove('show');
  }

  /* ---------------- 片尾 10 秒连播 ---------------- */
  var nextEl = null;
  var nextTimer = null;
  var nextLeft = 10;
  function nextEnabled() {
    try {
      return typeof autoplayEnabled !== 'undefined' && autoplayEnabled;
    } catch (e) {
      return false;
    }
  }
  function canNext() {
    return curIndex() < curEpisodes().length - 1;
  }
  function buildNextUi() {
    var d = window.__lvdp;
    if (!d || !d.container) return;
    if (nextEl && nextEl.parentNode === d.container) return;
    nextEl = document.createElement('div');
    nextEl.className = 'lv-tv-next';
    nextEl.innerHTML = '<div class="lv-tv-next-txt"></div>' +
      '<div class="lv-tv-next-tip">按 OK 取消，按 BACK 回列表</div>' +
      '<div class="lv-tv-next-bar"><i></i></div>';
    d.container.appendChild(nextEl);
  }
  function endNextCountdown() {
    if (nextTimer) {
      clearTimeout(nextTimer);
      nextTimer = null;
    }
    if (nextEl) nextEl.classList.remove('show');
  }
  function nextTick() {
    if (!nextEl) return;
    var txt = nextEl.querySelector('.lv-tv-next-txt');
    var bar = nextEl.querySelector('.lv-tv-next-bar i');
    if (txt) txt.textContent = '第 ' + (curIndex() + 2) + ' 集将在 ' + nextLeft + ' 秒后播放';
    if (bar) bar.style.width = ((10 - nextLeft) / 10 * 100) + '%';
    if (nextLeft <= 0) {
      endNextCountdown();
      if (typeof playNextEpisode === 'function') playNextEpisode();
      return;
    }
    nextLeft--;
    nextTimer = setTimeout(nextTick, 1000);
  }
  function startNextCountdown() {
    if (!nextEnabled() || !canNext()) return;
    buildNextUi();
    if (!nextEl) return;
    nextLeft = 10;
    nextEl.classList.add('show');
    clearTimeout(nextTimer);
    nextTimer = setTimeout(nextTick, 1000);
    nextTick();
  }

  /* ---------------- 绑定播放器 ---------------- */
  function bindPlayer(dp) {
    if (!dp || !dp.container || !dp.video || dp.__lvBound) return;
    dp.__lvBound = true;
    hud = null;
    hudBtns = [];
    hudShown = false;
    hudFocusIdx = -1;
    nextEl = null;
    endNextCountdown();
    try {
      dp.container.setAttribute('tabindex', '0');
    } catch (e) {}

    dp.on('webfullscreen', function () {
      fsOn = true;
      setNativeMode('fullscreen');
      try {
        if (typeof controlsLocked !== 'undefined' && controlsLocked && typeof toggleControlsLock === 'function') toggleControlsLock();
      } catch (e) {}
      setTimeout(function () { showHud(false, 4000); }, 150);
    });
    dp.on('webfullscreen_cancel', function () {
      fsOn = false;
      if (TVFS) {
        setTimeout(function () { requestFs(dp); }, 120);
      } else {
        setNativeMode('normal');
      }
    });
    dp.on('play', function () {
      updateHud();
      if (hudShown && hudFocusIdx < 0) showHud(false, 4000);
      requestFs(dp);
    });
    dp.on('pause', function () {
      if (!dp.container || !dp.container.parentNode) return;
      updateHud();
      showHud(false);
    });
    dp.on('loadedmetadata', function () {
      updateHud();
      requestFs(dp);
      setTimeout(function () { requestFs(dp); }, 200);
    });
    dp.on('timeupdate', function () {
      if (!hudShown) return;
      var now = Date.now();
      if (now - hudLastPaint < 500) return;
      hudLastPaint = now;
      updateHud();
    });
    dp.on('ended', function () {
      startNextCountdown();
    });

    /* 事件挂完再请求全屏，否则 webfullscreen 可能在监听注册前就触发 */
    requestFs(dp);
    setTimeout(function () { requestFs(dp); }, 300);
    setTimeout(function () { requestFs(dp); }, 1200);
  }

  /* 换集不退出全屏；DPlayer 重建后 bindPlayer 会重新请求全屏 */
  function wrapEpisodeSwitch() {
    var orig = window.playEpisode;
    if (typeof orig !== 'function' || orig.__lvWrapped) return;
    var wrapped = function () {
      endNextCountdown();
      return orig.apply(this, arguments);
    };
    wrapped.__lvWrapped = true;
    window.playEpisode = wrapped;
  }

  document.addEventListener('lv:source-changed', function () {
    clearStall();
    updateHud();
    // 自动换源后只短暂提示，不把焦点抢到「暂停」键
    setTimeout(function () { showHud(false, 3000); }, 500);
  });

  window.lvOpenSources = openSourceSheet;
  window.lvOpenEpisodes = openEpisodeSheet;
  window.LVTVHUD = {
    show: showHud,
    hide: hideHud,
    isShown: function () { return hudShown; },
    isFocus: function () { return hudShown && hudFocusIdx >= 0; },
    move: moveHud,
    activate: function () {
      var b = hudBtns[hudFocusIdx];
      if (b) b.click();
    },
    update: updateHud,
    onStall: onStall,
    leave: leavePlayer,
    isNextCounting: function () { return !!(nextEl && nextEl.className.indexOf('show') >= 0); },
    cancelNext: function () {
      endNextCountdown();
      showHud(true);
    }
  };

  function boot() {
    injectStyle();
    document.documentElement.classList.add('lv-tv-immersive');
    setNativeMode('fullscreen');
    wrapEpisodeSwitch();
    setInterval(function () {
      var dp = window.__lvdp;
      if (dp && dp.container) bindPlayer(dp);
    }, 300);
    log('已加载（TV HUD），标题=', TITLE, 'tvfs=', TVFS);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();

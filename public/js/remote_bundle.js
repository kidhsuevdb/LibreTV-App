/* ============================================================
 * LibreTV 定制补丁 remote_bundle.js
 * 1) 远程源配置：打开 App 时拉 sources.json，版本变了才覆盖并重载
 * 2) 封面修复：豆瓣图床防盗链 → 经 Rust fetch_image（带 Referer）转 dataURL
 * 3) 今日新片：拉 daily.json 渲染在首页顶部，点一下直接播
 * 全部失败路径都有兜底，任何一段挂了都不影响 App 原有功能
 * ============================================================ */
(function () {
  'use strict';

  var OWNER = 'kidhsuevdb', REPO = 'LibreTV-App', BRANCH = 'main';
  var RAW = 'https://raw.githubusercontent.com/' + OWNER + '/' + REPO + '/' + BRANCH + '/remote/';
  var MIRRORS = [
    'https://cdn.jsdelivr.net/gh/' + OWNER + '/' + REPO + '@' + BRANCH + '/remote/',
    'https://gh-proxy.com/' + RAW,
    RAW
  ];
  var K_VER = 'remoteSourcesVersion';
  var K_DAILY = 'remoteDailyCache';
  var K_DAILY_DAY = 'remoteDailyDay';
  var log = function () { try { console.log.apply(console, ['[remote]'].concat([].slice.call(arguments))); } catch (e) {} };

  function invokeFn() {
    try { if (window.__TAURI__ && window.__TAURI__.core && window.__TAURI__.core.invoke) return window.__TAURI__.core.invoke; } catch (e) {}
    try { if (window.__TAURI_INTERNALS__ && window.__TAURI_INTERNALS__.invoke) return window.__TAURI_INTERNALS__.invoke; } catch (e) {}
    return null;
  }

  function httpText(url, ms) {
    ms = ms || 6000;
    var inv = invokeFn();
    if (inv) {
      return inv('make_http_request', {
        options: { url: url, method: 'GET', timeout_secs: Math.max(3, Math.round(ms / 1000)) }
      }).then(function (res) {
        if (res && typeof res.body === 'string' && res.status < 400) return res.body;
        return null;
      }).catch(function () { return fetchText(url, ms); });
    }
    return fetchText(url, ms);
  }

  function fetchText(url, ms) {
    var ctl = new AbortController();
    var t = setTimeout(function () { ctl.abort(); }, ms || 6000);
    return fetch(url, { signal: ctl.signal, cache: 'no-store' })
      .then(function (r) { clearTimeout(t); return r.ok ? r.text() : null; })
      .catch(function () { clearTimeout(t); return null; });
  }

  function getJSON(name, ms) {
    var i = 0;
    function step() {
      if (i >= MIRRORS.length) return Promise.resolve(null);
      var url = MIRRORS[i++] + name + '?t=' + Date.now();
      return httpText(url, ms).then(function (txt) {
        if (!txt) return step();
        try { return JSON.parse(txt); } catch (e) { return step(); }
      });
    }
    return step();
  }

  /* ---------- 1. 远程源 ---------- */
  function syncSources() {
    return getJSON('sources.json', 6000).then(function (data) {
      if (!data || !Array.isArray(data.sources) || !data.sources.length) return false;
      var ver = String(data.version || data.sources.length);
      if (localStorage.getItem(K_VER) === ver) return false;
      var list = data.sources.filter(function (s) {
        return s && s.url && /^https?:\/\//.test(s.url);
      }).map(function (s) {
        return {
          name: String(s.name || '源'),
          url: String(s.url).replace(/\/+$/, ''),
          detail: s.detail || '',
          isAdult: !!s.adult
        };
      });
      if (!list.length) return false;
      localStorage.setItem('customAPIs', JSON.stringify(list));
      localStorage.setItem('selectedAPIs', JSON.stringify(list.map(function (_, i) { return 'custom_' + i; })));
      localStorage.setItem('hasInitializedDefaults', 'true');
      localStorage.setItem(K_VER, ver);
      log('源已更新到', ver, list.length + '个');
      return true;
    });
  }

  /* ---------- 2. 封面修复 ---------- */
  /* 关键：豆瓣图在 WebView 里直连会 403，卡片的 onerror 会先把 src 换成占位图。
     旧实现在出队时才读 img.src，等轮到时 src 已经是占位图，于是被跳过、永远空白；
     所以这里必须在入队时就把原始 URL 记下来，并且优先用 data-cover。 */
  var coverCache = {};
  var queue = [];
  var running = 0;
  var MAX = 6;
  var COVER_FALLBACK = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="300" height="450"><rect width="300" height="450" fill="#151515"/></svg>');

  function isDouban(u) { return /\/\/img\d*\.doubanio\.com\//.test(u) || /\/\/.*doubanio\.com\//.test(u); }

  function setCover(im, dataUrl) {
    if (!im || !im.isConnected || im.__coverDone) return;
    im.__coverDone = true;
    im.src = dataUrl;
  }
  function coverFailed(im) {
    if (!im || !im.isConnected || im.__coverDone) return;
    im.__coverDone = true;
    im.src = COVER_FALLBACK;
  }

  function pump() {
    while (running < MAX && queue.length) {
      var job = queue.shift();
      var im = job && job.img;
      var s = job && job.src;
      if (!im || !im.isConnected || !s || im.__coverDone) continue;
      if (coverCache[s]) { setCover(im, coverCache[s]); continue; }
      var inv = invokeFn();
      if (!inv) continue; // 网页版没有 native 取图，保持浏览器直连
      running++;
      (function (im, s, inv) {
        inv('fetch_image', { url: s, referer: 'https://movie.douban.com/' }).then(function (res) {
          if (res && res.data_b64) {
            var d = 'data:' + (res.content_type || 'image/jpeg') + ';base64,' + res.data_b64;
            coverCache[s] = d;
            setCover(im, d);
          } else {
            coverFailed(im);
          }
        }).catch(function () { coverFailed(im); })
          .then(function () { running--; pump(); });
      })(im, s, inv);
    }
  }

  function enqueue(img, src) {
    if (!img || !src) return;
    img.__coverQueued = true;
    img.__coverSeen = src;
    queue.push({ img: img, src: src });
    pump();
  }

  function startCoverFixer() {
    var scan = function (root) {
      var imgs = (root || document).querySelectorAll ? (root || document).querySelectorAll('img') : [];
      for (var i = 0; i < imgs.length; i++) {
        var im = imgs[i];
        if (!im || im.__coverQueued || im.__coverDone) continue;
        var dc = im.getAttribute('data-cover') || '';
        var s = isDouban(dc) ? dc : (im.getAttribute('src') || '');
        if (isDouban(s)) enqueue(im, s);
      }
    };
    scan(document);
    try {
      new MutationObserver(function (muts) {
        for (var i = 0; i < muts.length; i++) {
          var m = muts[i];
          if (m.type === 'attributes' && m.target && m.target.tagName === 'IMG') {
            var im = m.target;
            var cur = im.getAttribute('src') || '';
            if (!im.__coverDone && isDouban(cur) && im.__coverSeen !== cur) {
              im.__coverQueued = false;
              scan(im.parentNode || document);
            }
          } else if (m.addedNodes) {
            for (var j = 0; j < m.addedNodes.length; j++) scan(m.addedNodes[j]);
          }
        }
      }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['src'] });
    } catch (e) { log('observer fail', e); }
  }

  /* ---------- 3. 今日新片 ---------- */
  function todayKey() { var d = new Date(); return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate(); }

  function cardHTML(it) {
    var pic = it.pic ? ' src="' + String(it.pic).replace(/"/g, '&quot;') + '"' : '';
    return '' +
      '<div class="bg-[#111] rounded-lg overflow-hidden cursor-pointer hover:bg-[#1a1a1a] transition" data-url="' +
      String(it.url || '').replace(/"/g, '&quot;') + '" data-title="' + String(it.title || '').replace(/"/g, '&quot;') +
      '" data-source="' + String(it.source || '').replace(/"/g, '&quot;') + '">' +
        '<div class="relative w-full aspect-[2/3] bg-[#0b0b0b] overflow-hidden">' +
          '<img' + pic + ' alt="" loading="lazy" class="w-full h-full object-cover" onerror="this.style.display=\'none\'">' +
        '</div>' +
        '<div class="p-2">' +
          '<div class="text-xs text-gray-200 truncate">' + String(it.title || '') + '</div>' +
          '<div class="text-[10px] text-pink-400 truncate">' + String(it.source || '') + (it.time ? ' · ' + String(it.time).slice(5, 10) : '') + '</div>' +
        '</div>' +
      '</div>';
  }

  var dailyData = null;
  var dailyFetching = null;

  function dailyHost() {
    var rec = document.getElementById('douban-recommendations-container');
    var host = (rec && rec.parentElement) || document.getElementById('doubanArea') || document.body;
    return { rec: rec, host: host };
  }

  function dailyHeader(note) {
    return '<div class="flex items-center justify-between mb-3">' +
      '<h2 class="text-lg font-bold">今日新片 <span class="text-[11px] text-gray-500">' + String(note || '') + '</span></h2>' +
      '</div>';
  }

  function skeletonHTML() {
    var cells = '';
    for (var i = 0; i < 12; i++) {
      cells += '<div class="bg-[#111] rounded-lg overflow-hidden">' +
        '<div class="w-full aspect-[2/3] bg-[#151515] animate-pulse"></div>' +
        '<div class="p-2"><div class="h-3 w-3/4 bg-[#1b1b1b] rounded animate-pulse"></div>' +
        '<div class="h-2 w-1/2 bg-[#171717] rounded mt-2 animate-pulse"></div></div>' +
        '</div>';
    }
    return '<div class="grid grid-cols-3 md:grid-cols-6 gap-3">' + cells + '</div>';
  }

  function bindDailySection(sec) {
    sec.addEventListener('click', function (ev) {
      var el = ev.target;
      while (el && el !== sec && !(el.dataset && el.dataset.url)) el = el.parentNode;
      if (!el || !el.dataset || !el.dataset.url) return;
      var url = el.dataset.url, title = el.dataset.title || '', src = el.dataset.source || '';
      if (typeof window.playVideo === 'function') { window.playVideo(url, title, src, 0); return; }
      location.href = 'player.html?url=' + encodeURIComponent(url) + '&title=' + encodeURIComponent(title) + '&index=0&source=' + encodeURIComponent(src);
    });
    try {
      var h = dailyHost();
      if (h.rec && h.rec.parentElement) {
        var sync = function () { sec.style.display = (h.rec.offsetParent === null) ? 'none' : ''; };
        new MutationObserver(sync).observe(h.rec.parentElement, { attributes: true, attributeFilter: ['class'] });
        new MutationObserver(sync).observe(h.rec, { attributes: true, attributeFilter: ['class'] });
        var pageHome = document.getElementById('page-home');
        if (pageHome) new MutationObserver(sync).observe(pageHome, { attributes: true, attributeFilter: ['class'] });
        sync();
      }
      var reinserting = false;
      new MutationObserver(function () {
        if (reinserting) return;
        if (document.getElementById('dailySection')) return;
        reinserting = true;
        setTimeout(function () { reinserting = false; renderDaily(true); }, 300);
      }).observe(h.host, { childList: true });
    } catch (e) {}
  }

  // 脚本在 body 末尾执行：先把「今日新片」骨架插进去，豆瓣后画时顶部就不会再跳
  function ensureDailySkeleton() {
    if (document.getElementById('dailySection')) return;
    var h = dailyHost();
    if (!h.host) return;
    var sec = document.createElement('div');
    sec.id = 'dailySection';
    sec.className = 'w-full max-w-4xl mx-auto mb-8 px-2';
    sec.innerHTML = dailyHeader('正在更新…') + skeletonHTML();
    if (h.rec && h.rec.parentElement === h.host) h.host.insertBefore(sec, h.rec);
    else h.host.insertBefore(sec, h.host.firstChild);
    bindDailySection(sec);
  }

  function fillDaily(data, note) {
    var sec = document.getElementById('dailySection');
    if (!sec) { ensureDailySkeleton(); sec = document.getElementById('dailySection'); }
    if (!sec) return;
    if (!data || !data.items || !data.items.length) {
      sec.innerHTML = dailyHeader(note || '暂时取不到，稍后自动重试');
      return;
    }
    sec.innerHTML = dailyHeader(note || ('实测可播 · ' + String(data.updated || '').slice(5, 16))) +
      '<div class="grid grid-cols-3 md:grid-cols-6 gap-3">' + data.items.map(cardHTML).join('') + '</div>';
  }

  function shortStamp(u) {
    var s = String(u || '');
    var m = s.match(/\d{4}-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/);
    return m ? (m[2] + '-' + m[3] + ' ' + m[4] + ':' + m[5]) : s.slice(5, 16);
  }
  function renderDaily(force) {
    ensureDailySkeleton();
    var cached = null;
    try { cached = JSON.parse(localStorage.getItem(K_DAILY) || 'null'); } catch (e) {}
    var sameDay = localStorage.getItem(K_DAILY_DAY) === todayKey();
    if (cached && cached.items && cached.items.length) {
      dailyData = cached;
      fillDaily(cached, sameDay ? '' : '缓存 · 更新中');
    }
    if (!force && sameDay && cached && cached.items && cached.items.length) return Promise.resolve(cached);
    if (dailyFetching) return dailyFetching;
    dailyFetching = getJSON('daily.json', 6000).then(function (data) {
      if (data && data.items && data.items.length) {
        dailyData = data;
        localStorage.setItem(K_DAILY, JSON.stringify(data));
        localStorage.setItem(K_DAILY_DAY, todayKey());
        fillDaily(data, '');
        return data;
      }
      if (!dailyData) fillDaily(null, '暂时取不到，稍后自动重试');
      else fillDaily(dailyData, '更新失败 · 数据 ' + shortStamp(dailyData.updated));
      return dailyData;
    }).catch(function (e) {
      log('daily fail', e && e.message);
      if (!dailyData) fillDaily(null, '暂时取不到，稍后自动重试');
      else fillDaily(dailyData, '更新失败 · 数据 ' + shortStamp(dailyData.updated));
      return dailyData;
    }).then(function (d) { dailyFetching = null; return d; });
    return dailyFetching;
  }

  /* ---------- boot ---------- */
  // 有些情况下豆瓣首页不渲染（sessionStorage 里残留了非首页状态），兜一次
  function ensureDoubanHome() {
    setTimeout(function () {
      try {
        if (localStorage.getItem('doubanEnabled') !== 'true') return;
        if (typeof window.initDouban !== 'function') return;
        var rec = document.getElementById('douban-recommendations-container');
        if (!rec) return;
        if (rec.children.length > 0) return;
        window.initDouban({ forceMainView: true });
        log('豆瓣首页为空，已强制重渲染');
      } catch (e) {}
    }, 2500);
  }

  function boot() {
    // 今日新片先画（骨架/缓存），不要等源同步；源同步并行，版本变了再重载
    renderDaily();
    startCoverFixer();
    ensureDoubanHome();
    syncSources().then(function (changed) {
      if (changed) { log('源有更新，重载页面'); location.reload(); }
    }).catch(function (e) { log('sync fail', e && e.message); });
  }

  window.LibreTVRemote = { syncSources: syncSources, renderDaily: renderDaily, getJSON: getJSON };

  // 脚本在 body 末尾：先同步插骨架，保证第一帧就有「今日新片」的位置
  try { ensureDailySkeleton(); } catch (e) {}
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();

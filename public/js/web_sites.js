/* ============================================================
 * 网页源（3.9）：没有采集 API、但网页能看的站
 *
 * 三件事：
 *   1. 一份可增删的站点清单（设置 → API 管理 → 网页源）
 *   2. 搜索：打这些站的 /index.php/ajax/suggest，把结果并进同一套聚合
 *   3. 播放：站内选集在自己的人内嵌浏览器里完成
 *
 * 每个源的状态灯复用 lv_reach 的判据（打一次 suggest，通就是亮）。
 * 连续 2 次不通才灰，避免一次抖动就把源判死。
 * ============================================================ */
(function () {
  'use strict';
  if (window.LVWebSites) return;

  var KEY = 'lvWebSitesV1';
  var STATUS_KEY = 'lvWebSiteStatusV1';
  var UA = 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36';

  var SEED = [
    { name: '麦田影院', url: 'https://www.mtyy1.com', mode: 'detail', on: true },
    { name: 'dmtt', url: 'https://www.dmtt.net', mode: 'detail', on: true },
    { name: 'Omofun 动漫', url: 'https://www.omofuna.com', mode: 'home', on: true },
    { name: '红果搬运站', url: 'https://www.hongguoapp.cn', mode: 'detail', on: false }
  ];

  function log() {
    try { console.log.apply(console, ['[web]'].concat([].slice.call(arguments))); } catch (e) {}
  }
  function invokeFn() {
    try { if (window.__TAURI__ && window.__TAURI__.core && window.__TAURI__.core.invoke) return window.__TAURI__.core.invoke; } catch (e) {}
    try { if (window.__TAURI_INTERNALS__ && window.__TAURI_INTERNALS__.invoke) return window.__TAURI_INTERNALS__.invoke; } catch (e) {}
    return null;
  }
  function getJSON(url, timeout) {
    var inv = invokeFn();
    if (inv) {
      return inv('make_http_request', {
        options: {
          url: url, method: 'GET',
          headers: { 'User-Agent': UA, Accept: 'application/json,text/plain,*/*' },
          timeout_secs: timeout || 8
        }
      }).then(function (r) {
        if (!r || r.status < 200 || r.status >= 300 || !r.body) throw new Error('status ' + (r && r.status));
        return JSON.parse(r.body);
      });
    }
    return Promise.resolve(null);
  }

  function normUrl(u) {
    u = String(u || '').trim().replace(/\/+$/, '');
    if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
    return u;
  }

  function list() {
    try {
      var raw = localStorage.getItem(KEY);
      if (!raw) { localStorage.setItem(KEY, JSON.stringify(SEED)); return SEED.slice(); }
      var arr = JSON.parse(raw);
      if (!Array.isArray(arr)) return SEED.slice();
      return arr;
    } catch (e) { return SEED.slice(); }
  }
  function save(arr) {
    try { localStorage.setItem(KEY, JSON.stringify(arr || [])); } catch (e) {}
  }
  function enabled() {
    return list().filter(function (s) { return s && s.on && s.url; });
  }
  function add(name, url) {
    var arr = list();
    var u = normUrl(url);
    for (var i = 0; i < arr.length; i++) if (normUrl(arr[i].url) === u) return false;
    arr.push({ name: (name || u.replace(/^https?:\/\//, '')).slice(0, 16), url: u, mode: 'detail', on: true });
    save(arr);
    return true;
  }
  function remove(url) {
    var u = normUrl(url);
    save(list().filter(function (s) { return normUrl(s.url) !== u; }));
  }
  function toggle(url, on) {
    var u = normUrl(url);
    save(list().map(function (s) {
      if (normUrl(s.url) === u) s.on = !!on;
      return s;
    }));
  }

  /* ---------------- 搜索 ---------------- */
  function suggestUrl(site, q) {
    return normUrl(site.url) + '/index.php/ajax/suggest?mid=1&wd=' + encodeURIComponent(q);
  }
  function search(site, q) {
    return getJSON(suggestUrl(site, q), 6).then(function (j) {
      var arr = (j && j.list) || [];
      mark(site, true);
      return arr.slice(0, 20).map(function (x) {
        return {
          vod_id: String(x.id || ''),
          vod_name: String(x.name || ''),
          vod_pic: /^https?:\/\//i.test(String(x.pic || '')) ? String(x.pic) : '',
          vod_remarks: '',
          vod_year: '',
          type_name: '',
          source_code: 'web:' + encodeURIComponent(normUrl(site.url)),
          source_name: site.name || site.url
        };
      }).filter(function (x) { return x.vod_id && x.vod_name; });
    }).catch(function (e) {
      mark(site, false);
      log('suggest 失败', site.name, e && e.message);
      return [];
    });
  }

  /* ---------------- 播放（交给内嵌浏览器） ---------------- */
  function detailUrl(site, id) {
    var base = normUrl(site.url);
    if (site.mode === 'home') {
      // 这类站没有 /vodplay/ 规律，直接开站内搜索页，让它在页面里自己找
      return base + '/index.php/vod/search.html?wd=' + encodeURIComponent(id);
    }
    return base + '/voddetail/' + encodeURIComponent(id) + '.html';
  }
  function openById(siteUrl, vodId, fallbackName) {
    var site = null;
    var target = normUrl(siteUrl);
    list().forEach(function (s) { if (normUrl(s.url) === target) site = s; });
    if (!site) site = { url: target, mode: 'home', name: target };
    var url = site.mode === 'home'
      ? normUrl(site.url) + '/index.php/vod/search.html?wd=' + encodeURIComponent(fallbackName || vodId || '')
      : normUrl(site.url) + '/voddetail/' + encodeURIComponent(vodId || '') + '.html';
    if (window.LVWebBrowse) window.LVWebBrowse.open(url);
    return url;
  }
  function siteOfCode(code) {
    var s = String(code || '');
    if (s.indexOf('web:') !== 0) return '';
    try { return decodeURIComponent(s.slice(4)); } catch (e) { return s.slice(4); }
  }
  function isWeb(code) { return String(code || '').indexOf('web:') === 0; }

  /* ---------------- 原生播放：现抓现解 ---------------- */
  /* 网页源没有采集 API，分集地址只能按「播放页」一集一页地取。
     所以这里不预先抓全，而是给详情页一组 lvweb:// 占位地址，
     用户点第 N 集时再抓那一页（1 次请求），拿到 m3u8 交给原来的 playVideo。
     抓不到就退回内嵌浏览器 —— 正好是「先抓地址、不行再内嵌」的策略。 */

  function fetchText(url, timeout) {
    var inv = invokeFn();
    if (inv) {
      return inv('make_http_request', {
        options: {
          url: url, method: 'GET',
          headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml,*/*' },
          timeout_secs: timeout || 10
        }
      }).then(function (r) {
        if (!r || r.status < 200 || r.status >= 300 || !r.body) throw new Error('status ' + (r && r.status));
        return String(r.body);
      });
    }
    return Promise.reject(new Error('no native http'));
  }

  /** 详情页里「（403集）」这种写法是唯一稳定的集数来源 */
  function episodeCount(html) {
    var t = String(html || '');
    var m = t.match(/[（(](\d{1,4})\s*集[）)]/);
    if (m) return parseInt(m[1], 10) || 0;
    m = t.match(/更新[至到]\s*(\d{1,4})\s*集/);
    if (m) return parseInt(m[1], 10) || 0;
    m = t.match(/(\d{1,4})\s*集\s*全/);
    if (m) return parseInt(m[1], 10) || 0;
    return 0;
  }

  function playPageUrl(siteUrl, vid, n) {
    return normUrl(siteUrl) + '/vodplay/' + encodeURIComponent(vid) + '-1-' + (n || 1) + '.html';
  }

  function encPayload(siteUrl, vid, n) {
    return 'lvweb://' + encodeURIComponent(normUrl(siteUrl)) + '|' + encodeURIComponent(vid) + '|' + (n || 1);
  }
  function parsePayload(u) {
    var s = String(u || '');
    if (s.indexOf('lvweb://') !== 0) return null;
    var parts = s.slice(8).split('|');
    if (parts.length < 3) return null;
    try {
      return { site: decodeURIComponent(parts[0]), vid: decodeURIComponent(parts[1]), n: parseInt(parts[2], 10) || 1 };
    } catch (e) { return null; }
  }
  function isLvWeb(u) { return String(u || '').indexOf('lvweb://') === 0; }

  /** 播放页里抠 m3u8：maccms 会把 json 双重转义成 https:\/\/... */
  function pickM3u8(html) {
    var t = String(html || '').replace(/\\\//g, '/');
    var m = t.match(/"(?:url|url_next)"\s*:\s*"(https?:[^"]+?\.m3u8[^"]*)"/i);
    if (m) return m[1];
    m = t.match(/(https?:\/\/[^"'\s]+?\.m3u8[^"'\s]*)/i);
    return m ? m[1] : '';
  }

  /** 抓某一集的真实地址；失败 reject，由调用方退回内嵌浏览器 */
  function resolveEpisode(siteUrl, vid, n) {
    return fetchText(playPageUrl(siteUrl, vid, n), 12).then(function (html) {
      var u = pickM3u8(html);
      if (!u) throw new Error('no m3u8');
      return u;
    });
  }

  /**
   * 给 showDetails 用的伪 maccms 响应。
   *
   * 实测：麦田这类站的播放页是「一季一个文件」，`/vodplay/{id}-1-1.html` 里
   * 直接就是这一季的 m3u8（分集靠页面内的章节切，不是一个个 nid）。
   * 所以这里把第 1 集填成真实地址；页面里若有 url_next（真正连续多集的站），
   * 就再补一条第 2 集。一条都拿不到就返回 null，由调用方转内嵌浏览器。
   */
  function detailResponse(sourceCode, vid) {
    var siteUrl = siteOfCode(sourceCode);
    if (!siteUrl) return Promise.resolve(null);
    var base = normUrl(siteUrl);
    var playUrl = playPageUrl(base, vid, 1);
    return fetchText(playUrl, 12).then(function (html) {
      var first = pickM3u8(html);
      if (!first) return null;
      var nameM = String(html).match(/<title>([^<]{1,300})<\/title>/i);
      var name = nameM ? cleanTitle(nameM[1]) : '';
      var eps = ['第1集$' + first];
      var next = pickNext(html);
      if (next && next !== first) eps.push('第2集$' + next);
      return {
        status: 200,
        body: JSON.stringify({
          code: 1,
          list: [{
            vod_id: vid,
            vod_name: name || vid,
            vod_pic: '',
            vod_remarks: eps.length > 1 ? ('共 ' + eps.length + ' 集 · 网页源') : '单集 · 网页源',
            vod_play_url: eps.join('#')
          }]
        })
      };
    }).catch(function (e) {
      log('detailResponse 失败', e && e.message);
      return null;
    });
  }

  /** 页面标题去掉「在线免费观看高清完整版」这类尾巴（dmtt 的标题是数字实体） */
  function decodeEntities(t) {
    return String(t || '')
      .replace(/&#(\d{1,7});/g, function (m, d) {
        var n = parseInt(d, 10);
        return (n > 0 && n <= 0x10ffff) ? String.fromCodePoint(n) : m;
      })
      .replace(/&#x([0-9a-f]{1,6});/gi, function (m, h) {
        var n = parseInt(h, 16);
        return (n > 0 && n <= 0x10ffff) ? String.fromCodePoint(n) : m;
      })
      .replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
  }

  function cleanTitle(t) {
    var s = decodeEntities(t);
    // 站名尾巴：最后一个 - / | / _ 之后的部分
    s = s.replace(/[-|_][^-|_]{0,24}$/, ' ');
    // 推广词
    s = s.replace(/(在线)?(免费)?(高清)?(完整版|在线观看|免费观看|手机播放|在线播放)+/g, ' ');
    s = s.replace(/第\s*\d+\s*集/g, ' ');
    s = s.replace(/[-–—\s]*全集\s*$/, ' ');
    // 书名号之类的包装
    s = s.replace(/[《》【】「」]/g, '');
    return s.replace(/\s+/g, ' ').trim();
  }

  /** 播放页里的下一集地址（真正连环多集的站才会有） */
  function pickNext(html) {
    var t = String(html || '').replace(/\\\//g, '/');
    var m = t.match(/"url_next"\s*:\s*"(https?:[^"]+)"/i);
    return m ? m[1] : '';
  }

  /* ---------------- 状态灯 ---------------- */
  function statusMap() {
    try { return JSON.parse(localStorage.getItem(STATUS_KEY) || '{}'); } catch (e) { return {}; }
  }
  function mark(site, ok) {
    var m = statusMap();
    var k = normUrl(site.url);
    var rec = m[k] || { fails: 0, ok: null, ts: 0 };
    if (ok) { rec.fails = 0; rec.ok = true; } else { rec.fails = (rec.fails || 0) + 1; if (rec.fails >= 2) rec.ok = false; }
    rec.ts = Date.now();
    m[k] = rec;
    try { localStorage.setItem(STATUS_KEY, JSON.stringify(m)); } catch (e) {}
    paintStatus();
  }
  function siteStatus(url) {
    var rec = statusMap()[normUrl(url)];
    if (!rec || rec.ok === null) return 'unknown';
    return rec.ok ? 'ok' : 'bad';
  }
  function paintStatus() {
    var wrap = document.getElementById('lvWebSitesList');
    if (!wrap) return;
    list().forEach(function (s) {
      var dot = wrap.querySelector('[data-dot="' + normUrl(s.url) + '"]');
      if (!dot) return;
      var st = siteStatus(s.url);
      dot.textContent = st === 'ok' ? '●' : (st === 'bad' ? '●' : '○');
      dot.style.color = st === 'ok' ? '#34d399' : (st === 'bad' ? '#f87171' : '#6b7280');
      dot.title = st === 'ok' ? '可用' : (st === 'bad' ? '连续失败，已自动从搜索里摘掉' : '未测');
    });
  }

  /* ---------------- 设置块 ---------------- */
  function mountSettings() {
    var host = document.getElementById('apiCheckboxes');
    if (!host || document.getElementById('lvWebSitesBlock')) return;
    var box = document.createElement('div');
    box.id = 'lvWebSitesBlock';
    box.className = 'grid grid-cols-2 gap-2 mt-3';
    box.innerHTML =
      '<div class="api-group-title" style="grid-column:1/-1">网页源（没有接口，用内嵌浏览器看）</div>'
      + '<div id="lvWebSitesList" style="grid-column:1/-1"></div>'
      + '<div style="grid-column:1/-1;display:flex;gap:6px;margin-top:4px">'
      + '  <input id="lvWebName" placeholder="名字" style="width:34%;background:#111;border:1px solid #333;color:#e5e7eb;border-radius:6px;padding:4px 6px;font-size:12px">'
      + '  <input id="lvWebUrl" placeholder="https://站点" style="flex:1;background:#111;border:1px solid #333;color:#e5e7eb;border-radius:6px;padding:4px 6px;font-size:12px">'
      + '  <button id="lvWebAdd" type="button" style="background:#1b2130;border:1px solid #2d3748;color:#e2e8f0;border-radius:6px;padding:4px 10px;font-size:12px">添加</button>'
      + '</div>';
    host.appendChild(box);

    /* 电视上箭头键要能走到这一块，交给 tv_nav 统一处理不了，给个显式 tabindex */
    box.setAttribute('tabindex', '-1');

    box.querySelector('#lvWebAdd').style.cursor = 'pointer';
    box.querySelector('#lvWebAdd').addEventListener('click', function () {
      var n = box.querySelector('#lvWebName').value.trim();
      var u = box.querySelector('#lvWebUrl').value.trim();
      if (!u) { if (typeof showToast === 'function') showToast('先填站点地址', 'info'); return; }
      if (!add(n, u)) { if (typeof showToast === 'function') showToast('这个站已经在列表里了', 'info'); return; }
      box.querySelector('#lvWebName').value = '';
      box.querySelector('#lvWebUrl').value = '';
      renderSettings();
    });
    renderSettings();
  }

  function renderSettings() {
    var listEl = document.getElementById('lvWebSitesList');
    if (!listEl) return;
    listEl.innerHTML = list().map(function (s) {
      var u = normUrl(s.url);
      return '<div class="flex items-center justify-between" style="padding:4px 0;border-bottom:1px solid #1d2330">'
        + '<label class="flex items-center" style="gap:6px;cursor:pointer">'
        + '<input type="checkbox" data-web="' + u + '" ' + (s.on ? 'checked' : '') + ' class="form-checkbox h-3 w-3 text-blue-600 bg-[#222] border border-[#333]">'
        + '<span style="font-size:12px;color:#cbd5e1">' + String(s.name || u).replace(/[<>&]/g, '') + '</span>'
        + '<span data-dot="' + u + '" style="font-size:10px">○</span>'
        + '</label>'
        + '<button type="button" data-del="' + u + '" style="background:none;border:0;color:#f87171;font-size:12px;cursor:pointer">删除</button>'
        + '</div>';
    }).join('') || '<div style="font-size:12px;color:#6b7280">还没有网页源</div>';

    listEl.querySelectorAll('input[data-web]').forEach(function (el) {
      el.addEventListener('change', function () {
        toggle(el.getAttribute('data-web'), el.checked);
      });
    });
    listEl.querySelectorAll('button[data-del]').forEach(function (el) {
      el.addEventListener('click', function () {
        remove(el.getAttribute('data-del'));
        renderSettings();
      });
    });
    paintStatus();
  }

  /** 分集点击的统一入口：普通地址照旧，lvweb:// 先现抓真实 m3u8 */
  function lvPlayEpisode(url, name, code, idx) {
    if (isLvWeb(url)) {
      var p = parsePayload(url);
      if (!p) {
        if (typeof playVideo === 'function') playVideo(url, name, code, idx);
        return;
      }
      if (typeof showToast === 'function') showToast('正在解析第 ' + p.n + ' 集…', 'info');
      resolveEpisode(p.site, p.vid, p.n).then(function (real) {
        if (typeof playVideo === 'function') playVideo(real, name, code, idx);
      }).catch(function (e) {
        log('解析失败，转内嵌', e && e.message);
        if (window.LVWebBrowse) window.LVWebBrowse.open(playPageUrl(p.site, p.vid, p.n));
      });
      return;
    }
    if (typeof playVideo === 'function') playVideo(url, name, code, idx);
  }
  window.lvPlayEpisode = lvPlayEpisode;

  window.LVWebSites = {
    list: list,
    enabled: enabled,
    add: add,
    remove: remove,
    toggle: toggle,
    search: search,
    isWeb: isWeb,
    siteOfCode: siteOfCode,
    openById: openById,
    detailUrl: detailUrl,
    siteStatus: siteStatus,
    detailResponse: detailResponse,
    resolveEpisode: resolveEpisode,
    isLvWeb: isLvWeb,
    parsePayload: parsePayload,
    playPageUrl: playPageUrl,
    pickM3u8: pickM3u8,
    pickNext: pickNext,
    cleanTitle: cleanTitle,
    decodeEntities: decodeEntities,
    episodeCount: episodeCount,
    lvPlayEpisode: lvPlayEpisode,
    mountSettings: mountSettings
  };

  // 设置面板是动态渲染的（initAPICheckboxes 会重建 #apiCheckboxes），
  // 所以这里做轻量自愈：没挂上就再试，挂上了就什么都不做。
  function tryMount() { try { mountSettings(); } catch (e) {} }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { setTimeout(tryMount, 600); });
  } else {
    setTimeout(tryMount, 600);
  }
  var tries = 0;
  var timer = setInterval(function () {
    tries++;
    if (document.getElementById('lvWebSitesBlock') || tries > 40) { clearInterval(timer); return; }
    tryMount();
  }, 1500);
})();

/* ============================================================
 * 网页源（4.0）
 *
 * 一个站 = 一份「能力描述」：
 *   kind   maccms | ajax | post | rest | browse   —— 搜索怎么打
 *   detail 详情页模板（{id} 占位）—— 点开内嵌浏览器用
 *   cap    search | browse —— 能不能参与搜索聚合
 *
 * 4.0 的变化：
 *   1. 站点清单版本化：新版本只「增补」站点，你删掉的不会复活
 *   2. 搜索按 kind 分派：suggest / ajax-data / POST 表单 / 自建 REST
 *   3. 目录：每个站给出首页最新一批，片库和首页都跟着「你启用的站」变
 *   4. 站名清洗动态化（search_rank 从这里取站名，不再写死 4 个）
 *
 * 兼容 Chromium 74：不用可选链、不用空值合并。
 * ============================================================ */
(function () {
  'use strict';
  if (window.LVWebSites) return;

  var KEY = 'lvWebSitesV1';
  var MIG = 'lvWebSitesSeedV';
  var REMOVED = 'lvWebSitesRemovedV1';
  var STATUS_KEY = 'lvWebSiteStatusV1';
  var CAT_KEY = 'lvWebCatalogLocalV2';
  var SEED_VER = 2;
  var UA = 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36';

  /* 稀饭动漫的自建后端（Supabase 兼容）。key 是站方公开在 JS 里的
     publishable key；站方发版换了就退回「打开站点搜索页」。 */
  var XIFAN_API = 'https://api.xifanacg.com';
  var XIFAN_KEY = 'sb_publishable_OBIVAWACIX6lPXrO98_z24_HcsmalkA';

  var SEED = [
    {
      name: '麦田影院', url: 'https://www.mtyy1.com', kind: 'maccms',
      detail: '/voddetail/{id}.html', cap: 'search', on: true
    },
    {
      name: '77dpw', url: 'https://www.77dpw.vip', kind: 'maccms',
      detail: '/voddetail/{id}.html', cap: 'search', on: true
    },
    {
      name: '4K片库', url: 'https://4k01.pianku.online', kind: 'maccms',
      detail: '/voddetail/{id}.html', cap: 'search', on: true
    },
    {
      name: '风车动漫', url: 'https://www.don-x.com', kind: 'post',
      detail: '/dongman/{id}.html', cap: 'search', on: true
    },
    {
      name: '稀饭动漫', url: 'https://next.xifanacg.com', kind: 'rest',
      detail: '/anime/{id}', cap: 'search', on: true
    },
    {
      name: '橘子动漫', url: 'https://www.mgnacg.com', kind: 'ajax',
      detail: '/media/{id}/', cap: 'search', on: true
    },
    {
      name: 'Omofun 动漫', url: 'https://www.omofuna.com', kind: 'maccms',
      detail: '', cap: 'search', on: true
    },
    {
      name: '红果搬运站', url: 'https://www.hongguoapp.cn', kind: 'maccms',
      detail: '/voddetail/{id}.html', cap: 'search', on: false
    }
  ];

  function log() {
    try { console.log.apply(console, ['[web]'].concat([].slice.call(arguments))); } catch (e) {}
  }
  function invokeFn() {
    try { if (window.__TAURI__ && window.__TAURI__.core && window.__TAURI__.core.invoke) return window.__TAURI__.core.invoke; } catch (e) {}
    try { if (window.__TAURI_INTERNALS__ && window.__TAURI_INTERNALS__.invoke) return window.__TAURI_INTERNALS__.invoke; } catch (e) {}
    return null;
  }
  function normUrl(u) {
    u = String(u || '').trim().replace(/\/+$/, '');
    if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
    return u;
  }

  /* ---------------- 请求 ---------------- */
  function request(url, opt) {
    opt = opt || {};
    var inv = invokeFn();
    var headers = { 'User-Agent': UA, Accept: opt.accept || 'text/html,application/json,*/*' };
    if (opt.headers) for (var k in opt.headers) headers[k] = opt.headers[k];
    if (!inv) return Promise.resolve(null);
    return inv('make_http_request', {
      options: {
        url: url,
        method: opt.method || 'GET',
        headers: headers,
        body: opt.body || null,
        timeout_secs: opt.timeout || 8
      }
    }).then(function (r) {
      if (!r || r.status < 200 || r.status >= 300) throw new Error('status ' + (r && r.status));
      return r.body || '';
    });
  }
  function getJSON(url, opt) {
    return request(url, opt).then(function (b) { return b ? JSON.parse(b) : null; });
  }

  /* ---------------- 清单 ---------------- */
  function defaults() {
    var out = [];
    for (var i = 0; i < SEED.length; i++) out.push(SEED[i]);
    return out;
  }
  function removedList() {
    try { var a = JSON.parse(localStorage.getItem(REMOVED) || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; }
  }
  function dayKey(u) { return normUrl(u); }

  function mergeSeed(cur) {
    var removed = removedList();
    var have = {};
    cur.forEach(function (s) { if (s && s.url) have[dayKey(s.url)] = 1; });
    var added = 0;
    SEED.forEach(function (s) {
      if (have[dayKey(s.url)]) return;
      if (removed.indexOf(dayKey(s.url)) >= 0) return;
      cur.push({
        name: s.name, url: s.url, kind: s.kind, detail: s.detail,
        cap: s.cap, on: !!s.on, added: true
      });
      added++;
    });
    if (added) log('补充推荐站点', added);
    return cur;
  }

  function list() {
    var raw = null;
    try { raw = localStorage.getItem(KEY); } catch (e) {}
    var arr = null;
    if (raw) {
      try { arr = JSON.parse(raw); } catch (e) { arr = null; }
    }
    if (!Array.isArray(arr)) {
      arr = defaults();
      try {
        localStorage.setItem(KEY, JSON.stringify(arr));
        localStorage.setItem(MIG, String(SEED_VER));
      } catch (e) {}
      return arr;
    }
    var ver = 0;
    try { ver = parseInt(localStorage.getItem(MIG) || '0', 10) || 0; } catch (e) {}
    if (ver < SEED_VER) {
      arr = mergeSeed(arr);
      try {
        localStorage.setItem(KEY, JSON.stringify(arr));
        localStorage.setItem(MIG, String(SEED_VER));
      } catch (e) {}
    }
    return arr;
  }
  function save(arr) {
    try { localStorage.setItem(KEY, JSON.stringify(arr || [])); } catch (e) {}
  }
  function enabled() {
    return list().filter(function (s) { return s && s.on && s.url; });
  }
  function names() {
    var out = [];
    list().forEach(function (s) {
      if (s && s.name) out.push(String(s.name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    });
    return out;
  }
  function add(name, url) {
    var arr = list();
    var u = normUrl(url);
    for (var i = 0; i < arr.length; i++) if (normUrl(arr[i].url) === u) return false;
    var site = { name: (name || u.replace(/^https?:\/\//, '')).slice(0, 16), url: u, kind: 'browse', detail: '', cap: 'browse', on: true, added: true };
    arr.push(site);
    save(arr);
    detect(site); /* 异步摸一下它是不是苹果CMS，是就升级成可搜 */
    return true;
  }
  function detect(site) {
    suggest(site, '测试').then(function (arr) {
      if (!arr || !arr.length) return;
      var cur = list();
      for (var i = 0; i < cur.length; i++) {
        if (normUrl(cur[i].url) !== normUrl(site.url)) continue;
        cur[i].kind = 'maccms';
        cur[i].detail = '/voddetail/{id}.html';
        cur[i].cap = 'search';
        save(cur);
        renderSettings();
        if (typeof showToast === 'function') showToast('这个站支持站内搜索，已自动开启', 'success');
        return;
      }
    }).catch(function () {});
  }
  function remove(url) {
    var u = normUrl(url);
    save(list().filter(function (s) { return normUrl(s.url) !== u; }));
    try {
      var r = removedList();
      if (r.indexOf(u) < 0) r.push(u);
      localStorage.setItem(REMOVED, JSON.stringify(r));
    } catch (e) {}
  }
  function toggle(url, on) {
    var u = normUrl(url);
    save(list().map(function (s) {
      if (normUrl(s.url) === u) s.on = !!on;
      return s;
    }));
    try { localStorage.removeItem(CAT_KEY); } catch (e) {}
  }
  function restore() {
    try { localStorage.setItem(REMOVED, '[]'); } catch (e) {}
    var arr = list();
    arr = mergeSeed(arr);
    save(arr);
    try { localStorage.setItem(MIG, String(SEED_VER)); } catch (e) {}
    renderSettings();
  }

  /* ---------------- 搜索：按 kind 分派 ---------------- */
  function withQuery(tpl, q) {
    return String(tpl || '').replace(/\{q\}/g, encodeURIComponent(q));
  }

  function suggest(site, q) {
    var base = normUrl(site.url);
    if (site.kind === 'ajax') {
      return getJSON(base + '/index.php/ajax/data?mid=1&wd=' + encodeURIComponent(q), { timeout: 8 }).then(function (j) {
        var arr = (j && j.list) || [];
        return arr.slice(0, 20).map(function (x) {
          return {
            vod_id: String(x.vod_id || x.id || ''),
            vod_name: String(x.vod_name || x.name || ''),
            vod_pic: /^https?:\/\//i.test(String(x.vod_pic || x.pic || '')) ? String(x.vod_pic || x.pic) : '',
            vod_remarks: String(x.vod_remarks || ''),
            vod_year: String(x.vod_year || ''),
            type_name: String(x.type_name || ''),
            source_code: 'web:' + encodeURIComponent(base),
            source_name: site.name || site.url
          };
        }).filter(function (x) { return x.vod_id && x.vod_name; });
      });
    }
    if (site.kind === 'rest') {
      return restSearch(site, q).catch(function () { return null; }).then(function (arr) {
        if (arr) return arr;
        return [];
      });
    }
    if (site.kind === 'post') {
      return postSearch(site, q);
    }
    /* maccms / browse 默认都试 suggest */
    return getJSON(base + '/index.php/ajax/suggest?mid=1&wd=' + encodeURIComponent(q), { timeout: 8 }).then(function (j) {
      var arr = (j && j.list) || [];
      return arr.slice(0, 20).map(function (x) {
        return {
          vod_id: String(x.id || ''),
          vod_name: String(x.name || ''),
          vod_pic: /^https?:\/\//i.test(String(x.pic || '')) ? String(x.pic) : '',
          vod_remarks: '',
          vod_year: '',
          type_name: '',
          source_code: 'web:' + encodeURIComponent(base),
          source_name: site.name || site.url
        };
      }).filter(function (x) { return x.vod_id && x.vod_name; });
    });
  }

  function restSearch(site, q) {
    var url = XIFAN_API + '/rest/v1/animes?select=id,title,cover_url,release_year,remarks,total_episodes'
      + '&title=ilike.' + encodeURIComponent('*' + q + '*') + '&limit=20';
    return getJSON(url, {
      accept: 'application/json',
      headers: { apikey: XIFAN_KEY, authorization: 'Bearer ' + XIFAN_KEY },
      timeout: 9
    }).then(function (rows) {
      return (rows || []).map(function (x) {
        return {
          vod_id: String(x.id || ''),
          vod_name: String(x.title || ''),
          vod_pic: /^https?:\/\//i.test(String(x.cover_url || '')) ? String(x.cover_url) : '',
          vod_remarks: String(x.remarks || ''),
          vod_year: String(x.release_year || ''),
          type_name: '动漫',
          source_code: 'web:' + encodeURIComponent(normUrl(site.url)),
          source_name: site.name || site.url
        };
      }).filter(function (x) { return x.vod_id && x.vod_name; });
    });
  }

  function parseAnchors(html, re) {
    var out = [];
    var m;
    while ((m = re.exec(html))) {
      var id = m[2], title = m[3];
      if (!id || !title) continue;
      out.push({ id: id, title: title });
    }
    return out;
  }
  var RE_DONG = /<a[^>]+href="([^"]*\/dongman\/(\d+)\.html)"[^>]*title="([^"]*)"[^>]*>/gi;
  var RE_MEDIA = /<a[^>]+href="([^"]*\/media\/(\d+)\/?)"[^>]*title="([^"]*)"[^>]*>/gi;

  function postSearch(site, q) {
    var base = normUrl(site.url);
    return request(base + '/search.php', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Referer: base + '/' },
      body: 'searchword=' + encodeURIComponent(q),
      timeout: 9
    }).then(function (html) {
      var hits = parseAnchors(html, RE_DONG).slice(0, 20);
      return hits.map(function (x) {
        return {
          vod_id: x.id,
          vod_name: x.title.replace(/(在线观看|免费观看|高清完整版)$/g, '').trim(),
          vod_pic: '',
          vod_remarks: '',
          vod_year: '',
          type_name: '',
          source_code: 'web:' + encodeURIComponent(base),
          source_name: site.name || site.url
        };
      }).filter(function (x) { return x.vod_id && x.vod_name; });
    });
  }

  function search(site, q) {
    if (site && site.cap === 'browse') return Promise.resolve([]);
    return suggest(site, q).then(function (arr) {
      mark(site, true);
      return arr;
    }).catch(function (e) {
      mark(site, false);
      log('搜索失败', site.name, e && e.message);
      return [];
    });
  }

  /* ---------------- 详情 / 打开 ---------------- */
  function detailUrl(site, id) {
    var base = normUrl(site && site.url ? site.url : site);
    var tpl = site && site.detail;
    if (!id || !tpl) return base + '/';
    return base + String(tpl).replace(/\{id\}/g, encodeURIComponent(String(id)));
  }
  function openById(siteUrl, vodId, fallbackName) {
    var site = null;
    var target = normUrl(siteUrl);
    list().forEach(function (s) { if (normUrl(s.url) === target) site = s; });
    if (!site) site = { url: target, name: target };
    var url = detailUrl(site, vodId);
    if (window.LVWebBrowse) window.LVWebBrowse.open(url);
    return url;
  }
  function siteOfCode(code) {
    var s = String(code || '');
    if (s.indexOf('web:') !== 0) return '';
    try { return decodeURIComponent(s.slice(4)); } catch (e) { return s.slice(4); }
  }
  function isWeb(code) { return String(code || '').indexOf('web:') === 0; }

  function searchUrl(url, q) {
    var base = normUrl(url);
    var site = null;
    list().forEach(function (s) { if (normUrl(s.url) === base) site = s; });
    if (site && site.kind === 'rest') return base + '/search?q=' + encodeURIComponent(q);
    if (site && site.kind === 'post') return base + '/';
    var path = (site && site.search) ? site.search : '/vodsearch/-------------.html?wd=';
    return base + path + encodeURIComponent(String(q || ''));
  }

  /* ---------------- 目录（片库 / 首页跟着启用的站点走） ---------------- */
  var RE_DETAIL = /<a[^>]+href="([^"]*\/voddetail\/(\d+)\.html)"[^>]*>/gi;
  var RE_MEDIA2 = /<a[^>]+href="([^"]*\/media\/(\d+)\/?)"[^>]*>/gi;

  /* 卡片解析：不要求 title 紧跟在 href 后面（77dpw / 麦田的模板属性顺序不一样），
     title 取不到就退回锚文本；封面取标签后面 400 字内的懒加载地址。 */
  /* 用卡片前面最近的栏目标题判形态：电影 / 电视剧 / 动漫 / 综艺 / 短剧 / 漫剧 */
  function classifyNear(html, idx) {
    var head = html.slice(Math.max(0, idx - 2500), idx);
    var re = /(电影|电视剧|连续剧|动漫|动画|综艺|纪录片|短剧|漫剧)[^<]{0,12}<\/h[1-4]>/gi;
    var m, last = '';
    while ((m = re.exec(head))) last = m[1];
    if (!last) return 'tv';
    if (/电影/.test(last)) return 'movie';
    if (/综艺/.test(last)) return 'variety';
    if (/短剧/.test(last)) return 'short';
    if (/漫剧/.test(last)) return 'manju';
    return 'tv';
  }

  function parseCards(html, re) {
    var out = [], seen = {}, m;
    /* 有的站把整页 HTML 塞在 JS 字符串里（\" 转义），先还原再解析 */
    html = String(html || '')
      .replace(/\\u([0-9a-fA-F]{4})/g, function (m, h) { return String.fromCharCode(parseInt(h, 16)); })
      .replace(/\\"/g, '"').replace(/\\\//g, '/');
    re.lastIndex = 0;
    while ((m = re.exec(html))) {
      var tag = m[0], id = m[2];
      if (!id || seen[id]) continue;
      var tail = html.slice(m.index + tag.length, m.index + tag.length + 420);
      var title = (tag.match(/title="([^"]+)"/) || [])[1] || '';
      if (!title) {
        title = tail.split('</a>')[0].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      }
      title = String(title || '').replace(/(在线观看|免费观看|高清完整版|全集|手机播放)$/g, '').trim();
      if (!title || title.length > 60) continue;
      var img = tail.match(/(?:data-original|data-src|src)="(https?:\/\/[^"]+)"/i);
      seen[id] = 1;
      out.push({
        t: title, c: img ? img[1] : '', y: '', u: '', k: classifyNear(html, m.index),
        id: id, sid: '', s: ''
      });
      if (out.length >= 40) break;
    }
    return out;
  }

  function catalogOf(site) {
    var base = normUrl(site.url);
    if (site.kind === 'post') return Promise.resolve([]); /* 风车首页是文本列表，没有封面，不并进片库 */
    if (site.kind === 'rest') {
      return getJSON(XIFAN_API + '/rest/v1/animes?select=id,title,cover_url,release_year,updated_at&order=updated_at.desc&limit=40', {
        accept: 'application/json',
        headers: { apikey: XIFAN_KEY, authorization: 'Bearer ' + XIFAN_KEY },
        timeout: 9
      }).then(function (rows) {
        return (rows || []).map(function (x) {
          return {
            t: String(x.title || ''), c: /^https?:/i.test(String(x.cover_url || '')) ? String(x.cover_url) : '',
            y: String(x.release_year || ''), u: String(x.updated_at || '').slice(0, 10), k: 'tv',
            id: String(x.id || ''), sid: normUrl(site.url), s: site.name
          };
        }).filter(function (x) { return x.t; });
      });
    }
    return request(base + '/', { timeout: 12 }).then(function (html) {
      var re = site.kind === 'ajax' ? RE_MEDIA2 : RE_DETAIL;
      var items = parseCards(html, re);
      items.forEach(function (x) { x.sid = normUrl(site.url); x.s = site.name; });
      return items;
    });
  }

  function localCatalog() {
    var sites = enabled().filter(function (s) { return s.kind !== 'browse'; });
    var sig = sites.map(function (s) { return normUrl(s.url) + '#' + s.kind; }).join(',');
    var cache = null;
    try { cache = JSON.parse(localStorage.getItem(CAT_KEY) || 'null'); } catch (e) {}
    if (cache && cache.sig === sig && cache.at && Date.now() - cache.at < 6 * 3600 * 1000 && cache.items) {
      return Promise.resolve(cache.items);
    }
    if (!sites.length) return Promise.resolve([]);
    return Promise.all(sites.map(function (s) {
      return catalogOf(s).catch(function () { return []; });
    })).then(function (groups) {
      var items = [];
      groups.forEach(function (g) { items = items.concat(g || []); });
      try { localStorage.setItem(CAT_KEY, JSON.stringify({ at: Date.now(), sig: sig, items: items })); } catch (e) {}
      return items;
    });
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
      dot.title = st === 'ok' ? '可搜索' : (st === 'bad' ? '最近两次没通，搜索时会跳过' : '未测');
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
      '<div class="api-group-title" style="grid-column:1/-1">网页源（没有采集接口，用内嵌浏览器看）</div>'
      + '<div id="lvWebSitesList" style="grid-column:1/-1"></div>'
      + '<div style="grid-column:1/-1;display:flex;gap:6px;margin-top:4px">'
      + '  <input id="lvWebName" placeholder="名字" style="width:30%;background:#111;border:1px solid #333;color:#e5e7eb;border-radius:6px;padding:4px 6px;font-size:12px">'
      + '  <input id="lvWebUrl" placeholder="https://站点" style="flex:1;background:#111;border:1px solid #333;color:#e5e7eb;border-radius:6px;padding:4px 6px;font-size:12px">'
      + '  <button id="lvWebAdd" type="button" style="background:#1b2130;border:1px solid #2d3748;color:#e2e8f0;border-radius:6px;padding:4px 10px;font-size:12px">添加</button>'
      + '</div>'
      + '<div style="grid-column:1/-1;margin-top:2px">'
      + '  <button id="lvWebRestore" type="button" style="background:none;border:0;color:#7b869c;font-size:11px;padding:0">恢复推荐站点</button>'
      + '</div>';
    host.appendChild(box);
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
    box.querySelector('#lvWebRestore').addEventListener('click', function () {
      restore();
      if (typeof showToast === 'function') showToast('推荐站点已补回', 'success');
    });
    renderSettings();
  }

  function renderSettings() {
    var listEl = document.getElementById('lvWebSitesList');
    if (!listEl) return;
    listEl.innerHTML = list().map(function (s) {
      var u = normUrl(s.url);
      var tag = s.cap === 'browse' ? '<span style="font-size:10px;color:#f59e0b;border:1px solid #7c5a17;border-radius:4px;padding:0 3px;margin-left:2px">仅浏览</span>' : '';
      return '<div class="flex items-center justify-between" style="padding:4px 0;border-bottom:1px solid #1d2330">'
        + '<label class="flex items-center" style="gap:6px;cursor:pointer;min-width:0">'
        + '<input type="checkbox" data-web="' + u + '" ' + (s.on ? 'checked' : '') + ' class="form-checkbox h-3 w-3 text-blue-600 bg-[#222] border border-[#333]">'
        + '<span style="font-size:12px;color:#cbd5e1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">' + String(s.name || u).replace(/[<>&]/g, '') + '</span>'
        + tag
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

  window.LVWebSites = {
    list: list,
    enabled: enabled,
    names: names,
    add: add,
    remove: remove,
    toggle: toggle,
    restore: restore,
    search: search,
    isWeb: isWeb,
    siteOfCode: siteOfCode,
    searchUrl: searchUrl,
    openById: openById,
    detailUrl: detailUrl,
    siteStatus: siteStatus,
    localCatalog: localCatalog,
    _catalogOf: catalogOf,
    _suggest: suggest,
    mountSettings: mountSettings
  };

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

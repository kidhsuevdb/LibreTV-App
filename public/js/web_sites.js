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
  var STATUS_KEY = 'lvWebSiteStatusV1';
  var CAT_KEY = 'lvWebCatalogLocalV2';
  /* 4.0.2：网页源全部平权，没有「推荐站 / 自定义」之分：
     首次安装给一份初始清单，之后只认用户自己的增删，永不再合并、不设黑名单。 */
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
      name: '橘子动漫', url: 'https://www.mgnacg.com', kind: 'ajax',
      detail: '/media/{id}/', cap: 'search', on: true
    },
    {
      name: 'Omofun 动漫', url: 'https://www.omofuna.com', kind: 'maccms',
      detail: '', cap: 'search', on: true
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
  function list() {
    var raw = null;
    try { raw = localStorage.getItem(KEY); } catch (e) {}
    var arr = null;
    if (raw) {
      try { arr = JSON.parse(raw); } catch (e) { arr = null; }
    }
    if (!Array.isArray(arr)) {
      arr = defaults();
      save(arr);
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
    var site = { name: (name || u.replace(/^https?:\/\//, '')).slice(0, 16), url: u, kind: 'browse', detail: '', cap: 'browse', on: true };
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
  }
  function toggle(url, on, byUser) {
    var u = normUrl(url);
    if (byUser) {
      try {
        if (window.LVFlags && LVFlags.get('srcState') && window.LVSrcState) LVSrcState.setUser(u, !!on);
      } catch (eS) {}
    }
    save(list().map(function (s) {
      if (normUrl(s.url) === u) s.on = !!on;
      return s;
    }));
    try { localStorage.removeItem(CAT_KEY); } catch (e) {}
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

  /* ---------------- 设置卡片（4.0.1：独立成卡，不再塞进 API 滚动区） ---------------- */
  function hostOf(u) {
    var m = String(u || '').match(/^https?:\/\/([^\/]+)/i);
    return m ? m[1] : String(u || '').replace(/^https?:\/\//i, '');
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }
  function dotOf(site) {
    var st = siteStatus(site.url);
    return st === 'ok' ? 'lv-src-dot ok' : (st === 'bad' ? 'lv-src-dot bad' : 'lv-src-dot');
  }
  function rowHtml(site) {
    var u = normUrl(site.url);
    var badge = site.cap === 'browse' ? '<span class="lv-src-tag" style="color:#fbbf24;border-color:#7c5a17">仅浏览</span>' : '';
    return '<div class="lv-src-row" data-web="' + esc(u) + '">'
      + '<span class="' + dotOf(site) + '"></span>'
      + '<div class="lv-src-main"><div class="lv-src-name">' + esc(site.name || hostOf(u)) + badge + '</div>'
      + '<div class="lv-src-host">' + esc(hostOf(u)) + '</div></div>'
      + '<button class="lv-src-switch ' + (site.on ? 'on' : '') + '" role="switch" aria-checked="' + !!site.on + '" data-wtoggle="' + esc(u) + '" type="button"></button>'
      + '<button class="lv-src-more" type="button" data-wmore="' + esc(u) + '">⋯</button>'
      + '</div>';
  }
  function update(url, patch) {
    var u = normUrl(url);
    var arr = list().map(function (s) {
      if (normUrl(s.url) !== u) return s;
      if (patch && patch.name) s.name = String(patch.name).slice(0, 24);
      if (patch && patch.url && normUrl(patch.url) !== u) {
        s.url = normUrl(patch.url);
        s.kind = 'browse';
        s.cap = 'browse';
        s.detail = '';
        detect(s);
      }
      return s;
    });
    save(arr);
    return true;
  }
  function checkOne(site) {
    return suggest(site, '测试').then(function (arr) {
      if (arr && arr.length) { mark(site, true); return true; }
      return request(normUrl(site.url) + '/', { timeout: 9 }).then(function (html) {
        var ok = !!html && html.length > 400;
        mark(site, ok);
        return ok;
      }).catch(function () { mark(site, false); return false; });
    }).catch(function () { mark(site, false); return false; });
  }
  /* 4.4.0：三段式体检用。返回 {ok, status:'ok'|'unreachable'|'login'}，
     比 checkOne 多一个“需登录”的判定，UI 才能把三类分开。 */
  function probe(site) {
    var u = normUrl(site && site.url);
    if (!u) return Promise.resolve({ ok: false, status: 'unreachable' });
    return suggest(site, '测试').then(function (arr) {
      if (arr && arr.length) {
        mark(site, true);
        return { ok: true, status: 'ok' };
      }
      return request(u + '/', { timeout: 9 }).then(function (html) {
        if (!html || html.length < 400) {
          mark(site, false);
          return { ok: false, status: 'unreachable' };
        }
        var head = String(html).slice(0, 6000);
        if (/请先登录|登录后|登入|sign in|log in|会员专享|VIP/i.test(head)) {
          mark(site, false);
          return { ok: false, status: 'login' };
        }
        mark(site, false);
        return { ok: false, status: 'unreachable' };
      }).catch(function (e) {
        var m = String(e && e.message || '');
        mark(site, false);
        if (/401|403/.test(m)) return { ok: false, status: 'login' };
        return { ok: false, status: 'unreachable' };
      });
    }).catch(function () {
      mark(site, false);
      return { ok: false, status: 'unreachable' };
    });
  }

  /* 4.3.2：返回 Promise，供 check_all 统一调度；silent=true 时不弹 toast */
  function checkAll(silent) {
    var sites = enabled().slice();
    if (!sites.length) {
      if (!silent && typeof showToast === 'function') showToast('没有启用的网页源', 'info');
      return Promise.resolve({ ok: 0, total: 0 });
    }
    return new Promise(function (resolve) {
      var i = 0, ok = 0;
      function step() {
        if (i >= sites.length) {
          renderSettings();
          if (!silent && typeof showToast === 'function') {
            showToast('网页源体检：' + ok + '/' + sites.length + ' 可搜', ok ? 'success' : 'warning');
          }
          resolve({ ok: ok, total: sites.length });
          return;
        }
        var s = sites[i++];
        checkOne(s).then(function (r) {
          if (r) ok++;
          try { if (window.LVSrcHealth) LVSrcHealth.observe(normUrl(s.url), 'web', r ? 'ok' : 'error', 0, '', r ? '' : '站内搜索没回'); } catch (eH) {}
          step();
        });
      }
      if (!silent && typeof showToast === 'function') showToast('正在体检 ' + sites.length + ' 个站…', 'info');
      step();
    });
  }
  function openMenu(btn, site) {
    var old = document.querySelector('.lv-src-menu');
    if (old && old.parentNode) old.parentNode.removeChild(old);
    var m = document.createElement('div');
    m.className = 'lv-src-menu lv-panel';
    m.innerHTML = '<button type="button" data-act="test">测试这个站</button>'
      + '<button type="button" data-act="edit">编辑名称/地址</button>'
      + '<button type="button" data-act="remove" class="danger">删除</button>';
    document.body.appendChild(m);
    var r = btn.getBoundingClientRect();
    m.style.top = (r.bottom + window.scrollY + 4) + 'px';
    m.style.left = Math.max(8, Math.min(r.right - 132, window.innerWidth - 140)) + 'px';
    function away(e) { if (!m.contains(e.target) && e.target !== btn) cleanup(); }
    function cleanup() { if (m.parentNode) m.parentNode.removeChild(m); document.removeEventListener('click', away, true); }
    setTimeout(function () { document.addEventListener('click', away, true); }, 0);
    m.querySelectorAll('button').forEach(function (b) {
      b.addEventListener('click', function () {
        var act = b.getAttribute('data-act');
        cleanup();
        if (act === 'test') {
          if (typeof showToast === 'function') showToast('正在测试 ' + site.name + '…', 'info');
          checkOne(site).then(function (ok) {
            renderSettings();
            if (typeof showToast === 'function') showToast(ok ? '能搜到' : '没通：可能被墙或站内搜索变了', ok ? 'success' : 'warning');
          });
        }
        if (act === 'edit') editSite(site);
        if (act === 'remove') askRemove(site);
      });
    });
  }
  function editSite(site) {
    var ui = window.LVSrcUI;
    if (!ui) return;
    ui.sheet('编辑网页源', '<div class="lv-src-form" style="margin-top:0">'
      + '<input id="lvWebEdName" placeholder="名称" value="' + esc(site.name || '') + '">'
      + '<input id="lvWebEdUrl" placeholder="https://站点" value="' + esc(normUrl(site.url)) + '">'
      + '<div class="row"><button class="lv-src-btn" data-no>取消</button><button class="lv-src-btn pri" data-yes>保存</button></div>'
      + '</div>', function (m) {
      m.querySelector('[data-no]').addEventListener('click', ui.closeSheet);
      m.querySelector('[data-yes]').addEventListener('click', function () {
        var nm = m.querySelector('#lvWebEdName').value.trim();
        var u = m.querySelector('#lvWebEdUrl').value.trim();
        if (!/^https?:\/\/.+/i.test(u)) { if (typeof showToast === 'function') showToast('地址要 http(s) 开头', 'warning'); return; }
        update(site.url, { name: nm, url: u });
        ui.closeSheet();
        renderSettings();
        if (typeof showToast === 'function') showToast('已保存，正在测试…', 'info');
        var cur = null;
        list().forEach(function (x) { if (normUrl(x.url) === normUrl(u)) cur = x; });
        if (cur) checkOne(cur).then(function () { renderSettings(); });
      });
    });
  }
  function askRemove(site) {
    var ui = window.LVSrcUI;
    if (!ui) { remove(site.url); renderSettings(); return; }
    ui.sheet('删除网页源', '<div class="lv-src-confirm">「' + esc(site.name || hostOf(site.url)) + '」会从列表和搜索里删掉，'
      + '新版本也不会再自动加回来。需要时重新添加即可。</div>'
      + '<div class="lv-src-btnrow"><button class="lv-src-btn" data-no>取消</button>'
      + '<button class="lv-src-btn pri" data-yes>删除</button></div>', function (m) {
      m.querySelector('[data-no]').addEventListener('click', ui.closeSheet);
      m.querySelector('[data-yes]').addEventListener('click', function () {
        remove(site.url);
        ui.closeSheet();
        renderSettings();
        if (typeof showToast === 'function') showToast('已删除 ' + (site.name || hostOf(site.url)), 'info');
      });
    });
  }
  function addFlow() {
    var ui = window.LVSrcUI;
    if (!ui) return;
    ui.sheet('添加网页源', '<div class="lv-src-form" style="margin-top:0">'
      + '<input id="lvWebAddName" placeholder="名称（可留空）">'
      + '<input id="lvWebAddUrl" placeholder="https://站点">'
      + '<div class="lv-src-confirm" style="font-size:11px;color:#7b869c">先确认站点打得开，再看它有没有站内搜索；没有就只能浏览。</div>'
      + '<div class="row"><button class="lv-src-btn" data-no>取消</button><button class="lv-src-btn pri" data-yes>测试并添加</button></div>'
      + '</div>', function (m) {
      m.querySelector('[data-no]').addEventListener('click', ui.closeSheet);
      m.querySelector('[data-yes]').addEventListener('click', function () {
        var nm = m.querySelector('#lvWebAddName').value.trim();
        var u = m.querySelector('#lvWebAddUrl').value.trim();
        if (!/^https?:\/\/.+/i.test(u)) { if (typeof showToast === 'function') showToast('地址要 http(s) 开头', 'warning'); return; }
        var btn = m.querySelector('[data-yes]');
        btn.disabled = true; btn.textContent = '测试中…';
        var base = normUrl(u);
        request(base + '/', { timeout: 10 }).then(function (html) {
          if (!html || html.length < 400) throw new Error('页面打不开');
          if (!add(nm, base)) { ui.closeSheet(); renderSettings(); if (typeof showToast === 'function') showToast('这个站已经在列表里了', 'info'); return; }
          ui.closeSheet();
          renderSettings();
          if (typeof showToast === 'function') showToast('已添加，正在检测站内搜索…', 'success');
        }).catch(function (e) {
          btn.disabled = false; btn.textContent = '测试并添加';
          if (typeof showToast === 'function') showToast('没打开：' + (e && e.message || '超时') + '，没有加入', 'warning');
        });
      });
    });
  }

  function renderSettings() {
    if (window.LVSrcUI && LVSrcUI.ensureCss) { try { LVSrcUI.ensureCss(); } catch (e) {} }
    var card = document.getElementById('srcWebCard');
    if (!card) return;
    var arr = list();
    var on = arr.filter(function (s) { return s && s.on; });
    var off = arr.filter(function (s) { return s && !s.on; });
    card.innerHTML = ''
      + '<div class="lv-src-head"><div class="lv-src-title">网页源'
      + '<small>站内搜索 + 内嵌浏览器；不占采集接口</small></div>'
      + '</div>'
      + '<div class="lv-src-meta">已启用 <b style="color:#ec4899">' + on.length + '</b> · 共 ' + arr.length + ' 个</div>'
      + '<div class="lv-src-list">' + (on.length ? on.map(rowHtml).join('') : '<div class="lv-src-meta">还没有启用的网页源</div>') + '</div>'
      + (off.length ? '<div class="lv-src-fold" id="srcWebOff"><span>已停用 ' + off.length + ' 个</span><span style="float:right">▸</span></div>'
        + '<div class="lv-src-offlist hidden" id="srcWebOffList">' + off.map(rowHtml).join('') + '</div>' : '')
      + '<button class="lv-src-add" id="lvWebAdd" type="button">＋ 添加网页源</button>';

    card.querySelectorAll('[data-wtoggle]').forEach(function (b) {
      b.addEventListener('click', function () {
        var u = b.getAttribute('data-wtoggle');
        var s = null;
        list().forEach(function (x) { if (normUrl(x.url) === u) s = x; });
        if (!s) return;
        toggle(s.url, !s.on, true);
        renderSettings();
      });
    });
    card.querySelectorAll('[data-wmore]').forEach(function (b) {
      b.addEventListener('click', function (e) {
        e.stopPropagation();
        var u = b.getAttribute('data-wmore');
        var s = null;
        list().forEach(function (x) { if (normUrl(x.url) === u) s = x; });
        if (s) openMenu(b, s);
      });
    });
    var offEl = document.getElementById('srcWebOff');
    if (offEl) {
      offEl.addEventListener('click', function () {
        var listEl = document.getElementById('srcWebOffList');
        if (!listEl) return;
        listEl.classList.toggle('hidden');
        offEl.querySelector('span:last-child').textContent = listEl.classList.contains('hidden') ? '▸' : '▾';
      });
    }
    var addBtn = document.getElementById('lvWebAdd');
    if (addBtn) addBtn.addEventListener('click', addFlow);
    paintStatus();
  }

  /* 4.0.7：风车/稀饭全是广告，从种子和已有用户的列表里一次性清掉。
     只按域名匹配，不动用户自己加的站；清过一次就记标记，之后用户再加也不删。 */
  var CLEAN_KEY = 'lvWebSitesCleanV1';
  var CLEAN_HOSTS = ['don-x.com', 'xifanacg.com'];
  function cleanupOnce() {
    try {
      if (localStorage.getItem(CLEAN_KEY) === '1') return;
      var arr = list();
      var kept = arr.filter(function (s) {
        var u = String((s && s.url) || '').toLowerCase();
        for (var i = 0; i < CLEAN_HOSTS.length; i++) {
          if (u.indexOf(CLEAN_HOSTS[i]) >= 0) return false;
        }
        return true;
      });
      if (kept.length !== arr.length) {
        save(kept);
        log('已移除风车/稀饭网页源', arr.length - kept.length, '个');
      }
      localStorage.setItem(CLEAN_KEY, '1');
    } catch (e) {}
  }
  cleanupOnce();

  window.LVWebSites = {
    list: list,
    enabled: enabled,
    names: names,
    add: add,
    remove: remove,
    toggle: toggle,
    update: update,
    search: search,
    checkAll: checkAll,
    checkOne: checkOne,
    probe: probe,
    isWeb: isWeb,
    siteOfCode: siteOfCode,
    searchUrl: searchUrl,
    openById: openById,
    detailUrl: detailUrl,
    siteStatus: siteStatus,
    checkAll: checkAll,
    localCatalog: localCatalog,
    renderSettings: renderSettings,
    _catalogOf: catalogOf,
    _suggest: suggest,
    mountSettings: renderSettings
  };
})();

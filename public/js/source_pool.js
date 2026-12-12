/* ============================================================
 * 4.0.1 · 源池（采集源）
 *
 * 解决的问题：
 *   1. 源清单以前散在 config.js / remote sources.json / app_init 三处，
 *      新装用户会被覆盖成 6 个旧源，老用户会出现「内置 + 自定义」两份同名源。
 *   2. 设置页只能勾选，不能判断「这个源现在还能不能用」。
 *
 * 现在只有一份源表：
 *   API_SITES（config.js） + 这里的补充候选 = 源池
 *   selectedAPIs = 正在用的源；lvSrcKnown = 曾经通过/启用过的源
 *   「更新源」深度测一遍（搜索 → m3u8 → 首分片），通过的自动收录并勾选。
 *
 * 兼容 Chromium 74：不用可选链、不用空值合并。
 * ============================================================ */
(function () {
  'use strict';
  if (window.LVSourcePool) return;

  var K_SEL = 'selectedAPIs';
  var K_CUSTOM = 'customAPIs';
  var K_KNOWN = 'lvSrcKnownV1';
  var K_OVR = 'lvSrcOverridesV1';
  var K_AT = 'lvSrcTestedAtV1';
  var K_REV = 'lvSrcPoolRev';
  var REV = '4.0.1';

  /* 池子里的补充候选（不在 config.js 里的备用域名）。
     死了也留着：换网络/换域名时「更新源」还能再测出来。 */
  var EXTRA = [
    { id: 'ffzy1', name: '非凡备用', api: 'https://ffzy1.tv' },
    { id: 'wujinme', name: '无尽备用', api: 'https://api.wujinapi.me' },
    { id: 'lziapi', name: '量子备用', api: 'https://cj.lziapi.com' }
  ];

  /* 首装默认：本机网络实测通过的 8 个（2026-12-12） */
  var DEFAULT_IDS = ['zy360', 'mdzy', 'baidu', 'ffzy', 'hongniu', 'guangsu', 'huya', 'dyttcj'];

  /* 首启清理：这批是 2026-12-12 实测「结构性坏 / 被墙」的，先摘出勾选，
     留成「已停用」。之后以「更新源」的实测结果为准，不再写死。 */
  var DEAD_HINT = ['dyttzy', 'ruyi', 'bfzy', 'tyyszy', 'xiaomaomi', 'heimuer', 'wolong',
    'hwba', 'jisu', 'dbzy', 'mozhua', 'zuid', 'yinghua', 'wujin', 'wwzy', 'ikun',
    'lzizy', 'iqiyi'];

  var UA = 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36';

  function log() {
    try { console.log.apply(console, ['[pool]'].concat([].slice.call(arguments))); } catch (e) {}
  }
  function readJSON(k, dft) {
    try {
      var v = JSON.parse(localStorage.getItem(k) || 'null');
      return v === null ? dft : v;
    } catch (e) { return dft; }
  }
  function writeJSON(k, v) {
    try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {}
  }
  function invokeFn() {
    try { if (window.__TAURI__ && window.__TAURI__.core && window.__TAURI__.core.invoke) return window.__TAURI__.core.invoke; } catch (e) {}
    try { if (window.__TAURI_INTERNALS__ && window.__TAURI_INTERNALS__.invoke) return window.__TAURI_INTERNALS__.invoke; } catch (e) {}
    return null;
  }

  /* ---------------- 选址 & 覆盖 ---------------- */
  function ensureSites() {
    var sites = (typeof API_SITES !== 'undefined') ? API_SITES : null;
    if (!sites) return;
    for (var i = 0; i < EXTRA.length; i++) {
      var s = EXTRA[i];
      if (!sites[s.id]) sites[s.id] = { api: s.api, name: s.name };
    }
    var ovr = readJSON(K_OVR, {});
    Object.keys(ovr).forEach(function (id) {
      if (sites[id] && ovr[id]) sites[id].api = String(ovr[id]).replace(/\/+$/, '');
    });
  }

  function setOverride(id, url) {
    var ovr = readJSON(K_OVR, {});
    var sites = (typeof API_SITES !== 'undefined') ? API_SITES : {};
    if (!sites[id]) return false;
    if (!/^https?:\/\//i.test(String(url || ''))) return false;
    var clean = String(url).trim().replace(/\/+$/, '');
    ovr[id] = clean;
    writeJSON(K_OVR, ovr);
    sites[id].api = clean;
    if (sites[id].detail) sites[id].detail = clean;
    return true;
  }
  function overrideOf(id) {
    return readJSON(K_OVR, {})[id] || '';
  }

  function allIds() {
    var sites = (typeof API_SITES !== 'undefined') ? API_SITES : {};
    return Object.keys(sites).filter(function (id) {
      var s = sites[id];
      if (!s || !s.api) return false;
      if (s.adult) return false;
      if (id === 'testSource') return false;
      return true;
    });
  }
  function siteOf(id) {
    var sites = (typeof API_SITES !== 'undefined') ? API_SITES : {};
    return sites[id] || null;
  }
  function nameOf(id) {
    var s = siteOf(id);
    return s && s.name ? s.name : id;
  }

  /* ---------------- 选中/曾用 ---------------- */
  function selected() {
    var a = readJSON(K_SEL, null);
    if (!Array.isArray(a)) return null;
    return a;
  }
  function known() {
    var a = readJSON(K_KNOWN, null);
    return Array.isArray(a) ? a : [];
  }
  function markKnown(ids) {
    var k = known();
    ids.forEach(function (id) { if (id && k.indexOf(id) < 0) k.push(id); });
    writeJSON(K_KNOWN, k);
  }
  function unique(a) {
    var out = [], seen = {};
    a.forEach(function (x) { if (x && !seen[x]) { seen[x] = 1; out.push(x); } });
    return out;
  }
  function urlToBuiltinId(url) {
    var sites = (typeof API_SITES !== 'undefined') ? API_SITES : {};
    var u = String(url || '').replace(/\/+$/, '').toLowerCase();
    if (!u) return '';
    var hit = '';
    Object.keys(sites).forEach(function (id) {
      var api = String(sites[id].api || '').replace(/\/+$/, '').toLowerCase();
      if (api && api === u) hit = id;
    });
    return hit;
  }

  /* 4.0.1 迁移：把 remote sources.json 塞进来的重复自定义源并回内置 id，
     并初始化 lvSrcKnown。只在 REV 变化时跑一次。 */
  function migrate() {
    var sites = (typeof API_SITES !== 'undefined') ? API_SITES : null;
    if (!sites) return;
    if (localStorage.getItem(K_REV) === REV) return;

    var customs = readJSON(K_CUSTOM, []);
    if (!Array.isArray(customs)) customs = [];
    var newCustoms = [];
    var oldToNew = {};
    var oldToBuiltin = {};
    customs.forEach(function (c, i) {
      var id = urlToBuiltinId(c && (c.url || c.api));
      if (id) { oldToBuiltin[i] = id; return; }
      oldToNew[i] = newCustoms.length;
      newCustoms.push(c);
    });
    if (newCustoms.length !== customs.length) {
      customs = newCustoms;
      writeJSON(K_CUSTOM, customs);
      log('已合并重复的自定义源');
    }

    var sel = selected();
    if (!Array.isArray(sel)) {
      sel = DEFAULT_IDS.slice();
    } else {
      sel = sel.map(function (id) {
        var m = /^custom_(\d+)$/.exec(id);
        if (!m) return id;
        var oi = parseInt(m[1], 10);
        if (oldToBuiltin[oi]) return oldToBuiltin[oi];
        if (oldToNew[oi] !== undefined) return 'custom_' + oldToNew[oi];
        return '';
      }).filter(function (id) {
        if (!id) return false;
        if (/^custom_\d+$/.test(id)) {
          return !!customs[parseInt(id.slice(7), 10)];
        }
        return !!sites[id];
      });
      sel = unique(sel);
    }
    sel = sel.filter(function (id) { return DEAD_HINT.indexOf(id) < 0; });
    if (!sel.length) sel = DEFAULT_IDS.slice();
    writeJSON(K_SEL, sel);
    markKnown(sel.filter(function (id) { return id.indexOf('custom_') !== 0; }));
    localStorage.setItem(K_REV, REV);
    log('迁移完成：选中', sel.length, '个');
  }

  /* ---------------- 深度测试 ---------------- */
  function httpText(url, ms, opt) {
    opt = opt || {};
    var inv = invokeFn();
    if (inv) {
      return inv('make_http_request', {
        options: {
          url: url,
          method: 'GET',
          headers: opt.range
            ? { 'User-Agent': UA, 'Accept': opt.accept || '*/*', 'Range': opt.range }
            : { 'User-Agent': UA, 'Accept': opt.accept || '*/*' },
          timeout_secs: Math.max(3, Math.round((ms || 8000) / 1000))
        }
      }).then(function (r) {
        if (!r || r.status < 200 || r.status >= 400) throw new Error('HTTP ' + (r && r.status));
        return { status: r.status, body: r.body || '' };
      });
    }
    var ctl = new AbortController();
    var t = setTimeout(function () { ctl.abort(); }, ms || 8000);
    return fetch(url, { signal: ctl.signal, headers: { 'User-Agent': UA } })
      .then(function (r) {
        clearTimeout(t);
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.text().then(function (b) { return { status: r.status, body: b }; });
      });
  }

  function firstLine(txt) {
    var ls = String(txt || '').split('\n');
    for (var i = 0; i < ls.length; i++) {
      var s = ls[i].trim();
      if (s && s.charAt(0) !== '#') return s;
    }
    return '';
  }
  function m3u8Variant(txt) {
    var ls = String(txt || '').split('\n');
    for (var i = 0; i < ls.length; i++) {
      if (ls[i].indexOf('#EXT-X-STREAM-INF') === 0) {
        for (var j = i + 1; j < ls.length; j++) {
          var s = ls[j].trim();
          if (s && s.charAt(0) !== '#') return s;
        }
      }
    }
    return '';
  }

  function deepTest(id, cb) {
    var site = siteOf(id);
    var out = { id: id, ok: false, ms: 0, reason: '', step: '' };
    if (!site || !site.api) { out.reason = '没有地址'; return Promise.resolve(out); }
    var base = String(site.api).replace(/\/+$/, '');
    var t0 = Date.now();
    var qs = ['庆余年', '流浪地球'];

    function tryQuery(i) {
      if (i >= qs.length) { out.reason = out.reason || '搜索无结果'; return Promise.resolve(out); }
      out.step = '搜索';
      return httpText(base + '/api.php/provide/vod/?ac=videolist&wd=' + encodeURIComponent(qs[i]) + '&pg=1', 9000, { accept: 'application/json' })
        .then(function (r) {
          var j = null;
          try { j = JSON.parse(r.body); } catch (e) {}
          if (!j) { out.reason = '返回不是 JSON'; return out; }
          var list = Array.isArray(j.list) ? j.list : [];
          if (!list.length) return tryQuery(i + 1);
          var item = null;
          for (var k = 0; k < list.length; k++) {
            if (/\.m3u8/i.test(String(list[k].vod_play_url || ''))) { item = list[k]; break; }
          }
          if (!item) { out.reason = '有结果但没有 m3u8'; return out; }
          var urls = String(item.vod_play_url || '').split('#').map(function (s) { return s.split('$')[1]; })
            .filter(function (u) { return u && /^https?:\/\//i.test(u) && /\.m3u8/i.test(u); });
          if (!urls.length) { out.reason = '播放地址为空'; return out; }
          out.step = '取播放列表';
          return checkM3u8(urls[0]);
        })
        .catch(function (e) {
          out.reason = e && e.name === 'AbortError' ? '超时' : String(e && e.message || e).slice(0, 24);
          return out;
        });
    }

    function checkM3u8(u) {
      return httpText(u, 9000, { accept: '*/*' })
        .then(function (r) {
          if (r.body.indexOf('#EXTM3U') < 0) { out.reason = 'm3u8 无效'; return out; }
          var seg = firstLine(r.body);
          if (m3u8Variant(r.body)) {
            var vu = new URL(m3u8Variant(r.body), u).href;
            return httpText(vu, 9000, { accept: '*/*' }).then(function (v) {
              if (v.body.indexOf('#EXTM3U') < 0) { out.reason = '子列表无效'; return out; }
              return checkSeg(new URL(firstLine(v.body), vu).href);
            });
          }
          return checkSeg(new URL(seg, u).href);
        })
        .catch(function (e) {
          out.reason = e && e.name === 'AbortError' ? '超时' : ('播放失败 ' + String(e && e.message || e).slice(0, 16));
          return out;
        });
    }

    function checkSeg(su) {
      out.step = '拉分片';
      return httpText(su, 9000, { accept: '*/*', range: 'bytes=0-2047' })
        .then(function (r) {
          if (r.status !== 200 && r.status !== 206) { out.reason = '分片 ' + r.status; return out; }
          out.ok = true;
          out.ms = Date.now() - t0;
          return out;
        })
        .catch(function (e) {
          out.reason = e && e.name === 'AbortError' ? '分片超时' : ('分片失败 ' + String(e && e.message || e).slice(0, 16));
          return out;
        });
    }

    return tryQuery(0);
  }

  /* 全池并行深度测。onTick(done, total, id, result) 用于进度条。 */
  function testAll(onTick, maxConcurrent) {
    var ids = allIds();
    var total = ids.length, done = 0, i = 0, out = [];
    var conc = Math.min(maxConcurrent || 6, total);
    var cancelled = false;
    return new Promise(function (resolve) {
      function next() {
        if (cancelled || i >= total) {
          if (done >= total) resolve({ results: out, cancelled: cancelled });
          return;
        }
        var id = ids[i++];
        deepTest(id).then(function (r) {
          done++; out.push(r);
          if (onTick) { try { onTick(done, total, id, r); } catch (e) {} }
          next();
        });
      }
      for (var c = 0; c < conc; c++) next();
      window.LVSourcePool._cancel = function () { cancelled = true; if (done < total) resolve({ results: out, cancelled: true }); };
    });
  }

  /* 结果落地：通过的收录 + 勾选；手动加的自定义源原样保留 */
  function applyResults(results) {
    var usable = results.filter(function (r) { return r.ok; }).map(function (r) { return r.id; });
    if (usable.length < 3) return { ok: false, usable: usable, reason: '通过的源太少，判定为网络异常，未改动' };
    var sel = selected() || [];
    var customs = sel.filter(function (id) { return /^custom_\d+$/.test(id); });
    var next = unique(usable.concat(customs));
    writeJSON(K_SEL, next);
    markKnown(usable);
    writeJSON(K_AT, Date.now());
    return { ok: true, usable: usable, total: next.length };
  }

  function defaultSelected() { return DEFAULT_IDS.slice(); }
  function lastTestAt() { return parseInt(localStorage.getItem(K_AT) || '0', 10) || 0; }

  window.LVSourcePool = {
    REV: REV,
    DEFAULT_IDS: DEFAULT_IDS,
    ensureSites: ensureSites,
    migrate: migrate,
    allIds: allIds,
    siteOf: siteOf,
    nameOf: nameOf,
    selected: selected,
    known: known,
    markKnown: markKnown,
    setOverride: setOverride,
    overrideOf: overrideOf,
    urlToBuiltinId: urlToBuiltinId,
    deepTest: deepTest,
    testAll: testAll,
    applyResults: applyResults,
    defaultSelected: defaultSelected,
    lastTestAt: lastTestAt
  };

  /* 脚本一加载就把池子并进 API_SITES，并跑一次迁移。
     必须在 app_globals.js 读 selectedAPIs 之前完成。 */
  try { ensureSites(); } catch (e) { log('ensureSites fail', e); }
  try { migrate(); } catch (e) { log('migrate fail', e); }
})();

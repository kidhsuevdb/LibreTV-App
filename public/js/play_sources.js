/* ============================================================
 * LibreTV 3.1 · 多源探测（测速版）
 * - 每个源测两件事：首开耗时（m3u8 + 首字节）与实测速度（拉 512KB 首片）
 * - 结果缓存 10 分钟；源健康度记本地，连续 3 次失败降权 6 小时
 * - 不直接改播放器，供 player_failover.js / 换源面板调用
 * ============================================================ */
(function () {
  'use strict';

  if (window.LVPlay) return;
  var CACHE_PREFIX = 'lvplay:v4:';
  var HEALTH_KEY = 'lvSrcHealth';
  var CACHE_TTL = 10 * 60 * 1000;
  var FAIL_DEMOTE = 3;              // 连续失败几次降权
  var DEMOTE_MS = 6 * 3600 * 1000;  // 降权时长
  var SPEED_BYTES = 96 * 1024;      // 单次取样 96KB：3 片共 288KB，仍能取谷值
  var PROBE_SEGS = 3;               // 连测 3 片，取谷值
  var SEG_TIMEOUT = 6000;

  function log() {
    try {
      console.log.apply(console, ['[lvplay]'].concat([].slice.call(arguments)));
    } catch (e) {}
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

  /* ---------------- HTTP ---------------- */
  /**
   * http(url, {ms, headers, maxBytes, discardBody}) →
   *   {status, body, headers, ms, bytes, ttfb, elapsed}
   * maxBytes 会在读满后断开；discardBody 只回计数，避免二进制过桥。
   */
  function http(url, opts) {
    opts = opts || {};
    var ms = opts.ms || 6000;
    var t0 = Date.now();
    var inv = invokeFn();
    var headers = opts.headers || {};
    if (inv) {
      var payload = {
        url: url,
        method: 'GET',
        headers: headers,
        timeout_secs: Math.max(3, Math.round(ms / 1000))
      };
      if (opts.maxBytes) payload.max_bytes = opts.maxBytes;
      if (opts.discardBody) payload.discard_body = true;
      return inv('make_http_request', { options: payload }).then(function (r) {
        return {
          status: r && typeof r.status === 'number' ? r.status : 0,
          body: r && typeof r.body === 'string' ? r.body : '',
          headers: (r && r.headers) || {},
          ms: Date.now() - t0,
          bytes: (r && r.bytes_read) || 0,
          ttfb: (r && r.ttfb_ms) || 0,
          elapsed: (r && r.elapsed_ms) || (Date.now() - t0)
        };
      }).catch(function () {
        return fetchHttp(url, headers, ms, t0, opts.maxBytes, !!opts.discardBody);
      });
    }
    return fetchHttp(url, headers, ms, t0, opts.maxBytes, !!opts.discardBody);
  }

  function fetchHttp(url, headers, ms, t0, maxBytes, discard) {
    var ctl = new AbortController();
    var timer = setTimeout(function () { ctl.abort(); }, ms);
    function done(res) { clearTimeout(timer); return res; }
    if (!maxBytes && !discard) {
      return fetch(url, { headers: headers, signal: ctl.signal, cache: 'no-store' })
        .then(function (r) {
          return r.text().then(function (txt) {
            var h = {};
            try { r.headers.forEach(function (v, k) { h[k] = v; }); } catch (e) {}
            return done({ status: r.status, body: txt, headers: h, ms: Date.now() - t0, bytes: txt.length, ttfb: 0, elapsed: Date.now() - t0 });
          });
        })
        .catch(function () { return done({ status: 0, body: '', headers: {}, ms: Date.now() - t0, bytes: 0, ttfb: 0, elapsed: Date.now() - t0 }); });
    }
    return fetch(url, { headers: headers, signal: ctl.signal, cache: 'no-store' }).then(function (r) {
      var h = {};
      try { r.headers.forEach(function (v, k) { h[k] = v; }); } catch (e) {}
      if (!r.body || !r.body.getReader) {
        return r.text().then(function (txt) {
          return done({ status: r.status, body: txt, headers: h, ms: Date.now() - t0, bytes: txt.length, ttfb: 0, elapsed: Date.now() - t0 });
        });
      }
      var reader = r.body.getReader();
      var bytes = 0, ttfb = 0, body = '';
      var limit = maxBytes || SPEED_BYTES;
      function pump() {
        return reader.read().then(function (res) {
          if (res.done) return done({ status: r.status, body: body, headers: h, ms: Date.now() - t0, bytes: bytes, ttfb: ttfb, elapsed: Date.now() - t0 });
          var chunk = res.value;
          if (!ttfb && chunk && chunk.length) ttfb = Date.now() - t0;
          if (chunk) {
            bytes += chunk.length;
            if (!discard && body.length < 8192 && chunk.length) {
              try { body += new TextDecoder().decode(chunk.slice(0, 8192)); } catch (e) {}
            }
          }
          if (bytes >= limit) {
            try { reader.cancel(); } catch (e) {}
            return done({ status: r.status, body: body, headers: h, ms: Date.now() - t0, bytes: bytes, ttfb: ttfb, elapsed: Date.now() - t0 });
          }
          return pump();
        });
      }
      return pump();
    }).catch(function () {
      return done({ status: 0, body: '', headers: {}, ms: Date.now() - t0, bytes: 0, ttfb: 0, elapsed: Date.now() - t0 });
    });
  }

  /* 短剧源池：片来自这些源时，换源候选把同池一起带上（同一条管线，不分叉） */
  var SHORT_KEYS = ['mdzy', 'hongniu', 'jyzy', 'guangsu', 'huya', 'hhzy', 'subo', 'iqiyi', 'wujin', 'zuid', 'baidu', 'zy360'];
  function curSourceId() {
    try { return new URLSearchParams(location.search).get('source_code') || ''; } catch (e) { return ''; }
  }

  /* ---------------- 源列表 ---------------- */
  function sources() {
    var out = [];
    try {
      var sel = JSON.parse(localStorage.getItem('selectedAPIs') || '[]');
      var custom = JSON.parse(localStorage.getItem('customAPIs') || '[]');
      var sites = typeof API_SITES !== 'undefined' && API_SITES ? API_SITES : {};
      (sel || []).forEach(function (id) {
        var sid = String(id);
        if (sid.indexOf('custom_') === 0) {
          var c = custom[parseInt(sid.slice(7), 10)];
          if (c && c.url) out.push({ id: sid, name: c.name || '自定义源', base: c.url });
        } else if (sites[sid] && sites[sid].api) {
          out.push({ id: sid, name: sites[sid].name || sid, base: sites[sid].api });
        }
      });
      // 短片库的片子来自短剧源池：把同池的源补进候选，走同一套搜索/测速/排序
      var curId = curSourceId();
      if (SHORT_KEYS.indexOf(curId) >= 0) {
        var have = {};
        out.forEach(function (x) { have[x.id] = 1; });
        SHORT_KEYS.forEach(function (k) {
          if (have[k]) return;
          var st = sites[k];
          if (st && st.api) {
            out.push({ id: k, name: st.name || k, base: st.api });
            have[k] = 1;
          }
        });
      }
    } catch (e) {}
    return out;
  }

  /* ---------------- 解析 ---------------- */
  function norm(s) {
    return String(s || '').replace(/[\s\-_:：·,，.。!！?？()（）\[\]【】]/g, '').toLowerCase();
  }
  /** vod_play_url → [{i, name, eps:[url]}]，只保留 http(s) 集数 */
  function parseGroups(raw) {
    var groups = [];
    String(raw || '').split('$$$').forEach(function (g, gi) {
      var items = String(g || '').split('#');
      var eps = [];
      var label = '线路' + (gi + 1);
      items.forEach(function (item, ii) {
        var parts = String(item || '').split('$');
        var u = (parts.length > 1 ? parts[1] : parts[0] || '').trim();
        if (!/^https?:\/\//i.test(u)) return;
        if (ii === 0 && parts.length > 1 && parts[0]) label = String(parts[0]).replace(/^第|集$/g, '') || label;
        eps.push(u);
      });
      if (eps.length) groups.push({ i: gi, name: label, eps: eps });
    });
    return groups;
  }
  /** 集数最多、且命中 m3u8 的线路 */
  function bestGroup(groups) {
    var best = null;
    (groups || []).forEach(function (g) {
      var m3u8 = g.eps.filter(function (u) {
        return /\.m3u8(\?|$)/i.test(u);
      });
      var score = m3u8.length * 1000 + g.eps.length;
      if (!best || score > best.score) best = { g: g, score: score, m3u8: m3u8.length };
    });
    return best ? best.g : null;
  }

  /* ============================================================
   * 分享页/播放页 → 真实 m3u8
   * ============================================================ */
  var RESOLVE_TTL = 5 * 60 * 1000;
  function resolveCacheGet(u) {
    try {
      var c = JSON.parse(sessionStorage.getItem('lvres:' + u) || 'null');
      if (c && c.at && Date.now() - c.at < RESOLVE_TTL && c.u) return c.u;
    } catch (e) {}
    return null;
  }
  function resolveCacheSet(u, real) {
    try {
      sessionStorage.setItem('lvres:' + u, JSON.stringify({ at: Date.now(), u: real }));
    } catch (e) {}
  }
  function extractM3u8(html, pageUrl) {
    var txt = String(html || '').replace(/\\\//g, '/').replace(/&amp;/g, '&');
    var cands = [];
    var re1 = /(?:url|main|src|source|file|play_url|video|m3u8)\s*[:=]\s*["']([^"']{5,600}?\.m3u8[^"']*)["']/gi;
    var m;
    while (m = re1.exec(txt)) cands.push(m[1]);
    if (!cands.length) {
      var re2 = /(?:https?:)?\/\/[^"'\s<>\\]+?\.m3u8[^"'\s<>\\]*/gi;
      while (m = re2.exec(txt)) cands.push(m[0]);
    }
    for (var i = 0; i < cands.length; i++) {
      var u = String(cands[i]).trim();
      if (!u || /^data:/i.test(u)) continue;
      if (u.indexOf('//') === 0) u = 'https:' + u;
      u = abs(u, pageUrl);
      if (/\.m3u8(\?|$)/i.test(u)) return u;
    }
    return '';
  }
  function resolveMedia(url) {
    url = String(url || '');
    if (!url) return Promise.resolve('');
    if (/\.m3u8(\?|$)/i.test(url)) return Promise.resolve(url);
    var hit = resolveCacheGet(url);
    if (hit) return Promise.resolve(hit);
    return http(url, { ms: 6000 }).then(function (r) {
      if (!r || r.status >= 400 || !r.body) return url;
      if (/^\s*#EXTM3U/i.test(r.body)) return url;
      var real = extractM3u8(r.body, url);
      if (!real && /\/play\/[^\/?#]+\/?$/i.test(url)) {
        real = url.replace(/[?#].*$/, '').replace(/\/+$/, '') + '/index.m3u8';
      }
      if (real) {
        resolveCacheSet(url, real);
        log('分享页解析成功', url.slice(0, 60), '→', real.slice(0, 80));
        return real;
      }
      log('分享页解析失败', url.slice(0, 80));
      return url;
    }).catch(function () { return url; });
  }

  /* ---------------- 探针（首开耗时 + 实测速度） ---------------- */
  /**
   * probe(url) → {ok, ms, mbps, bytes, mediaUrl, code}
   * ms   = 从开始到首片第一个字节（真实起播延迟）
   * mbps = 首片前 512KB 的实测下载速度
   */
  /**
   * probe(url, ms) → {ok, ms, mbps(谷值), avgMbps, bitrate, segDur, sig, bytes, code, mediaUrl}
   * 口径（3.5.0 起）：
   *  - 连测前 PROBE_SEGS 片、各取 SPEED_BYTES，取「最差一片」当谷值 —— 抗抖动用谷值，不用均值；
   *  - 码率 = 首片字节数 ÷ #EXTINF 时长，比 m3u8 里的 BANDWIDTH 可信（很多源不写）；
   *  - sig = 分片路径尾两段，用来识别"同一套切片的镜像源"。
   */
  function probeMs() {
    try { return (window.LVFlags && !LVFlags.get('timeout')) ? 20000 : 8000; } catch (e) { return 8000; }
  }
  function probe(url, ms) {
    ms = ms || probeMs();
    var t0 = Date.now();
    var mediaUrl = url;
    function fail(code) {
      return { ok: false, code: code, ms: Date.now() - t0, mbps: 0, avgMbps: 0, bitrate: 0, segDur: 0, sig: '', bytes: 0, probes: [], mediaUrl: mediaUrl };
    }
    return resolveMedia(url).then(function (real) {
      mediaUrl = real || url;
      return http(mediaUrl, { ms: ms });
    }).then(function (r1) {
      if (!r1 || r1.status >= 400 || !/^\s*#EXTM3U/i.test(r1.body || '')) return fail(r1 ? r1.status : 0);
      var text = r1.body;
      var m3u8Ms = Date.now() - t0;
      if (/#EXTINF/i.test(text)) return measure(text, mediaUrl, m3u8Ms);
      var variant = firstUri(text);
      if (!variant) return fail(-1);
      mediaUrl = abs(variant, mediaUrl);
      return http(mediaUrl, { ms: ms }).then(function (r2) {
        if (!r2 || r2.status >= 400 || !/#EXTINF/i.test(r2.body || '')) return fail(r2 ? r2.status : 0);
        return measure(r2.body, mediaUrl, Date.now() - t0);
      });
    }).catch(function () {
      return fail(0);
    });

    function firstUri(text) {
      return String(text || '').split('\n').map(function (l) { return l.trim(); }).filter(function (l) {
        return l && l.charAt(0) !== '#';
      })[0] || '';
    }

    /** 顺序测前 N 片（串行，避免自己抢自己），取谷值 + 首片码率 */
    function measure(text, media, m3u8Ms) {
      var lines = String(text || '').split('\n');
      var segs = [], d = 0;
      for (var i = 0; i < lines.length && segs.length < PROBE_SEGS; i++) {
        var l = lines[i].trim();
        var m = /^#EXTINF:([\d.]+)/.exec(l);
        if (m) { d = parseFloat(m[1]) || 0; continue; }
        if (l && l.charAt(0) !== '#' && d > 0) { segs.push({ u: abs(l, media), d: d }); d = 0; }
      }
      if (!segs.length) return fail(-2);
      var sig = '';
      try { sig = new URL(segs[0].u).pathname.split('/').slice(-2).join('/'); } catch (e) {}
      var speeds = [], firstBytes = 0, firstTtfb = 0;
      var chain = Promise.resolve();
      segs.forEach(function (sg, idx) {
        chain = chain.then(function () {
          return http(sg.u, {
            ms: SEG_TIMEOUT,
            maxBytes: SPEED_BYTES,
            discardBody: true,
            headers: { Range: 'bytes=0-' + (SPEED_BYTES - 1) }
          }).then(function (r) {
            if (!r || (r.status !== 200 && r.status !== 206) || !r.bytes) { speeds.push(0); return; }
            speeds.push(Math.round(r.bytes * 8 / Math.max(r.elapsed || 1, 1) / 10) / 100);
            if (idx === 0) {
              firstTtfb = r.ttfb || 0;
              firstBytes = totalBytes(r.headers) || r.bytes;
            }
          });
        });
      });
      return chain.then(function () {
        var good = speeds.filter(function (x) { return x > 0; });
        if (!good.length) return fail(0);
        var worst = Math.min.apply(null, good);
        var avg = good.reduce(function (a, b) { return a + b; }, 0) / good.length;
        var br = (firstBytes && segs[0].d) ? (firstBytes * 8 / segs[0].d / 1e6) : 0;
        return {
          ok: true,
          code: 206,
          ms: Math.max(1, Math.round(m3u8Ms + firstTtfb)),
          mbps: Math.round(worst * 10) / 10,
          avgMbps: Math.round(avg * 10) / 10,
          bitrate: Math.round(br * 100) / 100,
          segDur: Math.round(segs[0].d * 10) / 10,
          sig: sig,
          bytes: firstBytes,
          probes: speeds,
          mediaUrl: media
        };
      });
    }
  }

  /** 从响应头拿分片总大小：content-range 的 /TOTAL 优先，其次 content-length */
  function totalBytes(h) {
    if (!h) return 0;
    var cr = h['content-range'] || h['Content-Range'] || '';
    var m = /\/(\d+)\s*$/.exec(cr);
    if (m) return parseInt(m[1], 10) || 0;
    var cl = h['content-length'] || h['Content-Length'] || '';
    return parseInt(cl, 10) || 0;
  }
  function abs(u, base) {
    try { return new URL(u, base).href; } catch (e) { return u; }
  }

  /* ---------------- 搜索 + 建候选 ---------------- */
  function searchSource(src, title) {
    var base = String(src.base || '').replace(/\/+$/, '');
    var url = base + '/api.php/provide/vod/?ac=videolist&wd=' + encodeURIComponent(title);
    return http(url, { ms: 6000, headers: { Accept: 'application/json' } }).then(function (r) {
      if (!r || r.status >= 400 || !r.body) return null;
      var j = null;
      try { j = JSON.parse(String(r.body).replace(/^\uFEFF/, '')); } catch (e) { return null; }
      var list = j && j.list || [];
      if (!list.length) return null;
      var t = norm(title);
      var hit = null;
      for (var i = 0; i < list.length; i++) {
        if (norm(list[i].vod_name) === t) { hit = list[i]; break; }
      }
      if (!hit) {
        for (var k = 0; k < list.length; k++) {
          if (norm(list[k].vod_name).indexOf(t) >= 0 || t.indexOf(norm(list[k].vod_name)) >= 0) { hit = list[k]; break; }
        }
      }
      if (!hit || !hit.vod_play_url) return null;
      var groups = parseGroups(hit.vod_play_url);
      var g = bestGroup(groups);
      if (!g) return null;
      return {
        sourceId: src.id,
        sourceName: src.name,
        vodName: hit.vod_name,
        groups: groups,
        groupIndex: g.i,
        groupName: g.name,
        eps: g.eps,
        searchMs: r.ms
      };
    }).catch(function () { return null; });
  }
  function cacheKey(title) { return CACHE_PREFIX + norm(title); }
  function cacheGet(title) {
    try {
      var c = JSON.parse(sessionStorage.getItem(cacheKey(title)) || 'null');
      if (c && c.at && Date.now() - c.at < CACHE_TTL && c.items && c.items.length) return c.items;
    } catch (e) {}
    return null;
  }
  function cacheAge(title) {
    try {
      var c = JSON.parse(sessionStorage.getItem(cacheKey(title)) || 'null');
      return (c && c.at) ? (Date.now() - c.at) : -1;
    } catch (e) {}
    return -1;
  }
  function cacheSet(title, items) {
    try {
      var slim = items.map(function (it) {
        return {
          sourceId: it.sourceId,
          sourceName: it.sourceName,
          vodName: it.vodName,
          groupIndex: it.groupIndex,
          groupName: it.groupName,
          eps: it.eps.length > 400 ? it.eps.slice(0, 400) : it.eps,
          mediaUrl: it.mediaUrl || '',
          ms: it.ms || 0,
          mbps: it.mbps || 0,
          avgMbps: it.avgMbps || 0,
          bitrate: it.bitrate || 0,
          segDur: it.segDur || 0,
          sig: it.sig || '',
          probes: it.probes || [],
          ok: !!it.ok,
          failReason: it.failReason || '',
          probedIndex: it.probedIndex || 0
        };
      });
      sessionStorage.setItem(cacheKey(title), JSON.stringify({ at: Date.now(), items: slim }));
    } catch (e) {}
  }

  /* ---------------- 健康度 ---------------- */
  function healthAll() {
    try { return JSON.parse(localStorage.getItem(HEALTH_KEY) || '{}'); } catch (e) { return {}; }
  }
  function healthOf(id) {
    return healthAll()[id] || { ok: 0, fail: 0, lastMs: 0, lastMbps: 0, blockedUntil: 0 };
  }
  /** ok=true 会清零失败计数；连续失败 FAIL_DEMOTE 次降权 DEMOTE_MS */
  function markHealth(id, ok, ms, mbps) {
    if (!id) return;
    var all = healthAll();
    var h = all[id] || { ok: 0, fail: 0, lastMs: 0, lastMbps: 0, blockedUntil: 0 };
    if (ok) {
      h.ok = (h.ok || 0) + 1;
      h.fail = 0;
      h.blockedUntil = 0;
      h.lastMs = ms || 0;
      h.lastMbps = mbps || 0;
      h.lastOkAt = Date.now();
    } else {
      h.fail = (h.fail || 0) + 1;
      h.lastFailAt = Date.now();
      if (h.fail >= FAIL_DEMOTE) h.blockedUntil = Date.now() + DEMOTE_MS;
    }
    all[id] = h;
    try { localStorage.setItem(HEALTH_KEY, JSON.stringify(all)); } catch (e) {}
  }
  function isBlocked(id) {
    var h = healthOf(id);
    return !!(h.blockedUntil && h.blockedUntil > Date.now());
  }

  /* ---------------- 排序 ---------------- */
  /** 余量 = 谷值 ÷ 码率：能不能稳住，看这个，不看瞬时 Mbps */
  function marginOf(it) {
    if (!it || !it.ok) return 0;
    var br = it.bitrate || 0, w = it.mbps || 0;
    return (br > 0 && w > 0) ? w / br : 0;
  }
  function rank(items) {
    return items.slice().sort(function (a, b) {
      if (!!a.ok !== !!b.ok) return a.ok ? -1 : 1;
      var ba = a.ok && isBlocked(a.sourceId) ? 1 : 0;
      var bb = b.ok && isBlocked(b.sourceId) ? 1 : 0;
      if (ba !== bb) return ba - bb;
      // 1) 余量优先（差 0.2 以上才翻盘，避免噪声抖动）
      var ma = marginOf(a), mb = marginOf(b);
      if (Math.abs(ma - mb) >= 0.2) return mb - ma;
      // 2) 再看谷值
      var va = a.mbps || 0, vb = b.mbps || 0;
      if (Math.abs(va - vb) >= 0.3) return vb - va;
      // 3) 再看起播耗时，最后看集数
      var ta = a.ms || 99999, tb = b.ms || 99999;
      if (ta !== tb) return ta - tb;
      return (b.eps ? b.eps.length : 0) - (a.eps ? a.eps.length : 0);
    });
  }

  function runSource(src, title, need) {
    return searchSource(src, title).then(function (cand) {
      if (!cand) {
        // 这个源没有这部片，不代表源坏了：不计健康度
        return { sourceId: src.id, sourceName: src.name, eps: [], ok: false, ms: 0, mbps: 0, failReason: '无匹配' };
      }
      if (cand.eps.length < need + 1) {
        return {
          sourceId: src.id, sourceName: src.name, vodName: cand.vodName,
          groupIndex: cand.groupIndex, groupName: cand.groupName, eps: cand.eps,
          ok: false, ms: 0, mbps: 0, failReason: '集数不足（' + cand.eps.length + '）'
        };
      }
      var target = cand.eps[need] || cand.eps[0];
      return probe(target, probeMs()).then(function (p) {
        markHealth(src.id, p.ok, p.ms, p.mbps);
        return {
          sourceId: src.id, sourceName: src.name, vodName: cand.vodName,
          groupIndex: cand.groupIndex, groupName: cand.groupName, eps: cand.eps,
          ok: !!p.ok, ms: p.ms || 0, mbps: p.mbps || 0, avgMbps: p.avgMbps || 0,
          bitrate: p.bitrate || 0, segDur: p.segDur || 0, sig: p.sig || '', probes: p.probes || [],
          probedIndex: need, mediaUrl: p.mediaUrl || target,
          failReason: p.ok ? '' : ('首片 ' + (p.code || '失败'))
        };
      });
    }).catch(function () {
      markHealth(src.id, false, 0, 0);
      return { sourceId: src.id, sourceName: src.name, eps: [], ok: false, ms: 0, mbps: 0, failReason: '异常' };
    });
  }
  function withTimeout(p, ms) {
    return new Promise(function (resolve) {
      var done = false;
      var timer = setTimeout(function () {
        if (done) return;
        done = true;
        resolve(null);
      }, ms);
      p.then(function (v) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(v);
      }, function () {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(null);
      });
    });
  }

  /**
   * build(title, {needIndex, force, onProgress}) → Promise<ranked[]>
   * 10 分钟缓存；每个源一次搜索 + 一次探针；单源 14s 预算
   */
  function build(title, opts) {
    opts = opts || {};
    if (!opts.force) {
      var cached = cacheGet(title);
      if (cached) return Promise.resolve(cached);
    }
    var list = sources();
    if (!list.length) return Promise.resolve([]);
    // 已被降权的源不参与测速（省时间）；如果全被降权就还是测一遍，别把人卡死在空列表
    var fresh = list.filter(function (s) { return !isBlocked(s.id); });
    if (fresh.length) list = fresh;
    /* 4.1.0：预算内验证。当前源排最前，其余按原顺序；默认只测 3 个，
       剩下的靠面板手动测。这 3 个仍然各测 3 片，保住谷值/方差。 */
    if (opts.skipId) {
      var rest = list.filter(function (s) { return s.id !== opts.skipId; });
      if (rest.length) list = rest;
    }
    if (opts.preferId) {
      list = list.slice().sort(function (a, b) {
        return (b.id === opts.preferId ? 1 : 0) - (a.id === opts.preferId ? 1 : 0);
      });
    }
    if (opts.limit && opts.limit > 0 && list.length > opts.limit) {
      list = list.slice(0, opts.limit);
    }
    var need = opts.needIndex || 0;
    var done = 0, total = list.length;
    // 并发限流：默认 6；后台预热传 2，避免和正在播的流抢带宽
    var limit = Math.max(1, Math.min(opts.concurrency || 6, total));
    var results = new Array(total);
    var cursor = 0;
    function worker() {
      if (cursor >= total) return Promise.resolve();
      var i = cursor++;
      var src = list[i];
      return withTimeout(runSource(src, title, need), 14000).then(function (r) {
        if (!r) {
          markHealth(src.id, false, 0, 0);
          r = { sourceId: src.id, sourceName: src.name, eps: [], ok: false, ms: 0, mbps: 0, failReason: '超时' };
        }
        results[i] = r;
        done++;
        if (typeof opts.onProgress === 'function') {
          try { opts.onProgress(done, total, r); } catch (e) {}
        }
        return worker();
      });
    }
    var workers = [];
    for (var w = 0; w < limit; w++) workers.push(worker());
    return Promise.all(workers).then(function () {
      /* 只缓存「全量」结果：预算内只测 2-3 个的局部结果不能当换源面板的全集 */
      if (!opts.limit) cacheSet(title, results);
      return rank(results);
    });
  }

  /** 最优：第一个可播、未被降权、有集数的 */
  function best(items) {
    var r = rank(items || []);
    for (var i = 0; i < r.length; i++) {
      if (r[i].ok && !isBlocked(r[i].sourceId)) return r[i];
    }
    return null;
  }

  window.lvResolveMedia = resolveMedia;
  window.LVPlay = {
    http: http,
    probe: probe,
    resolveMedia: resolveMedia,
    extractM3u8: extractM3u8,
    parseGroups: parseGroups,
    bestGroup: bestGroup,
    norm: norm,
    sources: sources,
    searchSource: searchSource,
    build: build,
    best: best,
    cacheGet: cacheGet,
    cacheSet: cacheSet,
    cacheAge: cacheAge,
    rank: rank,
    marginOf: marginOf,
    healthOf: healthOf,
    markHealth: markHealth,
    isBlocked: isBlocked,
    SPEED_BYTES: SPEED_BYTES
  };
  log('ready (speed probe)');
})();

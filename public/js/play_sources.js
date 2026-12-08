/* ============================================================
 * LibreTV 3.1 · 多源探测（测速版）
 * - 每个源测两件事：首开耗时（m3u8 + 首字节）与实测速度（拉 512KB 首片）
 * - 结果缓存 10 分钟；源健康度记本地，连续 3 次失败降权 6 小时
 * - 不直接改播放器，供 player_failover.js / 换源面板调用
 * ============================================================ */
(function () {
  'use strict';

  if (window.LVPlay) return;
  var CACHE_PREFIX = 'lvplay:v3:';
  var HEALTH_KEY = 'lvSrcHealth';
  var CACHE_TTL = 10 * 60 * 1000;
  var FAIL_DEMOTE = 3;              // 连续失败几次降权
  var DEMOTE_MS = 6 * 3600 * 1000;  // 降权时长
  var SPEED_BYTES = 512 * 1024;     // 测速取样大小
  var SEG_TIMEOUT = 9000;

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
  function probe(url, ms) {
    ms = ms || 6000;
    var t0 = Date.now();
    var mediaUrl = url;
    function fail(code) {
      return { ok: false, code: code, ms: Date.now() - t0, mbps: 0, bytes: 0, mediaUrl: mediaUrl };
    }
    return resolveMedia(url).then(function (real) {
      mediaUrl = real || url;
      return http(mediaUrl, { ms: ms });
    }).then(function (r1) {
      if (!r1 || r1.status >= 400 || !/^\s*#EXTM3U/i.test(r1.body || '')) return fail(r1 ? r1.status : 0);
      var text = r1.body;
      if (/#EXTINF/i.test(text)) return probeSeg(text, mediaUrl, t0, Date.now());
      var variant = text.split('\n').map(function (l) { return l.trim(); }).filter(function (l) {
        return l && l.charAt(0) !== '#';
      })[0];
      if (!variant) return fail(-1);
      mediaUrl = abs(variant, mediaUrl);
      return http(mediaUrl, { ms: ms }).then(function (r2) {
        if (!r2 || r2.status >= 400 || !/#EXTINF/i.test(r2.body || '')) return fail(r2 ? r2.status : 0);
        return probeSeg(r2.body, mediaUrl, t0, Date.now());
      });
    }).catch(function () {
      return fail(0);
    });

    function probeSeg(text, media, t0, tSeg) {
      var seg = text.split('\n').map(function (l) { return l.trim(); }).filter(function (l) {
        return l && l.charAt(0) !== '#';
      })[0];
      if (!seg) return fail(-2);
      var segUrl = abs(seg, media);
      return http(segUrl, {
        ms: SEG_TIMEOUT,
        maxBytes: SPEED_BYTES,
        discardBody: true,
        headers: { Range: 'bytes=0-' + (SPEED_BYTES - 1) }
      }).then(function (r3) {
        var bytes = (r3 && r3.bytes) || 0;
        var ok = !!r3 && (r3.status === 200 || r3.status === 206) && bytes > 0;
        var ttfb = (r3 && r3.ttfb) || 0;
        var elapsed = (r3 && r3.elapsed) || 1;
        var firstByteAt = (tSeg ? (tSeg - t0) : 0) + ttfb;
        var mbps = bytes > 0 ? (bytes * 8 / Math.max(elapsed, 1) / 1000) : 0;
        return {
          ok: ok,
          code: r3 ? r3.status : 0,
          ms: Math.max(1, Math.round(firstByteAt || (Date.now() - t0))),
          mbps: Math.round(mbps * 10) / 10,
          bytes: bytes,
          mediaUrl: media
        };
      });
    }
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
  function rank(items) {
    return items.slice().sort(function (a, b) {
      if (!!a.ok !== !!b.ok) return a.ok ? -1 : 1;
      var ba = a.ok && isBlocked(a.sourceId) ? 1 : 0;
      var bb = b.ok && isBlocked(b.sourceId) ? 1 : 0;
      if (ba !== bb) return ba - bb;
      var ma = a.mbps || 0, mb = b.mbps || 0;
      if (Math.abs(ma - mb) >= 0.1) return mb - ma;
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
      return probe(target, 6000).then(function (p) {
        markHealth(src.id, p.ok, p.ms, p.mbps);
        return {
          sourceId: src.id, sourceName: src.name, vodName: cand.vodName,
          groupIndex: cand.groupIndex, groupName: cand.groupName, eps: cand.eps,
          ok: !!p.ok, ms: p.ms || 0, mbps: p.mbps || 0,
          probedIndex: need, mediaUrl: p.mediaUrl || target,
          failReason: p.ok ? '' : '首片 ' + (p.code || '失败')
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
    var need = opts.needIndex || 0;
    var done = 0, total = list.length;
    var jobs = list.map(function (src) {
      return withTimeout(runSource(src, title, need), 14000).then(function (r) {
        if (!r) {
          markHealth(src.id, false, 0, 0);
          r = { sourceId: src.id, sourceName: src.name, eps: [], ok: false, ms: 0, mbps: 0, failReason: '超时' };
        }
        done++;
        if (typeof opts.onProgress === 'function') {
          try { opts.onProgress(done, total, r); } catch (e) {}
        }
        return r;
      });
    });
    return Promise.all(jobs).then(function (results) {
      cacheSet(title, results);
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
    rank: rank,
    healthOf: healthOf,
    markHealth: markHealth,
    isBlocked: isBlocked,
    SPEED_BYTES: SPEED_BYTES
  };
  log('ready (speed probe)');
})();

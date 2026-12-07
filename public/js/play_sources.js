/* ============================================================
 * LibreTV TV 2.1.0 · 多源探测与自动选源
 * - 只做“查 + 测”：搜索各源 → 解析全部线路 → 探针 m3u8 与首片
 * - 结果缓存 10 分钟；源健康度记本地，连续失败自动降权
 * - 不直接改播放器，供 player_failover.js / 换源面板调用
 * ============================================================ */
(function () {
  'use strict';

  if (window.LVPlay) return;
  var CACHE_PREFIX = 'lvplay:v2:';
  var HEALTH_KEY = 'lvSrcHealth';
  var CACHE_TTL = 10 * 60 * 1000;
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
  function http(url, opts) {
    opts = opts || {};
    var ms = opts.ms || 6000;
    var t0 = Date.now();
    var inv = invokeFn();
    var headers = opts.headers || {};
    if (inv) {
      return inv('make_http_request', {
        options: {
          url: url,
          method: 'GET',
          headers: headers,
          timeout_secs: Math.max(3, Math.round(ms / 1000))
        }
      }).then(function (r) {
        var status = r && typeof r.status === 'number' ? r.status : 0;
        return {
          status: status,
          body: r && typeof r.body === 'string' ? r.body : '',
          ms: Date.now() - t0
        };
      }).catch(function () {
        return fetchHttp(url, headers, ms, t0);
      });
    }
    return fetchHttp(url, headers, ms, t0);
  }
  function fetchHttp(url, headers, ms, t0) {
    var ctl = new AbortController();
    var timer = setTimeout(function () {
      ctl.abort();
    }, ms);
    return fetch(url, {
      headers: headers,
      signal: ctl.signal,
      cache: 'no-store'
    }).then(function (r) {
      clearTimeout(timer);
      return r.text().then(function (txt) {
        return {
          status: r.status,
          body: txt,
          ms: Date.now() - t0
        };
      });
    }).catch(function () {
      clearTimeout(timer);
      return {
        status: 0,
        body: '',
        ms: Date.now() - t0
      };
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
          if (c && c.url) out.push({
            id: sid,
            name: c.name || '自定义源',
            base: c.url
          });
        } else if (sites[sid] && sites[sid].api) {
          out.push({
            id: sid,
            name: sites[sid].name || sid,
            base: sites[sid].api
          });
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
      if (eps.length) groups.push({
        i: gi,
        name: label,
        eps: eps
      });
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
      if (!best || score > best.score) best = {
        g: g,
        score: score,
        m3u8: m3u8.length
      };
    });
    return best ? best.g : null;
  }

  /* ============================================================
   * 分享页/播放页 → 真实 m3u8
   * 采集站现在普遍只给 /share/<id> 或 /play/<id> 的网页，
   * 里面用 JS 拼出带 sign 的 m3u8。直接塞给 hls.js 只会拿到 HTML。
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
      sessionStorage.setItem('lvres:' + u, JSON.stringify({
        at: Date.now(),
        u: real
      }));
    } catch (e) {}
  }
  /** 从网页源码里找出 m3u8：优先赋值语句，其次裸链接；支持 \\/ 转义与相对路径 */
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
  /** 任何播放地址 → 真正可播的 m3u8；已经是 m3u8 就原样返回 */
  function resolveMedia(url) {
    url = String(url || '');
    if (!url) return Promise.resolve('');
    if (/\.m3u8(\?|$)/i.test(url)) return Promise.resolve(url);
    var hit = resolveCacheGet(url);
    if (hit) return Promise.resolve(hit);
    return http(url, {
      ms: 6000
    }).then(function (r) {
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
    }).catch(function () {
      return url;
    });
  }

  /* ---------------- 探针 ---------------- */
  /** 逐层解析 m3u8 → 首片 Range，返回 {ok, mediaUrl, ms, segMs, code} */
  function probe(url, ms) {
    ms = ms || 6000;
    var t0 = Date.now();
    var mediaUrl = url;
    return resolveMedia(url).then(function (real) {
      mediaUrl = real || url;
      return http(mediaUrl, {
        ms: ms
      });
    }).then(function (r1) {
      if (!r1 || r1.status >= 400 || !/^\s*#EXTM3U/i.test(r1.body)) {
        return {
          ok: false,
          code: r1 ? r1.status : 0,
          ms: Date.now() - t0,
          mediaUrl: mediaUrl
        };
      }
      var text = r1.body;
      if (/#EXTINF/i.test(text)) return probeSeg(text, mediaUrl, t0);
      var variant = text.split('\n').map(function (l) {
        return l.trim();
      }).filter(function (l) {
        return l && l.charAt(0) !== '#';
      })[0];
      if (!variant) return {
        ok: false,
        code: -1,
        ms: Date.now() - t0,
        mediaUrl: mediaUrl
      };
      mediaUrl = abs(variant, mediaUrl);
      return http(mediaUrl, {
        ms: ms
      }).then(function (r2) {
        if (!r2 || r2.status >= 400 || !/#EXTINF/i.test(r2.body)) {
          return {
            ok: false,
            code: r2 ? r2.status : 0,
            ms: Date.now() - t0,
            mediaUrl: mediaUrl
          };
        }
        return probeSeg(r2.body, mediaUrl, t0);
      });
    }).catch(function () {
      return {
        ok: false,
        code: 0,
        ms: Date.now() - t0,
        mediaUrl: mediaUrl
      };
    });
  }
  function probeSeg(text, mediaUrl, t0) {
    var seg = text.split('\n').map(function (l) {
      return l.trim();
    }).filter(function (l) {
      return l && l.charAt(0) !== '#';
    })[0];
    if (!seg) return {
      ok: false,
      code: -2,
      ms: Date.now() - t0,
      mediaUrl: mediaUrl
    };
    var segUrl = abs(seg, mediaUrl);
    return http(segUrl, {
      ms: 6000,
      headers: {
        Range: 'bytes=0-2047'
      }
    }).then(function (r3) {
      var ok = r3 && (r3.status === 200 || r3.status === 206) && r3.body.length > 0;
      return {
        ok: !!ok,
        code: r3 ? r3.status : 0,
        ms: Date.now() - t0,
        mediaUrl: mediaUrl
      };
    });
  }
  function abs(u, base) {
    try {
      return new URL(u, base).href;
    } catch (e) {
      return u;
    }
  }

  /* ---------------- 搜索 + 建候选 ---------------- */
  function searchSource(src, title) {
    var base = String(src.base || '').replace(/\/+$/, '');
    var url = base + '/api.php/provide/vod/?ac=videolist&wd=' + encodeURIComponent(title);
    return http(url, {
      ms: 6000,
      headers: {
        Accept: 'application/json'
      }
    }).then(function (r) {
      if (!r || r.status >= 400 || !r.body) return null;
      var j = null;
      try {
        j = JSON.parse(String(r.body).replace(/^\uFEFF/, ''));
      } catch (e) {
        return null;
      }
      var list = j && j.list || [];
      if (!list.length) return null;
      var t = norm(title);
      var hit = null;
      for (var i = 0; i < list.length; i++) {
        if (norm(list[i].vod_name) === t) {
          hit = list[i];
          break;
        }
      }
      if (!hit) {
        for (var k = 0; k < list.length; k++) {
          if (norm(list[k].vod_name).indexOf(t) >= 0 || t.indexOf(norm(list[k].vod_name)) >= 0) {
            hit = list[k];
            break;
          }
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
    }).catch(function () {
      return null;
    });
  }
  function cacheKey(title) {
    return CACHE_PREFIX + norm(title);
  }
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
          ok: !!it.ok,
          probedIndex: it.probedIndex || 0
        };
      });
      sessionStorage.setItem(cacheKey(title), JSON.stringify({
        at: Date.now(),
        items: slim
      }));
    } catch (e) {}
  }

  /* ---------------- 健康度 ---------------- */
  function healthAll() {
    try {
      return JSON.parse(localStorage.getItem(HEALTH_KEY) || '{}');
    } catch (e) {
      return {};
    }
  }
  function healthOf(id) {
    return healthAll()[id] || {
      ok: 0,
      fail: 0,
      lastMs: 0,
      blockedUntil: 0
    };
  }
  function markHealth(id, ok, ms) {
    var all = healthAll();
    var h = all[id] || {
      ok: 0,
      fail: 0,
      lastMs: 0,
      blockedUntil: 0
    };
    if (ok) {
      h.ok = (h.ok || 0) + 1;
      h.fail = 0;
      h.blockedUntil = 0;
      h.lastMs = ms || 0;
      h.lastOkAt = Date.now();
    } else {
      h.fail = (h.fail || 0) + 1;
      h.lastFailAt = Date.now();
      if (h.fail >= 5) h.blockedUntil = Date.now() + 24 * 3600 * 1000;else if (h.fail >= 2) h.blockedUntil = Date.now() + 30 * 60 * 1000;
    }
    all[id] = h;
    try {
      localStorage.setItem(HEALTH_KEY, JSON.stringify(all));
    } catch (e) {}
  }
  function isBlocked(id) {
    var h = healthOf(id);
    return !!(h.blockedUntil && h.blockedUntil > Date.now());
  }

  /* ---------------- 排序 ---------------- */
  function rank(items) {
    return items.slice().sort(function (a, b) {
      if (!!a.ok !== !!b.ok) return a.ok ? -1 : 1;
      var ha = healthOf(a.sourceId),
        hb = healthOf(b.sourceId);
      var ma = a.ok ? a.ms || 99999 : ha.lastMs || 99999;
      var mb = b.ok ? b.ms || 99999 : hb.lastMs || 99999;
      if (ma !== mb) return ma - mb;
      if (a.eps.length !== b.eps.length) return b.eps.length - a.eps.length;
      return 0;
    });
  }
  function runSource(src, title, need) {
    return searchSource(src, title).then(function (cand) {
      if (!cand) {
        // 这个源没有这部片，不代表源坏了：不计健康度
        return {
          sourceId: src.id,
          sourceName: src.name,
          eps: [],
          ok: false,
          ms: 0,
          failReason: '无匹配'
        };
      }
      if (cand.eps.length < need + 1) {
        return {
          sourceId: src.id,
          sourceName: src.name,
          vodName: cand.vodName,
          groupIndex: cand.groupIndex,
          groupName: cand.groupName,
          eps: cand.eps,
          ok: false,
          ms: 0,
          failReason: '集数不足（' + cand.eps.length + '）'
        };
      }
      var target = cand.eps[need] || cand.eps[0];
      return probe(target, 6000).then(function (p) {
        markHealth(src.id, p.ok, p.ms);
        return {
          sourceId: src.id,
          sourceName: src.name,
          vodName: cand.vodName,
          groupIndex: cand.groupIndex,
          groupName: cand.groupName,
          eps: cand.eps,
          ok: !!p.ok,
          ms: p.ms || 0,
          probedIndex: need,
          mediaUrl: p.mediaUrl || target,
          failReason: p.ok ? '' : '首片 ' + (p.code || '失败')
        };
      });
    }).catch(function () {
      markHealth(src.id, false, 0);
      return {
        sourceId: src.id,
        sourceName: src.name,
        eps: [],
        ok: false,
        ms: 0,
        failReason: '异常'
      };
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
   * build(title, {needIndex, force}) → Promise<ranked[]>
   * 10 分钟缓存；每个源只打一次搜索（结果自带播放地址）；单源 12s 预算
   */
  function build(title, opts) {
    opts = opts || {};
    if (!opts.force) {
      var cached = cacheGet(title);
      if (cached) return Promise.resolve(cached);
    }
    var list = sources();
    if (!list.length) return Promise.resolve([]);
    var need = opts.needIndex || 0;
    var jobs = list.map(function (src) {
      return withTimeout(runSource(src, title, need), 12000).then(function (r) {
        if (r) return r;
        markHealth(src.id, false, 0);
        return {
          sourceId: src.id,
          sourceName: src.name,
          eps: [],
          ok: false,
          ms: 0,
          failReason: '超时'
        };
      });
    });
    return Promise.all(jobs).then(function (results) {
      cacheSet(title, results);
      return rank(results);
    });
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
    cacheGet: cacheGet,
    cacheSet: cacheSet,
    rank: rank,
    healthOf: healthOf,
    markHealth: markHealth,
    isBlocked: isBlocked
  };
  log('ready');
})();
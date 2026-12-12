/* ============================================================
 * LibreTV 3.2.5 · 搜索相关性排序
 * - 归一化：全角转半角、小写、去空格标点；拆出「第X季 / Season X」
 * - 主体归一：remote/aliases.json（可远程更新）优先，弱匹配时再问豆瓣建议接口
 * - 分档打分：完全同名 > 同主体同季 > 同主体异季 > 前缀 > 包含 > 字面重合
 * - 聚簇：同一主体的各季连续排列，季数升序
 * 本文件只做纯计算 + 两个取数函数，渲染在 search_logic.js。
 * 注意：电视构建按 Chrome 74 降级，这里不要写可选链与空值合并。
 * ============================================================ */
(function () {
  'use strict';
  if (window.LVSearchRank) return;

  var ALIAS_KEY = 'lvAliasCacheV1';
  var ALIAS_TTL = 6 * 3600 * 1000;
  var SUGGEST_KEY = 'lvSuggestV1:';
  var SUGGEST_TTL = 6 * 3600 * 1000;

  function log() {
    try { console.log.apply(console, ['[rank]'].concat([].slice.call(arguments))); } catch (e) {}
  }
  function invokeFn() {
    try { if (window.__TAURI__ && window.__TAURI__.core && window.__TAURI__.core.invoke) return window.__TAURI__.core.invoke; } catch (e) {}
    try { if (window.__TAURI_INTERNALS__ && window.__TAURI_INTERNALS__.invoke) return window.__TAURI_INTERNALS__.invoke; } catch (e) {}
    return null;
  }

  /* ---------------- 归一化 ---------------- */
  function halfWidth(s) {
    s = String(s || '');
    var out = '';
    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i);
      if (c >= 0xff01 && c <= 0xff5e) c -= 0xfee0;
      else if (c === 0x3000) c = 0x20;
      out += String.fromCharCode(c);
    }
    return out;
  }
  function norm(s) {
    return halfWidth(s).toLowerCase().replace(/[^0-9a-z\u3400-\u9fff]+/g, '');
  }

  var CN_NUM = { '零': 0, '〇': 0, '一': 1, '二': 2, '两': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9, '十': 10 };
  function cnToInt(s) {
    s = String(s || '');
    if (/^\d+$/.test(s)) return parseInt(s, 10);
    if (s.length === 1) return CN_NUM[s] == null ? -1 : CN_NUM[s];
    var total = 0, num = 0;
    for (var i = 0; i < s.length; i++) {
      var ch = s.charAt(i);
      if (ch === '十') { total += (num || 1) * 10; num = 0; }
      else if (CN_NUM[ch] == null) return -1;
      else num = CN_NUM[ch];
    }
    return total + num;
  }

  /** "是，首相 第二季" → {base:"是首相", season:2, label:"第二季"} */
  function parseSeason(title) {
    var t = halfWidth(String(title || '')).toLowerCase();
    var season = 0, label = '';
    var m = t.match(/第\s*([0-9]{1,3}|[零〇一二两三四五六七八九十]{1,3})\s*[季部篇]/);
    if (m) { season = cnToInt(m[1]); label = m[0]; }
    else {
      m = t.match(/(?:season|s)\s*([0-9]{1,2})(?![0-9])/);
      if (m) { season = parseInt(m[1], 10); label = m[0]; }
    }
    var rest = label ? t.split(label).join('') : t;
    if (!(season > 0)) season = 0;
    return { norm: norm(t), base: norm(rest), season: season, label: season ? '第' + season + '季' : '' };
  }

  /* ---------------- 字面相似度 ---------------- */
  function dice(a, b) {
    if (!a || !b) return 0;
    if (a === b) return 1;
    if (a.length < 2 || b.length < 2) return 0;
    var A = {}, B = {}, k;
    for (var i = 0; i < a.length - 1; i++) { k = a.substr(i, 2); A[k] = (A[k] || 0) + 1; }
    for (var j = 0; j < b.length - 1; j++) { k = b.substr(j, 2); B[k] = (B[k] || 0) + 1; }
    var ca = 0, cb = 0, inter = 0;
    for (k in A) ca += A[k];
    for (k in B) cb += B[k];
    for (k in A) if (B[k]) inter += Math.min(A[k], B[k]);
    return (ca + cb) ? (2 * inter) / (ca + cb) : 0;
  }

  /* ---------------- 分档 ---------------- */
  // T0 完全同名 / T1 同主体同季 / T2 同主体异季 / T3 标题以查询开头 / T4 包含 / T5 字面重合 / T6 无关
  function scoreOne(info, ref) {
    if (!info || !ref || !info.norm || !ref.norm) return { tier: 9, score: 0 };
    if (info.norm === ref.norm) return { tier: 0, score: 1000 };
    if (info.base && ref.base && info.base === ref.base) {
      return ((info.season || 0) === (ref.season || 0)) ? { tier: 1, score: 900 } : { tier: 2, score: 800 };
    }
    if (info.norm.indexOf(ref.norm) === 0) return { tier: 3, score: 760 };
    if (info.norm.indexOf(ref.norm) >= 0 || ref.norm.indexOf(info.norm) === 0) return { tier: 4, score: 700 };
    var d = dice(info.base || info.norm, ref.base || ref.norm);
    if (d >= 0.45) return { tier: 5, score: Math.round(d * 600) };
    return { tier: 9, score: 0 };
  }

  function hasCover(item) { return /^https?:\/\//i.test(String(item && item.vod_pic || '')); }
  function isMainRemark(item) {
    var r = String(item && item.vod_remarks || '');
    if (!r) return false;
    if (/预告|花絮|解说|片段|彩蛋|短剧/.test(r)) return false;
    return /正片|全集|完结|已完结|HD|高清|更新/i.test(r);
  }

  function yearOf(item) {
    var y = parseInt(String(item && item.vod_year || ''), 10);
    return isNaN(y) ? 0 : y;
  }

  /**
   * 排序 + 聚簇 + 合并
   * @param query 原始查询
   * @param items 搜索结果（会被写入 __lv 字段）
   * @param canonicals [{title, year}] 别名/豆瓣归一后的规范片名
   * @return {groups:[{best, items, season, badge, score, tier, cands}], topTier, query}
   */
  function rank(query, items, canonicals) {
    var q = parseSeason(query);
    var qn = norm(query);
    var refs = [];
    if (qn) refs.push({ norm: qn, base: q.base, season: q.season, year: '' });
    (canonicals || []).forEach(function (c) {
      var n = norm(c && c.title);
      if (!n) return;
      for (var i = 0; i < refs.length; i++) if (refs[i].norm === n) return;
      var p = parseSeason(c.title);
      refs.push({ norm: n, base: p.base, season: p.season, year: c.year ? String(c.year) : '' });
    });

    var list = (items || []).slice();
    list.forEach(function (item) {
      var info = parseSeason(item && item.vod_name);
      var bestRef = null, bestTier = 9, bestScore = 0;
      refs.forEach(function (ref) {
        var s = scoreOne(info, ref);
        if (s.score > bestScore) { bestScore = s.score; bestTier = s.tier; bestRef = ref; }
      });
      // 加分项：只加分不改档位排序
      if (bestRef && bestRef.year && String(item.vod_year || '') === bestRef.year) bestScore += 20;
      if (isMainRemark(item)) bestScore += 5;
      if (hasCover(item)) bestScore += 5;
      item.__lv = {
        score: bestScore,
        tier: bestTier,
        base: info.base || norm(item.vod_name),
        season: info.season,
        year: yearOf(item)
      };
    });

    // 同名合并：主体 + 季
    var map = {}, keys = [];
    list.forEach(function (item) {
      var k = item.__lv.base + '|' + item.__lv.season;
      var g = map[k];
      if (!g) { g = map[k] = { key: k, base: item.__lv.base, season: item.__lv.season, items: [], score: -1, tier: 9, best: null }; keys.push(k); }
      g.items.push(item);
      if (item.__lv.score > g.score) { g.score = item.__lv.score; g.best = item; }
      if (item.__lv.tier < g.tier) g.tier = item.__lv.tier;
    });

    // 聚簇：同一主体的各季连续
    var cMap = {}, clusters = [];
    keys.forEach(function (k) {
      var g = map[k];
      var ck = g.base || ('@' + k);
      var c = cMap[ck];
      if (!c) { c = cMap[ck] = { base: ck, groups: [], score: -1, year: 0, tier: 9 }; clusters.push(c); }
      c.groups.push(g);
      if (g.score > c.score) c.score = g.score;
      if (g.tier < c.tier) c.tier = g.tier;
      if ((g.best && g.best.__lv.year || 0) > c.year) c.year = g.best.__lv.year;
    });
    clusters.forEach(function (c) {
      // 簇内：季数严格升序（第一季→第九季），没有季标记的按第一季算。
      // 3.9 起不再让相关度插队：同一个主体的各季必须按顺序排，
      // 否则「九恶妃」第二季分数高就会排到第一季前面。
      // 先剔掉本簇里 tier 9（完全不像）的噪声季，避免它按季号挤到前面。
      var good = c.groups.filter(function (g) { return g.tier < 9; });
      if (good.length) c.groups = good;
      c.groups.sort(function (a, b) {
        var as = a.season || 1, bs = b.season || 1;
        if (as !== bs) return as - bs;
        return b.score - a.score;
      });
    });
    clusters.sort(function (a, b) {
      if (b.score !== a.score) return b.score - a.score;
      if (b.year !== a.year) return b.year - a.year;
      return 0;
    });

    var groups = [];
    clusters.forEach(function (c) {
      c.groups.forEach(function (g) {
        g.clusterScore = c.score;
        g.score = Math.round(g.score);
        var badge = '';
        if (q.season && g.season !== q.season) badge = '同系列' + (g.season ? ' · 第' + g.season + '季' : '');
        g.badge = badge;
        // 海报：代表项有就用它的，否则借组内任意一条有图的源
        g.cover = '';
        if (/^https?:\/\//i.test(String(g.best && g.best.vod_pic || ''))) {
          g.cover = String(g.best.vod_pic);
        } else {
          for (var ci = 0; ci < g.items.length; ci++) {
            if (/^https?:\/\//i.test(String(g.items[ci].vod_pic || ''))) { g.cover = String(g.items[ci].vod_pic); break; }
          }
        }
        var seen = {};
        g.cands = [];
        g.items.forEach(function (it) {
          var code = String(it.source_code || '');
          if (!code) return;
          var ck2 = code + '#' + String(it.vod_id || '');
          if (seen[ck2]) return;
          seen[ck2] = 1;
          g.cands.push({ code: code, vod_id: it.vod_id, name: it.vod_name });
        });
        groups.push(g);
      });
    });

    var shows = buildShows(clusters);
    return { groups: groups, shows: shows, topTier: groups.length ? groups[0].tier : 9, query: q, refs: refs };
  }

  /* ---------------- 3.9：一部剧一条 ---------------- */

  /** 去掉标题里的季数修饰，留下干净的剧名（保留原文标点与大小写）。 */
  function stripSeasonLabel(title) {
    var t = String(title || '');
    var m = t.match(/第\s*([0-9]{1,3}|[零〇一二两三四五六七八九十]{1,3})\s*[季部篇]/);
    if (m) return (t.slice(0, m.index) + t.slice(m.index + m[0].length)).trim();
    m = t.match(/[（(]\s*(?:第)?\s*([0-9]{1,3}|[零〇一二两三四五六七八九十]{1,3})\s*[）)]\s*$/);
    if (m) return t.slice(0, m.index).trim();
    m = t.match(/(?:season|S)\s*([0-9]{1,2})\s*$/i);
    if (m) return t.slice(0, m.index).trim();
    return t;
  }

  /** 一个季的源清单（去重，带集数备注，便于弹层里显示「3 源」）。 */
  function seasonSources(g) {
    var out = [], seen = {};
    (g.items || []).forEach(function (it) {
      var name = String(it.source_name || it.source_code || '');
      if (!name || seen[name]) return;
      seen[name] = 1;
      out.push({
        name: name,
        code: String(it.source_code || ''),
        vod_id: it.vod_id,
        remarks: String(it.vod_remarks || '')
      });
    });
    return out;
  }

  /**
   * 把「主体 → 各季」的簇摊平成搜索结果要的一张卡：
   * { title, cover, seasons:[{season,label,best,cands,sources}], seasonCount, sources }
   * 有正分结果时丢掉 0 分的簇（假搜索源返回的全库噪声就靠这一步清掉）。
   */
  function buildShows(clusters) {
    // 有强匹配（T0~T5）时，T9 的簇整簇丢掉：假搜索源（zuid/wujin）返回的全库
    // 噪声就是靠这一步清掉的；全部都是 T9 时保留，免得一个词都搜不出来。
    var anyGood = false;
    clusters.forEach(function (c) { if (c.tier <= 5) anyGood = true; });
    var shows = [];
    (clusters || []).forEach(function (c) {
      if (anyGood && c.tier > 5) return;
      var seasons = [];
      (c.groups || []).forEach(function (g) {
        if (!g.best) return;
        seasons.push({
          season: g.season || 0,
          label: g.season ? '第' + g.season + '季' : '',
          best: g.best,
          cands: g.cands || [],
          cover: g.cover || '',
          sources: seasonSources(g),
          tier: g.tier,
          score: g.score
        });
      });
      if (!seasons.length) return;
      // 同一部剧有多季时，没写季数的那条按第一季算（否则会漏第 1 季）
      if (seasons.length > 1) {
        seasons.forEach(function (s) {
          if (!s.season) { s.season = 1; s.label = '第1季'; }
        });
        seasons.sort(function (a, b) { return a.season - b.season; });
      }
      var srcAll = [], seenS = {};
      seasons.forEach(function (s) {
        s.sources.forEach(function (x) {
          if (seenS[x.name]) return;
          seenS[x.name] = 1;
          srcAll.push(x.name);
        });
      });
      var first = seasons[0];
      var title = stripSeasonLabel(String((first.best && first.best.vod_name) || ''));
      shows.push({
        base: c.base,
        title: title || String((first.best && first.best.vod_name) || ''),
        cover: first.cover || '',
        seasons: seasons,
        seasonCount: seasons.length,
        seasonLabels: seasons.map(function (s) { return s.label; }),
        sources: srcAll,
        year: c.year || 0,
        score: c.score,
        best: first.best,
        hasSeasons: seasons.length > 1 || (first.season > 0)
      });
    });
    shows.sort(function (a, b) {
      if (b.score !== a.score) return b.score - a.score;
      if (b.year !== a.year) return b.year - a.year;
      return 0;
    });
    return shows;
  }

  /* ---------------- 别名表 ---------------- */
  function loadAliases() {
    try {
      var raw = sessionStorage.getItem(ALIAS_KEY);
      if (raw) {
        var c = JSON.parse(raw);
        if (c && c.at && Date.now() - c.at < ALIAS_TTL && c.items) return Promise.resolve(c.items);
      }
    } catch (e) {}
    if (!window.LibreTVRemote || typeof window.LibreTVRemote.getJSON !== 'function') return Promise.resolve([]);
    return window.LibreTVRemote.getJSON('aliases.json', 3000, { wait: 1200 }).then(function (d) {
      var items = (d && d.items) || [];
      try { sessionStorage.setItem(ALIAS_KEY, JSON.stringify({ at: Date.now(), items: items })); } catch (e) {}
      return items;
    }).catch(function () { return []; });
  }

  function aliasCanonicals(query, aliases) {
    var q = norm(query);
    var qb = parseSeason(query).base;
    var out = [], seen = {};
    (aliases || []).forEach(function (a) {
      if (!a || !a.title) return;
      var an = norm(a.alias);
      if (an.length < 2) return;
      var hit = q === an || q.indexOf(an) === 0 || (qb && qb.indexOf(an) === 0);
      if (!hit) return;
      var tn = norm(a.title);
      if (!tn || seen[tn]) return;
      seen[tn] = 1;
      out.push({ title: String(a.title), year: a.year ? String(a.year) : '' });
    });
    return out;
  }

  /* ---------------- 豆瓣建议（弱匹配时兜底） ---------------- */
  function randomBid() {
    var s = '';
    var chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
    for (var i = 0; i < 11; i++) s += chars.charAt(Math.floor(Math.random() * chars.length));
    return s;
  }
  function parseSuggest(body) {
    var arr = null;
    try { arr = JSON.parse(body); } catch (e) { return []; }
    if (!Array.isArray(arr)) return [];
    return arr.slice(0, 8).map(function (o) {
      return {
        title: String(o && o.title || ''),
        year: o && o.year ? String(o.year) : '',
        img: o && /^https?:\/\//i.test(String(o.img || '')) ? String(o.img) : ''
      };
    }).filter(function (o) { return o.title; });
  }
  function suggest(query) {
    var key = SUGGEST_KEY + norm(query);
    try {
      var c = JSON.parse(sessionStorage.getItem(key) || 'null');
      if (c && c.at && Date.now() - c.at < SUGGEST_TTL) return Promise.resolve(c.items || []);
    } catch (e) {}
    var url = 'https://movie.douban.com/j/subject_suggest?q=' + encodeURIComponent(query);
    var inv = invokeFn();
    var req;
    if (inv) {
      req = inv('make_http_request', {
        options: {
          url: url,
          method: 'GET',
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
            'Referer': 'https://movie.douban.com/',
            'Cookie': 'bid=' + randomBid()
          },
          timeout_secs: 2
        }
      }).then(function (r) {
        if (r && typeof r.body === 'string' && r.status >= 200 && r.status < 300) return parseSuggest(r.body);
        return [];
      });
    } else {
      req = Promise.resolve([]);
    }
    var timeout = new Promise(function (resolve) { setTimeout(function () { resolve([]); }, 2200); });
    return Promise.race([req, timeout]).catch(function () { return []; }).then(function (items) {
      if (items && items.length) {
        try { sessionStorage.setItem(key, JSON.stringify({ at: Date.now(), items: items })); } catch (e) {}
      }
      log('suggest', query, (items || []).length);
      return items || [];
    });
  }

  window.LVSearchRank = {
    norm: norm,
    parseSeason: parseSeason,
    stripSeasonLabel: stripSeasonLabel,
    dice: dice,
    scoreOne: scoreOne,
    rank: rank,
    buildShows: buildShows,
    loadAliases: loadAliases,
    aliasCanonicals: aliasCanonicals,
    suggest: suggest
  };
  log('ready');
})();

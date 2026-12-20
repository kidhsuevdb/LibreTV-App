/* ============================================================
 * LibreTV 3.9.4 · 搜索相关性排序 + 源/网页合并
 * - 归一化：全角转半角、小写、去空格标点；拆出「第X季 / Season X」
 * - 主体归一：remote/aliases.json（可远程更新）优先，弱匹配时再问豆瓣建议接口
 * - 分档打分：完全同名 > 同主体同季 > 同主体异季 > 前缀 > 包含 > 字面重合
 * - 聚簇：同一主体的各季连续排列，季数升序
 * - 3.9.4：没写季号 = 第1季（同季合并）；网页条目只提供「哪里有」，
 *           不参与播放候选；同档里源优先于网页。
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
  var WEB_PENALTY = 12; /* 同档里网页条目排在源后面，但不至于沉底 */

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

  /* ---------------- 网页条目 ---------------- */
  function isWebItem(item) {
    return /^web:/.test(String(item && item.source_code || ''));
  }

  var _siteTailRe = null, _siteTailSig = '';
  var FALLBACK_SITES = ['麦田影院', 'dmtt', 'omofun', '红果搬运站'];
  function siteTailRe() {
    var names = (window.LVWebSites && typeof window.LVWebSites.names === 'function') ? window.LVWebSites.names() : [];
    if (!names.length) names = FALLBACK_SITES.slice();
    var sig = names.join('|');
    if (sig === _siteTailSig) return _siteTailRe;
    _siteTailSig = sig;
    _siteTailRe = names.length
      ? new RegExp('[-_－—|]\\s*(?:' + sig + ')\\s*$', 'i')
      : null;
    return _siteTailRe;
  }

  /** 网页 suggest 的标题常带 SEO 尾巴，先清掉再参与归并 */
  function cleanWebTitle(title) {
    var s = String(title || '');
    var m = s.match(/《([^》]{1,80})》/);
    if (m) s = m[1];
    s = s.replace(/[《》【】「」]/g, '');
    // 「美剧老友记第七季」「电视剧《X》」这类前缀
    s = s.replace(/^\s*(?:美剧|日剧|韩剧|英剧|泰剧|港剧|台剧|国产剧)\s*[·:：\-]?\s*/, '');
    s = s.replace(/^\s*(?:电视剧|连续剧|动漫|动画|电影|综艺|纪录片|短剧|漫剧)\s*[·:：\-]\s*/, '');
    s = s.replace(/\s*\|\s*[^|]{1,24}$/, ' ');
    s = s.replace(/\s+-\s+[^-]{1,24}$/, ' ');
    // 站名尾巴：「老友记 第七季-麦田影院」。4.0 起从站点清单动态生成，
    // 加站不用再改这里。
    var tail = siteTailRe();
    if (tail) s = s.replace(tail, ' ');
    s = s.replace(/(在线观看|免费观看|免费在线|高清完整版|完整版|高清|全集|手机播放|在线播放|在线|免费|迅雷下载)+/g, ' ');
    s = s.replace(/[-_－—]?\s*第\s*\d{1,4}\s*集\s*$/, ' ');
    s = s.replace(/(\d{1,4})\s*集\s*(全|完结)/g, ' ');
    return s.replace(/\s+/g, ' ').trim();
  }

  /** 只把「原生同名片是剧集类」的纯数字后缀当季，避免把续集电影并进来 */
  function isSeriesType(typeName) {
    return /(剧|动漫|综艺|短剧|动画|纪录片)/.test(String(typeName || ''));
  }

  /**
   * 网页条目挂到原生骨架上：
   * - 去掉「电视剧《X》」「X 动漫」这类前后缀（只在原生确实有 X 时）
   * - 「庆余年2」这种纯数字，只有原生同名片是剧集类才当第二季
   */
  function attachWeb(list) {
    var nativeType = {};
    list.forEach(function (x) {
      if (!x.__lv.isWeb && x.__lv.base) nativeType[x.__lv.base] = String(x.type_name || '');
    });
    list.forEach(function (item) {
      if (!item.__lv.isWeb) return;
      var b = item.__lv.base;
      if (!b) return;
      var m = b.match(/^(.+?)(动漫|动画|电视剧|连续剧|电影|综艺|粤语|国语|tvb版|粤语版|国语版)$/);
      if (m && nativeType[m[1]] != null) { item.__lv.base = m[1]; b = m[1]; }
      m = b.match(/^(电视剧|动漫|电影|综艺)(.+)$/);
      if (m && nativeType[m[2]] != null) { item.__lv.base = m[2]; b = m[2]; }
      if (!item.__lv.season) {
        var d = b.match(/^(.{2,}?)(\d{1,2})$/);
        if (d && nativeType[d[1]] != null && isSeriesType(nativeType[d[1]])) {
          item.__lv.base = d[1];
          item.__lv.season = parseInt(d[2], 10);
          item.__lv.explicit = true;
          item.__lv.label = '第' + item.__lv.season + '季';
        }
      }
    });
  }

  /** 集数：vod_total 优先，其次从 remarks 里抠 */
  function episodesOf(item) {
    var total = parseInt(String(item && item.vod_total || ''), 10);
    if (total > 0) return total;
    var r = String(item && item.vod_remarks || '');
    var m = r.match(/(\d{1,4})\s*-\s*(\d{1,4})\s*集/);
    if (m) return parseInt(m[2], 10) || 0;
    m = r.match(/(\d{1,4})\s*集/);
    return m ? (parseInt(m[1], 10) || 0) : 0;
  }

  function groupCover(g) {
    if (g.bestNative && hasCover(g.bestNative)) return String(g.bestNative.vod_pic);
    if (g.bestWeb && hasCover(g.bestWeb)) return String(g.bestWeb.vod_pic);
    for (var i = 0; i < g.items.length; i++) if (hasCover(g.items[i])) return String(g.items[i].vod_pic);
    return '';
  }

  function groupEpisodes(g) {
    var n = 0;
    for (var i = 0; i < g.items.length; i++) {
      var e = episodesOf(g.items[i]);
      if (e > n) n = e;
    }
    return n;
  }

  /** 查询 → 参照组（原词 + 别名/豆瓣规范名）；rank 和 tierOf 共用 */
  function buildRefs(query, canonicals) {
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
    return refs;
  }

  /** 单条标题的档位（0 最好，9 无关）；给二阶段补搜和空态判断用 */
  function tierOf(title, query, canonicals) {
    var refs = buildRefs(query, canonicals);
    var info = parseSeason(title);
    var best = 9;
    for (var i = 0; i < refs.length; i++) {
      var s = scoreOne(info, refs[i]);
      if (s.tier < best) best = s.tier;
    }
    return best;
  }

  /* 4.3.0：严格命中 = 去掉季号后的片名与查询（或规范名）完全相等。
     不看年份——年份交给 split/折叠；这里只回答「这是不是同一部片」。
     「狂飙之浴血玫瑰」base 不同，返回 false；「无间道」2002/2016 都返回 true。 */
  function strictHitRefs(title, refs) {
    var info = parseSeason(title);
    if (!info.base || !refs) return false;
    for (var i = 0; i < refs.length; i++) {
      if (refs[i].base && info.base === refs[i].base) return true;
    }
    return false;
  }
  function strictHit(title, query, canonicals) {
    return strictHitRefs(title, buildRefs(query, canonicals));
  }

  /* 4.3.0：同名不同作品的拆分维度。类型取大类，年份按 5 年一桶；
     没有年份归 0，不与有年份的合并。 */
  function typeFamily(item) {
    var t = String((item && item.type_name) || '');
    if (/短剧/.test(t)) return '短剧';
    if (/动漫|动画/.test(t)) return '动漫';
    if (/综艺/.test(t)) return '综艺';
    if (/纪录/.test(t)) return '纪录片';
    if (/电影|片/.test(t)) return '电影';
    if (/剧/.test(t)) return '剧集';
    return '其他';
  }
  function yearBucket(item) {
    var y = yearOf(item);
    return y ? Math.floor(y / 5) : 0;
  }
  /* 年份只用来拆「电影/纪录片」；剧集/动漫/综艺/短剧的年份差异多半是季或源标注，
     按年拆会把《进击的巨人》这种长番拆成多张。类型不同仍然拆（无间道电影/剧集）。 */
  function splitKeyOf(item) {
    var fam = typeFamily(item);
    var yb = (fam === '电影' || fam === '纪录片') ? yearBucket(item) : 0;
    return fam + '|' + yb;
  }
  function splitTitleOf(item) {
    var fam = typeFamily(item);
    var y = yearOf(item);
    return fam + (y ? ' ' + y : '');
  }
  function splitOn() {
    try {
      var f = JSON.parse(localStorage.getItem('lvFlags') || '{}') || {};
      return f.split !== false;
    } catch (e) { return true; }
  }

  /* 4.0.2：黄色过滤从旧搜索迁到新流水线（旧 search_module 已不加载） */
  var YELLOW_BANNED = ['伦理片', '福利', '里番动漫', '门事件', '萝莉少女', '制服诱惑', '国产传媒',
    'cosplay', '黑丝诱惑', '无码', '日本无码', '有码', '日本有码', 'SWAG', '网红主播',
    '色情片', '同性片', '福利视频', '福利片'];
  function yellowFilterOn() {
    try { return localStorage.getItem('yellowFilterEnabled') === 'true'; } catch (e) { return false; }
  }
  function notAdultType(item) {
    var tn = String((item && item.type_name) || '');
    if (!tn) return true;
    for (var i = 0; i < YELLOW_BANNED.length; i++) {
      if (tn.indexOf(YELLOW_BANNED[i]) >= 0) return false;
    }
    return true;
  }

  /**
   * 排序 + 聚簇 + 合并
   * @param query 原始查询
   * @param items 搜索结果（会被写入 __lv 字段）
   * @param canonicals [{title, year}] 别名/豆瓣归一后的规范片名
   * @return {groups:[...], shows:[...], topTier, query, refs}
   */
  function rank(query, items, canonicals) {
    var q = parseSeason(query);
    var refs = buildRefs(query, canonicals);

    var list = (items || []).slice();
    if (yellowFilterOn()) list = list.filter(notAdultType);
    list.forEach(function (item) {
      var web = isWebItem(item);
      var title = web ? cleanWebTitle(item && item.vod_name) : String(item && item.vod_name || '');
      var info = parseSeason(title);
      var bestRef = null, bestTier = 9, bestScore = 0;
      refs.forEach(function (ref) {
        var s = scoreOne(info, ref);
        if (s.score > bestScore) { bestScore = s.score; bestTier = s.tier; bestRef = ref; }
      });
      // 加分项：只加分不改档位排序
      if (bestRef && bestRef.year && String(item.vod_year || '') === bestRef.year) bestScore += 20;
      if (isMainRemark(item)) bestScore += 5;
      if (hasCover(item)) bestScore += 5;
      // 同音/近音（老友鸡 → 老友记）：只加一点分，不越档
      if (window.LVQuery && typeof window.LVQuery.soundBonus === 'function') {
        try { bestScore += window.LVQuery.soundBonus(title, query); } catch (eS) {}
      }
      if (web) bestScore -= WEB_PENALTY; /* 同档源优先 */
      item.__lv = {
        score: bestScore,
        tier: bestTier,
        base: info.base || norm(title),
        season: info.season,
        label: info.label,
        explicit: info.season > 0,
        year: yearOf(item),
        isWeb: web,
        title: title,
        /* 4.3.0：非严格命中单独成簇，绝不并进真片卡；补页把衍生条目拉进来时，
           这是「狂飙能搜到，但搜出来不是错的」的最小保险。 */
        strict: strictHitRefs(title, refs)
      };
    });

    attachWeb(list);

    // 同名合并：主体 + 季（没写季号按第1季算，跟显式「第1季」并成一组）
    var map = {}, keys = [];
    list.forEach(function (item) {
      var base = item.__lv.base || norm(item.vod_name);
      var season = item.__lv.season || 1;
      /* 4.3.0：严格命中与「相关/衍生」分两个命名空间。
         非严格条目仍可在自己的 ~ 空间内按片名+季合并，但永远不会并进真片卡。 */
      var k = (item.__lv.strict ? '' : '~') + base + '|' + season;
      var g = map[k];
      if (!g) {
        g = map[k] = {
          key: k, base: base, season: season, explicit: false,
          items: [], web: [], score: -1, nativeScore: -1, webScore: -1,
          tier: 9, bestNative: null, bestWeb: null, best: null,
          strict: false, related: false
        };
        keys.push(k);
      }
      if (item.__lv.isWeb) {
        g.web.push(item);
        if (item.__lv.score > g.webScore) { g.webScore = item.__lv.score; g.bestWeb = item; }
      } else {
        g.items.push(item);
        if (item.__lv.score > g.nativeScore) { g.nativeScore = item.__lv.score; g.bestNative = item; }
      }
      if (item.__lv.strict) g.strict = true;
      if (item.__lv.explicit) g.explicit = true;
      if (item.__lv.tier < g.tier) g.tier = item.__lv.tier;
      if (item.__lv.score > g.score) g.score = item.__lv.score;
    });
    keys.forEach(function (k) {
      var g = map[k];
      if (g) g.related = !g.strict && (g.items.length > 0 || g.web.length > 0);
    });
    /* 4.3.0：同一 base + 季内，按类型大类 / 年份桶再分组。
       无间道 2002 电影与 2016 剧、小城之春 1948/2002 都在这里分开；
       只有同一 base 出现多个桶时才在标题带标签，避免把庆余年 2 季误标。 */
    var doSplit = splitOn();
    var splitMap = {}, splitKeys = [];
    if (doSplit) {
    keys.forEach(function (k) {
      var g = map[k];
      if (!g || !g.items || !g.items.length) {
        if (g) { splitMap[k] = g; splitKeys.push(k); }
        return;
      }
      var buckets = {}, bkeys = [];
      g.items.forEach(function (it) {
        var bk = splitKeyOf(it);
        if (!buckets[bk]) { buckets[bk] = []; bkeys.push(bk); }
        buckets[bk].push(it);
      });
      if (bkeys.length <= 1) {
        g.splitLabel = '';
        g.splitTitle = '';
        g.__wasSplit = false;
        splitMap[k] = g; splitKeys.push(k);
        return;
      }
      bkeys.forEach(function (bk, bi) {
        var ng = {
          key: k + '|' + bk, base: g.base, season: g.season, explicit: g.explicit,
          items: buckets[bk], web: bi === 0 ? (g.web || []).slice() : [],
          score: -1, nativeScore: -1, webScore: -1, tier: 9,
          bestNative: null, bestWeb: null, best: null,
          strict: g.strict, related: g.related, splitLabel: bk,
          splitTitle: splitTitleOf(buckets[bk][0]), __wasSplit: true
        };
        ng.items.forEach(function (it) {
          if (it.__lv.score > ng.nativeScore) { ng.nativeScore = it.__lv.score; ng.bestNative = it; }
          if (it.__lv.tier < ng.tier) ng.tier = it.__lv.tier;
          if (it.__lv.score > ng.score) ng.score = it.__lv.score;
        });
        ng.web.forEach(function (it) {
          if (it.__lv.score > ng.webScore) { ng.webScore = it.__lv.score; ng.bestWeb = it; }
          if (it.__lv.tier < ng.tier) ng.tier = it.__lv.tier;
          if (it.__lv.score > ng.score) ng.score = it.__lv.score;
        });
        ng.best = ng.bestNative || ng.bestWeb;
        splitMap[ng.key] = ng; splitKeys.push(ng.key);
      });
    });
    map = splitMap; keys = splitKeys;
    /* 只有「同一季内确实混了类型/年份」的 base 才打标签：
       无间道的 S2 会按 bucket 并进「剧集」，庆余年的 S1/S2 不会被年份拆开。 */
    var splitBuckets = {};
    keys.forEach(function (k) {
      var g = map[k];
      if (!g || !g.__wasSplit) return;
      var set = splitBuckets[g.base] || (splitBuckets[g.base] = {});
      set[g.splitLabel] = 1;
    });
    keys.forEach(function (k) {
      var g = map[k];
      if (!g || g.__wasSplit) return;
      var b = g.bestNative || g.bestWeb;
      var bk = b ? splitKeyOf(b) : '';
      var set = splitBuckets[g.base];
      if (set && bk && set[bk]) {
        g.splitLabel = bk;
        g.splitTitle = splitTitleOf(b);
      } else {
        g.splitLabel = '';
        g.splitTitle = '';
      }
    });
    }

    keys.forEach(function (k) {
      var g = map[k];
      g.best = g.bestNative || g.bestWeb;
      if (!g.best) return;
      var seen = {};
      g.cands = [];
      g.items.forEach(function (it) {
        var code = String(it.source_code || '');
        if (!code) return;
        var ck = code + '#' + String(it.vod_id || '');
        if (seen[ck]) return;
        seen[ck] = 1;
        g.cands.push({ code: code, vod_id: it.vod_id, name: it.vod_name });
      });
      var seenW = {};
      g.web = g.web.filter(function (it) {
        var nm = String(it.source_name || it.source_code || '');
        if (!nm || seenW[nm]) return false;
        seenW[nm] = 1;
        return true;
      });
      g.cover = groupCover(g);
    });

    // 聚簇：同一主体的各季连续
    var cMap = {}, clusters = [];
    keys.forEach(function (k) {
      var g = map[k];
      if (!g.best) return;
      var ck = (g.strict ? '' : '~') + (g.base || ('@' + k)) + (g.splitTitle ? '#' + g.splitLabel : '');
      var c = cMap[ck];
      if (!c) {
        c = cMap[ck] = {
          key: ck, base: g.base || ('@' + k), related: !g.strict,
          splitLabel: g.splitLabel || '', splitTitle: g.splitTitle || '',
          groups: [], score: -1, year: 0, tier: 9, hasNative: false
        };
        clusters.push(c);
      }
      c.groups.push(g);
      if (g.score > c.score) c.score = g.score;
      if (g.tier < c.tier) c.tier = g.tier;
      if (g.items.length) c.hasNative = true;
      if ((g.bestNative && g.bestNative.__lv.year || 0) > c.year) c.year = g.bestNative.__lv.year;
    });
    clusters.forEach(function (c) {
      // 簇内：季数严格升序；同季里源组排前面
      var good = c.groups.filter(function (g) { return g.tier < 9; });
      if (good.length) c.groups = good;
      c.groups.sort(function (a, b) {
        var as = a.season || 1, bs = b.season || 1;
        if (as !== bs) return as - bs;
        if (a.items.length !== b.items.length) return b.items.length - a.items.length;
        return b.score - a.score;
      });
    });
    clusters.sort(function (a, b) {
      if (!!a.related !== !!b.related) return a.related ? 1 : -1;
      if (b.score !== a.score) return b.score - a.score;
      if (a.hasNative !== b.hasNative) return a.hasNative ? -1 : 1;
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
        g.cover = g.cover || groupCover(g);
        groups.push(g);
      });
    });

    // 别名/豆瓣把「庆余年2」归一成「庆余年 第二季」时，默认季也要跟着走
    var want = { season: q.season || 0 };
    if (!want.season) {
      for (var ri = 0; ri < refs.length; ri++) {
        if (refs[ri].season > 0) { want.season = refs[ri].season; break; }
      }
    }
    var shows = buildShows(clusters, want);
    if (doSplit) shows = foldShows(shows);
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

  /** 一个季的原生源清单（去重，带集数备注）。 */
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

  /** 一个季的网页站清单（去重，只留站名/id，播放走内嵌浏览器）。 */
  function seasonWeb(g) {
    var out = [], seen = {};
    (g.web || []).forEach(function (it) {
      var name = String(it.source_name || it.source_code || '');
      if (!name || seen[name]) return;
      seen[name] = 1;
      out.push({
        name: name,
        code: String(it.source_code || ''),
        vod_id: it.vod_id,
        title: String(it.vod_name || '')
      });
    });
    return out;
  }

  /* 4.3.0：同片不同写法折叠。只折「同一作品」的版本后缀，不折续集：
     - 粤语版/国语版/HD/高清/修复版/完整版/加长版/导演剪辑版
     - 末尾只去一个「1」（英雄本色1 是同一部；英雄本色2 是续集，保留） */
  function foldKeyOf(show) {
    var b = String((show && show.base) || '').replace(/^~/, '');
    b = b.replace(/[（(](?:粤语|国语|粤语版|国语版|hd|高清|修复版|完整版|加长版|导演剪辑版)[）)]/gi, '');
    b = b.replace(/(?:粤语版|国语版|粤语|国语|hd|高清|修复版|完整版|加长版|导演剪辑版)$/i, '');
    b = b.replace(/1$/, '');
    return b;
  }
  /* 4.3.0-TV：判断这个名字是否本来就是「某某版本」写法。
     是的话，它和同名主卡之间年份不同也允许折叠（英雄本色 1986 / 英雄本色粤语 2017），
     否则会各出一张卡、还丢「另有 N 版」。 */
  function hadVersionSuffix(show) {
    var b = String((show && show.base) || '').replace(/^~/, '');
    return /(?:粤语版|国语版|粤语|国语|hd|高清|修复版|完整版|加长版|导演剪辑版)$/i.test(b)
      || /[（(](?:粤语|国语|hd|高清|修复版|完整版|加长版|导演剪辑版)[）)]/i.test(b);
  }
  function foldShows(shows) {
    var by = {}, order = [];
    (shows || []).forEach(function (s) {
      if (!s) return;
      var k = foldKeyOf(s);
      if (!by[k]) { by[k] = []; order.push(k); }
      by[k].push(s);
    });
    var drop = {};
    order.forEach(function (k) {
      var arr = by[k];
      if (arr.length < 2) return;
      /* 只有真片卡存在时才折；全是衍生卡的组不折，避免把「狂飙之…」并成一坨。 */
      var strict = arr.filter(function (s) { return !s.related; });
      if (!strict.length) return;
      var anchor = strict[0];
      var fam = typeFamily(anchor.best);
      var yb = yearBucket(anchor.best);
      var same = arr.filter(function (s) {
        if (typeFamily(s.best) !== fam) return false;
        if (yearBucket(s.best) === yb) return true;
        /* 版本后缀写法（粤语/国语/HD…）与主卡合并，不受 5 年桶限制 */
        return !!window.__TV_MODE && (hadVersionSuffix(s) || hadVersionSuffix(anchor));
      });
      if (same.length < 2) return;
      same.sort(function (a, b) {
        if (!!a.related !== !!b.related) return a.related ? 1 : -1;
        if ((a.title || '').length !== (b.title || '').length) return (a.title || '').length - (b.title || '').length;
        return (b.score || 0) - (a.score || 0);
      });
      var keep = same[0];
      keep.altCount = same.length - 1;
      keep.altTitles = same.slice(1).map(function (s) { return s.title; });
      same.slice(1).forEach(function (s) { drop[s.base + '|' + s.title] = 1; });
    });
    return (shows || []).filter(function (s) { return !drop[s.base + '|' + s.title]; });
  }

  /**
   * 把「主体 → 各季」的簇摊平成搜索结果要的一张卡：
   * { title, cover, seasons:[{season,label,best,bestNative,cands,sources,web,episodes,hasNative}],
   *   seasonCount, sources, webSites, episodes, episodesUnknown, hasNative, hasWeb }
   */
  function buildShows(clusters, q) {
    var shows = [];
    (clusters || []).forEach(function (c) {
      // 3.9.5：无关项一律不上屏。以前「一部相关都没有」时会把 42 条
      // 只沾「第二季」的杂项全倒出来，等于让用户自己捞。
      if (c.tier > 5) return;
      var seasons = [];
      (c.groups || []).forEach(function (g) {
        if (!g.best) return;
        seasons.push({
          season: g.season || 1,
          label: '第' + (g.season || 1) + '季',
          explicit: !!g.explicit,
          best: g.bestNative || g.best,
          bestNative: g.bestNative || null,
          bestWeb: g.bestWeb || null,
          cands: g.cands || [],
          cover: g.cover || '',
          sources: seasonSources(g),
          web: seasonWeb(g),
          episodes: groupEpisodes(g),
          hasNative: !!(g.items && g.items.length),
          strict: !!g.strict,
          tier: g.tier,
          score: g.score
        });
      });
      if (!seasons.length) return;
      seasons.sort(function (a, b) { return a.season - b.season; });
      var first = seasons[0];
      var titleSource = String(
        (first.bestNative && first.bestNative.vod_name) ||
        (first.bestWeb && first.bestWeb.__lv && first.bestWeb.__lv.title) ||
        (first.best && first.best.__lv && first.best.__lv.title) ||
        (first.best && first.best.vod_name) || ''
      );
      var baseTitle = stripSeasonLabel(titleSource) || titleSource;
      var single = seasons.length === 1;
      var title = baseTitle;
      if (single && first.season > 1) title = baseTitle + ' ' + first.label;
      if (c.splitTitle) title = title + '（' + c.splitTitle + '）';

      var srcAll = [], seenS = {}, webAll = [], seenW = {};
      var episodes = 0, unknown = false;
      var hasNative = false, hasWeb = false, related = true;
      seasons.forEach(function (s) {
        if (s.strict) related = false;
        s.sources.forEach(function (x) {
          if (x.name && !seenS[x.name]) { seenS[x.name] = 1; srcAll.push(x.name); }
        });
        s.web.forEach(function (x) {
          if (x.name && !seenW[x.name]) { seenW[x.name] = 1; webAll.push(x.name); }
        });
        if (s.hasNative) hasNative = true;
        if (s.web.length) hasWeb = true;
        if (s.episodes > 0) episodes += s.episodes; else unknown = true;
      });

      var defaultIdx = -1;
      if (q && q.season > 0) {
        for (var i = 0; i < seasons.length; i++) if (seasons[i].season === q.season) defaultIdx = i;
      }
      if (defaultIdx < 0) {
        for (var j = 0; j < seasons.length; j++) if (seasons[j].hasNative) { defaultIdx = j; break; }
      }
      if (defaultIdx < 0) defaultIdx = 0;

      shows.push({
        base: (c.related ? '~' : '') + c.base + (c.splitTitle ? '#' + c.splitLabel : ''),
        title: title || String((first.best && first.best.vod_name) || ''),
        cover: first.cover || '',
        seasons: seasons,
        seasonCount: seasons.length,
        seasonLabels: seasons.map(function (s) { return s.label; }),
        sources: srcAll,
        webSites: webAll,
        episodes: episodes,
        episodesUnknown: unknown,
        hasNative: hasNative,
        hasWeb: hasWeb,
        related: related,
        /* 4.4.5：T4 只是「可能是」，由搜索层独立卡展示；不并进严格命中的真片。 */
        possible: !!related && c.tier === 4,
        defaultSeason: defaultIdx,
        year: c.year || 0,
        score: c.score,
        tier: c.tier,
        best: first.bestNative || first.best,
        hasSeasons: seasons.length > 1 || first.explicit
      });
    });
    shows.sort(function (a, b) {
      if (!!a.related !== !!b.related) return a.related ? 1 : -1;
      if (b.score !== a.score) return b.score - a.score;
      if (a.hasNative !== b.hasNative) return a.hasNative ? -1 : 1;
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
    cleanWebTitle: cleanWebTitle,
    episodesOf: episodesOf,
    dice: dice,
    scoreOne: scoreOne,
    buildRefs: buildRefs,
    tierOf: tierOf,
    strictHit: strictHit,
    strictHitRefs: strictHitRefs,
    typeFamily: typeFamily,
    yearBucket: yearBucket,
    rank: rank,
    buildShows: buildShows,
    loadAliases: loadAliases,
    aliasCanonicals: aliasCanonicals,
    suggest: suggest
  };
  log('ready');
})();

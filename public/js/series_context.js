/* ============================================================
 * 4.4.3 · 作品级季状态
 *
 * 搜索页把同一部作品的各季合并成一张卡，但首页、历史、裸详情等入口
 * 只拿得到一条源记录。这里把这些入口统一补成「作品 → 季」：
 *   - 一个入口拿着片名/源/id 来问，返回这个作品的季列表；
 *   - 季列表与搜索结果共用同一个 show 结构；
 *   - 打开某一季时统一走 lvOpenShowAt，绝不把「当前是第几季」丢掉。
 *
 * 解析在后台进行，不阻塞详情首屏；解析不到多季就保持原来的单片详情。
 * 兼容 Chromium 74：不用可选链、空值合并、箭头函数。
 * ============================================================ */
(function () {
  'use strict';
  if (window.LVSeries) return;

  var CACHE_MS = 5 * 60 * 1000;
  var cache = {};
  var pending = {};

  function cleanTitle(title) {
    var t = String(title || '').trim();
    try {
      if (window.LVSearchRank && LVSearchRank.stripSeasonLabel) {
        var b = String(LVSearchRank.stripSeasonLabel(t) || '').trim();
        if (b) t = b;
      }
    } catch (e) {}
    return t;
  }

  function seasonNoOf(title) {
    try {
      if (window.LVSearchRank && LVSearchRank.parseSeason) {
        return LVSearchRank.parseSeason(String(title || '')).season || 0;
      }
    } catch (e) {}
    return 0;
  }

  function hasCand(season, source, id) {
    if (!season || !season.cands || !season.cands.length) return false;
    var sourceCode = String(source || '');
    var vodId = String(id || '');
    for (var i = 0; i < season.cands.length; i++) {
      var c = season.cands[i] || {};
      if (String(c.source_code || c.code || '') !== sourceCode) continue;
      if (!vodId || String(c.vod_id || '') === vodId) return true;
    }
    return false;
  }

  function findShow(shows, title, source, id) {
    if (!shows || !shows.length) return null;
    var i, j;
    /* 1) 有源/id 时先按候选源认，标题只是别名也能认回同一部作品 */
    if (source || id) {
      for (i = 0; i < shows.length; i++) {
        var ss = shows[i].seasons || [];
        for (j = 0; j < ss.length; j++) {
          if (hasCand(ss[j], source, id)) return shows[i];
        }
      }
    }
    /* 2) 再按去掉季号后的标题认 */
    var want = '';
    try { want = (window.LVSearchRank && LVSearchRank.norm) ? LVSearchRank.norm(cleanTitle(title)) : cleanTitle(title); } catch (e) { want = cleanTitle(title); }
    for (i = 0; i < shows.length; i++) {
      var got = '';
      try { got = (window.LVSearchRank && LVSearchRank.norm) ? LVSearchRank.norm(shows[i].title || '') : String(shows[i].title || ''); } catch (e2) { got = String(shows[i].title || ''); }
      if (got && want && got === want) return shows[i];
    }
    return null;
  }

  function pickSeasonIndex(show, title, source, id, explicitSeason) {
    if (!show || !show.seasons || !show.seasons.length) return -1;
    var sn = Number(explicitSeason || 0) || seasonNoOf(title);
    var i;
    if (sn > 0) {
      for (i = 0; i < show.seasons.length; i++) {
        if (Number(show.seasons[i].season || 0) === sn) return i;
      }
    }
    if (source || id) {
      for (i = 0; i < show.seasons.length; i++) {
        if (hasCand(show.seasons[i], source, id)) return i;
      }
    }
    if (show.seasons.length === 1) return 0;
    return -1;
  }

  function sourceBackends() {
    try {
      if (typeof lvBuildBackends !== 'function') return [];
      return lvBuildBackends().filter(function (b) { return b && b.kind === 'src' && b.base; });
    } catch (e) { return []; }
  }

  /**
   * 按片名补全「作品 → 各季」，结果缓存在内存里。
   * opts: {source, id, title, season}
   * 返回 Promise<show|null>。
   */
  function resolve(title, opts) {
    opts = opts || {};
    var q = cleanTitle(title);
    if (!q) return Promise.resolve(null);
    var now = Date.now();
    var hit = cache[q];
    if (hit && (now - hit.at) < CACHE_MS) return Promise.resolve(hit.show);
    if (pending[q]) return pending[q];

    var backends = sourceBackends();
    if (!backends.length || typeof lvFetchSource !== 'function' || !window.LVSearchRank) {
      return Promise.resolve(null);
    }

    var jobs = backends.map(function (b) {
      return lvFetchSource(b, q, 1).then(function (r) {
        return (r && r.items) || [];
      }).catch(function () { return []; });
    });

    pending[q] = Promise.all(jobs).then(function (lists) {
      var items = [];
      for (var i = 0; i < lists.length; i++) {
        for (var j = 0; j < lists[i].length; j++) items.push(lists[i][j]);
      }
      var ranked = null;
      try { ranked = LVSearchRank.rank(q, items, []); } catch (e) { ranked = null; }
      var show = findShow((ranked && ranked.shows) || [], title, opts.source, opts.id);
      cache[q] = { at: Date.now(), show: show || null };
      delete pending[q];
      return show || null;
    }, function () {
      delete pending[q];
      return null;
    });
    return pending[q];
  }

  function register(show) {
    if (!show) return -1;
    var list = window.LVSEARCH_SHOWS || (window.LVSEARCH_SHOWS = []);
    var idx = list.indexOf(show);
    if (idx < 0) {
      idx = list.length;
      list.push(show);
    }
    return idx;
  }

  function openShow(show, si) {
    if (!show || !show.seasons || !show.seasons.length) return;
    var idx = register(show);
    if (typeof window.lvOpenShowAt === 'function') window.lvOpenShowAt(idx, si);
  }

  function openResolved(show, title, opts) {
    if (!show || !show.seasons || !show.seasons.length) return false;
    var si = pickSeasonIndex(show, title, opts && opts.source, opts && opts.id, opts && opts.season);
    if (si < 0) si = show.defaultSeason || 0;
    openShow(show, si);
    return true;
  }

  window.LVSeries = {
    cleanTitle: cleanTitle,
    resolve: resolve,
    register: register,
    openShow: openShow,
    openResolved: openResolved,
    pickSeasonIndex: pickSeasonIndex,
    findShow: findShow
  };
})();

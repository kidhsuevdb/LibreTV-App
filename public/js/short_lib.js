/* ============================================================
 * short_lib.js —— 短剧 / AI漫剧 片库
 * 数据：remote/shorts.json（scripts/shorts.mjs 每天 08:00 预生成）
 * 为什么要单独一份：豆瓣没有 AI漫剧（实测 0 条），短剧 tag 只 20 条还混杂，
 * 这两个类目只存在于资源站的分类库里。
 * 兼容 Chromium 74。
 * ============================================================ */
(function () {
  'use strict';

  var OWNER = 'kidhsuevdb';
  var REPO = 'LibreTV-App';
  var BRANCH = 'main';
  var RAW = 'https://raw.githubusercontent.com/' + OWNER + '/' + REPO + '/' + BRANCH + '/remote/';
  var MIRRORS = ['./remote/', RAW, 'https://ghfast.top/' + RAW, 'https://gh-proxy.com/' + RAW];
  var K_CACHE = 'lvShortLib';
  var MAX_AGE_DAYS = 3; // 缓存最多认三天，之后必须联网

  var D = null;        // { genres:[{key,label,items}], manju:[], recent:[] }
  var loading = null;
  var lastDate = '';

  function today() {
    var bj = new Date(Date.now() + 8 * 3600 * 1000);
    return bj.toISOString().slice(0, 10);
  }

  function readCache() {
    try {
      var c = JSON.parse(localStorage.getItem(K_CACHE) || 'null');
      if (!c || !c.data || !c.data.genres) return null;
      var age = (Date.now() - (c.ts || 0)) / 86400000;
      if (age > MAX_AGE_DAYS) return null;
      return c.data;
    } catch (e) {
      return null;
    }
  }

  function writeCache(data) {
    try {
      localStorage.setItem(K_CACHE, JSON.stringify({ ts: Date.now(), date: data.date || '', data: data }));
    } catch (e) {}
  }

  function fetchLib() {
    if (window.LibreTVRemote && typeof window.LibreTVRemote.getJSON === 'function') {
      return window.LibreTVRemote.getJSON('shorts.json', 8000, { mirrors: MIRRORS });
    }
    return new Promise(function (resolve) {
      var idx = 0;
      function next() {
        if (idx >= MIRRORS.length) return resolve(null);
        var url = MIRRORS[idx++] + 'shorts.json?t=' + Date.now();
        var ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
        var timer = ctl ? setTimeout(function () { ctl.abort(); }, 8000) : null;
        fetch(url, ctl ? { signal: ctl.signal, cache: 'no-store' } : { cache: 'no-store' })
          .then(function (r) {
            if (timer) clearTimeout(timer);
            return r.ok ? r.json() : null;
          })
          .then(function (j) {
            if (j && j.genres && j.genres.length) resolve(j);
            else next();
          })
          .catch(function () {
            if (timer) clearTimeout(timer);
            next();
          });
      }
      next();
    });
  }

  function norm(s) {
    return String(s || '').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');
  }

  /* 同名去重：短剧跨源重复率很高，留更新更近的那条 */
  function dedupe(list) {
    var seen = {};
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var it = list[i];
      if (!it || !it.t) continue;
      var k = norm(it.t);
      if (!k || seen[k]) continue;
      seen[k] = 1;
      out.push(it);
    }
    return out;
  }

  function byTime(a, b) {
    if (a.u === b.u) return 0;
    return a.u > b.u ? -1 : 1;
  }

  var LVShort = (window.LVShort = {
    loading: false,

    load: function () {
      if (D) return Promise.resolve(D);
      if (loading) return loading;
      var cached = readCache();
      if (cached) {
        D = cached;
        lastDate = D.date || '';
      }
      LVShort.loading = true;
      loading = fetchLib()
        .then(function (data) {
          if (data && data.genres && data.genres.length) {
            D = data;
            lastDate = data.date || '';
            writeCache(data);
          }
          LVShort.loading = false;
          return D;
        })
        .catch(function () {
          LVShort.loading = false;
          return D;
        });
      return loading;
    },

    ready: function () {
      return !!D;
    },

    date: function () {
      return lastDate;
    },

    /* kind: 'short' | 'manju'；genreKey 空 = 该形态全部；year 空 = 不限 */
    list: function (kind, genreKey, year, sort) {
      if (!D) return [];
      var out = [];

      if (kind === 'manju') {
        out = (D.manju || []).slice();
      } else if (genreKey) {
        for (var i = 0; i < D.genres.length; i++) {
          if (D.genres[i].key === genreKey) {
            out = (D.genres[i].items || []).slice();
            break;
          }
        }
      } else {
        /* 全部短剧 = 父类新片池 + 各题材桶，去重后按更新排 */
        var all = (D.recent || []).slice();
        for (var j = 0; j < D.genres.length; j++) all = all.concat(D.genres[j].items || []);
        out = dedupe(all);
      }

      if (year) {
        var ys = String(year);
        out = out.filter(function (x) {
          return String(x.y || '') === ys;
        });
      }

      if (sort === 'done') {
        out.sort(function (a, b) {
          var da = /完结|全集/.test(a.r || '') ? 1 : 0;
          var db = /完结|全集/.test(b.r || '') ? 1 : 0;
          if (da !== db) return db - da;
          return byTime(a, b);
        });
      } else {
        out.sort(byTime);
      }
      return out;
    },

    /* 主源 + 备选源里挑第一个本机可达的 */
    pick: function (it) {
      var main = { s: it.s, id: it.id };
      if (!window.LVReach) return main;
      var cands = [main].concat(it.a || []);
      for (var i = 0; i < cands.length; i++) {
        if (window.LVReach.status(cands[i].s) === 'ok') return cands[i];
      }
      return main;
    },

    /* 3.9.5：所有卡片统一「先到搜索页现场搜」，不再直开裸详情。
       短剧没有豆瓣条目，搜不到时搜索页会用 __lvSearchHint 给出「直接打开」兜底；
       真正打开选集仍然走原来的 showDetails，播放逻辑没变。 */
    openItem: function (it) {
      var pick = LVShort.pick(it || {});
      LVShort.open(pick.id, pick.s, String((it && it.t) || ''));
    },

    /* 兜底直开：搜索页空态里的「直接打开」调这里 */
    openDirect: function (it) {
      var title = String((it && it.t) || '');
      var id = String((it && it.id) || '');
      var src = String((it && it.s) || (it && it.source) || '');
      if (window.showDetails) {
        window.showDetails(id, title, src);
      } else if (typeof window.fillAndSearchWithDouban === 'function') {
        window.fillAndSearchWithDouban(title);
      }
    },

    /* 兼容旧入口：先记下提示，再走搜索 */
    open: function (id, src, title) {
      window.__lvSearchHint = { title: String(title || ''), id: String(id || ''), source: String(src || '') };
      if (typeof window.fillAndSearchWithDouban === 'function') {
        window.fillAndSearchWithDouban(String(title || ''));
      } else {
        LVShort.openDirect(window.__lvSearchHint);
      }
    },

    norm: norm
  });

  window.lvShortOpen = function (id, src, title) {
    LVShort.open(id, src, title);
  };
  window.lvShortOpenObj = function (it) {
    LVShort.openItem(it || {});
  };
})();

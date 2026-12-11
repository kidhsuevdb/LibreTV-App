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

    /* 点卡片：有 showDetails 就直接进选集，短剧没豆瓣条目，绕搜索会多一次失败。
       主源和备选全不可达时，才在可达的同池源里按片名找一次（与换源同一条搜索逻辑）。 */
    openItem: function (it) {
      var title = String(it.t || '');
      var doOpen = function (i, s) {
        if (typeof window.showDetails === 'function') {
          window.showDetails(String(i || ''), title, String(s || ''));
        } else if (typeof window.fillAndSearchWithDouban === 'function') {
          window.fillAndSearchWithDouban(title);
        }
      };
      var pick = LVShort.pick(it);
      if (!window.LVReach || !window.LVReach.allBad([it.s].concat((it.a || []).map(function (x) { return x.s; })))) {
        doOpen(pick.id, pick.s);
        return;
      }
      var pool = ['jyzy', 'guangsu', 'huya', 'hhzy', 'subo', 'zuid', 'baidu', 'wujin', 'zy360', 'mdzy', 'hongniu', 'iqiyi'];
      var cands = pool.filter(function (k) {
        return window.LVReach.status(k) === 'ok';
      }).slice(0, 3);
      if (!cands.length) { doOpen(it.id, it.s); return; }
      var i = 0;
      (function next() {
        if (i >= cands.length) { doOpen(it.id, it.s); return; }
        var k = cands[i++];
        window.LVReach.search(k, title).then(function (hit) {
          if (hit) {
            if (typeof window.showToast === 'function') window.showToast('主源连不上，已换到 ' + k, 'info');
            doOpen(hit.id, hit.s);
          } else next();
        });
      })();
    },

    /* 兼容旧入口 */
    open: function (id, src, title) {
      LVShort.openItem({ id: id, s: src, t: title });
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

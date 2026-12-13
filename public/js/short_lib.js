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
  /* 4.3.2：本地快照优先（构建时把 remote/ 打进包），再走镜像。
     以前这里没有 jsDelivr，而 LibreTVRemote.getJSON 的默认总等待只有 2.5s，
     shorts.json 却有 306KB —— 冷装必然拿不到，只剩「检查网络」四个字。 */
  var MIRRORS = [
    './remote/',
    'https://cdn.jsdelivr.net/gh/' + OWNER + '/' + REPO + '@' + BRANCH + '/remote/',
    'https://ghfast.top/' + RAW,
    'https://gh-proxy.com/' + RAW,
    RAW
  ];
  var REMOTE_MIRRORS = MIRRORS.slice(1); // 本地快照单独走 fetchLocal，远端只用镜像
  var K_CACHE = 'lvShortLib';
  /* 缓存不再「过期即丢」：超过这个天数标成旧数据但仍然用它，联网成功后自然替换 */
  var STALE_DAYS = 45;
  var WAIT_MS = 12000;

  var D = null;        // { genres:[{key,label,items}], manju:[], recent:[] }
  var loading = null;
  var refreshing = false;
  var lastDate = '';
  var srcKind = '';    // bundle | net | cache
  var failAt = 0;

  function today() {
    var bj = new Date(Date.now() + 8 * 3600 * 1000);
    return bj.toISOString().slice(0, 10);
  }

  function readCache() {
    try {
      var c = JSON.parse(localStorage.getItem(K_CACHE) || 'null');
      if (!c || !c.data || !c.data.genres || !c.data.genres.length) return null;
      var age = (Date.now() - (c.ts || 0)) / 86400000;
      return { data: c.data, stale: age > STALE_DAYS, age: age };
    } catch (e) {
      return null;
    }
  }

  function writeCache(data) {
    try {
      localStorage.setItem(K_CACHE, JSON.stringify({ ts: Date.now(), date: data.date || '', data: data }));
    } catch (e) {}
  }

  /* 安装包里带的那份（构建期注入 public/remote/）。同源读取，几十毫秒，
     拿到就能上屏；远端刷新在后台做，不挡首屏。 */
  function fetchLocal() {
    return new Promise(function (resolve) {
      try {
        fetch('./remote/shorts.json', { cache: 'no-store' })
          .then(function (r) { return r && r.ok ? r.json() : null; })
          .then(function (j) { resolve(j && j.genres && j.genres.length ? j : null); })
          .catch(function () { resolve(null); });
      } catch (e) { resolve(null); }
    });
  }

  function fetchRemote() {
    if (window.LibreTVRemote && typeof window.LibreTVRemote.getJSON === 'function') {
      /* wait 必须显式给：默认 2.5s 是给小配置文件的，306KB 的片库等不到 */
      return window.LibreTVRemote.getJSON('shorts.json', 10000, { mirrors: REMOTE_MIRRORS, wait: WAIT_MS });
    }
    return new Promise(function (resolve) {
      var idx = 0;
      function next() {
        if (idx >= REMOTE_MIRRORS.length) return resolve(null);
        var url = REMOTE_MIRRORS[idx++] + 'shorts.json?t=' + Date.now();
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

  function refresh() {
    if (refreshing) return;
    refreshing = true;
    fetchRemote().then(function (data) {
      refreshing = false;
      if (data && data.genres && data.genres.length) {
        D = data;
        lastDate = data.date || '';
        srcKind = 'net';
        writeCache(data);
      } else {
        failAt = Date.now();
      }
    }).catch(function () {
      refreshing = false;
      failAt = Date.now();
    });
  }

  var LVShort = (window.LVShort = {
    loading: false,

    load: function () {
      if (D) return Promise.resolve(D);
      if (loading) return loading;
      var cached = readCache();
      if (cached) {
        /* 有缓存就先上屏，网络刷新放后台：首屏不再等 12s */
        D = cached.data;
        lastDate = D.date || '';
        srcKind = 'cache';
        refresh();
        return Promise.resolve(D);
      }
      LVShort.loading = true;
      loading = fetchLocal().then(function (local) {
        if (local) {
          D = local;
          lastDate = local.date || '';
          srcKind = 'bundle';
          writeCache(local);
          refresh();
          LVShort.loading = false;
          return D;
        }
        return fetchRemote().then(function (data) {
          if (data && data.genres && data.genres.length) {
            D = data;
            lastDate = data.date || '';
            srcKind = 'net';
            writeCache(data);
          } else {
            failAt = Date.now();
          }
          LVShort.loading = false;
          return D;
        });
      }).catch(function () {
        LVShort.loading = false;
        failAt = Date.now();
        return D;
      });
      return loading;
    },

    /* 强制重拉（空态「重试」/下拉刷新） */
    reload: function () {
      D = null;
      loading = null;
      LVShort.loading = true;
      return fetchLocal().then(function (loc) {
        if (loc) { D = loc; lastDate = loc.date || ''; srcKind = 'bundle'; writeCache(loc); return loc; }
        return fetchRemote();
      }).then(function (data) {
        LVShort.loading = false;
        if (data && data.genres && data.genres.length) {
          D = data;
          lastDate = data.date || '';
          srcKind = 'net';
          writeCache(data);
          return D;
        }
        failAt = Date.now();
        return null;
      }).catch(function () {
        LVShort.loading = false;
        failAt = Date.now();
        return null;
      });
    },

    /* 数据来源/日期：空态和片库头部用来说清「这是哪天的库」 */
    meta: function () {
      return { date: lastDate, src: srcKind, failedAt: failAt };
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

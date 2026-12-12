/* ============================================================
 * 网页站目录（4.0）
 *
 * 两条来源：
 *   1. 云端 remote/web_catalog.json（每天抓，兜底）
 *   2. 本地：按你当前启用的网页站现场抓首页一批（缓存 6 小时）
 *      —— 这样你在设置里加/删站点，片库和首页会跟着变
 *
 * 片库把这份目录并进海报墙：不标来源、不区分源/网页，
 * 点一张卡 = 用片名去搜索，后面的双模式详情照常走。
 * 只在「没选题材/地区/属性」的默认视图里并入：网页目录没有
 * 豆瓣那套题材/地区字段，硬塞进筛选结果会驴唇不对马嘴。
 * ============================================================ */
(function () {
  'use strict';
  if (window.LVWebCatalog) return;

  var KEY = 'lvWebCatalogV2';
  var TTL = 6 * 3600 * 1000;
  var PAGE = 60;
  var _p = null, _items = null, _meta = null;

  function log() {
    try { console.log.apply(console, ['[webcat]'].concat([].slice.call(arguments))); } catch (e) {}
  }
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function norm(s) {
    return String(s || '').toLowerCase().replace(/[^0-9a-z\u3400-\u9fff]+/g, '');
  }
  function titleKey(x) {
    return norm(x && x.t) + '#' + String((x && x.y) || '');
  }

  function loadRemote() {
    if (window.LibreTVRemote && typeof window.LibreTVRemote.getJSON === 'function') {
      return window.LibreTVRemote.getJSON('web_catalog.json', 6000, { wait: 2000 });
    }
    return Promise.resolve(null);
  }
  function loadLocal() {
    if (window.LVWebSites && typeof window.LVWebSites.localCatalog === 'function') {
      return window.LVWebSites.localCatalog().catch(function () { return []; });
    }
    return Promise.resolve([]);
  }

  function merge(remote, local) {
    var out = [], seen = {};
    function push(list, fromLocal) {
      for (var i = 0; i < (list || []).length; i++) {
        var x = list[i];
        if (!x || !x.t) continue;
        var k = titleKey(x);
        if (seen[k]) {
          /* 本地这份更新，优先用本地的封面/时间 */
          if (fromLocal && x.c) {
            for (var j = 0; j < out.length; j++) {
              if (titleKey(out[j]) === k && !out[j].c) { out[j].c = x.c; break; }
            }
          }
          continue;
        }
        seen[k] = 1;
        out.push(x);
      }
    }
    push(remote, false);
    push(local, true);
    return out;
  }

  function ready() {
    if (_items) return Promise.resolve(_items);
    if (_p) return _p;
    var cached = null;
    try {
      var c = JSON.parse(sessionStorage.getItem(KEY) || 'null');
      if (c && c.at && Date.now() - c.at < TTL && c.items) cached = c;
    } catch (e) {}

    _p = Promise.all([
      loadRemote().catch(function () { return null; }),
      loadLocal().catch(function () { return []; })
    ]).then(function (r) {
      var remote = (r[0] && r[0].items) || (cached ? cached.items : []);
      var local = r[1] || [];
      _items = merge(remote, local);
      _meta = {
        at: (r[0] && r[0].at) || '',
        sites: (r[0] && r[0].sites) || [],
        local: local.length,
        total: _items.length
      };
      try { sessionStorage.setItem(KEY, JSON.stringify({ at: Date.now(), items: _items, meta: _meta })); } catch (e) {}
      log('loaded', _items.length, 'local', local.length);
      return _items;
    }).catch(function () {
      _items = [];
      return _items;
    });
    return _p;
  }

  /** 目录的覆盖率信息（抓取时间 / 每站条数），给空态文案用 */
  function meta() { return _meta; }

  function formsOf(key) {
    if (key === 'all') return ['movie', 'tv'];
    if (key === 'manju') return ['manju', 'short'];
    return [key];
  }

  function card(it) {
    var el = document.createElement('div');
    el.className = 'card-hover bg-[#111] rounded-lg overflow-hidden cursor-pointer h-full shadow-sm hover:shadow-md flex flex-col';
    el.setAttribute('data-title', String(it.t || ''));
    el.setAttribute('data-web-cat', '1');
    el.onclick = function () {
      if (typeof fillAndSearchWithDouban === 'function') fillAndSearchWithDouban(it.t);
    };

    var box = document.createElement('div');
    box.className = 'relative w-full aspect-[2/3] overflow-hidden bg-[#151515]';
    var cover = String(it.c || '');
    if (window.LVCover && cover) box.innerHTML = window.LVCover.img(cover, it.t);
    else if (cover) box.innerHTML = '<img loading="lazy" referrerpolicy="no-referrer" src="' + esc(cover) + '" alt="" class="w-full h-full object-cover">';
    else box.innerHTML = '<div class="w-full h-full flex items-center justify-center text-3xl text-gray-700">' + esc(String(it.t || '?').charAt(0)) + '</div>';

    var body = document.createElement('div');
    body.className = 'p-2 text-center bg-[#111]';
    var h = document.createElement('h3');
    h.className = 'text-sm text-white truncate';
    h.title = it.t || '';
    h.textContent = it.t || '';
    var metaEl = document.createElement('div');
    metaEl.className = 'text-xs text-gray-500 mt-1 truncate';
    var bits = [];
    if (it.y) bits.push(String(it.y));
    if (it.u) bits.push('更新 ' + String(it.u).slice(5));
    metaEl.textContent = bits.join(' · ');
    body.appendChild(h);
    body.appendChild(metaEl);

    el.appendChild(box);
    el.appendChild(body);
    return el;
  }

  function filterList(items, seg, grid) {
    var st = window.filterV3State || {};
    var have = {};
    var cards = grid.querySelectorAll('[data-title]');
    for (var i = 0; i < cards.length; i++) {
      var t = cards[i].getAttribute('data-title');
      if (t) have[norm(t)] = 1;
    }
    var forms = formsOf(seg && seg.key);
    var list = [];
    for (var j = 0; j < items.length; j++) {
      var x = items[j];
      if (!x || !x.t) continue;
      if (forms.indexOf(String(x.k || 'tv')) < 0) continue;
      if (st.year && String(x.y || '') !== String(st.year)) continue;
      var k = norm(x.t);
      if (!k || have[k]) continue;
      have[k] = 1;
      list.push(x);
    }
    list.sort(function (a, b) { return String(b.u || '').localeCompare(String(a.u || '')); });
    return list;
  }

  function footerBtn(grid, text, onClick) {
    var b = grid.querySelector('[data-web-more]');
    if (!b) {
      b = document.createElement('button');
      b.type = 'button';
      b.setAttribute('data-web-more', '1');
      b.style.gridColumn = '1 / -1';
      b.className = 'mx-auto mt-2 mb-2 px-4 py-2 rounded-md border border-[#2d3748] text-sm text-gray-300';
      grid.appendChild(b);
    }
    b.textContent = text;
    b.onclick = onClick;
    return b;
  }

  /**
   * 把网页目录并进某个片库段。
   * 分页：每次 60 条；底部「再看 60 部网页片」自己翻，
   * 不占用豆瓣的「加载更多」。
   * @param grid 段落的 display:contents 舞台
   * @param seg  { key, label, kind }
   */
  function appendTo(grid, seg) {
    if (!grid || !seg) return;
    var st = window.filterV3State || {};
    if (st.genre || st.country || st.sgenre) return;
    if (st.attrs && st.attrs.length) return;

    var token = (grid.__lvWebToken || 0) + 1;
    grid.__lvWebToken = token;

    ready().then(function (items) {
      if (!items || !items.length) {
        if (grid.__lvWebEmptyDone) return;
        grid.__lvWebEmptyDone = 1;
        var note = document.createElement('div');
        note.className = 'lv-webcat-empty';
        note.style.gridColumn = '1 / -1';
        note.textContent = '网页目录还没抓到（每天 07:00 / 20:00 自动更新）。先在搜索页按片名搜。';
        grid.appendChild(note);
        return;
      }
      if (!document.body.contains(grid)) return;
      if (grid.__lvWebToken !== token) return;

      /* 换筛选条件时 grid 会被清空，游标跟着归零，否则会漏掉前 60 条 */
      if (!grid.querySelector('[data-web-cat]')) {
        grid.__lvWebCur = 0;
        var stale = grid.querySelector('[data-web-more]');
        if (stale && stale.parentNode) stale.parentNode.removeChild(stale);
      }

      var list = filterList(items, seg, grid);
      if (!list.length) return;

      var cur = grid.__lvWebCur || 0;
      var end = Math.min(list.length, cur + PAGE);
      for (var p = cur; p < end; p++) grid.appendChild(card(list[p]));
      grid.__lvWebCur = end;
      log('append', seg.key, end + '/' + list.length);

      if (end >= list.length) {
        var old = grid.querySelector('[data-web-more]');
        if (old && old.parentNode) old.parentNode.removeChild(old);
        return;
      }
      footerBtn(grid, '再看 60 部网页片', function () {
        grid.__lvWebToken = (grid.__lvWebToken || 0) + 1;
        appendTo(grid, seg);
      });
    }).catch(function () {});
  }

  /** 首页「网页站新上」：取更新最新的若干条 */
  function homeSection(n) {
    return ready().then(function (items) {
      var seen = {}, out = [];
      var sorted = (items || []).slice().sort(function (a, b) {
        return String(b.u || '').localeCompare(String(a.u || ''));
      });
      for (var i = 0; i < sorted.length && out.length < n; i++) {
        var x = sorted[i];
        if (!x || !x.t) continue;
        var k = norm(x.t);
        if (!k || seen[k]) continue;
        seen[k] = 1;
        out.push({
          title: x.t,
          cover: x.c || '',
          rate: '',
          reason: [x.y ? String(x.y) : '', x.s ? String(x.s) : '网页站'].filter(Boolean).join(' · ')
        });
      }
      return out;
    }).catch(function () { return []; });
  }

  window.LVWebCatalog = {
    ready: ready,
    meta: meta,
    appendTo: appendTo,
    homeSection: homeSection
  };
})();

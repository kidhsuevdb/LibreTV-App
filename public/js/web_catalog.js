/* ============================================================
 * 网页站目录（3.9.4）
 *
 * 云端每天抓一份 remote/web_catalog.json，App 只读。
 * 片库把这份目录并进海报墙：不标来源、不区分源/网页，
 * 点一张卡 = 用片名去搜索，后面的双模式详情照常走。
 *
 * 只在「没选题材/地区/属性」的默认视图里并入：网页目录没有
 * 豆瓣那套题材/地区字段，硬塞进筛选结果会驴唇不对马嘴。
 * ============================================================ */
(function () {
  'use strict';
  if (window.LVWebCatalog) return;

  var KEY = 'lvWebCatalogV1';
  var TTL = 6 * 3600 * 1000;
  var PER_SEGMENT = 20;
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

  function loadRemote() {
    if (window.LibreTVRemote && typeof window.LibreTVRemote.getJSON === 'function') {
      return window.LibreTVRemote.getJSON('web_catalog.json', 6000, { wait: 2000 });
    }
    return Promise.resolve(null);
  }

  function ready() {
    if (_items) return Promise.resolve(_items);
    if (_p) return _p;
    try {
      var c = JSON.parse(sessionStorage.getItem(KEY) || 'null');
      if (c && c.at && Date.now() - c.at < TTL && c.items) {
        _items = c.items;
        _meta = c.meta || null;
        return Promise.resolve(_items);
      }
    } catch (e) {}
    _p = loadRemote().then(function (d) {
      var items = (d && d.items) || [];
      _items = items;
      _meta = d ? { at: d.at || '', sites: d.sites || [], version: d.version || 1 } : null;
      try { sessionStorage.setItem(KEY, JSON.stringify({ at: Date.now(), items: items, meta: _meta })); } catch (e) {}
      log('loaded', items.length);
      return items;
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
    var meta = document.createElement('div');
    meta.className = 'text-xs text-gray-500 mt-1 truncate';
    var bits = [];
    if (it.y) bits.push(String(it.y));
    if (it.u) bits.push('更新 ' + String(it.u).slice(5));
    meta.textContent = bits.join(' · ');
    body.appendChild(h);
    body.appendChild(meta);

    el.appendChild(box);
    el.appendChild(body);
    return el;
  }

  /**
   * 把网页目录并进某个片库段。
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

      var have = {};
      var cards = grid.querySelectorAll('[data-title]');
      for (var i = 0; i < cards.length; i++) {
        var t = cards[i].getAttribute('data-title');
        if (t) have[norm(t)] = 1;
      }
      var forms = formsOf(seg.key);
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
      var n = 0;
      for (var p = 0; p < list.length && n < PER_SEGMENT; p++) {
        grid.appendChild(card(list[p]));
        n++;
      }
      log('append', seg.key, n);
    }).catch(function () {});
  }

  window.LVWebCatalog = { ready: ready, meta: meta, appendTo: appendTo };
})();

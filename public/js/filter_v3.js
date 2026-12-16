/* ============================================================
 * LibreTV 筛选页 v4（手机版 / 电视版共用，两份内容保持一致）
 * 结构：已选条 → 内容类型(多选) → 属性(多选) → 短剧题材 → 排序 → 榜单
 *       → 题材 / 地区 / 年份（折叠）
 * 结果：一段一个形态，各段自己翻页、自己排序，不并成一锅
 * 规则见 maintenance/61-短剧与漫剧分层-规格.md；兼容 Chromium 74
 * ============================================================ */
(function () {
  'use strict';

  var L = window.LVF;
  if (!L) return;

  var S = window.filterV3State || (window.filterV3State = {
    forms: ['all'],
    attrs: [],
    genre: '',
    sgenre: '',
    country: '',
    year: '',
    sort: '',
    list: '',
    open: { attr: true, sgenre: false, genre: false, country: false, year: false, yearEarly: false }
  });

  var STATE_KEY = 'lvFilterV4';
  var applyTimer = null;
  var segState = {};      // key -> { loaded, noMore, busy, grid, more, count, src }
  var segOrder = [];
  var batchSeq = 0;
  var MAX_PAGES = 5;      // 4.4.4：随机换页只在前 5 页
  var pageReady = false;  // 4.4.4：本次打开内片库已渲染，切回栏目不再重抽

  /* ---------------- 小工具 ---------------- */
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function btnClass(active) {
    return 'px-3 py-1.5 text-sm font-medium rounded-md border transition-colors duration-200 ' +
      (active
        ? 'bg-pink-600 text-white border-pink-500'
        : 'bg-gray-700 text-gray-300 border-gray-600 hover:bg-gray-600 hover:text-white');
  }

  function mkBtn(text, key, value, onclick, title) {
    var b = document.createElement('button');
    b.type = 'button';
    b.textContent = text;
    b.className = btnClass(false);
    b.setAttribute('data-lvf-key', key);
    b.setAttribute('data-lvf-value', value);
    if (title) b.title = title;
    b.onclick = onclick;
    return b;
  }

  function sectionTitle(text) {
    var h = document.createElement('h4');
    h.className = 'text-lg font-semibold text-gray-300 mb-2';
    h.textContent = text;
    return h;
  }

  function segKey(seg) {
    return seg.key + '|' + seg.label;
  }

  /* ---------------- 渲染控件（只做一次） ---------------- */
  function renderControls(containerId) {
    var container = document.getElementById(containerId);
    if (!container) return;
    container.innerHTML = '';

    var bar = document.createElement('div');
    bar.id = 'lvf-active-bar';
    bar.className = 'mb-4 hidden';
    container.appendChild(bar);

    /* 内容类型（多选） */
    container.appendChild(sectionTitle('内容类型'));
    var typeRow = document.createElement('div');
    typeRow.className = 'flex flex-wrap gap-2 mb-1';
    for (var i = 0; i < L.forms.length; i++) {
      (function (f) {
        typeRow.appendChild(mkBtn(f.label, 'form', f.key, function () {
          pickForm(f.key);
        }, f.key === 'all' ? '电影 + 电视剧' : ''));
      })(L.forms[i]);
    }
    container.appendChild(typeRow);

    var tip = document.createElement('p');
    tip.className = 'text-xs text-gray-500 mb-4';
    tip.textContent = '可多选，选了多个会分段展示';
    container.appendChild(tip);

    /* 属性层 */
    var attrGroup = mkGroup('属性（可多选，只作用于长片）', 'attr');
    attrGroup.box.id = 'lvf-attr-group';
    for (var a = 0; a < L.attrs.length; a++) {
      (function (name) {
        attrGroup.body.appendChild(mkBtn(name, 'attr', name, function () {
          pickAttr(name);
        }, '动画 / 纪录片 / 短片 与形态取交集'));
      })(L.attrs[a]);
    }
    container.appendChild(attrGroup.box);

    /* 短剧题材 */
    var sgGroup = mkGroup('短剧题材', 'sgenre');
    sgGroup.box.id = 'lvf-sgenre-group';
    sgGroup.body.appendChild(mkBtn('全部题材', 'sgenre', '', function () {
      pick('sgenre', '');
    }));
    for (var g = 0; g < L.shortGenres.length; g++) {
      (function (sg) {
        sgGroup.body.appendChild(mkBtn(sg.label, 'sgenre', sg.key, function () {
          pick('sgenre', sg.key);
        }));
      })(L.shortGenres[g]);
    }
    container.appendChild(sgGroup.box);

    /* 排序（随形态变，长片/短剧各一组） */
    container.appendChild(sectionTitle('排序'));
    var sortLong = document.createElement('div');
    sortLong.id = 'lvf-sort-long';
    sortLong.className = 'flex flex-wrap gap-2 items-center mb-2';
    for (var j = 0; j < L.sortsLong.length; j++) {
      (function (s) {
        sortLong.appendChild(mkBtn(s.label, 'sort', s.value, function () {
          pick('sort', s.value);
        }));
      })(L.sortsLong[j]);
    }
    var hint = document.createElement('span');
    hint.id = 'lvf-sort-hint';
    hint.className = 'text-xs text-gray-500 ml-1';
    sortLong.appendChild(hint);
    container.appendChild(sortLong);

    var sortShort = document.createElement('div');
    sortShort.id = 'lvf-sort-short';
    sortShort.className = 'flex flex-wrap gap-2 items-center mb-2';
    for (var k = 0; k < L.sortsShort.length; k++) {
      (function (s) {
        sortShort.appendChild(mkBtn(s.label, 'sort', s.value, function () {
          pick('sort', s.value);
        }));
      })(L.sortsShort[k]);
    }
    container.appendChild(sortShort);

    /* 榜单 */
    container.appendChild(sectionTitle('榜单'));
    var listRow = document.createElement('div');
    listRow.id = 'lvf-list-row';
    listRow.className = 'flex flex-wrap gap-2 mb-4';
    for (var m = 0; m < L.lists.length; m++) {
      (function (it) {
        var scopeHint = it.scope === 'long' ? '电影榜单，点了会清空题材/地区/年份' : '短剧排序快捷入口';
        listRow.appendChild(mkBtn(it.label, 'list', it.label, function () {
          pick('list', it.label);
        }, scopeHint));
      })(L.lists[m]);
    }
    container.appendChild(listRow);

    /* 题材（长片） */
    var genreGroup = mkGroup('题材', 'genre');
    genreGroup.box.id = 'lvf-genre-group';
    genreGroup.body.id = 'lvf-genre-body';
    container.appendChild(genreGroup.box);

    /* 地区（长片） */
    var countryGroup = mkGroup('地区', 'country');
    countryGroup.box.id = 'lvf-country-group';
    for (var c = 0; c < L.countries.length; c++) {
      (function (it) {
        countryGroup.body.appendChild(mkBtn(it.label, 'country', it.label, function () {
          pick('country', it.label);
        }));
      })(L.countries[c]);
    }
    container.appendChild(countryGroup.box);

    /* 年份（长片与短剧都能用） */
    var yearGroup = mkGroup('年份', 'year');
    yearGroup.box.id = 'lvf-year-group';
    for (var y = 0; y < L.yearsRecent.length; y++) {
      (function (name) {
        yearGroup.body.appendChild(mkBtn(name, 'year', name, function () {
          pick('year', name);
        }));
      })(L.yearsRecent[y]);
    }
    var moreBtn = document.createElement('button');
    moreBtn.type = 'button';
    moreBtn.className = btnClass(false);
    moreBtn.textContent = S.open.yearEarly ? '收起更早' : '更早…';
    var earlyWrap = document.createElement('div');
    earlyWrap.className = 'flex flex-wrap gap-2 w-full mt-2' + (S.open.yearEarly ? '' : ' hidden');
    moreBtn.onclick = function () {
      S.open.yearEarly = !S.open.yearEarly;
      earlyWrap.className = 'flex flex-wrap gap-2 w-full mt-2' + (S.open.yearEarly ? '' : ' hidden');
      moreBtn.textContent = S.open.yearEarly ? '收起更早' : '更早…';
    };
    yearGroup.body.appendChild(moreBtn);
    for (var ey = 0; ey < L.yearsEarly.length; ey++) {
      (function (name) {
        earlyWrap.appendChild(mkBtn(name, 'year', name, function () {
          pick('year', name);
        }));
      })(L.yearsEarly[ey]);
    }
    yearGroup.body.appendChild(earlyWrap);
    container.appendChild(yearGroup.box);

    fillGenres();
    refreshControls();
  }

  function fillGenres() {
    var body = document.getElementById('lvf-genre-body');
    if (!body) return;
    var formKey = S.forms.length ? S.forms[0] : 'all';
    var list;
    if (formKey === 'all') {
      list = L.genresMovie.slice();
      for (var gi = 0; gi < L.genresTv.length; gi++) {
        if (list.indexOf(L.genresTv[gi]) < 0) list.push(L.genresTv[gi]);
      }
    } else {
      list = L.genresFor(formKey === 'tv' ? 'tv' : 'movie');
    }
    body.innerHTML = '';
    for (var i = 0; i < list.length; i++) {
      (function (name) {
        body.appendChild(mkBtn(name, 'genre', name, function () {
          pick('genre', name);
        }));
      })(list[i]);
    }
  }

  /* 切形态时题材表要跟着换；旧题材不在新表里就清掉 */
  function refreshGenres() {
    var formKey = S.forms.length ? S.forms[0] : 'all';
    var allowed = formKey === 'all' ? L.genresMovie.concat(L.genresTv) : L.genresFor(formKey === 'tv' ? 'tv' : 'movie');
    if (S.genre && allowed.indexOf(S.genre) < 0) S.genre = '';
    fillGenres();
  }

  function mkGroup(title, openKey) {
    var box = document.createElement('div');
    box.className = 'mb-4';

    var head = document.createElement('button');
    head.type = 'button';
    head.className = 'lvf-group-head w-full flex items-center justify-between text-left text-lg font-semibold text-gray-300 mb-2';

    var label = document.createElement('span');
    label.textContent = title;
    var caret = document.createElement('span');
    caret.className = 'lvf-caret text-sm text-gray-500';
    caret.textContent = S.open[openKey] ? '▴' : '▾';
    head.appendChild(label);
    head.appendChild(caret);

    var body = document.createElement('div');
    body.className = 'flex flex-wrap gap-2' + (S.open[openKey] ? '' : ' hidden');

    head.onclick = function () {
      S.open[openKey] = !S.open[openKey];
      if (S.open[openKey]) body.classList.remove('hidden');
      else body.classList.add('hidden');
      caret.textContent = S.open[openKey] ? '▴' : '▾';
    };

    box.appendChild(head);
    box.appendChild(body);
    return { box: box, body: body, head: head };
  }

  /* ---------------- 状态刷新 ---------------- */
  function refreshControls() {
    var hasLong = L.hasLong(S.forms);
    var hasShort = L.hasShort(S.forms) || L.hasManju(S.forms);

    /* 属性层：只有长片形态下才有意义 */
    var attrBox = document.getElementById('lvf-attr-group');
    if (attrBox) attrBox.className = attrBox.className.replace(/ hidden$/, '') + (hasLong ? '' : ' hidden');

    /* 短剧题材：选了短剧才出现 */
    var sgBox = document.getElementById('lvf-sgenre-group');
    if (sgBox) sgBox.className = sgBox.className.replace(/ hidden$/, '') + (hasShort ? '' : ' hidden');

    /* 题材 / 地区：长片专属 */
    var genreBox = document.getElementById('lvf-genre-group');
    if (genreBox) genreBox.className = genreBox.className.replace(/ hidden$/, '') + (hasLong ? '' : ' hidden');
    var countryBox = document.getElementById('lvf-country-group');
    if (countryBox) countryBox.className = countryBox.className.replace(/ hidden$/, '') + (hasLong ? '' : ' hidden');

    /* 排序两组 */
    var sortLong = document.getElementById('lvf-sort-long');
    if (sortLong) sortLong.className = sortLong.className.replace(/ hidden$/, '') + (hasLong ? '' : ' hidden');
    var sortShort = document.getElementById('lvf-sort-short');
    if (sortShort) sortShort.className = sortShort.className.replace(/ hidden$/, '') + (hasShort ? '' : ' hidden');

    /* 榜单按范围过滤 */
    var listRow = document.getElementById('lvf-list-row');
    if (listRow) {
      var btns = listRow.querySelectorAll('[data-lvf-key="list"]');
      for (var i = 0; i < btns.length; i++) {
        var def = null;
        for (var j = 0; j < L.lists.length; j++) if (L.lists[j].label === btns[i].getAttribute('data-lvf-value')) def = L.lists[j];
        var show = def && ((def.scope === 'long' && hasLong) || (def.scope === 'short' && hasShort));
        btns[i].style.display = show ? '' : 'none';
      }
    }

    updateActive();
    updateActiveBar();
    updateSortHint();
  }

  function updateActive() {
    var btns = document.querySelectorAll('[data-lvf-key]');
    for (var i = 0; i < btns.length; i++) {
      var b = btns[i];
      var key = b.getAttribute('data-lvf-key');
      var val = b.getAttribute('data-lvf-value');
      var on = false;
      if (key === 'form') on = S.forms.indexOf(val) >= 0;
      else if (key === 'attr') on = S.attrs.indexOf(val) >= 0;
      else if (key === 'sgenre') on = (S.sgenre || '') === val;
      else if (key === 'sort') {
        var isLongSort = val === 'smart' || val === 'T' || val === 'S';
        var eff = S.sort || defaultSort();
        if (isLongSort) on = eff === val && L.hasLong(S.forms);
        else on = (S.sort === val || (!S.sort && !L.hasLong(S.forms))) && (L.hasShort(S.forms) || L.hasManju(S.forms));
        if (S.list) on = false;
      } else if (key === 'list') on = S.list === val;
      else on = (S[key] || '') === val;

      if (on) {
        b.classList.add('bg-pink-600', 'text-white', 'border-pink-500');
        b.classList.remove('bg-gray-700', 'text-gray-300', 'border-gray-600');
      } else {
        b.classList.remove('bg-pink-600', 'text-white', 'border-pink-500');
        b.classList.add('bg-gray-700', 'text-gray-300', 'border-gray-600');
      }
    }
  }

  function defaultSort() {
    return L.hasLong(S.forms) ? 'smart' : 'time';
  }

  function updateSortHint() {
    var hint = document.getElementById('lvf-sort-hint');
    if (!hint) return;
    var eff = S.sort || defaultSort();
    if (eff === 'smart') hint.textContent = '评分 · 热榜 · 新片 · 观看记录';
    else hint.textContent = '';
  }

  function updateActiveBar() {
    var bar = document.getElementById('lvf-active-bar');
    if (!bar) return;
    bar.innerHTML = '';

    var chips = [];
    for (var i = 0; i < S.forms.length; i++) {
      if (S.forms[i] !== 'all') chips.push({ key: 'form', value: S.forms[i], label: L.form(S.forms[i]).label });
    }
    for (var a = 0; a < S.attrs.length; a++) chips.push({ key: 'attr', value: S.attrs[a], label: S.attrs[a] });
    if (S.list) chips.push({ key: 'list', value: S.list, label: S.list });
    if (S.sgenre) {
      var sg = '';
      for (var g = 0; g < L.shortGenres.length; g++) if (L.shortGenres[g].key === S.sgenre) sg = L.shortGenres[g].label;
      chips.push({ key: 'sgenre', value: S.sgenre, label: sg || S.sgenre });
    }
    if (S.genre) chips.push({ key: 'genre', value: S.genre, label: S.genre });
    if (S.country) chips.push({ key: 'country', value: S.country, label: S.country });
    if (S.year) chips.push({ key: 'year', value: S.year, label: S.year + ' 年' });

    if (!chips.length) {
      bar.classList.add('hidden');
      return;
    }
    bar.classList.remove('hidden');

    var wrap = document.createElement('div');
    wrap.className = 'flex flex-wrap items-center gap-2';

    var t = document.createElement('span');
    t.className = 'text-xs text-gray-400';
    t.textContent = '已选';
    wrap.appendChild(t);

    for (var k = 0; k < chips.length; k++) {
      (function (c) {
        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'px-2 py-1 text-xs rounded bg-gray-800 text-gray-200 border border-gray-600';
        b.textContent = c.label + ' ✕';
        b.onclick = function () { clearOne(c.key, c.value); };
        wrap.appendChild(b);
      })(chips[k]);
    }

    var clear = document.createElement('button');
    clear.type = 'button';
    clear.className = 'px-2 py-1 text-xs rounded bg-pink-700 text-white border border-pink-500';
    clear.textContent = '清除全部';
    clear.onclick = clearAll;
    wrap.appendChild(clear);

    bar.appendChild(wrap);
  }

  /* ---------------- 选择逻辑 ---------------- */
  function resetPaging() {
    segState = {};
    segOrder = [];
    batchSeq = 0;
    window.noMoreSearchPageFilterItems = false;
  }

  function pickForm(key) {
    if (key === 'all') {
      S.forms = ['all'];
    } else {
      var i = S.forms.indexOf(key);
      if (i >= 0) {
        S.forms.splice(i, 1);
        if (!S.forms.length) S.forms = ['all'];
      } else {
        var ai = S.forms.indexOf('all');
        if (ai >= 0) S.forms.splice(ai, 1);
        S.forms.push(key);
      }
    }
    if (!L.hasLong(S.forms)) {
      S.attrs = [];
      S.genre = '';
      S.country = '';
    }
    if (!L.hasShort(S.forms) && !L.hasManju(S.forms)) S.sgenre = '';
    if (S.list) {
      var def = null;
      for (var j = 0; j < L.lists.length; j++) if (L.lists[j].label === S.list) def = L.lists[j];
      if (def && def.scope === 'long' && !L.hasLong(S.forms)) S.list = '';
      if (def && def.scope === 'short' && !L.hasShort(S.forms) && !L.hasManju(S.forms)) S.list = '';
    }
    resetPaging();
    refreshGenres();
    refreshControls();
    scheduleApply();
  }

  function pickAttr(name) {
    var i = S.attrs.indexOf(name);
    if (i >= 0) S.attrs.splice(i, 1);
    else S.attrs.push(name);
    S.list = '';
    resetPaging();
    refreshControls();
    scheduleApply();
  }

  function pick(key, value) {
    if (key === 'sort') {
      S.sort = value;
      S.list = '';
      if (value === 'T' || value === 'S') L.lockSortForToday(value);
      else {
        try {
          localStorage.removeItem('lvfSortManualDay');
          localStorage.removeItem('lvfSortValue');
        } catch (e) {}
      }
    } else if (key === 'list') {
      var def = null;
      for (var i = 0; i < L.lists.length; i++) if (L.lists[i].label === value) def = L.lists[i];
      S.list = S.list === value ? '' : value;
      if (S.list && def) {
        if (def.scope === 'long') {
          S.forms = ['movie'];
          S.attrs = [];
          S.genre = '';
          S.country = '';
          S.year = '';
        } else {
          if (!L.hasShort(S.forms)) S.forms = ['short'];
          S.sort = def.sort;
        }
      }
    } else if (key === 'sgenre') {
      S.sgenre = S.sgenre === value ? '' : value;
      S.list = '';
    } else {
      S[key] = S[key] === value ? '' : value;
      if (S[key] && key !== 'year') S.list = '';
    }
    resetPaging();
    refreshControls();
    scheduleApply();
  }

  function clearOne(key, value) {
    if (key === 'sort') {
      S.sort = '';
      try {
        localStorage.removeItem('lvfSortManualDay');
        localStorage.removeItem('lvfSortValue');
      } catch (e) {}
    } else if (key === 'form') {
      var i = S.forms.indexOf(value);
      if (i >= 0) S.forms.splice(i, 1);
      if (!S.forms.length) S.forms = ['all'];
    } else if (key === 'attr') {
      var ai = S.attrs.indexOf(value);
      if (ai >= 0) S.attrs.splice(ai, 1);
    } else {
      S[key] = '';
    }
    resetPaging();
    refreshControls();
    scheduleApply();
  }

  function clearAll() {
    S.forms = ['all'];
    S.attrs = [];
    S.sort = '';
    S.list = '';
    S.genre = '';
    S.sgenre = '';
    S.country = '';
    S.year = '';
    try {
      localStorage.removeItem('lvfSortManualDay');
      localStorage.removeItem('lvfSortValue');
    } catch (e) {}
    resetPaging();
    refreshControls();
    scheduleApply();
  }

  function scheduleApply() {
    if (applyTimer) clearTimeout(applyTimer);
    applyTimer = setTimeout(function () {
      applyTimer = null;
      applyFilter(false);
    }, 400);
  }

  /* ---------------- 取数 ---------------- */
  function fetchOne(req, start) {
    var params = {
      tags: req.tags,
      genres: req.genres,
      countries: req.countries,
      sort: req.sort,
      range: '0,20',
      start: String(start)
    };
    return fetchNewDoubanSearch(params).then(function (d) {
      var arr = L.subjectsOf(d);
      if (arr.length) return arr;
      return L.sleep(900).then(function () {
        return fetchNewDoubanSearch(params);
      }).then(L.subjectsOf);
    });
  }

  /* 4.4.4：片库随机换页。只换页，不改筛选/排序/榜单；每段里的每个取数源
     （如“全部”=电影+电视剧）各自在自己前 5 页里随机，取齐后整页一起替换。
     本会话看过哪些页记在内存里；跨启动只用 localStorage 记“上一批”的页，避开刚看过。 */
  function currentSig() {
    return JSON.stringify([S.forms || [], S.attrs || [], S.genre || '', S.sgenre || '', S.country || '', S.year || '', S.sort || '', S.list || '']);
  }
  function sourceCount(seg) {
    if (seg.kind === 'douban') return seg.listUrl ? 1 : ((seg.reqs && seg.reqs.length) || 1);
    return 1;
  }
  function prevKey(sig, key, i) {
    return 'lvfPrevPages|' + sig + '|' + key + '|' + i;
  }
  function readPrevPages(sig, key, i) {
    try {
      var raw = localStorage.getItem(prevKey(sig, key, i));
      var arr = raw ? JSON.parse(raw) : [];
      var out = {};
      if (arr && arr.length) {
        for (var j = 0; j < arr.length; j++) {
          var p = parseInt(arr[j], 10);
          if (p >= 0 && p < MAX_PAGES) out[p] = true;
        }
      }
      return out;
    } catch (e) { return {}; }
  }
  function writePrevPages(sig, key, i, prev) {
    try {
      var arr = [];
      for (var p = 0; p < MAX_PAGES; p++) if (prev[p]) arr.push(p);
      localStorage.setItem(prevKey(sig, key, i), JSON.stringify(arr));
    } catch (e) {}
  }
  function fetchSource(seg, i, page) {
    var start = page * L.ITEMS_PER_PAGE;
    if (seg.kind === 'douban') {
      var job;
      if (seg.listUrl) {
        var url = seg.listUrl.replace('{start}', String(start));
        job = fetchDoubanData(url).then(function (d) { return L.subjectsOf(d); });
      } else {
        job = fetchOne(seg.reqs[i], start);
      }
      return job.then(function (arr) {
        arr = arr || [];
        return { items: arr, short: arr.length < L.ITEMS_PER_PAGE, page: page };
      });
    }
    return new Promise(function (resolve) {
      function go() {
        var r = shortPage(seg, start);
        resolve({
          items: r.list,
          short: start + L.ITEMS_PER_PAGE >= r.total,
          total: r.total,
          page: page,
          noLib: !window.LVShort || !window.LVShort.ready()
        });
      }
      if (window.LVShort && LVShort.ready()) go();
      else if (window.LVShort) LVShort.load().then(go);
      else go();
    });
  }
  function pickSourcePage(src, tried) {
    var cands = [];
    var p;
    for (p = 0; p < MAX_PAGES; p++) {
      if (src.empty[p] || src.seen[p] || src.prev[p] || (tried && tried[p])) continue;
      cands.push(p);
    }
    if (!cands.length) {
      /* 本会话前 5 页都看过了：清掉本会话记忆，仍避开上一批再回卷。 */
      src.seen = {};
      for (p = 0; p < MAX_PAGES; p++) {
        if (src.empty[p] || src.prev[p] || (tried && tried[p])) continue;
        cands.push(p);
      }
    }
    if (!cands.length) {
      for (p = 0; p < MAX_PAGES; p++) {
        if (!src.empty[p] && !(tried && tried[p])) cands.push(p);
      }
    }
    if (!cands.length) {
      /* 5 页都试空了（多半是接口临时风控）：清掉空页记忆，下次换一批重新试。 */
      src.empty = {};
      for (p = 0; p < MAX_PAGES; p++) {
        if (!(tried && tried[p])) cands.push(p);
      }
    }
    if (!cands.length) return -1;
    return cands[Math.floor(Math.random() * cands.length)];
  }
  function fetchNewSource(seg, st, i) {
    var src = st.src[i];
    var tried = {};
    var attempts = 0;
    function go() {
      var page = pickSourcePage(src, tried);
      if (page < 0) return Promise.resolve({ skip: true, items: [], short: true, page: -1 });
      tried[page] = true;
      attempts++;
      return fetchSource(seg, i, page).then(function (r) {
        if (!r.items || !r.items.length) {
          if (r.noLib) return { items: [], short: true, page: page, noLib: true };
          src.empty[page] = true;
          if (attempts < MAX_PAGES) return go();
          return { items: [], short: true, page: page };
        }
        return r;
      });
    }
    return go();
  }
  function fetchMoreSource(seg, st, i) {
    var src = st.src[i];
    if (src.done || src.page < 0) return Promise.resolve({ skip: true });
    var page = src.page + 1;
    if (page >= MAX_PAGES) { src.done = true; return Promise.resolve({ skip: true }); }
    return fetchSource(seg, i, page).then(function (r) {
      if (!r.items || !r.items.length) { src.empty[page] = true; src.done = true; return { skip: true }; }
      return r;
    });
  }
  function makeSources(st) {
    var n = sourceCount(st.seg);
    st.src = [];
    for (var i = 0; i < n; i++) {
      st.src.push({
        page: -1,
        done: false,
        seen: {},
        empty: {},
        prev: readPrevPages(st.sig, st.key, i)
      });
    }
  }

  /* ---------------- 结果区 ---------------- */
  /* 注意：styles.css 里有 ID 规则 #douban-filter-items-grid{display:grid;grid-template-columns:...}
     ID 选择器会盖掉 Tailwind 的 grid-cols-*，所以不能把这张栅格改成 block 再套内层 grid，
     否则每段会被当成一个格子，海报被压成竖条。卡片必须直接落在这张栅格里。 */
  function resultsHost() {
    return document.getElementById('douban-filter-items-grid');
  }

  function segBlock(seg, host, first) {
    var key = segKey(seg);

    var head = document.createElement('div');
    head.style.gridColumn = '1 / -1';
    head.className = 'flex items-center justify-between px-1' + (first ? ' mt-1' : ' mt-5');
    head.setAttribute('data-seg-head', key);
    var h = document.createElement('h5');
    h.className = 'text-sm font-semibold text-white';
    h.textContent = seg.label;
    var n = document.createElement('span');
    n.className = 'text-xs text-gray-500';
    n.setAttribute('data-seg-count', key);
    head.appendChild(h);
    head.appendChild(n);

    /* display:contents 的舞台：卡片挂在这里，实际参与的是外层那张栅格 */
    var stage = document.createElement('div');
    stage.style.display = 'contents';
    stage.setAttribute('data-seg-stage', key);

    var more = document.createElement('button');
    more.type = 'button';
    more.style.gridColumn = '1 / -1';
    more.className = 'mt-1 w-full py-2 text-xs text-gray-400 bg-[#141414] border border-gray-800 rounded-md';
    more.textContent = '加载更多';
    more.style.display = 'none';
    more.onclick = function () {
      loadSeg(seg, true);
    };

    host.appendChild(head);
    host.appendChild(stage);
    host.appendChild(more);

    return { grid: stage, more: more, count: n };
  }

  function shortCard(it) {
    var card = document.createElement('div');
    card.className = 'card-hover bg-[#111] rounded-lg overflow-hidden cursor-pointer h-full shadow-sm hover:shadow-md flex flex-col';
    card.setAttribute('data-title', String(it.t || ''));
    card.setAttribute('data-src', String(it.s || ''));
    var altKeys = (it.a || []).map(function (x) { return x.s; });
    card.setAttribute('data-alts', JSON.stringify(altKeys));
    card.onclick = function () {
      if (window.lvShortOpenObj) window.lvShortOpenObj(it);
      else window.lvShortOpen(it.id, it.s, it.t);
    };

    var box = document.createElement('div');
    box.className = 'relative w-full aspect-[2/3] overflow-hidden bg-[#151515]';

    var cover = it.c || '';
    var html = '';
    if (window.LVCover && cover) {
      html = window.LVCover.img(cover, it.t);
    } else if (cover) {
      html = '<img loading="lazy" referrerpolicy="no-referrer" src="' + esc(cover) + '" alt="" class="w-full h-full object-cover">';
    } else {
      html = '<div class="w-full h-full flex items-center justify-center text-3xl text-gray-700">' + esc(String(it.t || '?').charAt(0)) + '</div>';
    }
    box.innerHTML = html;

    if (it.r) {
      var badge = document.createElement('span');
      badge.className = 'absolute bottom-1 right-1 bg-black/70 text-white text-xs px-1.5 py-0.5 rounded';
      badge.textContent = it.r;
      box.appendChild(badge);
    }

    var body = document.createElement('div');
    body.className = 'p-2 text-center bg-[#111]';
    var h = document.createElement('h3');
    h.className = 'text-sm text-white truncate';
    h.title = it.t || '';
    h.textContent = it.t || '';
    var meta = document.createElement('div');
    meta.className = 'text-xs text-gray-500 mt-1 truncate';
    meta.textContent = (it.u ? '更新 ' + it.u.slice(5) : '') + (it.y ? ' · ' + it.y : '');
    body.appendChild(h);
    body.appendChild(meta);

    card.appendChild(box);
    card.appendChild(body);
    return card;
  }

  /* 短剧/AI漫剧：本地数据，客户端翻页 */
  function shortPage(seg, start) {
    var list = window.LVShort ? window.LVShort.list(seg.kind, S.sgenre, S.year, S.sort) : [];
    return { list: list.slice(start, start + L.ITEMS_PER_PAGE), total: list.length };
  }

  function prepareSeg(seg, isMore) {
    var key = segKey(seg);
    var st = segState[key];
    if (!st) return Promise.resolve(null);
    if (st.busy) return Promise.resolve(null);
    if (isMore && st.noMore) return Promise.resolve(null);
    st.busy = true;

    var tasks = [];
    for (var i = 0; i < st.src.length; i++) {
      tasks.push(isMore ? fetchMoreSource(seg, st, i) : fetchNewSource(seg, st, i));
    }

    return Promise.all(tasks).then(function (parts) {
      st.busy = false;
      var lists = [];
      var noLib = false;
      var allDone = true;
      for (var k = 0; k < parts.length; k++) {
        var r = parts[k] || { skip: true };
        var sr = st.src[k];
        if (!r.skip && r.page >= 0) {
          lists.push(r.items || []);
          if (r.noLib) noLib = true;
          sr.page = r.page;
          sr.seen[r.page] = true;
          if (isMore) sr.prev[r.page] = true;
          sr.done = !!(r.short || r.page >= MAX_PAGES - 1);
        } else if (isMore) {
          sr.done = true;
        } else {
          sr.page = -1;
          sr.done = true;
        }
        if (!sr.done) allDone = false;
      }
      if (!isMore) {
        /* 本机记住的“上一批”= 这次真正显示的页（换一批和重开都避开它）。 */
        for (var m = 0; m < st.src.length; m++) {
          var sp = st.src[m];
          var np = {};
          if (sp.page >= 0) np[sp.page] = true;
          sp.prev = np;
          writePrevPages(st.sig, st.key, m, sp.prev);
        }
      } else {
        for (var n = 0; n < st.src.length; n++) writePrevPages(st.sig, st.key, n, st.src[n].prev);
      }
      st.noMore = allDone;

      var items;
      if (seg.kind === 'douban') {
        items = seg.listUrl ? (lists[0] || []) : L.mergeSubjects(lists, seg.sort);
      } else {
        items = lists[0] || [];
      }
      /* 4.4.2：综合推荐只在客户端重排；热度/评分仍是服务端原序。4.4.4 不改这个规则。 */
      if (seg.kind === 'douban' && !seg.listUrl && (S.sort === 'smart' || (!S.sort && L.hasLong(S.forms)))) {
        var seed = String(L.bjDayIndex ? L.bjDayIndex() : 0) + ':' + batchSeq;
        if (L.rankSmart) items = L.rankSmart(items, seed);
      }
      return {
        seg: seg,
        st: st,
        items: items,
        noLib: noLib,
        isMore: isMore,
        total: parts[0] && parts[0].total
      };
    }).catch(function (e) {
      st.busy = false;
      console.warn('筛选失败', e);
      return { seg: seg, st: st, error: true, isMore: isMore };
    });
  }

  function commitSeg(res) {
    if (!res || res.error) return;
    var seg = res.seg, st = res.st;
    var items = res.items || [];
    var isMore = res.isMore;

    if (!isMore) {
      st.grid.innerHTML = '';
      st.loaded = 0;
    }

    if (!items.length) {
      if (!isMore || st.loaded === 0) {
        if (res.noLib) {
          st.grid.innerHTML = '<div style="grid-column:1 / -1" class="text-center py-6">'
            + '<p class="text-gray-400" style="font-size:13px">短剧库还没到手。</p>'
            + '<p class="text-gray-500" style="font-size:11.5px;line-height:1.7;margin-top:6px">'
            + '内置片库和镜像都没取到，可能是这台手机当前的网络挡住了 GitHub 与镜像。'
            + '</p>'
            + '<button type="button" data-short-retry style="margin-top:10px;background:#db2777;color:#fff;border:0;border-radius:999px;padding:8px 20px;font-size:13px">重试</button>'
            + '</div>';
          var rb = st.grid.querySelector('[data-short-retry]');
          if (rb) rb.onclick = function () {
            rb.disabled = true;
            rb.textContent = '重试中…';
            if (window.LVShort && LVShort.reload) {
              LVShort.reload().then(function (d) {
                if (d) {
                  makeSources(st);
                  st.loaded = 0;
                  st.noMore = false;
                  st.busy = false;
                  loadSeg(seg, false);
                } else { rb.disabled = false; rb.textContent = '还是没取到 · 再试'; }
              });
            } else { rb.disabled = false; rb.textContent = '重试'; }
          };
        } else {
          st.grid.innerHTML = '<p style="grid-column:1 / -1" class="text-center text-gray-500 py-6">这一类暂时没有片，换个条件试试。</p>';
        }
      }
      try { if (window.LVWebCatalog) window.LVWebCatalog.appendTo(st.grid, seg); } catch (eW) {}
      updateSegFoot(st, 0);
      return;
    }

    if (seg.kind === 'douban') {
      if (typeof renderCategoryGridCards === 'function') renderCategoryGridCards({ subjects: items }, st.grid);
    } else {
      for (var i = 0; i < items.length; i++) st.grid.appendChild(shortCard(items[i]));
    }

    st.loaded += items.length;
    try { if (window.LVWebCatalog) window.LVWebCatalog.appendTo(st.grid, seg); } catch (eW) {}
    updateSegFoot(st, items.length);
    updateTotal();
    if (seg.kind !== 'douban') {
      st.count.textContent = st.loaded + ' 部' + (res.total ? ' / 共 ' + res.total : '');
    }
    if (segOrder.length <= 1) st.count.style.display = 'none';
  }

  function loadSeg(seg, isMore) {
    var key = segKey(seg);
    var st = segState[key];
    if (!st) return Promise.resolve();
    if (st.busy) return Promise.resolve();
    if (isMore && st.noMore) return Promise.resolve();

    if (!isMore && st.loaded === 0) {
      st.grid.innerHTML = '<p style="grid-column:1 / -1" class="text-center text-gray-400 py-6">正在加载…</p>';
    }

    return prepareSeg(seg, isMore).then(function (res) {
      if (!res) return;
      if (res.error) {
        if (st.loaded === 0) {
          st.grid.innerHTML = '<p style="grid-column:1 / -1" class="text-center text-red-500 py-6">加载失败，请稍后重试。</p>';
        }
        return;
      }
      commitSeg(res);
    });
  }

  function updateSegFoot(st, added) {
    if (st.kind === 'douban') {
      st.count.textContent = st.noMore ? st.loaded + ' 部' : '已加载 ' + st.loaded + ' 部';
      if (segOrder.length <= 1) st.count.style.display = 'none';
    }
    st.more.style.display = st.noMore ? 'none' : 'block';
    st.more.textContent = '加载更多';
  }

  function updateTotal() {
    var countEl = document.getElementById('doubanFilterResultsCount');
    if (!countEl) return;
    var n = 0;
    for (var k in segState) if (segState[k]) n += segState[k].loaded;
    countEl.textContent = String(n);
  }

  /* ---------------- 主流程 ---------------- */
  function applyFilter(isMore) {
    var host = resultsHost();
    var countEl = document.getElementById('doubanFilterResultsCount');
    var loadingEl = document.getElementById('loading');
    if (!host || !countEl) return;

    if (isMore) {
      if (window.isLoadingSearchPageFilters) return;
      window.isLoadingSearchPageFilters = true;
      var tasks = [];
      for (var i = 0; i < segOrder.length; i++) {
        var s = segState[segOrder[i]];
        if (s && !s.noMore) tasks.push(loadSeg(s.seg, true));
      }
      Promise.all(tasks).then(function () {
        window.isLoadingSearchPageFilters = false;
      });
      return;
    }

    window.isLoadingSearchPageFilters = true;
    if (loadingEl) loadingEl.style.display = 'flex';
    resetPaging();
    host.innerHTML = '';
    countEl.textContent = '0';

    var plan = L.plan(S);
    if (!plan.length) plan = L.plan({ forms: ['all'] });

    for (var p = 0; p < plan.length; p++) {
      var seg = plan[p];
      var block = segBlock(seg, host, p === 0);
      var key = segKey(seg);
      segState[key] = {
        seg: seg,
        kind: seg.kind,
        key: key,
        sig: currentSig(),
        loaded: 0,
        noMore: false,
        busy: false,
        grid: block.grid,
        more: block.more,
        count: block.count,
        src: []
      };
      makeSources(segState[key]);
      segOrder.push(key);
    }

    pageReady = true;
    var jobs = [];
    for (var q = 0; q < segOrder.length; q++) jobs.push(loadSeg(segState[segOrder[q]].seg, false));

    Promise.all(jobs).then(function () {
      window.isLoadingSearchPageFilters = false;
      if (loadingEl) loadingEl.style.display = 'none';
      updateTotal();
    });
  }

  /* 4.4.4：换一批 = 每段在当前筛选/排序下，各自在前 5 页里随机换一页，且避开本会话
     已经展示过的页（5 页都看完才回卷，仍避开上一批）。筛选和分层状态一律不动；
     所有分段都取齐后再整页一次性替换，不出现半新半旧。 */
  function shuffleBatch() {
    if (window.isLoadingSearchPageFilters || !segOrder.length) return;
    var btn = document.getElementById('lvfShuffle');
    var jobs = [];
    for (var i = 0; i < segOrder.length; i++) {
      var st = segState[segOrder[i]];
      if (!st || st.busy) continue;
      jobs.push(st);
    }
    if (!jobs.length) return;
    batchSeq++;
    window.isLoadingSearchPageFilters = true;
    if (btn) {
      btn.disabled = true;
      btn.textContent = '换一批中…';
    }
    var tasks = [];
    for (var j = 0; j < jobs.length; j++) tasks.push(prepareSeg(jobs[j].seg, false));
    Promise.all(tasks).then(function (results) {
      window.isLoadingSearchPageFilters = false;
      var bad = false;
      for (var k = 0; k < results.length; k++) {
        if (!results[k] || results[k].error) bad = true;
      }
      if (bad) {
        if (btn) {
          btn.disabled = false;
          btn.textContent = '换一批';
        }
        if (typeof showToast === 'function') showToast('这次没换成功，再点一次换一批', 'error');
        return;
      }
      /* 整页原子替换：全部取到了再一起上屏，焦点留在“换一批”上。 */
      for (var m = 0; m < results.length; m++) commitSeg(results[m]);
      updateTotal();
      if (btn) {
        btn.disabled = false;
        btn.textContent = '换一批';
      }
    }).catch(function () {
      window.isLoadingSearchPageFilters = false;
      if (btn) {
        btn.disabled = false;
        btn.textContent = '换一批';
      }
    });
  }

  /* ---------------- 状态存取 ---------------- */
  function saveState() {
    var page = document.getElementById('page-filter');
    if (!page || page.classList.contains('hidden')) return;
    try {
      var copy = {};
      for (var k in S) copy[k] = S[k];
      copy.__scroll = window.pageYOffset || 0;
      sessionStorage.setItem(STATE_KEY, JSON.stringify(copy));
    } catch (e) {}
  }

  function restoreState() {
    var parsed = null;
    try {
      var raw = sessionStorage.getItem(STATE_KEY);
      if (raw) parsed = JSON.parse(raw);
    } catch (e) { parsed = null; }

    if (pageReady) {
      /* 4.4.4：本次打开内从别的栏目切回片库，保留当前批次和滚动位置，不重抽。 */
      if (parsed && typeof parsed.__scroll === 'number') {
        try { window.scrollTo(0, parsed.__scroll); } catch (e2) {}
      }
      return true;
    }

    try {
      if (!parsed) return false;
      var st = parsed;
      var keys = ['forms', 'attrs', 'genre', 'sgenre', 'country', 'year', 'sort', 'list', 'open'];
      for (var i = 0; i < keys.length; i++) {
        if (st[keys[i]] !== undefined) S[keys[i]] = st[keys[i]];
      }
      if (!S.forms || !S.forms.length) S.forms = ['all'];
      if (!S.attrs) S.attrs = [];
      if (!S.open) S.open = {};
      var defOpen = { attr: true, sgenre: false, genre: false, country: false, year: false, yearEarly: false };
      for (var ok in defOpen) if (S.open[ok] === undefined) S.open[ok] = defOpen[ok];
    } catch (e) {}
    return false;
  }

  /* ---------------- 覆盖旧实现 ---------------- */
  window.initDoubanFilterControls = function (containerId) {
    renderControls(containerId);
  };
  window.applySearchPageFilters = applyFilter;
  window.lvfShuffle = shuffleBatch;
  window.saveFilterPageState = saveState;
  window.restoreFilterPageState = restoreState;


})();

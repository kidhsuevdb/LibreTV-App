/* ============================================================
 * LibreTV 筛选页 v3（手机版 / 电视版共用，两份内容保持一致）
 * 结构：已选条 → 内容类型 → 排序 → 榜单 → 题材/地区/年份（折叠）
 * 规则见 douban_apis.md 与 30-变更日志；兼容 Chromium 74
 * ============================================================ */
(function () {
  'use strict';

  var L = window.LVF;
  if (!L) return;

  var S = window.filterV3State || (window.filterV3State = {
    type: '全部',
    sort: '',          // 空 = 今日轮换
    list: '',
    genre: '',
    country: '',
    year: '',
    open: { genre: false, country: false, year: false, yearEarly: false },
    start: 0,
    loaded: 0
  });

  var STATE_KEY = 'lvFilterV3';
  var applyTimer = null;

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

  function isActive(key, value) {
    if (key === 'type') return S.type === value;
    if (key === 'sort') return (S.sort || L.todaySort().value) === value;
    if (key === 'list') return S.list === value;
    return S[key] === value;
  }

  /* ---------------- 渲染控件（只做一次） ---------------- */
  function renderControls(containerId) {
    var container = document.getElementById(containerId);
    if (!container) return;
    container.innerHTML = '';

    // 已选条件条
    var bar = document.createElement('div');
    bar.id = 'lvf-active-bar';
    bar.className = 'mb-4 hidden';
    container.appendChild(bar);

    // 内容类型
    container.appendChild(sectionTitle('内容类型'));
    var typeRow = document.createElement('div');
    typeRow.className = 'flex flex-wrap gap-2 mb-4';
    for (var i = 0; i < L.contentTypes.length; i++) {
      (function (ct) {
        typeRow.appendChild(mkBtn(ct.label, 'type', ct.label, function () {
          pick('type', ct.label);
        }, ct.tags.length > 1 ? '电影 + 电视剧' : ''));
      })(L.contentTypes[i]);
    }
    container.appendChild(typeRow);

    // 排序
    container.appendChild(sectionTitle('排序'));
    var sortRow = document.createElement('div');
    sortRow.className = 'flex flex-wrap gap-2 items-center mb-4';
    for (var j = 0; j < L.sorts.length; j++) {
      (function (s) {
        sortRow.appendChild(mkBtn(s.label, 'sort', s.value, function () {
          pick('sort', s.value);
        }));
      })(L.sorts[j]);
    }
    var hint = document.createElement('span');
    hint.id = 'lvf-sort-hint';
    hint.className = 'text-xs text-gray-500 ml-1';
    sortRow.appendChild(hint);
    container.appendChild(sortRow);

    // 榜单
    container.appendChild(sectionTitle('榜单'));
    var listRow = document.createElement('div');
    listRow.className = 'flex flex-wrap gap-2 mb-4';
    for (var k = 0; k < L.lists.length; k++) {
      (function (it) {
        listRow.appendChild(mkBtn(it.label, 'list', it.label, function () {
          pick('list', it.label);
        }, '电影榜单，点了会清空题材/地区/年份'));
      })(L.lists[k]);
    }
    container.appendChild(listRow);

    // 题材（电影 / 电视剧两张表，随内容类型切换）
    var genreGroup = mkGroup('题材', 'genre');
    genreGroup.box.id = 'lvf-genre-group';
    genreGroup.body.id = 'lvf-genre-body';
    fillGenres(genreGroup.body);
    container.appendChild(genreGroup.box);

    // 地区
    var countryGroup = mkGroup('地区', 'country');
    for (var c = 0; c < L.countries.length; c++) {
      (function (it) {
        countryGroup.body.appendChild(mkBtn(it.label, 'country', it.label, function () {
          pick('country', it.label);
        }));
      })(L.countries[c]);
    }
    container.appendChild(countryGroup.box);

    // 年份
    var yearGroup = mkGroup('年份', 'year');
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
    moreBtn.onclick = function () {
      S.open.yearEarly = !S.open.yearEarly;
      earlyWrap.className = 'flex flex-wrap gap-2 w-full mt-2' + (S.open.yearEarly ? '' : ' hidden');
      moreBtn.textContent = S.open.yearEarly ? '收起更早' : '更早…';
    };
    yearGroup.body.appendChild(moreBtn);

    var earlyWrap = document.createElement('div');
    earlyWrap.className = 'flex flex-wrap gap-2 w-full mt-2' + (S.open.yearEarly ? '' : ' hidden');
    for (var ey = 0; ey < L.yearsEarly.length; ey++) {
      (function (name) {
        earlyWrap.appendChild(mkBtn(name, 'year', name, function () {
          pick('year', name);
        }));
      })(L.yearsEarly[ey]);
    }
    yearGroup.body.appendChild(earlyWrap);
    container.appendChild(yearGroup.box);

    updateActive();
    updateGenreLock();
    updateActiveBar();
    updateSortHint();
  }

  function fillGenres(body) {
    if (!body) return;
    var list = L.genresFor(S.type);
    body.innerHTML = '';
    for (var i = 0; i < list.length; i++) {
      (function (name) {
        body.appendChild(mkBtn(name, 'genre', name, function () {
          pick('genre', name);
        }));
      })(list[i]);
    }
  }

  // 切内容类型时题材表要跟着换；旧题材不在新表里就清掉
  function refreshGenres() {
    var list = L.genresFor(S.type);
    if (S.genre && list.indexOf(S.genre) < 0) S.genre = '';
    fillGenres(document.getElementById('lvf-genre-body'));
    updateActive();
  }

  /* 有资源：只认 feed.json 里 playable=true 的片（当日已验证），其它不猜 */
  var K_FEED = 'lvFeedCache';
  function playableTitles() {
    try {
      var c = JSON.parse(localStorage.getItem(K_FEED) || 'null');
      if (!c || !c.sections) return [];
      var out = [];
      for (var i = 0; i < c.sections.length; i++) {
        var items = c.sections[i].items || [];
        for (var j = 0; j < items.length; j++) {
          if (items[j] && items[j].playable !== false && items[j].title) out.push(String(items[j].title));
        }
      }
      return out;
    } catch (e) {
      return [];
    }
  }

  function normTitle(v) {
    return String(v == null ? '' : v)
      .replace(/[\s\p{P}\p{S}]/gu, '')
      .toLowerCase();
  }

  // 给结果卡打「有资源」角标，返回命中数
  // 只认卡片自带的 data-title 做整名比对：以前用 textContent 子串，
  // 会把「沙丘」（可播）误标到「沙丘3」上。
  function markPlayable(grid) {
    var list = playableTitles();
    if (!list.length || !grid) return 0;
    var hit = 0;
    var cards = grid.children || [];
    for (var i = 0; i < cards.length; i++) {
      var el = cards[i];
      var own = el.getAttribute ? el.getAttribute('data-title') : '';
      if (!own) continue;
      var key = normTitle(own);
      for (var j = 0; j < list.length; j++) {
        if (list[j].length >= 2 && key && key === normTitle(list[j])) {
          el.setAttribute('data-lv-play', '1');
          if (!el.querySelector('.lvf-play-dot')) {
            if (el.style && el.style.position !== 'relative') el.style.position = 'relative';
            var dot = document.createElement('span');
            dot.className = 'lvf-play-dot';
            dot.style.cssText =
              'position:absolute;top:6px;right:6px;background:rgba(22,163,74,.92);color:#fff;' +
              'font-size:10px;line-height:16px;padding:0 5px;border-radius:4px;z-index:2';
            dot.textContent = '有资源';
            el.appendChild(dot);
          }
          hit++;
          break;
        }
      }
    }
    return hit;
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
      if (S.open[openKey]) {
        body.classList.remove('hidden');
      } else {
        body.classList.add('hidden');
      }
      caret.textContent = S.open[openKey] ? '▴' : '▾';
    };

    box.appendChild(head);
    box.appendChild(body);
    return { box: box, body: body };
  }

  /* ---------------- 状态刷新 ---------------- */
  // 动画是跨载体类目，豆瓣会用题材覆盖掉「动画」，所以选动画时题材不可用
  function updateGenreLock() {
    var box = document.getElementById('lvf-genre-group');
    if (!box) return;
    var locked = L.content(S.type).lockGenre === true;
    var btns = box.querySelectorAll('[data-lvf-key="genre"]');
    for (var i = 0; i < btns.length; i++) {
      if (locked) {
        btns[i].setAttribute('disabled', 'disabled');
        btns[i].classList.add('opacity-40');
      } else {
        btns[i].removeAttribute('disabled');
        btns[i].classList.remove('opacity-40');
      }
    }
    var head = box.querySelector('.lvf-group-head');
    var label = head ? head.querySelector('span') : null;
    if (label) label.textContent = locked ? '题材（' + S.type + '下不可用）' : '题材';
  }

  function updateActive() {
    var btns = document.querySelectorAll('[data-lvf-key]');
    for (var i = 0; i < btns.length; i++) {
      var b = btns[i];
      var on = isActive(b.getAttribute('data-lvf-key'), b.getAttribute('data-lvf-value'));
      if (on) {
        b.classList.add('bg-pink-600', 'text-white', 'border-pink-500');
        b.classList.remove('bg-gray-700', 'text-gray-300', 'border-gray-600');
      } else {
        b.classList.remove('bg-pink-600', 'text-white', 'border-pink-500');
        b.classList.add('bg-gray-700', 'text-gray-300', 'border-gray-600');
      }
    }
  }

  function updateSortHint() {
    var hint = document.getElementById('lvf-sort-hint');
    if (!hint) return;
    var ts = L.todaySort();
    if (ts.manual) {
      hint.textContent = '';
    } else {
      hint.textContent = '每日轮换 · ' + (ts.value === 'T' ? '热度' : '评分');
    }
  }

  function updateActiveBar() {
    var bar = document.getElementById('lvf-active-bar');
    if (!bar) return;
    bar.innerHTML = '';

    var chips = [];
    if (S.type !== '全部') chips.push({ key: 'type', label: S.type });
    if (S.list) chips.push({ key: 'list', label: S.list });
    if (S.genre) chips.push({ key: 'genre', label: S.genre });
    if (S.country) chips.push({ key: 'country', label: S.country });
    if (S.year) chips.push({ key: 'year', label: S.year + ' 年' });
    if (S.sort) chips.push({ key: 'sort', label: (S.sort === 'T' ? '热度' : '评分') });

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

    for (var i = 0; i < chips.length; i++) {
      (function (c) {
        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'px-2 py-1 text-xs rounded bg-gray-800 text-gray-200 border border-gray-600';
        b.textContent = c.label + ' ✕';
        b.onclick = function () { clearOne(c.key); };
        wrap.appendChild(b);
      })(chips[i]);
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
  function pick(key, value) {
    if (key === 'type') {
      S.type = value;
      if (L.content(value).lockGenre) S.genre = '';
      S.list = '';
    } else if (key === 'sort') {
      S.sort = value;
      L.lockSortForToday(value);
    } else if (key === 'list') {
      S.list = (S.list === value) ? '' : value;
      if (S.list) {
        S.genre = '';
        S.country = '';
        S.year = '';
        S.type = '电影';
      }
    } else {
      S[key] = (S[key] === value) ? '' : value;
      if (S[key]) S.list = '';
    }
    S.start = 0;
    S.loaded = 0;
    window.noMoreSearchPageFilterItems = false;
    if (key === 'type' || key === 'list' || key === 'genre') refreshGenres();
    updateActive();
    updateGenreLock();
    updateActiveBar();
    updateSortHint();
    scheduleApply();
  }

  function clearOne(key) {
    if (key === 'sort') {
      S.sort = '';
      try {
        localStorage.removeItem('lvfSortManualDay');
        localStorage.removeItem('lvfSortValue');
      } catch (e) {}
    } else if (key === 'type') {
      S.type = '全部';
    } else {
      S[key] = '';
    }
    if (key === 'type' || key === 'genre') refreshGenres();
    S.start = 0;
    S.loaded = 0;
    window.noMoreSearchPageFilterItems = false;
    updateActive();
    updateGenreLock();
    updateActiveBar();
    updateSortHint();
    scheduleApply();
  }

  function clearAll() {
    S.type = '全部';
    S.sort = '';
    S.list = '';
    S.genre = '';
    S.country = '';
    S.year = '';
    S.start = 0;
    S.loaded = 0;
    try {
      localStorage.removeItem('lvfSortManualDay');
      localStorage.removeItem('lvfSortValue');
    } catch (e) {}
    window.noMoreSearchPageFilterItems = false;
    refreshGenres();
    updateActive();
    updateGenreLock();
    updateActiveBar();
    updateSortHint();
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
      // 空结果疑似豆瓣限流：等 900ms 重试一次
      return L.sleep(900).then(function () {
        return fetchNewDoubanSearch(params);
      }).then(L.subjectsOf);
    });
  }

  function applyFilter(isMore) {
    var grid = document.getElementById('douban-filter-items-grid');
    var countEl = document.getElementById('doubanFilterResultsCount');
    var loadingEl = document.getElementById('loading');
    if (!grid || !countEl) return;
    if (isMore && (window.isLoadingSearchPageFilters || window.noMoreSearchPageFilterItems)) return;

    window.isLoadingSearchPageFilters = true;
    if (loadingEl) loadingEl.style.display = 'flex';

    if (!isMore) {
      S.start = 0;
      S.loaded = 0;
      window.noMoreSearchPageFilterItems = false;
      grid.innerHTML = '<p class="col-span-full text-center text-gray-400 py-8">正在加载筛选结果…</p>';
      countEl.textContent = '0';
    }

    var plan = L.buildRequests(S);
    var start = S.start;
    var job;

    if (plan.mode === 'list') {
      var url = 'https://movie.douban.com/j/search_subjects?type=movie&tag=' +
        encodeURIComponent(plan.old.tag) + '&sort=' + plan.old.sort +
        '&page_limit=20&page_start=' + start;
      job = fetchDoubanData(url).then(function (d) {
        var arr = L.subjectsOf(d);
        return { list: arr, short: arr.length < L.ITEMS_PER_PAGE };
      });
    } else {
      var tasks = [];
      for (var i = 0; i < plan.reqs.length; i++) tasks.push(fetchOne(plan.reqs[i], start));
      var sortKey = plan.reqs[0].sort;
      job = Promise.all(tasks).then(function (lists) {
        var short = false;
        for (var k = 0; k < lists.length; k++) {
          if (lists[k].length < L.ITEMS_PER_PAGE) short = true;
        }
        var merged = lists.length === 1 ? lists[0] : L.mergeSubjects(lists, sortKey);
        return { list: merged, short: short };
      });
    }

    job.then(function (r) {
      var list = r.list || [];
      if (!isMore) grid.innerHTML = '';
      S.start += L.ITEMS_PER_PAGE;

      if (!list.length) {
        if (!isMore) {
          grid.innerHTML = '<p class="col-span-full text-center text-gray-500 py-8">没有找到符合条件的影片，换个条件试试。</p>';
        }
        window.noMoreSearchPageFilterItems = true;
        return;
      }

      if (typeof renderCategoryGridCards === 'function') {
        renderCategoryGridCards({ subjects: list }, grid);
      }
      S.loaded += list.length;
      var playable = markPlayable(grid);
      countEl.textContent = playable ? String(S.loaded) + ' 个 · ' + playable + ' 个有资源' : String(S.loaded);
      if (r.short) window.noMoreSearchPageFilterItems = true;
    }).catch(function (e) {
      console.warn('筛选失败', e);
      if (!isMore) {
        grid.innerHTML = '<p class="col-span-full text-center text-red-500 py-8">加载筛选结果失败，请稍后重试。</p>';
      }
    }).then(function () {
      window.isLoadingSearchPageFilters = false;
      if (loadingEl) loadingEl.style.display = 'none';
    });
  }

  /* ---------------- 状态存取 ---------------- */
  function saveState() {
    var page = document.getElementById('page-filter');
    if (!page || page.classList.contains('hidden')) return;
    try {
      sessionStorage.setItem(STATE_KEY, JSON.stringify(S));
    } catch (e) {}
  }

  function restoreState() {
    try {
      var raw = sessionStorage.getItem(STATE_KEY);
      if (!raw) return false;
      var st = JSON.parse(raw);
      var keys = ['type', 'sort', 'list', 'genre', 'country', 'year', 'open'];
      for (var i = 0; i < keys.length; i++) {
        if (st[keys[i]] !== undefined) S[keys[i]] = st[keys[i]];
      }
      if (!S.open) S.open = { genre: false, country: false, year: false, yearEarly: false };
    } catch (e) {}
    return false;
  }

  /* ---------------- 覆盖旧实现 ---------------- */
  window.initDoubanFilterControls = function (containerId) {
    renderControls(containerId);
  };
  window.applySearchPageFilters = applyFilter;
  window.saveFilterPageState = saveState;
  window.restoreFilterPageState = restoreState;
})();

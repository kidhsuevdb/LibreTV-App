/* ============================================================
 * 筛选页 v2（3.2.2）
 * 六组：内容类型 / 榜单 / 类型 / 地区 / 年份 / 排序
 * - 榜单：旧接口（热门/最新/经典/豆瓣高分/冷门佳片），tag + sort
 * - 类型/地区/年份：新接口 genres / countries / tags=类型,年份，排序 T/R/S 真生效
 * ============================================================ */
(function () {
  'use strict';

  var S = window.filterV2State || (window.filterV2State = {
    contentType: '电影', list: '', genre: '', country: '', year: '', sort: 'S',
    start: 0, mode: 'new', loaded: 0
  });

  var GROUPS = [
    { key: 'contentType', label: '内容类型', options: ['全部', '电影', '电视剧', '综艺', '动画', '纪录片', '短片'] },
    { key: 'list', label: '榜单', options: ['热门', '最新', '经典', '豆瓣高分', '冷门佳片'] },
    { key: 'genre', label: '类型', options: ['全部', '喜剧', '爱情', '动作', '科幻', '悬疑', '犯罪', '惊悚', '冒险', '音乐', '历史', '奇幻', '恐怖', '战争', '传记', '歌舞', '武侠', '灾难', '西部', '家庭', '剧情'] },
    { key: 'country', label: '地区', options: ['全部', '中国大陆', '美国', '香港', '台湾', '日本', '韩国', '英国', '法国', '德国', '意大利', '西班牙', '印度', '泰国'] },
    { key: 'year', label: '年份', options: ['全部', '2026', '2025', '2024', '2023', '2022', '2021', '2020', '2019', '2018', '2017', '2016', '2015'] },
    { key: 'sort', label: '排序', options: [{ name: '热度', value: 'T' }, { name: '最新', value: 'R' }, { name: '评分', value: 'S' }] }
  ];

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function isActive(key, value) {
    if (key === 'sort') return S.sort === value;
    if (key === 'contentType') return value === '全部' ? S.contentType === '全部' : S.contentType === value;
    if (key === 'list') return S.list === value;
    return value === '全部' ? !S[key] : S[key] === value;
  }

  function valueOf(opt) { return typeof opt === 'object' ? opt.value : opt; }
  function nameOf(opt) { return typeof opt === 'object' ? opt.name : opt; }

  function renderControls(containerId) {
    var container = document.getElementById(containerId);
    if (!container) return;
    container.innerHTML = '';
    GROUPS.forEach(function (group) {
      var box = document.createElement('div');
      box.className = 'mb-4';
      var h = document.createElement('h4');
      h.className = 'text-lg font-semibold text-gray-300 mb-2';
      h.textContent = group.label;
      box.appendChild(h);
      var row = document.createElement('div');
      row.className = 'flex flex-wrap gap-2';
      group.options.forEach(function (opt) {
        var value = valueOf(opt);
        var name = nameOf(opt);
        var b = document.createElement('button');
        b.textContent = name;
        b.className = 'px-3 py-1.5 text-sm font-medium rounded-md border transition-colors duration-200 ' +
          (isActive(group.key, value) ? 'bg-pink-600 text-white border-pink-500' : 'bg-gray-700 text-gray-300 border-gray-600 hover:bg-gray-600 hover:text-white');
        b.onclick = function () { pick(group.key, value); };
        row.appendChild(b);
      });
      box.appendChild(row);
      container.appendChild(box);
    });
  }

  function pick(key, value) {
    if (key === 'sort') {
      S.sort = value;
    } else if (key === 'contentType') {
      S.contentType = value;
    } else if (key === 'list') {
      S.list = (S.list === value) ? '' : value;
      if (S.list) { S.genre = ''; S.country = ''; S.year = ''; }
      S.mode = S.list ? 'list' : 'new';
    } else {
      S[key] = (value === '全部' || S[key] === value) ? '' : value;
      if (S[key]) S.list = '';
      S.mode = S.list ? 'list' : 'new';
    }
    S.start = 0;
    S.loaded = 0;
    window.noMoreSearchPageFilterItems = false;
    renderControls('douban-filter-controls-area');
    applyFilter(false);
  }

  function contentTypeToOldType(ct) {
    if (ct === '电视剧' || ct === '综艺') return 'tv';
    return 'movie';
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

    var promise;
    if (S.mode === 'list' && S.list) {
      var sort = S.sort === 'T' ? 'recommend' : (S.sort === 'R' ? 'time' : 'rank');
      var url = 'https://movie.douban.com/j/search_subjects?type=' + contentTypeToOldType(S.contentType) +
        '&tag=' + encodeURIComponent(S.list) + '&sort=' + sort +
        '&page_limit=20&page_start=' + S.start;
      promise = fetchDoubanData(url);
    } else {
      var tags = S.contentType === '全部' ? '' : S.contentType;
      if (S.year) tags = tags ? tags + ',' + S.year : S.year;
      promise = fetchNewDoubanSearch({
        tags: tags,
        genres: S.genre,
        countries: S.country,
        sort: S.sort,
        range: '0,20',
        start: String(S.start)
      });
    }

    Promise.resolve(promise).then(function (data) {
      var subjects = (data && (data.subjects || data.data)) || [];
      if (!Array.isArray(subjects)) subjects = [];
      if (!subjects.length) {
        if (!isMore) grid.innerHTML = '<p class="col-span-full text-center text-gray-500 py-8">没有找到符合条件的内容。</p>';
        window.noMoreSearchPageFilterItems = true;
        return;
      }
      if (!isMore) grid.innerHTML = '';
      if (typeof renderCategoryGridCards === 'function') {
        renderCategoryGridCards({ subjects: subjects }, grid);
      }
      S.start += subjects.length;
      S.loaded += subjects.length;
      countEl.textContent = String(S.loaded);
      if (subjects.length < 20) window.noMoreSearchPageFilterItems = true;
    }).catch(function (e) {
      console.warn('筛选失败', e);
      if (!isMore) grid.innerHTML = '<p class="col-span-full text-center text-red-500 py-8">加载筛选结果失败，请稍后重试。</p>';
    }).then(function () {
      window.isLoadingSearchPageFilters = false;
      if (loadingEl) loadingEl.style.display = 'none';
    });
  }

  // 覆盖旧实现
  window.initDoubanFilterControls = function (containerId) { renderControls(containerId); };
  window.applySearchPageFilters = applyFilter;
  window.saveFilterPageState = function () {
    var page = document.getElementById('page-filter');
    if (!page || page.classList.contains('hidden')) return;
    try { sessionStorage.setItem('lvFilterV2', JSON.stringify(S)); } catch (e) {}
  };
  window.restoreFilterPageState = function () {
    try {
      var raw = sessionStorage.getItem('lvFilterV2');
      if (!raw) return false;
      var st = JSON.parse(raw);
      Object.keys(st).forEach(function (k) { if (k in S) S[k] = st[k]; });
      S.start = 0;
      S.loaded = 0;
      S.mode = S.list ? 'list' : 'new';
      window.noMoreSearchPageFilterItems = false;
    } catch (e) {}
    return false; // 交给调用方重新渲染并拉数据
  };
})();

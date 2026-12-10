/* ============================================================
 * LibreTV 筛选核心 v3（手机版 / 电视版共用，两份内容保持一致）
 * 只放数据与纯逻辑：分类表、请求构造、每日轮换、合并去重
 * 兼容 Chromium 74：不使用可选链与空值合并语法。别再往注释里写这两个符号，ci/prepare.mjs 会按字面量 grep。
 * ============================================================ */
(function () {
  'use strict';

  var LVF = window.LVF = {};

  LVF.ITEMS_PER_PAGE = 20;

  // 内容类型：选中值即标签。全部 = 电影 ∪ 电视剧（两次请求合并）
  // 六类：电影 / 电视剧 / 综艺 / 动画 / 纪录片 / 短片（纪录片、短片从「题材」提上来）
  LVF.contentTypes = [
    { label: '全部', tags: ['电影', '电视剧'] },
    { label: '电影', tags: ['电影'] },
    { label: '电视剧', tags: ['电视剧'] },
    { label: '综艺', tags: ['综艺'] },
    { label: '动画', tags: ['动画'], lockGenre: true },
    { label: '纪录片', tags: ['纪录片'], lockGenre: true },
    { label: '短片', tags: ['短片'], lockGenre: true }
  ];

  // 排序：只留热度 / 评分。「最新」实测是未上映无评分片，已移除
  LVF.sorts = [
    { label: '热度', value: 'T' },
    { label: '评分', value: 'S' }
  ];

  // 榜单：快捷入口，走旧接口，点了会清空题材/地区/年份
  LVF.lists = [
    { label: '豆瓣高分', tag: '豆瓣高分', sort: 'recommend' },
    { label: '冷门佳片', tag: '冷门佳片', sort: 'recommend' }
  ];

  // 题材分两张表：电影的 genres 和电视剧的根本不是一套
  LVF.genresMovie = [
    '喜剧', '爱情', '动作', '科幻', '悬疑', '犯罪', '惊悚', '冒险',
    '音乐', '历史', '奇幻', '恐怖', '战争', '传记', '歌舞', '武侠',
    '灾难', '西部', '家庭', '剧情'
  ];
  LVF.genresTv = [
    '剧情', '爱情', '悬疑', '古装', '家庭', '喜剧', '犯罪', '历史',
    '战争', '奇幻', '武侠', '科幻', '青春', '都市', '年代', '谍战',
    '职场', '传记', '灾难', '西部'
  ];
  // 兼容旧引用：默认电影表
  LVF.genres = LVF.genresMovie;
  LVF.genresFor = function (typeLabel) {
    return typeLabel === '电视剧' ? LVF.genresTv : LVF.genresMovie;
  };

  // 地区：label 是界面显示名，value 是豆瓣实际请求值
  LVF.countries = [
    { label: '中国大陆', value: '中国大陆' },
    { label: '中国香港', value: '香港' },
    { label: '中国台湾', value: '台湾' },
    { label: '美国', value: '美国' },
    { label: '日本', value: '日本' },
    { label: '韩国', value: '韩国' },
    { label: '英国', value: '英国' },
    { label: '法国', value: '法国' },
    { label: '德国', value: '德国' },
    { label: '意大利', value: '意大利' },
    { label: '西班牙', value: '西班牙' },
    { label: '印度', value: '印度' },
    { label: '泰国', value: '泰国' },
    { label: '俄罗斯', value: '俄罗斯' },
    { label: '加拿大', value: '加拿大' },
    { label: '澳大利亚', value: '澳大利亚' },
    { label: '瑞典', value: '瑞典' },
    { label: '丹麦', value: '丹麦' },
    { label: '巴西', value: '巴西' },
    { label: '伊朗', value: '伊朗' }
  ];

  // 年份：近 10 年横排，「更早」再展开到 1980
  LVF.yearsRecent = [];
  LVF.yearsEarly = [];
  (function () {
    var y;
    for (y = 2026; y >= 2017; y--) LVF.yearsRecent.push(String(y));
    for (y = 2016; y >= 1980; y--) LVF.yearsEarly.push(String(y));
  })();

  function bjDate() {
    var now = new Date();
    var bj = new Date(now.getTime() + 8 * 3600 * 1000);
    return bj.toISOString().slice(0, 10);
  }
  function bjDayIndex() {
    var d = bjDate().split('-');
    return Math.floor(Date.UTC(Number(d[0]), Number(d[1]) - 1, Number(d[2])) / 86400000);
  }
  LVF.bjDate = bjDate;
  LVF.bjDayIndex = bjDayIndex;

  // 今日轮换排序：单双日交替 T / S；用户当天手动选过就尊重手选
  var MANUAL_DAY_KEY = 'lvfSortManualDay';
  var MANUAL_VALUE_KEY = 'lvfSortValue';

  LVF.todaySort = function () {
    try {
      if (localStorage.getItem(MANUAL_DAY_KEY) === bjDate()) {
        var v = localStorage.getItem(MANUAL_VALUE_KEY);
        if (v === 'T' || v === 'S') return { value: v, manual: true };
      }
    } catch (e) {}
    return { value: (bjDayIndex() % 2 === 0 ? 'T' : 'S'), manual: false };
  };

  LVF.lockSortForToday = function (value) {
    try {
      localStorage.setItem(MANUAL_DAY_KEY, bjDate());
      localStorage.setItem(MANUAL_VALUE_KEY, value);
    } catch (e) {}
  };

  LVF.content = function (label) {
    var i;
    for (i = 0; i < LVF.contentTypes.length; i++) {
      if (LVF.contentTypes[i].label === label) return LVF.contentTypes[i];
    }
    return LVF.contentTypes[0];
  };

  LVF.countryValue = function (label) {
    if (!label) return '';
    var i;
    for (i = 0; i < LVF.countries.length; i++) {
      if (LVF.countries[i].label === label) return LVF.countries[i].value;
    }
    return label;
  };

  // state -> { mode:'new'|'list', reqs:[...] } 或 { mode:'list', old:{tag,sort} }
  LVF.buildRequests = function (state) {
    if (state.list) {
      var listDef = null;
      var i;
      for (i = 0; i < LVF.lists.length; i++) {
        if (LVF.lists[i].label === state.list) listDef = LVF.lists[i];
      }
      return {
        mode: 'list',
        old: { tag: listDef ? listDef.tag : state.list, sort: listDef ? listDef.sort : 'recommend' }
      };
    }
    var ct = LVF.content(state.type);
    var sort = state.sort || LVF.todaySort().value;
    var reqs = [];
    for (var j = 0; j < ct.tags.length; j++) {
      var tags = ct.tags[j];
      if (state.year) tags = tags + ',' + state.year;
      var allow = LVF.genresFor(ct.label);
      var genre = !ct.lockGenre && state.genre && allow.indexOf(state.genre) >= 0 ? state.genre : '';
      reqs.push({
        tags: tags,
        genres: ct.lockGenre ? '' : genre,
        countries: LVF.countryValue(state.country),
        sort: sort
      });
    }
    return { mode: 'new', reqs: reqs };
  };

  // 合并多来源结果：去重；热度交替插入，评分按 rate 降序
  LVF.mergeSubjects = function (lists, sortBy) {
    var seen = {};
    var out = [];
    function push(item) {
      if (!item || !item.id || seen[item.id]) return;
      seen[item.id] = 1;
      out.push(item);
    }
    var i, j;
    if (sortBy === 'T') {
      var max = 0;
      for (i = 0; i < lists.length; i++) max = Math.max(max, lists[i].length);
      for (i = 0; i < max; i++) {
        for (j = 0; j < lists.length; j++) {
          if (lists[j][i]) push(lists[j][i]);
        }
      }
    } else {
      for (i = 0; i < lists.length; i++) {
        for (j = 0; j < lists[i].length; j++) push(lists[i][j]);
      }
      out.sort(function (x, y) {
        var rx = parseFloat(x.rate) || 0;
        var ry = parseFloat(y.rate) || 0;
        return ry - rx;
      });
    }
    return out;
  };

  LVF.subjectsOf = function (data) {
    if (!data) return [];
    var arr = data.subjects || data.data;
    return Array.isArray(arr) ? arr : [];
  };

  LVF.sleep = function (ms) {
    return new Promise(function (r) { setTimeout(r, ms); });
  };
})();

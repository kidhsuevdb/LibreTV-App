/* ============================================================
 * LibreTV 筛选核心 v4（手机版 / 电视版共用，两份内容保持一致）
 * 只放数据与纯逻辑：分层表、请求构造、合并去重
 *
 * v4 改了分类模型（用户 2026-12-11 定）：
 *   以前是平铺七类，动画/纪录片/短片 和 电影/电视剧 交叉，重复。
 *   现在正交两层：
 *     形态层 forms：全部 / 电影 / 电视剧 / 综艺 / 短剧 / AI漫剧
 *     属性层 attrs：动画 / 纪录片 / 短片（只在长片形态下可叠加，可多选）
 *   多选 = 分段：选了 电影+短剧，出两段，各段各排各的，不并成一锅。
 *
 * 兼容 Chromium 74：不用可选链、不用空值合并。
 * ============================================================ */
(function () {
  'use strict';

  var LVF = (window.LVF = {});

  LVF.ITEMS_PER_PAGE = 20;

  /* ---------------- 形态层 ---------------- */
  /* long=true 走豆瓣；kind='short'/'manju' 走 remote/shorts.json */
  LVF.forms = [
    { key: 'all', label: '全部', tags: ['电影', '电视剧'], long: true },
    { key: 'movie', label: '电影', tags: ['电影'], long: true },
    { key: 'tv', label: '电视剧', tags: ['电视剧'], long: true },
    { key: 'variety', label: '综艺', tags: ['综艺'], long: true, noAttr: true },
    { key: 'short', label: '短剧', kind: 'short' },
    { key: 'manju', label: 'AI漫剧', kind: 'manju' }
  ];

  /* ---------------- 属性层 ---------------- */
  /* 豆瓣 new_search_subjects 的 genres 白名单，实测可叠加（一条一个请求后合并） */
  LVF.attrs = ['动画', '纪录片', '短片'];

  LVF.form = function (key) {
    for (var i = 0; i < LVF.forms.length; i++) {
      if (LVF.forms[i].key === key) return LVF.forms[i];
    }
    return LVF.forms[0];
  };

  /* 综艺下没有属性；纯短剧/漫剧下属性层整块隐藏 */
  LVF.attrAllowed = function (formKey) {
    var f = LVF.form(formKey);
    return !!f.long && !f.noAttr;
  };

  /* ---------------- 短剧二级题材 ---------------- */
  /* key 与 scripts/shorts.mjs 的 GENRES 一一对应，改了要两边一起改 */
  LVF.shortGenres = [
    { key: 'gufeng', label: '古装仙侠' },
    { key: 'dushi', label: '现代都市' },
    { key: 'chuanyue', label: '年代穿越' },
    { key: 'zongcai', label: '言情总裁' },
    { key: 'minguo', label: '重生民国' },
    { key: 'shuangju', label: '反转爽剧' },
    { key: 'xuanyi', label: '脑洞悬疑' },
    { key: 'nvyu', label: '女频恋爱' }
  ];

  /* ---------------- 排序 ---------------- */
  /* 长片按豆瓣热度/评分每日轮换；短剧按更新，豆瓣那套对它们不适用 */
  LVF.sortsLong = [
    { label: '热度', value: 'T' },
    { label: '评分', value: 'S' }
  ];
  LVF.sortsShort = [
    { label: '最近更新', value: 'time' },
    { label: '完结优先', value: 'done' }
  ];

  /* ---------------- 榜单 ---------------- */
  /* 随形态变：长片走豆瓣两个榜，短剧走自己的两个 */
  LVF.lists = [
    { label: '豆瓣高分', tag: '豆瓣高分', sort: 'recommend', scope: 'long' },
    { label: '冷门佳片', tag: '冷门佳片', sort: 'recommend', scope: 'long' },
    { label: '最新更新', sort: 'time', scope: 'short' },
    { label: '已完结', sort: 'done', scope: 'short' }
  ];

  /* ---------------- 题材（长片，两张表） ---------------- */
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
  LVF.genres = LVF.genresMovie;
  LVF.genresFor = function (formKey) {
    return formKey === 'tv' ? LVF.genresTv : LVF.genresMovie;
  };

  /* ---------------- 地区 ---------------- */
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

  /* ---------------- 年份 ---------------- */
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

  /* 今日轮换排序：单双日交替 T / S；用户当天手动选过就尊重手选 */
  var MANUAL_DAY_KEY = 'lvfSortManualDay';
  var MANUAL_VALUE_KEY = 'lvfSortValue';

  LVF.todaySort = function () {
    try {
      if (localStorage.getItem(MANUAL_DAY_KEY) === bjDate()) {
        var v = localStorage.getItem(MANUAL_VALUE_KEY);
        if (v === 'T' || v === 'S') return { value: v, manual: true };
      }
    } catch (e) {}
    return { value: bjDayIndex() % 2 === 0 ? 'T' : 'S', manual: false };
  };

  LVF.lockSortForToday = function (value) {
    try {
      localStorage.setItem(MANUAL_DAY_KEY, bjDate());
      localStorage.setItem(MANUAL_VALUE_KEY, value);
    } catch (e) {}
  };

  LVF.countryValue = function (label) {
    if (!label) return '';
    var i;
    for (i = 0; i < LVF.countries.length; i++) {
      if (LVF.countries[i].label === label) return LVF.countries[i].value;
    }
    return label;
  };

  LVF.hasLong = function (forms) {
    var i;
    for (i = 0; i < forms.length; i++) if (LVF.form(forms[i]).long) return true;
    return false;
  };
  LVF.hasShort = function (forms) {
    return forms.indexOf('short') >= 0;
  };
  LVF.hasManju = function (forms) {
    return forms.indexOf('manju') >= 0;
  };

  /* ---------------- 分服构造 ----------------
   * state = { forms:[key], attrs:[], genre, sgenre, country, year, sort, list }
   * 返回 [{ key, label, kind:'douban'|'short'|'manju', reqs, sort }]
   */
  LVF.plan = function (state) {
    var segs = [];
    var forms = state.forms && state.forms.length ? state.forms : ['all'];
    var i, j, k;

    /* 榜单是快捷入口：只对长片生效，且独占结果 */
    if (state.list) {
      var def = null;
      for (i = 0; i < LVF.lists.length; i++) if (LVF.lists[i].label === state.list) def = LVF.lists[i];
      if (def && def.scope === 'long') {
        return [
          {
            key: 'list',
            label: def.label,
            kind: 'douban',
            sort: def.sort,
            listUrl:
              'https://movie.douban.com/j/search_subjects?type=movie&tag=' +
              encodeURIComponent(def.tag) +
              '&sort=' + def.sort + '&page_limit=20&page_start={start}'
          }
        ];
      }
    }

    for (i = 0; i < forms.length; i++) {
      var f = LVF.form(forms[i]);
      if (!f.long) {
        segs.push({ key: f.key, label: f.label, kind: f.key, sort: state.sort });
        continue;
      }
      var attrs = f.noAttr ? [] : state.attrs || [];
      var useAttrs = attrs.length ? attrs : [''];
      var reqs = [];
      for (j = 0; j < f.tags.length; j++) {
        /* 电影和电视剧的题材表不是一套：按 tag 各自判断，别让另一半请求白跑 */
        var tagKey = f.tags[j] === '电视剧' ? 'tv' : 'movie';
        var allow = LVF.genresFor(tagKey);
        var genre = state.genre && allow.indexOf(state.genre) >= 0 ? state.genre : '';
        for (k = 0; k < useAttrs.length; k++) {
          var tags = f.tags[j];
          if (state.year) tags = tags + ',' + state.year;
          reqs.push({
            tags: tags,
            genres: useAttrs[k] || genre,
            countries: LVF.countryValue(state.country),
            sort: state.sort === 'T' || state.sort === 'S' ? state.sort : LVF.todaySort().value
          });
        }
      }
      var label = f.key === 'all' ? '电影 · 电视剧' : f.label;
      if (state.attrs && state.attrs.length && !f.noAttr) label += ' · ' + state.attrs.join('·');
      segs.push({ key: f.key, label: label, kind: 'douban', reqs: reqs, sort: reqs[0] ? reqs[0].sort : 'T' });
    }
    return segs;
  };

  /* ---------------- 合并 ---------------- */
  /* 豆瓣多请求合并：热度交替插入，评分按 rate 降序 */
  LVF.mergeSubjects = function (lists, sortBy) {
    var seen = {};
    var out = [];
    function push(item) {
      if (!item || !item.id || seen[item.id]) return;
      seen[item.id] = 1;
      out.push(item);
    }
    var i, j;
    if (sortBy === 'T' || sortBy === 'recommend') {
      var max = 0;
      for (i = 0; i < lists.length; i++) max = Math.max(max, lists[i].length);
      for (i = 0; i < max; i++) {
        for (j = 0; j < lists.length; j++) if (lists[j][i]) push(lists[j][i]);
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

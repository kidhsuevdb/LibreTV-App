/* ============================================================
 * flags.js —— 4.4.0 统一实验开关
 *
 * 规则：
 *   · 默认开（settingsIA 例外，默认关）；关掉 = 回到 4.3.3 旧行为
 *   · 读 localStorage['lvFlags']，写入仍是同一个键，旧开关不受影响
 *   · flag 在动作开始时读，不要求重启
 *   · 所有 flag 必须正交：settingsIA 只管设置页布局，不影响任何功能可用性
 *
 * 兼容 Chromium 74：不用可选链、不用空值合并、不用箭头函数。
 * ============================================================ */
(function () {
  'use strict';
  if (window.LVFlags) return;

  var K = 'lvFlags';

  /* 顺序即设置页展示顺序。tvOnly 只在电视上出现。 */
  var DEFS = [
    { k: 'stream', name: '流式搜索', sub: '先到先显示；关掉＝等全部源结算再画' },
    { k: 'emptyState', name: '空态说明', sub: '区分「源不可达」「源里没有」「被过滤」' },
    { k: 'bootV2', name: '单文档起播', sub: '关掉＝回到旧的测速页起播' },
    { k: 'page2', name: '条件补页', sub: '第 1 页无严格命中时补 2–3 页；关掉＝只取第 1 页' },
    { k: 'split', name: '同名拆分/折叠', sub: '按类型/年份拆卡，同片版本折叠；关掉＝旧合并' },
    { k: 'timeout', name: '起播超时收紧', sub: 'manifest 8s / 分片 12s；关掉＝旧 20s' },
    { k: 'perf', name: '性能埋点', sub: '只存本机；关掉不再记录样本' },
    { k: 'tvCinema', name: '播放时自动全屏', sub: '电视：起播即进影院，返回退出；关掉＝保持带顶栏的播放页', tvOnly: true },
    /* 4.4.0 新增 */
    { k: 'health3', name: '三段式体检', sub: '采集源 → 网页源 → 关联诊断；关掉＝旧的只测采集源' },
    { k: 'srcState', name: '源三态保护', sub: '手动开/手动关/自动；关掉＝体检仍覆盖式改源' },
    { k: 'deadclick', name: '死点击计数', sub: '点了 2 秒没反应就记一条，只在诊断展开区出现' },
    { k: 'funnel', name: '操作链漏斗', sub: '点卡 → 详情 → 起播串成一条链；关掉不记录' },
    { k: 'settingsIA', name: '设置页合并', sub: '运行状态只留一个入口；关掉＝4.3.3 的双卡布局（默认关）' }
  ];

  /* settingsIA 是布局开关，风险面最大，默认关；其余默认开 */
  var OFF_BY_DEFAULT = { settingsIA: true };

  function read() {
    try {
      var v = JSON.parse(localStorage.getItem(K) || '{}');
      return (v && typeof v === 'object') ? v : {};
    } catch (e) { return {}; }
  }
  function write(f) {
    try { localStorage.setItem(K, JSON.stringify(f || {})); } catch (e) {}
  }
  function get(k) {
    var f = read();
    if (f[k] === undefined || f[k] === null) return OFF_BY_DEFAULT[k] !== true;
    return f[k] !== false;
  }
  function set(k, on) {
    var f = read();
    f[k] = !!on;
    write(f);
    return !!on;
  }
  /* 每条诊断样本都带这组快照，导出的数据才能按配置分组 */
  function all() {
    var out = {};
    for (var i = 0; i < DEFS.length; i++) out[DEFS[i].k] = get(DEFS[i].k) ? 1 : 0;
    return out;
  }
  /* 一行人类可读：流式 开 · 空态 开 · … */
  function line() {
    var parts = [];
    for (var i = 0; i < DEFS.length; i++) {
      var d = DEFS[i];
      if (d.tvOnly && !isTv()) continue;
      parts.push(d.name + ' ' + (get(d.k) ? '开' : '关'));
    }
    return parts.join(' · ');
  }
  function isTv() {
    try { if (window.__TV_MODE) return true; } catch (e) {}
    try { return !!(document.body && document.body.classList.contains('tv-rail')); } catch (e) { return false; }
  }

  window.LVFlags = {
    DEFS: DEFS,
    read: read,
    write: write,
    get: get,
    on: get,
    set: set,
    all: all,
    line: line,
    isTv: isTv
  };
})();

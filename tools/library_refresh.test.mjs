// 4.4.4 片库随机换页：只换页不改筛选/排序；每段各自前 5 页随机、换一批整页换、
// 本次运行内不重复、栏目切回不重抽、重开避开上一批。
// 运行：node tools/library_refresh.test.mjs
import fs from 'node:fs';
import { JSDOM } from 'jsdom';

const read = (p) => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8');
let pass = 0;
let fail = 0;
const ok = (c, m) => (c ? (pass++, console.log('  ✓ ' + m)) : (fail++, console.log('  ✗ ' + m)));

const HTML = `<!doctype html><body>
  <div id="page-filter">
    <div id="douban-filter-controls-area"></div>
    <div id="douban-filter-results-area">
      <div id="loading"></div>
      <button id="lvfShuffle" type="button">换一批</button>
      <span id="doubanFilterResultsCount">0</span>
      <div id="douban-filter-items-grid"></div>
    </div>
  </div>
</body>`;

function makeWindow(storage) {
  const dom = new JSDOM(HTML, { url: 'http://localhost/', runScripts: 'outside-only' });
  const w = dom.window;
  if (storage) for (const k in storage) w.localStorage.setItem(k, storage[k]);
  w.filterV3State = {
    forms: ['all'], attrs: [], genre: '', sgenre: '', country: '', year: '',
    sort: 'T', list: '',
    open: { attr: true, sgenre: false, genre: false, country: false, year: false, yearEarly: false }
  };
  w.showToast = function () {};
  w.scrollTo = function () {};
  w.renderCategoryGridCards = function (obj, grid) {
    var arr = obj.subjects || [];
    for (var i = 0; i < arr.length; i++) {
      var el = w.document.createElement('div');
      el.setAttribute('data-id', arr[i].id);
      grid.appendChild(el);
    }
  };
  w.fetchNewDoubanSearch = function (params) {
    var start = parseInt(params.start || '0', 10);
    var tag = params.tags || '';
    if (start > 80) return Promise.resolve({ subjects: [] });
    var subjects = [];
    for (var i = 0; i < 20; i++) {
      subjects.push({ id: tag + '|' + start + '|' + i, title: tag + (start + i), rate: '8.0' });
    }
    return Promise.resolve({ subjects: subjects });
  };
  w.Math.random = function () { return 0; };
  w.eval(read('public/js/filter_core.js'));
  w.eval(read('public/js/filter_v3.js'));
  return w;
}

function wait(ms) {
  return new Promise(function (r) { setTimeout(r, ms || 20); });
}

function snapshot(w) {
  var ids = [];
  var nodes = w.document.querySelectorAll('#douban-filter-items-grid [data-id]');
  for (var i = 0; i < nodes.length; i++) ids.push(nodes[i].getAttribute('data-id'));
  var pages = { '电影': new Set(), '电视剧': new Set() };
  for (var j = 0; j < ids.length; j++) {
    var parts = ids[j].split('|');
    if (pages[parts[0]]) pages[parts[0]].add(Math.floor(Number(parts[1]) / 20));
  }
  return { ids: ids, pages: pages };
}

function pageOf(set) {
  return set.size ? Array.from(set)[0] : -1;
}

function samePages(a, b) {
  return pageOf(a.pages['电影']) === pageOf(b.pages['电影'])
    && pageOf(a.pages['电视剧']) === pageOf(b.pages['电视剧']);
}

function copyStorage(w) {
  var out = {};
  for (var i = 0; i < w.localStorage.length; i++) {
    var k = w.localStorage.key(i);
    out[k] = w.localStorage.getItem(k);
  }
  return out;
}

/* ---------------- 初始加载：每段一页随机；换一批整页换且本会话不重复 ---------------- */
{
  const w = makeWindow();
  w.applySearchPageFilters();
  await wait();
  let s = snapshot(w);
  ok(s.ids.length === 40, '全部段=电影+电视剧各 20 条');
  ok(s.pages['电影'].size === 1 && s.pages['电视剧'].size === 1, '电影、电视剧各自只取一页');
  ok(pageOf(s.pages['电影']) === 0 && pageOf(s.pages['电视剧']) === 0, '初始随机页（固定随机数）命中第 1 页');

  const seen = { '电影': new Set(), '电视剧': new Set() };
  for (const tag of ['电影', '电视剧']) seen[tag].add(0);

  for (let n = 0; n < 4; n++) {
    const prev = snapshot(w);
    w.lvfShuffle();
    await wait();
    s = snapshot(w);
    ok(s.ids.length === 40, '第 ' + (n + 1) + ' 次换一批仍是整页 40 条');
    ok(!samePages(prev, s), '第 ' + (n + 1) + ' 次换一批整页换掉');
    for (const tag of ['电影', '电视剧']) {
      const p = pageOf(s.pages[tag]);
      ok(!seen[tag].has(p), tag + '第 ' + (n + 2) + ' 批没有重复本次运行看过的页');
      seen[tag].add(p);
    }
  }
  ok(seen['电影'].size === 5 && seen['电视剧'].size === 5, '前 5 页看完后才回卷');

  /* 5 页都看完后再换一批：清空本次记忆回卷，但仍避开上一批 */
  const beforeWrap = snapshot(w);
  w.lvfShuffle();
  await wait();
  const afterWrap = snapshot(w);
  ok(!samePages(beforeWrap, afterWrap), '回卷后仍避开上一批');
  ok(pageOf(afterWrap.pages['电影']) === 0 && pageOf(afterWrap.pages['电视剧']) === 0, '回卷重洗按随机规则重抽');

  /* ---------------- 从别的栏目切回片库：保留当前批次，不重抽 ---------------- */
  w.saveFilterPageState();
  ok(w.restoreFilterPageState() === true, '本次打开内切回片库不重新随机');

  /* ---------------- 重新打开 App：避开上一批 ---------------- */
  const store = copyStorage(w);
  const w2 = makeWindow(store);
  w2.applySearchPageFilters();
  await wait();
  const reopened = snapshot(w2);
  ok(pageOf(reopened.pages['电影']) !== pageOf(afterWrap.pages['电影'])
    && pageOf(reopened.pages['电视剧']) !== pageOf(afterWrap.pages['电视剧']),
  '重新打开 App 时避开上次那一批');
  ok(pageOf(reopened.pages['电影']) === 1 && pageOf(reopened.pages['电视剧']) === 1, '避开上一批后按随机规则选到下一页');
}

/* ---------------- 加载更多也只在本次的前 5 页里 ---------------- */
{
  const w = makeWindow();
  w.applySearchPageFilters();
  await wait();
  for (let n = 0; n < 5; n++) {
    w.applySearchPageFilters(true);
    await wait();
  }
  const s = snapshot(w);
  ok(s.ids.length === 200, '加载更多最多凑满前 5 页（每源 100 条，共 200）');
  ok(s.pages['电影'].size === 5 && s.pages['电视剧'].size === 5, '加载更多没有越过第 5 页');
}

console.log(`\n${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);

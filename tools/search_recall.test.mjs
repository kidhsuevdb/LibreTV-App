// 4.4.5 搜索召回回归：
// - T4 包含匹配不再在准入处被直接判死
// - 豆瓣规范名会真的拿去向源补搜，并贯穿准入/排序
// - 没有规范名时 T4 作为独立「可能是」卡展示，短查询不放行
// - 空态计数归零，旧搜索的数字不会残留
// 运行：node tools/search_recall.test.mjs
import fs from 'node:fs';
import { JSDOM } from 'jsdom';

const read = (p) => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const HTML = `<!doctype html><body>
  <section id="searchPage">
    <input id="searchInput" value="">
    <div id="resultsArea" class="hidden">
      <span id="searchResultsCount">0</span>
      <div id="results"></div>
    </div>
  </section>
</body>`;

let pass = 0;
let fail = 0;
const ok = (c, m) => (c ? (pass++, console.log('  ✓ ' + m)) : (fail++, console.log('  ✗ ' + m)));

const T1 = '无敌破坏王';
const T2 = '无敌破坏王2：大闹互联网';

function fixture(q) {
  const list = [];
  if (q === T1) list.push({ vod_name: T1, vod_id: '1', vod_year: '2012', type_name: '电影' });
  if (T2.indexOf(q) >= 0 || q.indexOf('无敌破坏王2') >= 0) {
    list.push({ vod_name: T2, vod_id: '2', vod_year: '2018', type_name: '电影' });
  }
  return list;
}

function env(opts) {
  opts = opts || {};
  const dom = new JSDOM(HTML, { url: 'http://localhost/', runScripts: 'outside-only' });
  const w = dom.window;
  w.isPasswordProtected = () => false;
  w.isPasswordVerified = () => true;
  w.saveSearchHistory = () => {};
  w.showLoading = () => {};
  w.hideLoading = () => {};
  w.showToast = () => {};
  w.scrollTo = () => {};
  w.selectedAPIs = ['a'];
  w.API_SITES = { a: { name: '测试源', api: 'https://a.example' } };
  w.API_CONFIG = { search: { path: '?wd=', pagePath: '?wd={query}&pg={page}', headers: {} } };
  w.LVWebSites = { enabled: () => [], names: () => [], searchUrl: (u) => u };
  w.SITE_CONFIG = { version: 'test' };
  w.tauriConstants = {
    invoke: (cmd, args) => {
      const url = String((args && args.options && args.options.url) || '');
      const u = new URL(url);
      if (u.hostname === 'movie.douban.com') return Promise.resolve({ status: 200, body: '[]' });
      const q = u.searchParams.get('wd') || '';
      const list = fixture(q).map((x) => Object.assign({}, x, { source_code: 'a' }));
      return Promise.resolve({ status: 200, body: JSON.stringify({ list: list, total: list.length }) });
    }
  };

  if (opts.flags) w.localStorage.setItem('lvFlags', JSON.stringify(opts.flags));
  w.eval(read('public/js/pinyin_data.js'));
  w.eval(read('public/js/query_plan.js'));
  w.eval(read('public/js/search_rank.js'));
  w.eval(read('public/js/search_logic.js'));
  w.LVSearchRank.loadAliases = () => Promise.resolve(opts.aliases || []);
  w.LVSearchRank.suggest = (q) => Promise.resolve(opts.suggests && opts.suggests[q] ? opts.suggests[q] : []);
  return w;
}

async function run(w, q) {
  w.document.getElementById('searchInput').value = q;
  await w.search();
}

function waitDone(w) {
  return new Promise((resolve, reject) => {
    let n = 0;
    const t = setInterval(() => {
      const s = w.LVLastSearch;
      if (s && s.done) { clearInterval(t); resolve(s); return; }
      if (++n > 300) { clearInterval(t); reject(new Error('search timeout')); }
    }, 10);
  });
}

/* 1. 分档与准入：T4 不被当强命中，但规范名能把它提升为强命中 */
{
  const w = env({ flags: { stream: false } });
  const plan = w.LVQuery.plan('破坏王2');
  const item = { vod_name: T2, source_code: 'a' };
  ok(w.lvTierOf(item, plan, []) === 4, '“破坏王2”对规范标题是 T4 包含匹配');
  ok(w.lvAnyRelevant([item], plan, []) === null, 'T4 不冒充强命中');
  ok(w.lvAnyRelevant([item], plan, [{ title: T2 }]) === item, '规范名能把 T4 准入为强命中');
  ok(w.lvWeakItems([item], { plan: plan, canon: [] }).length === 1, 'T4 会留在 state.items 等展示');
  const shortPlan = w.LVQuery.plan('破坏');
  ok(w.lvWeakItems([item], { plan: shortPlan, canon: [] }).length === 0, '短查询不放 T4，避免泛词');
}

/* 2. 排序层：T4 是独立「可能是」，有规范名后不再是 related/possible */
{
  const w = env({ flags: { stream: false } });
  const item = { vod_name: T2, vod_id: '2', source_code: 'a', type_name: '电影' };
  const r1 = w.LVSearchRank.rank('破坏王2', [item], []);
  ok(r1.shows.length === 1 && r1.shows[0].possible === true, 'T4 卡标为 possible');
  const r2 = w.LVSearchRank.rank('破坏王2', [{ vod_name: T2, vod_id: '2', source_code: 'a', type_name: '电影' }], [{ title: T2 }]);
  ok(r2.shows.length === 1 && r2.shows[0].possible === false && r2.shows[0].related === false,
    '规范名命中后是真片卡，不再标可能是');
}

/* 3. 主路径：源先只回 T4，豆瓣规范名补搜后升级为真片卡 */
{
  const w = env({
    flags: { stream: false },
    suggests: { '破坏王2': [{ title: T2, year: '2018' }] }
  });
  await run(w, '破坏王2');
  const s = w.LVLastSearch;
  const html = w.document.getElementById('results').innerHTML;
  ok(s.hasStrong === true, '规范名补搜拿到强命中');
  ok(s.canon.some((x) => x.title === T2), '豆瓣规范名进入 state.canon');
  ok(html.indexOf(T2) >= 0, '结果里出现《' + T2 + '》');
  ok(html.indexOf('可能是') < 0, '强命中后不显示「可能是」');
  ok(w.document.getElementById('searchResultsCount').textContent === '1', '结果计数为 1');
}

/* 4. 副标题同样能补搜：大闹互联网 */
{
  const w = env({
    flags: { stream: false },
    suggests: { '大闹互联网': [{ title: T2, year: '2018' }] }
  });
  await run(w, '大闹互联网');
  const s = w.LVLastSearch;
  ok(s.hasStrong === true, '副标题查询也走规范名补搜命中');
  ok(w.document.getElementById('results').innerHTML.indexOf(T2) >= 0, '副标题查询显示真片');
}

/* 5. 没有豆瓣建议时：T4 作为独立「可能是」卡保留，不并进真片 */
{
  const w = env({ flags: { stream: false } });
  await run(w, '破坏王2');
  const s = w.LVLastSearch;
  const html = w.document.getElementById('results').innerHTML;
  ok(s.hasStrong === false, '没有规范名时不冒充强命中');
  ok(s.items.length === 1, 'T4 候选留在 state.items');
  ok(s.shows.length === 1 && s.shows[0].possible === true, 'T4 独立成 possible 卡');
  ok(html.indexOf('可能是') >= 0, '卡上显示「可能是」');
  ok(w.document.getElementById('searchResultsCount').textContent === '1', '可能是卡也计数');
}

/* 6. 别名准入：别名表命中时 A 阶段就能强命中，不必等豆瓣 */
{
  const w = env({
    flags: { stream: false },
    aliases: [{ alias: '破坏王2', title: T2, year: '2018' }]
  });
  await run(w, '破坏王2');
  const s = w.LVLastSearch;
  ok(s.hasStrong === true, '别名参与准入，A 阶段即强命中');
  ok(s.canon.some((x) => x.title === T2), '别名规范名进入 state.canon');
}

/* 7. 完整片名不回归；空态计数必须归零 */
{
  const w = env({ flags: { stream: false } });
  await run(w, T1);
  ok(w.document.getElementById('searchResultsCount').textContent === '2', '完整片名得到两条（原片+续集）');
  await run(w, '破坏');
  const s = w.LVLastSearch;
  ok(s.hasStrong === false && s.items.length === 0, '短查询不放 T4');
  ok(w.document.getElementById('searchResultsCount').textContent === '0', '空态计数归零，不残留上次的 2');
  ok(w.document.getElementById('results').innerHTML.indexOf('这批源里没有') >= 0, '空态仍说明源里没有');
}

/* 8. 流式默认路径：规范名补搜在后台完成后必须能升级并收尾 */
{
  const w = env({
    flags: { stream: true },
    suggests: { '破坏王2': [{ title: T2, year: '2018' }] }
  });
  await run(w, '破坏王2');
  const s = await waitDone(w);
  ok(s.hasStrong === true, '流式后台补搜拿到强命中');
  ok(w.document.getElementById('results').innerHTML.indexOf(T2) >= 0, '流式结果出现真片');
  ok(w.document.getElementById('searchResultsCount').textContent === '1', '流式终态计数为 1');
}

console.log('\n' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);

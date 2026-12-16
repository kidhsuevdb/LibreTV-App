// 4.4.3：多季作品在详情页用单行季条切换；详情工具与手机锁定入口删除；手机工具单排。
// 运行：node tools/series_ui.test.mjs
import fs from 'node:fs';
import { JSDOM } from 'jsdom';

const read = (p) => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8');
let pass = 0;
let fail = 0;
const ok = (c, m) => (c ? (pass++, console.log('  ✓ ' + m)) : (fail++, console.log('  ✗ ' + m)));

function dom() {
  return new JSDOM('<!doctype html><body><div id="modal"></div></body>', {
    url: 'http://localhost/', runScripts: 'outside-only'
  });
}

/* ---------------- 作品解析：季号 / 源认季 / 缓存 / 不误认 ---------------- */
{
  const d = dom();
  const w = d.window;
  const show = {
    title: '权力的游戏',
    seasonCount: 8,
    defaultSeason: 0,
    seasons: Array.from({ length: 8 }, (_, i) => ({
      season: i + 1,
      label: '第' + (i + 1) + '季',
      cands: i === 5 ? [{ source_code: '360', vod_id: 's6' }] : [{ source_code: '360', vod_id: 's' + (i + 1) }],
      hasNative: true
    }))
  };
  let calls = 0;
  w.lvBuildBackends = () => [{ kind: 'src', base: 'https://example.test', id: '360' }];
  w.lvFetchSource = () => {
    calls++;
    return Promise.resolve({ items: [{ vod_name: '权力的游戏 第1季', source_code: '360', vod_id: 's1' }] });
  };
  w.LVSearchRank = {
    stripSeasonLabel: (t) => String(t).replace(/第\d+季/g, '').trim(),
    parseSeason: (t) => {
      const m = String(t).match(/第(\d+)季/);
      return { season: m ? Number(m[1]) : 0, label: m ? '第' + m[1] + '季' : '' };
    },
    norm: (t) => String(t || '').replace(/\s+/g, ''),
    rank: () => ({ shows: [show] })
  };
  w.eval(read('public/js/series_context.js'));

  ok(w.LVSeries.pickSeasonIndex(show, '权力的游戏', '', '', 4) === 3, '显式季号选到第4季');
  ok(w.LVSeries.pickSeasonIndex(show, '权力的游戏', '360', 's6') === 5, '按源/id认到第6季');
  ok(w.LVSeries.pickSeasonIndex(show, '权力的游戏', '360', '不存在') === -1, '认不出季时不乱选');

  await w.LVSeries.resolve('权力的游戏 第1季', {}).then((s) => {
    ok(s === show, '解析到同一作品');
    ok(s.seasonCount === 8, '八季全部保留');
  });
  await w.LVSeries.resolve('权力的游戏', {}).then(() => {
    ok(calls === 1, '同一作品短时缓存，不重复打源');
  });

  const d2 = dom();
  const w2 = d2.window;
  w2.lvBuildBackends = () => [{ kind: 'src', base: 'https://example.test', id: '360' }];
  w2.lvFetchSource = () => Promise.resolve({ items: [] });
  w2.LVSearchRank = {
    stripSeasonLabel: (t) => String(t),
    norm: (t) => String(t || ''),
    rank: () => ({ shows: [{ title: '完全不同的片', seasons: [{ season: 1 }], seasonCount: 1 }] })
  };
  w2.eval(read('public/js/series_context.js'));
  ok((await w2.LVSeries.resolve('指环王', {})) === null, '标题对不上时不把别的片季条硬套过来');
}

/* ---------------- 详情季条：全部季在一行，选中高亮，不重复标题 ---------------- */
{
  const d = dom();
  const w = d.window;
  w.eval(read('public/js/search_logic.js'));
  const show = {
    title: '权力的游戏', seasonCount: 8, defaultSeason: 0,
    seasons: Array.from({ length: 8 }, (_, i) => ({
      season: i + 1, label: '第' + (i + 1) + '季', episodes: 10 - (i > 5 ? 2 : 0), hasNative: true,
      web: [{ code: 'web:x', name: 'A站', vod_id: 'w' }]
    }))
  };
  const html = w.lvDetailHeaderHtml(show, 2, true);
  ok((html.match(/data-si="/g) || []).length === 8, '八季都生成可点季按钮');
  ok((html.match(/<button type="button" class="lv-dt-season/g) || []).length === 8, '季按钮带可点击样式类（不是裸文字）');
  ok(html.includes('lv-dt-seasonbar') && html.includes('选季'), '季条明确标出“选季”');
  ok(!html.includes('lv-detail-title-row'), '正文不再重复一遍片名');
  const one = w.lvDetailHeaderHtml({ title: '单季片', seasonCount: 1, seasons: [{ season: 1, label: '第1季', hasNative: true, web: [] }] }, 0, false);
  ok(!one.includes('lv-dt-seasonbar'), '单季片不显示季条');

  /* 点某一季：上下文和传给 showDetails 的目标都必须是那一季 */
  let got = null;
  w.showDetails = async (id, name, src, opts) => {
    got = { id, name, src, show: opts.show, si: opts.si, index: opts.index };
  };
  const playable = {
    title: '权力的游戏', seasonCount: 2, defaultSeason: 0,
    seasons: [
      { season: 1, label: '第1季', hasNative: true, cands: [{ source_code: '360', vod_id: '1', vod_name: '权力的游戏 第1季' }], best: { source_code: '360', vod_id: '1', vod_name: '权力的游戏 第1季' } },
      { season: 2, label: '第2季', hasNative: true, cands: [{ source_code: '360', vod_id: '2', vod_name: '权力的游戏 第2季' }], best: { source_code: '360', vod_id: '2', vod_name: '权力的游戏 第2季' } }
    ]
  };
  w.LVSEARCH_SHOWS = [playable];
  w.lvOpenShowAt(0, 1);
  await new Promise((r) => setTimeout(r, 0));
  ok(got && got.si === 1 && got.index === 0 && got.show === playable, '点第2季会把作品下标和第2季上下文传给详情请求');
  ok(w.__lvDetailCtx && w.__lvDetailCtx.si === 1, '切换后的当前季保持在详情上下文里');
}

/* ---------------- 裸入口：详情渲染后补季条，季按钮真的有可点的上下文 ---------------- */
{
  const dom2 = new JSDOM(`<!doctype html><body>
    <div id="modal" class="hidden"><h2 id="modalTitle"></h2><div id="modalContent"></div></div>
  </body>`, { url: 'http://localhost/', runScripts: 'outside-only' });
  const w = dom2.window;
  w.console.log = function () {};
  w.API_CONFIG = {
    detail: { path: '/detail?id=', headers: {} },
    search: { path: '/search?wd=', pagePath: '/search?wd={query}&pg={page}', headers: {} }
  };
  w.API_SITES = { 360: { name: '360', api: 'https://api.test/' } };
  w.tauriConstants = {
    invoke: async () => ({
      status: 200,
      body: JSON.stringify({ list: [{
        vod_name: '权力的游戏 第2季', vod_id: '42',
        vod_play_url: '第1集$https://e.test/1.m3u8#第2集$https://e.test/2.m3u8',
        vod_pic: 'p', vod_content: '简介'
      }] })
    })
  };
  w.showLoading = function () {};
  w.hideLoading = function () {};
  w.currentEpisodes = [];
  w.currentVideoTitle = '';
  w.episodesReversed = false;
  w.currentEpisodeIndex = 0;
  w.eval(read('public/js/search_logic.js'));
  w.eval(read('public/js/details_modal.js'));
  const show = {
    title: '权力的游戏', seasonCount: 2, defaultSeason: 0,
    seasons: [
      { season: 1, label: '第1季', episodes: 10, hasNative: true, cands: [{ source_code: '360', vod_id: '1' }], web: [] },
      { season: 2, label: '第2季', episodes: 10, hasNative: true, cands: [{ source_code: '360', vod_id: '42' }], web: [] }
    ]
  };
  w.LVSeries = {
    resolve: async () => show,
    pickSeasonIndex: () => 1,
    register: (x) => {
      w.LVSEARCH_SHOWS = w.LVSEARCH_SHOWS || [];
      if (w.LVSEARCH_SHOWS.indexOf(x) < 0) w.LVSEARCH_SHOWS.push(x);
      return w.LVSEARCH_SHOWS.indexOf(x);
    }
  };
  await w.showDetails('42', '权力的游戏 第2季', '360');
  await new Promise((r) => setTimeout(r, 0));
  const btns = w.document.querySelectorAll('.lv-dt-season');
  ok(btns.length === 2, '裸详情解析成功后出现两季按钮');
  ok(w.__lvDetailCtx && w.__lvDetailCtx.index >= 0, '裸详情也把作品登记进作品的季上下文');
  let clicked = null;
  w.lvOpenShowAt = function (idx, si) { clicked = { idx, si }; };
  btns[0].click();
  ok(clicked && clicked.idx === w.__lvDetailCtx.index && clicked.si === 0, '裸详情的季按钮点击会切到对应季');
}

/* ---------------- 搜索入口：从搜索卡进入后真正点第 2 季（曾漏 index 导致点不动） ---------------- */
{
  const dom3 = new JSDOM(`<!doctype html><body>
    <div id="modal" class="hidden"><h2 id="modalTitle"></h2><div id="modalContent"></div></div>
  </body>`, { url: 'http://localhost/', runScripts: 'outside-only' });
  const w = dom3.window;
  w.console.log = function () {};
  const calls = [];
  w.API_CONFIG = {
    detail: { path: '/detail?id=', headers: {} },
    search: { path: '/search?wd=', pagePath: '/search?wd={query}&pg={page}', headers: {} }
  };
  w.API_SITES = { s1: { name: '源1', api: 'https://api1/' }, s2: { name: '源2', api: 'https://api2/' } };
  w.tauriConstants = {
    invoke: async (cmd, arg) => {
      const u = arg && arg.options ? arg.options.url : '';
      calls.push(u);
      const id = (u.match(/id=(\d+)/) || [])[1] || '1';
      return { status: 200, body: JSON.stringify({ list: [{
        vod_name: '庆余年 第' + id + '季', vod_id: id,
        vod_play_url: '第1集$https://e.test/' + id + '/1.m3u8#第2集$https://e.test/' + id + '/2.m3u8',
        vod_pic: 'p', vod_content: '简介'
      }] }) };
    }
  };
  w.showLoading = function () {};
  w.hideLoading = function () {};
  w.currentEpisodes = [];
  w.currentVideoTitle = '';
  w.episodesReversed = false;
  w.currentEpisodeIndex = 0;
  w.eval(read('public/js/search_logic.js'));
  w.eval(read('public/js/details_modal.js'));
  w.eval(read('public/js/series_context.js'));
  const show = {
    title: '庆余年', seasonCount: 2, defaultSeason: 0, sources: ['源1', '源2'], webSites: ['A站'],
    seasons: [
      { season: 1, label: '第1季', episodes: 46, hasNative: true, cover: '', web: [{ name: 'A站', code: 'web:x', vod_id: 'w1' }],
        cands: [{ source_code: 's1', vod_id: '1', vod_name: '庆余年 第1季' }], best: { source_code: 's1', vod_id: '1', vod_name: '庆余年 第1季' },
        bestNative: { source_code: 's1', vod_id: '1', vod_name: '庆余年 第1季' } },
      { season: 2, label: '第2季', episodes: 46, hasNative: true, cover: '', web: [{ name: 'A站', code: 'web:x', vod_id: 'w2' }],
        cands: [{ source_code: 's2', vod_id: '2', vod_name: '庆余年 第2季' }], best: { source_code: 's2', vod_id: '2', vod_name: '庆余年 第2季' },
        bestNative: { source_code: 's2', vod_id: '2', vod_name: '庆余年 第2季' } }
    ]
  };
  w.LVSEARCH_SHOWS = [show];
  w.lvOpenShowAt(0, 0);
  await new Promise((r) => setTimeout(r, 100));
  const btns = w.document.querySelectorAll('.lv-dt-season');
  ok(btns.length === 2 && w.__lvDetailCtx.index === 0, '搜索详情带上了作品下标');
  const webBtn = w.document.querySelector('.lv-mode-tabs button[data-mode="web"]');
  webBtn.click();
  ok(w.__lvDetailCtx.mode === 'web', '切到内嵌网页');
  calls.length = 0;
  btns[1].click();
  await new Promise((r) => setTimeout(r, 250));
  ok(w.__lvDetailCtx.si === 1, '点击第2季真的换到了第2季');
  ok(calls.some((u) => /id=2/.test(u)), '第2季请求的是第2季的源');
  ok(w.__lvDetailCtx.mode === 'web', '切季保留内嵌网页模式（API/网页数据一起换）');
  ok(w.document.querySelectorAll('.lv-dt-season.active')[0].textContent.indexOf('第2季') === 0, '季条高亮第2季');
}

/* ---------------- 详情工具 / 手机播放页 ---------------- */
{
  const details = read('public/js/details_modal.js');
  const player = read('public/player.html');
  const css = read('public/css/styles.css');
  const guard = read('ci/guard.mjs');
  ok(!details.includes('lv-ep-tools'), '详情页已删除倒序/复制工具条');
  ok(!details.includes('function copyLinks(') && !details.includes('function toggleEpisodeOrder('), '详情页旧实现已删除');
  ok(player.includes('id="lvPlayerActionRow"') && !player.includes('id="lockToggle"'), '手机播放页保留单排容器、删除锁');
  const iOrder = player.indexOf('id="orderBtn"');
  const iCopy = player.indexOf('<span>复制</span>');
  const iSrc = player.indexOf('window.lvOpenSources');
  ok(iOrder > 0 && iOrder < iCopy && iCopy < iSrc, '按钮顺序为倒序 → 复制 → 换源（下载插在倒序后）');
  ok(player.includes('<span id="orderText">倒序</span>'), '倒序按钮用短文案');
  ok(/\.lv-player-actions\s*\{[^}]*flex-wrap:\s*nowrap/.test(css), '手机功能排禁止换行');
  ok(/\.lv-player-actions\s*>\s*button\s*\{[^}]*flex:\s*1\s+1\s+0/.test(css), '手机功能排四等分等宽');
  ok(/\.lv-player-actions\s*>\s*button\s*\{[^}]*height:\s*44px/.test(css), '手机功能排统一 44 高度');
  ok(/\.lv-dt-seasons\s*\{[^}]*flex-wrap:\s*nowrap/.test(css), '季条禁止换行');
  ok(guard.includes('lvPlayerActionRow'), '构建守卫会检查单排与按钮顺序');

  const index = read('public/index.html');
  const iFlags = index.indexOf('id="lvSetFlagsCard"');
  const iReset = index.indexOf('id="lvSetResetCard"');
  const settings = read('public/js/settings_page.js');
  ok(iFlags > 0 && iReset > iFlags, '重置卡片在设置页最底部（实验特性之后）');
  ok(/function renderResetCard/.test(settings) && /renderResetCard\(\);/.test(settings), '重置卡有独立渲染');
}

/* ---------------- 复制链接：复制当前这一集，而不是首次打开的 URL ---------------- */
{
  const d = dom();
  const w = d.window;
  let copied = '';
  w.showToast = function () {};
  w.isPasswordVerified = function () { return false; };
  Object.defineProperty(w.navigator, 'clipboard', {
    configurable: true,
    value: { writeText: async (t) => { copied = t; } }
  });
  w.eval(read('public/js/player_core_logic.js'));
  w.currentVideoUrl = 'https://example.test/ep2.m3u8';
  w.currentEpisodes = ['https://example.test/ep1.m3u8', 'https://example.test/ep2.m3u8'];
  w.currentEpisodeIndex = 1;
  w.copyLinks();
  await new Promise((r) => setTimeout(r, 0));
  ok(copied === 'https://example.test/ep2.m3u8', '复制链接复制的是 currentVideoUrl（当前集）');
}

console.log(`\n${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);

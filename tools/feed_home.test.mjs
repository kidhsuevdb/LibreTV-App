// feed_home.js 冒烟测试：用最小 DOM 桩跑真实代码，验证「有由头才渲染 / 去重 / 兜底」。
// 运行：node tools/feed_home.test.mjs
import fs from 'node:fs';
import vm from 'node:vm';

const SRC = new URL('../public/js/feed_home.js', import.meta.url);
const CORE = new URL('../public/js/resume_core.js', import.meta.url);
const FEED = new URL('../remote/feed.json', import.meta.url);

let pass = 0;
let fail = 0;
function ok(cond, msg) {
  if (cond) {
    pass++;
    console.log('  ✓ ' + msg);
  } else {
    fail++;
    console.log('  ✗ ' + msg);
  }
}

/* ---------------- 最小 DOM ---------------- */
class El {
  constructor(tag) {
    this.tagName = tag;
    this.children = [];
    this.style = {};
    this.id = '';
    this.dataset = {};
    this._html = '';
    this.className = '';
  }
  set innerHTML(v) {
    this._html = String(v);
  }
  get innerHTML() {
    return this._html;
  }
  appendChild(c) {
    c.parentNode = this;
    this.children.push(c);
    return c;
  }
  insertBefore(c) {
    c.parentNode = this;
    this.children.unshift(c);
    return c;
  }
  removeChild(c) {
    this.children = this.children.filter((x) => x !== c);
  }
  closest() {
    return null;
  }
  addEventListener() {}
}

function makeDom(feed) {
  const byId = {};
  const home = new El('div');
  home.id = 'home-content-area';
  const head = new El('head');
  byId['home-content-area'] = home;

  const store = {};
  const localStorage = {
    getItem: (k) => (k in store ? store[k] : null),
    setItem: (k, v) => {
      store[k] = String(v);
    },
    removeItem: (k) => {
      delete store[k];
    }
  };

  const created = [];
  const document = {
    readyState: 'complete',
    head,
    body: new El('body'),
    getElementById: (id) => created.find((e) => e.id === id) || byId[id] || null,
    createElement: (t) => {
      const el = new El(t);
      created.push(el);
      return el;
    },
    addEventListener: () => {},
    querySelector: () => null,
    querySelectorAll: () => []
  };

  const window = {
    document,
    localStorage,
    __TV_MODE: false,
    console,
    setTimeout,
    clearTimeout,
    Promise,
    Date,
    JSON
  };
  window.window = window;

  const sandbox = Object.assign(Object.create(null), window, {
    document,
    localStorage,
    console,
    setTimeout,
    clearTimeout,
    Promise,
    Date,
    JSON,
    AbortController,
    URLSearchParams,
    URL,
    encodeURIComponent,
    decodeURIComponent,
    location: { href: '' }
  });
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;

  let fetchCount = 0;
  sandbox.fetch = () => {
    fetchCount++;
    return Promise.resolve({
      ok: true,
      json: () => Promise.resolve(feed)
    });
  };

  vm.createContext(sandbox);
  return { sandbox, byId, created, home, head, store, fetchCount: () => fetchCount };
}

const feedJSON = JSON.parse(fs.readFileSync(FEED, 'utf8'));
const code = fs.readFileSync(SRC, 'utf8');
const coreCode = fs.readFileSync(CORE, 'utf8');

/* ---------------- 用例 1：正常渲染 ---------------- */
{
  const { sandbox, byId, created, home } = makeDom(feedJSON);
  vm.runInContext(code, sandbox);
  await new Promise((r) => setTimeout(r, 60));

  const host = byId['lvFeedHome'] || (created.find((e) => e.id === 'lvFeedHome'));
  ok(!!host, '首页挂载 #lvFeedHome');
  const html = host ? host.innerHTML : '';
  ok(html.indexOf('今晚就看它') >= 0, '渲染出「今晚就看它」');
  ok(html.indexOf('lvf-hero') >= 0, '主推用大卡（lvf-hero）');
  ok((html.match(/lvf-sec-/g) || []).length >= 3, '至少 3 段（' + (html.match(/lvf-sec-/g) || []).length + '）');

  const secs = feedJSON.sections.length;
  const rendered = (html.match(/lvf-sec-/g) || []).length;
  ok(rendered === secs, `段数与 feed 一致（${rendered}/${secs}）`);

  const names = [...html.matchAll(/lvf-name">([^<]+)</g)].map((m) => m[1]);
  ok(new Set(names).size === names.length, '卡片无重复片名（' + names.length + ' 张）');

  ok(html.indexOf('今天从这几部开始') >= 0, '顶部有日期条');
  ok(html.indexOf('类型') < 0 && html.indexOf('地区') < 0, '不出现「类型 / 地区」字样');
  ok(sandbox.__lvfOpen && typeof sandbox.__lvfOpen === 'function', '注册了 __lvfOpen（电视焦点可聚焦）');
}

/* ---------------- 用例 2：没有 why 的段不渲染 ---------------- */
{
  const bad = {
    date: '2026-12-10',
    sections: [
      { id: 'a', kind: 'rail', title: '有由头', why: '12-10 更新', items: [{ title: '甲', cover: '', reason: ['x'] }] },
      { id: 'b', kind: 'rail', title: '没由头', items: [{ title: '乙', cover: '', reason: ['y'] }] }
    ]
  };
  const { sandbox, byId, created } = makeDom(bad);
  vm.runInContext(code, sandbox);
  await new Promise((r) => setTimeout(r, 60));
  const html = ((byId['lvFeedHome'] || created.find((e) => e.id === 'lvFeedHome')) || {}).innerHTML || '';
  ok(html.indexOf('有由头') >= 0, '有由头的段渲染');
  ok(html.indexOf('没由头') < 0, '没由头的段被丢掉');
}

/* ---------------- 用例 3：feed 拉不到 → 回落旧首页 ---------------- */
{
  const { sandbox, byId, created, home } = makeDom({ sections: [] });
  let oldInit = 0;
  sandbox.initDouban = () => {
    oldInit++;
  };
  sandbox.LibreTVRemote = { renderDaily: () => {} };
  vm.runInContext(code, sandbox);
  await new Promise((r) => setTimeout(r, 80));
  ok(oldInit === 1, '拉不到 feed 时调用旧首页 initDouban（' + oldInit + ' 次）');
  ok(sandbox.LV_FEED_HOME.enabled === false, '回落时把 enabled 置为 false');
  ok(home.children.length === 0, '回落时把 #lvFeedHome 从首页摘掉');
}

/* ---------------- 用例 4：续看 → 直接回到上次进度 ---------------- */
{
  const hist = [
    {
      schema: 2,
      title: '悲惨世界',
      sourceName: '魔都资源',
      sourceCode: 'custom',
      playerUrl: 'player.html?url=https%3A%2F%2Fv.example%2Fa.m3u8&title=x&source=%E6%91%A9%E9%83%BD&source_code=custom&index=0&position=3900',
      directVideoUrl: 'https://v.example/a.m3u8',
      episodeIndex: 0,
      playbackPosition: 3900,
      duration: 7200,
      episodes: ['https://v.example/a.m3u8', 'https://v.example/b.m3u8'],
      updatedAt: Date.now()
    }
  ];
  const { sandbox, store } = makeDom(feedJSON);
  store['viewingHistory'] = JSON.stringify(hist);
  let target = '';
  sandbox.showVideoPlayer = (u) => {
    target = u;
  };
  vm.runInContext(coreCode, sandbox);
  vm.runInContext(code, sandbox);
  await new Promise((r) => setTimeout(r, 60));

  const item = sandbox.LV_FEED_HOME.items[0];
  ok(item && item.resume === true, '续看项带 resume 标记');
  ok(item && item.reason[0] === '看到 1:05:00', '卡片显示真实进度（' + (item && item.reason[0]) + '）');
  sandbox.__lvfOpen(0);
  ok(target.indexOf('position=3900') >= 0, '续看带着上次看到的位置（' + (target.match(/position=\d+/) || ['无'])[0] + '）');
  ok(target.indexOf('index=0') >= 0, '续看带着集数');
  ok(target.indexOf('auto=0') >= 0, '续看不再重复测速');
  ok(JSON.parse(store['viewingHistory'])[0].playbackPosition === 3900, '续看不改写历史（不再降级进度）');
}

/* ---------------- 用例 5：没有播放页地址的老记录 → 用直链拼 ---------------- */
{
  const hist = [
    {
      title: '剧院魅影',
      sourceName: '360资源',
      directVideoUrl: 'https://v.example/p.m3u8',
      episodeIndex: 2,
      playbackPosition: 0,
      episodes: ['a', 'b', 'c'],
      updatedAt: Date.now()
    }
  ];
  const { sandbox, store } = makeDom(feedJSON);
  store['viewingHistory'] = JSON.stringify(hist);
  let target = '';
  sandbox.showVideoPlayer = (u) => {
    target = u;
  };
  vm.runInContext(coreCode, sandbox);
  vm.runInContext(code, sandbox);
  await new Promise((r) => setTimeout(r, 60));
  sandbox.__lvfOpen(0);
  ok(target.indexOf('index=2') >= 0, '只有直链的老记录也带集数（index=2）');
  ok(target.indexOf('url=https%3A%2F%2Fv.example%2Fp.m3u8') >= 0, '老记录用直链拼播放页');
}

/* ---------------- 用例 6：看完上一集 → 接着看下一集；完结的不出现 ---------------- */
{
  const now = Date.now();
  const hist = [
    { title: '完结片', sourceName: 's', directVideoUrl: 'https://v.example/fin.m3u8', episodeIndex: 0, playbackPosition: 2700, duration: 2700, episodes: ['a'], updatedAt: now },
    { title: '连载片', sourceName: 's', directVideoUrl: 'https://v.example/ser.m3u8', episodeIndex: 0, playbackPosition: 2690, duration: 2700, episodes: ['a', 'b', 'c'], updatedAt: now - 10 }
  ];
  const { sandbox, store } = makeDom(feedJSON);
  store['viewingHistory'] = JSON.stringify(hist);
  let target = '';
  sandbox.showVideoPlayer = (u) => {
    target = u;
  };
  vm.runInContext(coreCode, sandbox);
  vm.runInContext(code, sandbox);
  await new Promise((r) => setTimeout(r, 60));

  const items = sandbox.LV_FEED_HOME.items.filter((x) => x.resume);
  ok(items.length === 1 && items[0].title === '连载片', '完结片不进继续看，连载片在');
  ok(items[0].reason[0] === '接着看第2集', '看完上一集：卡片写「接着看第2集」');
  sandbox.__lvfOpen(0);
  ok(target.indexOf('index=1') >= 0, '点开直接指到第 2 集');
  ok(target.indexOf('position=') < 0, '下一集从 0 开始（不带 position）');
}

/* ---------------- 用例 7：不再出现「未上架」 ---------------- */
{
  const feed = {
    date: '2026-12-10',
    sections: [
      {
        id: 'pick1',
        kind: 'pick',
        title: '今晚就看它',
        why: '12-10 上线',
        items: [{ title: '肖申克的救赎', playable: false, rate: '9.7', reason: ['x'] }]
      },
      {
        id: 'rail1',
        kind: 'rail',
        title: '全网在聊',
        why: '微博热搜',
        items: [
          { title: '沙丘3', playable: false },
          { title: '沙丘', playable: true }
        ]
      }
    ]
  };
  const { sandbox, byId, created } = makeDom(feed);
  vm.runInContext(code, sandbox);
  await new Promise((r) => setTimeout(r, 60));
  const host = byId['lvFeedHome'] || created.find((e) => e.id === 'lvFeedHome');
  const html = host ? host.innerHTML : '';
  ok(html.indexOf('未上架') < 0, 'playable=false 也不出现「未上架」');
  ok(html.indexOf('lvf-flag') < 0, '不再渲染角标样式节点');
  ok(html.indexOf('>去看<') >= 0, '主推按钮统一「去看」');
  ok(html.indexOf('去找这部') < 0, '不再出现「去找这部」');
  ok(html.indexOf('%20off') < 0 && html.indexOf('lvf-cta off') < 0, '按钮没有灰态');
}

console.log(`\n${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);

// 历史页渲染/多选/撤销的冒烟测试：用最小 DOM 桩跑真实 ui.js。
// 运行：node tools/history_ui.test.mjs
import fs from 'node:fs';
import vm from 'node:vm';

const ui = fs.readFileSync(new URL('../public/js/ui.js', import.meta.url), 'utf8');
const core = fs.readFileSync(new URL('../public/js/resume_core.js', import.meta.url), 'utf8');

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

class El {
  constructor(id) {
    this.id = id;
    this.style = {};
    this.className = '';
    this._html = '';
    this.classList = { add() {}, remove() {}, contains: () => false, toggle() {} };
  }
  set innerHTML(v) { this._html = String(v); }
  get innerHTML() { return this._html; }
  set textContent(v) { this._html = String(v); }
  get textContent() { return this._html; }
  querySelector() { return null; }
  querySelectorAll() { return []; }
  appendChild() {}
  getAttribute() { return null; }
}

const store = {};
const els = {};
const document = {
  readyState: 'complete',
  body: new El('body'),
  addEventListener() {},
  getElementById(id) {
    if (!els[id]) els[id] = new El(id);
    return els[id];
  },
  querySelector() { return null; },
  querySelectorAll() { return []; },
  createElement(t) { return new El(t); }
};

const ctx = {
  console, document, setTimeout, clearTimeout, Promise, Date, JSON, Math, Number, String,
  Array, Object, isFinite, encodeURIComponent, decodeURIComponent, URLSearchParams,
  localStorage: {
    getItem: (k) => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: (k) => { delete store[k]; }
  },
  navigator: { userAgent: 'node' },
  location: { href: 'http://x/index.html', search: '' },
  history: { pushState() {} },
  sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} }
};
ctx.window = ctx;
ctx.globalThis = ctx;
ctx.self = ctx;
vm.createContext(ctx);
vm.runInContext(core, ctx);
vm.runInContext(ui, ctx);

const H = ctx.LVHist;
const now = Date.now();
H.push({ title: '悲惨世界2019[电影解说]', sourceName: '魔都资源', directVideoUrl: 'https://v/a.m3u8', episodeIndex: 0, playbackPosition: 600, duration: 2700, episodes: ['a1', 'a2'], updatedAt: now - 1000 });
H.push({ title: '悲惨世界', sourceName: '360资源', directVideoUrl: 'https://v/b.m3u8', episodeIndex: 1, playbackPosition: 900, duration: 2700, episodes: ['b1', 'b2'], updatedAt: now });
H.push({ title: '完结片', sourceName: 's', directVideoUrl: 'https://v/c.m3u8', episodeIndex: 0, playbackPosition: 2700, duration: 2700, episodes: ['c1'], updatedAt: now - 2000 });

const list = ctx.document.getElementById('historyList');
ctx.loadViewingHistory();
const html = list.innerHTML;
ok(html.includes('看了一半 · 1 部'), '进行中一组，只算 1 部（同片两源合并）');
ok(html.includes('已看完 · 1 部'), '已看完折叠组显示数量');
ok(!html.includes('完结片'), '折叠时已看完的不展开');
ok(html.includes('2 个源'), '多源标记');
ok(html.includes('看到 15:00'), '显示主记录进度 15:00');
ok(html.includes('data-gkey'), '行带聚合 key');

ctx.lvHistToggleDone();
ok(list.innerHTML.includes('完结片'), '展开后能看到已看完的');

// 多选：进选择模式 → 勾选 → 删除 → 撤销
ctx.lvHistEnterSelect('');
ok(ctx.lvSelectMode === true, '进入选择模式');
ok(list.innerHTML.includes('✓') === false, '未选中时没有勾');
const gk = H.groups()[0].key;
ctx.lvSelected[gk] = true;
ctx.loadViewingHistory();
ok(ctx.document.getElementById('lvHistBar').innerHTML.includes('已选 1 项'), '工具条显示已选 1 项');

ctx.lvHistDeleteSelected();
ok(H.groups().length === 1, '删掉一部后只剩完结片那组');
ok(ctx.document.getElementById('lvUndoBar').style.display === 'flex', '撤销条出现');

ctx.lvHistUndo();
ok(H.groups().length === 2, '撤销后整部回来');

// 已看完点开 → 从头
ctx.lvSelectMode = false;
ctx.lvSkipClick = false;
let target = '';
ctx.showVideoPlayer = (u) => { target = u; };
const fin = H.groups().filter((g) => g.finished)[0];
const route = new El('div');
route.getAttribute = (k) => (k === 'data-gkey' ? fin.key : null);
ctx.lvOpenHistoryRow(route);
ok(/[?&]index=0/.test(target), '已看完点开从第 1 集');
ok(target.indexOf('position=') < 0, '已看完点开不带进度');

console.log('\n' + (fail ? '✗ ' : '✓ ') + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);

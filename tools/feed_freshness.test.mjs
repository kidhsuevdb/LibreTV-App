// 4.4.2 首页新片：远端优先、按 updated 取最新；包内 `./remote` 只做兜底。
// 运行：node tools/feed_freshness.test.mjs
import fs from 'node:fs';
import vm from 'node:vm';

const code = fs.readFileSync(new URL('../public/js/feed_home.js', import.meta.url), 'utf8');
const today = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
const FEED = {
  date: today,
  updated: today + ' 18:00 +08',
  sections: [{
    id: 'today_new',
    kind: 'grid',
    title: '今日上线',
    why: '今日新片',
    items: [{
      title: '测试新片',
      url: 'https://v.example/a.m3u8',
      action: 'play',
      cover: '',
      source: '测试源',
      eps: ['https://v.example/a.m3u8'],
      episodes_count: 1
    }]
  }]
};

class El {
  constructor(tag) {
    this.tagName = tag;
    this.children = [];
    this.style = {};
    this.id = '';
    this._html = '';
  }
  set innerHTML(v) { this._html = String(v); }
  get innerHTML() { return this._html; }
  appendChild(c) { c.parentNode = this; this.children.push(c); return c; }
  insertBefore(c) { c.parentNode = this; this.children.unshift(c); return c; }
  addEventListener() {}
}

function makeSandbox(remoteResult, fetchCalls) {
  const byId = {};
  const area = new El('div');
  area.id = 'home-content-area';
  byId['home-content-area'] = area;
  const created = [];
  const document = {
    readyState: 'complete',
    head: new El('head'),
    body: new El('body'),
    visibilityState: 'visible',
    getElementById: (id) => byId[id] || created.find((e) => e.id === id) || null,
    createElement: (tag) => {
      const e = new El(tag);
      created.push(e);
      return e;
    },
    addEventListener() {}
  };
  const store = {};
  const sandbox = {
    document,
    console,
    setTimeout,
    clearTimeout,
    Promise,
    Date,
    JSON,
    AbortController,
    URL,
    encodeURIComponent,
    decodeURIComponent,
    location: { href: '' },
    localStorage: {
      getItem: (k) => store[k] || null,
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: (k) => { delete store[k]; }
    },
    LibreTVRemote: {
      getJSON: (name, ms, opts) => {
        sandbox.lastGetJSON = { name, ms, opts };
        return Promise.resolve(remoteResult);
      }
    },
    fetch: (url) => {
      fetchCalls.push(String(url));
      return Promise.resolve({ ok: true, json: () => Promise.resolve(FEED) });
    }
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  return { sandbox, created, byId };
}

let pass = 0, fail = 0;
const ok = (c, m) => (c ? (pass++, console.log('  ✓ ' + m)) : (fail++, console.log('  ✗ ' + m)));

/* 远端取最新；包内 ./remote 不能参与远端竞选 */
{
  const calls = [];
  const { sandbox } = makeSandbox(FEED, calls);
  vm.runInContext(code, sandbox);
  await new Promise((r) => setTimeout(r, 80));
  const o = sandbox.lastGetJSON || {};
  const opts = o.opts || {};
  ok((opts.mirrors || []).every((u) => String(u).indexOf('./remote/') < 0), '包内 ./remote 不参与远端取最新');
  ok(opts.newest === true, '多镜像结果按 updated 取最新');
  ok(calls.length === 0, '远端有数据时不读包内快照');
  ok((sandbox.LV_FEED_HOME.data || {}).date === today, '拿到的数据日期正确');
}

/* 所有远端失败才回落包内快照 */
{
  const calls = [];
  const { sandbox } = makeSandbox(null, calls);
  vm.runInContext(code, sandbox);
  await new Promise((r) => setTimeout(r, 80));
  ok(calls.some((u) => u === './remote/feed.json'), '远端全失败时回落 ./remote/feed.json');
  ok((sandbox.LV_FEED_HOME.data || {}).date === today, '兜底快照仍能渲染');
}

console.log(`\n${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);

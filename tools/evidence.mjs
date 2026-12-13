// 交付证据 · 真实网络轻量探测 + jsdom 真实代码路径样例
// 运行：node tools/evidence.mjs
// 输出：docs/evidence/light-probe.json / samples.json
import fs from 'node:fs';
import { JSDOM } from 'jsdom';

fs.mkdirSync('docs/evidence', { recursive: true });

/* ---------------- A. 轻量真探：每源 1 次列表请求 ---------------- */
const cfgDom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://x/', runScripts: 'outside-only' });
const w0 = cfgDom.window;
const cfg = w0.eval(fs.readFileSync('public/js/config.js', 'utf8') + '\n;({ API_SITES: API_SITES })');
const SITES = cfg.API_SITES || {};
const EXTRA = [
  { id: 'ffzy1', name: '非凡备用', api: 'https://ffzy1.tv' },
  { id: 'wujinme', name: '无尽备用', api: 'https://api.wujinapi.me' },
  { id: 'lziapi', name: '量子备用', api: 'https://cj.lziapi.com' }
];
const ids = Object.keys(SITES).filter(function (id) {
  const s = SITES[id];
  return s && s.api && !s.adult && id !== 'testSource';
});
const list = ids.map(id => ({ id, name: SITES[id].name || id, api: SITES[id].api }))
  .concat(EXTRA.map(s => ({ id: s.id, name: s.name, api: s.api })));

async function probeOne(s) {
  const t0 = Date.now();
  const url = String(s.api).replace(/\/+$/, '') + '/api.php/provide/vod/?ac=videolist&wd=' + encodeURIComponent('庆余年') + '&pg=1';
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 4500);
  try {
    const r = await fetch(url, { signal: ctl.signal, headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 14) Chrome/120 Mobile Safari/537.36', Accept: 'application/json' } });
    const txt = await r.text();
    clearTimeout(timer);
    let j = null;
    try { j = JSON.parse(txt.replace(/^\uFEFF/, '')); } catch (e) {}
    const n = j && Array.isArray(j.list) ? j.list.length : -1;
    return { id: s.id, name: s.name, url: s.api, http: r.status, ok: r.ok && n > 0, list: n, ms: Date.now() - t0, kind: n > 0 ? 'ok' : (n === 0 ? 'empty' : 'not-json') };
  } catch (e) {
    clearTimeout(timer);
    return { id: s.id, name: s.name, url: s.api, http: 0, ok: false, list: -1, ms: Date.now() - t0, kind: e && e.name === 'AbortError' ? 'timeout' : 'error' };
  }
}

async function pool(items, conc) {
  const out = new Array(items.length);
  let i = 0;
  async function worker() {
    while (i < items.length) {
      const k = i++;
      out[k] = await probeOne(items[k]);
    }
  }
  await Promise.all(Array.from({ length: conc }, worker));
  return out;
}

console.log('light probe: ' + list.length + ' sources…');
const results = await pool(list, 4);
const summary = {
  at: new Date().toISOString(),
  total: results.length,
  ok: results.filter(r => r.ok).length,
  timeout: results.filter(r => r.kind === 'timeout').length,
  empty: results.filter(r => r.kind === 'empty').length,
  error: results.filter(r => r.kind === 'error' || r.kind === 'not-json').length,
  results
};
fs.writeFileSync('docs/evidence/light-probe.json', JSON.stringify(summary, null, 2));
console.log('  ok=' + summary.ok + ' timeout=' + summary.timeout + ' empty=' + summary.empty + ' error=' + summary.error);

/* ---------------- B. jsdom 样例（真实代码路径） ---------------- */
const dom = new JSDOM(`<!doctype html><html><body>
  <button id="home-refresh" aria-label="刷新">刷新</button>
  <div id="results"></div></body></html>`, { url: 'https://x/', runScripts: 'outside-only' });
const w = dom.window;
global.window = w;
global.document = w.document;
Object.defineProperty(w.navigator, 'connection', { value: { effectiveType: '4g', downlink: 9.9 }, configurable: true });

w.eval(fs.readFileSync('public/js/flags.js', 'utf8'));
w.eval(fs.readFileSync('public/js/perf_probe.js', 'utf8'));
w.eval(fs.readFileSync('public/js/deadclick.js', 'utf8'));
w.eval(fs.readFileSync('public/js/funnel.js', 'utf8'));

/* 1) 一次搜索 + 一次空态（真实入口） */
const P = w.LVPerf;
P.searchStart();
P.searchPaint();
P.searchDone({ shows: [{}, {}, {}] });
P.empty('all_failed');

/* 2) 死点击：点无监听按钮，等 2.2s */
document.getElementById('home-refresh').dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
await new Promise(r => setTimeout(r, 2300));
const dc = w.LVDeadClick.summary();

/* 3) 操作链：卡 → 详情 → 起播 → 出画面 */
const F = w.LVFunnel;
F.cardClick({ title: '庆余年', id: '123', source: '甲资源' });
await new Promise(r => setTimeout(r, 120));
F.detailReady();
await new Promise(r => setTimeout(r, 340));
F.playAttempt();
await new Promise(r => setTimeout(r, 2100));
F.playing();

const events = JSON.parse(P.dump());
const last = events[events.length - 1] || {};
const emptyEv = events.filter(e => e.kind === 'empty').pop() || {};
const sample = {
  generatedAt: new Date().toISOString(),
  note: '由 jsdom 运行 4.4.0 真实代码路径生成；不是真机行为，证据等级=逻辑正确',
  deadclick: { record: w.LVDeadClick.top(1)[0] || null, summary: dc },
  funnel: { record: JSON.parse(w.LVFunnel.dump()).list.slice(-1)[0] || null, line: F.line() },
  flags: { from: 'LVPerf 事件 envelope', value: last.flags || null, human: w.LVFlags.line() },
  emptyReason: { record: emptyEv, all: P.summary().empty }
};
fs.writeFileSync('docs/evidence/samples.json', JSON.stringify(sample, null, 2));
console.log('samples: dead=' + dc.dead + ' funnelN=' + F.summary().n + ' flags=' + JSON.stringify(sample.flags.value));

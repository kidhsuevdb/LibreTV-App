// 体检三段式 · 离线夹具实跑
// 目的：证明三段都跑（第 1 段采集源 → 第 2 段网页源 → 第 3 段诊断），并验证三态应用。
// 输出：docs/evidence/health3-fixture.log
// 运行：node tools/health3.fixture.mjs
import fs from 'node:fs';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><html><body><div id="page-settings"></div></body></html>',
  { url: 'https://x/', runScripts: 'outside-only' });
const w = dom.window;
global.window = w;
global.document = w.document;

const lines = [];
function rec(t) { lines.push(t); }

w.showToast = function (m) { rec('  [toast] ' + m); };
w.LVFlags = { get: function () { return true; }, isTv: function () { return false; } };

const IDS = ['a', 'b', 'c', 'd', 'e', 'f'];
const NAMES = { a: '甲资源', b: '乙资源', c: '丙资源', d: '丁资源', e: '戊资源', f: '己资源' };
const RESULT = {
  a: { ok: true, ms: 320, reason: '' },
  b: { ok: false, ms: 0, reason: '超时' },
  c: { ok: true, ms: 1180, reason: '' },
  d: { ok: false, ms: 0, reason: 'HTTP 403' },
  e: { ok: true, ms: 640, reason: '' },
  f: { ok: true, ms: 2100, reason: '' }
};
w.LVSourcePool = {
  allIds: function () { return IDS.slice(); },
  nameOf: function (id) { return NAMES[id] || id; },
  testAll: function (onTick) {
    var i = 0;
    return new Promise(function (resolve) {
      function step() {
        if (i >= IDS.length) { resolve({ results: IDS.map(function (id) { return Object.assign({ id: id }, RESULT[id]); }), cancelled: false }); return; }
        var id = IDS[i++];
        setTimeout(function () {
          onTick(i, IDS.length, id, Object.assign({ id: id }, RESULT[id]));
          step();
        }, 20);
      }
      step();
    });
  },
  _cancel: function () {}
};
const WEB = [
  { name: '麦田影院', url: 'https://w1.example', on: true },
  { name: '橘子动漫', url: 'https://w2.example', on: true },
  { name: 'Omofun', url: 'https://w3.example', on: true }
];
const WEB_STATUS = { 'https://w1.example': { ok: true, status: 'ok' }, 'https://w2.example': { ok: false, status: 'login' }, 'https://w3.example': { ok: false, status: 'unreachable' } };
w.LVWebSites = {
  enabled: function () { return WEB.filter(function (s) { return s.on; }); },
  list: function () { return WEB; },
  probe: function (s) { return Promise.resolve(WEB_STATUS[s.url] || { ok: false, status: 'unreachable' }); },
  toggle: function (u, on) { WEB.forEach(function (s) { if (s.url === u) s.on = !!on; }); }
};
w.LVHealth = { regen: function () { rec('  [diag] LVHealth.regen()'); } };
w.LVSettingsPage = { refreshDiag: function () { rec('  [diag] 设置页刷新'); } };
w.LVSourceSettings = { render: function () {}, reloadSel: function () {} };
w.LVSrcHealth = { observe: function () {}, clearCache: function () {} };
w.localStorage.setItem('selectedAPIs', JSON.stringify(IDS));

w.eval(fs.readFileSync('public/js/flags.js', 'utf8'));
w.eval(fs.readFileSync('public/js/src_state.js', 'utf8'));
w.eval(fs.readFileSync('public/js/health3.js', 'utf8'));

const S = w.LVSrcState;
const H = w.LVHealth3;
S.confirmLegacy([]);   // 夹具里先完成 legacy 确认，专注三段流程

rec('# LibreTV 4.4.0 · 体检三段式 · 离线夹具实跑');
rec('# 时间：' + new Date().toISOString());
rec('# 夹具：6 个采集源（4 通 / 2 不通），3 个网页源（可搜 / 需登录 / 不可达）');
rec('');

/* 捕获面板文字 */
let lastTitle = '', lastMeta = '', lastLog = 0;
const timer = setInterval(function () {
  const t = w.document.getElementById('lvH3Title');
  const m = w.document.getElementById('lvH3Meta');
  const l = w.document.getElementById('lvH3Log');
  if (t && t.textContent !== lastTitle) { lastTitle = t.textContent; rec('== ' + lastTitle); }
  if (m && m.textContent !== lastMeta) { lastMeta = m.textContent; rec('   ' + lastMeta); }
  if (l && l.children.length > lastLog) {
    for (let i = lastLog; i < l.children.length; i++) rec('   ' + l.children[i].textContent);
    lastLog = l.children.length;
  }
}, 10);

H.run({});
await new Promise(r => setTimeout(r, 30));
const yes = w.document.querySelector('[data-yes]');
if (!yes) throw new Error('费用确认没有出现');
rec('   [ui] 点击「开始体检」');
yes.click();

const t0 = Date.now();
while (H.isRunning() && Date.now() - t0 < 20000) await new Promise(r => setTimeout(r, 30));
clearInterval(timer);
await new Promise(r => setTimeout(r, 30));

const run = H.lastRun();
rec('');
rec('# 阶段轨迹（代码内 trace，不依赖面板是否还开着）');
H.trace().forEach(function (x) { rec('  ' + String(x.t - t0).padStart(5, ' ') + 'ms  ' + x.s); });
rec('');
rec('# 结果');
rec('  cancalled = ' + (run && run.cancelled));
rec('  stage1 = ' + JSON.stringify(run && run.stage1));
rec('  stage2 = ' + JSON.stringify(run && run.stage2));
rec('  text   = ' + (run && run.text));

const sel = JSON.parse(w.localStorage.getItem('selectedAPIs'));
rec('  最终启用 = [' + sel.join(', ') + ']');
rec('  期望：b（超时）与 d（403）被停用；a/c/e/f 保留');

const okAll = run && !run.cancelled && run.stage1 && run.stage1.ok &&
  run.stage2 && run.stage2.total === 3 &&
  sel.indexOf('b') < 0 && sel.indexOf('d') < 0 && sel.indexOf('a') >= 0;
rec('');
rec(okAll ? '# 判定：PASS（三段都跑，三态应用正确）' : '# 判定：FAIL');

fs.mkdirSync('docs/evidence', { recursive: true });
fs.writeFileSync('docs/evidence/health3-fixture.log', lines.join('\n') + '\n');
console.log(lines.join('\n'));
process.exit(okAll ? 0 : 1);

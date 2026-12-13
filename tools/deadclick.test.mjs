// deadclick.js：800ms suspect / 2s dead，白名单排除
// 运行：node tools/deadclick.test.mjs
import fs from 'node:fs';
import { JSDOM } from 'jsdom';

let pass = 0, fail = 0;
function ok(c, m) { if (c) { pass++; console.log('  ✓ ' + m); } else { fail++; console.log('  ✗ ' + m); } }

const dom = new JSDOM(`<!doctype html><html><body>
  <button id="dead">刷新</button>
  <button id="live">真的会变</button>
  <input id="field">
</body></html>`, { url: 'https://x/', runScripts: 'outside-only' });
const w = dom.window;
global.window = w;
global.document = w.document;
const realSetTimeout = global.setTimeout;

// 假定时器：所有 setTimeout 进队列，由 run() 手动触发
const timers = [];
w.setTimeout = function (fn, ms) { timers.push({ fn: fn, ms: ms || 0 }); return timers.length; };

w.LVFlags = { get: function () { return true; }, isTv: function () { return false; } };
w.localStorage.setItem('lvFlags', '{}');
w.eval(fs.readFileSync('public/js/deadclick.js', 'utf8'));
const D = w.LVDeadClick;

document.getElementById('live').addEventListener('click', function () {
  document.body.appendChild(document.createElement('span'));
});

function click(el) {
  el.dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true }));
}
async function runTimers() {
  const todo = timers.splice(0).sort((a, b) => a.ms - b.ms);
  for (const t of todo) t.fn();
  await new Promise(r => realSetTimeout(r, 0));
}
/* 一次只走一个定时器，才能看到 800ms 的中间态 */
async function stepTimer() {
  const t = timers.shift();
  if (t) t.fn();
  await new Promise(r => realSetTimeout(r, 0));
}

ok(!!D, '模块已加载');

// 1) 有 DOM 变化的按钮：不算死点击
click(document.getElementById('live'));
await new Promise(r => realSetTimeout(r, 10));
await runTimers();
ok(D.summary().dead === 0 && D.summary().suspect === 0, '有 DOM 变化 → 不记录');

// 2) 无监听的按钮：800ms suspect，2s dead
click(document.getElementById('dead'));
await stepTimer();               // 800ms → suspect
let s = D.summary();
ok(s.suspect === 1 && s.dead === 0, '800ms 无变化 → suspect（不进 Top5）');
await stepTimer();               // 1200ms 后的回收
await stepTimer();               // 2000ms → dead
s = D.summary();
ok(s.dead === 1, '2s 仍无变化 → dead');
ok(D.top(1)[0].el === '刷新', 'Top1 记录按钮文案');
ok(D.top(1)[0].sel === '#dead', '按选择器聚合');

// 3) 输入框白名单
click(document.getElementById('field'));
await runTimers();
ok(D.summary().dead === 1 && D.summary().suspect === 0, '输入框点击不计');

// 4) 同一按钮再点一次：计数累加
click(document.getElementById('dead'));
await runTimers();
await runTimers();
ok(D.summary().dead === 2, '重复点击累加到同一个 sel');

// 5) dump / clear
ok(JSON.parse(D.dump()).items['#dead'].dead === 2, 'dump 输出聚合结构');
D.clear();
ok(D.summary().dead === 0, 'clear 清空');

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);

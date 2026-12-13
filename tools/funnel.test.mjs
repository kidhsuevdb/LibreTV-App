// funnel.js：同一 sid 串四个点，缺一段不计
// 运行：node tools/funnel.test.mjs
import fs from 'node:fs';
import { JSDOM } from 'jsdom';

let pass = 0, fail = 0;
function ok(c, m) { if (c) { pass++; console.log('  ✓ ' + m); } else { fail++; console.log('  ✗ ' + m); } }

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://x/', runScripts: 'outside-only' });
const w = dom.window;
global.window = w;
global.document = w.document;
w.LVFlags = { get: function () { return true; } };

let fake = 1000000;
w.Date.now = function () { return fake; };

w.eval(fs.readFileSync('public/js/funnel.js', 'utf8'));
const F = w.LVFunnel;
ok(!!F, '模块已加载');

// 完整链
F.cardClick({ title: '庆余年', id: '1', source: 'a' });
fake += 120; F.detailReady();
fake += 340; F.playAttempt();
fake += 2100; F.playing();
let s = F.summary();
ok(s.n === 1, '完整链落库 n=1');
ok(s.c2d === 120, '点卡→详情 = 120ms');
ok(s.d2p === 340, '详情→起播 = 340ms');
ok(s.p2s === 2100, '起播→出画面 = 2.1s');
ok(F.line().indexOf('n=1') > 0, '一行文案带 n');

// 缺详情段：不计入
F.cardClick({ title: '缺段' });
fake += 10; F.playAttempt();
fake += 10; F.playing();
ok(F.summary().n === 1, '缺详情段 → 不新增完整链');

// 缺 playing：不计入
F.cardClick({ title: '没出画面' });
fake += 10; F.detailReady();
fake += 10; F.playAttempt();
ok(F.summary().n === 1, '没出画面 → 不落库');

// 过期链（超过 10 分钟）不接
F.cardClick({ title: '陈旧' });
fake += 11 * 60 * 1000;
F.detailReady();
ok(F.summary().n === 1, '陈旧的 cur 被丢弃');

// clear
F.clear();
ok(F.summary().n === 0, 'clear 清空');

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);

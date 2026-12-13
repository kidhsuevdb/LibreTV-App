// src_state.js：三态机（manual_on / manual_off / auto / legacy）
// 运行：node tools/src_state.test.mjs
import fs from 'node:fs';
import { JSDOM } from 'jsdom';

let pass = 0, fail = 0;
function ok(c, m) { if (c) { pass++; console.log('  ✓ ' + m); } else { fail++; console.log('  ✗ ' + m); } }

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://x/', runScripts: 'outside-only' });
const w = dom.window;
global.window = w;
global.document = w.document;
global.localStorage = w.localStorage;

const web = [{ url: 'https://w1.example', on: false }, { url: 'https://w2.example', on: true }];
w.LVFlags = { get: () => true };
w.LVWebSites = { list: () => web, toggle: (u, on) => { web.forEach(s => { if (s.url === u) s.on = !!on; }); } };
w.localStorage.setItem('selectedAPIs', JSON.stringify(['a', 'b', 'c']));
w.eval(fs.readFileSync('public/js/src_state.js', 'utf8'));
const S = w.LVSrcState;

ok(!!S, '模块已加载');
ok(S.stateOf('a') === 'legacy', '迁移：已启用的源记为 legacy');
ok(S.stateOf('zzz') === 'auto', '未记录的源默认 auto');
ok(S.hasLegacy() === true, '存在待确认 legacy');

// 全 legacy 时体检不动任何源（usable<3 先挡网络异常）
let r = S.applySources([{ id: 'a', ok: true }, { id: 'b', ok: true }]);
ok(r.ok === false, '通过源 <3 判定网络异常，不改动');

r = S.applySources([{ id: 'a', ok: true }, { id: 'b', ok: true }, { id: 'c', ok: true }]);
ok(r.ok === true && r.enabled.length === 0 && r.disabled.length === 0, 'legacy 全部不动');
ok(JSON.parse(w.localStorage.getItem('selectedAPIs')).join(',') === 'a,b,c', '选中列表原样');

// 用户确认：a 停用，其余转 auto
S.confirmLegacy(['a']);
ok(S.stateOf('a') === 'manual_off', '勾选的 legacy → manual_off');
ok(S.stateOf('b') === 'auto', '未勾选的 legacy → auto');
ok(S.hasLegacy() === false, '确认后没有待确认');
ok(JSON.parse(w.localStorage.getItem('selectedAPIs')).indexOf('a') < 0, '勾选停用的已从启用列表移除');

// 本轮刚从 legacy 转 auto 的源不在这一轮被动（默认一个都不动）
r = S.applySources([
  { id: 'a', ok: true }, { id: 'b', ok: false }, { id: 'c', ok: true }, { id: 'd', ok: true }
], ['b', 'd']);
ok(r.disabled.indexOf('b') < 0, 'skip 列表里的源本轮不动');
ok(JSON.parse(w.localStorage.getItem('selectedAPIs')).indexOf('b') >= 0, 'b 仍在启用列表');

// auto 可自由开关；manual_off 只给建议
r = S.applySources([
  { id: 'a', ok: true }, { id: 'b', ok: false }, { id: 'c', ok: true }, { id: 'd', ok: true }
]);
ok(r.ok === true, '三态体检应用成功');
ok(r.disabled.indexOf('b') >= 0, 'auto 失败的源被停用');
ok(r.enabled.indexOf('d') >= 0, 'auto 通过的源被启用');
ok(r.suggestions.some(s => s.id === 'a' && s.kind === 'manual_off_ok'), '手动关但通过 → 只给建议');
ok(JSON.parse(w.localStorage.getItem('selectedAPIs')).indexOf('a') < 0, '手动关的源没有被打开');

// manual_on 失败也不许关
S.setUser('c', true);
r = S.applySources([
  { id: 'a', ok: true }, { id: 'b', ok: true }, { id: 'c', ok: false }, { id: 'd', ok: true }
]);
ok(r.suggestions.some(s => s.id === 'c' && s.kind === 'manual_on_fail'), '手动开但失败 → 标可疑');
ok(JSON.parse(w.localStorage.getItem('selectedAPIs')).indexOf('c') >= 0, '手动开的源没有被关掉');

// 撤销快照
const snap = S.snapshot();
S.setUser('d', false);
ok(S.stateOf('d') === 'manual_off', '用户手动关 d → manual_off');
S.restore(snap);
ok(S.stateOf('d') === 'auto', '撤销后状态也恢复');

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);

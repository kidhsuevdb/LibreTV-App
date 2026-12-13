// flags.js：默认值、写入、快照
// 运行：node tools/flags.test.mjs
import fs from 'node:fs';
import { JSDOM } from 'jsdom';

let pass = 0, fail = 0;
function ok(c, m) { if (c) { pass++; console.log('  ✓ ' + m); } else { fail++; console.log('  ✗ ' + m); } }

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://x/', runScripts: 'outside-only' });
const w = dom.window;
global.window = w;
global.document = w.document;

w.eval(fs.readFileSync('public/js/flags.js', 'utf8'));
const F = w.LVFlags;
ok(!!F, '模块已加载');
ok(F.DEFS.length >= 12, '注册表包含 4.4.0 新增项');

ok(F.get('deadclick') === true, '新增 flag 默认开');
ok(F.get('settingsIA') === false, 'settingsIA 默认关');
ok(F.get('unknown') === true, '未注册的 key 默认开');

F.set('deadclick', false);
ok(F.get('deadclick') === false, '写入后读到关');
F.set('settingsIA', true);
ok(F.get('settingsIA') === true, 'settingsIA 可手动开');

const snap = F.all();
ok(snap.deadclick === 0 && snap.settingsIA === 1, '快照是 0/1');
ok(Object.keys(snap).length === F.DEFS.length, '快照覆盖全部 flag');
ok(typeof F.line() === 'string' && F.line().indexOf('流式') >= 0, '一行文案可读');

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);

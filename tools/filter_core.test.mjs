// filter_core.js 单元测试：品类分表、题材归属、请求构造。
// 运行：node tools/filter_core.test.mjs
import fs from 'node:fs';
import vm from 'node:vm';

const code = fs.readFileSync(new URL('../public/js/filter_core.js', import.meta.url), 'utf8');
const sandbox = { window: {}, console };
sandbox.window = sandbox;
vm.createContext(sandbox);
vm.runInContext(code, sandbox);

const L = sandbox.LVF;
let pass = 0;
let fail = 0;
const ok = (c, m) => (c ? (pass++, console.log('  ✓ ' + m)) : (fail++, console.log('  ✗ ' + m)));

ok(!!L, 'LVF 挂到 window');
const labels = L.contentTypes.map((x) => x.label);
ok(labels.length === 7, '内容类型 7 项（全部 + 六类）：' + labels.join('/'));
ok(['电影', '电视剧', '综艺', '动画', '纪录片', '短片'].every((x) => labels.includes(x)), '六类齐全');
ok(L.genresFor('电视剧') === L.genresTv, '电视剧用电视剧题材表');
ok(L.genresFor('电影') === L.genresMovie, '电影用电影题材表');
ok(L.genresTv.includes('古装') && !L.genresMovie.includes('古装'), '「古装」只在电视剧表');
ok(L.genresMovie.includes('动作') && !L.genresTv.includes('动作'), '「动作」只在电影表（电视剧表无动作）');
ok(L.countries.length >= 20, '地区 ≥ 20：' + L.countries.length);

// 电影 + 古装：古装不属于电影，应被丢掉
let r = L.buildRequests({ type: '电影', genre: '古装', sort: 'T', start: 0 });
ok(r.mode === 'new' && r.reqs.length === 1 && r.reqs[0].genres === '', '电影 + 古装 → 题材被丢弃');
ok(r.reqs[0].tags === '电影', '电影 tags 正确');

// 剧集 + 古装：保留
r = L.buildRequests({ type: '电视剧', genre: '古装', sort: 'S', start: 0 });
ok(r.reqs[0].genres === '古装' && r.reqs[0].tags === '电视剧', '电视剧 + 古装 → 保留');

// 全部 = 电影 ∪ 剧集 → 两个请求
r = L.buildRequests({ type: '全部', sort: 'T', start: 0 });
ok(r.reqs.length === 2, '全部拆成两个请求（电影 + 剧集）');

// 纪录片锁题材
r = L.buildRequests({ type: '纪录片', genre: '喜剧', sort: 'T', start: 0 });
ok(r.reqs[0].genres === '' && L.content('纪录片').lockGenre === true, '纪录片锁题材');

// 年份拼进 tags
r = L.buildRequests({ type: '电影', year: '2024', sort: 'T', start: 0 });
ok(r.reqs[0].tags === '电影,2024', '年份拼进 tags：' + r.reqs[0].tags);

console.log(`\n${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);

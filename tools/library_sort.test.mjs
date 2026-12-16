// 4.4.2 片库综合推荐：默认排序、请求排序和本地重排的最小回归。
// 运行：node tools/library_sort.test.mjs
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
const state = (over = {}) => Object.assign({
  forms: ['movie'], attrs: [], genre: '', sgenre: '', country: '', year: '', sort: 'smart', list: ''
}, over);

ok(L.sortsLong[0].value === 'smart', '综合排在长片排序第一位');
let plan = L.plan(state());
ok(plan[0].sort === 'T', '综合推荐用热度接口取候选（不请求未知 sort）');
ok(plan[0].reqs.length === 1, '综合推荐不额外增加豆瓣请求');
plan = L.plan(state({ forms: ['short'] }));
ok(plan[0].sort === 'time', '短剧收到综合时仍按更新时间');

const items = [
  { title: '低分片', rate: '6.1', is_new: false },
  { title: '高分片', rate: '9.2', is_new: false },
  { title: '中分片', rate: '7.8', is_new: false }
];
let out = L.rankSmart(items, 'seed');
ok(out.length === 3 && out[0].title === '高分片', '高分片在综合里排前');
ok(new Set(out.map((x) => x.title)).size === 3, '重排不丢片、不重复');

const same = [
  { title: '甲片', rate: '8.0', is_new: false },
  { title: '乙片', rate: '8.0', is_new: false },
  { title: '丙片', rate: '8.0', is_new: false }
];
sandbox.LVHist = {
  normTitle: (s) => String(s || '').replace(/\s+/g, ''),
  groups: () => [{ key: '甲片', title: '甲片', finished: false }]
};
out = L.rankSmart(same, 'lvl');
ok(out[0].title === '甲片', '在看的片在同分里加权靠前');
ok(same[0].title === '甲片' && same[1].title === '乙片', 'rankSmart 不改原数组');

console.log(`\n${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);

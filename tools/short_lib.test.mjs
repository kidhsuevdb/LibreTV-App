// short_lib.js 单测：冷装拿不到远端时不再空白；旧缓存照用；内置快照优先
// 运行：node tools/short_lib.test.mjs
import fs from 'node:fs';
import vm from 'node:vm';

const CODE = fs.readFileSync(new URL('../public/js/short_lib.js', import.meta.url), 'utf8');
let pass = 0, fail = 0;
function ok(c, m) { if (c) { pass++; console.log('  ✓ ' + m); } else { fail++; console.log('  ✗ ' + m); } }

function make(opts) {
  opts = opts || {};
  const store = new Map(Object.entries(opts.seed || {}));
  const sb = {
    console,
    setTimeout,
    clearTimeout,
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k)
    },
    fetch: opts.local
      ? () => Promise.resolve({ ok: true, json: () => Promise.resolve(opts.local) })
      : () => Promise.reject(new Error('local 404')),
    LibreTVRemote: {
      getJSON: () => (opts.remote ? Promise.resolve(opts.remote) : Promise.resolve(null))
    },
    Promise
  };
  sb.window = sb;
  sb.globalThis = sb;
  vm.runInNewContext(CODE, sb, { filename: 'short_lib.js' });
  return { S: sb.LVShort, store };
}

const DATA = {
  date: '2026-12-10',
  genres: [{ key: 'gufeng', label: '古装仙侠', items: [{ t: '剧A', s: 'zy360', id: '1', u: '2026-12-10' }] }],
  recent: [], manju: []
};

/* 1. 冷装 + 远端失败 → 不 ready，但记录失败时间，供空态说明 */
{
  const { S } = make();
  const d = await S.load();
  ok(d === null, '冷装远端失败时返回 null');
  ok(S.ready() === false, '没数据时 ready=false');
  ok(S.meta().failedAt > 0, '记下失败时间');
}

/* 2. 旧缓存（60 天）仍然可用，且立刻返回，不等网络 */
{
  const seed = { lvShortLib: JSON.stringify({ ts: Date.now() - 60 * 86400000, data: DATA }) };
  const { S } = make({ seed });
  const t0 = Date.now();
  const d = await S.load();
  ok(!!d && d.genres.length === 1, '过期缓存照用（不再直接丢弃）');
  ok(Date.now() - t0 < 100, '缓存路径不等网络');
  ok(S.meta().src === 'cache', '来源标 cache');
  ok(S.meta().date === '2026-12-10', '带出数据日期');
}

/* 3. 内置快照存在 → 首屏直接用它，来源标 bundle */
{
  const snap = Object.assign({}, DATA, { date: '2026-12-13' });
  const { S } = make({ local: snap });
  const d = await S.load();
  ok(!!d && d.date === '2026-12-13', '有内置快照时直接上屏');
  ok(S.meta().src === 'bundle', '来源标 bundle');
}

/* 4. 重试：远端这次成功，reload 拿到数据并恢复 ready */
{
  const { S } = make();
  await S.load();
  const { S: S2 } = make({ remote: DATA });
  const d = await S2.load();
  ok(!!d && S2.ready(), '远端可用时正常 ready');
  ok(S2.meta().src === 'net', '来源标 net');
}

/* 5. list() 分类/年份/排序不炸 */
{
  const snap = {
    date: '2026-12-13',
    genres: [{ key: 'gufeng', label: '古装', items: [{ t: '甲', y: '2026', u: '2026-12-13' }, { t: '乙', y: '2025', u: '2026-12-12' }] }],
    recent: [], manju: [{ t: '漫剧', y: '2026', u: '2026-12-13' }]
  };
  const { S } = make({ local: snap });
  await S.load();
  ok(S.list('short', 'gufeng', '2026').length === 1, '按题材+年份过滤');
  ok(S.list('manju').length === 1, '漫剧列表');
}

console.log('\n' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);

// src_health.js + health_card.js 单测：只记录、不决策；事件流；体检卡结论
// 运行：node tools/src_health.test.mjs
import fs from 'node:fs';
import vm from 'node:vm';

const SRC = fs.readFileSync(new URL('../public/js/src_health.js', import.meta.url), 'utf8');
const CARD = fs.readFileSync(new URL('../public/js/health_card.js', import.meta.url), 'utf8');

let pass = 0, fail = 0;
function ok(c, m) { if (c) { pass++; console.log('  ✓ ' + m); } else { fail++; console.log('  ✗ ' + m); } }

function bag(store) {
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k)
  };
}

/* 只装台账 */
function env(seed) {
  const store = new Map(Object.entries(seed || {}));
  const sb = { console, localStorage: bag(store), SITE_CONFIG: { version: '4.3.2' }, Date };
  sb.window = sb;
  sb.globalThis = sb;
  vm.runInNewContext(SRC, sb, { filename: 'src_health.js' });
  return { H: sb.LVSrcHealth, store };
}

/* 台账 + 体检卡，可注入 LVPerf 桩 */
function envCard(seed, perf, health) {
  const store = new Map(Object.entries(seed || {}));
  const sb = {
    console,
    localStorage: bag(store),
    SITE_CONFIG: { version: '4.3.2' },
    LVPerf: perf || { summary: () => ({ n: 0, nTotal: 0, search: { n: 0, p50: 0, p95: 0 }, ttff: { n: 0, p50: 0, p95: 0 }, play: { ok: 0, fail: 0, abort: 0, rate: 0 }, detail: { n: 0, p50: 0 }, nav: { n: 0, p50: 0 }, stall: 0 }) },
    LVSrcHealth: health || { summary: () => ({ total: 0, down: 0, fastest: [], slowest: [], downs: [], ups: [], events: [] }) }
  };
  sb.window = sb;
  sb.globalThis = sb;
  vm.runInNewContext(CARD, sb, { filename: 'health_card.js' });
  return { C: sb.LVHealth, store };
}

/* 1. 成功 2 次 → p50；失败 2 次 → down；恢复 → up 事件 */
{
  const { H, store } = env();
  H.observe('ffzy', 'search', 'ok', 300, '200');
  H.observe('ffzy', 'search', 'ok', 500, '200');
  ok(H.get('ffzy').p50 === 500, 'p50 按 nearest-rank 取 500ms（300/500）');
  ok(!H.get('ffzy').down, '两次成功不算 down');

  H.observe('zy360', 'search', 'timeout', 0, '0');
  H.observe('zy360', 'search', 'timeout', 0, '0');
  ok(H.get('zy360').down === true, '连续两次超时 = down');
  ok(H.summary().down === 1, '汇总里 1 个最近不通');

  H.observe('zy360', 'search', 'ok', 700, '200');
  ok(H.get('zy360').down === false, '恢复后不再是 down');
  const s = H.summary();
  ok(s.ups.length === 1 && s.ups[0].id === 'zy360', '记一条恢复事件');
  ok(JSON.parse(store.get('lvSrcHealthV1')).ev.length === 2, 'down/up 各一条事件');
}

/* 2. empty 不算失败：源活着，只是没这部片 */
{
  const { H } = env();
  H.observe('a', 'search', 'empty', 200, '200');
  H.observe('a', 'search', 'empty', 220, '200');
  ok(H.get('a').down === false, '连续两次 0 结果不算坏');
  ok(H.get('a').n === 2, '仍然记了两次可用样本');
}

/* 3. 不碰任何配置：台账写完后 selectedAPIs 原样 */
{
  const { H, store } = env({ selectedAPIs: JSON.stringify(['ffzy', 'zy360']) });
  H.observe('ffzy', 'search', 'timeout', 0, '0');
  H.observe('ffzy', 'search', 'timeout', 0, '0');
  ok(store.get('selectedAPIs') === JSON.stringify(['ffzy', 'zy360']), '台账不改 selectedAPIs');
  ok(H.summary().down === 1, '但会记下来');
}

/* 4. 体检卡：没样本 → 数据不足 */
{
  const { C } = envCard();
  const c0 = C.regen();
  ok(c0.level === 'info' && /数据不足/.test(c0.line), '没样本时说数据不足');
}

/* 5. 体检卡：起播慢 + 成功率低 → bad，且有起播/成功率结论 */
{
  const perf = {
    summary: () => ({
      n: 8, nTotal: 8,
      search: { n: 2, p50: 900, p95: 1200 },
      ttff: { n: 4, p50: 6200, p95: 8800 },
      play: { ok: 4, fail: 2, abort: 0, rate: 66.7 },
      detail: { n: 2, p50: 800 },
      nav: { n: 2, p50: 400 },
      stall: 1
    })
  };
  const { C } = envCard({}, perf);
  const c = C.regen();
  ok(c.level === 'bad', '起播 6.2s + 成功率 67% → 偏差');
  ok(c.items.some((x) => /起播/.test(x.text)), '结论里有起播');
  ok(c.items.some((x) => /成功率/.test(x.text)), '结论里有成功率');
  ok(/起播/.test(c.line), '一行摘要带起播');
}

/* 6. 跨版本对比：上一版 8s → 这一版 6s */
{
  const perf = { summary: () => ({ n: 6, nTotal: 6, search: { n: 1, p50: 900, p95: 900 }, ttff: { n: 5, p50: 6000, p95: 7000 }, play: { ok: 5, fail: 0, abort: 0, rate: 100 }, detail: { n: 1, p50: 500 }, nav: { n: 1, p50: 300 }, stall: 0 }) };
  const { C } = envCard({ lvHealthHist: JSON.stringify([{ ver: '4.3.1', at: Date.now() - 86400000, ttff: 8000, rate: 90 }]) }, perf);
  const c = C.regen();
  ok(c.items.some((x) => /对比 4\.3\.1/.test(x.text)), '有上一版对比结论');
}

/* 6b. 没有历史卡时，从环形里按 ver 找上一版做对比 */
{
  const raw = [
    { kind: 'play', ver: '4.3.1', ok: 1, ttff: 8000, ts: 1 },
    { kind: 'play', ver: '4.3.1', ok: 1, ttff: 9000, ts: 2 },
    { kind: 'play', ver: '4.3.1', ok: 0, ts: 3 }
  ];
  const perf = {
    summary: () => ({ n: 4, nTotal: 7, search: { n: 1, p50: 900, p95: 900 }, ttff: { n: 3, p50: 6000, p95: 6500 }, play: { ok: 3, fail: 0, abort: 0, rate: 100 }, detail: { n: 1, p50: 500 }, nav: { n: 1, p50: 300 }, stall: 0 }),
    dump: () => JSON.stringify(raw)
  };
  const { C } = envCard({}, perf);
  const c = C.regen();
  ok(c.items.some((x) => /对比 4\.3\.1/.test(x.text)), '没有历史卡也能跟环里的 4.3.1 比');
}

/* 7. 7 天内不重复生成；版本变了才重生成 */
{
  const perf = { summary: () => ({ n: 4, nTotal: 4, search: { n: 1, p50: 900, p95: 900 }, ttff: { n: 3, p50: 2000, p95: 2500 }, play: { ok: 3, fail: 0, abort: 0, rate: 100 }, detail: { n: 1, p50: 500 }, nav: { n: 1, p50: 300 }, stall: 0 }) };
  const { C, store } = envCard({}, perf);
  const a = C.maybe();
  const b = C.maybe();
  ok(a.at === b.at, '同版本 7 天内不重算');
  store.set('lvHealthCard', JSON.stringify(Object.assign({}, a, { ver: '4.3.1' })));
  const d = C.maybe();
  ok(d.ver === '4.3.2', '版本变了会重算');
}

console.log('\n' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);

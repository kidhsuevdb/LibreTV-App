// perf_probe.js 单测：分母、换源计时、陈旧标记、搜索/详情汇总
// 运行：node tools/perf_probe.test.mjs
import fs from 'node:fs';
import vm from 'node:vm';

const code = fs.readFileSync(new URL('../public/js/perf_probe.js', import.meta.url), 'utf8');

let pass = 0;
let fail = 0;
function ok(cond, msg) {
  if (cond) { pass++; console.log('  ✓ ' + msg); }
  else { fail++; console.log('  ✗ ' + msg); }
}

function makeEnv(opts) {
  opts = opts || {};
  const store = new Map();
  const sess = new Map();
  function bag(m) {
    return {
      getItem: (k) => (m.has(k) ? m.get(k) : null),
      setItem: (k, v) => m.set(k, String(v)),
      removeItem: (k) => m.delete(k)
    };
  }
  let clock = opts.clock || 0;
  const base = Date.now();
  const handlers = {};
  if (opts.flags) store.set('lvFlags', JSON.stringify(opts.flags));
  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    localStorage: bag(store),
    sessionStorage: bag(sess),
    navigator: { connection: { effectiveType: '4g', downlink: 9.9 } },
    location: { pathname: opts.path || '/index.html' },
    document: {
      readyState: 'complete',
      scripts: [],
      addEventListener: () => {}
    },
    performance: {
      timeOrigin: base,
      now: () => clock
    },
    addEventListener: (name, fn) => { (handlers[name] = handlers[name] || []).push(fn); }
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.runInNewContext(code, sandbox, { filename: 'perf_probe.js' });
  return {
    LVPerf: sandbox.LVPerf,
    store,
    sess,
    handlers,
    advance: (ms) => { clock += ms; },
    setClock: (v) => { clock = v; },
    now: () => base + clock,
    events: () => JSON.parse(store.get('lvPerfV1') || '[]'),
    fire: (name) => (handlers[name] || []).forEach((f) => f())
  };
}

/* 1. 一次正常起播：attempt + play(ok)，分段之和与 ttff 对得上 */
{
  const e = makeEnv();
  e.LVPerf.boot();
  e.advance(120); e.LVPerf.mark('man');
  e.advance(800); e.LVPerf.frag({ frag: { stats: { loaded: 660000 }, duration: 6 } });
  e.advance(90); e.LVPerf.mark('dec');
  e.advance(40); e.LVPerf.finish('');
  const ev = e.events().filter((x) => x.kind === 'play');
  ok(ev.length === 1, '起播只落一条 play');
  ok(ev[0].ok === 1, 'play.ok=1');
  ok(ev[0].ttff === 1050, 'ttff 从点击算起（1050ms）');
  ok(!ev[0].bad, '分段之和对得上，不标 bad');
  ok(ev[0].bytes === 660000, '首片字节入账');
  ok(ev[0].ver === '', '无 SITE_CONFIG 时 ver 留空不报错');
  const at = e.events().filter((x) => x.kind === 'attempt');
  ok(at.length === 1 && at[0].of === 'play', 'attempt 先落一条（分母）');
  ok(at[0].a === ev[0].a, 'attempt 与结果用同一个 a 关联');
}

/* 2. 分段丢事件：ttff 与 ph 之和对不上 → bad=1 */
{
  const e = makeEnv();
  e.LVPerf.boot();
  e.advance(500);
  e.LVPerf.finish('');
  const ev = e.events().filter((x) => x.kind === 'play')[0];
  ok(ev.bad === 1, '差 >200ms 标 bad');
}

/* 3. 原地换源：switchStart → switchBegin → 新源 playing，只落一条完整 switch */
{
  const e = makeEnv();
  e.LVPerf.switchStart({ id: 'ffzy', source: '非凡影视' });
  e.advance(80);
  e.LVPerf.switchBegin();
  e.advance(300); e.LVPerf.mark('man');
  e.advance(700); e.LVPerf.frag({ frag: { stats: { loaded: 1000 } } });
  e.advance(60); e.LVPerf.finish('');
  const sw = e.events().filter((x) => x.kind === 'switch');
  ok(sw.length === 1, '换源只落一条事件');
  ok(sw[0].ttff === 1140, '换源 ttff 从点切换算起（1140ms），不是 6ms');
  ok(sw[0].ok === 1, 'switch.ok=1');
  ok(e.sess.get('lvPerfSwitch') === undefined, '标记已清，下一次加载不会再被当成 switch');
}

/* 4. 陈旧标记：隔了 20s 才进播放页，按普通起播算 */
{
  const e = makeEnv();
  const t0 = e.now() - 20000;
  e.sess.set('lvPerfSwitch', JSON.stringify({ at: t0, id: 'x', source: 'y' }));
  e.LVPerf.boot();
  const at = e.events().filter((x) => x.kind === 'attempt')[0];
  ok(at.of === 'play', '超过 15s 的换源标记被丢掉');
  const ats = e.events().filter((x) => x.kind === 'attempt');
  ok(ats.length === 1, '先记 attempt');
  e.advance(300); e.LVPerf.finish('');
  const p = e.events().filter((x) => x.kind === 'play')[0];
  ok(p.ttff === 300, 'nav 不再被算成 20s');
}

/* 5. 换了源但还没出画面就被换走：上一路记失败，不留悬空分母 */
{
  const e = makeEnv();
  e.LVPerf.boot();
  e.advance(400);
  e.LVPerf.switchStart({ id: 'b', source: 'B' });
  e.LVPerf.switchBegin();
  const ev = e.events();
  const p = ev.filter((x) => x.kind === 'play' && x.ok === 0);
  ok(p.length === 1 && p[0].err === 'switched_away', '上一路收成失败（switched_away）');
}

/* 6. 页面走了还没出画面：没首片记 abort（不进分母） */
{
  const e = makeEnv();
  e.LVPerf.boot();
  e.advance(200);
  e.fire('pagehide');
  const ab = e.events().filter((x) => x.kind === 'abort');
  ok(ab.length === 1, '记一条 abort');
  ok(e.events().filter((x) => x.kind === 'play').length === 0, '不算失败');
}

/* 7. 搜索：首卡/阶段/单源 http，汇总只落一条 search */
{
  const e = makeEnv();
  e.LVPerf.searchStart();
  e.advance(300); e.LVPerf.searchBackend('ffzy', 300, 'ok', '200');
  e.advance(200); e.LVPerf.searchBackend('zy360', 500, 'timeout', '0');
  e.advance(100); e.LVPerf.searchPhase('A');
  e.advance(400); e.LVPerf.searchPaint();
  e.advance(600); e.LVPerf.searchDone({ shows: [1, 2, 3] });
  const s = e.events().filter((x) => x.kind === 'search');
  ok(s.length === 1, '汇总只落一条 search');
  ok(s[0].t_first_backend === 300, '首源 300ms');
  ok(s[0].t_first_paint === 1000, '首卡 1000ms');
  ok(s[0].t_all === 1600, 'T_all 1600ms');
  ok(s[0].ok === 1 && s[0].fail === 1, '源成功/失败分开计');
  ok(s[0].cards === 3, '卡片数入账');
  const b = e.events().filter((x) => x.kind === 'search_backend');
  ok(b.length === 1 && b[0].st === 'timeout', '快源不落盘，只留失败/慢源');
  e.LVPerf.searchStart();
  e.LVPerf.searchBackend('slow', 3200, 'ok', '200');
  e.LVPerf.searchBackend('fast', 200, 'ok', '200');
  e.LVPerf.searchDone({ shows: [] });
  const b2 = e.events().filter((x) => x.kind === 'search_backend' && x.id === 'slow');
  ok(b2.length === 1 && b2[0].http === '200', '慢源带 http 状态码入库');
}

/* 8. 汇总：成功率分母 = 成功 + 失败，abort 不算 */
{
  const e = makeEnv();
  e.LVPerf.boot(); e.advance(500); e.LVPerf.finish('');
  e.LVPerf.boot(); e.advance(900); e.LVPerf.finish('hls_fatal');
  e.LVPerf.boot(); e.advance(100); e.fire('pagehide');
  const sum = e.LVPerf.summary();
  ok(sum.play.ok === 1 && sum.play.fail === 1 && sum.play.abort === 1, '成/败/中止分开');
  ok(sum.play.rate === 50, '成功率 50%');
  ok(sum.ttff.n === 1 && sum.ttff.p50 === 500, 'ttff 只统计成功样本');
}

/* 9. perf=false 时一条都不写 */
{
  const e = makeEnv({ flags: { perf: false } });
  e.LVPerf.boot();
  e.advance(100);
  e.LVPerf.finish('');
  ok(e.events().length === 0, '关掉埋点后零写入');
}

console.log('\n' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);

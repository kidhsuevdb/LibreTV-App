// 4.2.0 流式/空态：纯函数部分单测（lvFlagOn / lvEmptyReason / lvEmptyHtml）
// 运行：node tools/stream_logic.test.mjs
import fs from 'node:fs';
import vm from 'node:vm';

const code = fs.readFileSync(new URL('../public/js/search_logic.js', import.meta.url), 'utf8');

let pass = 0, fail = 0;
function ok(c, m) { if (c) { pass++; console.log('  ✓ ' + m); } else { fail++; console.log('  ✗ ' + m); } }

function env(flags) {
  const store = new Map();
  if (flags) store.set('lvFlags', JSON.stringify(flags));
  const sandbox = {
    console,
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k)
    },
    sessionStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    document: { getElementById: () => null, querySelector: () => null, scripts: [] },
    navigator: {},
    location: { search: '' }
  };
  sandbox.window = sandbox;
  vm.runInNewContext(code, sandbox, { filename: 'search_logic.js' });
  return sandbox;
}

/* 1. 开关默认开；显式 false 才关 */
{
  const a = env();
  ok(a.lvFlagOn('stream') === true, '没设过 = 开');
  const b = env({ stream: false });
  ok(b.lvFlagOn('stream') === false, '显式 false = 关');
  ok(b.lvFlagOn('emptyState') === true, '只关一个不影响别的');
}

/* 2. 空态归因 */
{
  const w = env();
  const mk = (st) => ({ backends: st.map((s) => ({ status: s })) });
  ok(w.lvEmptyReason(mk(['timeout', 'error'])) === 'all_failed', '全挂 → all_failed');
  ok(w.lvEmptyReason(mk(['empty', 'empty'])) === 'no_content', '源回了但空 → no_content');
  ok(w.lvEmptyReason(mk(['ok', 'timeout'])) === 'no_content', '有源回、无条目 → no_content');
  ok(w.lvEmptyReason({ backends: [], items: [] }) === 'no_backends', '没选源 → no_backends');
  ok(w.lvEmptyReason({ backends: [{ status: 'ok' }], items: [{ vod_name: 'x' }] }) === 'filtered', '有条目但被过滤 → filtered');
}

/* 3. 文案分叉：全挂要说清「不是没有」，并给重试 */
{
  const w = env();
  const html = w.lvEmptyHtml({
    query: '狂飙', plan: { display: '狂飙' },
    backends: [{ status: 'timeout' }, { status: 'error' }]
  });
  ok(html.indexOf('源暂时不可达（2/2）') >= 0, '全挂标题带 N/N');
  ok(html.indexOf('不是没有这部片') >= 0, '全挂副文案点明不是没货');
  ok(html.indexOf('data-act="retry"') >= 0, '全挂给重试按钮');
  ok(html.indexOf('《狂飙》') < 0, '全挂不把锅推给片名');
}

/* 4. 源里没有：说「这批源里没有」而不是「没有找到」 */
{
  const w = env();
  const html = w.lvEmptyHtml({
    query: '狂飙', plan: { display: '狂飙' },
    backends: [{ status: 'empty' }]
  });
  ok(html.indexOf('这批源里没有《狂飙》') >= 0, 'no_content 文案');
  ok(html.indexOf('data-act="retry"') < 0, 'no_content 不给重试（重试也没用）');
}

/* 5. 逃生开关：emptyState=false 回到旧文案 */
{
  const w = env({ emptyState: false });
  const html = w.lvEmptyHtml({
    query: '狂飙', plan: { display: '狂飙' },
    backends: [{ status: 'timeout' }]
  });
  ok(html.indexOf('没有找到《狂飙》') >= 0, '关掉后是旧文案');
  ok(html.indexOf('源暂时不可达') < 0, '关掉后不再分叉');
}

/* 6. 标题里的尖括号被转义，不会注入 */
{
  const w = env();
  const html = w.lvEmptyHtml({
    query: '<img src=x onerror=alert(1)>', plan: { display: '<img src=x onerror=alert(1)>' },
    backends: [{ status: 'empty' }]
  });
  ok(html.indexOf('<img src=x onerror') < 0, '片名里的 HTML 被转义');
}

console.log('\n' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);

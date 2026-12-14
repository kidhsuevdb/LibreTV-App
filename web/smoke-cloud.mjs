/* 部署后自检：node web/smoke-cloud.mjs https://xxx.pages.dev */
const BASE = (process.argv[2] || '').replace(/\/$/, '');
if (!BASE) { console.error('用法: node web/smoke-cloud.mjs https://xxx.pages.dev'); process.exit(2); }

const px = (u) => BASE + '/p?u=' + encodeURIComponent(u);
let fail = 0;
async function check(name, fn) {
  try { const m = await fn(); console.log('  PASS  ' + name + (m ? '  ' + m : '')); }
  catch (e) { fail++; console.log('  FAIL  ' + name + '  ' + e.message); }
}

await check('静态首页', async () => {
  const r = await fetch(BASE + '/');
  const t = await r.text();
  if (r.status !== 200 || !t.includes('web_shim.js')) throw new Error('status=' + r.status + ' shim=' + t.includes('web_shim.js'));
  return '200, shim 已注入';
});

await check('代理函数已挂载', async () => {
  const r = await fetch(BASE + '/p');
  if (r.status !== 400) throw new Error('期望 400，实际 ' + r.status);
  const cors = r.headers.get('access-control-allow-origin');
  if (cors !== '*') throw new Error('CORS 头缺失');
  return '400 + CORS ok';
});

await check('JSON 代理', async () => {
  const u = 'https://api.apibdzy.com/api.php/provide/vod/?ac=videolist&wd=' + encodeURIComponent('庆余年');
  const r = await fetch(px(u));
  const t = await r.text();
  const ct = r.headers.get('content-type') || '';
  if (!ct.includes('application/json')) throw new Error('ct=' + ct);
  JSON.parse(t);
  return 'ct=' + ct;
});

await check('海报代理', async () => {
  const u = 'https://image.jinyingimg.com/cover/43249eae6ff7c2a689296b191569ca13.jpg';
  const r = await fetch(px(u));
  const b = Buffer.from(await r.arrayBuffer());
  if (b.slice(0, 3).toString('hex') !== 'ffd8ff') throw new Error('不是 JPEG: ' + b.slice(0, 8).toString('hex'));
  return r.status + ', ' + b.length + ' bytes JPEG';
});

await check('m3u8 重写 + 分片', async () => {
  const u = 'https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8';
  const r = await fetch(px(u));
  const t = await r.text();
  if (!t.startsWith('#EXTM3U')) throw new Error('非 m3u8');
  const bad = t.split('\n').filter((l) => l && l[0] !== '#' && !l.startsWith('/p?u='));
  if (bad.length) throw new Error(bad.length + ' 行未重写');
  const first = t.split('\n').find((l) => l.startsWith('/p?u='));
  const r2 = await fetch(BASE + first, { headers: { range: 'bytes=0-1023' } });
  if (r2.status !== 206) throw new Error('分片 status=' + r2.status);
  return 'URI 全改写，分片 206';
});

console.log(fail ? '\n  ' + fail + ' 项失败\n' : '\n  全部通过\n');
process.exit(fail ? 1 : 0);

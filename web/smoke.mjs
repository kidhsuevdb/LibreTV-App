/* 网页版冒烟：静态页 / shim / JSON 代理 / m3u8 重写 四项
   node web/smoke.mjs [base] */
const BASE = process.argv[2] || 'http://localhost:8787';
const API = 'https://api.apibdzy.com/api.php/provide/vod/?ac=videolist&wd=' + encodeURIComponent('庆余年');
const HLS = 'https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8';

const px = (u) => BASE + '/p?u=' + encodeURIComponent(u);
let fail = 0;

async function check(name, fn) {
  try {
    const msg = await fn();
    console.log('  PASS  ' + name + (msg ? '  ' + msg : ''));
  } catch (e) {
    fail++;
    console.log('  FAIL  ' + name + '  ' + e.message);
  }
}

await check('静态首页', async () => {
  const r = await fetch(BASE + '/');
  const t = await r.text();
  if (r.status !== 200) throw new Error('status ' + r.status);
  if (!t.includes('js/web_shim.js')) throw new Error('shim 未注入');
  return r.status + ', ' + t.length + ' bytes';
});

await check('播放页', async () => {
  const r = await fetch(BASE + '/player.html');
  const t = await r.text();
  if (!t.includes('js/web_shim.js')) throw new Error('shim 未注入');
  return r.status + ', ' + t.length + ' bytes';
});

await check('shim 文件', async () => {
  const r = await fetch(BASE + '/js/web_shim.js');
  const t = await r.text();
  if (!t.includes('make_http_request')) throw new Error('内容不对');
  return r.status + ', ' + t.length + ' bytes';
});

await check('JSON 代理（采集源）', async () => {
  const r = await fetch(px(API));
  const t = await r.text();
  let j;
  try { j = JSON.parse(t); } catch { throw new Error('非 JSON: ' + t.slice(0, 120)); }
  const ctype = r.headers.get('content-type') || '';
  if (!ctype.includes('application/json')) throw new Error('content-type 未纠正: ' + ctype);
  const n = Array.isArray(j.list) ? j.list.length : 0;
  return 'status ' + r.status + ', ct=' + ctype + ', list=' + n;
});

await check('m3u8 代理与重写', async () => {
  const r = await fetch(px(HLS));
  const t = await r.text();
  if (!t.startsWith('#EXTM3U')) throw new Error('不是 m3u8: ' + t.slice(0, 80));
  const bad = t.split('\n').filter((l) => l && l[0] !== '#' && !l.startsWith('/p?u='));
  const good = t.split('\n').filter((l) => l.startsWith('/p?u='));
  if (bad.length) throw new Error(bad.length + ' 行未重写，例: ' + bad[0].slice(0, 80));
  return '全部 ' + good.length + ' 个 URI 已改写';
});

await check('m3u8 分片可播', async () => {
  const r = await fetch(px(HLS));
  const t = await r.text();
  const first = t.split('\n').find((l) => l.startsWith('/p?u='));
  if (!first) throw new Error('没有分片行');
  const r2 = await fetch(BASE + first, { headers: { range: 'bytes=0-1023' } });
  const buf = await r2.arrayBuffer();
  return 'status ' + r2.status + ', ' + buf.byteLength + ' bytes, cr=' + (r2.headers.get('content-range') || '-');
});

console.log(fail ? '\n  ' + fail + ' 项失败\n' : '\n  全部通过\n');
process.exit(fail ? 1 : 0);

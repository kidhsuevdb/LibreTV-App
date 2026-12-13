// 双渠道边界断言：一套仓库、两个渠道、两种网络模型。
//
//   root（index.html + js/）   = 网页版：采集源走服务端 /proxy/（nginx + proxy.lua）
//   public（index.html + js/） = App 版：采集源走 Tauri invoke（Rust reqwest）
//
// 两者不是副本，是同一产品的两个发布形态。删掉任何一个都会打死一个渠道，
// 所以这里不追求「文件一致」，只钉两件事：
//   A 传输层不许越界：网页版不得出现 Tauri 符号，App 版不得出现 /proxy 符号
//   B 契约层不许漂移：播放进度键只有一条实现（lvProgressKey），两个渠道的函数体必须逐字一致
//
// 用法：node ci/boundary.mjs   退出码 0=通过 1=有越界
import fs from 'node:fs';
import path from 'node:path';

const OUT = [];
const fail = (code, msg) => OUT.push(`[${code}] ${msg}`);

const walk = (dir) =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]
  );

const stripComments = (s) =>
  s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

const read = (f) => stripComments(fs.readFileSync(f, 'utf8'));

// ---------- A 传输层边界 ----------
const ROOT_JS = walk('js').filter((f) => f.endsWith('.js'));
const ROOT_HTML = ['index.html', 'player.html'].filter((f) => fs.existsSync(f));
const APP_JS = walk('public/js').filter((f) => f.endsWith('.js'));
const APP_HTML = ['public/index.html', 'public/player.html'].filter((f) => fs.existsSync(f));

for (const f of [...ROOT_JS, ...ROOT_HTML]) {
  if (/__TAURI__|__TAURI_INTERNALS__|core\.invoke\s*\(/.test(read(f))) {
    fail('A1', `${f} 出现 Tauri IPC 符号；网页版没有原生层，这段代码在浏览器里必然失败`);
  }
}
for (const f of [...APP_JS, ...APP_HTML]) {
  if (/PROXY_URL|\/proxy\//.test(read(f))) {
    fail('A2', `${f} 出现服务端代理符号；App 没有 /proxy 路由，这段代码在 WebView 里必然失败`);
  }
}

// ---------- B 契约层：进度键单一实现 ----------
const FN = /function lvProgressKey\s*\(url\)\s*\{[\s\S]*?\n\}/;
const bodies = {};
for (const f of [...APP_JS, ...ROOT_JS]) {
  const src = read(f);
  const m = src.match(FN);
  if (!m) {
    if (/'videoProgress_'\s*\+/.test(src)) {
      fail('B1', `${f} 裸拼进度键；读写必须都调 lvProgressKey()`);
    }
    continue;
  }
  bodies[f] = m[0].replace(/\s+/g, ' ').trim();
  const rest = src.replace(FN, '');
  if (/'videoProgress_'\s*\+/.test(rest)) {
    fail('B1', `${f} 在 lvProgressKey 之外裸拼进度键`);
  }
}

const APP_KEY_FILE = 'public/js/player_utils.js';
const WEB_KEY_FILE = 'js/player.js';
if (!bodies[APP_KEY_FILE]) fail('B2', `${APP_KEY_FILE} 缺少 lvProgressKey()`);
if (!bodies[WEB_KEY_FILE]) fail('B2', `${WEB_KEY_FILE} 缺少 lvProgressKey()`);
if (bodies[APP_KEY_FILE] && bodies[WEB_KEY_FILE] && bodies[APP_KEY_FILE] !== bodies[WEB_KEY_FILE]) {
  fail('B3', `两个渠道的 lvProgressKey 函数体已漂移：\n  App : ${bodies[APP_KEY_FILE]}\n  网页: ${bodies[WEB_KEY_FILE]}`);
}
if (/\bgetVideoId\s*\(/.test(read(APP_KEY_FILE)) || /\bgetVideoId\s*\(/.test(read(WEB_KEY_FILE))) {
  fail('B4', 'getVideoId() 复活：它是进度键分裂的源头，键只能由 lvProgressKey 生成');
}

// ---------- 输出 ----------
if (OUT.length) {
  console.error('✗ 双渠道边界被突破 ' + OUT.length + ' 处：');
  for (const line of OUT) console.error('  ' + line);
  process.exit(1);
}
console.log(
  `✓ 双渠道边界通过：网页版 ${ROOT_JS.length} 个 js 无 Tauri 符号；` +
    `App 版 ${APP_JS.length} 个 js 无 /proxy 符号；进度键两渠道逐字一致`
);

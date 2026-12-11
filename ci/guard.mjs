// 变体守卫：确认 prepare 之后，前端确实是对应平台的形态。
// 用法：node ci/guard.mjs <phone|tv>
import fs from 'node:fs';

const variant = process.argv[2];
if (!['phone', 'tv'].includes(variant)) {
  console.error('✗ 用法: node ci/guard.mjs <phone|tv>');
  process.exit(1);
}

const read = (f) => fs.readFileSync(f, 'utf8');
const fail = (msg) => {
  console.error('✗ ' + msg);
  process.exit(1);
};

const index = read('public/index.html');
const player = read('public/player.html');

// 两端共用：播放页必须有测速引擎、起播分流与换源面板
for (const f of ['public/js/play_sources.js', 'public/js/player_boot.js', 'public/js/player_gate.js', 'public/js/player_failover.js']) {
  if (!fs.existsSync(f)) fail(`缺少共用脚本 ${f}`);
}
for (const tag of ['js/play_sources.js', 'js/player_boot.js', 'js/player_failover.js']) {
  if (!player.includes(tag)) fail(`播放页缺少 ${tag}`);
}
// 3.4.2：观看记录层两端都要有，缺了续看/历史直接失效
for (const f of ['public/js/resume_core.js']) {
  if (!fs.existsSync(f)) fail(`缺少记录层 ${f}`);
}
for (const name of ['index', 'player']) {
  if (!read(`public/${name}.html`).includes('js/resume_core.js')) fail(`${name}.html 没引入 resume_core.js`);
}

if (variant === 'phone') {
  if (!index.includes('libs/tailwindcss.min.js')) fail('手机首页丢了 tailwind 运行时');
  for (const f of ['public/js/download_ui.js', 'public/js/local_lib.js']) {
    if (!fs.existsSync(f)) fail(`手机包缺少下载脚本 ${f}`);
  }
  for (const name of ['index', 'player']) {
    if (!read(`public/${name}.html`).includes('js/download_ui.js')) fail(`手机 ${name}.html 没引入 download_ui.js`);
  }
  for (const f of ['public/js/tv_nav.js', 'public/css/tw.css', 'public/css/tv-compat.css']) {
    if (fs.existsSync(f)) fail(`手机包不应包含 ${f}`);
  }
  for (const f of ['index', 'player']) {
    if (read(`public/${f}.html`).includes('tv_nav.js')) fail(`手机 ${f}.html 不应加载 tv_nav.js`);
    if (read(`public/${f}.html`).includes('tv-compat.css')) fail(`手机 ${f}.html 不应加载 tv-compat.css`);
  }
} else {
  for (const f of ['public/js/download_ui.js', 'public/js/local_lib.js']) {
    if (fs.existsSync(f)) fail(`电视包不应包含 ${f}`);
  }
  for (const name of ['index', 'player']) {
    const html = read(`public/${name}.html`);
    if (html.includes('js/download_ui.js') || html.includes('js/local_lib.js')) {
      fail(`电视 ${name}.html 不应引用下载脚本`);
    }
  }
  for (const [name, html] of [['index', index], ['player', player]]) {
    if (!html.includes('css/tw.css')) fail(`电视 ${name}.html 缺少静态样式`);
    if (!html.includes('js/tv_nav.js')) fail(`电视 ${name}.html 缺少焦点层`);
    if (html.includes('libs/tailwindcss.min.js')) fail(`电视 ${name}.html 仍在用 tailwind 运行时`);
  }
  if (!player.includes('js/player_failover.js')) fail('电视播放页缺少换源面板');
  const overlay = fs.readdirSync('platform/tv').filter((f) => f.endsWith('.js')).sort();
  const expected = ['player_dplayer_handler.js', 'player_extras.js'];
  if (JSON.stringify(overlay) !== JSON.stringify(expected)) {
    fail(`platform/tv 覆盖清单变了：${overlay.join(',')}；改这里必须同步台账`);
  }
}

console.log(`✓ 变体守卫通过：${variant}`);

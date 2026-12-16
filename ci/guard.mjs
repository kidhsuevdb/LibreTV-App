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

/* 4.4.4：多季作品在详情里必须有一个可切换的季条；旧详情工具与手机锁定入口已删除。 */
{
  if (!index.includes('js/series_context.js')) fail('index.html 缺少作品级季状态脚本 series_context.js');
  const details = read('public/js/details_modal.js');
  if (details.includes('lv-ep-tools')) fail('详情页不应再渲染倒序排列/复制链接工具条');
  if (details.includes('function copyLinks(') || details.includes('function toggleEpisodeOrder(')) {
    fail('详情页不应再保留已删除的倒序/复制实现');
  }
  if (!player.includes('id="lvPlayerActionRow"')) fail('手机播放页缺少单排功能按钮容器');
  if (player.includes('id="lockToggle"')) fail('手机播放页的锁定按钮应已删除');
  if (!player.includes('<span>复制</span>') || player.includes('复制链接</span>')) fail('手机播放页复制按钮必须写“复制”');
  if (player.indexOf('id="orderBtn"') < 0 || player.indexOf('<span>复制</span>') < player.indexOf('id="orderBtn"')
      || player.indexOf('lvOpenSources') < player.indexOf('<span>复制</span>')) {
    fail('手机播放页按钮顺序必须是 倒序 → 下载（动态插入）→ 复制 → 换源');
  }
  const css = read('public/css/styles.css');
  if (!/\.lv-player-actions\s*\{[^}]*flex-wrap:\s*nowrap/.test(css)) fail('.lv-player-actions 必须禁止换行');
  if (!/\.lv-player-actions\s*\{[^}]*border-radius:\s*12px/.test(css)) fail('.lv-player-actions 必须是一体的圆角工具条');
  if (!/\.lv-player-actions\s*>\s*button\s*\{[^}]*flex:\s*1\s+1\s+0/.test(css)) fail('.lv-player-actions 四个按钮必须等宽等分');
  if (!/\.lv-dt-seasons\s*\{[^}]*flex-wrap:\s*nowrap/.test(css)) fail('.lv-dt-seasons 必须单行横向滚动');
}

/* 4.4.1：全屏弹层层级。
   DPlayer web 全屏是 z-index:100000，抽屉必须比它高；而且只允许一处定义，
   第二份同名样式后注入会静默把整个面板压到视频下面（点击像没反应）。 */
{
  const failover = read('public/js/player_failover.js');
  if (/\.lv-src-mask\s*\{/.test(failover)) {
    fail('player_failover.js 不应再定义 .lv-src-mask（会盖掉 player_extras 的全屏层级）');
  }
  const sm = failover.match(/\.lv-stall-hint\{[^}]*z-index:(\d+)/);
  if (!sm || Number(sm[1]) <= 100000) fail('.lv-stall-hint 的 z-index 必须高于 100000（全屏里才看得见）');
  for (const f of ['public/js/player_extras.js', 'platform/tv/player_extras.js']) {
    if (!fs.existsSync(f)) continue;
    const m = read(f).match(/\.lv-src-mask\{[^}]*z-index:(\d+)/);
    if (!m) fail(f + ' 缺少 .lv-src-mask 的 z-index');
    if (Number(m[1]) <= 100000) fail(f + ' 的 .lv-src-mask z-index 必须高于 100000');
  }
}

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
  for (const f of ['public/js/tv_nav.js', 'public/css/tw.css', 'public/css/tv-compat.css', 'public/css/tv.css', 'public/js/tv_phone.js', 'public/js/qrcode.js']) {
    if (fs.existsSync(f)) fail(`手机包不应包含 ${f}`);
  }
  for (const f of ['index', 'player']) {
    if (read(`public/${f}.html`).includes('tv_nav.js')) fail(`手机 ${f}.html 不应加载 tv_nav.js`);
    if (read(`public/${f}.html`).includes('tv-compat.css')) fail(`手机 ${f}.html 不应加载 tv-compat.css`);
    if (read(`public/${f}.html`).includes('tv_phone.js')) fail(`手机 ${f}.html 不应加载 tv_phone.js`);
    if (read(`public/${f}.html`).includes('qrcode.js')) fail(`手机 ${f}.html 不应加载 qrcode.js`);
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
    if (!html.includes('css/tv.css') || !html.includes('id="lv-tv-css"')) fail(`电视 ${name}.html 缺少首屏静态 TV 样式（tv.css）`);
    if (!html.includes('js/tv_nav.js')) fail(`电视 ${name}.html 缺少焦点层`);
    if (html.includes('libs/tailwindcss.min.js')) fail(`电视 ${name}.html 仍在用 tailwind 运行时`);
    if (!html.includes('window.__TV_MODE = true')) fail(`电视 ${name}.html 缺少早期平台标识`);
    if (name === 'index' && !/<body[^>]*class="[^"]*\btv-rail\b/.test(html)) fail('电视 index.html 首帧缺少 tv-rail 类');
    if (name === 'player' && !/<body[^>]*class="[^"]*\btv-player\b/.test(html)) fail('电视 player.html 首帧缺少 tv-player 类');
  }
  if (!player.includes('js/player_failover.js')) fail('电视播放页缺少换源面板');
  for (const f of ['public/js/tv_phone.js', 'public/js/qrcode.js']) {
    if (!fs.existsSync(f)) fail(`电视包缺少手机输入资源 ${f}`);
  }
  if (!index.includes('js/qrcode.js') || !index.includes('js/tv_phone.js')) {
    fail('电视 index.html 缺少手机扫码输入脚本（qrcode.js / tv_phone.js）');
  }
  const overlay = fs.readdirSync('platform/tv').filter((f) => f.endsWith('.js')).sort();
  const expected = ['player_dplayer_handler.js', 'player_extras.js'];
  if (JSON.stringify(overlay) !== JSON.stringify(expected)) {
    fail(`platform/tv 覆盖清单变了：${overlay.join(',')}；改这里必须同步台账`);
  }
}

console.log(`✓ 变体守卫通过：${variant}`);

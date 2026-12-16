// 按变体准备前端：电视用静态样式 + 焦点层 + Chrome 74 降级；手机保持原样。
// 3.1 起播放页的两套脚本（play_sources / player_failover）两端共用，手机不再剔除。
// 用法：node ci/prepare.mjs <phone|tv>
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

const variant = process.argv[2];
if (!['phone', 'tv'].includes(variant)) {
  console.error('✗ 用法: node ci/prepare.mjs <phone|tv>');
  process.exit(1);
}

/* 版本号只有一个事实源：package.json。
   以前 SITE_CONFIG.version 靠手改，4.1.0 若忘记改，装完仍报旧版本，
   检查更新会永远「发现新版本」自己、装完还是旧版本（自更新死循环）。
   这里在构建期写死，两端都一样。 */
const PKG = JSON.parse(fs.readFileSync('package.json', 'utf8'));
{
  const p = 'public/js/config.js';
  const src = fs.readFileSync(p, 'utf8');
  const out = src.replace(/version:\s*'[^']*'/, `version: '${PKG.version}'`);
  if (out === src && !src.includes(`version: '${PKG.version}'`)) {
    console.error('✗ public/js/config.js 里找不到 version 字段，无法注入版本号');
    process.exit(1);
  }
  fs.writeFileSync(p, out);
  console.log('✓ 版本注入 SITE_CONFIG.version = ' + PKG.version);
}

const SHARED_SCRIPTS = [
  '    <script src="js/play_sources.js"></script>',
  '    <script src="js/player_boot.js"></script>'
].join('\n');

if (variant === 'phone') {
  // 手机不加载 TV 焦点层与静态样式；换源/测速引擎两端共用，保留
  for (const f of ['public/js/tv_nav.js', 'public/css/tw.css', 'public/css/tv-compat.css', 'public/css/tv.css', 'public/js/tv_phone.js', 'public/js/qrcode.js']) {
    if (fs.existsSync(f)) fs.unlinkSync(f);
  }
  for (const f of ['public/js/download_ui.js', 'public/js/local_lib.js']) {
    if (!fs.existsSync(f)) {
      console.error(`✗ 手机包缺少离线下载脚本 ${f}`);
      process.exit(1);
    }
  }
  const p = fs.readFileSync('public/player.html', 'utf8');
  if (!p.includes('js/play_sources.js')) {
    console.error('✗ public/player.html 缺少 play_sources.js（两端共用，不能删）');
    process.exit(1);
  }
  console.log('✓ 手机变体：保留共有测速引擎 + 离线下载，剔除 TV 专属资源');
  process.exit(0);
}

// 电视不下载：把手机专属脚本和引用一起删掉，避免电视包出现下载入口
for (const f of ['public/js/download_ui.js', 'public/js/local_lib.js']) {
  if (fs.existsSync(f)) fs.unlinkSync(f);
}
for (const f of ['public/index.html', 'public/player.html']) {
  let h = fs.readFileSync(f, 'utf8');
  h = h
    .replace(/[ \t]*<script src="js\/local_lib\.js"><\/script>\r?\n?/g, '')
    .replace(/[ \t]*<script src="js\/download_ui\.js"><\/script>\r?\n?/g, '');
  fs.writeFileSync(f, h);
}
console.log('✓ 电视变体：已移除离线下载脚本与引用');

const TAILWIND_LIB = '    <script src="libs/tailwindcss.min.js"></script>';
const STATIC_CSS = [
  '    <link rel="stylesheet" href="css/tw.css">',
  '    <link rel="stylesheet" href="css/tv-compat.css">',
  '    <link id="lv-tv-css" rel="stylesheet" href="css/tv.css">'
].join('\n');

/* 4.4.2：电视首帧就要是 tv-rail / tv-player，不能等 body 末尾的 tv_nav 再加。
   否则冷启动会先画出一帧手机版布局（底部导航 + 蓝色渐变），再跳成电视视图。 */
function addBodyClass(html, cls) {
  return html.replace(/<body\b([^>]*)>/, function (m, attrs) {
    if (/\bclass=("([^"]*)"|'([^']*)')/.test(attrs)) {
      return m.replace(/class=("([^"]*)"|'([^']*)')/, function (mm, _all, dbl, sgl) {
        var q = dbl !== undefined ? '"' : "'";
        var list = (dbl !== undefined ? dbl : sgl) || '';
        if (list.split(/\s+/).indexOf(cls) >= 0) return mm;
        return 'class=' + q + (list ? list + ' ' : '') + cls + q;
      });
    }
    return '<body class="' + cls + '"' + attrs + '>';
  });
}

const TV_SCRIPTS = {
  'public/index.html': [
    '    <!-- TV：选源/换源引擎 + 遥控器焦点层（手机端不加载） -->',
    '    <script src="js/play_sources.js"></script>',
    '    <script src="js/tv_nav.js"></script>',
    '    <script src="js/qrcode.js"></script>',
    '    <script src="js/tv_phone.js"></script>'
  ].join('\n'),
  'public/player.html': [
    '    <!-- TV：遥控器焦点层（换源/测速脚本已在共用段落引入） -->',
    '    <script src="js/tv_nav.js"></script>'
  ].join('\n')
};

for (const [file, scripts] of Object.entries(TV_SCRIPTS)) {
  let s = fs.readFileSync(file, 'utf8');
  if (!s.includes(TAILWIND_LIB)) {
    console.error(`✗ ${file} 里没找到 tailwind 运行时脚本`);
    process.exit(1);
  }
  s = s.replace(TAILWIND_LIB, STATIC_CSS);
  /* 4.4.2：TV 平台标识必须在设置页首次渲染前就有，不能等 tv_nav 在 body 末尾执行。
     之前电视「关于」显示手机版，就是因为设置卡在标志注入前已画完。 */
  if (!s.includes('window.__TV_MODE = true')) {
    s = s.replace('</head>', '    <script>window.__TV_MODE = true;</script>\n</head>');
  }
  s = addBodyClass(s, file.endsWith('index.html') ? 'tv-rail' : 'tv-player');
  if (!s.includes('js/tv_nav.js')) {
    s = s.replace('</body>', scripts + '\n</body>');
  }
  fs.writeFileSync(file, s);
  console.log(`✓ ${file} 已切换为静态样式 + TV 脚本`);
}

// Chromium 74：可选链/空值合并会让整个文件解析失败，必须降级后再打包
const bin = 'node_modules/.bin/babel';
if (!fs.existsSync(bin)) {
  console.error('✗ 找不到 node_modules/.bin/babel，先 npm install');
  process.exit(1);
}
execFileSync(bin, ['public/js', '--out-dir', 'public/js'], { stdio: 'inherit' });

const bad = [];
for (const f of fs.readdirSync('public/js')) {
  if (!f.endsWith('.js')) continue;
  const s = fs.readFileSync('public/js/' + f, 'utf8');
  if (/\?\./.test(s) || /\?\?/.test(s)) bad.push(f);
}
if (bad.length) {
  console.error('✗ 降级后仍有 Chrome 74 不支持的语法: ' + bad.join(', '));
  process.exit(1);
}
console.log(`✓ 已按 Chrome 74 降级并校验 ${fs.readdirSync('public/js').filter(f => f.endsWith('.js')).length} 个文件`);

// 电视播放页的两个文件与手机实现不同，按变体覆盖（临时差异，3.1 收敛）
for (const f of ['player_dplayer_handler.js', 'player_extras.js']) {
  fs.copyFileSync(`platform/tv/${f}`, `public/js/${f}`);
  console.log(`✓ 覆盖 public/js/${f}（TV 实现）`);
}

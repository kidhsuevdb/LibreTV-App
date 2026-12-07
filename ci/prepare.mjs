// 按变体准备前端：电视用静态样式 + 焦点层，手机保持原样。
// 用法：node ci/prepare.mjs <phone|tv>
import fs from 'node:fs';

const variant = process.argv[2];
if (!['phone', 'tv'].includes(variant)) {
  console.error('✗ 用法: node ci/prepare.mjs <phone|tv>');
  process.exit(1);
}
if (variant === 'phone') {
  console.log('✓ 手机变体：前端保持原样');
  process.exit(0);
}

const TAILWIND_LIB = '    <script src="libs/tailwindcss.min.js"></script>';
const STATIC_CSS = [
  '    <link rel="stylesheet" href="css/tw.css">',
  '    <link rel="stylesheet" href="css/tv-compat.css">'
].join('\n');

const TV_SCRIPTS = {
  'public/index.html': [
    '    <!-- TV：选源/换源引擎 + 遥控器焦点层（手机端不加载） -->',
    '    <script src="js/play_sources.js"></script>',
    '    <script src="js/tv_nav.js"></script>'
  ].join('\n'),
  'public/player.html': [
    '    <!-- TV：选源/换源引擎 + 遥控器焦点层（手机端不加载） -->',
    '    <script src="js/play_sources.js"></script>',
    '    <script src="js/player_failover.js"></script>',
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
  s = s.replace('</body>', scripts + '\n</body>');
  fs.writeFileSync(file, s);
  console.log(`✓ ${file} 已切换为静态样式 + TV 脚本`);
}

// 电视播放页的两个文件与手机实现不同，按变体覆盖（临时差异，3.1 收敛）
for (const f of ['player_dplayer_handler.js', 'player_extras.js']) {
  fs.copyFileSync(`platform/tv/${f}`, `public/js/${f}`);
  console.log(`✓ 覆盖 public/js/${f}（TV 实现）`);
}

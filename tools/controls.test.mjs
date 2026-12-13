// player_controls.js 单测：唯一计时器、4 秒、暂停不收、进度条尾部落点
// 运行：node tools/controls.test.mjs
import fs from 'node:fs';
import { JSDOM } from 'jsdom';
import vm from 'node:vm';

const CODE = fs.readFileSync(new URL('../public/js/player_controls.js', import.meta.url), 'utf8');
let pass = 0, fail = 0;
function ok(c, m) { if (c) { pass++; console.log('  ✓ ' + m); } else { fail++; console.log('  ✗ ' + m); } }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function setup(paused) {
  const dom = new JSDOM('<!doctype html><html><body><div id="p"><div class="dplayer-bar-wrap"></div></div></body></html>',
    { url: 'https://x/', runScripts: 'outside-only' });
  const w = dom.window;
  const container = w.document.getElementById('p');
  const wrap = container.querySelector('.dplayer-bar-wrap');
  wrap.getBoundingClientRect = () => ({ left: 0, width: 400, top: 0, height: 20, right: 400, bottom: 20 });
  let shown = false, hides = 0, seeks = [];
  const controller = {
    disableAutoHide: false,
    show() { shown = true; },
    hide() { shown = false; hides++; },
    isShow() { return shown; }
  };
  const video = { paused, currentTime: 0, duration: 600 };
  const dp = { container, controller, video, seek(t) { seeks.push(t); video.currentTime = t; } };
  w.__lvdp = dp;
  vm.runInContext(CODE, dom.getInternalVMContext(), { filename: 'player_controls.js' });
  return { w, dp, controller, video, wrap, seeks: () => seeks, hides: () => hides };
}

/* 1. show 后 4 秒收；DPlayer 自带计时器被关掉 */
{
  const s = setup(false);
  s.w.LVControls.show(s.dp);
  ok(s.controller.disableAutoHide === true, 'disableAutoHide 被打开');
  ok(s.controller.isShow() === true, 'show 立即生效');
  await sleep(3600);
  ok(s.hides() === 0, '3.6 秒时还不收（旧版 3.0/3.2 已收）');
  await sleep(700);
  ok(s.hides() === 1, '4 秒后收一次');
}

/* 2. 暂停时不自动收 */
{
  const s = setup(true);
  s.w.LVControls.show(s.dp);
  await sleep(4300);
  ok(s.hides() === 0 && s.controller.isShow() === true, '暂停时控件一直留着');
}

/* 3. show(dp,0) 不排计时器 */
{
  const s = setup(false);
  s.w.LVControls.show(s.dp, 0);
  await sleep(4300);
  ok(s.hides() === 0, 'ms=0 不自动收');
}

/* 4. 暂停事件只显示不收 */
{
  const s = setup(true);
  s.dp.video.paused = true;
  s.w.LVControls.show(s.dp, 0);
  await sleep(50);
  ok(s.controller.isShow(), '暂停后显示');
}

/* 5. 进度条点到 99%：落在 dur-1.5，不跳结尾 */
{
  const s = setup(false);
  s.w.LVControls.setupBar();
  s.wrap.dispatchEvent(new s.w.Event('touchstart', { bubbles: true, cancelable: true }));
  const e = new s.w.Event('touchend', { bubbles: true, cancelable: true });
  e.changedTouches = [{ clientX: 399.5 }];
  s.wrap.dispatchEvent(e);
  await sleep(20);
  const t = s.seeks()[s.seeks().length - 1];
  ok(t === 598.5, '点 99.9% 落到 598.5s（600-1.5）');
}

/* 6. 点中间：按比例 */
{
  const s = setup(false);
  s.w.LVControls.setupBar();
  s.wrap.dispatchEvent(new s.w.Event('touchstart', { bubbles: true, cancelable: true }));
  const e = new s.w.Event('touchend', { bubbles: true, cancelable: true });
  e.changedTouches = [{ clientX: 200 }];
  s.wrap.dispatchEvent(e);
  await sleep(20);
  ok(Math.abs(s.seeks()[s.seeks().length - 1] - 300) < 1, '点 50% 落到 300s');
}

console.log('\n' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);

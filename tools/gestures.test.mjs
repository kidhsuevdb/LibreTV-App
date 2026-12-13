// player_gestures.js 单测：单击/双击/左右长按/横滑映射（4.3.3）
// 运行：node tools/gestures.test.mjs
import fs from 'node:fs';
import { JSDOM } from 'jsdom';
import vm from 'node:vm';

const CODE = fs.readFileSync(new URL('../public/js/player_gestures.js', import.meta.url), 'utf8');
let pass = 0, fail = 0;
function ok(c, m) { if (c) { pass++; console.log('  ✓ ' + m); } else { fail++; console.log('  ✗ ' + m); } }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function setup() {
  const dom = new JSDOM('<!doctype html><html><body><div id="player"></div></body></html>', { url: 'https://x/', runScripts: 'outside-only' });
  const w = dom.window;
  const container = w.document.getElementById('player');
  const vw = 400, vh = 300;
  container.getBoundingClientRect = () => ({ left: 0, top: 0, width: vw, height: vh, right: vw, bottom: vh });

  const calls = { show: 0, hide: 0, toggle: 0 };
  const video = {
    paused: true, currentTime: 0, duration: 600, playbackRate: 1,
    play() { this.paused = false; }, pause() { this.paused = true; },
    addEventListener() {}, removeEventListener() {}
  };
  const controller = {
    isShow() { return true; },
    show() { calls.show++; },
    hide() { calls.hide++; }
  };
  const dp = {
    container, video, controller,
    seek(t) { video.currentTime = Math.max(0, Math.min(t, video.duration - 0.5)); },
    toggle() { if (video.paused) video.paused = false; else video.paused = true; }
  };
  w.__lvdp = dp;
  w.__TV_MODE = false;
  w.LVControls = {
    show() { calls.show++; }, hide() { calls.hide++; },
    toggle() { calls.toggle++; controller.isShow = () => true; },
    bind() {}, schedule() {}, clear() {}
  };
  const sandbox = w;
  vm.runInContext(CODE, dom.getInternalVMContext(), { filename: 'player_gestures.js' });

  function touch(type, x, y, target) {
    const e = new w.Event(type, { bubbles: true, cancelable: true });
    e.touches = type === 'touchend' ? [] : [{ clientX: x, clientY: y }];
    e.changedTouches = [{ clientX: x, clientY: y }];
    (target || container).dispatchEvent(e);
  }
  return { w, dp, calls, touch, container, vw, vh };
}

/* 1. 双击任意位置 = 暂停/继续 */
{
  const s = setup();
  await sleep(20);
  s.touch('touchstart', 200, 150); s.touch('touchend', 200, 150);
  await sleep(40);
  s.touch('touchstart', 200, 150); s.touch('touchend', 200, 150);
  await sleep(20);
  ok(s.dp.video.paused === false, '双击一次 → 从暂停变播放');
  s.touch('touchstart', 200, 150); s.touch('touchend', 200, 150);
  await sleep(40);
  s.touch('touchstart', 200, 150); s.touch('touchend', 200, 150);
  await sleep(20);
  ok(s.dp.video.paused === true, '再双击 → 回到暂停');
}

/* 2. 单击 = 控件开关（延迟 240ms 后触发，不暂停） */
{
  const s = setup();
  await sleep(20);
  s.touch('touchstart', 200, 150); s.touch('touchend', 200, 150);
  await sleep(330);
  ok(s.calls.toggle === 1, '单击触发一次控件切换');
  ok(s.dp.video.paused === true, '单击不改变播放状态');
}

/* 3. 长按左：暂停 + 每 250ms 退 10 秒，松手保持暂停 */
{
  const s = setup();
  await sleep(20);
  s.dp.video.paused = false;
  s.dp.video.currentTime = 100;
  s.touch('touchstart', 80, 150);
  await sleep(530);                 // 触发长按 + 一次 longStep
  ok(s.dp.video.paused === true, '长按左会暂停');
  ok(s.dp.video.currentTime <= 90, '长按左退了一段（≤90s）');
  const t1 = s.dp.video.currentTime;
  await sleep(280);
  ok(s.dp.video.currentTime < t1, '继续按住会继续退');
  s.touch('touchend', 80, 150);
  await sleep(20);
  ok(s.dp.video.paused === false, '松手后恢复到原来的播放状态');
}

/* 4. 长按右：3x，松手回原速 */
{
  const s = setup();
  await sleep(20);
  s.dp.video.paused = false;
  s.dp.video.playbackRate = 1.5;
  s.w.localStorage.setItem('lv_play_rate', '1.5');
  s.touch('touchstart', 320, 150);
  await sleep(530);
  ok(s.dp.video.playbackRate === 3, '长按右进入 3x');
  s.touch('touchend', 320, 150);
  await sleep(20);
  ok(s.dp.video.playbackRate === 1.5, '松手恢复到 1.5x');
}

/* 5. 横滑：600 秒片长，滑半屏 = +300 秒 */
{
  const s = setup();
  await sleep(20);
  s.dp.video.currentTime = 60;
  s.touch('touchstart', 100, 150);
  s.touch('touchmove', 300, 150);
  s.touch('touchend', 300, 150);
  await sleep(20);
  ok(Math.abs(s.dp.video.currentTime - 360) < 2, '半屏 = 一半片长（60→约 360）');
}

/* 6. 长片自适应：2 小时片长，半屏 = 15 分钟（30 分钟档的一半） */
{
  const s = setup();
  await sleep(20);
  s.dp.video.duration = 7200;
  s.dp.video.currentTime = 600;
  s.touch('touchstart', 100, 150);
  s.touch('touchmove', 300, 150);
  s.touch('touchend', 300, 150);
  await sleep(20);
  ok(Math.abs(s.dp.video.currentTime - 1500) < 5, '2 小时片半屏 = +15 分钟（30 分钟档）');
}

console.log('\n' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);

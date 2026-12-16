// 4.4.2 TV 专属详情页遥控焦点：继续看/模式切换/网页行都能按到。
// 运行：node tools/tv_detail.test.mjs
import fs from 'node:fs';
import { JSDOM } from 'jsdom';

const code = fs.readFileSync(new URL('../public/js/search_logic.js', import.meta.url), 'utf8');
let pass = 0;
let fail = 0;
const ok = (c, m) => (c ? (pass++, console.log('  ✓ ' + m)) : (fail++, console.log('  ✗ ' + m)));

function boot(html, mode) {
  const dom = new JSDOM('<!doctype html><body><div id="modal"><div id="modalContent">' + html + '</div></div>',
    { url: 'http://localhost/', runScripts: 'outside-only' });
  const w = dom.window;
  w.__TV_MODE = true;
  w.__lvDetailCtx = { mode };
  w.Element.prototype.getBoundingClientRect = () => ({ width: 100, height: 40, top: 0, left: 0, right: 100, bottom: 40 });
  w.__tvFocus = (el) => {
    w.document.querySelectorAll('.tv-focus').forEach((x) => x.classList.remove('tv-focus'));
    el.classList.add('tv-focus');
    el.focus();
  };
  w.eval(code);
  return w;
}
const label = (w) => (w.document.activeElement ? w.document.activeElement.textContent.trim() : '');
const both = `
  <div class="lv-tvd">
    <div class="lv-tvd-head"><div class="lv-mode-tabs">
      <button data-mode="src" class="active" type="button">源播放</button>
      <button data-mode="web" type="button">内嵌网页</button>
    </div></div>
    <div id="lvDetailSrcBody">
      <button id="lvResumeBtn" type="button">继续看 第7集</button>
      <div id="episodesGrid">
        <button class="episode-btn" type="button">第1集</button>
        <button class="episode-btn" type="button">第2集</button>
      </div>
    </div>
    <div id="lvDetailWebBody"><button class="lv-web-row" type="button">A站 打开</button></div>
  </div>`;

/* 双模式：初始落继续看；上到模式切换，右移可选内嵌网页，OK 后下到网页行 */
{
  const w = boot(both, 'src');
  const tabs = w.document.querySelectorAll('.lv-mode-tabs button');
  tabs.forEach((b) => {
    b.onclick = () => {
      w.__lvDetailCtx.mode = b.getAttribute('data-mode');
      tabs.forEach((x) => x.classList.toggle('active', x === b));
    };
  });
  let clicked = '';
  w.document.querySelector('.lv-web-row').onclick = () => { clicked = 'web'; };
  w.__tvDetailInit();
  ok(label(w) === '继续看 第7集', '有源时初始焦点落「继续看」');
  w.__tvDetailKey('UP');
  ok(label(w) === '源播放', '按上可到模式切换');
  w.__tvDetailKey('RIGHT');
  ok(label(w) === '内嵌网页', '左右可选中「内嵌网页」');
  w.__tvDetailKey('OK');
  w.__tvDetailKey('DOWN');
  ok(label(w) === 'A站 打开', '切到网页后可按到「打开」行');
  w.__tvDetailKey('OK');
  ok(clicked === 'web', '网页行 OK 能触发打开');
}

/* 仅源：模式只有源播放，继续看仍可用；按上能到模式，按右不丢焦点 */
{
  const w = boot(`
    <div class="lv-tvd"><div class="lv-tvd-head"><div class="lv-mode-tabs">
      <button data-mode="src" class="active" type="button">源播放</button>
    </div></div><div id="lvDetailSrcBody">
      <button id="lvResumeBtn" type="button">继续看 第3集</button>
      <div id="episodesGrid"><button class="episode-btn" type="button">第1集</button></div>
    </div><div id="lvDetailWebBody"></div></div>`, 'src');
  w.__tvDetailInit();
  ok(label(w) === '继续看 第3集', '仅源详情初始焦点落「继续看」');
  w.__tvDetailKey('UP');
  ok(label(w) === '源播放', '仅源详情按上可到模式条');
  w.__tvDetailKey('RIGHT');
  ok(label(w) === '源播放', '仅源详情按右不会跳出详情');
}

/* 仅网页：初始落网页行，按上能回模式；没有源按钮时不会卡住 */
{
  const w = boot(`
    <div class="lv-tvd"><div class="lv-tvd-head"><div class="lv-mode-tabs">
      <button data-mode="src" disabled type="button">源播放</button>
      <button data-mode="web" class="active" type="button">内嵌网页</button>
    </div></div><div id="lvDetailSrcBody"></div>
    <div id="lvDetailWebBody"><button class="lv-web-row" type="button">A站 打开</button></div></div>`, 'web');
  w.__tvDetailInit();
  ok(label(w) === 'A站 打开', '仅网页详情初始焦点落「打开」行');
  w.__tvDetailKey('UP');
  ok(label(w) === '内嵌网页', '仅网页详情按上可回模式条');
}

/* 4.4.3：季条纳入电视遥控显式焦点，左右可切到别的季 */
{
  const w = boot(`
    <div class="lv-tvd"><div class="lv-tvd-head">
      <div class="lv-dt-seasonbar"><span class="lv-dt-seasonlab">选季</span>
        <div class="lv-dt-seasons">
          <button class="lv-dt-season active" type="button">第1季 10集</button>
          <button class="lv-dt-season" type="button">第2季 10集</button>
        </div>
      </div>
      <div class="lv-mode-tabs"><button data-mode="src" class="active" type="button">源播放</button></div>
    </div><div id="lvDetailSrcBody"></div><div id="lvDetailWebBody"></div></div>`, 'src');
  w.__tvDetailInit();
  w.__tvDetailKey('UP');
  ok(label(w).indexOf('第2季') === 0, '模式条按上回到最后一个季');
  w.__tvDetailKey('LEFT');
  ok(label(w).indexOf('第1季') === 0, '季条按左切到上一季');
  w.__tvDetailKey('RIGHT');
  ok(label(w).indexOf('第2季') === 0, '季条按右切到下一季');
}

console.log(`\n${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);

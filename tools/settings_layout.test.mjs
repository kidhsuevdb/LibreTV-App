// settings_page.js 布局冒烟：4.3.2 拆卡后，关于 / 更新 / 诊断 / 实验特性各归各位
// 运行：node tools/settings_layout.test.mjs
import fs from 'node:fs';
import { JSDOM } from 'jsdom';

let pass = 0, fail = 0;
function ok(c, m) { if (c) { pass++; console.log('  ✓ ' + m); } else { fail++; console.log('  ✗ ' + m); } }

const dom = new JSDOM(`<!doctype html><html><body>
  <div id="page-settings">
    <div id="srcApiCard"></div><div id="srcWebCard"></div>
    <div id="lvCheckNotice" style="display:none"></div>
    <div id="lvSetDataCard"></div>
    <div id="lvSetAboutCard"></div>
    <div id="lvSetUpdCard" style="display:none"></div>
    <div id="lvSetDiagCard"></div>
    <div id="lvSetFlagsCard"></div>
    <div id="lvSetResetCard"></div>
  </div>
</body></html>`, { runScripts: 'outside-only', url: 'https://x/' });

const w = dom.window;
global.window = w;
global.document = w.document;
w.SITE_CONFIG = { version: '4.3.2' };
w.localStorage.setItem('lvFlags', JSON.stringify({}));
w.localStorage.setItem('lvPerfV1', '[]');
w.LVPerf = {
  summary: () => ({ n: 0, nTotal: 0, search: { n: 0, p50: 0, p95: 0 }, ttff: { n: 0, p50: 0, p95: 0 }, play: { ok: 0, fail: 0, abort: 0, rate: 0 }, detail: { n: 0, p50: 0 }, nav: { n: 0, p50: 0 }, stall: 0 }),
  dump: () => '[]', clear: () => {}
};
w.LVSrcHealth = { summary: () => ({ total: 0, down: 0, fastest: [], slowest: [], downs: [], ups: [], events: [] }) };
w.LVHealth = {
  maybe: () => ({ ver: '4.3.2', at: Date.now(), level: 'good', line: '运行良好 · 起播 2s', items: [] }),
  html: () => '<div class="lv-hc">ok</div>',
  clear: () => {}
};
w.showToast = () => {};
w.tauriConstants = null;
w.LVSrcUI = null;

for (const f of ['../public/js/settings_page.js']) {
  const code = fs.readFileSync(new URL(f, import.meta.url), 'utf8');
  w.eval(code);
}

w.LVSettingsPage.render();

const about = w.document.getElementById('lvSetAboutCard').innerHTML;
const diag = w.document.getElementById('lvSetDiagCard').innerHTML;
const flags = w.document.getElementById('lvSetFlagsCard').innerHTML;
const reset = w.document.getElementById('lvSetResetCard').innerHTML;
const upd = w.document.getElementById('lvSetUpdCard');

ok(/版本 4\.3\.2/.test(about), '关于卡显示版本 4.3.2');
ok(/检查更新/.test(about), '关于卡有检查更新');
ok(/运行状态/.test(about), '关于卡只留一行运行状态');
ok(!/性能诊断/.test(about), '关于卡不再出现「性能诊断」');
ok(!/首卡|成功率/.test(about), '关于卡不再塞诊断数字');
ok(upd && upd.style.display === 'none', '更新卡默认隐藏，独立存在');
ok(/高级诊断/.test(diag) && /展开/.test(diag), '诊断卡独立且默认折叠');
ok(/体检卡/.test(diag), '诊断展开区有体检卡');
ok(/实验特性/.test(flags), '实验特性独立成卡');
ok(!/实验特性/.test(about), '关于卡不再包含实验特性');
ok(!/重置所有数据/.test(about), '关于卡不再包含重置所有数据');
ok(/重置所有数据/.test(reset) && /id="lvSetReset"/.test(reset), '重置所有数据在单独的底部卡片');

/* 展开后应出现四个数位（无样本时显示暂无） */
w.document.getElementById('lvDiagToggle').click();
const diag2 = w.document.getElementById('lvSetDiagCard').innerHTML;
ok(/lv-diag-grid/.test(diag2) || /还没有样本/.test(diag2), '展开后是数字区或空态说明');
ok(/收起/.test(diag2), '按钮变成收起');

/* 体检撤销：恢复体检前的 selectedAPIs / known / 时间戳 */
{
  const code = fs.readFileSync(new URL('../public/js/check_all.js', import.meta.url), 'utf8');
  w.eval(code);
  w.localStorage.setItem('selectedAPIs', JSON.stringify(['a', 'b']));
  w.localStorage.setItem('lvCheckUndoV1', JSON.stringify({
    at: Date.now(), sel: ['a'], known: ['a'], testedAt: 123
  }));
  w.LVCheckAll.undo();
  ok(w.localStorage.getItem('selectedAPIs') === JSON.stringify(['a']), '撤销恢复体检前的启用集合');
  ok(w.localStorage.getItem('lvSrcTestedAtV1') === '123', '撤销恢复上次体检时间');
}

console.log('\n' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);

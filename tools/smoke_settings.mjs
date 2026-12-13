// 设置页集成冒烟：按 index.html 的顺序加载设置页相关脚本，真实渲染一次
// 运行：node tools/smoke_settings.mjs
import fs from 'node:fs';
import { JSDOM } from 'jsdom';

let pass = 0, fail = 0;
function ok(c, m) { if (c) { pass++; console.log('  ✓ ' + m); } else { fail++; console.log('  ✗ ' + m); } }

const html = `<!doctype html><html><body>
<div id="page-settings" class="page-content">
  <div class="lv-set-body">
    <button id="lvCheckAll">体检</button>
    <div class="lv-set-sub" id="lvCheckCost"></div>
    <div id="lvCheckNotice" style="display:none"></div>
    <div id="srcApiCard" class="lv-src-card"></div>
    <div id="srcWebCard" class="lv-src-card"></div>
    <div id="fsDirBlock"><div class="lv-set-seg" id="fsDirChoices">
      <button type="button" data-fsdir="auto" class="fsdir-btn">自动</button>
      <button type="button" data-fsdir="landscape" class="fsdir-btn">始终横屏</button>
      <button type="button" data-fsdir="portrait" class="fsdir-btn">始终竖屏</button>
    </div></div>
    <div id="lvSetDataCard" class="lv-set-card"></div>
    <div id="lvSetAboutCard" class="lv-set-card"></div>
    <div id="lvSetUpdCard" class="lv-set-card" style="display:none"></div>
    <div class="lv-set-h" id="lvRunHead" style="display:none">运行状态</div>
    <div id="lvSetDiagCard" class="lv-set-card"></div>
    <div id="lvSetFlagsCard" class="lv-set-card"></div>
  </div>
</div></body></html>`;

const dom = new JSDOM(html, { url: 'https://x/', runScripts: 'outside-only' });
const w = dom.window;
global.window = w;
global.document = w.document;

w.showToast = function () {};
w.tauriConstants = null;
w.__TV_MODE = false;
w.localStorage.setItem('selectedAPIs', JSON.stringify(['zy360', 'mdzy', 'baidu']));
w.localStorage.setItem('lvFlags', JSON.stringify({}));

const files = [
  'config.js', 'flags.js', 'perf_probe.js', 'funnel.js', 'source_pool.js', 'src_state.js',
  'app_globals.js', 'ui.js', 'deadclick.js', 'api_management.js', 'web_sites.js',
  'src_health.js', 'health_card.js', 'settings_page.js', 'check_all.js', 'health3.js'
];
const errors = [];
w.addEventListener('error', function (e) { errors.push(String(e.message || e)); });
for (const f of files) {
  try { w.eval(fs.readFileSync('public/js/' + f, 'utf8')); }
  catch (e) { errors.push(f + ': ' + e.message); }
}

ok(errors.length === 0, '全部脚本加载无异常' + (errors.length ? '：' + errors.join(' | ') : ''));

try { w.LVSettingsPage.render(); } catch (e) { errors.push('render: ' + e.message); }
ok(!errors.some(e => e.indexOf('render:') === 0), '设置页 render 不抛错');
await new Promise(r => setTimeout(r, 30));

const about = w.document.getElementById('lvSetAboutCard').textContent;
const diag = w.document.getElementById('lvSetDiagCard').textContent;
const flags = w.document.querySelectorAll('#lvFlagList [data-flag]');

ok(about.indexOf('LibreTV') >= 0, '关于卡已渲染');
ok(about.indexOf('运行状态') >= 0, 'settingsIA 默认关：关于卡保留运行状态一行');
ok(diag.indexOf('高级诊断') >= 0, 'settingsIA 默认关：诊断卡标题为高级诊断');
ok(diag.indexOf('—') < 0, '诊断区没有「—」占位');
ok(diag.indexOf('暂无样本') >= 0, '无样本显示「暂无样本」');
ok(flags.length === 12, '实验特性 12 项（电视专属 1 项不显示）');
ok(w.document.getElementById('lvCheckCost').textContent.indexOf('本次将探测') === 0, '体检按钮旁显示流量代价');

const fsBtns = w.document.querySelectorAll('#fsDirChoices [data-fsdir]');
ok(fsBtns.length === 3 && typeof fsBtns[0].onclick === 'function', '全屏方向按钮已绑定（A2 死控件）');

// settingsIA 打开后合并
w.LVFlags.set('settingsIA', true);
try { w.LVSettingsPage.render(); } catch (e) { errors.push('render2: ' + e.message); }
const about2 = w.document.getElementById('lvSetAboutCard').textContent;
const diag2 = w.document.getElementById('lvSetDiagCard').textContent;
ok(about2.indexOf('运行状态') < 0, 'settingsIA 开：关于卡不再重复运行状态');
ok(diag2.indexOf('运行状态') >= 0, 'settingsIA 开：诊断卡改为运行状态');
ok(w.document.getElementById('lvRunHead').style.display === 'block', 'settingsIA 开：出现运行状态小标题');

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);

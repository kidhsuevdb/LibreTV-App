// 电视端手机扫码输入的冒烟测试：真实 tv_phone.js + qrcode.js，Tauri 命令用桩。
// 运行：node tools/tv_phone.test.mjs
import fs from 'node:fs';
import { JSDOM } from 'jsdom';

const qrSrc = fs.readFileSync(new URL('../public/js/qrcode.js', import.meta.url), 'utf8');
const phoneSrc = fs.readFileSync(new URL('../public/js/tv_phone.js', import.meta.url), 'utf8');

let pass = 0;
let fail = 0;
function ok(cond, msg) {
  if (cond) {
    pass++;
    console.log('  ✓ ' + msg);
  } else {
    fail++;
    console.log('  ✗ ' + msg);
  }
}

const dom = new JSDOM(
  '<!doctype html><div id="page-home" class="page-content"></div>' +
    '<div id="page-search" class="page-content hidden"><div id="searchArea">' +
    '<div class="max-w-2xl"><div id="searchBar"><input id="searchInput"><button id="searchSubmitBtn">搜索</button></div>' +
    '<div id="recentSearches"></div></div></div><div id="resultsArea"></div></div>' +
    '<div id="bottomNav"><button class="nav-item" data-page="search">搜索</button></div>',
  { url: 'http://tauri.localhost/index.html', runScripts: 'outside-only' }
);
const { window } = dom;
const { document } = window;

const searched = [];
let pending = null;
window.__TV_MODE = true;
window.__TAURI_INTERNALS__ = {
  invoke(cmd) {
    if (cmd === 'phone_input_info') {
      return Promise.resolve({ url: 'http://192.168.2.7:39201/', ip: '192.168.2.7', port: 39201 });
    }
    if (cmd === 'phone_input_take') {
      const q = pending;
      pending = null;
      return Promise.resolve(q);
    }
    return Promise.reject(new Error('unknown ' + cmd));
  }
};
window.search = function () { searched.push(document.getElementById('searchInput').value); };
window.showToast = function () {};
window.navigateToTab = function (id) {
  document.querySelectorAll('.page-content').forEach((p) => p.classList.add('hidden'));
  const target = document.getElementById('page-' + id);
  if (target) target.classList.remove('hidden');
};

window.eval(qrSrc);
window.eval(phoneSrc);

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
await wait(80);

ok(!!document.getElementById('phoneSearchCard'), '搜索页插入手机输入卡片');
ok(document.getElementById('phoneSearchCard').style.display === 'flex', '拿到局域网地址后卡片显示');
ok(!!document.querySelector('#phoneSearchQr svg'), '二维码 SVG 已生成');
ok((document.getElementById('phoneSearchStatus').textContent || '').includes('192.168.2.7:39201'), '卡片显示可用地址');

pending = '三体';
await wait(750);
ok(document.getElementById('searchInput').value === '三体', '手机查询写入电视搜索框');
ok(searched[0] === '三体', '写入后触发电视搜索');
ok(!document.getElementById('page-search').classList.contains('hidden'), '手机查询后停留在搜索页');

document.getElementById('page-search').classList.add('hidden');
document.getElementById('page-home').classList.remove('hidden');
pending = '流浪地球';
await wait(950);
ok(!document.getElementById('page-search').classList.contains('hidden'), '在其他页面收到手机查询时切到搜索页');
ok(searched[1] === '流浪地球', '切页后仍会把手机查询交给搜索');

window.close();
console.log(`\n${fail ? '✗' : '✓'} tv_phone 测试：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);

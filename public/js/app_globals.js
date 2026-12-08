// 全局变量
// 3.1：13 个实测可播源（2026-12-09 全量搜索 + 首片测速），按测速从高到低
const DEFAULT_SELECTED_APIS = [
    'huya', 'lzizy', 'iqiyi', 'zy360', 'ffzy', 'jyzy', 'subo',
    'mdzy', 'hongniu', 'wujin', 'hhzy', 'guangsu', 'baidu'
];
const SOURCE_REV = '2026-12-09';
let selectedAPIs = JSON.parse(localStorage.getItem('selectedAPIs') || 'null') || DEFAULT_SELECTED_APIS.slice();
// 2.1 一次性迁移：旧的默认源（天涯/小猫咪/暴风/如意/电影天堂）已失效或不支持搜索
try {
    if (localStorage.getItem('phoneSourceMigrated') !== '1') {
        selectedAPIs = DEFAULT_SELECTED_APIS.slice();
        localStorage.setItem('phoneSourceMigrated', '1');
        localStorage.setItem('selectedAPIs', JSON.stringify(selectedAPIs));
    }
} catch (e) {}
// 3.1 源池升级：只补齐没有的源，不删用户自己勾选的，避免每次启动覆盖
try {
    if (localStorage.getItem('lvSrcRev') !== SOURCE_REV) {
        const sel = Array.isArray(selectedAPIs) ? selectedAPIs.slice() : [];
        DEFAULT_SELECTED_APIS.forEach(function (id) {
            if (sel.indexOf(id) < 0) sel.push(id);
        });
        selectedAPIs = sel;
        localStorage.setItem('lvSrcRev', SOURCE_REV);
        localStorage.setItem('selectedAPIs', JSON.stringify(selectedAPIs));
    }
} catch (e) {}
let customAPIs = JSON.parse(localStorage.getItem('customAPIs') || '[]'); // 存储自定义API列表

// 添加当前播放的集数索引
let currentEpisodeIndex = 0;
// 添加当前视频的所有集数
let currentEpisodes = [];
// 添加当前视频的标题
let currentVideoTitle = '';
// 全局变量用于倒序状态
let episodesReversed = false;

// Note: window.currentDetailContext was removed as per previous comments in the original app.js
// If any other global variables are identified as needed during further refactoring, they can be added here.

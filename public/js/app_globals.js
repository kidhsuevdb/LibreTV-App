// 全局变量
const DEFAULT_SELECTED_APIS = ['ffzy', 'zy360', 'baidu', 'hongniu', 'lzizy', 'hhzy'];
let selectedAPIs = JSON.parse(localStorage.getItem('selectedAPIs') || 'null') || DEFAULT_SELECTED_APIS.slice();
// 2.1 一次性迁移：旧的默认源（天涯/小猫咪/暴风/如意/电影天堂）已失效或不支持搜索
try {
    if (localStorage.getItem('phoneSourceMigrated') !== '1') {
        selectedAPIs = DEFAULT_SELECTED_APIS.slice();
        localStorage.setItem('phoneSourceMigrated', '1');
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

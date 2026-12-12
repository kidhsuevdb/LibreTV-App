// 全局变量
// 4.0.1：源只在 source_pool.js 一处定义（默认 8 个实测可用源），
// 这里只负责把已保存的选中态读出来，不再做「补源」迁移，避免出现两份同名源。
var selectedAPIs = (function () {
    try {
        var a = JSON.parse(localStorage.getItem('selectedAPIs') || 'null');
        if (Array.isArray(a) && a.length) return a;
    } catch (e) {}
    return (window.LVSourcePool && LVSourcePool.defaultSelected) ? LVSourcePool.defaultSelected() : [];
})();
var customAPIs = JSON.parse(localStorage.getItem('customAPIs') || '[]'); // 存储自定义API列表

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

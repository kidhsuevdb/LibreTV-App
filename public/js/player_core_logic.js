// Player Core Logic & Initialization

// Assumes all global variables from player_vars.js are accessible
// Assumes UI helper functions from player_ui_helpers.js are accessible
// Assumes utility functions from player_utils.js are accessible
// Assumes DPlayer handler initPlayer from player_dplayer_handler.js is accessible
// Assumes isPasswordVerified from password.js is accessible

document.addEventListener('DOMContentLoaded', function() {
    var __lvLocal = new URLSearchParams(window.location.search).get('local') === '1';
    if (!__lvLocal && !isPasswordVerified()) {
        const loadingElement = document.getElementById('loading');
        if (loadingElement) loadingElement.style.display = 'none';
        return;
    }
    initializePageContent();
});

document.addEventListener('passwordVerified', () => {
    const loadingElement = document.getElementById('loading');
    if (loadingElement) loadingElement.style.display = 'block'; // Or 'flex' if that's the intended display type
    initializePageContent();
});

function initializePageContent() {
    const urlParams = new URLSearchParams(window.location.search);
    if (urlParams.get('local') === '1' && window.LVLocal) {
        initializeLocalPage(urlParams);
        return;
    }
    let videoUrl = urlParams.get('url');
    const title = urlParams.get('title');
    const sourceCode = urlParams.get('source_code');
    let index = parseInt(urlParams.get('index') || '0');
    const episodesListParam = urlParams.get('episodes'); // Renamed to avoid conflict
    // const savedPosition = parseInt(urlParams.get('position') || '0'); // This is handled inside initPlayer

    if (videoUrl && videoUrl.includes('player.html')) {
        try {
            const nestedUrlParams = new URLSearchParams(videoUrl.split('?')[1]);
            const nestedVideoUrl = nestedUrlParams.get('url');
            if (nestedVideoUrl) {
                videoUrl = nestedVideoUrl;
                const currentUrl = new URL(window.location.href);
                ['position', 'index', 'title'].forEach(pKey => {
                    const nestedVal = nestedUrlParams.get(pKey);
                    if (!urlParams.has(pKey) && nestedVal) currentUrl.searchParams.set(pKey, nestedVal);
                });
                window.history.replaceState({}, '', currentUrl);
            } else { 
                if(typeof showError === 'function') showError('历史记录链接无效，请返回首页重新访问'); 
            }
        } catch (e) { console.error('解析嵌套URL出错:', e); }
    }
    
    currentVideoUrl = videoUrl || ''; // From player_vars.js
    currentVideoTitle = title || localStorage.getItem('currentVideoTitle') || '未知视频';
    currentEpisodeIndex = index;
    
    autoplayEnabled = localStorage.getItem('autoplayEnabled') !== 'false';
    const autoplayToggleElement = document.getElementById('autoplayToggle');
    if (autoplayToggleElement) autoplayToggleElement.checked = autoplayEnabled;
    
    adFilteringEnabled = localStorage.getItem(PLAYER_CONFIG.adFilteringStorage) !== 'false';
    
    if (autoplayToggleElement) {
        autoplayToggleElement.addEventListener('change', function(e) {
            autoplayEnabled = e.target.checked;
            localStorage.setItem('autoplayEnabled', autoplayEnabled);
        });
    }
    
    try {
        currentEpisodes = episodesListParam ? JSON.parse(decodeURIComponent(episodesListParam)) : JSON.parse(localStorage.getItem('currentEpisodes') || '[]');
        if (index < 0 || (currentEpisodes.length > 0 && index >= currentEpisodes.length)) {
            index = (index >= currentEpisodes.length && currentEpisodes.length > 0) ? currentEpisodes.length - 1 : 0;
            const newUrl = new URL(window.location.href);
            newUrl.searchParams.set('index', index);
            window.history.replaceState({}, '', newUrl);
        }
        currentEpisodeIndex = index;
        episodesReversed = localStorage.getItem('episodesReversed') === 'true';
    } catch (e) {
        console.error('获取集数信息失败:', e);
        currentEpisodes = []; currentEpisodeIndex = 0; episodesReversed = false;
    }

    document.title = currentVideoTitle + ' - LibreTV播放器';
    const videoTitleElement = document.getElementById('videoTitle');
    if (videoTitleElement) videoTitleElement.textContent = currentVideoTitle;

    if (videoUrl) {
        if(typeof initPlayer === 'function') initPlayer(videoUrl, sourceCode);
    } else {
        if(typeof showError === 'function') showError('无效的视频链接');
    }

    finishPlayerInit();
}

/* 初始化完成后共用的收尾：按钮状态、快捷键、进度保存 */
function finishPlayerInit() {
    if(typeof updateEpisodeInfo === 'function') updateEpisodeInfo();
    if(typeof renderEpisodes === 'function') renderEpisodes();
    if(typeof updateButtonStates === 'function') updateButtonStates();
    if(typeof updateOrderButton === 'function') updateOrderButton();

    setTimeout(() => { if(typeof setupProgressBarPreciseClicks === 'function') setupProgressBarPreciseClicks(); }, 1000);
    document.addEventListener('keydown', handleKeyboardShortcuts);
    window.addEventListener('beforeunload', saveCurrentProgress);

    document.addEventListener('visibilitychange', function() {
        if (document.visibilityState === 'hidden') {
            if(typeof saveCurrentProgress === 'function') saveCurrentProgress();
        }
    });

    const waitForVideo = setInterval(() => {
        if (dp && dp.video) {
            dp.video.addEventListener('pause', () => {if(typeof saveCurrentProgress === 'function') saveCurrentProgress()});
            let lastSave = 0;
            dp.video.addEventListener('timeupdate', function() {
                const now = Date.now();
                if (now - lastSave > 5000) {
                    if(typeof saveCurrentProgress === 'function') saveCurrentProgress();
                    lastSave = now;
                }
            });
            clearInterval(waitForVideo);
        }
    }, 200);
}

/* ============================================================
 * 4.1.0 单文档换源：不重建文档，只重建播放器。
 * 顺序是契约：先落盘旧键 → 再换 currentVideoUrl → 最后 initPlayer。
 * 漏了第一步，旧源的进度会写进新源的键（比原来的 bug 更隐蔽）。
 * ============================================================ */
function lvSwitchToSource(url, idx, pos, sourceName, sourceId, eps) {
    try {
        if (!url) return false;
        if (typeof saveCurrentProgress === 'function' && dp && dp.video) saveCurrentProgress();
        var i = parseInt(idx, 10);
        if (!isFinite(i) || i < 0) i = 0;
        if (eps && eps.length) {
            currentEpisodes = eps.slice();
            try { localStorage.setItem('currentEpisodes', JSON.stringify(currentEpisodes)); } catch (e) {}
            if (i >= currentEpisodes.length) i = currentEpisodes.length - 1;
        }
        currentVideoUrl = url;
        currentEpisodeIndex = i;
        videoHasEnded = false;
        if (progressSaveInterval) { clearInterval(progressSaveInterval); progressSaveInterval = null; }

        var u = new URL(window.location.href);
        u.searchParams.set('url', url);
        u.searchParams.set('index', String(i));
        if (sourceName) u.searchParams.set('source', sourceName);
        if (sourceId) {
            u.searchParams.set('source_id', sourceId);
            u.searchParams.set('source_code', sourceId);
        }
        var p = Math.floor(Number(pos) || 0);
        if (p > 0) u.searchParams.set('position', String(p)); else u.searchParams.delete('position');
        u.searchParams.set('auto', '0');
        u.searchParams.set('picked', '1');
        try { window.history.replaceState({}, '', u); } catch (e) {}

        try { if (currentHls && currentHls.destroy) currentHls.destroy(); } catch (e) {}
        currentHls = null;
        try { if (dp && dp.destroy) dp.destroy(); } catch (e) {}
        dp = null;
        try { window.__lvdp = null; } catch (e) {}

        var loading = document.getElementById('loading');
        if (loading) { loading.style.display = 'flex'; loading.innerHTML = '<div class="loading-spinner"></div>'; }
        var errBox = document.getElementById('error');
        if (errBox) errBox.style.display = 'none';

        if (typeof initPlayer === 'function') initPlayer(url, sourceId || '');
        if (typeof updateEpisodeInfo === 'function') updateEpisodeInfo();
        if (typeof renderEpisodes === 'function') renderEpisodes();
        try {
            document.dispatchEvent(new CustomEvent('lv:source-changed', {
                detail: { id: sourceId || '', name: sourceName || '' }
            }));
        } catch (e) {}
        return true;
    } catch (e) {
        console.error('[switch] 原地换源失败，回退整页重载', e);
        return false;
    }
}
window.lvSwitchToSource = lvSwitchToSource;

/* 本地播放：download id → 本机 HTTP 地址；集数只列已下载的，不换源、不测速 */
function initializeLocalPage(urlParams) {
    const id = urlParams.get('id') || '';
    let index = parseInt(urlParams.get('index') || '0', 10);
    if (!isFinite(index) || index < 0) index = 0;

    window.LVLocal.resolve(id).then(function (item) {
        window.__LV_LOCAL_ITEM = item;
        window.LV_EP_LABELS = item.episodes.map(function (e) { return e.label || ''; });
        window.LV_EP_ACTUAL = item.episodes.map(function (e) { return e.episodeIndex; });
        if (!item.episodes.length) throw new Error('没有可播放的本地集数');
        var wantEp = parseInt(urlParams.get('ep') || '', 10);
        if (isFinite(wantEp)) {
            for (var ei = 0; ei < item.episodes.length; ei++) {
                if (item.episodes[ei].episodeIndex === wantEp) { index = ei; break; }
            }
        }
        if (index >= item.episodes.length) index = item.episodes.length - 1;

        currentVideoTitle = item.title;
        currentEpisodes = item.episodes.map(function (e) { return e.url; });
        currentEpisodeIndex = index;
        currentVideoUrl = currentEpisodes[index];
        window.__LV_LOCAL_CUR = item.episodes[index];
        window.__lvPlayPic = item.cover || window.__lvPlayPic || '';

        autoplayEnabled = localStorage.getItem('autoplayEnabled') !== 'false';
        const autoplayToggleElement = document.getElementById('autoplayToggle');
        if (autoplayToggleElement) autoplayToggleElement.checked = autoplayEnabled;
        adFilteringEnabled = false;

        document.title = currentVideoTitle + ' - LibreTV播放器';
        const videoTitleElement = document.getElementById('videoTitle');
        if (videoTitleElement) videoTitleElement.textContent = currentVideoTitle;

        if (typeof initPlayer === 'function') initPlayer(currentVideoUrl, '');
        finishPlayerInit();
    }).catch(function (e) {
        const loading = document.getElementById('loading');
        if (loading) loading.style.display = 'none';
        if (typeof showError === 'function') showError('本地文件打不开：' + (e && e.message ? e.message : e));
    });
}

function playEpisode(index) {
    // Assumes currentEpisodes, dp, videoHasEnded, progressSaveInterval, currentVideoUrl, currentEpisodeIndex are global
    // Assumes saveCurrentProgress, showError, showToast, initPlayer, updateEpisodeInfo, updateButtonStates, renderEpisodes, saveToHistory are global or imported
    if (index < 0 || index >= currentEpisodes.length) {
        console.error(`无效的剧集索引: ${index}, 当前剧集数量: ${currentEpisodes.length}`);
        if(typeof showToast === 'function') showToast(`无效的剧集索引: ${index + 1}，当前剧集总数: ${currentEpisodes.length}`);
        return;
    }
    if (dp && dp.video && !dp.video.paused && !videoHasEnded) saveCurrentProgress();
    if (progressSaveInterval) { clearInterval(progressSaveInterval); progressSaveInterval = null; }
    
    document.getElementById('error').style.display = 'none';
    const loadingContainer = document.getElementById('loading');
    if (loadingContainer) {
        loadingContainer.style.display = 'flex';
        loadingContainer.innerHTML = `<div class="loading-spinner"></div>`; // Only spinner
    }
    
    const urlToPlay = currentEpisodes[index]; // Renamed to avoid conflict
    currentVideoUrl = urlToPlay; currentEpisodeIndex = index; videoHasEnded = false;
    if (window.LV_EP_ACTUAL && window.LV_EP_ACTUAL[index] !== undefined) {
        window.__LV_LOCAL_CUR = Object.assign({}, window.__LV_LOCAL_CUR || {}, {
            episodeIndex: window.LV_EP_ACTUAL[index],
            label: (window.LV_EP_LABELS && window.LV_EP_LABELS[index]) || ''
        });
    }
    
    const currentUrlParams = new URL(window.location.href);
    const sourceName = currentUrlParams.searchParams.get('source') || ''; 
    const currentSourceCode = currentUrlParams.searchParams.get('source_code') || ''; 
    
    const newUrl = new URL(window.location.href);
    newUrl.searchParams.set('index', index); newUrl.searchParams.set('url', urlToPlay);
    /* 换集不是续播：把上一集的 position 清掉，否则新集会跳到旧位置 */
    newUrl.searchParams.delete('position');
    if (sourceName) newUrl.searchParams.set('source', sourceName);
    if (currentSourceCode) newUrl.searchParams.set('source_code', currentSourceCode);
    const referrerParam = currentUrlParams.searchParams.get('referrer'); 
    if (referrerParam) newUrl.searchParams.set('referrer', referrerParam);
    window.history.replaceState({}, '', newUrl);

    if (dp && typeof dp.destroy === 'function') { dp.destroy(); dp = null; }
    if (currentHls && typeof currentHls.destroy === 'function') { currentHls.destroy(); currentHls = null; }
    
    if(typeof initPlayer === 'function') initPlayer(urlToPlay, currentSourceCode);
    
    if(typeof updateEpisodeInfo === 'function') updateEpisodeInfo();
    if(typeof updateButtonStates === 'function') updateButtonStates();
    if(typeof renderEpisodes === 'function') renderEpisodes();
    userClickedPosition = null; // from player_vars.js
    setTimeout(() => { if(typeof saveToHistory === 'function') saveToHistory(); }, 3000);
}

function playPreviousEpisode() {
    // Assumes currentEpisodeIndex is global
    // Assumes playEpisode is global or imported
    if (currentEpisodeIndex > 0) playEpisode(currentEpisodeIndex - 1);
}

function playNextEpisode() {
    // Assumes currentEpisodeIndex, currentEpisodes are global
    // Assumes playEpisode is global or imported
    if (currentEpisodeIndex < currentEpisodes.length - 1) playEpisode(currentEpisodeIndex + 1);
}

function copyLinks() {
    /* 4.4.3：复制“当前正在看的这一集”，不是播放页首次打开时的那个 URL。
       之前换集后地址栏参数不变，复制出来仍是第一集，所以改用播放器里已更新的
       currentVideoUrl；它还没就绪时才退回当前集数组/地址栏参数。 */
    let linkUrl = '';
    try { linkUrl = currentVideoUrl || ''; } catch (e0) {}
    if (!linkUrl) {
        try {
            if (typeof currentEpisodes !== 'undefined' && currentEpisodes && currentEpisodes[currentEpisodeIndex]) {
                linkUrl = currentEpisodes[currentEpisodeIndex];
            }
        } catch (e1) {}
    }
    if (!linkUrl) {
        try { linkUrl = new URLSearchParams(window.location.search).get('url') || ''; } catch (e2) {}
    }
    if (linkUrl !== '') {
        navigator.clipboard.writeText(linkUrl)
            .then(() => { if(typeof showToast === 'function') showToast('当前集链接已复制', 'success'); })
            .catch(err => { if(typeof showToast === 'function') showToast('复制失败，请检查浏览器权限', 'error'); });
    } else if (typeof showToast === 'function') {
        showToast('当前集链接还没准备好，请稍后再试', 'info');
    }
}

function toggleEpisodeOrder() {
    // Assumes episodesReversed is global
    // Assumes renderEpisodes, updateOrderButton are global or imported
    episodesReversed = !episodesReversed;
    localStorage.setItem('episodesReversed', episodesReversed);
    if(typeof renderEpisodes === 'function') renderEpisodes();
    if(typeof updateOrderButton === 'function') updateOrderButton();
}

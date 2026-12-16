// 更新播放视频函数，修改为在新标签页中打开播放页面，并保存到历史记录
function playVideo(url, vod_name, sourceCode, episodeIndex = 0, pic, opts) {
    opts = opts || {};
    // 密码保护校验
    if (window.isPasswordProtected && window.isPasswordVerified) { // Assuming these are globally available
        if (window.isPasswordProtected() && !window.isPasswordVerified()) {
            if (typeof showPasswordModal === 'function') showPasswordModal(); else console.error("showPasswordModal not defined");
            return;
        }
    }
    if (!url) {
        if (typeof showToast === 'function') showToast('无效的视频链接', 'error'); else console.warn('showToast not defined');
        return;
    }
    
    let sourceName = opts.sourceName || '';
    const modalTitleEl = document.getElementById('modalTitle'); // Corrected from modalTitle
    if (!sourceName && modalTitleEl) {
        const sourceSpan = modalTitleEl.querySelector('span.text-gray-400');
        if (sourceSpan) {
            const sourceText = sourceSpan.textContent;
            const match = sourceText.match(/\(([^)]+)\)/);
            if (match && match[1]) {
                sourceName = match[1].trim();
            }
        }
    }
    
    // currentVideoTitle, currentEpisodeIndex, currentEpisodes, episodesReversed from app_globals.js
    const currentVideoTitleForStorage = vod_name || currentVideoTitle;
    localStorage.setItem('currentVideoTitle', currentVideoTitleForStorage);
    localStorage.setItem('currentEpisodeIndex', episodeIndex);
    const episodes = Array.isArray(opts.episodes) ? opts.episodes : currentEpisodes;
    localStorage.setItem('currentEpisodes', JSON.stringify(episodes || [])); // Store the global currentEpisodes
    localStorage.setItem('episodesReversed', episodesReversed);
    const playPosition = Math.max(0, Number(opts.position) || 0);

    const modal = document.getElementById('modal');
    if (modal) {
        modal.classList.add('hidden'); 
        try { if (window.__tvDetailClear) window.__tvDetailClear(); } catch (e) {}
        console.log('[AppPlayVideo] Detail modal hidden.');
    } else {
        console.warn('[AppPlayVideo] Detail modal element not found to hide.');
    }
    
    const videoTitleForHistory = vod_name || currentVideoTitle;
    /* 封面随片走：详情/搜索/首页把海报传进来，历史里才留得住图 */
    const cover = pic || window.__lvPlayPic || '';
    if (cover && window.LVCover) window.LVCover.remember(videoTitleForHistory, cover);
    const playerUrl = `player.html?url=${encodeURIComponent(url)}&title=${encodeURIComponent(videoTitleForHistory)}&index=${episodeIndex}&source=${encodeURIComponent(sourceName)}&source_code=${encodeURIComponent(sourceCode)}` + (playPosition > 0 ? `&position=${playPosition}` : '') + (cover ? `&pic=${encodeURIComponent(cover)}` : '');
    /* 3.4.2：点集数这一刻就把「直链 + 播放页地址」一起写进记录。
       以前只写裸地址，全靠播放页 3 秒后的那一次补全；那次没落地，
       记录就永远残着，首页续看只能退化成搜索。 */
    const videoInfo = {
        title: videoTitleForHistory,
        sourceName: sourceName,
        sourceCode: sourceCode,
        cover: cover,
        directVideoUrl: url,
        playerUrl: playerUrl,
        episodeIndex: episodeIndex,
        episodes: episodes && episodes.length > 0 ? [...episodes] : []
    };

    // addToViewingHistory is assumed to be global or in another module (e.g., history.js)
    if (typeof addToViewingHistory === 'function') {
        addToViewingHistory(videoInfo);
    } else if (window.LVHist) {
        window.LVHist.push(videoInfo);
    }

    /* 4.3.0-TV：记住这次点开的片名，回到列表时把焦点还给它 */
    try { sessionStorage.setItem('lvReturnTitle', String(videoTitleForHistory || '')); } catch (eR) {}
    try { if (window.LVPerf) LVPerf.click({ id: sourceCode, title: videoTitleForHistory, source: sourceName }); } catch (e) {}
    /* 4.4.1-TV：记住这一层，全屏里 BACK 回到列表时把选集浮层原样恢复 */
    if (window.__TV_MODE) {
        try {
            sessionStorage.setItem('lvTvReturn', JSON.stringify({
                id: window.__lvTvDetailId || '',
                title: videoTitleForHistory,
                code: sourceCode || '',
                index: episodeIndex || 0
            }));
        } catch (eR) {}
    }
    showVideoPlayer(playerUrl);
}

// 弹出播放器页面 (修改为标准页面导航)
function showVideoPlayer(url) {
    console.log('[AppNavigation] Navigating to player URL:', url);
    // 3.1：首次进播放页先测速选最优源；换集/换源时 URL 自带 auto=0，不会重复测
    try {
        if (typeof url === 'string' && url.indexOf('player.html') === 0 && url.indexOf('title=') > 0 &&
            url.indexOf('auto=') < 0 && url.indexOf('manual=') < 0) {
            url += (url.indexOf('?') > 0 ? '&' : '?') + 'auto=1';
        }
    } catch (e) {}
    /* 4.4.1-TV：进播放页先黑屏、直接全屏；页面层不再出现 */
    try {
        if (window.__TV_MODE && typeof url === 'string' && url.indexOf('player.html') === 0 && url.indexOf('tvfs=') < 0) {
            url += (url.indexOf('?') > 0 ? '&' : '?') + 'tvfs=1';
        }
    } catch (e2) {}
    window.location.href = url;
}

// 关闭播放器页面 (此函数不再由 player.js 中的 goBack 调用)
// Kept for potential other uses or if legacy calls exist.
function closeVideoPlayer() {
    console.log('[AppNavigation] closeVideoPlayer called. With full page navigation for player, this function might be obsolete or behave differently.');
    const resultsArea = document.getElementById('resultsArea');
    if (resultsArea && resultsArea.classList.contains('hidden')) {
        resultsArea.classList.remove('hidden');
        console.log('[AppNavigation] Made resultsArea visible upon returning to index.html (if closeVideoPlayer is somehow still called).');
    }

    // resetSearchArea from app_event_listeners.js
    if (typeof resetSearchArea === 'function') {
        console.log('[AppNavigation] Calling resetSearchArea if closeVideoPlayer is still triggered.');
        resetSearchArea();
    }
}

// 播放上一集
function playPreviousEpisode(sourceCode) {
    // currentEpisodeIndex, currentEpisodes, currentVideoTitle from app_globals.js
    if (currentEpisodeIndex > 0) {
        const prevIndex = currentEpisodeIndex - 1;
        const prevUrl = currentEpisodes[prevIndex];
        playVideo(prevUrl, currentVideoTitle, sourceCode, prevIndex);
    }
}

// 播放下一集
function playNextEpisode(sourceCode) {
    // currentEpisodeIndex, currentEpisodes, currentVideoTitle from app_globals.js
    if (currentEpisodeIndex < currentEpisodes.length - 1) {
        const nextIndex = currentEpisodeIndex + 1;
        const nextUrl = currentEpisodes[nextIndex];
        playVideo(nextUrl, currentVideoTitle, sourceCode, nextIndex);
    }
}

// 处理播放器加载错误
function handlePlayerError() {
    // hideLoading and showToast are assumed to be global or in ui.js
    if (typeof hideLoading === 'function') hideLoading(); else console.log("Loading complete (error).");
    if (typeof showToast === 'function') showToast('视频播放加载失败，请尝试其他视频源', 'error'); else console.error('Player load error.');
}

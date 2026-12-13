// Player Utility Functions

/* 续看封面：首页/搜索渲染时会把「片名 → 封面」写进 lvCoverIndex，这里只读查找。
   播放页是独立文档，拿不到 LVCover，所以直接读 localStorage。 */
function lvCoverFor(title) {
    try {
        const idx = JSON.parse(localStorage.getItem('lvCoverIndex') || '{}') || {};
        const key = String(title || '').replace(/[\s\p{P}\p{S}]/gu, '').toLowerCase();
        return key ? idx[key] || '' : '';
    } catch (e) {
        return '';
    }
}

function handleKeyboardShortcuts(e) {
    // Assumes currentEpisodeIndex, currentEpisodes are global (player_vars.js)
    // Assumes playPreviousEpisode, playNextEpisode, showShortcutHint are global or imported
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;
    if (e.altKey && e.key === 'ArrowLeft' && currentEpisodeIndex > 0) {
        playPreviousEpisode(); showShortcutHint('上一集', 'left'); e.preventDefault();
    }
    if (e.altKey && e.key === 'ArrowRight' && currentEpisodeIndex < currentEpisodes.length - 1) {
        playNextEpisode(); showShortcutHint('下一集', 'right'); e.preventDefault();
    }
}

/* 规范化的播放页地址：只保留「怎么找回这一集」，进度单独存在记录里 */
function lvPlayerUrl() {
    try {
        var q = new URLSearchParams(window.location.search);
        if (q.get('local') === '1') {
            /* 本地片：只记 id + 集号，换手机/改路径后还能重新解析 */
            q.set('title', currentVideoTitle);
            q.set('index', String(currentEpisodeIndex));
            try {
                if (window.LV_EP_ACTUAL && window.LV_EP_ACTUAL[currentEpisodeIndex] !== undefined) {
                    q.set('ep', String(window.LV_EP_ACTUAL[currentEpisodeIndex]));
                }
            } catch (e) {}
            q.delete('url');
            q.delete('position');
            q.delete('picked');
            q.set('auto', '0');
            return 'player.html?' + q.toString();
        }
        q.set('url', currentVideoUrl);
        q.set('title', currentVideoTitle);
        q.set('index', String(currentEpisodeIndex));
        q.delete('position');
        q.delete('picked');
        q.set('auto', '0');
        return 'player.html?' + q.toString();
    } catch (e) {
        return '';
    }
}

/* 本地播放只列已下载的集，集号可能不连续；有标签就用标签 */
function lvEpisodeLabel(i) {
    try {
        if (window.LV_EP_LABELS && window.LV_EP_LABELS[i]) return window.LV_EP_LABELS[i];
    } catch (e) {}
    return '第' + ((Number(i) || 0) + 1) + '集';
}

/* 3.4.2：不再要求「必须有剧集列表」才写——以前这一条让整条链路直接 return，
   记录永远停在首页建的那条裸地址上，续看只能退回搜索。 */
function saveToHistory() {
    if (!currentVideoUrl || !currentVideoTitle) return;
    var qs = new URLSearchParams(window.location.search);
    var rec = {
        title: currentVideoTitle,
        sourceName: qs.get('source') || '',
        sourceCode: qs.get('source_code') || '',
        cover: qs.get('pic') || window.__lvPlayPic || lvCoverFor(currentVideoTitle) || '',
        directVideoUrl: currentVideoUrl,
        playerUrl: lvPlayerUrl(),
        episodeIndex: currentEpisodeIndex,
        playbackPosition: dp && dp.video ? dp.video.currentTime : 0,
        duration: dp && dp.video ? dp.video.duration : 0,
        episodes: currentEpisodes && currentEpisodes.length ? currentEpisodes : []
    };
    if (window.LVHist) window.LVHist.push(rec);
}

function startProgressSaveInterval() {
    // Assumes progressSaveInterval is global (player_vars.js)
    // Assumes saveCurrentProgress is global or imported
    if (progressSaveInterval) clearInterval(progressSaveInterval);
    progressSaveInterval = setInterval(saveCurrentProgress, 30000);
}

/* 播放进度键的唯一实现：写、读、清三处都必须走这里。
   键 = videoProgress_ + encodeURIComponent(URL)，手机 / 电视 / 网页版共用同一条规则。
   3.4.2 之前的 bug：写用编码后的 URL、读用原始 URL，兜底续播永不命中。 */
function lvProgressKey(url) {
    url = String(url || '');
    if (!url) return '';
    return 'videoProgress_' + encodeURIComponent(url);
}

var lvLastSavedPos = -1;
function saveCurrentProgress() {
    // Assumes dp, currentVideoTitle, currentEpisodeIndex, currentVideoUrl are global
    if (!dp || !dp.video) return;
    const currentTime = dp.video.currentTime;
    const duration = dp.video.duration;
    if (!duration || currentTime < 1) return;

    const progressKey = lvProgressKey(currentVideoUrl);
    if (!progressKey) return;
    const progressData = { position: currentTime, duration: duration, timestamp: Date.now() };
    try {
        localStorage.setItem(progressKey, JSON.stringify(progressData));
    } catch (e) { console.error('保存播放进度失败', e); }

    /* 记录层：每 10 秒或有明显变化才写，避免电视上每 5 秒序列化一次大数据 */
    if (!window.LVHist || !currentVideoUrl || !currentVideoTitle) return;
    if (lvLastSavedPos >= 0 && Math.abs(currentTime - lvLastSavedPos) < 10) return;
    lvLastSavedPos = currentTime;
    window.LVHist.push({
        title: currentVideoTitle,
        sourceName: new URLSearchParams(window.location.search).get('source') || '',
        sourceCode: new URLSearchParams(window.location.search).get('source_code') || '',
        cover: new URLSearchParams(window.location.search).get('pic') || window.__lvPlayPic || lvCoverFor(currentVideoTitle) || '',
        directVideoUrl: currentVideoUrl,
        playerUrl: lvPlayerUrl(),
        episodeIndex: currentEpisodeIndex,
        playbackPosition: currentTime,
        duration: duration,
        episodes: currentEpisodes && currentEpisodes.length ? currentEpisodes : []
    });
}

function clearVideoProgress() {
    const progressKey = lvProgressKey(currentVideoUrl);
    lvLastSavedPos = -1; /* 下一次 tick 立即重写记录层，别等 30 秒后才对齐 */
    if (!progressKey) return;
    try {
        localStorage.removeItem(progressKey);
        console.log('已清除播放进度记录');
    } catch (e) { console.error('清除播放进度记录失败', e); }
}

function setupLongPressSpeedControl() {
    // Assumes dp, showShortcutHint are global or imported
    if (!dp || !dp.video) return;
    const playerElement = document.getElementById('player');
    let longPressTimer = null;
    let originalPlaybackRate = 1.0;
    let isLongPress = false;

    function showSpeedHint(speed) { showShortcutHint(`${speed}倍速`, 'right'); }

    playerElement.oncontextmenu =  () => {
        const isMobile = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent);
        if (isMobile) {
            const dplayerMenu = document.querySelector(".dplayer-menu");
            const dplayerMask = document.querySelector(".dplayer-mask");
            if (dplayerMenu) dplayerMenu.style.display = "none";
            if (dplayerMask) dplayerMask.style.display = "none";
            return false;
        }
        return true;
    };
    
    var pressStartX = 0, pressStartY = 0;
    playerElement.addEventListener('touchstart', function(e) {
        if (dp.video.paused) return;
        try {
          if (e.touches && e.touches[0]) { pressStartX = e.touches[0].clientX; pressStartY = e.touches[0].clientY; }
        } catch (_) {}
        originalPlaybackRate = dp.video.playbackRate;
        longPressTimer = setTimeout(() => {
            if (dp.video.paused) { clearTimeout(longPressTimer); longPressTimer = null; return; }
            dp.video.playbackRate = 3.0; isLongPress = true; showSpeedHint(3.0);
            e.preventDefault();
        }, 500);
    }, { passive: false });
    
    playerElement.addEventListener('touchend', function(e) {
        if (longPressTimer) { clearTimeout(longPressTimer); longPressTimer = null; }
        if (isLongPress) {
            dp.video.playbackRate = originalPlaybackRate; isLongPress = false; showSpeedHint(originalPlaybackRate);
            e.preventDefault();
        }
    });
    
    playerElement.addEventListener('touchcancel', function() {
        if (longPressTimer) { clearTimeout(longPressTimer); longPressTimer = null; }
        if (isLongPress) { dp.video.playbackRate = originalPlaybackRate; isLongPress = false; }
    });
    
    playerElement.addEventListener('touchmove', function(e) {
        if (isLongPress) { e.preventDefault(); return; }
        /* 手指一动就算滑动手势，别再触发 3 倍速：否则横滑快进时会突然变 3x */
        if (longPressTimer && e.touches && e.touches[0]) {
          var dx = Math.abs(e.touches[0].clientX - pressStartX);
          var dy = Math.abs(e.touches[0].clientY - pressStartY);
          if (dx > 10 || dy > 10) { clearTimeout(longPressTimer); longPressTimer = null; }
        }
    }, { passive: false });
    
    dp.video.addEventListener('pause', function() {
        if (isLongPress) { dp.video.playbackRate = originalPlaybackRate; isLongPress = false; }
        if (longPressTimer) { clearTimeout(longPressTimer); longPressTimer = null; }
    });
}

let controlsLocked = false; // This might need to be in player_vars.js if other modules need it
function toggleControlsLock() {
    const container = document.getElementById('playerContainer');
    controlsLocked = !controlsLocked;
    container.classList.toggle('controls-locked', controlsLocked);

    // Desktop lock icon
    const desktopIcon = document.getElementById('lockIcon');
    if (desktopIcon) {
        desktopIcon.innerHTML = controlsLocked
            ? '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z"></path>' // Locked Icon
            : '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 11V7a3 3 0 00-6 0v4m-3 4h12v6H6v-6z"></path>'; // Unlocked Icon
    }

    // Mobile bottom navigation lock icon and text
    const mobileIcon = document.getElementById('mobileLockIcon');
    const mobileText = document.getElementById('mobileLockText');
    const mobileButton = document.getElementById('mobileLockToggle');

    if (mobileIcon) {
        mobileIcon.innerHTML = controlsLocked
            ? '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z"></path>' // Locked Icon
            : '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 11V7a3 3 0 00-6 0v4m-3 4h12v6H6v-6z"></path>'; // Unlocked Icon
    }
    if (mobileText) {
        mobileText.textContent = controlsLocked ? '解锁' : '锁定';
    }
    if (mobileButton) {
        if (controlsLocked) {
            mobileButton.classList.add('active');
        } else {
            mobileButton.classList.remove('active');
        }
    }
}

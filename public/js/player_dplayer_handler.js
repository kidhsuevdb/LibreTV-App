// DPlayer Handler Logic

// Assumes dp, currentHls, adFilteringEnabled, autoplayEnabled, currentVideoUrl, 
// currentVideoTitle, currentEpisodeIndex, currentEpisodes,
// isUserSeeking, videoHasEnded, userClickedPosition are global (from player_vars.js)
// Assumes showError, showPositionRestoreHint, setupProgressBarPreciseClicks, saveToHistory, 
// startProgressSaveInterval, setupLongPressSpeedControl, playNextEpisode are global or imported.

/* ===== 分享页 → 真 m3u8（采集站把带 sign 的地址藏在 /share/、/play/ 网页里） ===== */
function lvInvoke() {
    try { if (window.__TAURI_INTERNALS__ && window.__TAURI_INTERNALS__.invoke) return window.__TAURI_INTERNALS__.invoke; } catch (e) {}
    try { if (window.__TAURI__ && window.__TAURI__.core && window.__TAURI__.core.invoke) return window.__TAURI__.core.invoke; } catch (e) {}
    return null;
}
function lvHttpText(url, ms) {
    ms = ms || 6000;
    var inv = lvInvoke();
    if (inv) {
        return inv('make_http_request', { options: { url: url, method: 'GET', timeout_secs: Math.max(3, Math.round(ms / 1000)) } })
            .then(function (r) { return (r && r.status < 400 && typeof r.body === 'string') ? r.body : ''; })
            .catch(function () { return ''; });
    }
    var ctl = new AbortController();
    var t = setTimeout(function () { ctl.abort(); }, ms);
    return fetch(url, { signal: ctl.signal, cache: 'no-store' }).then(function (r) {
        clearTimeout(t);
        return r.ok ? r.text() : '';
    }).catch(function () { clearTimeout(t); return ''; });
}
function lvExtractM3u8(html, pageUrl) {
    var txt = String(html || '').replace(/\\\//g, '/').replace(/&amp;/g, '&');
    var cands = [], m;
    var re1 = /(?:url|main|src|source|file|play_url|video|m3u8)\s*[:=]\s*["']([^"']{5,600}?\.m3u8[^"']*)["']/gi;
    while ((m = re1.exec(txt))) cands.push(m[1]);
    if (!cands.length) {
        var re2 = /(?:https?:)?\/\/[^"'\s<>\\]+?\.m3u8[^"'\s<>\\]*/gi;
        while ((m = re2.exec(txt))) cands.push(m[0]);
    }
    for (var i = 0; i < cands.length; i++) {
        var u = String(cands[i]).trim();
        if (!u || /^data:/i.test(u)) continue;
        if (u.indexOf('//') === 0) u = 'https:' + u;
        try { u = new URL(u, pageUrl).href; } catch (e) {}
        if (/\.m3u8(\?|$)/i.test(u)) return u;
    }
    return '';
}
var __lvResCache = {};
function lvResolveMedia(url) {
    url = String(url || '');
    if (!url) return Promise.resolve('');
    if (/\.m3u8(\?|$)/i.test(url)) return Promise.resolve(url);
    var hit = __lvResCache[url];
    if (hit && Date.now() - hit.at < 5 * 60 * 1000) return Promise.resolve(hit.u);
    return lvHttpText(url, 6000).then(function (txt) {
        if (!txt) return url;
        if (/^\s*#EXTM3U/i.test(txt)) return url;
        var real = lvExtractM3u8(txt, url);
        if (!real && /\/play\/[^\/?#]+\/?$/i.test(url)) {
            real = url.replace(/[?#].*$/, '').replace(/\/+$/, '') + '/index.m3u8';
        }
        if (real) { __lvResCache[url] = { at: Date.now(), u: real }; return real; }
        return url;
    }).catch(function () { return url; });
}

function initPlayer(videoUrl, sourceCode, lvResolved) {
    if (!videoUrl) return;
    var __lvLocal = new URLSearchParams(location.search).get('local') === '1';
    if (!__lvLocal && !lvResolved && !/\.m3u8(\?|$)/i.test(videoUrl)) {
        const loadingBox = document.getElementById('loading');
        if (loadingBox) {
            loadingBox.style.display = 'flex';
            loadingBox.innerHTML = '<div class="loading-spinner"></div>';
        }
        lvResolveMedia(videoUrl).then(function (real) {
            initPlayer(real || videoUrl, sourceCode, true);
        }).catch(function () {
            initPlayer(videoUrl, sourceCode, true);
        });
        return;
    }

    let dplayerErrorTimeout = null;
    let hlsPlaybackStarted = false; 
    let errorDisplayedGlobal = false;

    hlsPlaybackStarted = false; errorDisplayedGlobal = false;
    document.getElementById('error').style.display = 'none';
    const loadingDivInit = document.getElementById('loading');
    if(loadingDivInit) {
        loadingDivInit.style.display = 'flex';
        // Ensure only spinner is shown initially
        loadingDivInit.innerHTML = `<div class="loading-spinner"></div>`; 
    }

    /* 3.5.0 缓冲与重试口径：
       - 采集站普遍是 6–10s 的片，20s 缓冲只装得下 2 片，掉一次速就吃穿；45s = 4–7 片。
       - maxMaxBufferLength 120：短剧/回看时不至于无限涨内存。
       - 重试 2 次 ×20s：卡死检测 5 秒会提示换源，别在一个坏片上磕 40 秒。
       - abrEwmaDefaultEstimate 抬到 1.5Mbps：单码率源用不上，多码率源起播不至于从最低档爬。 */
    /* 4.3.0：按基线把长尾卡死砍掉。P50 不变，P95/19s 这种由 manifest 拖出来的异常会先报错，
       交给 autoboot 换源。flag=timeout 关掉即回旧 20s。 */
    var lvTightTimeout = true;
    try {
        var lvF = JSON.parse(localStorage.getItem('lvFlags') || '{}') || {};
        lvTightTimeout = lvF.timeout !== false;
    } catch (eT) {}
    const hlsConfig = {
        debug: false,
        loader: adFilteringEnabled ? CustomHlsJsLoader : LvHlsLoader,
        enableWorker: true, lowLatencyMode: false, backBufferLength: 45,
        maxBufferLength: 45, maxMaxBufferLength: 120, maxBufferSize: 64 * 1000 * 1000,
        maxBufferHole: 0.5, fragLoadingMaxRetry: 2, fragLoadingMaxRetryTimeout: 20000,
        fragLoadingTimeOut: lvTightTimeout ? 12000 : 20000,
        manifestLoadingTimeOut: lvTightTimeout ? 8000 : 20000,
        fragLoadingRetryDelay: 800, manifestLoadingMaxRetry: 3, manifestLoadingRetryDelay: 1000,
        levelLoadingMaxRetry: 4, levelLoadingRetryDelay: 1000, startLevel: -1,
        abrEwmaDefaultEstimate: 1500000, abrBandWidthFactor: 0.95, abrBandWidthUpFactor: 0.7,
        abrMaxWithRealBitrate: true, stretchShortVideoTrack: true, appendErrorMaxRetry: 5,
        liveSyncDurationCount: 3, liveDurationInfinity: false
    };
    
    dp = new DPlayer({
        container: document.getElementById('player'),
        autoplay: true, theme: '#00ccff', preload: 'auto', loop: false, lang: 'zh-cn', 
        hotkey: true, mutex: true, volume: 1, screenshot: true, 
        preventClickToggle: false, airplay: true, chromecast: true,
        contextmenu: [
            { text: '关于 LibreTV', link: 'https://github.com/LibreSpark/LibreTV' },
            { text: '问题反馈', click: () => window.open('https://github.com/LibreSpark/LibreTV/issues', '_blank') }
        ],
        video: {
            url: videoUrl,
            type: /\.m3u8(\?|$)/i.test(videoUrl) ? 'hls' : 'normal',
            pic: 'image/nomedia.png',
            customType: {
                hls: function(videoElement, playerInstance) { // Corrected parameters for DPlayer customType
                    if (currentHls && currentHls.destroy) { 
                        try { currentHls.destroy(); } catch (e) { console.warn('销毁旧HLS实例出错:', e); }
                    }
                    const hls = new Hls(hlsConfig); 
                    currentHls = hls;
                    let errorCount = 0;
                    let bufferAppendErrorCount = 0;
                    
                    videoElement.addEventListener('playing', function() {
                        hlsPlaybackStarted = true; 
                        errorDisplayedGlobal = false;
                        try { if (watchdogTimer) clearTimeout(watchdogTimer); } catch (e) {}
                        document.getElementById('loading').style.display = 'none';
                        document.getElementById('error').style.display = 'none';
                        if (dplayerErrorTimeout) { clearTimeout(dplayerErrorTimeout); dplayerErrorTimeout = null; }
                        /* 4.1.0 埋点：首帧到达 = TTFF 结束 */
                        try { if (window.LVPerf) { LVPerf.stallEnd(); LVPerf.mark('dec'); LVPerf.finish(''); } } catch (e) {}
                    });
                    videoElement.addEventListener('waiting', function() {
                        try { if (window.LVPerf) LVPerf.stallStart(); } catch (e) {}
                    });
                    videoElement.addEventListener('timeupdate', function() { 
                        if (videoElement.currentTime > 1) {
                            document.getElementById('error').style.display = 'none';
                        } 
                    });

                    hls.loadSource(videoElement.src); // Use videoElement.src
                    hls.attachMedia(videoElement);
                    
                    const sourceElementForAirplay = document.createElement('source'); 
                    sourceElementForAirplay.src = videoUrl; 
                    videoElement.appendChild(sourceElementForAirplay); 
                    videoElement.disableRemotePlayback = false;
                    
                    hls.on(Hls.Events.MANIFEST_PARSED, function() { 
                        try { if (window.LVPerf) LVPerf.mark('man'); } catch (e) {}
                        if (autoplayEnabled) {
                           videoElement.play().catch(e => console.warn('自动播放被阻止:', e));
                        }
                    });
                    
                    let netRetry = 0;
                    let mediaRetry = 0;
                    let dead = false;
                    function failPlayback(reason, code) {
                        if (dead) return;
                        dead = true;
                        hlsPlaybackStarted = false;
                        try { if (currentHls) { currentHls.destroy(); currentHls = null; } } catch (e) {}
                        try { const l = document.getElementById('loading'); if (l) l.style.display = 'none'; } catch (e) {}
                        try {
                            if (typeof showError === 'function') {
                                showError(__lvLocal
                                    ? ('本地文件播放失败（' + reason + '），文件可能被移动或删除了')
                                    : ('这个源播不了（' + reason + (code ? ' ' + code : '') + '），请点“换源”换一个'));
                            }
                        } catch (e) {}
                    }

                    hls.on(Hls.Events.ERROR, function(event, data) {
                        if (!data) return;
                        console.log('HLS事件:', event, '数据:', data);
                        const httpCode = data.response && (data.response.code || data.response.status);
                        if (!data.fatal) {
                            if (data.details === 'bufferAppendError') {
                                bufferAppendErrorCount++;
                                if (bufferAppendErrorCount >= 3 && !hlsPlaybackStarted) {
                                    try { hls.recoverMediaError(); } catch (e) {}
                                }
                            }
                            return;
                        }
                        if (hlsPlaybackStarted) return;
                        console.warn('致命HLS错误:', data.type, data.details, httpCode || '');
                        // 4xx/5xx 是永久错误，重试没有意义
                        if (typeof httpCode === 'number' && httpCode >= 400) {
                            failPlayback('源返回', httpCode);
                            return;
                        }
                        if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
                            mediaRetry++;
                            if (mediaRetry === 1) { try { hls.recoverMediaError(); return; } catch (e) {} }
                            if (mediaRetry === 2) { try { hls.swapAudioCodec(); hls.recoverMediaError(); return; } catch (e) {} }
                            failPlayback('解码失败');
                            return;
                        }
                        // 网络类：800/1600/3200ms 退避，3 次后判死，绝不无限 startLoad
                        netRetry++;
                        if (netRetry <= 3) {
                            setTimeout(function () {
                                if (dead) return;
                                try { hls.startLoad(); } catch (e) {}
                            }, 800 * Math.pow(2, netRetry - 1));
                            return;
                        }
                        failPlayback('网络错误', '已重试3次');
                    });
                    hls.on(Hls.Events.FRAG_LOADED, (ev, data) => {
                        document.getElementById('loading').style.display = 'none';
                        try { if (window.LVPerf) LVPerf.frag(data); } catch (e) {}
                    });
                    hls.on(Hls.Events.LEVEL_LOADED, () => { document.getElementById('loading').style.display = 'none'; });
                }
            } // Explicitly no comma after customType if it's the last property of video
        } // Explicitly no comma after video if it's the last property of DPlayer options
    });

    window.__lvdp = dp;

    // 首帧看门狗：12 秒仍无可播迹象，直接报错，避免一直转圈
    var watchdogTimer = setTimeout(function () {
        watchdogTimer = null;
        if (hlsPlaybackStarted) return;
        var v = dp && dp.video;
        if (v && (v.readyState >= 2 || v.currentTime > 0.3)) return;
        try { if (currentHls) { currentHls.destroy(); currentHls = null; } } catch (e) {}
        try { const l = document.getElementById('loading'); if (l) l.style.display = 'none'; } catch (e) {}
        try {
            if (typeof showError === 'function') showError(__lvLocal
                ? '本地文件 12 秒没有画面，文件可能损坏了'
                : '这个源 12 秒没有画面，请点“换源”换一个');
        } catch (e) {}
    }, 12000);

    dp.on('loadedmetadata', function() {
        hlsPlaybackStarted = true; errorDisplayedGlobal = false;
        if (dplayerErrorTimeout) { clearTimeout(dplayerErrorTimeout); dplayerErrorTimeout = null; }
        document.getElementById('loading').style.display = 'none';
        document.getElementById('error').style.display = 'none';
        videoHasEnded = false;

        const urlParams = new URLSearchParams(window.location.search);
        const savedPosition = parseInt(urlParams.get('position') || '0');
        if (savedPosition > 10 && dp && dp.video && dp.video.duration > 0 && savedPosition < dp.video.duration - 2) {
            dp.seek(savedPosition); 
            if(typeof showPositionRestoreHint === 'function') showPositionRestoreHint(savedPosition);
        } else {
            try {
                const progressKey = lvProgressKey(currentVideoUrl);
                const progressStr = progressKey ? localStorage.getItem(progressKey) : null;
                if (progressStr && dp && dp.video && dp.video.duration > 0) {
                    const progress = JSON.parse(progressStr);
                    if (progress && typeof progress.position === 'number' && progress.position > 10 && progress.position < dp.video.duration - 2) {
                        dp.seek(progress.position); 
                        if(typeof showPositionRestoreHint === 'function') showPositionRestoreHint(progress.position);
                    }
                }
            } catch (e) { /* ignore */ }
        }
        
        // Enhanced autoplay logic
        if (autoplayEnabled && dp && dp.video && dp.video.paused) {
            console.log('[PlayerJS] loadedmetadata: Attempting dp.play() due to autoplayEnabled.');
            dp.play().catch(e => {
                console.warn("Autoplay attempt on loadedmetadata failed. This might be due to browser policy requiring user interaction.", e);
                // Optionally, you could show a "Click to play" button if autoplay is blocked.
            });
        }

        if(typeof setupProgressBarPreciseClicks === 'function') setupProgressBarPreciseClicks();
        setTimeout(saveToHistory, 3000);
        startProgressSaveInterval();
    });

    dp.on('error', function() { /* ... DPlayer error handling ... */ });
    setupLongPressSpeedControl();
    dp.on('seeking', function() { /* ... seeking logic ... */ });
    dp.on('seeked', function() { /* ... seeked logic ... */ });
    dp.on('ended', function() { /* ... ended logic ... */ });
    dp.on('timeupdate', function() { if (dp.video && dp.duration > 0 && isUserSeeking && dp.video.currentTime > dp.video.duration * 0.95) videoHasEnded = false; });
    // 双击只做“暂停/播放”，并保证控制栏处于显示态；只在创建播放器时绑一次，避免多次叠加
    dp.video.addEventListener('dblclick', function(e) {
        e.preventDefault();
        try { dp.toggle(); } catch (_) {}
        try { dp.controller.show(); } catch (_) {}
    });

    // Function to add custom video view mode settings
    function addCustomVideoViewSettings(playerInstance) {
        if (!playerInstance || !playerInstance.template || !playerInstance.template.settingBox) {
            console.warn('DPlayer instance or template not ready for custom settings.');
            return;
        }

        const originPanel = playerInstance.template.settingBox.querySelector('.dplayer-setting-origin-panel');
        if (!originPanel) {
            console.warn('DPlayer setting origin panel not found.');
            return;
        }

        const videoElement = playerInstance.video;
        let currentVideoMode = localStorage.getItem('dplayer-video-mode') || 'contain';
        let currentVideoOffsetY = localStorage.getItem('dplayer-video-offset-y') || '0%';
        let isInOffsetSubmenu = false; // State to track if offset submenu is active

        const applyVideoStyles = () => {
            videoElement.style.objectFit = currentVideoMode;
            videoElement.style.objectPosition = (currentVideoMode === 'cover') ? `50% calc(50% + ${currentVideoOffsetY})` : '50% 50%';
            videoElement.style.width = '100%';
            videoElement.style.height = '100%';
        };

        const videoModeSettingItems = [];
        const videoOffsetYSettingItems = [];
        let backButtonFromOffsetMenu;

        const createSettingItem = (label, actionOrMode, type, value = null) => {
            const item = document.createElement('div');
            item.classList.add('dplayer-setting-item');
            
            const labelSpan = document.createElement('span');
            labelSpan.classList.add('dplayer-label');
            labelSpan.textContent = label;
            item.appendChild(labelSpan);

            const toggleDiv = document.createElement('div');
            toggleDiv.classList.add('dplayer-toggle');
            item.appendChild(toggleDiv);

            switch (type) {
                case 'mode':
                    item.classList.add(`dplayer-setting-video-mode-${actionOrMode}`);
                    item.addEventListener('click', () => {
                        currentVideoMode = actionOrMode;
                        localStorage.setItem('dplayer-video-mode', currentVideoMode);
                        if (currentVideoMode !== 'cover') {
                            currentVideoOffsetY = '0%'; // Reset offset if not cover
                            localStorage.setItem('dplayer-video-offset-y', currentVideoOffsetY);
                        }
                        applyVideoStyles();
                        updateActiveStates();
                        if (playerInstance.setting && typeof playerInstance.setting.hide === 'function') {
                            playerInstance.setting.hide();
                        }
                    });
                    break;
                case 'mode-with-submenu': // For "画面裁剪"
                    item.classList.add(`dplayer-setting-video-mode-${actionOrMode}`);
                    item.addEventListener('click', () => {
                        currentVideoMode = actionOrMode; // Set mode to cover
                        localStorage.setItem('dplayer-video-mode', currentVideoMode);
                        applyVideoStyles(); // Apply style immediately
                        isInOffsetSubmenu = true;
                        updateActiveStates(); // This will now show submenu items
                    });
                    break;
                case 'offset':
                    item.classList.add('dplayer-setting-video-offset-y');
                    item.dataset.offsetValue = value;
                    item.addEventListener('click', () => {
                        currentVideoOffsetY = value;
                        localStorage.setItem('dplayer-video-offset-y', currentVideoOffsetY);
                        applyVideoStyles();
                        updateActiveStates();
                        // No hiding of panel, allow multiple offset selections
                    });
                    break;
                case 'back':
                    item.classList.add('dplayer-setting-back-button');
                    item.addEventListener('click', () => {
                        isInOffsetSubmenu = false;
                        updateActiveStates();
                    });
                    // No toggle for back button, but keep div for layout consistency
                    toggleDiv.style.display = 'none'; 
                    // Add an arrow or "Back" text to labelSpan for clarity if needed
                    labelSpan.innerHTML = `← ${label}`;
                    break;
            }
            return item;
        };
        
        // Create main mode items
        const mainModeOptions = [
            { label: playerInstance.tran('默认模式') || '默认模式', mode: 'contain', type: 'mode' },
            { label: playerInstance.tran('画面裁剪') || '画面裁剪', mode: 'cover', type: 'mode-with-submenu' },
            { label: playerInstance.tran('画面拉伸') || '画面拉伸', mode: 'fill', type: 'mode' }
        ];

        mainModeOptions.forEach(opt => {
            const newItem = createSettingItem(opt.label, opt.mode, opt.type);
            originPanel.appendChild(newItem);
            videoModeSettingItems.push(newItem);
        });

        // Create Back button for offset submenu (initially hidden)
        backButtonFromOffsetMenu = createSettingItem(playerInstance.tran('返回') || '返回', null, 'back');
        backButtonFromOffsetMenu.style.display = 'none';
        originPanel.appendChild(backButtonFromOffsetMenu);

        // Create Vertical Offset Label (initially hidden, part of submenu)
        const offsetYLabel = createSettingItem(playerInstance.tran('垂直偏移') || '垂直偏移', null, 'offset-label');
        offsetYLabel.style.display = 'none';
        // For label, we don't want click events or toggle
        offsetYLabel.classList.add('dplayer-setting-offset-label'); // For specific styling
        offsetYLabel.querySelector('.dplayer-toggle').style.display = 'none';
        offsetYLabel.replaceWith(offsetYLabel.cloneNode(true)); // Break event listener
        originPanel.appendChild(offsetYLabel);
        videoOffsetYSettingItems.push(offsetYLabel);


        const offsets = [
            { label: '+50%', value: '50%' }, { label: '+40%', value: '40%' },
            { label: '+30%', value: '30%' }, { label: '+20%', value: '20%' },
            { label: '+10%', value: '10%' }, { label: '0%', value: '0%' },
            { label: '-10%', value: '-10%' }, { label: '-20%', value: '-20%' },
            { label: '-30%', value: '-30%' }, { label: '-40%', value: '-40%' },
            { label: '-50%', value: '-50%' }
        ];

        offsets.forEach(offset => {
            const newItem = createSettingItem(offset.label, null, 'offset', offset.value);
            newItem.style.display = 'none'; // Initially hidden, part of submenu
            originPanel.appendChild(newItem);
            videoOffsetYSettingItems.push(newItem);
        });
        
        function updateActiveStates() {
            if (isInOffsetSubmenu) {
                // In offset submenu: hide main modes, show back button and offset items
                videoModeSettingItems.forEach(item => item.style.display = 'none');
                backButtonFromOffsetMenu.style.display = 'flex';
                videoOffsetYSettingItems.forEach(item => {
                    item.style.display = item.classList.contains('dplayer-setting-offset-label') ? 'block' : 'flex';
                    if (item.classList.contains('dplayer-setting-video-offset-y')) {
                        const itemOffsetValue = item.dataset.offsetValue;
                        const toggleDiv = item.querySelector('.dplayer-toggle');
                        if (itemOffsetValue === currentVideoOffsetY) {
                            item.classList.add('dplayer-setting-item-active');
                            if (toggleDiv) { toggleDiv.innerHTML = '✓'; toggleDiv.style.color = playerInstance.options.theme || '#fff'; }
                        } else {
                            item.classList.remove('dplayer-setting-item-active');
                            if (toggleDiv) toggleDiv.innerHTML = '';
                        }
                    }
                });
            } else {
                // In main settings menu: show main modes, hide back button and offset items
                videoModeSettingItems.forEach(item => {
                    item.style.display = 'flex';
                    const itemMode = item.classList.contains('dplayer-setting-video-mode-contain') ? 'contain' :
                                     item.classList.contains('dplayer-setting-video-mode-cover') ? 'cover' : 
                                     item.classList.contains('dplayer-setting-video-mode-fill') ? 'fill' : null;
                    const toggleDiv = item.querySelector('.dplayer-toggle');
                    if (itemMode === currentVideoMode) {
                        item.classList.add('dplayer-setting-item-active');
                        if (toggleDiv) { toggleDiv.innerHTML = '✓'; toggleDiv.style.color = playerInstance.options.theme || '#fff'; }
                    } else {
                        item.classList.remove('dplayer-setting-item-active');
                        if (toggleDiv) toggleDiv.innerHTML = '';
                    }
                    // Add arrow for submenu indication on "画面裁剪"
                    if (itemMode === 'cover' && toggleDiv) {
                        toggleDiv.innerHTML = item.classList.contains('dplayer-setting-item-active') ? '✓ >' : '>';
                    }
                });
                backButtonFromOffsetMenu.style.display = 'none';
                videoOffsetYSettingItems.forEach(item => item.style.display = 'none');
            }
        }
        
        applyVideoStyles(); 
        updateActiveStates();

        const translations = {
            'zh-cn': { '默认模式': '默认模式', '画面裁剪': '画面裁剪', '画面拉伸': '画面拉伸', '垂直偏移': '垂直偏移', '返回': '返回' },
            'zh-tw': { '默认模式': '默認模式', '画面裁剪': '畫面裁剪', '画面拉伸': '畫面拉伸', '垂直偏移': '垂直偏移', '返回': '返回' }
        };
        const lang = playerInstance.options.lang;
        if (translations[lang]) {
            for (const key in translations[lang]) {
                if (!c[lang][key]) { 
                    c[lang][key] = translations[lang][key];
                }
            }
        }
    }

    dp.on('loadedmetadata', function() { 
        setTimeout(() => {
            addCustomVideoViewSettings(dp);
        }, 100); 
    });

    setTimeout(function() {
        if (dp && dp.video && dp.video.currentTime > 0) return;
        const loadingDiv = document.getElementById('loading');
        if (loadingDiv && loadingDiv.style.display !== 'none') {
            loadingDiv.innerHTML = `
                <div class="loading-spinner"></div>
                <div style="font-size: 12px; color: #aaa; margin-top: 10px;">如长时间无响应，请尝试其他视频源</div>
            `; // Ensured "视频加载时间较长..." is removed
        }
    }, 10000);
}

/* 采集站媒体列表尾部会再贴「签名 + 重复两集 + 第二个 ENDLIST」，
   hls.js 1.6 直接判 levelParsingError（HTTP 200），整条源作废 */
function lvFixPlaylistEndlist(text) {
    if (!text || typeof text !== 'string') return text;
    const first = text.indexOf('#EXT-X-ENDLIST');
    if (first < 0) return text;
    const second = text.indexOf('#EXT-X-ENDLIST', first + 1);
    if (second < 0) return text;
    return text.slice(0, first) + '#EXT-X-ENDLIST\n';
}
class LvHlsLoader extends Hls.DefaultConfig.loader {
    constructor(config) {
        super(config);
        const load = this.load.bind(this);
        this.load = function(context, cfg, callbacks) {
            if (context && (context.type === 'manifest' || context.type === 'level')) {
                const onSuccess = callbacks.onSuccess;
                callbacks.onSuccess = function(response, stats, ctx, xhr) {
                    try {
                        if (response && typeof response.data === 'string') {
                            response.data = lvFixPlaylistEndlist(response.data);
                        }
                    } catch (e) {}
                    return onSuccess(response, stats, ctx, xhr);
                };
            }
            return load(context, cfg, callbacks);
        };
    }
}
class CustomHlsJsLoader extends Hls.DefaultConfig.loader {
    constructor(config) {
        super(config);
        const load = this.load.bind(this);
        this.load = function(context, config, callbacks) {
            if (context.type === 'manifest' || context.type === 'level') {
                const onSuccess = callbacks.onSuccess;
                callbacks.onSuccess = function(response, stats, context) {
                    if (response.data && typeof response.data === 'string') {
                        response.data = lvFixPlaylistEndlist(filterAdsFromM3U8(response.data, true));
                    }
                    return onSuccess(response, stats, context);
                };
            }
            load(context, config, callbacks);
        };
    }
}

function filterAdsFromM3U8(m3u8Content, strictMode = false) {
    if (!m3u8Content) return '';
    const lines = m3u8Content.split('\n');
    const filteredLines = [];
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (!line.includes('#EXT-X-DISCONTINUITY')) {
            filteredLines.push(line);
        }
    }
    return filteredLines.join('\n');
}

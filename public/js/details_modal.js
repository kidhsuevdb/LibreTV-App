// 显示详情 - 修改为支持自定义API
async function showDetails(id, vod_name, sourceCode) {
    window.__lvTvDetailId = String(id || '');
    var __isTV = !!window.__TV_MODE;
    try { if (window.LVPerf) LVPerf.detailStart(String(id || ''), String(sourceCode || '')); } catch (eP) {}
    try { if (window.LVFunnel) LVFunnel.cardClick({ title: vod_name || '', id: String(id || ''), source: String(sourceCode || '') }); } catch (eF) {}
    // 密码保护校验
    if (window.isPasswordProtected && window.isPasswordVerified) { // Assuming these are globally available
        if (window.isPasswordProtected() && !window.isPasswordVerified()) {
            if (typeof showPasswordModal === 'function') showPasswordModal(); else console.error("showPasswordModal not defined");
            return;
        }
    }
    if (!id) {
        if (typeof showToast === 'function') showToast('视频ID无效', 'error'); else console.warn('showToast not defined');
        return;
    }
    
    if (typeof showLoading === 'function') showLoading(); else console.log("Loading details..."); // Assuming showLoading is global

    try {
        let apiParams = ''; // Not used with current direct URL construction
        
        // tauriConstants assumed to be global (from apiUtils.js)
        if (!tauriConstants || !tauriConstants.invoke) {
            console.error('[MY_APP_DEBUG_APP_DETAIL] Tauri invoke function is not available.');
            throw new Error('Tauri API (invoke) not available for detail request.');
        }

        // 3.9：网页源（sourceCode 以 web: 开头）没有采集接口。
        // 这里现抓一次它的详情页，造一份和 maccms 同形状的响应，
        // 后面的解析/渲染/播放完全复用，不另开一条路。
        let rustResponse;
        // 3.9.4：网页源不再抓分集，详情页的「内嵌网页」直接开站点。
        const __isWebSrc = String(sourceCode).indexOf('web:') === 0;

        if (__isWebSrc) {
            if (typeof hideLoading === 'function') hideLoading();
            if (window.LVWebSites && typeof window.LVWebSites.openById === 'function') {
                window.LVWebSites.openById(window.LVWebSites.siteOfCode(sourceCode), String(id), vod_name);
            }
            return;
        } else {
            let detailApiUrl;
            // API_CONFIG and API_SITES assumed to be global
            if (sourceCode.startsWith('custom_')) {
                const customIndex = sourceCode.replace('custom_', '');
                // getCustomApiInfo from api_management.js
                const customApi = (typeof getCustomApiInfo === 'function') ? getCustomApiInfo(customIndex) : null;
                if (!customApi) throw new Error('Custom API not found for detail request');
                const baseDetailUrl = customApi.detail || customApi.url;
                detailApiUrl = baseDetailUrl + API_CONFIG.detail.path + encodeURIComponent(id);
            } else {
                const apiSite = API_SITES[sourceCode];
                if (!apiSite) throw new Error('API site config not found for detail request');
                const baseDetailUrl = apiSite.detail || apiSite.api;
                detailApiUrl = baseDetailUrl + API_CONFIG.detail.path + encodeURIComponent(id);
            }

            const requestOptions = {
                url: detailApiUrl,
                method: "GET",
                headers: API_CONFIG.detail.headers,
                timeout_secs: 15
            };
            console.log(`[MY_APP_DEBUG_APP_DETAIL] Invoking make_http_request for details:`, JSON.stringify(requestOptions));

            rustResponse = await tauriConstants.invoke('make_http_request', { options: requestOptions });
            console.log(`[MY_APP_DEBUG_APP_DETAIL] Detail Response from Rust. Status: ${rustResponse.status}. Body preview: ${(rustResponse.body || "").substring(0,100)}`);
        }

        if (!(rustResponse.status >= 200 && rustResponse.status < 300)) {
            throw new Error(`Failed to fetch details (via Rust). Status: ${rustResponse.status}, Body: ${rustResponse.body}`);
        }
        
        const data = JSON.parse(rustResponse.body);
        
        const modal = document.getElementById('modal');
        const modalTitleEl = document.getElementById('modalTitle'); // Renamed to avoid conflict
        const modalContent = document.getElementById('modalContent');
        // 首页 feed 里有这部片时，详情顶部给一句结论（规格 §6）
        var lvVerdictHtml = '';
        try {
            if (typeof window.lvVerdict === 'function') {
                lvVerdictHtml = window.lvVerdict(vod_name || (videoData ? videoData.vod_name : '')) || '';
            }
        } catch (e) {}
        
        const videoData = data.list && data.list.length > 0 ? data.list[0] : null;
        window.__lvLastDetail = videoData || null;
        window.__lvPlayPic = (videoData && videoData.vod_pic) || '';

        let sourceNameDisplay = '';
        if (videoData && videoData.source_name) {
            sourceNameDisplay = videoData.source_name;
        } else if (sourceCode) {
            if (String(sourceCode).indexOf('web:') === 0 && window.LVWebSites) {
                // 网页源：标题里写清楚是哪个站，别让人以为这是采集站
                sourceNameDisplay = '网页源 · ' + window.LVWebSites.siteOfCode(sourceCode).replace(/^https?:\/\//, '');
            } else if (sourceCode.startsWith('custom_')) {
                const customIndex = sourceCode.replace('custom_', '');
                const customApi = (typeof getCustomApiInfo === 'function') ? getCustomApiInfo(customIndex) : null;
                if (customApi) sourceNameDisplay = customApi.name;
            } else if (API_SITES[sourceCode]) {
                sourceNameDisplay = API_SITES[sourceCode].name;
            }
        }
        const sourceNameSpan = sourceNameDisplay ? ` <span class="text-sm font-normal text-gray-400">(${(sourceNameDisplay || '').replace(/</g, '<').replace(/>/g, '>')})</span>` : '';
        
        const safeVodName = (vod_name || (videoData ? videoData.vod_name : '未知视频')).replace(/</g, '<').replace(/>/g, '>');
        modalTitleEl.innerHTML = `<span class="break-words">${safeVodName}</span>${sourceNameSpan} <span id="lv-src-avail" class="text-xs font-normal text-gray-400"></span>`;
        
        // currentVideoTitle from app_globals.js
        currentVideoTitle = vod_name || (videoData ? videoData.vod_name : '未知视频');
        try { probeSourceAvailability(currentVideoTitle); } catch (e) {}
        
        let episodesRaw = videoData ? videoData.vod_play_url : null;
        let parsedEpisodes = [];

        if (episodesRaw && typeof episodesRaw === 'string') {
            // 2.1：不再只取第一条线路，按“m3u8 集数最多”选，避免落到播放页分组
            const groups = String(episodesRaw).split('$$$').map(function (g, gi) {
                const eps = String(g).split('#').map(function (singleEpisodeStr) {
                    const parts = singleEpisodeStr.split('$');
                    const u = parts.length > 1 ? parts[1] : '';
                    // 3.9：网页源的分集是 lvweb:// 占位地址，点播时再解析成真实 m3u8
                    if (u && (u.indexOf('http://') === 0 || u.indexOf('https://') === 0 || u.indexOf('lvweb://') === 0)) {
                        return { name: parts[0], url: u.replace(/"/g, '"') };
                    }
                    return null;
                }).filter(function (ep) { return ep && ep.url; });
                const m3u8 = eps.filter(function (ep) { return /\.m3u8/i.test(ep.url); }).length;
                return { i: gi, eps: eps, m3u8: m3u8 };
            }).filter(function (g) { return g.eps.length; });
            groups.sort(function (a, b) { return (b.m3u8 - a.m3u8) || (b.eps.length - a.eps.length); });
            if (groups.length) {
                parsedEpisodes = groups[0].eps;
                console.log('[LV] detail groups=' + groups.length + ' picked=' + groups[0].i + ' m3u8=' + groups[0].m3u8);
            }
            console.log('[AppDebug] parsedEpisodes.length:', parsedEpisodes.length);
        }

        if (parsedEpisodes.length > 0) {
            currentEpisodes = parsedEpisodes.map(ep => ep.url); // currentEpisodes from app_globals.js
            episodesReversed = false; // episodesReversed from app_globals.js

            /* 4.4.1-TV：算“看到哪”，选集浮层默认停在继续看 */
            var resumeIdx = -1, resumePos = 0;
            try {
                if (window.LVHist) {
                    var __rec = LVHist.find(LVHist.keyOf(currentVideoTitle, sourceNameDisplay));
                    if (__rec) {
                        var __t = LVHist.targetOf(__rec);
                        if (!__t.finished) { resumeIdx = __t.index; resumePos = __t.position || 0; }
                    }
                }
            } catch (eR) {}
            window.__lvResumeIdx = resumeIdx;

            /* 电影/单集：电视端不进浮层，点海报直接全屏播 */
            if (__isTV && parsedEpisodes.length === 1) {
                if (modal) modal.classList.add('hidden');
                if (typeof hideLoading === 'function') hideLoading();
                try {
                    playVideo(parsedEpisodes[0].url, currentVideoTitle, sourceCode, 0, window.__lvPlayPic || '',
                        { position: 0, episodes: currentEpisodes.slice() });
                } catch (eP1) {
                    console.error('单集直播失败:', eP1);
                }
                return;
            }

            var resumeHtml = '';
            if (__isTV && resumeIdx >= 0) {
                resumeHtml = '<button id="lvResumeBtn" type="button" class="lv-resume-btn">继续看 第' + (resumeIdx + 1) + '集'
                    + (resumePos > 0 ? (' · ' + lvFmtSec(resumePos)) : '') + '</button>';
            }
            modalContent.innerHTML = lvVerdictHtml + resumeHtml + `
                <div class="lv-ep-tools flex justify-end mb-2">
                    <button onclick="toggleEpisodeOrder('${sourceCode}')" class="px-4 py-1 bg-[#222] hover:bg-[#333] border border-[#333] rounded-lg transition-colors flex items-center space-x-1">
                        <svg xmlns="http://www.w3.org/2000/svg" class="h-4 w-4" viewBox="0 0 20 20" fill="currentColor">
                            <path fill-rule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm1-11a1 1 0 10-2 0v3.586L7.707 9.293a1 1 0 00-1.414 1.414l3 3a1 1 0 001.414 0l3-3a1 1 0 00-1.414-1.414L11 10.586V7z" clip-rule="evenodd" />
                        </svg>
                        <span>倒序排列</span>
                    </button>
                    <button title="批量复制播放链接" onclick="copyLinks()" class="ml-2 px-2 py-1 bg-[#222] hover:bg-[#333] border border-[#333] text-white rounded-lg transition">
                        <svg xmlns="http://www.w3.org/2000/svg" class="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8 5H6a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2v-1M8 5a2 2 0 002 2h2a2 2 0 002-2M8 5a2 2 0 012-2h2a2 2 0 012 2m0 0h2a2 2 0 012 2v3m2 4H10m0 0l3-3m-3 3l3 3" />
                        </svg>
                    </button>
                </div>
                <div id="episodesGrid" class="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8 gap-2">
                    ${renderEpisodes(currentVideoTitle, sourceCode, parsedEpisodes)}
                </div>
            `;
        } else {
            modalContent.innerHTML = '<p class="text-center text-gray-400 py-8">没有找到可播放的视频</p>';
        }
        
        if (modal) modal.classList.remove('hidden');

        var __rb = document.getElementById('lvResumeBtn');
        if (__rb && resumeIdx >= 0) {
            __rb.onclick = function () {
                try {
                    playVideo(currentEpisodes[resumeIdx], currentVideoTitle, sourceCode, resumeIdx,
                        window.__lvPlayPic || '', { position: resumePos, episodes: currentEpisodes.slice() });
                } catch (eRB) {}
            };
        }
    } catch (error) {
        console.error('获取详情错误:', error);
        let errorMsg = '获取详情失败，请稍后重试';
        if (error && error.message && error.message.toLowerCase().includes('json')) {
            errorMsg = '获取详情失败：返回的数据格式不是有效的JSON。';
        } else if (error && error.message) {
            errorMsg = `获取详情失败：${error.message}`;
        }
        if (typeof showToast === 'function') showToast(errorMsg, 'error'); else console.error(errorMsg);
    } finally {
        if (typeof hideLoading === 'function') hideLoading(); else console.log("Details loading complete."); // Assuming hideLoading is global
    }
}

function lvFmtSec(sec) {
    var s = Math.max(0, Math.floor(Number(sec) || 0));
    var h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
    function p2(n) { return (n < 10 ? '0' : '') + n; }
    return h > 0 ? h + ':' + p2(m) + ':' + p2(r) : p2(m) + ':' + p2(r);
}

// 辅助函数用于渲染剧集按钮
function renderEpisodes(vodName, sourceCode, parsedEpisodesArray) {
    if (!parsedEpisodesArray || parsedEpisodesArray.length === 0) return '';

    // episodesReversed and currentEpisodes from app_globals.js
    const episodesToRender = episodesReversed ? [...parsedEpisodesArray].reverse() : [...parsedEpisodesArray];
    
    return episodesToRender.map((episodeData, loopIndex) => {
        const originalUrl = episodeData.url;
        let realIndex = currentEpisodes.indexOf(originalUrl); 
        if (realIndex === -1) { 
            realIndex = episodesReversed ? (parsedEpisodesArray.length - 1 - loopIndex) : loopIndex;
        }

        const safeEpisodeUrl = (episodeData.url || '').replace(/"/g, '"');
        const safeVodName = (vodName || '').replace(/"/g, '"');
        
        const displayEpisodeText = `第${loopIndex + 1}集`;
        const tooltipText = (episodeData.name || displayEpisodeText).replace(/</g, '<').replace(/>/g, '>');
        
        // playVideo is expected to be in player_navigation.js
        return `
            <button id="episode-${realIndex}" onclick="if(typeof lvPlayEpisode === 'function') lvPlayEpisode('${safeEpisodeUrl}','${safeVodName}', '${sourceCode}', ${realIndex}); else if(typeof playVideo === 'function') playVideo('${safeEpisodeUrl}','${safeVodName}', '${sourceCode}', ${realIndex}); else console.error('playVideo not defined')" 
                    class="px-4 py-2 bg-[#222] hover:bg-[#333] border border-[#333] rounded-lg transition-colors text-center episode-btn truncate${window.__lvResumeIdx === realIndex ? ' lv-current' : ''}" title="${tooltipText}">
                ${displayEpisodeText}
            </button>
        `;
    }).join('');
}

// 复制视频链接到剪贴板
function copyLinks() {
    // currentEpisodes and episodesReversed from app_globals.js
    const episodes = episodesReversed ? [...currentEpisodes].reverse() : currentEpisodes;
    const linkList = episodes.join('\r\n');
    navigator.clipboard.writeText(linkList).then(() => {
        if (typeof showToast === 'function') showToast('播放链接已复制', 'success'); else console.log('Links copied.');
    }).catch(err => {
        if (typeof showToast === 'function') showToast('复制失败，请检查浏览器权限', 'error'); else console.error('Copy failed:', err);
    });
}

// 切换排序状态的函数
function toggleEpisodeOrder(sourceCode) {
    episodesReversed = !episodesReversed; // episodesReversed from app_globals.js
    const episodesGrid = document.getElementById('episodesGrid');
    if (episodesGrid) {
        // currentVideoTitle from app_globals.js
        // We need the parsedEpisodes array again to re-render.
        // This implies showDetails should probably store parsedEpisodes temporarily if not re-fetching.
        // For now, assuming currentEpisodes (which are just URLs) can be mapped back to names if needed,
        // or that renderEpisodes can work with just URLs if names are not critical for re-render.
        // A better approach would be to pass the full parsedEpisodes array to toggleEpisodeOrder or store it.
        // Let's assume currentEpisodes (URLs) and currentVideoTitle are sufficient for a simplified re-render for now.
        // To properly re-render with names, we'd need the original parsedEpisodes.
        // This is a limitation of the current split.
        // A quick fix: re-parse from currentEpisodes if names are needed, or simplify renderEpisodes.
        // For now, it will re-render using currentEpisodes (URLs) and generate "第X集" as names.
        
        // Re-creating a simplified parsedEpisodes from currentEpisodes for rendering purposes
        const tempParsedEpisodes = currentEpisodes.map((url, index) => ({ name: `第 ${index + 1} 集`, url: url }));
        episodesGrid.innerHTML = renderEpisodes(currentVideoTitle, sourceCode, tempParsedEpisodes);
    }
    
    const toggleBtn = document.querySelector(`button[onclick="toggleEpisodeOrder('${sourceCode}')"]`);
    if (toggleBtn) {
        toggleBtn.querySelector('span').textContent = episodesReversed ? '正序排列' : '倒序排列';
        const arrowIcon = toggleBtn.querySelector('svg');
        if (arrowIcon) {
            arrowIcon.style.transform = episodesReversed ? 'rotate(180deg)' : 'rotate(0deg)';
        }
    }
}


// 3.2.2：打开详情时后台并发搜索各源，显示「N 个源可搜到」（搜到即算，不逐源验 m3u8）
function probeSourceAvailability(vodName) {
    var el = document.getElementById('lv-src-avail');
    if (!el || !window.LVPlay || typeof window.LVPlay.searchSource !== 'function') return;
    var list = [];
    try { list = window.LVPlay.sources() || []; } catch (e) { return; }
    if (!list.length) return;
    var total = list.length;
    var done = 0;
    var hits = 0;
    var settled = false;
    el.textContent = '查源中…';
    list.forEach(function (src) {
        Promise.resolve()
            .then(function () { return window.LVPlay.searchSource(src, vodName); })
            .then(function (r) { if (r) hits++; })
            .catch(function () {})
            .then(function () {
                done++;
                if (!settled) el.textContent = '查源中… ' + hits + '/' + done;
                if (done === total) {
                    settled = true;
                    el.textContent = hits + ' 个源可搜到';
                }
            });
    });
    setTimeout(function () {
        if (settled) return;
        settled = true;
        el.textContent = hits + ' 个源可搜到（' + done + '/' + total + '）';
    }, 6000);
}

/* ============================================================
 * 4.4.1-TV：全屏里 BACK 回列表时，把海报的选集浮层恢复出来
 * 进入播放页前 player_navigation.js 会把 id/片名/源写进 lvTvReturn
 * ============================================================ */
(function () {
    function lvTvRestoreSheet() {
        if (!window.__TV_MODE) return;
        var raw = null;
        try { raw = sessionStorage.getItem('lvTvReturn'); } catch (e) { return; }
        if (!raw) return;
        try { sessionStorage.removeItem('lvTvReturn'); } catch (e) {}
        var d = null;
        try { d = JSON.parse(raw); } catch (e) { return; }
        if (!d || !d.title) return;
        setTimeout(function () {
            try {
                if (d.id && typeof showDetails === 'function') showDetails(d.id, d.title, d.code);
            } catch (e2) {}
        }, 260);
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', lvTvRestoreSheet);
    else lvTvRestoreSheet();
    window.addEventListener('pageshow', function (e) { if (e.persisted) lvTvRestoreSheet(); });
})();

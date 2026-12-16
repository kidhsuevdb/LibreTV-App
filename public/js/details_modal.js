// 显示详情 - 修改为支持自定义API
// 4.4.3：opts 可带入作品级上下文 {req,show,si,mode}；没有上下文时，
// 渲染完成后由 lvAttachSeasonsForDetail 在后台补“同一部作品的其它季”。
async function showDetails(id, vod_name, sourceCode, opts) {
    opts = opts || {};
    var req = Number(opts.req || 0) || ((window.__lvDetailReq || 0) + 1);
    window.__lvDetailReq = req;
    if (opts.show && opts.show.seasons && opts.show.seasons.length) {
        var __si = (opts.si >= 0) ? opts.si : (opts.show.defaultSeason || 0);
        var __season = opts.show.seasons[__si] || opts.show.seasons[0];
        window.__lvDetailCtx = {
            index: (typeof opts.index === 'number') ? opts.index : -1,
            si: __si, show: opts.show, season: __season,
            mode: opts.mode || (__season.hasNative ? 'src' : 'web')
        };
    } else {
        /* 裸详情不能沿用上一部片留下的季上下文，否则页面上会出现别部片的季条 */
        window.__lvDetailCtx = null;
    }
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
        if (req !== window.__lvDetailReq) return;
        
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
        if (req !== window.__lvDetailReq) return;
        if (window.__lvDetailCtx) {
            /* 搜索卡已经带了作品/季上下文：这里只负责把外壳画出来 */
            if (typeof lvPaintDetail === 'function') lvPaintDetail();
        } else if (typeof lvAttachSeasonsForDetail === 'function') {
            /* 首页、历史、原始结果等裸入口：后台补“同一部作品的其它季” */
            lvAttachSeasonsForDetail(req, currentVideoTitle, sourceCode, id);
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

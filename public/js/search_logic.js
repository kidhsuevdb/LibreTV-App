// 搜索功能 - 修改为支持多选API和多页结果
async function search() {
    // 密码保护校验
    if (window.isPasswordProtected && window.isPasswordVerified) { // Assuming these are globally available
        if (window.isPasswordProtected() && !window.isPasswordVerified()) {
            if (typeof showPasswordModal === 'function') showPasswordModal(); else console.error("showPasswordModal not defined");
            return;
        }
    }
    const query = document.getElementById('searchInput').value.trim();
    
    if (!query) {
        if (typeof showToast === 'function') showToast('请输入搜索内容', 'info'); else console.warn('showToast not defined');
        return;
    }
    
    if (selectedAPIs.length === 0) { // selectedAPIs from app_globals.js
        if (typeof showToast === 'function') showToast('请至少选择一个API源', 'warning'); else console.warn('showToast not defined');
        return;
    }
    
    if (typeof showLoading === 'function') showLoading(); else console.log("Loading..."); // Assuming showLoading is global
    
    try {
        // 保存搜索历史
        // Assuming saveSearchHistory is global or defined elsewhere (e.g., history.js)
        if (typeof saveSearchHistory === 'function') saveSearchHistory(query); else console.warn("saveSearchHistory not defined");
        sessionStorage.setItem('lastSearchQuery', query);
        sessionStorage.setItem('lastPageView', 'searchResults');
        
        let allResults = [];

        // 3.9：先剔掉「搜索语义不可用」（假搜索/空壳）和「已知不可达」的源，
        // 否则 zuid/wujin 会把全库十几万条塞进结果里把排序搅乱。
        // 探活放后台，不挡首屏。
        let searchApis = selectedAPIs.slice();
        if (window.LVReach) {
            searchApis = searchApis.filter(function (id) {
                if (typeof window.LVReach.searchUsable === 'function' && !window.LVReach.searchUsable(id)) return false;
                if (window.LVReach.status(id) === 'bad') return false;
                return true;
            });
            try { window.LVReach.probe(selectedAPIs); } catch (e0) {}
        }
        if (!searchApis.length) {
            if (typeof showToast === 'function') showToast('选中的源暂不可用，去设置里换几个试试', 'warning');
            if (typeof hideLoading === 'function') hideLoading();
            return;
        }

        const searchPromises = searchApis.map(async (apiId) => { // selectedAPIs from app_globals.js
            let apiUrl = ''; 
            try {
                const resultsAreaEl = document.getElementById('resultsArea');
                if (resultsAreaEl) resultsAreaEl.classList.remove('hidden');
                
                let apiName, apiBaseUrl;
                
                if (apiId.startsWith('custom_')) {
                    const customIndex = apiId.replace('custom_', '');
                    // getCustomApiInfo from api_management.js
                    const customApi = (typeof getCustomApiInfo === 'function') ? getCustomApiInfo(customIndex) : null; 
                    if (!customApi) return [];
                    apiBaseUrl = customApi.url;
                    // API_CONFIG assumed to be global or defined elsewhere
                    apiUrl = apiBaseUrl + API_CONFIG.search.path + encodeURIComponent(query);
                    apiName = customApi.name;
                } else {
                    // API_SITES assumed to be global
                    if (!API_SITES[apiId]) return [];
                    apiBaseUrl = API_SITES[apiId].api;
                    apiUrl = apiBaseUrl + API_CONFIG.search.path + encodeURIComponent(query);
                    apiName = API_SITES[apiId].name;
                }
                
                // tauriConstants assumed to be global (from apiUtils.js)
                if (!tauriConstants || !tauriConstants.invoke) {
                    console.error(`[MY_APP_DEBUG_APP_SEARCH] API ${apiId} Tauri invoke function is not available.`);
                    return [];
                }
                // AGGREGATED_SEARCH_CONFIG assumed to be global
                const rustRequestOptions = {
                    url: apiUrl,
                    method: "GET",
                    headers: API_CONFIG.search.headers,
                    timeout_secs: Math.floor(AGGREGATED_SEARCH_CONFIG.timeout / 1000) || 8
                };
                console.log(`[MY_APP_DEBUG_APP_SEARCH] API ${apiId} Invoking make_http_request for main search:`, JSON.stringify(rustRequestOptions));
                
                const rustResponse = await tauriConstants.invoke('make_http_request', { options: rustRequestOptions });
                console.log(`[MY_APP_DEBUG_APP_SEARCH] API ${apiId} Response from Rust. Status: ${rustResponse.status}. Body preview: ${(rustResponse.body || "").substring(0,100)}`);

                if (!(rustResponse.status >= 200 && rustResponse.status < 300)) {
                    console.error(`API ${apiId} (${apiUrl}) 请求失败 (via Rust)，状态码: ${rustResponse.status}, Body: ${rustResponse.body}`);
                    return [];
                }
                
                let data;
                try {
                    data = JSON.parse(rustResponse.body);
                } catch (parseError) {
                    console.error(`API ${apiId} (${apiUrl}) 无法解析JSON (via Rust): ${parseError.message}. Body: ${rustResponse.body}`);
                    if (rustResponse.body && rustResponse.body.toLowerCase().includes('<html')) {
                         console.warn(`API ${apiId} (${apiUrl}) via Rust returned HTML. This might indicate an issue with the API or a block page.`);
                    }
                    return [];
                }
                
                if (!data || !data.list || !Array.isArray(data.list)) { 
                    console.warn(`API ${apiId} (${apiUrl}) 返回的数据格式不符合预期 (缺少 list 数组):`, data);
                    return [];
                }
                
                const results = data.list.map(item => ({
                    ...item,
                    source_name: apiName,
                    source_code: apiId,
                    api_url: apiId.startsWith('custom_') ? (typeof getCustomApiInfo === 'function' ? getCustomApiInfo(apiId.replace('custom_', ''))?.url : undefined) : undefined
                }));
                
                const pageCount = data.pagecount || 1;
                const pagesToFetch = Math.min(pageCount - 1, API_CONFIG.search.maxPages - 1);
                
                if (pagesToFetch > 0) {
                    const additionalPagePromises = [];
                    for (let page = 2; page <= pagesToFetch + 1; page++) {
                        const pageUrl = apiBaseUrl + API_CONFIG.search.pagePath
                            .replace('{query}', encodeURIComponent(query))
                            .replace('{page}', page);
                        
                        const pagePromise = (async () => {
                            try {
                                if (!tauriConstants || !tauriConstants.invoke) {
                                    console.error(`[MY_APP_DEBUG_APP_SEARCH] API ${apiId} Page ${page} Tauri invoke function is not available.`);
                                    return [];
                                }
                                const pageRequestOptions = {
                                    url: pageUrl,
                                    method: "GET",
                                    headers: API_CONFIG.search.headers,
                                    timeout_secs: Math.floor(AGGREGATED_SEARCH_CONFIG.timeout / 1000) || 8
                                };
                                console.log(`[MY_APP_DEBUG_APP_SEARCH] API ${apiId} Invoking make_http_request for page ${page}:`, JSON.stringify(pageRequestOptions));

                                const pageRustResponse = await tauriConstants.invoke('make_http_request', { options: pageRequestOptions });
                                console.log(`[MY_APP_DEBUG_APP_SEARCH] API ${apiId} Page ${page} Response from Rust. Status: ${pageRustResponse.status}. Body preview: ${(pageRustResponse.body || "").substring(0,100)}`);

                                if (!(pageRustResponse.status >= 200 && pageRustResponse.status < 300)) {
                                    console.error(`API ${apiId} (${pageUrl}) 分页请求失败 (via Rust)，状态码: ${pageRustResponse.status}, Body: ${pageRustResponse.body}`);
                                    return [];
                                }
                                
                                let pageData;
                                try {
                                    pageData = JSON.parse(pageRustResponse.body);
                                } catch (parseError) {
                                    console.error(`API ${apiId} (${pageUrl}) 分页无法解析JSON (via Rust): ${parseError.message}. Body: ${pageRustResponse.body}`);
                                    return [];
                                }

                                if (!pageData || !pageData.list || !Array.isArray(pageData.list)) {
                                    console.warn(`API ${apiId} (${pageUrl}) 分页返回的数据格式不符合预期 (缺少 list 数组):`, pageData);
                                    return [];
                                }
                                
                                return pageData.list.map(item => ({
                                    ...item,
                                    source_name: apiName,
                                    source_code: apiId,
                                    api_url: apiId.startsWith('custom_') ? (typeof getCustomApiInfo === 'function' ? getCustomApiInfo(apiId.replace('custom_', ''))?.url : undefined) : undefined
                                }));
                            } catch (error) { 
                                console.warn(`API ${apiId} 第${page}页 (${pageUrl}) 搜索失败:`, error.message);
                                return [];
                            }
                        })();
                        additionalPagePromises.push(pagePromise);
                    }
                    const additionalResults = await Promise.all(additionalPagePromises);
                    additionalResults.forEach(pageResults => {
                        if (pageResults.length > 0) {
                            results.push(...pageResults);
                        }
                    });
                }
                return results;
            } catch (error) { 
                console.warn(`API ${apiId} (${apiUrl || 'URL未定义'}) 搜索最外层捕获失败:`, error.message);
                return [];
            }
        });
        
        // 3.9.4：源和网页并行搜。网页那路最多等 2.5 秒，慢站不拖住源结果。
        var webPromise = null;
        if (window.LVWebSites && typeof window.LVWebSites.enabled === 'function') {
            try {
                var webSites = window.LVWebSites.enabled();
                if (webSites.length) {
                    webPromise = Promise.all(webSites.map(function (site) {
                        return window.LVWebSites.search(site, query).catch(function () { return []; });
                    })).then(function (webLists) {
                        var flat = [];
                        webLists.forEach(function (arr) {
                            if (Array.isArray(arr) && arr.length) flat = flat.concat(arr);
                        });
                        return flat;
                    }).catch(function () { return []; });
                }
            } catch (eWeb) { console.warn('网页源搜索启动失败:', eWeb && eWeb.message); }
        }

        const resultsArray = await Promise.all(searchPromises);
        
        resultsArray.forEach(results => {
            if (Array.isArray(results) && results.length > 0) {
                allResults = allResults.concat(results);
            }
        });

        if (webPromise) {
            var webResults = await Promise.race([
                webPromise,
                new Promise(function (resolve) { setTimeout(function () { resolve([]); }, 2500); })
            ]);
            if (Array.isArray(webResults) && webResults.length) allResults = allResults.concat(webResults);
        }
        
        const searchResultsCount = document.getElementById('searchResultsCount');
        if (searchResultsCount) {
            searchResultsCount.textContent = allResults.length;
        }
        
        const resultsAreaEl = document.getElementById('resultsArea');
        if (resultsAreaEl) resultsAreaEl.classList.remove('hidden');
        
        const resultsDiv = document.getElementById('results');
        
        if (!allResults || allResults.length === 0) {
            resultsDiv.innerHTML = `
                <div class="col-span-full text-center py-16">
                    <svg class="mx-auto h-12 w-12 text-gray-500" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                        <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" 
                              d="M9.172 16.172a4 4 0 015.656 0M9 10h.01M15 10h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                    </svg>
                    <h3 class="mt-2 text-lg font-medium text-gray-400">没有找到匹配的结果</h3>
                    <p class="mt-1 text-sm text-gray-500">请尝试其他关键词或更换数据源</p>
                </div>
            `;
            if (typeof hideLoading === 'function') hideLoading(); else console.log("Loading complete."); // Assuming hideLoading is global
            return;
        }

        const yellowFilterEnabled = localStorage.getItem('yellowFilterEnabled') === 'true';
        if (yellowFilterEnabled) {
            const banned = ['伦理片','福利','里番动漫','门事件','萝莉少女','制服诱惑','国产传媒','cosplay','黑丝诱惑','无码','日本无码','有码','日本有码','SWAG','网红主播', '色情片','同性片','福利视频','福利片'];
            allResults = allResults.filter(item => {
                const typeName = item.type_name || '';
                return !banned.some(keyword => typeName.includes(keyword));
            });
        }

        // 3.2.5：相关性排序 + 同名合并（失败则退回原顺序，不影响出结果）
        var ranked = null;
        var sugItems = null;
        if (window.LVSearchRank) {
            try {
                var aliases = await window.LVSearchRank.loadAliases();
                var canon = window.LVSearchRank.aliasCanonicals(query, aliases);
                ranked = window.LVSearchRank.rank(query, allResults, canon);
                if (ranked.topTier >= 3) {
                    // 本地没有强匹配（如「哪吒2」）→ 问一次豆瓣，拿规范片名再排一次
                    sugItems = await window.LVSearchRank.suggest(query);
                    if (sugItems && sugItems.length) ranked = window.LVSearchRank.rank(query, allResults, canon.concat(sugItems));
                }
                // 有组没封面（量子/魔都这类源常不返回海报）→ 用豆瓣海报补，避免卡片只剩文字
                try { await lvFillCovers(ranked, query, sugItems); } catch (e2) { console.warn('补封面失败:', e2 && e2.message); }
            } catch (e) {
                console.warn('相关性排序失败，退回源顺序:', e && e.message);
                ranked = null;
            }
        }
        if (!ranked) {
            ranked = { groups: allResults.map(function (it) {
                return {
                    best: it,
                    items: [it],
                    cands: [{ code: it.source_code, vod_id: it.vod_id, name: it.vod_name }],
                    badge: ''
                };
            }) };
            ranked.groups.forEach(function (g, i) { g.__index = i; });
        }

        window.LVSEARCH_GROUPS = ranked.groups;
        // 3.9：一部剧一条。rank 已按「主体 → 各季」聚好，这里直接渲染 shows；
        // 万一是兜底路径（没有 rank），就把每个 group 当成单季的 show。
        var shows = ranked.shows;
        if (!shows || !shows.length) {
            shows = (ranked.groups || []).map(function (g) {
                var it = g.best || {};
                var srcNames = [];
                var seenS = {};
                (g.items || []).forEach(function (x) {
                    var nm = x.source_name || x.source_code || '';
                    if (nm && !seenS[nm]) { seenS[nm] = 1; srcNames.push(nm); }
                });
                return {
                    title: it.vod_name || '',
                    cover: g.cover || '',
                    best: it,
                    seasons: [{
                        season: 1, label: '第1季', best: it, bestNative: it, cands: g.cands || [],
                        cover: g.cover || '', sources: (g.items || []).map(function (x) { return { name: x.source_name || x.source_code || '' }; }),
                        web: [], episodes: 0, hasNative: true, tier: 9, score: 0
                    }],
                    seasonCount: 1, seasonLabels: ['第1季'],
                    sources: srcNames, webSites: [],
                    episodes: 0, episodesUnknown: true,
                    hasNative: true, hasWeb: false, defaultSeason: 0,
                    year: it.vod_year || 0, tier: 9, score: 0,
                    hasSeasons: false
                };
            });
        }
        window.LVSEARCH_SHOWS = shows;
        if (searchResultsCount) searchResultsCount.textContent = shows.length;
        resultsDiv.innerHTML = shows.map(function (s, i) { return lvShowCard(s, i); }).join('');
        try {
            resultsDiv.querySelectorAll('.lv-progress').forEach(function (b) {
                b.onclick = function (e) {
                    e.stopPropagation();
                    lvResumeShow(b.getAttribute('data-progress-key'));
                };
            });
        } catch (eProg) {}
    } catch (error) {
        console.error('搜索错误:', error);
        if (error.name === 'AbortError') {
            if (typeof showToast === 'function') showToast('搜索请求超时，请检查网络连接', 'error'); else console.error('Search timed out');
        } else {
            if (typeof showToast === 'function') showToast('搜索请求失败，请稍后重试', 'error'); else console.error('Search failed');
        }
    } finally {
        if (typeof hideLoading === 'function') hideLoading(); else console.log("Loading complete."); // Assuming hideLoading is global
    }
}

/* ========== 3.9.4：搜索结果卡片（一部剧一条 + 源/网页两行） ========== */
function lvSearchEsc(s) {
    return String(s == null ? '' : s)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/** 卡片上的「看到第几集」；没有记录返回 null */
function lvShowProgress(s) {
    try {
        if (!window.LVHist || typeof window.LVHist.findGroup !== 'function') return null;
        var key = window.LVHist.normTitle(s.title);
        var g = window.LVHist.findGroup(key);
        if (!g || !g.main) return null;
        var t = g.target || {};
        var season = 0;
        try { season = window.LVSearchRank.parseSeason(g.main.title).season; } catch (e) {}
        return { key: key, index: (t.index || 0) + 1, finished: !!t.finished, season: season };
    } catch (e) { return null; }
}

function lvResumeShow(key) {
    if (window.LVHist && typeof window.LVHist.openGroup === 'function') {
        try { if (window.LVHist.openGroup(key)) return; } catch (e) {}
    }
    if (typeof showToast === 'function') showToast('这条记录已经失效，重新选一集吧', 'info');
}

/**
 * 3.9.4：一部剧一条的卡片。
 * 标题 + 「N季 · M集」 + 季 chips + 两行可用性（源名单 / 网页站名）+ 继续看。
 */
function lvShowCard(s, index) {
    var first = (s.seasons && s.seasons[0]) || null;
    var item = (first && first.best) || s.best || {};
    var name = lvSearchEsc(s.title || item.vod_name || '');
    var typeName = String(item.type_name || '');
    var year = String(s.year || item.vod_year || '');
    var cover = String(s.cover || item.vod_pic || '');
    var hasCover = /^https?:/i.test(cover);
    var n = s.seasonCount || 1;
    var eps = s.episodes || 0;

    var summary = '';
    if (n > 1) {
        summary = n + ' 季' + (eps > 0 ? ' · ' + eps + ' 集' + (s.episodesUnknown ? '+' : '') : '');
    } else if (eps > 0) {
        var rem = String(item.vod_remarks || '');
        summary = /更新|连载/.test(rem) ? ('更新至 ' + eps + ' 集') : ('全 ' + eps + ' 集');
    } else if (String(item.vod_remarks || '')) {
        summary = String(item.vod_remarks);
    }

    var badges = '';
    if (summary) badges += '<span class="lv-badge lv-badge-ep">' + lvSearchEsc(summary) + '</span>';
    if (typeName) badges += '<span class="lv-badge lv-badge-type">' + lvSearchEsc(typeName) + '</span>';
    if (year) badges += '<span class="lv-badge lv-badge-year">' + lvSearchEsc(year) + '</span>';

    var chips = '';
    if (n > 1) {
        var max = 4;
        var shown = (s.seasons || []).slice(0, max);
        chips = '<div class="lv-season-chips">' + shown.map(function (x, si) {
            var cls = 'lv-s-chip' + (x.hasNative ? '' : ' web');
            var label = x.label + (x.episodes > 0 ? ' ' + x.episodes + '集' : (x.hasNative ? '' : ' 网页'));
            return '<button type="button" class="' + cls + '" onclick="event.stopPropagation();lvOpenShowAt(' + index + ',' + si + ')">'
                + lvSearchEsc(label) + '</button>';
        }).join('') + (n > max ? '<button type="button" class="lv-s-chip more" onclick="event.stopPropagation();lvOpenShowAt(' + index + ',' + (s.defaultSeason || 0) + ')">+'
            + (n - max) + '</button>' : '') + '</div>';
    }

    var srcs = (s.sources || []).filter(function (v) { return !!v; });
    var webs = (s.webSites || []).filter(function (v) { return !!v; });
    var srcLine = '', webLine = '';
    if (srcs.length) {
        srcLine = '<div class="lv-avail src"><i class="lv-dot"></i><b>源</b> '
            + lvSearchEsc(srcs.slice(0, 3).join(' · '))
            + (srcs.length > 3 ? ' 等 ' + srcs.length + ' 个' : '') + '</div>';
    }
    if (webs.length) {
        webLine = '<div class="lv-avail web"><i class="lv-dot web"></i><b>网页</b> '
            + lvSearchEsc(webs.slice(0, 2).join(' · '))
            + (webs.length > 2 ? ' 等 ' + webs.length + ' 个' : '') + '</div>';
    }
    if (!srcs.length && !webs.length) {
        srcLine = '<div class="lv-avail"><i class="lv-dot bad"></i>暂无可用来源</div>';
    }
    var onlyWeb = (!srcs.length && webs.length) ? '<span class="lv-only-web">仅网页</span>' : '';

    var prog = lvShowProgress(s);
    var progHtml = '';
    if (prog) {
        progHtml = '<button type="button" class="lv-progress" data-progress-key="' + lvSearchEsc(prog.key) + '">'
            + (prog.finished ? '✓ 已看完'
                : '▶ 看到 ' + (prog.season > 1 ? '第' + prog.season + '季 ' : '') + '第' + prog.index + '集')
            + '</button>';
    }

    var poster = hasCover
        ? '<div class="relative flex-shrink-0 search-card-img-container">'
            + '<img src="' + lvSearchEsc(cover) + '" data-cover="' + lvSearchEsc(cover) + '" alt="' + name + '" class="w-full h-full object-cover" '
            + 'onerror="lvPosterFallback(this)" loading="lazy">'
            + '<div class="absolute inset-0 bg-gradient-to-r from-black/30 to-transparent"></div></div>'
        : '<div class="relative flex-shrink-0 search-card-img-container">'
            + '<div class="lv-poster-ph-icon">'
            + '<svg viewBox="0 0 24 24" width="34" height="34" fill="none" stroke="#3f4757" stroke-width="1.6">'
            + '<rect x="2.5" y="5.5" width="19" height="13" rx="2.5"/><path d="M10 9.5l5 2.5-5 2.5z" fill="#3f4757" stroke="none"/></svg>'
            + '</div></div>';

    return '<div class="card-hover bg-[#111] rounded-lg overflow-hidden cursor-pointer transition-all hover:scale-[1.01] h-full shadow-sm hover:shadow-md lv-search-card" '
        + 'onclick="lvOpenShow(' + index + ')">'
        + '<div class="flex h-full">'
        + poster
        + '<div class="p-2 flex flex-col flex-grow lv-card-body">'
        + '<div class="flex-grow">'
        + '<h3 class="font-semibold mb-1 break-words line-clamp-2" title="' + name + '">' + name + onlyWeb + '</h3>'
        + '<div class="lv-badges">' + badges + '</div>'
        + chips
        + progHtml
        + '</div>'
        + '<div class="lv-card-foot">' + srcLine + webLine + '</div>'
        + '</div></div></div>';
}

/** 点卡片：进默认季的详情 */
function lvOpenShow(index) {
    var s = (window.LVSEARCH_SHOWS || [])[index];
    if (!s || !s.seasons || !s.seasons.length) return;
    lvOpenShowAt(index, s.defaultSeason || 0);
}

/** 点季 chip：直接进那一季 */
function lvOpenShowAt(index, si) {
    var s = (window.LVSEARCH_SHOWS || [])[index];
    if (!s || !s.seasons || !s.seasons.length) return;
    if (!(si >= 0) || si >= s.seasons.length) si = s.defaultSeason || 0;
    var season = s.seasons[si];
    window.__lvDetailCtx = { index: index, si: si, show: s, season: season, mode: season.hasNative ? 'src' : 'web' };
    window.__lvLastDetail = null;
    window.__lvPlayPic = season.cover || s.cover || '';
    if (window.LVCover && (season.cover || s.cover)) window.LVCover.remember(s.title, season.cover || s.cover);

    var modal = document.getElementById('modal');
    if (modal) modal.classList.remove('hidden');

    if (season.hasNative) {
        var b = season.bestNative || season.best;
        var go = function (pick) {
            var c = pick || b;
            if (!c) { lvPaintDetail(); return; }
            if (typeof showDetails === 'function') {
                Promise.resolve(showDetails(String(c.vod_id || ''), String(c.vod_name || c.name || s.title), String(c.source_code || c.code || '')))
                    .then(function () { lvPaintDetail(); })
                    .catch(function () { lvPaintDetail(); });
            }
        };
        if (season.cands && season.cands.length >= 2) {
            if (typeof showLoading === 'function') showLoading();
            lvRichestCandidate({ cands: season.cands, best: b }).then(function (pick) {
                if (typeof hideLoading === 'function') hideLoading();
                go(pick);
            }).catch(function () {
                if (typeof hideLoading === 'function') hideLoading();
                go();
            });
        } else {
            go();
        }
    } else {
        lvPaintDetail();
    }
}

/** 详情页外壳：标题 + 季 tabs + 模式 segmented + 简介 + 源/网页两块 */
function lvDetailHeaderHtml(s, si) {
    var season = s.seasons[si];
    var tabs = '';
    if (s.seasonCount > 1) {
        tabs = '<div class="lv-dt-seasons">' + s.seasons.map(function (x, i) {
            var cls = 'lv-dt-season' + (i === si ? ' active' : '') + (x.hasNative ? '' : ' web');
            return '<button type="button" data-si="' + i + '">'
                + lvSearchEsc(x.label + (x.episodes > 0 ? ' ' + x.episodes + '集' : ''))
                + '</button>';
        }).join('') + '</div>';
    }

    var hasWeb = !!(season.web && season.web.length);
    var mode = '<div class="lv-mode-tabs">'
        + '<button type="button" data-mode="src"' + (season.hasNative ? '' : ' disabled') + '>源播放</button>'
        + (hasWeb ? '<button type="button" data-mode="web">内嵌网页</button>' : '')
        + '</div>';

    var synopsis = '';
    try {
        var d = window.__lvLastDetail;
        var txt = d && d.vod_content ? String(d.vod_content).replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim() : '';
        if (txt) {
            synopsis = '<div class="lv-synopsis"><p>' + lvSearchEsc(txt.slice(0, 220)) + (txt.length > 220 ? '…' : '') + '</p></div>';
        }
    } catch (e) {}

    return '<div class="lv-detail-title-row">'
        + '<div class="lv-detail-title">' + lvSearchEsc(s.title) + '</div>'
        + '<div class="lv-detail-sub">共 ' + s.seasonCount + ' 季</div>'
        + '</div>'
        + tabs + mode + synopsis;
}

/** 网页面板：先列这一季有片的站点，点了再开内嵌浏览器 */
function lvWebPanelHtml(s, si) {
    var season = s.seasons[si];
    var sites = (season && season.web) || [];
    if (!sites.length) {
        return '<p class="lv-web-empty">这一季没有网页源。换一季，或去设置里加站点。</p>';
    }
    var rows = sites.map(function (w) {
        return '<button type="button" class="lv-web-row" data-web-code="' + lvSearchEsc(w.code) + '" data-web-id="' + lvSearchEsc(String(w.vod_id || '')) + '">'
            + '<span class="lv-web-name">' + lvSearchEsc(w.name) + '</span>'
            + '<span class="lv-web-go">打开 ↗</span>'
            + '</button>';
    }).join('');
    return '<div class="lv-web-head">在站点里看，选集和播放都在网页内完成</div>'
        + '<div class="lv-web-list">' + rows + '</div>'
        + '<p class="lv-web-tip">打不开就点网页右上角 ↗，交给系统浏览器。</p>';
}

function lvBindDetail(header, s, si, srcBody, webBody) {
    header.querySelectorAll('.lv-dt-season').forEach(function (b) {
        b.onclick = function () {
            var i = parseInt(b.getAttribute('data-si'), 10);
            var ctx = window.__lvDetailCtx;
            if (ctx && i !== ctx.si) lvOpenShowAt(ctx.index, i);
        };
    });
    header.querySelectorAll('.lv-mode-tabs button').forEach(function (b) {
        b.onclick = function () { lvSetDetailMode(b.getAttribute('data-mode')); };
    });
    webBody.querySelectorAll('.lv-web-row').forEach(function (b) {
        b.onclick = function () {
            var code = b.getAttribute('data-web-code');
            var id = b.getAttribute('data-web-id');
            var url = (window.LVWebSites && window.LVWebSites.siteOfCode) ? window.LVWebSites.siteOfCode(code) : '';
            if (!url) return;
            if (window.LVWebSites && typeof window.LVWebSites.openById === 'function') {
                window.LVWebSites.openById(url, id, s.title);
            }
        };
    });
}

function lvSetDetailMode(mode) {
    var ctx = window.__lvDetailCtx;
    if (!ctx) return;
    var srcBody = document.getElementById('lvDetailSrcBody');
    var webBody = document.getElementById('lvDetailWebBody');
    if (!srcBody || !webBody) return;
    if (mode === 'src' && !ctx.season.hasNative) mode = 'web';
    ctx.mode = mode;
    srcBody.style.display = mode === 'src' ? '' : 'none';
    webBody.style.display = mode === 'web' ? '' : 'none';
    var btns = document.querySelectorAll('#modalContent .lv-mode-tabs button');
    for (var i = 0; i < btns.length; i++) {
        var b = btns[i];
        if (b.getAttribute('data-mode') === mode) b.classList.add('active');
        else b.classList.remove('active');
    }
}

/** showDetails 渲染完（或只有网页）后，把详情页外壳套上去 */
function lvPaintDetail() {
    var ctx = window.__lvDetailCtx;
    if (!ctx) return;
    var s = ctx.show, si = ctx.si, season = ctx.season;
    var modal = document.getElementById('modal');
    var titleEl = document.getElementById('modalTitle');
    var contentEl = document.getElementById('modalContent');
    if (!modal || !titleEl || !contentEl) return;

    var srcHtml = contentEl.innerHTML;
    if (!season.hasNative) {
        srcHtml = '<p class="lv-web-empty">这一季没有源，用上面的「内嵌网页」看。</p>';
    }
    titleEl.innerHTML = '<span class="break-words">' + lvSearchEsc(s.title) + '</span>'
        + '<span class="text-sm font-normal text-gray-400 ml-2">共 ' + s.seasonCount + ' 季</span>';

    var header = document.createElement('div');
    header.className = 'lv-detail-head';
    header.innerHTML = lvDetailHeaderHtml(s, si);

    var srcBody = document.createElement('div');
    srcBody.id = 'lvDetailSrcBody';
    srcBody.className = 'lv-detail-body';
    srcBody.innerHTML = srcHtml;

    var webBody = document.createElement('div');
    webBody.id = 'lvDetailWebBody';
    webBody.className = 'lv-detail-body';
    webBody.innerHTML = lvWebPanelHtml(s, si);

    contentEl.innerHTML = '';
    contentEl.appendChild(header);
    contentEl.appendChild(srcBody);
    contentEl.appendChild(webBody);

    lvBindDetail(header, s, si, srcBody, webBody);
    lvSetDetailMode(ctx.mode);
    modal.classList.remove('hidden');
}


/** 图片加载失败：换成同一个占位框，别留破图标 */
function lvPosterFallback(img) {
    if (!img || !img.parentNode) return;
    var box = img.parentNode;
    img.style.display = 'none';
    if (box.querySelector('.lv-poster-ph-icon')) return;
    var d = document.createElement('div');
    d.className = 'lv-poster-ph-icon';
    d.innerHTML = '<svg viewBox="0 0 24 24" width="34" height="34" fill="none" stroke="#3f4757" stroke-width="1.6">'
        + '<rect x="2.5" y="5.5" width="19" height="13" rx="2.5"/><path d="M10 9.5l5 2.5-5 2.5z" fill="#3f4757" stroke="none"/></svg>';
    box.appendChild(d);
    try { img.onerror = null; } catch (e) {}
}

/**
 * 给没封面的组补图：先用已拿到的豆瓣结果，没有再问一次（有缓存）。
 * 只补前 12 组，避免为一张图打一堆请求。
 */
async function lvFillCovers(ranked, query, sugItems) {
    if (!ranked || !ranked.groups || !window.LVSearchRank) return;
    var need = ranked.groups.slice(0, 12).filter(function (g) { return !g.cover; });
    if (!need.length) return;
    var items = sugItems;
    if (items == null) {
        // 只有「这轮还没问过豆瓣」时才补一次；问过但空就直接走占位框，别重复打请求
        try { items = await window.LVSearchRank.suggest(query); } catch (e) { items = null; }
    }
    if (!items || !items.length) return;
    need.forEach(function (g) {
        var key = window.LVSearchRank.norm(g.best && g.best.vod_name);
        for (var i = 0; i < items.length; i++) {
            if (items[i].img && window.LVSearchRank.norm(items[i].title) === key) {
                g.cover = items[i].img;
                return;
            }
        }
    });
}

/**
 * 点开合并卡：并发探同名源，取集数最全的那个源再进详情。
 * 1.8 秒内没探完就直接用兜底项，不让人干等。
 */
function lvOpenSearchGroup(index) {
    var g = (window.LVSEARCH_GROUPS || [])[index];
    if (!g || !g.best) return;
    window.__lvPlayPic = g.cover || '';
    if (window.LVCover) window.LVCover.remember(g.best.vod_name || '', g.cover || '');
    if (!g.cands || g.cands.length < 2) {
        var b = g.best;
        if (typeof showDetails === 'function') showDetails(String(b.vod_id || ''), b.vod_name, String(b.source_code || ''));
        return;
    }
    if (typeof showLoading === 'function') showLoading();
    lvRichestCandidate(g).then(function (pick) {
        if (typeof hideLoading === 'function') hideLoading();
        var c = pick || g.best;
        if (typeof showDetails === 'function') showDetails(String(c.vod_id || ''), c.vod_name, String(c.source_code || c.code || ''));
    }).catch(function () {
        if (typeof hideLoading === 'function') hideLoading();
    });
}

function lvRichestCandidate(g) {
    return new Promise(function (resolve) {
        var srcMap = {};
        try { ((window.LVPlay && window.LVPlay.sources()) || []).forEach(function (s) { srcMap[s.id] = s; }); } catch (e) {}
        var cands = (g.cands || []).filter(function (c) {
            return !(window.LVWebSites && window.LVWebSites.isWeb && window.LVWebSites.isWeb(c.code));
        }).slice(0, 8);
        var best = null, done = 0, settled = false;
        function finish() {
            if (settled) return;
            settled = true;
            resolve(best ? best.cand : null);
        }
        cands.forEach(function (c) {
            var src = srcMap[c.code];
            if (!src || !window.LVPlay || typeof window.LVPlay.searchSource !== 'function') {
                done++;
                if (done >= cands.length) finish();
                return;
            }
            Promise.resolve()
                .then(function () { return window.LVPlay.searchSource(src, c.name); })
                .then(function (r) {
                    var n = (r && r.eps && r.eps.length) || 0;
                    if (n && (!best || n > best.eps)) best = { cand: c, eps: n };
                })
                .catch(function () {})
                .then(function () { done++; if (done >= cands.length) finish(); });
        });
        setTimeout(finish, 1800);
    });
}

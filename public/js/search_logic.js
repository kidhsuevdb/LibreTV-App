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
        
        const resultsArray = await Promise.all(searchPromises);
        
        resultsArray.forEach(results => {
            if (Array.isArray(results) && results.length > 0) {
                allResults = allResults.concat(results);
            }
        });

        // 3.9：网页源兜底。采集站优先，网页站后问；失败一律当空，不拖慢首屏。
        if (window.LVWebSites && typeof window.LVWebSites.enabled === 'function') {
            try {
                var sites = window.LVWebSites.enabled();
                if (sites.length) {
                    var webLists = await Promise.all(sites.map(function (site) {
                        return window.LVWebSites.search(site, query).catch(function () { return []; });
                    }));
                    webLists.forEach(function (arr) {
                        if (Array.isArray(arr) && arr.length) allResults = allResults.concat(arr);
                    });
                }
            } catch (eWeb) { console.warn('网页源搜索失败:', eWeb && eWeb.message); }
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
                return {
                    title: it.vod_name || '',
                    cover: g.cover || '',
                    best: it,
                    seasons: [{
                        season: 0, label: '', best: it, cands: g.cands || [],
                        cover: g.cover || '', sources: g.items || []
                    }],
                    seasonCount: 1, seasonLabels: [],
                    sources: (g.items || []).map(function (x) { return x.source_name || x.source_code || ''; }),
                    hasSeasons: false
                };
            });
        }
        window.LVSEARCH_SHOWS = shows;
        if (searchResultsCount) searchResultsCount.textContent = shows.length;
        resultsDiv.innerHTML = shows.map(function (s, i) { return lvShowCard(s, i); }).join('');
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

/* ========== 3.2.5：搜索结果卡片（同名合并 + 相关性排序） ========== */
function lvSearchEsc(s) {
    return String(s == null ? '' : s)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/**
 * 3.9：一部剧一条的卡片。
 * - 标题取第一季的原始剧名（去掉「第X季」）
 * - 「共 N 季」角标 + 各季小按钮（点了直接进那一季）
 * - 底部一行来源名（最多 3 个，多的写 +N）
 */
function lvShowCard(s, index) {
    var first = (s.seasons && s.seasons[0]) || null;
    var item = (first && first.best) || s.best || {};
    var name = lvSearchEsc(s.title || item.vod_name || '');
    var typeName = String(item.type_name || '');
    var year = String(item.vod_year || '');
    var remarks = lvSearchEsc(item.vod_remarks || '');
    var cover = String(s.cover || item.vod_pic || '');
    var hasCover = /^https?:/i.test(cover);
    var seasonCount = (s.seasons || []).length;

    var infoBadges = '';
    if (seasonCount > 1) infoBadges += '<span class="text-xs py-0.5 px-1.5 rounded bg-opacity-20 bg-emerald-500 text-emerald-300">共 ' + seasonCount + ' 季</span>';
    if (typeName) infoBadges += '<span class="text-xs py-0.5 px-1.5 rounded bg-opacity-20 bg-blue-500 text-blue-300">' + lvSearchEsc(typeName) + '</span>';
    if (year) infoBadges += '<span class="text-xs py-0.5 px-1.5 rounded bg-opacity-20 bg-purple-500 text-purple-300">' + lvSearchEsc(year) + '</span>';

    // 季按钮：最多 6 个，多了收成「+N」，点整卡还能看全部
    var seasonChips = '';
    if (seasonCount > 1) {
        var shown = (s.seasons || []).slice(0, 6);
        seasonChips = '<div class="flex flex-wrap gap-1 mt-1">' + shown.map(function (x, si) {
            return '<span class="lv-season-chip" onclick="event.stopPropagation();lvOpenSeason(' + index + ',' + si + ')" '
                + 'style="display:inline-block;background:#1b2130;border:1px solid #2d3748;border-radius:6px;'
                + 'padding:2px 8px;font-size:12px;line-height:18px;color:#cbd5e1;cursor:pointer">'
                + lvSearchEsc(x.label || ('第' + (si + 1) + '季')) + '</span>';
        }).join('') + (seasonCount > 6 ? '<span style="font-size:12px;color:#8892a6;padding:2px 4px">+' + (seasonCount - 6) + '</span>' : '') + '</div>';
    }

    var srcList = (s.sources || []).filter(function (v) { return !!v; });
    var srcText = srcList.slice(0, 3).join(' · ');
    if (srcList.length > 3) srcText += ' +' + (srcList.length - 3);
    var srcBadge = srcText
        ? '<span class="bg-[#222] text-xs px-1.5 py-0.5 rounded-full">' + lvSearchEsc(srcText) + '</span>'
        : '';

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

    return '<div class="card-hover bg-[#111] rounded-lg overflow-hidden cursor-pointer transition-all hover:scale-[1.02] h-full shadow-sm hover:shadow-md lv-search-card" '
        + 'onclick="if(typeof lvOpenShow === \'function\') lvOpenShow(' + index + ')">'
        + '<div class="flex h-full">'
        + poster
        + '<div class="p-2 flex flex-col flex-grow">'
        + '<div class="flex-grow">'
        + '<h3 class="font-semibold mb-2 break-words line-clamp-2" title="' + name + '">' + name + '</h3>'
        + '<div class="flex flex-wrap gap-1 mb-1">' + infoBadges + '</div>'
        + seasonChips
        + '<p class="text-gray-400 line-clamp-2 overflow-hidden mb-2 mt-1">' + remarks + '</p>'
        + '</div>'
        + '<div class="flex justify-between items-center mt-1 pt-1 border-t border-gray-800">'
        + '<div>' + srcBadge + '</div><div></div>'
        + '</div></div></div></div>';
}

/**
 * 点卡片：
 * - 只有一季 → 直接按原来的逻辑进详情（探最全的源）
 * - 多季 → 弹出季列表，选哪季进哪季
 */
function lvOpenShow(index) {
    var s = (window.LVSEARCH_SHOWS || [])[index];
    if (!s || !s.seasons || !s.seasons.length) return;
    if (s.seasons.length === 1) { lvOpenSeason(index, 0); return; }
    lvShowSeasonPicker(index);
}

/** 多季弹层：每行一季，右侧写这一季有哪些源。 */
function lvShowSeasonPicker(index) {
    var s = (window.LVSEARCH_SHOWS || [])[index];
    var modal = document.getElementById('modal');
    var titleEl = document.getElementById('modalTitle');
    var contentEl = document.getElementById('modalContent');
    if (!s || !modal || !titleEl || !contentEl) return;
    titleEl.innerHTML = '<span class="break-words">' + lvSearchEsc(s.title || '') + '</span>'
        + '<span class="text-sm font-normal text-gray-400 ml-2">共 ' + s.seasons.length + ' 季</span>';
    contentEl.innerHTML = '<div class="grid grid-cols-1 sm:grid-cols-2 gap-2">'
        + s.seasons.map(function (x, si) {
            var names = [];
            var seen = {};
            (x.sources || []).forEach(function (v) {
                var nm = v.name || v.source_name || '';
                if (!nm || seen[nm]) return;
                seen[nm] = 1;
                names.push(nm);
            });
            var srcTxt = names.join(' · ');
            return '<div class="flex items-center justify-between rounded-lg cursor-pointer" '
                + 'style="background:#151a24;border:1px solid #262d3a;padding:10px 12px" '
                + 'onclick="lvOpenSeason(' + index + ',' + si + ')">'
                + '<span style="font-weight:600">' + lvSearchEsc(x.label || ('第' + (si + 1) + '季')) + '</span>'
                + '<span style="font-size:12px;color:#8892a6;text-align:right;margin-left:8px">'
                + lvSearchEsc(srcTxt || '暂无来源') + '</span></div>';
        }).join('')
        + '</div>';
    modal.classList.remove('hidden');
}

/** 进某一季：沿用原来的「探最全源 → showDetails」。 */
function lvOpenSeason(index, si) {
    var s = (window.LVSEARCH_SHOWS || [])[index];
    if (!s || !s.seasons || !s.seasons[si]) return;
    var x = s.seasons[si];
    // 网页源：先进详情页（详情里会现抓分集；抓不到自动转内嵌浏览器）
    if (x.best && window.LVWebSites && window.LVWebSites.isWeb(x.best.source_code)) {
        if (typeof closeModal === 'function') { try { closeModal(); } catch (e0) {} }
        window.__lvPlayPic = x.cover || s.cover || '';
        if (typeof showDetails === 'function') {
            showDetails(String(x.best.vod_id || ''), x.best.vod_name, String(x.best.source_code || ''));
        }
        return;
    }
    var pic = x.cover || s.cover || '';
    window.__lvPlayPic = pic;
    if (window.LVCover) window.LVCover.remember((x.best && x.best.vod_name) || s.title || '', pic);
    if (typeof closeModal === 'function') { try { closeModal(); } catch (e) {} }
    var b = x.best || {};
    if (!x.cands || x.cands.length < 2) {
        if (typeof showDetails === 'function') showDetails(String(b.vod_id || ''), b.vod_name, String(b.source_code || ''));
        return;
    }
    if (typeof showLoading === 'function') showLoading();
    lvRichestCandidate({ cands: x.cands, best: b }).then(function (pick) {
        if (typeof hideLoading === 'function') hideLoading();
        var c = pick || b;
        if (typeof showDetails === 'function') showDetails(String(c.vod_id || ''), c.vod_name, String(c.source_code || c.code || ''));
    }).catch(function () {
        if (typeof hideLoading === 'function') hideLoading();
    });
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

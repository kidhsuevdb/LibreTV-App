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
        const searchPromises = selectedAPIs.map(async (apiId) => { // selectedAPIs from app_globals.js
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
        if (window.LVSearchRank) {
            try {
                var aliases = await window.LVSearchRank.loadAliases();
                var canon = window.LVSearchRank.aliasCanonicals(query, aliases);
                ranked = window.LVSearchRank.rank(query, allResults, canon);
                if (ranked.topTier >= 3) {
                    // 本地没有强匹配（如「哪吒2」）→ 问一次豆瓣，拿规范片名再排一次
                    const sug = await window.LVSearchRank.suggest(query);
                    if (sug && sug.length) ranked = window.LVSearchRank.rank(query, allResults, canon.concat(sug));
                }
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
        if (searchResultsCount) searchResultsCount.textContent = ranked.groups.length;
        resultsDiv.innerHTML = ranked.groups.map(function (g, i) { return lvSearchCard(g, i); }).join('');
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

function lvSearchCard(g, index) {
    var item = (g && g.best) || {};
    var name = lvSearchEsc(item.vod_name || '');
    var typeName = String(item.type_name || '');
    var year = String(item.vod_year || '');
    var remarks = lvSearchEsc(item.vod_remarks || '暂无介绍');
    var pic = String(item.vod_pic || '');
    var hasCover = /^https?:/i.test(pic);
    var sourceCount = (g.items || []).length;
    var sourceLabel = sourceCount > 1 ? (sourceCount + ' 源') : String(item.source_name || '');

    var infoBadges = '';
    if (typeName) infoBadges += '<span class="text-xs py-0.5 px-1.5 rounded bg-opacity-20 bg-blue-500 text-blue-300">' + lvSearchEsc(typeName) + '</span>';
    if (year) infoBadges += '<span class="text-xs py-0.5 px-1.5 rounded bg-opacity-20 bg-purple-500 text-purple-300">' + lvSearchEsc(year) + '</span>';
    if (g.badge) infoBadges += '<span class="text-xs py-0.5 px-1.5 rounded bg-opacity-20 bg-amber-500 text-amber-300">' + lvSearchEsc(g.badge) + '</span>';

    var srcBadge = sourceLabel
        ? '<span class="bg-[#222] text-xs px-1.5 py-0.5 rounded-full">' + lvSearchEsc(sourceLabel) + '</span>'
        : '';

    var cover = hasCover
        ? '<div class="relative flex-shrink-0 search-card-img-container">'
            + '<img src="' + lvSearchEsc(pic) + '" alt="' + name + '" class="h-full w-full object-cover transition-transform hover:scale-110" '
            + 'onerror="this.onerror=null; this.src=\'https://via.placeholder.com/300x450?text=无封面\'; this.classList.add(\'object-contain\');" loading="lazy">'
            + '<div class="absolute inset-0 bg-gradient-to-r from-black/30 to-transparent"></div></div>'
        : '';

    return '<div class="card-hover bg-[#111] rounded-lg overflow-hidden cursor-pointer transition-all hover:scale-[1.02] h-full shadow-sm hover:shadow-md lv-search-card" '
        + 'onclick="if(typeof lvOpenSearchGroup === \'function\') lvOpenSearchGroup(' + index + ')">'
        + '<div class="flex h-full">'
        + cover
        + '<div class="p-2 flex flex-col flex-grow">'
        + '<div class="flex-grow">'
        + '<h3 class="font-semibold mb-2 break-words line-clamp-2 ' + (hasCover ? '' : 'text-center') + '" title="' + name + '">' + name + '</h3>'
        + '<div class="flex flex-wrap ' + (hasCover ? '' : 'justify-center') + ' gap-1 mb-2">' + infoBadges + '</div>'
        + '<p class="text-gray-400 line-clamp-2 overflow-hidden ' + (hasCover ? '' : 'text-center') + ' mb-2">' + remarks + '</p>'
        + '</div>'
        + '<div class="flex justify-between items-center mt-1 pt-1 border-t border-gray-800">'
        + '<div>' + srcBadge + '</div><div></div>'
        + '</div></div></div></div>';
}

/**
 * 点开合并卡：并发探同名源，取集数最全的那个源再进详情。
 * 1.8 秒内没探完就直接用兜底项，不让人干等。
 */
function lvOpenSearchGroup(index) {
    var g = (window.LVSEARCH_GROUPS || [])[index];
    if (!g || !g.best) return;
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
        var cands = (g.cands || []).slice(0, 8);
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

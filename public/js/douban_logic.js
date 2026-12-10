console.log('douban_logic.js loaded');

// Fisher-Yates (aka Knuth) Shuffle
function shuffleArray(array) {
    for (let i = array.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [array[i], array[j]] = [array[j], array[i]];
    }
}

// Helper function for caching Douban API data
async function fetchAndCacheDoubanData(cacheKey, fetchFn, ...fetchArgs) {
    try {
        const cachedData = sessionStorage.getItem(cacheKey);
        if (cachedData) {
            console.log("豆瓣首页：从缓存加载", cacheKey);
            // Ensure the loading overlay/message for the specific section is cleared if data is from cache
            // This might need to be handled where renderCategoryGridCards is called or before it.
            return JSON.parse(cachedData);
        }
    } catch (e) {
        console.error("豆瓣首页：读取缓存失败", cacheKey, e);
        sessionStorage.removeItem(cacheKey); // Remove corrupted cache entry
    }

    // Show loading specific to this fetch, if not already handled by caller
    // console.log("豆瓣首页：从API获取", cacheKey);
    const data = await fetchFn(...fetchArgs); // Call the original fetch function

    if (data && data.subjects) { // Only cache successful responses with data
        try {
            sessionStorage.setItem(cacheKey, JSON.stringify(data));
            console.log("豆瓣首页：已缓存", cacheKey);
        } catch (e) {
            console.error("豆瓣首页：写入缓存失败", cacheKey, e);
            // Consider clearing some old cache items if storage is full (e.g., LRU strategy)
            // For now, just log the error. A more robust solution might involve checking e.name === 'QuotaExceededError'
        }
    }
    return data;
}

// Global state variables related to Douban functionality
window.defaultMovieTags = ['热门', '最新', '经典', '豆瓣高分', '冷门佳片', '华语', '欧美', '韩国', '日本', '动作', '喜剧', '爱情', '科幻', '悬疑', '恐怖', '治愈'];
window.defaultTvTags = ['热门', '美剧', '英剧', '韩剧', '日剧', '国产剧', '港剧', '日本动画', '综艺', '纪录片'];

window.movieTags = [];
window.tvTags = [];

const movieChartNames = {
    'Top250电影': { tag: '豆瓣高分', sort: 'rank' },
    '正在热映': { tag: '热门', sort: 'recommend' },
    '即将上映': { tag: '最新', sort: 'time' },
    '新片榜': { tag: '最新', sort: 'recommend' },
    '口碑榜': { tag: '豆瓣高分', sort: 'recommend' },
    '近期高分电影': { tag: '豆瓣高分', sort: 'time' },
    '经典动作大片': { tag: '动作', sort: 'rank' },
    '热门科幻电影': { tag: '科幻', sort: 'recommend' },
    '冷门佳片精选': { tag: '冷门佳片', sort: 'rank' },
    '最新华语电影': { tag: '华语', sort: 'time' }
};

const tvChartNames = {
    '热门剧集综合榜': { tag: '热门', sort: 'rank' },
    '高分热门美剧': { tag: '美剧', sort: 'rank' },
    '近期日剧新作': { tag: '日剧', sort: 'time' },
    '经典纪录片': { tag: '纪录片', sort: 'rank' },
    '国产剧集精选': { tag: '国产剧', sort: 'recommend' },
    '高分日本动画': { tag: '日本动画', sort: 'rank'}
};

window.doubanMovieTvCurrentSwitch = 'movie'; // This might be primarily for search page filters now
window.doubanCurrentTag = '热门'; // Represents the currently active tag for category view

// New structure for homepage top navigation tags
window.homepageTopNavTags = []; // To be populated in initDouban or a dedicated function

// For Category View
window.currentCategoryViewTag = '';
window.currentCategoryViewType = '';
window.currentCategoryPageStart = 0;
window.categoryItemsPerPage = 20; // Adjusted to 20 as per user observation for better infinite scroll
window.isLoadingCategoryItems = false;
window.noMoreCategoryItems = false;
window.currentCategorySourceConfig = null; // To store source config for category view

// For Home Page Waterfall
window.homePageActiveTags = []; 
window.homePageCurrentTagIndex = 0;
window.homePageItemsPerTag = 20; 
window.homePageTagsPerBatch = 2; 
window.isLoadingHomePageItems = false;
window.noMoreHomePageTags = false;

// --- Old Douban Search Filter Logic (for dropdowns) is now removed ---
// The new button-based filters on the search page are handled by douban_filters.js


function loadUserTags() {
    try {
        const savedMovieTags = localStorage.getItem('userMovieTags');
        window.movieTags = savedMovieTags ? JSON.parse(savedMovieTags) : [...window.defaultMovieTags];
        const savedTvTags = localStorage.getItem('userTvTags');
        window.tvTags = savedTvTags ? JSON.parse(savedTvTags) : [...window.defaultTvTags];
    } catch (e) {
        console.error('加载标签失败：', e);
        window.movieTags = [...window.defaultMovieTags]; 
        window.tvTags = [...window.defaultTvTags];
    }
}

function saveUserTags() {
    try {
        localStorage.setItem('userMovieTags', JSON.stringify(window.movieTags));
        localStorage.setItem('userTvTags', JSON.stringify(window.tvTags));
    } catch (e) { 
        console.error('保存标签失败：', e); 
        if (typeof showToast === 'function') showToast('保存标签失败', 'error'); 
    }
}

async function loadNextBatchOfHomePageTags() {
    const homePage = document.getElementById('page-home');
    if (!homePage || homePage.classList.contains('hidden')) {
        window.isLoadingHomePageItems = false; 
        return;
    }
    if (window.isLoadingHomePageItems || window.noMoreHomePageTags) return;

    window.isLoadingHomePageItems = true;
    const recommendationsContainer = document.getElementById('douban-recommendations-container');
    if (!recommendationsContainer) {
        window.isLoadingHomePageItems = false; 
        return;
    }

    let bottomSpinner = document.getElementById('home-page-bottom-spinner');
    if (window.homePageCurrentTagIndex > 0 && !window.noMoreHomePageTags) {
        if (!bottomSpinner) {
            bottomSpinner = document.createElement('div');
            bottomSpinner.id = 'home-page-bottom-spinner';
            bottomSpinner.className = 'col-span-full text-center py-4';
            recommendationsContainer.appendChild(bottomSpinner);
        }
        bottomSpinner.innerHTML = '<p class="text-gray-400">正在加载更多推荐...</p>';
        bottomSpinner.style.display = 'block';
    }

    for (let i = 0; i < window.homePageTagsPerBatch; i++) {
        if (window.homePageCurrentTagIndex >= window.homePageActiveTags.length) {
            window.noMoreHomePageTags = true;
            break;
        }

        const tagConfig = window.homePageActiveTags[window.homePageCurrentTagIndex];
        window.homePageCurrentTagIndex++;

        const section = document.createElement('div');
        section.className = 'home-tag-section py-4';
        const titleContainer = document.createElement('div');
        titleContainer.className = 'flex justify-between items-center px-1 mb-3';
        const titleElement = document.createElement('h2');
        titleElement.className = 'text-xl font-semibold text-white';
        titleElement.textContent = tagConfig.title;
        titleContainer.appendChild(titleElement);
        
        // "更多" button logic - only show if not a chart or if chart has a category view equivalent
        if (!tagConfig.isChart || (tagConfig.isChart && tagConfig.typeForCatView)) {
            const moreButton = document.createElement('button');
            moreButton.className = 'text-sm text-pink-400 hover:text-pink-300 transition-colors';
            moreButton.innerHTML = '更多 &rarr;';
            moreButton.onclick = () => {
                // For charts, typeForCatView should be the genre name like "剧情"
                // For other tags, tagConfig.type is usually '电影' or '电视剧' or a specific content type like '动画'
                const categoryTypeForView = tagConfig.isChart ? tagConfig.typeForCatView : (tagConfig.typeForCatView || tagConfig.type);
                navigateToCategoryView(tagConfig.title, categoryTypeForView, tagConfig);
            };
            titleContainer.appendChild(moreButton);
        }

        section.appendChild(titleContainer);

        const carouselContainer = document.createElement('div');
        carouselContainer.className = 'carousel-container overflow-x-auto pb-2';
        const carouselTrack = document.createElement('div');
        carouselTrack.className = 'carousel-track flex space-x-3';
        carouselContainer.appendChild(carouselTrack);
        section.appendChild(carouselContainer);
        
        if (bottomSpinner && recommendationsContainer.contains(bottomSpinner)) {
            recommendationsContainer.insertBefore(section, bottomSpinner);
        } else {
            recommendationsContainer.appendChild(section);
        }
        carouselTrack.innerHTML = `<div class="text-gray-400 p-4">正在加载 ${tagConfig.title}...</div>`;

        let data = null;
        if (tagConfig.listKey) {
            const snapSubjects = subjectsFromSnapshot(tagConfig.listKey);
            if (snapSubjects) data = { subjects: snapSubjects };
        }
        if (!data) {
            // let fetchPromise; // fetchPromise will be assigned directly by fetchAndCacheDoubanData
            const useOnlyOldApi = localStorage.getItem('doubanApiMode') !== 'true'; // Default to old API
            let cacheKeyPrefix = `doubanCache_home_${tagConfig.title.replace(/[^a-zA-Z0-9]/g, '')}_`;

            if (tagConfig.isChart) {
                console.log(`[Home Page Waterfall] Preparing chart for "${tagConfig.title}" (Genre: ${tagConfig.chartGenreName})`);
                const chartCacheKey = `${cacheKeyPrefix}chart_${tagConfig.chartGenreName}_${window.homePageItemsPerTag}`;
                data = await fetchAndCacheDoubanData(chartCacheKey, fetchDoubanChartTopList, tagConfig.chartGenreName, { limit: window.homePageItemsPerTag });
            } else if (!useOnlyOldApi && tagConfig.useNewApi && tagConfig.apiParams) {
                const paramsForFetch = { ...tagConfig.apiParams, start: '0' };
                // Sanitize cache key from paramsForFetch object
                const paramsString = JSON.stringify(paramsForFetch, Object.keys(paramsForFetch).sort());
                const newApiCacheKey = `${cacheKeyPrefix}new_${paramsString.replace(/[^a-zA-Z0-9]/g, '')}`;
                console.log(`[Home Page Waterfall] Preparing New API fetch for "${tagConfig.title}"`);
                data = await fetchAndCacheDoubanData(newApiCacheKey, fetchNewDoubanSearch, paramsForFetch);
            } else {
                const doubanApiBase = 'https://movie.douban.com';
                let oldApiType = tagConfig.type;
                let oldApiTag = tagConfig.apiTag;
                let oldApiSort = tagConfig.apiSort;

                if (useOnlyOldApi && tagConfig.useNewApi && tagConfig.apiParams) {
                    let determinedType = 'movie';
                    const typeHint = tagConfig.typeForCatView || (tagConfig.apiParams ? tagConfig.apiParams.tags : '');
                    if (typeHint === '电影') determinedType = 'movie';
                    else if (typeHint === '电视剧') determinedType = 'tv';
                    else if (typeHint === '动画') determinedType = 'movie';
                    else if (typeHint === '综艺') determinedType = 'tv';
                    else if (typeHint === '纪录片') determinedType = 'movie';
                    else if (typeHint === '短片') determinedType = 'movie';
                    oldApiType = determinedType;
                    if (tagConfig.apiParams.genres) oldApiTag = tagConfig.apiParams.genres;
                    else if (tagConfig.apiParams.countries) oldApiTag = tagConfig.apiParams.countries;
                    else if (tagConfig.apiParams.tags) oldApiTag = tagConfig.apiParams.tags;
                    else oldApiTag = tagConfig.title;
                    const sortMap = { 'T': 'recommend', 'R': 'time', 'S': 'rank' };
                    const newApiSortParam = tagConfig.apiParams.sort || tagConfig.apiSort;
                    oldApiSort = sortMap[newApiSortParam] || (['recommend', 'time', 'rank'].includes(newApiSortParam) ? newApiSortParam : 'recommend');
                }

                const targetUrl = `${doubanApiBase}/j/search_subjects?type=${oldApiType}&tag=${encodeURIComponent(oldApiTag)}&sort=${oldApiSort}&page_limit=${window.homePageItemsPerTag}&page_start=0`;
                const oldApiCacheKey = `${cacheKeyPrefix}old_${encodeURIComponent(targetUrl)}`;
                console.log(`[Home Page Waterfall] (${useOnlyOldApi ? 'Old API Mode Fallback' : 'Old API Config'}) Preparing Old API fetch for section "${tagConfig.title}" (tag: ${oldApiTag}, type: ${oldApiType}, sort: ${oldApiSort})`);
                data = await fetchAndCacheDoubanData(oldApiCacheKey, fetchDoubanData, targetUrl);
            }
        }

        if (data && data.subjects && data.subjects.length) {
            data.subjects = dedupeHomeSubjects(data.subjects);
        }
        
        try {
            // data is already awaited from fetchAndCacheDoubanData
            if (data && data.subjects && data.subjects.length > 0) {
                if (typeof renderDoubanCardsAsCarousel === 'function') {
                    renderDoubanCardsAsCarousel(data, carouselTrack, tagConfig.type, tagConfig.apiTag);
                } else {
                    console.error('renderDoubanCardsAsCarousel function not found');
                    carouselTrack.innerHTML = `<div class="text-red-400 p-4">UI Error</div>`;
                }
            } else {
                carouselTrack.innerHTML = `<div class="text-gray-400 p-4">${tagConfig.title}: 暂无内容</div>`;
            }
        } catch (error) {
            console.error(`处理豆瓣首页数据失败 (Title: ${tagConfig.title}):`, error);
            carouselTrack.innerHTML = `<div class="text-red-400 p-4">❌ 加载 ${tagConfig.title} 失败</div>`;
        }
    } // End for loop
    
    if (bottomSpinner) { 
        if (window.noMoreHomePageTags) {
            bottomSpinner.innerHTML = '<p class="text-gray-500">已加载全部推荐内容</p>';
        } else {
            bottomSpinner.style.display = 'none';
        }
    }
    if (window.noMoreHomePageTags && !bottomSpinner && recommendationsContainer.querySelector('.home-tag-section')) {
        if (!recommendationsContainer.querySelector('.all-loaded-message')) {
            const endMsg = document.createElement('p');
            endMsg.className = 'text-center text-gray-500 py-8 col-span-full all-loaded-message';
            endMsg.textContent = '已加载全部推荐内容';
            recommendationsContainer.appendChild(endMsg);
        }
    }
    window.isLoadingHomePageItems = false;

    // Check if content is scrollable after loading. If not, and more tags exist, load more.
    // This fixes the issue on large screens where initial content doesn't fill the viewport.
    // Use a timeout to allow the DOM to update before checking the height.
    setTimeout(() => {
        const isScrollable = document.documentElement.scrollHeight > document.documentElement.clientHeight;
        if (!isScrollable && !window.noMoreHomePageTags && !window.isLoadingHomePageItems) {
            console.log("Content is not scrollable, loading next batch of home page tags...");
            loadNextBatchOfHomePageTags();
        }
    }, 100); // 100ms delay should be enough for rendering
}

function initHomePageDoubanContent() {
    // 首页信号流接管时不渲染旧的 tag 分栏（见 maintenance/60-首页与筛选错位-规格.md）
    if (window.LV_FEED_HOME && window.LV_FEED_HOME.enabled) return;
    const recommendationsContainer = document.getElementById('douban-recommendations-container');
    if (!recommendationsContainer) return;
    recommendationsContainer.innerHTML = ''; 

    if (localStorage.getItem('doubanEnabled') !== 'true') {
        recommendationsContainer.innerHTML = '<p class="text-center text-gray-500 py-8">豆瓣推荐已关闭。请在设置中开启。</p>';
        return;
    }

    // 占位：避免 remote_bundle 的 ensureDoubanHome 误判“首页为空”而重复初始化
    recommendationsContainer.innerHTML = '<div class="text-center text-gray-500 py-6">正在准备今日推荐…</div>';

    // 先拿榜单快照（拿不到就回落实时接口），再渲染
    loadChartsSnapshot().then(() => {
        recommendationsContainer.innerHTML = '';
        window.homePageActiveTags = buildHomeSections();
        window.homePageCurrentTagIndex = 0;
        window.noMoreHomePageTags = false;
        window.isLoadingHomePageItems = false;
        window.homeSeenIds = {};

        const oldSpinner = document.getElementById('home-page-bottom-spinner');
        if (oldSpinner) oldSpinner.remove();
        const oldAll = recommendationsContainer.querySelector('.all-loaded-message');
        if (oldAll) oldAll.remove();

        if (!window.homePageActiveTags.length) {
            recommendationsContainer.innerHTML = '<p class="text-center text-gray-500 py-8">暂无可推荐的豆瓣内容分类。</p>';
            return;
        }
        // 8 个豆瓣行 + 今日新片 = 9 行，一次渲染完，去掉无限下拉
        window.homePageTagsPerBatch = window.homePageActiveTags.length;
        loadNextBatchOfHomePageTags();
    });
}

/* ================= 首页板块：固定 3 行 + 每日轮换 6 行 ================= */

const HOME_FIXED_SECTIONS = [
    { key: 'new_movie', title: '新片榜', tag: '最新', sort: 'recommend', type: 'movie' },
    { key: 'hot_movie', title: '热门推荐', tag: '热门', sort: 'recommend', type: 'movie' }
];

const HOME_ROTATING_POOL = [
    { key: 'top250', title: '豆瓣高分', tag: '豆瓣高分', sort: 'rank', type: 'movie' },
    { key: 'word_of_mouth', title: '口碑榜', tag: '豆瓣高分', sort: 'recommend', type: 'movie' },
    { key: 'classic', title: '经典', tag: '经典', sort: 'recommend', type: 'movie' },
    { key: 'cold_gem', title: '冷门佳片精选', tag: '冷门佳片', sort: 'rank', type: 'movie' },
    { key: 'chinese', title: '华语电影', tag: '华语', sort: 'time', type: 'movie' },
    { key: 'american', title: '美国电影', tag: '美国', sort: 'rank', type: 'movie' },
    { key: 'japanese', title: '日本电影', tag: '日本', sort: 'rank', type: 'movie' },
    { key: 'korean', title: '韩国电影', tag: '韩国', sort: 'rank', type: 'movie' },
    { key: 'british', title: '英国电影', tag: '英国', sort: 'rank', type: 'movie' },
    { key: 'french', title: '法国电影', tag: '法国', sort: 'rank', type: 'movie' },
    { key: 'german', title: '德国电影', tag: '德国', sort: 'rank', type: 'movie' },
    { key: 'italian', title: '意大利电影', tag: '意大利', sort: 'rank', type: 'movie' },
    { key: 'spanish', title: '西班牙电影', tag: '西班牙', sort: 'rank', type: 'movie' },
    { key: 'indian', title: '印度电影', tag: '印度', sort: 'rank', type: 'movie' },
    { key: 'thai', title: '泰国电影', tag: '泰国', sort: 'rank', type: 'movie' },
    { key: 'wuxia', title: '武侠电影', tag: '武侠', sort: 'rank', type: 'movie' },
    { key: 'fantasy', title: '奇幻电影', tag: '奇幻', sort: 'rank', type: 'movie' },
    { key: 'adventure', title: '冒险电影', tag: '冒险', sort: 'rank', type: 'movie' },
    { key: 'war', title: '战争电影', tag: '战争', sort: 'rank', type: 'movie' },
    { key: 'thriller', title: '惊悚电影', tag: '惊悚', sort: 'rank', type: 'movie' },
    { key: 'family', title: '家庭电影', tag: '家庭', sort: 'rank', type: 'movie' },
    { key: 'scifi', title: '科幻电影', tag: '科幻', sort: 'rank', type: 'movie' },
    { key: 'comedy', title: '喜剧电影', tag: '喜剧', sort: 'rank', type: 'movie' },
    { key: 'action', title: '动作电影', tag: '动作', sort: 'rank', type: 'movie' },
    { key: 'suspense', title: '悬疑电影', tag: '悬疑', sort: 'rank', type: 'movie' },
    { key: 'romance', title: '爱情电影', tag: '爱情', sort: 'rank', type: 'movie' },
    { key: 'horror', title: '恐怖电影', tag: '恐怖', sort: 'rank', type: 'movie' },
    { key: 'crime', title: '犯罪电影', tag: '犯罪', sort: 'rank', type: 'movie' },
    { key: 'drama', title: '剧情电影', tag: '剧情', sort: 'rank', type: 'movie' },
    { key: 'animation', title: '动画电影', tag: '动画', sort: 'rank', type: 'movie' },
    { key: 'documentary', title: '纪录片', tag: '纪录片', sort: 'rank', type: 'movie' },
    { key: 'short', title: '精选短片', tag: '短片', sort: 'rank', type: 'movie' },
    { key: 'hot_tv', title: '热门剧集', tag: '热门', sort: 'rank', type: 'tv' },
    { key: 'chinese_tv', title: '国产剧', tag: '国产剧', sort: 'recommend', type: 'tv' },
    { key: 'american_tv', title: '美剧', tag: '美剧', sort: 'rank', type: 'tv' },
    { key: 'british_tv', title: '英剧', tag: '英剧', sort: 'rank', type: 'tv' },
    { key: 'korean_tv', title: '韩剧', tag: '韩剧', sort: 'rank', type: 'tv' },
    { key: 'japanese_tv', title: '日剧', tag: '日剧', sort: 'rank', type: 'tv' },
    { key: 'hk_tv', title: '港剧', tag: '港剧', sort: 'rank', type: 'tv' },
    { key: 'anime_tv', title: '日本动画', tag: '日本动画', sort: 'rank', type: 'tv' },
    { key: 'variety', title: '综艺', tag: '综艺', sort: 'rank', type: 'tv' },
    { key: 'documentary_tv', title: '纪录片剧集', tag: '纪录片', sort: 'rank', type: 'tv' }
];

const CHARTS_MIRRORS = [
    'https://raw.githubusercontent.com/kidhsuevdb/LibreTV-App/main/remote/charts.json?t=',
    'https://ghfast.top/https://raw.githubusercontent.com/kidhsuevdb/LibreTV-App/main/remote/charts.json?t=',
    'https://gh-proxy.com/https://raw.githubusercontent.com/kidhsuevdb/LibreTV-App/main/remote/charts.json?t='
];

function bjDateString() {
    const now = new Date();
    const bj = new Date(now.getTime() + 8 * 3600 * 1000);
    return bj.toISOString().slice(0, 10);
}

function bjDayIndex() {
    const d = bjDateString().split('-');
    return Math.floor(Date.UTC(Number(d[0]), Number(d[1]) - 1, Number(d[2])) / 86400000);
}

// 固定种子洗牌：同一天所有设备拿到的顺序一致，换天自动变
function seededShuffle(list, seed) {
    const a = list.slice();
    let state = seed >>> 0;
    for (let i = a.length - 1; i > 0; i--) {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        const j = state % (i + 1);
        const tmp = a[i];
        a[i] = a[j];
        a[j] = tmp;
    }
    return a;
}

function buildHomeSections() {
    const pool = seededShuffle(HOME_ROTATING_POOL, 20260701);
    const len = pool.length;
    const start = ((bjDayIndex() * 6) % len + len) % len;
    const picked = [];
    for (let i = 0; i < 6 && i < len; i++) picked.push(pool[(start + i) % len]);
    return HOME_FIXED_SECTIONS.concat(picked).map(function (s) {
        return {
            key: s.key,
            listKey: s.key,
            title: s.title,
            tag: s.tag,
            type: s.type,
            apiTag: s.tag,
            apiSort: s.sort,
            useNewApi: false
        };
    });
}

function readChartsCache() {
    try {
        const day = localStorage.getItem('chartsDay');
        const raw = localStorage.getItem('chartsJson');
        if (day === bjDateString() && raw) return JSON.parse(raw);
    } catch (e) {}
    return null;
}

function saveChartsCache(data) {
    window.__charts = data;
    try {
        localStorage.setItem('chartsDay', bjDateString());
        localStorage.setItem('chartsJson', JSON.stringify(data));
    } catch (e) {
        console.warn('榜单快照缓存失败', e);
    }
}

// 取当天的 remote/charts.json；当天已缓存就直接用
function fetchChartsRemote() {
    // 优先用 remote_bundle 的原生 HTTP（带 ghfast / gh-proxy 镜像），WebView 直连 GitHub 常被墙
    if (window.LibreTVRemote && typeof window.LibreTVRemote.getJSON === 'function') {
        return window.LibreTVRemote.getJSON('charts.json', 6000, { newest: true, wait: 6000 });
    }
    return new Promise(function (resolve) {
        let done = false;
        const got = [];
        function finish() {
            if (done) return;
            done = true;
            let best = null;
            for (let i = 0; i < got.length; i++) {
                if (!best || String(got[i].date || '') > String(best.date || '')) best = got[i];
            }
            resolve(best || null);
        }
        CHARTS_MIRRORS.forEach(function (base) {
            const ctl = new AbortController();
            const timer = setTimeout(function () { ctl.abort(); }, 6000);
            fetch(base + Date.now(), { signal: ctl.signal })
                .then(function (r) { return r.ok ? r.json() : null; })
                .then(function (j) { if (j && j.lists && j.subjects) got.push(j); })
                .catch(function () {})
                .then(function () {
                    clearTimeout(timer);
                    if (got.length) finish();
                });
        });
        setTimeout(finish, 6500);
    });
}

function loadChartsSnapshot() {
    if (window.__charts && String(window.__charts.date || '') === bjDateString()) {
        return Promise.resolve(window.__charts);
    }
    const cached = readChartsCache();
    if (cached && cached.lists) {
        window.__charts = cached;
        return Promise.resolve(cached);
    }
    return fetchChartsRemote().then(function (data) {
        if (data && data.lists && data.subjects) {
            saveChartsCache(data);
            return data;
        }
        return null;
    }).catch(function (e) {
        console.warn('榜单快照获取失败，回落实时接口', e);
        return null;
    });
}

function subjectsFromSnapshot(key) {
    const snap = window.__charts;
    if (!snap || !snap.lists || !snap.subjects) return null;
    const list = snap.lists[key];
    if (!list || !list.ids || !list.ids.length) return null;
    const out = [];
    for (let i = 0; i < list.ids.length; i++) {
        const s = snap.subjects[list.ids[i]];
        if (s) out.push({ id: list.ids[i], title: s.t, rate: s.r, cover: s.c });
    }
    return out.length ? out : null;
}

// 从 sessionStorage 恢复首页 HTML 后，按钮的事件监听会丢，重新绑一次
function rebindHomeSectionButtons() {
    const container = document.getElementById('douban-recommendations-container');
    const tags = window.homePageActiveTags || [];
    if (!container || !tags.length) return;
    const sections = container.querySelectorAll('.home-tag-section');
    for (let i = 0; i < sections.length; i++) {
        const titleEl = sections[i].querySelector('h2');
        const btn = sections[i].querySelector('button');
        if (!titleEl || !btn) continue;
        const title = titleEl.textContent;
        let cfg = null;
        for (let j = 0; j < tags.length; j++) {
            if (tags[j].title === title) { cfg = tags[j]; break; }
        }
        if (!cfg) continue;
        btn.onclick = function () {
            navigateToCategoryView(cfg.title, cfg.typeForCatView || cfg.type, cfg);
        };
    }
}

function dedupeHomeSubjects(subjects) {
    const seen = window.homeSeenIds || (window.homeSeenIds = {});
    const out = [];
    for (let i = 0; i < subjects.length; i++) {
        const item = subjects[i];
        const id = String(item.id || item.title || '');
        if (!id || seen[id]) continue;
        seen[id] = 1;
        out.push(item);
    }
    return out;
}

function initDouban(options = {}) { 
    console.log('[DoubanInit] Initializing Douban with options:', options);
    
    const initialState = options.initialState || null;
    const isFirstLoadOrForceMain = !sessionStorage.getItem('doubanState') && !initialState || options.forceMainView;

    if (initialState && !options.forceMainView) { // 只有在有 initialState 且不是 forceMainView 时才使用它
        window.doubanMovieTvCurrentSwitch = initialState.doubanType || 'movie';
        window.doubanCurrentTag = initialState.selectedTag || '热门';
    } else {
        const storedDoubanStateStr = sessionStorage.getItem('doubanState');
        if (storedDoubanStateStr && !options.forceMainView) { // 只有在有 storedState 且不是 forceMainView 时才使用它
            try {
                const storedState = JSON.parse(storedDoubanStateStr);
                window.doubanMovieTvCurrentSwitch = storedState.doubanType || 'movie';
                window.doubanCurrentTag = storedState.selectedTag || '热门';
            } catch (e) { 
                window.doubanMovieTvCurrentSwitch = 'movie';
                window.doubanCurrentTag = isFirstLoadOrForceMain ? '__HOME__' : '热门'; // 默认或强制首页时用特殊标记
            }
        } else { // 首次加载，或强制主页，或没有有效 storedState
            window.doubanMovieTvCurrentSwitch = 'movie'; // 保持这个默认，因为 initHomePageDoubanContent 依赖它
            window.doubanCurrentTag = isFirstLoadOrForceMain ? '__HOME__' : '热门'; // 默认或强制首页时用特殊标记
        }
    }

    const doubanToggle = document.getElementById('doubanToggle');
    if (doubanToggle) {
        const isEnabled = localStorage.getItem('doubanEnabled') === 'true';
        doubanToggle.checked = isEnabled;
        const toggleBg = doubanToggle.nextElementSibling;
        const toggleDot = toggleBg ? toggleBg.nextElementSibling : null;
        if (toggleBg && toggleDot) {
            if (isEnabled) { 
                toggleBg.classList.add('bg-pink-600'); 
                toggleDot.classList.add('translate-x-6'); 
            } else {
                toggleBg.classList.remove('bg-pink-600');
                toggleDot.classList.remove('translate-x-6');
            }
            doubanToggle.addEventListener('change', function(e) {
                const isChecked = e.target.checked;
                localStorage.setItem('doubanEnabled', isChecked);
                if (isChecked) {
                    toggleBg.classList.add('bg-pink-600');
                    toggleDot.classList.add('translate-x-6');
                } else {
                    toggleBg.classList.remove('bg-pink-600');
                    toggleDot.classList.remove('translate-x-6');
                }
                sessionStorage.removeItem('homePageState');
                for (let i = 0; i < sessionStorage.length; i++) {
                    const key = sessionStorage.key(i);
                    if (key && key.startsWith('douban_api_cache_')) {
                        sessionStorage.removeItem(key);
                        i--; 
                    }
                }
                initHomePageDoubanContent(); 
            });
        }
    }

    loadUserTags(); 

    const newApiSortMap = { '热度': 'T', '时间': 'R', '评分': 'S' };
    const contentTypesForTags = ['电影', '电视剧', '综艺', '动画', '纪录片', '短片'];
    const commonGenres = ['喜剧', '爱情', '动作', '科幻', '悬疑', '犯罪', '惊悚', '恐怖']; 
    const commonCountries = ['中国大陆', '美国', '香港', '日本', '韩国', '英国', '法国']; 

    window.homepageTopNavTags = [];

    contentTypesForTags.forEach(ct => {
        window.homepageTopNavTags.push({ title: ct, typeForCatView: ct, useNewApi: true, apiParams: { tags: ct, sort: newApiSortMap['评分'] } });
    });

    contentTypesForTags.forEach(ct => {
        if (['综艺', '纪录片', '短片'].includes(ct)) return; 
        commonGenres.forEach(genre => {
            if (ct === '动画' && genre === '动画') return;
            window.homepageTopNavTags.push({ title: `${genre}${ct}`, typeForCatView: ct, useNewApi: true, apiParams: { tags: ct, genres: genre, sort: newApiSortMap['热度'] } });
        });
    });

    contentTypesForTags.forEach(ct => {
         if (['综艺', '纪录片', '短片'].includes(ct)) return; 
        commonCountries.forEach(country => {
            window.homepageTopNavTags.push({ title: `${country}${ct}`, typeForCatView: ct, useNewApi: true, apiParams: { tags: ct, countries: country, sort: newApiSortMap['热度'] } });
        });
    });
    
    window.homepageTopNavTags.push({ title: '豆瓣高分电影', typeForCatView: '电影', useNewApi: true, apiParams: { tags: '电影', sort: newApiSortMap['评分'] } });
    window.homepageTopNavTags.push({ title: '近期热门电影', typeForCatView: '电影', useNewApi: true, apiParams: { tags: '电影', sort: newApiSortMap['热度'] } });
    window.homepageTopNavTags.push({ title: '最新电影', typeForCatView: '电影', useNewApi: true, apiParams: { tags: '电影', sort: newApiSortMap['时间'] } });
    window.homepageTopNavTags.push({ title: '热门美剧', typeForCatView: '电视剧', useNewApi: true, apiParams: { tags: '电视剧', countries: '美国', sort: newApiSortMap['热度'] } });
    window.homepageTopNavTags.push({ title: '热门日剧', typeForCatView: '电视剧', useNewApi: true, apiParams: { tags: '电视剧', countries: '日本', sort: newApiSortMap['热度'] } });
    window.homepageTopNavTags.push({ title: '高分日本动画', typeForCatView: '动画', useNewApi: true, apiParams: { tags: '动画', countries: '日本', sort: newApiSortMap['评分'] } });

    Object.keys(movieChartNames).forEach(chartName => {
        window.homepageTopNavTags.push({
            title: chartName,
            typeForCatView: 'movie', 
            useNewApi: false,
            apiTag: movieChartNames[chartName].tag,
            apiSort: movieChartNames[chartName].sort
        });
    });
    Object.keys(tvChartNames).forEach(chartName => {
        window.homepageTopNavTags.push({
            title: chartName,
            typeForCatView: 'tv', 
            useNewApi: false,
            apiTag: tvChartNames[chartName].tag,
            apiSort: tvChartNames[chartName].sort
        });
    });

    const generalMovieTags = ['经典', '豆瓣高分', '冷门佳片', '华语', '欧美', '韩国', '日本', '治愈']; 
    generalMovieTags.forEach(tag => {
        let apiParams = { tags: '电影', sort: newApiSortMap['热度'] }; 
        if (['豆瓣高分', '经典', '冷门佳片'].includes(tag)) apiParams.sort = newApiSortMap['评分'];
        
        if (['华语', '欧美', '韩国', '日本'].includes(tag)) {
             let countryName = tag;
             if (tag === '华语') countryName = '中国大陆'; 
             if (tag === '欧美') countryName = '美国'; 
             apiParams.countries = countryName;
        } else {
             apiParams.genres = tag; 
        }
        if (!['热门', '最新', ...contentTypesForTags].includes(tag)) {
             window.homepageTopNavTags.push({ title: `${tag}电影`, typeForCatView: '电影', useNewApi: true, apiParams });
        }
    });
     const generalTvTags = ['经典', '国产剧', '港剧']; 
     generalTvTags.forEach(tag => {
        let apiParams = { tags: '电视剧', sort: newApiSortMap['热度'] };
        if (tag === '经典') apiParams.sort = newApiSortMap['评分'];

        if (tag === '国产剧') apiParams.countries = '中国大陆';
        else if (tag === '港剧') apiParams.countries = '香港';
        else apiParams.genres = tag;

        if (!['热门', '最新', ...contentTypesForTags].includes(tag)) {
            window.homepageTopNavTags.push({ title: `${tag}`, typeForCatView: '电视剧', useNewApi: true, apiParams });
        }
    });

    const uniqueHomepageNavTags = [];
    const seenNavTitles = new Set();
    for (const tag of window.homepageTopNavTags) {
        if (!seenNavTitles.has(tag.title)) {
            uniqueHomepageNavTags.push(tag);
            seenNavTitles.add(tag.title);
        }
    }
    window.homepageTopNavTags = uniqueHomepageNavTags;


    if (typeof renderDoubanTags === 'function') {
        // 传递 isFirstLoadOrForceMain 给 renderDoubanTags
        renderDoubanTags(window.homepageTopNavTags, isFirstLoadOrForceMain); 
    } else {
        console.error('renderDoubanTags not found in initDouban');
    }
    
    if (isFirstLoadOrForceMain || document.getElementById('page-home').classList.contains('hidden') || !document.getElementById('page-category-view')?.classList.contains('hidden')) {
        initHomePageDoubanContent(); 
    }
    
    let tagToSave = isFirstLoadOrForceMain ? '__HOME__' : window.doubanCurrentTag;
    sessionStorage.setItem('doubanState', JSON.stringify({ doubanType: window.doubanMovieTvCurrentSwitch, selectedTag: tagToSave }));
}

function navigateToCategoryView(categoryName, type, sourceConfig = null) {
    document.querySelectorAll('.page-content').forEach(p => {
        if (p.id !== 'page-category-view') { 
            p.classList.add('hidden');
        }
    });

    const categoryViewPage = document.getElementById('page-category-view');
    if (categoryViewPage) {
        categoryViewPage.classList.remove('hidden');
    } else {
        console.error('page-category-view not found!');
        return;
    }
    
    document.querySelectorAll('#bottomNav .nav-item').forEach(item => {
        item.classList.remove('active');
        if (item.dataset.page === 'home') {
            item.classList.add('active');
        }
    });
    sessionStorage.setItem('activeTab', 'home'); 
    sessionStorage.setItem('previousTab', 'home'); 

    window.currentCategoryViewTag = categoryName;
    window.currentCategoryViewType = type;
    window.currentCategorySourceConfig = sourceConfig; 

    // new：顶部类型条，走新接口 + 热门/最新/高分三档
    // list：首页板块的“更多”，先用当天快照，翻过 20 条再回落实时接口
    // old：固定榜单（Top250/冷门佳片这类）
    window.categoryViewMode = (!sourceConfig || sourceConfig.useNewApi === true) ? 'new' : (sourceConfig.listKey ? 'list' : 'old');
    window.categorySort = 'T';
    syncCategorySortTabs();

    window.currentCategoryPageStart = 0;
    window.isLoadingCategoryItems = false;
    window.noMoreCategoryItems = false;

    const titleEl = document.getElementById('category-view-title');
    if (titleEl) titleEl.textContent = categoryName.replace(/</g, '<').replace(/>/g, '>');
    
    const gridEl = document.getElementById('category-items-grid');
    if (gridEl) gridEl.innerHTML = ''; 

    loadMoreCategoryItems(true); 

    window.scrollTo(0, 0); 
}

function categoryNewTag(type, config) {
    if (config && config.useNewApi && config.apiParams && config.apiParams.tags) return config.apiParams.tags;
    const map = { '电影': '电影', '电视剧': '电视剧', '综艺': '综艺', '动画': '动画', '纪录片': '纪录片', '短片': '短片', 'movie': '电影', 'tv': '电视剧' };
    return map[type] || '电影';
}

function syncCategorySortTabs() {
    const tabs = document.getElementById('category-sort-tabs');
    if (!tabs) return;
    const isNew = window.categoryViewMode === 'new';
    tabs.classList.toggle('hidden', !isNew);
    tabs.classList.toggle('flex', isNew);
    if (!isNew) return;
    const buttons = tabs.querySelectorAll('button[data-sort]');
    for (let i = 0; i < buttons.length; i++) {
        const on = buttons[i].dataset.sort === window.categorySort;
        buttons[i].className = 'px-3 py-1.5 rounded-full text-sm border transition-colors ' +
            (on ? 'bg-pink-600 border-pink-600 text-white' : 'bg-[#1a1a1a] border-[#333] text-gray-300');
    }
    if (!tabs.__bound) {
        tabs.__bound = true;
        tabs.addEventListener('click', function (ev) {
            const btn = ev.target.closest ? ev.target.closest('button[data-sort]') : null;
            if (!btn) return;
            const sort = btn.dataset.sort;
            if (sort === window.categorySort) return;
            window.categorySort = sort;
            window.currentCategoryPageStart = 0;
            window.noMoreCategoryItems = false;
            const grid = document.getElementById('category-items-grid');
            if (grid) grid.innerHTML = '';
            syncCategorySortTabs();
            loadMoreCategoryItems(true);
        });
    }
}

async function loadMoreCategoryItems(isInitialLoad = false) {
    const categoryViewPage = document.getElementById('page-category-view');
    const sourceTagConfig = window.currentCategorySourceConfig;

    if (!categoryViewPage || categoryViewPage.classList.contains('hidden')) {
        window.isLoadingCategoryItems = false;
        return;
    }
    if (window.isLoadingCategoryItems || window.noMoreCategoryItems) return;

    window.isLoadingCategoryItems = true;
    const spinner = document.getElementById('category-loading-spinner');
    if (spinner) spinner.classList.remove('hidden');

    const mode = window.categoryViewMode || 'old';
    const useOnlyOldApiCategory = localStorage.getItem('doubanApiMode') !== 'true';

    // 旧接口兜底参数
    let apiTagForOld = sourceTagConfig ? (sourceTagConfig.apiTag || sourceTagConfig.title) : window.currentCategoryViewTag;
    let typeForOldApi = (sourceTagConfig && (sourceTagConfig.typeForCatView || sourceTagConfig.type)) || window.currentCategoryViewType;
    if (typeForOldApi !== 'movie' && typeForOldApi !== 'tv') {
        if (typeForOldApi === '电视剧' || typeForOldApi === '综艺') typeForOldApi = 'tv';
        else typeForOldApi = 'movie';
    }
    let apiSortForOld = 'recommend';
    if (sourceTagConfig) {
        if (sourceTagConfig.useNewApi && sourceTagConfig.apiParams && sourceTagConfig.apiParams.sort) {
            const sortMap = { 'T': 'recommend', 'R': 'time', 'S': 'rank' };
            apiSortForOld = sortMap[sourceTagConfig.apiParams.sort] || 'recommend';
        } else if (!sourceTagConfig.useNewApi && sourceTagConfig.apiSort) {
            apiSortForOld = sourceTagConfig.apiSort;
        }
    }

    try {
        let data = null;

        if (mode === 'new') {
            const params = sourceTagConfig && sourceTagConfig.apiParams ? Object.assign({}, sourceTagConfig.apiParams) : {};
            params.tags = categoryNewTag(sourceTagConfig ? (sourceTagConfig.typeForCatView || sourceTagConfig.type) : window.currentCategoryViewType, sourceTagConfig);
            params.sort = window.categorySort;
            params.start = String(window.currentCategoryPageStart);
            params.range = '0,' + window.categoryItemsPerPage;
            console.log('[CategoryView] 新接口:', params);
            data = await fetchNewDoubanSearch(params);
        } else if (mode === 'list' && window.currentCategoryPageStart === 0 && sourceTagConfig && sourceTagConfig.listKey) {
            const snap = subjectsFromSnapshot(sourceTagConfig.listKey);
            if (snap) data = { subjects: snap };
        }

        if (!data) {
            const url = 'https://movie.douban.com/j/search_subjects?type=' + typeForOldApi +
                '&tag=' + encodeURIComponent(apiTagForOld) + '&sort=' + apiSortForOld +
                '&page_limit=' + window.categoryItemsPerPage + '&page_start=' + window.currentCategoryPageStart;
            console.log('[CategoryView] 旧接口:', url);
            data = await fetchDoubanData(url);
        }

        if (!data || !data.subjects || !Array.isArray(data.subjects)) {
            console.error("Invalid data structure for category items:", data);
            window.noMoreCategoryItems = true;
            if (spinner) spinner.innerHTML = isInitialLoad ? '<p class="text-gray-500">此分类下暂无内容</p>' : '<p class="text-gray-500">没有更多内容了</p>';
            window.isLoadingCategoryItems = false;
            return;
        }

        if (typeof renderCategoryGridCards === 'function') {
            renderCategoryGridCards(data, document.getElementById('category-items-grid'));
        } else {
            console.error('renderCategoryGridCards function not found');
        }

        if (data.subjects.length < window.categoryItemsPerPage) {
            window.noMoreCategoryItems = true;
            if (spinner) spinner.innerHTML = '<p class="text-gray-500">没有更多内容了</p>';
        } else if (data.subjects.length === 0 && isInitialLoad) {
            window.noMoreCategoryItems = true;
            if (spinner) spinner.innerHTML = '<p class="text-gray-500">此分类下暂无内容</p>';
        }
        window.currentCategoryPageStart += data.subjects.length;
    } catch (error) {
        console.error("Error loading category items:", error);
        if (spinner) spinner.innerHTML = '<p class="text-red-500">加载失败，请稍后重试</p>';
        window.noMoreCategoryItems = true;
    } finally {
        window.isLoadingCategoryItems = false;
        if (window.noMoreCategoryItems && spinner && spinner.innerHTML.includes('加载更多')) {
            // No change needed if already showing "no more"
        } else if (!window.noMoreCategoryItems && spinner) {
            spinner.classList.add('hidden');
        }
    }
}

function handleScroll() {
    // Use documentElement for better compatibility across browsers/platforms
    const scrollTop = document.documentElement.scrollTop || document.body.scrollTop;
    const scrollHeight = document.documentElement.scrollHeight;
    const clientHeight = document.documentElement.clientHeight;

    const isNearBottom = scrollTop + clientHeight >= scrollHeight - 300;

    if (!isNearBottom) return;

    const categoryViewPage = document.getElementById('page-category-view');
    const homePage = document.getElementById('page-home');
    const filterPage = document.getElementById('page-filter');

    if (categoryViewPage && !categoryViewPage.classList.contains('hidden')) {
        loadMoreCategoryItems(false);
    } else if (homePage && !homePage.classList.contains('hidden') && localStorage.getItem('doubanEnabled') === 'true') {
        if (!window.isLoadingHomePageItems && !window.noMoreHomePageTags) {
            const recommendationsContainer = document.getElementById('douban-recommendations-container');
            if (recommendationsContainer && recommendationsContainer.offsetParent !== null) {
                loadNextBatchOfHomePageTags();
            }
        }
    } else if (filterPage && !filterPage.classList.contains('hidden')) {
        if (typeof handleSearchPageScroll === 'function') {
            handleSearchPageScroll();
        }
    }
}

// Listen on both window and document to maximize compatibility
window.addEventListener('scroll', handleScroll, { passive: true });
document.addEventListener('scroll', handleScroll, { passive: true });

function showTagManageModal() { 
    console.warn("showTagManageModal called - UI for this needs to be ensured or created.");
}
function addTag(tag) { 
    console.warn("addTag called - UI for this needs to be ensured or created.");
}
function deleteTag(tag) { 
    console.warn("deleteTag called - UI for this needs to be ensured or created.");
}
function resetTagsToDefault() { 
    console.warn("resetTagsToDefault called - UI for this needs to be ensured or created.");
}

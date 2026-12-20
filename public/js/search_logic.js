/* ============================================================
 * 3.9.5 · 搜索流水线
 *
 * 一次搜索 = 四条阶段：
 *   A 原词打全部源 + 全部网页站
 *   B 只给「没回相关」的后端补发扩展词（去空格 / 去季号 / 繁转简）
 *   C 全空时按同音/删尾纠错，只打网页站 + 最快的几个源
 *   C2 纠错命中后，用纠正出来的片名补搜其余后端
 *
 * 每个后端都有状态（ok/empty/timeout/error），界面能看到「谁没回」；
 * 无关项在 rank 里被档位闸门挡掉，不再倒 42 条杂项。
 *
 * 播放逻辑一行没动：点卡片仍走原来的详情 + 选源 + 播放。
 * 兼容 Chromium 74：不用可选链、不用空值合并。
 * ============================================================ */

var lvSearchSeq = 0;
var lvSearchState = null;

/* ---------------- 源信息 ---------------- */
function lvApiInfo(id) {
    id = String(id || '');
    if (id.indexOf('custom_') === 0) {
        var c = (typeof getCustomApiInfo === 'function') ? getCustomApiInfo(id.replace('custom_', '')) : null;
        if (!c) return null;
        return { name: c.name || id, base: c.url || c.api || '', api_url: c.url || '' };
    }
    var s = window.API_SITES ? API_SITES[id] : null;
    if (!s) return null;
    return { name: s.name || id, base: s.api || '', api_url: '' };
}

function lvBuildBackends() {
    var out = [];
    var apiIds = (typeof selectedAPIs !== 'undefined' && selectedAPIs) ? selectedAPIs.slice() : [];
    apiIds.forEach(function (id) {
        if (window.LVReach) {
            try {
                if (typeof LVReach.searchUsable === 'function' && !LVReach.searchUsable(id)) return;
                if (LVReach.status(id) === 'bad') return;
            } catch (e) { }
        }
        var info = lvApiInfo(id);
        if (!info || !info.base) return;
        out.push({
            key: 'src:' + id, kind: 'src', id: id, name: info.name, base: info.base, api_url: info.api_url,
            status: 'pending', hits: 0, ms: 0, items: [], phases: 0
        });
    });
    try {
        if (window.LVWebSites && typeof LVWebSites.enabled === 'function') {
            LVWebSites.enabled().forEach(function (site) {
                /* 4.0：没有搜索适配器的站（cap=browse）不进搜索，只在空态和设置里当入口 */
                if (site && site.cap === 'browse') return;
                out.push({
                    key: 'web:' + site.url, kind: 'web', id: site.url, site: site, name: site.name || site.url,
                    status: 'pending', hits: 0, ms: 0, items: [], phases: 0
                });
            });
        }
    } catch (eW) { console.warn('网页源清单读取失败:', eW && eW.message); }
    return out;
}

/* ---------------- 单后端请求 ---------------- */
function lvRace(p, ms) {
    return new Promise(function (resolve) {
        var done = false;
        var t = setTimeout(function () {
            if (done) return;
            done = true;
            resolve({ status: 'timeout', items: [] });
        }, ms);
        p.then(function (r) {
            if (done) return;
            done = true;
            clearTimeout(t);
            resolve(r || { status: 'error', items: [] });
        }).catch(function () {
            if (done) return;
            done = true;
            clearTimeout(t);
            resolve({ status: 'error', items: [] });
        });
    });
}

function lvFetchSource(b, q, page) {
    var t0 = Date.now();
    var pageNo = page || 1;
    var inv = (typeof tauriConstants !== 'undefined' && tauriConstants) ? tauriConstants.invoke : null;
    if (!inv) return Promise.resolve({ status: 'error', items: [], ms: 0, page: pageNo });
    var url;
    if (pageNo > 1 && API_CONFIG.search.pagePath) {
        url = b.base + API_CONFIG.search.pagePath
            .replace('{query}', encodeURIComponent(q))
            .replace('{page}', String(pageNo));
    } else {
        url = b.base + API_CONFIG.search.path + encodeURIComponent(q);
    }
    var task = inv('make_http_request', {
        options: { url: url, method: 'GET', headers: API_CONFIG.search.headers, timeout_secs: pageNo > 1 ? 4 : 5 }
    }).then(function (r) {
        var http = (r && r.status) || 0;
        if (!r || !(r.status >= 200 && r.status < 300)) return { status: 'error', items: [], http: http, page: pageNo };
        var data = null;
        try { data = JSON.parse(r.body); } catch (e) { return { status: 'error', items: [], http: http, page: pageNo }; }
        if (!data || !Array.isArray(data.list)) return { status: 'error', items: [], http: http, page: pageNo };
        var items = data.list.map(function (it) {
            it.source_name = b.name;
            it.source_code = b.id;
            if (b.api_url) it.api_url = b.api_url;
            return it;
        });
        var total = parseInt(String(data.total || data.total_count || 0), 10);
        if (!(total > 0)) total = 0;
        return { status: items.length ? 'ok' : 'empty', items: items, http: http, total: total, page: pageNo };
    }).catch(function () { return { status: 'error', items: [], http: 0, page: pageNo }; });
    return lvRace(task, pageNo > 1 ? 4500 : 6500).then(function (r) {
        return {
            status: r.status, items: r.items || [], ms: Date.now() - t0,
            http: r.http || 0, total: r.total || 0, page: r.page || pageNo
        };
    });
}

function lvFetchWeb(b, q) {
    var t0 = Date.now();
    if (!window.LVWebSites || typeof LVWebSites.search !== 'function') {
        return Promise.resolve({ status: 'error', items: [], ms: 0 });
    }
    var task = LVWebSites.search(b.site, q).then(function (arr) {
        return { status: (arr && arr.length) ? 'ok' : 'empty', items: arr || [] };
    }).catch(function () { return { status: 'error', items: [] }; });
    return lvRace(task, 6000).then(function (r) {
        return { status: r.status, items: r.items || [], ms: Date.now() - t0 };
    });
}

/* ---------------- 相关性与合并 ---------------- */
function lvCanonicals(plan, extraTitle) {
    var out = [];
    ((plan && plan.variants) || []).forEach(function (v) {
        if (v.kind === 't2s') out.push({ title: v.q });
    });
    if (extraTitle) out.push({ title: extraTitle });
    return out;
}

/* 4.4.5：规范名/别名必须和查询变体一样，贯穿「准入」和「排序」。
   以前准入只看原词和 t2s，结果豆瓣已经说出规范名、别名表也命中了，
   准入仍把条目当 T4 丢掉，排序阶段根本没机会看到它。 */
function lvRefCanon(plan, canon) {
    var out = lvCanonicals(plan), seen = {};
    function add(c) {
        var title = String((c && c.title) || '');
        var n = (window.LVSearchRank && LVSearchRank.norm) ? LVSearchRank.norm(title) : title.trim().toLowerCase();
        if (!n || seen[n]) return;
        seen[n] = 1;
        out.push({ title: title, year: c && c.year ? String(c.year) : '' });
    }
    for (var i = 0; i < out.length; i++) {
        var n0 = (window.LVSearchRank && LVSearchRank.norm) ? LVSearchRank.norm(out[i].title) : out[i].title;
        if (n0) seen[n0] = 1;
    }
    (canon || []).forEach(add);
    return out;
}

function lvTierOf(item, plan, canon) {
    if (!window.LVSearchRank || typeof LVSearchRank.tierOf !== 'function') return 0;
    var t = String(item.vod_name || '');
    if (String(item.source_code || '').indexOf('web:') === 0 && LVSearchRank.cleanWebTitle) {
        t = LVSearchRank.cleanWebTitle(t);
    }
    return LVSearchRank.tierOf(t, plan.raw, lvRefCanon(plan, canon));
}

function lvAnyRelevant(items, plan, canon) {
    for (var i = 0; i < items.length; i++) {
        if (lvTierOf(items[i], plan, canon) <= 3) return items[i];
    }
    return null;
}

/* 4.4.5：T4 只做「可能是」，不参与强命中。
     短查询放行 T4 会带进太多泛词；四字起才保留，由展示层限 3 条。 */
function lvWeakItems(items, state) {
    var out = [];
    if (!items || !items.length || !state || !state.plan) return out;
    if (String(state.plan.norm || '').length < 4) return out;
    for (var i = 0; i < items.length; i++) {
        if (lvTierOf(items[i], state.plan, state.canon) === 4) out.push(items[i]);
    }
    return out;
}

/* 4.3.0：这一页里有没有「就是这部片」的条目；补页的触发与停止都靠它。 */
function lvStrictItems(items, state) {
    if (!items || !items.length || !window.LVSearchRank || !LVSearchRank.strictHit) return false;
    var refs = null;
    try { if (LVSearchRank.buildRefs) refs = LVSearchRank.buildRefs(state.query, state.canon); } catch (e0) {}
    for (var i = 0; i < items.length; i++) {
        var t = String(items[i] && items[i].vod_name || '');
        if (!t) continue;
        if (items[i].source_code && String(items[i].source_code).indexOf('web:') === 0 && LVSearchRank.cleanWebTitle) {
            t = LVSearchRank.cleanWebTitle(t);
        }
        if (refs && LVSearchRank.strictHitRefs) {
            if (LVSearchRank.strictHitRefs(t, refs)) return true;
        } else if (LVSearchRank.strictHit(t, state.query, state.canon)) return true;
    }
    return false;
}

function lvAddItems(state, items, b) {
    var added = 0;
    (items || []).forEach(function (it) {
        var k = b.key + '#' + String(it.vod_id || it.vod_name || '');
        if (state.seen[k]) return;
        state.seen[k] = 1;
        state.items.push(it);
        added++;
    });
    if (added && state.stream) lvStreamTick(state);
    return added;
}

/* ---------------- 阶段执行 ---------------- */
function lvRunBackend(state, b, queries) {
    var i = 0;
    function next() {
        if (i >= queries.length) return Promise.resolve();
        if (b.status === 'ok') return Promise.resolve();
        var q = queries[i++].q;
        b.lastQuery = q;
        b.phases++;
        var p = b.kind === 'web' ? lvFetchWeb(b, q) : lvFetchSource(b, q, 1);
        return p.then(function (r) {
            b.ms += r.ms || 0;
            if (b.kind === 'src' && q === state.plan.raw) {
                b.total = r.total || 0;
                b.page1Count = (r.items || []).length;
                b.strict = lvStrictItems(r.items || [], state);
                lvPage2Maybe(state, b);
            }
            try { if (window.LVPerf) LVPerf.searchBackend(b.id, r.ms, r.status, r.http, r.page || 1); } catch (e0) {}
            var hit = lvAnyRelevant(r.items || [], state.plan, state.canon);
            if (hit) {
                state.hasStrong = true;
                lvAddItems(state, r.items, b);
                b.status = 'ok';
                b.hits++;
                try { lvPaintStatus(state); } catch (e1) {}
                if (state.phase === 'C' && !state.corrected) {
                    state.corrected = { q: q, title: String(hit.vod_name || '') };
                }
                return;
            }
            /* 4.4.5：T4 先留在 state.items 里，等规范名补搜或排序阶段决定怎么显示；
               后端仍记为 empty，后面还会继续补变体/规范名，不能在这里判死。 */
            var weak = lvWeakItems(r.items || [], state);
            if (weak.length) lvAddItems(state, weak, b);
            if ((r.status === 'timeout' || r.status === 'error') && b.status !== 'empty') b.status = r.status;
            else if (b.status === 'pending') b.status = 'empty';
            try { lvPaintStatus(state); } catch (e1) {}
            return next();
        });
    }
    return next();
}

function lvRunPhase(state, phase, queries, targets) {
    if (!queries || !queries.length) return Promise.resolve();
    state.phase = phase;
    try { if (window.LVPerf) LVPerf.searchPhase(phase); } catch (e0) {}
    lvPaintStatus(state);
    var jobs = [];
    (targets || []).forEach(function (b) {
        if (!b || b.status === 'ok') return;
        jobs.push(lvRunBackend(state, b, queries));
    });
    return Promise.all(jobs).then(function () { state.phase = ''; });
}

/** 纠错阶段专用：同一后端的多个候选词并发打出去，命中即收 */
function lvRunParallel(state, phase, queries, targets) {
    if (!queries || !queries.length || !targets || !targets.length) return Promise.resolve();
    state.phase = phase;
    lvPaintStatus(state);
    var jobs = (targets || []).map(function (b) {
        if (!b || b.status === 'ok') return Promise.resolve();
        var t0 = Date.now();
        var tasks = queries.map(function (v) {
            var p = b.kind === 'web' ? lvFetchWeb(b, v.q) : lvFetchSource(b, v.q);
            return p.then(function (r) {
                r.__q = v.q;
                return r;
            }).catch(function () {
                return { status: 'error', items: [], __q: v.q };
            });
        });
        return Promise.all(tasks).then(function (results) {
            b.ms += Date.now() - t0;
            var best = null;
            results.forEach(function (r) {
                try {
                    if (window.LVSrcHealth) {
                        LVSrcHealth.observe(b.id, b.kind === 'web' ? 'web' : 'search', r.status, r.ms, r.http);
                    }
                } catch (eH2) {}
                // 纠错阶段按「候选词」判相关：候选命中就说明用户想搜的是它
                var probe = { raw: r.__q, variants: [] };
                var hit = lvAnyRelevant(r.items || [], probe, state.canon);
                if (!hit) return;
                lvAddItems(state, r.items, b);
                if (!best) best = { hit: hit, q: r.__q };
            });
            b.phases++;
            if (best) {
                state.hasStrong = true;
                b.status = 'ok';
                b.hits++;
                if (!state.corrected) {
                    var nm = String(best.hit.vod_name || '');
                    try {
                        if (window.LVSearchRank && LVSearchRank.stripSeasonLabel) nm = LVSearchRank.stripSeasonLabel(nm) || nm;
                    } catch (eN) { }
                    state.corrected = { q: best.q, title: nm };
                }
            } else if (b.status !== 'timeout' && b.status !== 'error') {
                b.status = 'empty';
            }
        });
    });
    return Promise.all(jobs).then(function () { state.phase = ''; });
}

/* 4.4.5：把外部规范名（别名表/豆瓣建议）合并进 state.canon，按归一化标题去重。 */
function lvAppendCanon(state, title, year) {
    title = String(title || '');
    if (!title) return;
    var n = (window.LVSearchRank && LVSearchRank.norm) ? LVSearchRank.norm(title) : title.trim().toLowerCase();
    if (!n) return;
    state.canon = state.canon || [];
    for (var i = 0; i < state.canon.length; i++) {
        var t = String((state.canon[i] && state.canon[i].title) || '');
        var tn = (window.LVSearchRank && LVSearchRank.norm) ? LVSearchRank.norm(t) : t.trim().toLowerCase();
        if (tn === n) return;
    }
    state.canon.push({ title: title, year: year ? String(year) : '' });
}

function lvCanonicalQueries(state) {
    var out = [], seen = {};
    var raw = String((state.plan && state.plan.raw) || state.query || '');
    var rawN = (window.LVSearchRank && LVSearchRank.norm) ? LVSearchRank.norm(raw) : raw;
    function add(c) {
        var t = String((c && c.title) || '');
        var n = (window.LVSearchRank && LVSearchRank.norm) ? LVSearchRank.norm(t) : t;
        if (!n || n === rawN || seen[n]) return;
        seen[n] = 1;
        out.push({ q: t, kind: 'canon', note: '规范名' });
    }
    (state.aliasCanon || []).forEach(add);
    (state.sug || []).forEach(add);
    return out.slice(0, 3);
}

/* A 之后先做高置信的规范名补搜，不依赖“同音纠错是否命中”。
   这是 4.4.5 修复「破坏王2 / 大闹互联网」的主路径：豆瓣已经给出
   《无敌破坏王2：大闹互联网》，就必须拿它去问源，而不是只拿去排序。 */
async function lvRunCanonicalPhase(state, myId) {
    if (!state || state.hasStrong || state.done || myId !== lvSearchSeq) return;
    var sug = state.sug;
    if (!sug && state.sugP) {
        try { sug = await state.sugP; } catch (eSug) { sug = []; }
    }
    if (!state || state.id !== lvSearchSeq || myId !== lvSearchSeq || state.done || state.hasStrong) return;
    state.sug = sug || [];
    for (var i = 0; i < state.sug.length; i++) {
        lvAppendCanon(state, state.sug[i] && state.sug[i].title, state.sug[i] && state.sug[i].year);
    }
    var queries = lvCanonicalQueries(state);
    if (!queries.length) return;
    var targets = state.backends.filter(function (b) { return b.status !== 'ok'; });
    if (!targets.length) return;
    await lvRunPhase(state, 'C2', queries, targets);
}

/* 兜底纠错：只对仍未强命中的后端补发，不重复豆瓣规范名。 */
async function lvRunCorrectionPhase(state, plan, myId) {
    if (!state || state.hasStrong || state.done || myId !== lvSearchSeq) return;
    var targets = state.backends.filter(function (b) { return b.status !== 'ok'; });
    var webT = targets.filter(function (b) { return b.kind === 'web'; });
    var srcT = targets.filter(function (b) { return b.kind === 'src'; })
        .sort(function (a, b) { return (a.ms || 0) - (b.ms || 0); })
        .slice(0, 4);
    var corr = (plan.corrections || []).slice(0, 6);
    if (corr.length && (webT.length || srcT.length)) {
        await lvRunParallel(state, 'C', corr, webT.concat(srcT));
        if (!state || state.id !== lvSearchSeq || myId !== lvSearchSeq || state.done) return;
    }
    if (state.corrected && state.corrected.title && !state.hasStrong) {
        /* 纠错出来的片名也要进 canon，否则 C2 用新词问源、准入却拿旧词比对。 */
        lvAppendCanon(state, state.corrected.title);
        var rest = state.backends.filter(function (b) { return b.status !== 'ok'; });
        if (rest.length) await lvRunPhase(state, 'C2', [{ q: state.corrected.title, kind: 'corrected' }], rest);
    }
}

/* ---------------- 状态条 ---------------- */
function lvEnsureStatusBar() {
    var area = document.getElementById('resultsArea');
    if (!area) return null;
    var el = document.getElementById('lvSearchStatus');
    if (!el) {
        el = document.createElement('div');
        el.id = 'lvSearchStatus';
        el.className = 'lv-search-status';
        area.insertBefore(el, area.firstChild);
    }
    el.style.display = '';
    return el;
}

function lvPaintStatus(state) {
    var el = document.getElementById('lvSearchStatus');
    if (!el || !state) return;
    function cnt(list) {
        var done = 0;
        list.forEach(function (b) { if (b.status !== 'pending') done++; });
        return done + '/' + list.length;
    }
    var src = [], web = [], bad = 0;
    state.backends.forEach(function (b) {
        if (b.kind === 'web') web.push(b); else src.push(b);
        if (b.status === 'timeout' || b.status === 'error') bad++;
    });
    var phaseTxt = '';
    if (state.phase === 'A') phaseTxt = '正在搜源和网页…';
    else if (state.phase === 'B') phaseTxt = '正在补搜…';
    else if (state.phase === 'C') phaseTxt = '正在按同音纠错…';
    else if (state.phase === 'C2') phaseTxt = '正在补搜规范名…';

    var html = '<span class="lv-ss-main">源 ' + cnt(src) + ' · 网页 ' + cnt(web) + '</span>';
    if (state.corrected) {
        html += '<span class="lv-ss-note">已按近似匹配《' + lvSearchEsc(state.corrected.title) + '》</span>';
    }
    if (phaseTxt) html += '<span class="lv-ss-phase">' + phaseTxt + '</span>';
    if (bad) html += '<span class="lv-ss-warn">' + bad + ' 个没回</span>';
    if (!phaseTxt && bad) html += '<button type="button" class="lv-ss-retry" onclick="lvSearchRetry()">重试</button>';
    el.innerHTML = html;
}

function lvSearchRetry() {
    var state = lvSearchState;
    if (!state) return;
    var bad = state.backends.filter(function (b) {
        return b.status === 'timeout' || b.status === 'error' || b.status === 'pending';
    });
    if (!bad.length) {
        if (typeof search === 'function') search();
        return;
    }
    bad.forEach(function (b) { b.status = 'pending'; });
    var queries = [{ q: state.plan.raw }].concat(state.plan.variants || []);
    lvRunPhase(state, 'B', queries, bad).then(function () { return lvPaint(state, true); });
}

/* ---------------- 空态 ---------------- */
/* 4.2.0 空态四态：把「为什么没有」说清楚，别四种情况共用一句话 */
function lvEmptyReason(state) {
    var b = (state && state.backends) || [];
    if (!b.length) return 'no_backends';
    var ok = 0, bad = 0;
    b.forEach(function (x) {
        if (x.status === 'timeout' || x.status === 'error') bad++;
        else if (x.status === 'ok' || x.status === 'empty') ok++;
    });
    if (!ok && bad) return 'all_failed';
    if (state.items && state.items.length) return 'filtered';
    return 'no_content';
}

function lvEmptyHtml(state) {
    var q = (state.plan && state.plan.display) || state.query;
    var sites = (window.LVWebSites && LVWebSites.enabled) ? LVWebSites.enabled() : [];
    var webBtns = sites.map(function (s) {
        return '<button type="button" class="lv-empty-btn" data-web-url="' + lvSearchEsc(s.url) + '">去 ' + lvSearchEsc(s.name) + ' 搜</button>';
    }).join('');
    var hint = '';
    if (state.hint && state.hint.id && state.hint.source && window.LVShort && typeof LVShort.openDirect === 'function') {
        hint = '<div class="lv-empty-hint"><div class="lv-empty-hint-t">这条在源站里有，可直接打开：</div>'
            + '<button type="button" class="lv-empty-btn primary" data-act="hint">直接打开</button></div>';
    }

    var reason = lvFlagOn('emptyState') ? lvEmptyReason(state) : 'legacy';
    try { if (window.LVPerf && LVPerf.empty && reason !== 'legacy') LVPerf.empty(reason); } catch (eE) {}
    var total = (state.backends || []).length;
    var bad = (state.backends || []).filter(function (x) {
        return x.status === 'timeout' || x.status === 'error';
    }).length;
    var title = '', sub = '', actions = '';

    if (reason === 'all_failed') {
        title = '源暂时不可达（' + bad + '/' + total + '）';
        sub = '不是没有这部片——是这批源这会儿都没回。重试一次，或去网页站看。';
        actions = '<button type="button" class="lv-empty-btn primary" data-act="retry">重试</button>' + webBtns;
    } else if (reason === 'filtered') {
        title = '有结果，但被过滤了';
        sub = '《' + q + '》的条目在源站有，但全被过滤规则挡住。可以先打开原始结果，再决定。';
        actions = '<button type="button" class="lv-empty-btn primary" data-act="raw">显示全部 ' + state.items.length + ' 条</button>'
            + '<button type="button" class="lv-empty-btn" data-act="kw">换个关键词</button>' + webBtns;
    } else if (reason === 'no_backends') {
        title = '没有可用的源';
        sub = '选中的源都被判为不可用。去设置里重新启用几个。';
        actions = '<button type="button" class="lv-empty-btn" data-act="kw">换个关键词</button>';
    } else if (reason === 'legacy') {
        title = '没有找到《' + q + '》';
        sub = '已试过：原词、去空格、去季号、规范名、同音纠错。换个关键词，或去网页站里搜。';
        actions = '<button type="button" class="lv-empty-btn" data-act="kw">换个关键词</button>' + webBtns;
    } else {
        title = '这批源里没有《' + q + '》';
        sub = '已试过：原词、去空格、去季号、规范名、同音纠错。换个关键词，或去网页站里搜。';
        actions = '<button type="button" class="lv-empty-btn" data-act="kw">换个关键词</button>' + webBtns;
    }

    return '<div class="lv-empty">'
        + '<div class="lv-empty-title">' + lvSearchEsc(title) + '</div>'
        + '<div class="lv-empty-sub">' + lvSearchEsc(sub) + '</div>'
        + '<div class="lv-empty-actions">' + actions + '</div>' + hint + '</div>';
}

function lvRawResults(state) {
    var root = document.getElementById('results');
    if (!root) return;
    var items = (state.items || []).slice(0, 30);
    var html = '<div style="padding:4px 2px 12px"><div class="lv-empty-sub" style="margin-bottom:8px">原始结果 · 共 ' + state.items.length + ' 条</div>';
    for (var i = 0; i < items.length; i++) {
        var it = items[i] || {};
        var id = String(it.vod_id || '');
        var name = String(it.vod_name || it.name || '');
        var code = String(it.source_code || it.code || '');
        if (!id || !name) continue;
        html += '<button type="button" data-raw-i="' + i + '" style="display:flex;width:100%;align-items:center;gap:10px;text-align:left;background:#141419;border:1px solid #26262e;border-radius:10px;padding:10px 12px;margin-bottom:8px;color:#e9e9ee">'
            + '<span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13px">' + lvSearchEsc(name) + '</span>'
            + '<span style="flex:0 0 auto;font-size:11px;color:#8b8b95">打开</span></button>';
    }
    html += '</div>';
    root.innerHTML = html;
    var btns = root.querySelectorAll('[data-raw-i]');
    for (var j = 0; j < btns.length; j++) {
        btns[j].onclick = function () {
            var k = parseInt(this.getAttribute('data-raw-i'), 10);
            var x = items[k];
            if (!x) return;
            if (typeof showDetails === 'function') showDetails(String(x.vod_id || ''), String(x.vod_name || x.name || ''), String(x.source_code || x.code || ''));
        };
    }
}

function lvBindEmpty(state) {
    var root = document.getElementById('results');
    if (!root) return;
    var btns = root.querySelectorAll('.lv-empty-btn');
    for (var i = 0; i < btns.length; i++) {
        btns[i].onclick = function () {
            var act = this.getAttribute('data-act');
            var url = this.getAttribute('data-web-url');
            if (act === 'kw') { lvFocusSearchInput(); return; }
            if (act === 'raw') { lvRawResults(state); return; }
            if (act === 'retry') { lvSearchRetry(); return; }
            if (act === 'hint') {
                if (window.LVShort && typeof LVShort.openDirect === 'function') LVShort.openDirect(state.hint);
                return;
            }
            if (url) {
                var q = (state.plan && state.plan.display) || state.query;
                var target = (window.LVWebSites && LVWebSites.searchUrl) ? LVWebSites.searchUrl(url, q) : url;
                if (window.LVWebBrowse) LVWebBrowse.open(target);
            }
        };
    }
}

function lvFocusSearchInput() {
    var el = document.getElementById('searchInput');
    if (el) { try { el.focus(); el.select(); } catch (e) { } }
    try { window.scrollTo({ top: 0, behavior: 'smooth' }); } catch (e2) { }
}

/* ---------------- 渲染 ---------------- */
/* ---------------- 4.2.0 流式渲染 ----------------
   纯追加：新到的作品只往列表末尾加，已上屏的卡不重建、不重排、不补源。
   同 family 的后续条目会被 rank() 自然吞进已有卡，这里按“不更新”处理——
   宁可少显示一个源名，也不把 A 片的源补进 B 片的卡。
   开关：localStorage.lvFlags.stream === false 回到旧的“等 A 阶段结算再画”。 */
function lvFlagOn(name) {
    try {
        var f = JSON.parse(localStorage.getItem('lvFlags') || '{}') || {};
        return f[name] !== false;
    } catch (e) { return true; }
}

function lvStreamTick(state) {
    if (!state || !state.stream || state.id !== lvSearchSeq) return;
    if (state.paintTimer) return;
    state.paintTimer = setTimeout(function () {
        state.paintTimer = 0;
        lvStreamPaint(state, false);
    }, 80);
}

/* 补封面：只改 img.src，不重建列表（重建会丢滚动、丢焦点） */
async function lvFillShowCovers(state) {
    var need = (state.rendered || []).filter(function (s) {
        return !/^https?:/i.test(String(s.cover || ''));
    }).slice(0, 12);
    if (!need.length || !window.LVSearchRank) return;
    var items = null;
    try { items = await window.LVSearchRank.suggest(state.query); } catch (e) { items = null; }
    if (!items || !items.length) return;
    need.forEach(function (s) {
        var key = window.LVSearchRank.norm(s.title);
        for (var i = 0; i < items.length; i++) {
            if (items[i].img && window.LVSearchRank.norm(items[i].title) === key) {
                s.cover = items[i].img;
                break;
            }
        }
    });
    if (state.id !== lvSearchSeq) return;
    var box = document.getElementById('results');
    if (!box) return;
    state.rendered.forEach(function (s, i) {
        if (!s.cover) return;
        var card = box.querySelector('.lv-search-card[data-lv-i="' + i + '"]');
        if (!card) return;
        var img = card.querySelector('img[data-cover]');
        if (img) {
            img.src = s.cover;
            img.setAttribute('data-cover', s.cover);
            return;
        }
        var ph = card.querySelector('.lv-poster-ph-icon');
        if (ph && ph.parentNode) {
            ph.parentNode.innerHTML = '<img src="' + lvSearchEsc(s.cover) + '" data-cover="' + lvSearchEsc(s.cover) + '" alt="" class="w-full h-full object-cover" onerror="lvPosterFallback(this)" loading="lazy">';
        }
    });
}

function lvRootBase(show) {
    return String((show && show.base) || '').replace(/^~/, '').split('#')[0];
}
function lvShowFamily(show) {
    var b = (show && (show.best || (show.seasons && show.seasons[0]
        && (show.seasons[0].bestNative || show.seasons[0].best)))) || null;
    if (!b || !window.LVSearchRank || !LVSearchRank.typeFamily) return '';
    try { return LVSearchRank.typeFamily(b); } catch (e) { return ''; }
}

function lvStreamPaint(state, final) {
    if (!state || state.id !== lvSearchSeq) return;
    var resultsDiv = document.getElementById('results');
    if (!resultsDiv) return;
    var ranked = null;
    try {
        if (window.LVSearchRank) ranked = LVSearchRank.rank(state.query, state.items, state.canon || []);
    } catch (e) { ranked = null; }
    if (ranked) {
        window.LVSEARCH_GROUPS = ranked.groups || [];
        state.ranked = ranked;
    }
    var shows = (ranked && ranked.shows) || [];
    var fresh = [];
    /* 4s 内只上「严格命中 + 有源」的卡：先到先占位会把「狂飙到古代」「繁花错」这种
       前缀衍生、或者只有网页的卡排到第一张，用户点开发现不是那部。4s 后放宽，宁可快。 */
    var strict = !final && (Date.now() - (state.started || Date.now())) < 4000;
    var replaced = false;
    state.relatedShown = state.relatedShown || 0;
    state.relatedHidden = state.relatedHidden || 0;
    for (var i = 0; i < shows.length; i++) {
        var s = shows[i];
        var k = s.base || s.title;
        if (!k || state.renderedKeys[k]) continue;
        if (strict && (!s.hasNative || s.tier > 1 || s.related)) continue;
        /* 4.3.0 流式归并：先到的「无间道」可能还是没拆标签的粗卡；
           后续数据到了会变成「无间道（剧集 2016）」。同根同类型就原地换卡，
           不能纯追加——否则同一部剧会出现「无间道」+「无间道（剧集）」两张。 */
        var ri = -1;
        if (!s.related) {
            for (var r = 0; r < state.rendered.length; r++) {
                var ob = String(state.rendered[r].base || '');
                if (ob === s.base) { ri = r; break; }
                if (ob.indexOf('#') < 0 && lvRootBase(state.rendered[r]) === lvRootBase(s)
                    && lvShowFamily(state.rendered[r]) === lvShowFamily(s)) { ri = r; break; }
            }
        }
        if (ri >= 0) {
            var old = state.rendered[ri];
            if (old.base === s.base) {
                /* 同一张卡后到的数据可能多了「另有 N 版」或源行；原地更新，不追加。 */
                var better = ((s.altCount || 0) > (old.altCount || 0))
                    || ((s.sources || []).length > (old.sources || []).length)
                    || ((s.seasons || []).length > (old.seasons || []).length);
                if (better) {
                    state.rendered[ri] = s;
                    var sameCard = resultsDiv.querySelector('.lv-search-card[data-lv-i="' + ri + '"]');
                    if (sameCard) sameCard.outerHTML = lvShowCard(s, ri);
                    replaced = true;
                }
                continue;
            }
            var upgrade = (String(old.base || '').indexOf('#') < 0 && String(s.base || '').indexOf('#') >= 0)
                || (!!old.related && !s.related);
            if (upgrade) {
                try { delete state.renderedKeys[old.base || old.title]; } catch (eDel) {}
                state.rendered[ri] = s;
                state.renderedKeys[k] = 1;
                var oldCard = resultsDiv.querySelector('.lv-search-card[data-lv-i="' + ri + '"]');
                if (oldCard) oldCard.outerHTML = lvShowCard(s, ri);
                replaced = true;
            }
            continue;
        }
        /* 4.3.0 相关卡限流：真片后面最多跟 3 张「相关」，其余只计数不铺屏。
           补页会把 131 条衍生全拉进来，不限流会把真片埋掉。 */
        if (s.related && state.relatedShown >= 3) {
            state.relatedHidden++;
            continue;
        }
        state.renderedKeys[k] = 1;
        state.rendered.push(s);
        if (s.related) state.relatedShown++;
        fresh.push(s);
    }
    if (fresh.length || replaced) {
        var start = state.rendered.length - fresh.length;
        if (fresh.length) {
            var html = '';
            for (var j = 0; j < fresh.length; j++) html += lvShowCard(fresh[j], start + j);
            if (!start) resultsDiv.innerHTML = '';
            resultsDiv.insertAdjacentHTML('beforeend', html);
        }
        try {
            resultsDiv.querySelectorAll('.lv-progress').forEach(function (b) {
                b.onclick = function (e) {
                    e.stopPropagation();
                    lvResumeShow(b.getAttribute('data-progress-key'));
                };
            });
        } catch (eProg) { }
        var countEl = document.getElementById('searchResultsCount');
        if (countEl) countEl.textContent = String(state.rendered.length);
        state.shows = state.rendered;
        window.LVSEARCH_SHOWS = state.rendered;
        if (!state.painted && state.rendered.length) {
            state.painted = true;
            try { lvPage2Kick(state); } catch (eK) {}
        }
        /* 收遮罩只绑“第一条到达”，不绑 settle，也不绑 12s */
        if (!start) {
            try { if (window.LVPerf) LVPerf.searchPaint(); } catch (eP) {}
            if (typeof hideLoading === 'function') hideLoading();
        }
    }
    if (!final) return;
    if (state.relatedHidden > 0 && !document.getElementById('lvRelatedMore')) {
        resultsDiv.insertAdjacentHTML('beforeend',
            '<div id="lvRelatedMore" style="padding:10px 4px;color:#8b96a7;font-size:13px">还有 '
            + state.relatedHidden + ' 条相关结果，换更精确的关键词再试</div>');
    }
    state.shows = state.rendered;
    window.LVSEARCH_SHOWS = state.rendered;
    /* 4.4.5：空态/补搜终态必须把计数归零，不能沿用上一次搜索的“2 个结果”。 */
    var countElFinal = document.getElementById('searchResultsCount');
    if (countElFinal) countElFinal.textContent = String(state.rendered.length);
    if (!state.rendered.length) {
        resultsDiv.innerHTML = lvEmptyHtml(state);
        lvBindEmpty(state);
        if (typeof hideLoading === 'function') hideLoading();
        return;
    }
    try { lvFillShowCovers(state); } catch (eC) { }
}

async function lvPaint(state, final) {
    if (!state || state.id !== lvSearchSeq) return;
    if (state.stream) return lvStreamPaint(state, final);
    var resultsDiv = document.getElementById('results');
    if (!resultsDiv) return;

    var ranked = null;
    try {
        if (window.LVSearchRank) ranked = LVSearchRank.rank(state.query, state.items, state.canon || []);
    } catch (e) {
        console.warn('排序失败，退回源顺序:', e && e.message);
        ranked = null;
    }
    var shows = (ranked && ranked.shows) || [];
    state.shows = shows;
    window.LVSEARCH_GROUPS = (ranked && ranked.groups) || [];
    window.LVSEARCH_SHOWS = shows;

    if (final && ranked) {
        try { await lvFillCovers(ranked, state.query, state.sug || []); } catch (e2) { }
        if (state.id !== lvSearchSeq) return;
    }

    var countEl = document.getElementById('searchResultsCount');
    if (countEl) countEl.textContent = String(shows.length);
    lvPaintStatus(state);

    if (shows.length) { try { if (window.LVPerf) LVPerf.searchPaint(); } catch (eP) {} }
    if (!shows.length) {
        if (!final) {
            resultsDiv.innerHTML = '<div class="lv-empty-sub">正在搜…</div>';
            return;
        }
        resultsDiv.innerHTML = lvEmptyHtml(state);
        lvBindEmpty(state);
        return;
    }

    resultsDiv.innerHTML = shows.map(function (s, i) { return lvShowCard(s, i); }).join('');
    try {
        resultsDiv.querySelectorAll('.lv-progress').forEach(function (b) {
            b.onclick = function (e) {
                e.stopPropagation();
                lvResumeShow(b.getAttribute('data-progress-key'));
            };
        });
    } catch (eProg) { }
}

/* ---------------- 4.2.0 阶段降级 ----------------
   A 结算即「可点」，B/C/C2 在后台跑；整体 12s 硬顶，到点就收，不许无限补。 */
var LV_BG_BUDGET = 12000;

function lvFinishSearch(state, myId) {
    if (!state || state.id !== lvSearchSeq || myId !== lvSearchSeq || state.done) return;
    state.done = true;
    if (state.hardTimer) { clearTimeout(state.hardTimer); state.hardTimer = 0; }
    state.page2 = state.page2Used || 0;
    state.phase = '';
    try { lvPaint(state, true); } catch (e) {}
    /* 4.3.0：结束时再刷一次状态条。以前只在流式 paint 里刷，
       phase 清空后没人重绘，搜完还挂着「正在搜源和网页…」 */
    try { lvPaintStatus(state); } catch (eS) {}
    try { if (window.LVPerf) LVPerf.searchDone(state); } catch (eP) {}
}

function lvWaitHint(state) {
    if (!state || state.rendered && state.rendered.length) return;
    var box = document.getElementById('results');
    if (box) box.innerHTML = '<div class="lv-empty-sub">仍在补搜…</div>';
    if (typeof hideLoading === 'function') hideLoading();
}

/* A 后：规范名补搜 → B 补变体 → C 同音纠错 → C2 纠错后补搜。
   规范名优先于纠错：豆瓣/别名给的是高置信身份，纠错只是兜底。
   任一步被新搜索打断就退出。 */
async function lvBackgroundPhases(state, plan, myId) {
    function alive() { return state.id === lvSearchSeq && myId === lvSearchSeq && !state.done; }

    if (!alive()) return;
    if (!state.hasStrong) {
        await lvRunCanonicalPhase(state, myId);
        if (!alive()) return;
        await lvPaint(state, false);
    }

    if (plan.variants && plan.variants.length && alive()) {
        var missed = state.backends.filter(function (b) {
            return b.status !== 'ok' && b.status !== 'timeout' && b.status !== 'error';
        });
        if (missed.length) {
            await lvRunPhase(state, 'B', plan.variants, missed);
            if (!alive()) return;
            await lvPaint(state, false);
        }
    }
    if (!alive()) return;

    if (!alive() || state.hasStrong) return;
    await lvRunCorrectionPhase(state, plan, myId);
    if (!alive()) return;
    await lvPaint(state, false);
}

/* ---------------- 4.3.0 条件补页 ----------------
   只在「第 1 页成功、total 比本页多、没有严格命中」时补第 2–3 页。
   预算 / 并发 / 冷却 / 429 熔断都在这里；首卡在 A 阶段已经上屏，补页只追加。 */
var LV_PAGE2_COOL_KEY = 'lvPage2CoolV1';
var LV_PAGE2_COOL_MS = 24 * 3600 * 1000;

/* 冷却按版本隔离：升版后旧版本把某个源判过 timeout，不能连累新版永远不补页。 */
function lvPage2CoolKey() {
    var v = '';
    try {
        if (typeof SITE_CONFIG !== 'undefined' && SITE_CONFIG && SITE_CONFIG.version) v = SITE_CONFIG.version;
    } catch (e) {}
    return LV_PAGE2_COOL_KEY + (v ? ':' + v : '');
}
function lvPage2Read() {
    try { return JSON.parse(localStorage.getItem(lvPage2CoolKey()) || '{}') || {}; } catch (e) { return {}; }
}
function lvPage2Write(obj) {
    try { localStorage.setItem(lvPage2CoolKey(), JSON.stringify(obj || {})); } catch (e) {}
}
function lvPage2Cooled(id) {
    var m = lvPage2Read(), x = m[String(id || '')];
    if (!x || !x.at) return false;
    return (Date.now() - x.at) < LV_PAGE2_COOL_MS;
}
function lvPage2Mark(id, kind) {
    var m = lvPage2Read();
    m[String(id || '')] = { at: Date.now(), kind: String(kind || 'cool') };
    /* 只保留最近 80 条，避免 localStorage 长胖 */
    var keys = Object.keys(m);
    if (keys.length > 80) {
        keys.sort(function (a, b) { return (m[a].at || 0) - (m[b].at || 0); });
        keys.slice(0, keys.length - 80).forEach(function (k) { delete m[k]; });
    }
    lvPage2Write(m);
}

/* 4.3.0-alpha4：补页不能等 A 全部结算——慢源会把 12s 顶满，补页永远没机会。
   每个源第 1 页一回来就入队，4 个 worker 后台跑；首卡上屏前不抢带宽。 */
function lvPage2Maybe(state, b) {
    if (!state || !state.stream || state.done || !lvFlagOn('page2')) return;
    if (!b || b.kind !== 'src' || b.strict) return;
    if (!b.total || b.total <= (b.page1Count || 0)) return;
    if (lvPage2Cooled(b.id)) return;
    if ((state.page2Used || 0) >= (state.page2Budget || 0)) return;
    if (b.page2Queued) return;
    b.page2Queued = true;
    b.page2Next = b.page2Next || 2;
    state.page2Queue.push(b);
    if (state.painted) lvPage2Kick(state);
}

function lvPage2Kick(state) {
    if (!state || !state.stream || state.done || state.page2Running) return;
    if (!state.page2Queue || !state.page2Queue.length) return;
    state.page2Running = true;
    function worker() {
        if (state.done || state.id !== lvSearchSeq) return Promise.resolve();
        if (!state.page2Queue.length || state.page2Used >= state.page2Budget) return Promise.resolve();
        var b = state.page2Queue.shift();
        var page = b.page2Next || 2;
        state.page2Used++;
        return lvFetchSource(b, state.plan.raw, page).then(function (r) {
            if (state.done || state.id !== lvSearchSeq) return;
            b.page2Queued = false;
            if (r.http === 429 || r.http === 403) { lvPage2Mark(b.id, 'deg'); return; }
            if (r.status === 'timeout' || r.status === 'error') { lvPage2Mark(b.id, 'cool'); return; }
            var added = lvAddItems(state, r.items || [], b);
            if (lvStrictItems(r.items || [], state)) { state.page2Hits = (state.page2Hits || 0) + 1; return; }
            if (added && page < 3 && state.page2Used < state.page2Budget) {
                b.page2Next = page + 1;
                b.page2Queued = true;
                state.page2Queue.push(b);
            }
        }).catch(function () {}).then(worker);
    }
    var ps = [];
    for (var i = 0; i < 4; i++) ps.push(worker());
    Promise.all(ps).then(function () {
        state.page2Running = false;
        if (state.page2Queue && state.page2Queue.length && !state.done && state.id === lvSearchSeq) lvPage2Kick(state);
    });
}

async function lvPage2Phase(state, myId) {
    if (!state || state.id !== lvSearchSeq || state.done || !lvFlagOn('page2')) return;
    if (state.page2Done) return;
    state.page2Done = true;
    state.page2 = 0;
    var budget = Math.min(Math.floor(1.5 * state.backends.length), 20);
    if (budget < 1) return;
    var used = 0, q = state.plan.raw;
    var queue = state.backends.filter(function (b) {
        if (b.kind !== 'src') return false;
        if (b.status === 'timeout' || b.status === 'error') return false;
        if (b.strict) return false;
        if (!b.total || b.total <= (b.page1Count || 0)) return false;
        if (lvPage2Cooled(b.id)) return false;
        return true;
    });
    if (!queue.length) return;

    async function worker() {
        while (queue.length && used < budget && state.id === lvSearchSeq && !state.done) {
            var b = queue.shift();
            for (var p = 2; p <= 3; p++) {
                if (used >= budget || state.id !== lvSearchSeq || state.done) return;
                used++;
                var r = await lvFetchSource(b, q, p);
                if (state.id !== lvSearchSeq || state.done) return;
                if (r.http === 429 || r.http === 403) { lvPage2Mark(b.id, 'deg'); return; }
                if (r.status === 'timeout' || r.status === 'error') { lvPage2Mark(b.id, 'cool'); return; }
                var added = lvAddItems(state, r.items || [], b);
                if (added && b.status === 'empty') b.status = 'ok';
                if (lvStrictItems(r.items || [], state)) { state.page2Hits = (state.page2Hits || 0) + 1; return; }
                if (!added) return;
            }
        }
    }
    var workers = [];
    for (var i = 0; i < 4; i++) workers.push(worker());
    await Promise.all(workers);
    state.page2 = used;
    if (used) {
        try { lvPaintStatus(state); } catch (e0) {}
        if (state.stream) lvStreamTick(state);
    }
}

/* ---------------- 主入口 ---------------- */
async function search() {
    if (window.isPasswordProtected && window.isPasswordVerified) {
        if (window.isPasswordProtected() && !window.isPasswordVerified()) {
            if (typeof showPasswordModal === 'function') showPasswordModal(); else console.error("showPasswordModal not defined");
            return;
        }
    }
    var query = document.getElementById('searchInput').value.trim();
    if (!query) {
        if (typeof showToast === 'function') showToast('请输入搜索内容', 'info');
        return;
    }
    if (typeof selectedAPIs === 'undefined' || selectedAPIs.length === 0) {
        if (typeof showToast === 'function') showToast('请至少选择一个API源', 'warning');
        return;
    }

    var myId = ++lvSearchSeq;
    try { if (lvSearchState && lvSearchState.hardTimer) clearTimeout(lvSearchState.hardTimer); } catch (e0) {}
    try { if (window.LVPerf) LVPerf.searchStart(); } catch (eP) {}
    if (typeof showLoading === 'function') showLoading();
    /* 4.4.1-TV：结果一出来焦点落到第一张卡，不用再按方向键找 */
    try { if (window.__TV_MODE && window.__tvFocusResults) window.__tvFocusResults(); } catch (eFR) {}

    try {
        if (typeof saveSearchHistory === 'function') saveSearchHistory(query);
        sessionStorage.setItem('lastSearchQuery', query);
        sessionStorage.setItem('lastPageView', 'searchResults');

        if (window.LVReach) { try { LVReach.probe(selectedAPIs); } catch (e0) { } }

        var plan = (window.LVQuery && typeof LVQuery.plan === 'function')
            ? LVQuery.plan(query)
            : { raw: query, norm: query, base: query, season: 0, display: query, variants: [], corrections: [] };

        var state = {
            id: myId, plan: plan, query: query, items: [], seen: {},
            backends: lvBuildBackends(), phase: '', corrected: null, canon: [], sug: null,
            hasStrong: false, aliasCanon: [], sugP: null,
            hint: window.__lvSearchHint || null, started: Date.now(), shows: [],
            stream: lvFlagOn('stream'), rendered: [], renderedKeys: {}, paintTimer: 0,
            page2Queue: [], page2Used: 0, page2Hits: 0, page2Running: false,
            page2Budget: 0, painted: false
        };
        state.page2Budget = Math.min(Math.floor(1.5 * state.backends.length), 20);
        lvSearchState = state;
        window.LVLastSearch = state;
        /* 整体 12s 硬顶从 T0 起算：不等 A 结算，否则最坏会拖成 6.5+12 */
        if (state.stream) state.hardTimer = setTimeout(function () { lvFinishSearch(state, myId); }, LV_BG_BUDGET);
        window.__lvSearchHint = null;

        if (!state.backends.length) {
            try { if (window.LVPerf) LVPerf.searchAbort('no_backends'); } catch (eP) {}
            if (typeof showToast === 'function') showToast('选中的源暂不可用，去设置里换几个试试', 'warning');
            if (typeof hideLoading === 'function') hideLoading();
            return;
        }

        /* 豆瓣建议从 T0 就开始拉，和 A 阶段并行；只有没强命中时才会 await。
           这样“规范名补搜”不会在慢源之后再多等一个 2 秒接口。 */
        var sugP = (window.LVSearchRank && LVSearchRank.suggest)
            ? LVSearchRank.suggest(query).catch(function () { return []; })
            : Promise.resolve([]);
        state.sugP = sugP;

        // 别名表（命中即按规范名加分）；失败不影响搜索
        try {
            var aliases = (window.LVSearchRank && LVSearchRank.loadAliases) ? await LVSearchRank.loadAliases() : [];
            state.aliasCanon = (window.LVSearchRank && LVSearchRank.aliasCanonicals)
                ? LVSearchRank.aliasCanonicals(query, aliases) : [];
            state.canon = lvCanonicals(plan).concat(state.aliasCanon);
        } catch (eA) {
            state.aliasCanon = [];
            state.canon = lvCanonicals(plan);
        }

        var resultsArea = document.getElementById('resultsArea');
        if (resultsArea) resultsArea.classList.remove('hidden');
        var resultsDiv = document.getElementById('results');
        if (resultsDiv) resultsDiv.innerHTML = '';
        var countElStart = document.getElementById('searchResultsCount');
        if (countElStart) countElStart.textContent = '0';
        lvEnsureStatusBar();
        lvPaintStatus(state);

        // A：原词，全部后端并行
        await lvRunPhase(state, 'A', [{ q: plan.raw }], state.backends);
        if (myId !== lvSearchSeq) return;
        await lvPaint(state, false);

        if (!state.stream) {
            await lvPage2Phase(state, myId);
            if (myId !== lvSearchSeq) return;
            await lvPaint(state, false);
        }

        if (state.stream) {
            if (!state.rendered.length) lvWaitHint(state);
            lvBackgroundPhases(state, plan, myId).then(function () {
                lvFinishSearch(state, myId);
            }, function (eB) {
                console.warn('后台补搜失败:', eB && eB.message);
                lvFinishSearch(state, myId);
            });
            return;
        }

        if (!state.hasStrong) {
            await lvRunCanonicalPhase(state, myId);
            if (myId !== lvSearchSeq) return;
            await lvPaint(state, false);
        }

        // B：只补「没回相关」的源/站
        if (plan.variants && plan.variants.length) {
            var missed = state.backends.filter(function (b) {
                return b.status !== 'ok' && b.status !== 'timeout' && b.status !== 'error';
            });
            if (missed.length) {
                await lvRunPhase(state, 'B', plan.variants, missed);
                if (myId !== lvSearchSeq) return;
                await lvPaint(state, false);
            }
        }

        // 还没找到：同音/删尾纠错，纠错命中后再补搜其余后端
        if (!state.hasStrong) {
            await lvRunCorrectionPhase(state, plan, myId);
            if (myId !== lvSearchSeq) return;
            await lvPaint(state, false);
        }

        await lvPaint(state, true);
        try { if (window.LVPerf) LVPerf.searchDone(state); } catch (eP) {}
    } catch (error) {
        console.error('搜索错误:', error);
        try { if (window.LVPerf) LVPerf.searchAbort('error'); } catch (eP) {}
        if (typeof showToast === 'function') {
            showToast(error && error.name === 'AbortError' ? '搜索请求超时，请检查网络连接' : '搜索请求失败，请稍后重试', 'error');
        }
    } finally {
        /* 旧搜索的 finally 不许关掉新搜索的遮罩（线上实测会把新搜索的加载态吃掉） */
        if (myId === lvSearchSeq && typeof hideLoading === 'function') hideLoading();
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
        if (window.__TV_MODE) {
            /* 电视：多季卡不累加集数（各季「1 集 / 网页」相加会变成「1 集+」） */
            var knownSeasons = (s.seasons || []).filter(function (x) { return x.episodes > 0; }).length;
            summary = n + ' 季' + (knownSeasons === n && eps > 0 ? ' · 共 ' + eps + ' 集' : '');
        } else {
            summary = n + ' 季' + (eps > 0 ? ' · ' + eps + ' 集' + (s.episodesUnknown ? '+' : '') : '');
        }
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
    if (s.related) badges += '<span class="lv-badge lv-badge-related">' + (s.possible ? '可能是' : '相关') + '</span>';
    if (s.altCount) badges += '<span class="lv-badge lv-badge-alt" title="' + lvSearchEsc((s.altTitles || []).join(' / ')) + '">另有 ' + s.altCount + ' 版</span>';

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
        + 'data-lv-i="' + index + '" '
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
    var hasWeb = !!(season.web && season.web.length);
    var prevMode = '';
    try {
      /* 同一部作品内切季时保留“源播放/内嵌网页”的选择；
         新点开一部作品则按这一季实际可用的形态选。 */
      if (window.__lvDetailCtx && window.__lvDetailCtx.show === s) prevMode = window.__lvDetailCtx.mode || '';
    } catch (eMode) {}
    var mode = season.hasNative ? 'src' : 'web';
    if (prevMode === 'web' && hasWeb) mode = 'web';
    var req = (window.__lvDetailReq || 0) + 1;
    window.__lvDetailReq = req;
    window.__lvDetailCtx = { index: index, si: si, show: s, season: season, mode: mode };
    window.__lvLastDetail = null;
    window.__lvPlayPic = season.cover || s.cover || '';
    try {
      if (window.__TV_MODE) {
        if (window.__tvDetailClear) window.__tvDetailClear();
        window.__tvDetailPending = true;
      }
    } catch (eTvP) {}
    if (window.LVCover && (season.cover || s.cover)) window.LVCover.remember(s.title, season.cover || s.cover);

    var modal = document.getElementById('modal');
    if (modal) modal.classList.remove('hidden');
    /* 4.3.0：先把标题占住。详情是异步拉的，旧逻辑要等 lvPaintDetail 才换标题，
       加载那一两秒里会露出上一部片的标题（点庆余年却显示小城之春）。 */
    try {
        var tEl = document.getElementById('modalTitle');
        if (tEl) {
            tEl.innerHTML = '<span class="break-words">' + lvSearchEsc(s.title) + '</span>'
                + '<span class="text-sm font-normal text-gray-400 ml-2">共 ' + (s.seasonCount || 1) + ' 季</span>';
        }
    } catch (eT) {}

    if (season.hasNative) {
        var b = season.bestNative || season.best;
        var go = function (pick) {
            if (req !== window.__lvDetailReq) return;
            var c = pick || b;
            if (!c) { lvPaintDetail(); return; }
            if (typeof showDetails === 'function') {
                /* showDetails 收到同一个 req 和作品上下文；返回时自己套详情壳。
                   “季”在这里是带 class 的可点击控件，不是一串静态文字。 */
                Promise.resolve(showDetails(
                    String(c.vod_id || ''), String(c.vod_name || c.name || s.title), String(c.source_code || c.code || ''),
                    { req: req, index: index, show: s, si: si, mode: mode }
                )).then(function () {
                    if (req === window.__lvDetailReq && !window.__lvDetailCtx) {
                        window.__lvDetailCtx = { index: index, si: si, show: s, season: season, mode: mode };
                        lvPaintDetail();
                    }
                }).catch(function () {});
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

/** 详情页外壳：一条横向季条 + 模式 segmented + 简介 + 源/网页两块。
    标题只在顶部模态标题里出现一次；这里不再重复片名，给季条和正文留空间。 */
function lvDetailHeaderHtml(s, si, tv) {
    var season = s.seasons[si];
    var tabs = '';
    if (s.seasonCount > 1) {
        tabs = '<div class="lv-dt-seasonbar">' +
            '<span class="lv-dt-seasonlab">选季</span>' +
            '<div class="lv-dt-seasons" role="tablist" aria-label="选择季">' + s.seasons.map(function (x, i) {
            var cls = 'lv-dt-season' + (i === si ? ' active' : '') + (x.hasNative ? '' : ' web');
            return '<button type="button" class="' + cls + '" role="tab" aria-selected="' + (i === si ? 'true' : 'false') + '" data-si="' + i + '">'
                + lvSearchEsc(x.label + (x.episodes > 0 ? ' ' + x.episodes + '集' : ''))
                + '</button>';
        }).join('') + '</div></div>';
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

    return tabs + mode + synopsis;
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
            if (!ctx || i === ctx.si) return;
            /* 4.4.3 修正：不再依赖详情上下文里的数组下标。
               搜索入口曾经没把 index 传进来，点季时 lvOpenShowAt(-1, i) 直接返回，
               看起来就是“季按钮点不动”。这里直接拿作品对象重新登记再切。 */
            if (window.LVSeries && ctx.show && typeof window.LVSeries.openShow === 'function') {
                window.LVSeries.openShow(ctx.show, i);
            } else {
                lvOpenShowAt(ctx.index, i);
            }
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

    if (window.__TV_MODE) {
        lvPaintTvDetail(ctx);
        return;
    }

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
    setTimeout(lvCenterActiveSeason, 0);
    try { if (window.LVPerf) LVPerf.detailReady(1); } catch (eP) {}
    try { if (window.LVFunnel) LVFunnel.detailReady(); } catch (eF) {}
}

/** 4.4.2 TV 专属详情页：电视上不做横向铺满的网页式头部，改为明确的遥控焦点区。 */
function lvPaintTvDetail(ctx) {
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

    var wrap = document.createElement('div');
    wrap.className = 'lv-tvd';
    var header = document.createElement('div');
    header.className = 'lv-detail-head lv-tvd-head';
    header.innerHTML = lvDetailHeaderHtml(s, si, true);

    var srcBody = document.createElement('div');
    srcBody.id = 'lvDetailSrcBody';
    srcBody.className = 'lv-detail-body';
    srcBody.innerHTML = srcHtml;

    var webBody = document.createElement('div');
    webBody.id = 'lvDetailWebBody';
    webBody.className = 'lv-detail-body';
    webBody.innerHTML = lvWebPanelHtml(s, si);

    wrap.appendChild(header);
    wrap.appendChild(srcBody);
    wrap.appendChild(webBody);
    contentEl.innerHTML = '';
    contentEl.appendChild(wrap);

    lvBindDetail(header, s, si, srcBody, webBody);
    lvSetDetailMode(ctx.mode);
    modal.classList.remove('hidden');
    setTimeout(lvCenterActiveSeason, 0);
    try { if (window.__tvDetailInit) window.__tvDetailInit(); } catch (eTvI) {}
    try { if (window.LVPerf) LVPerf.detailReady(1); } catch (eP) {}
    try { if (window.LVFunnel) LVFunnel.detailReady(); } catch (eF) {}
}

/* 当前季在横向季条里居中，8 季以上时不用自己找当前选中项。 */
function lvCenterActiveSeason() {
    try {
        var bar = document.querySelector('#modalContent .lv-dt-seasons');
        var cur = bar && bar.querySelector('.lv-dt-season.active');
        if (!bar || !cur || !bar.getBoundingClientRect) return;
        var br = bar.getBoundingClientRect(), cr = cur.getBoundingClientRect();
        if (!br.width || !cr.width) return;
        if (cr.left < br.left || cr.right > br.right) {
            bar.scrollLeft += (cr.left - br.left) - (br.width - cr.width) / 2;
        }
    } catch (e) {}
}

/** 4.4.3：裸详情（首页/历史/原始结果/直开）补一次作品级季信息。
    不阻塞首屏；解析到多季后再套同一套季条。req 不一致说明用户已经离开或
    切到别的详情，旧请求不能回来把当前季重置回第一季。 */
function lvAttachSeasonsForDetail(req, title, sourceCode, vodId) {
    if (!window.LVSeries || typeof window.LVSeries.resolve !== 'function') return;
    var atTitle = String(title || '');
    var atSource = String(sourceCode || '');
    var atId = String(vodId || '');
    window.LVSeries.resolve(atTitle, { source: atSource, id: atId }).then(function (show) {
        if (!show || !show.seasons || show.seasons.length < 2) return;
        if (window.__lvDetailReq !== req) return;
        var modal = document.getElementById('modal');
        if (!modal || modal.classList.contains('hidden')) return;
        var si = window.LVSeries.pickSeasonIndex(show, atTitle, atSource, atId, 0);
        if (si < 0) si = show.defaultSeason || 0;
        var season = show.seasons[si] || show.seasons[0];
        var idx = (typeof window.LVSeries.register === 'function') ? window.LVSeries.register(show) : -1;
        window.__lvDetailCtx = {
            index: idx, si: si, show: show, season: season,
            mode: season.hasNative ? 'src' : 'web'
        };
        try {
            if (window.__TV_MODE) {
                if (window.__tvDetailClear) window.__tvDetailClear();
                window.__tvDetailPending = true;
            }
        } catch (eTv) {}
        lvPaintDetail();
    }).catch(function () {});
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

/* ============================================================
 * 4.4.2 TV 专属详情页遥控焦点
 * 不再让 tv_nav 按几何位置在弹层里“猜”焦点：这里明确列出
 * 季切换、模式切换、继续看、排序、集数、网页行，按顺序可达。
 * ============================================================ */
(function () {
    function qsa(root, sel) {
        try { return [].slice.call(root.querySelectorAll(sel)); } catch (e) { return []; }
    }
    function vis(el) {
        if (!el || el.hasAttribute('disabled')) return false;
        try {
            var r = el.getBoundingClientRect();
            return r.width > 0 && r.height > 0;
        } catch (e) { return true; }
    }
    function visible(arr) { return (arr || []).filter(vis); }
    function activeDetail() {
        var m = document.getElementById('modal');
        return !!(window.__TV_MODE && m && !m.classList.contains('hidden') && m.querySelector('.lv-tvd'));
    }
    function build() {
        var modal = document.getElementById('modal');
        var wrap = modal && modal.querySelector('.lv-tvd');
        if (!wrap) return null;
        var header = wrap.querySelector('.lv-tvd-head') || wrap;
        var body = document.getElementById('lvDetailSrcBody') || wrap;
        var web = document.getElementById('lvDetailWebBody') || wrap;
        return {
            seasons: visible(qsa(header, '.lv-dt-season')),
            modes: visible(qsa(header, '.lv-mode-tabs button')),
            resume: visible(qsa(body, '#lvResumeBtn'))[0] || null,
            tools: visible(qsa(body, '.lv-ep-tools button')),
            episodes: visible(qsa(body, '#episodesGrid .episode-btn')),
            webs: visible(qsa(web, '.lv-web-row'))
        };
    }
    function locate(el, g) {
        if (!el || !g) return null;
        var keys = ['seasons', 'modes', 'tools', 'episodes', 'webs'];
        for (var k = 0; k < keys.length; k++) {
            var arr = g[keys[k]] || [];
            for (var i = 0; i < arr.length; i++) {
                if (arr[i] === el) return { kind: keys[k], index: i, el: el };
            }
        }
        if (g.resume && el === g.resume) return { kind: 'resume', index: 0, el: el };
        return null;
    }
    function modeOf() {
        try { return (window.__lvDetailCtx && window.__lvDetailCtx.mode) || 'src'; } catch (e) { return 'src'; }
    }
    function modeBtn(g) {
        var want = modeOf();
        for (var i = 0; i < g.modes.length; i++) {
            if (g.modes[i].getAttribute('data-mode') === want) return g.modes[i];
        }
        return g.modes[0] || null;
    }
    function lastSeason(g) { return g.seasons.length ? g.seasons[g.seasons.length - 1] : null; }
    function firstContent(g) {
        if (modeOf() === 'web') return g.webs[0] || modeBtn(g) || lastSeason(g);
        if (g.resume) return g.resume;
        if (g.episodes.length) return g.episodes[0];
        if (g.tools.length) return g.tools[0];
        return modeBtn(g) || lastSeason(g);
    }
    function focusEl(el) {
        if (!el) return;
        try { if (window.__tvFocus) window.__tvFocus(el, true); else el.focus(); } catch (e) {}
    }
    function current(g) {
        var loc = locate(document.activeElement, g);
        if (loc) return loc;
        return state && state.last ? locate(state.last, g) : null;
    }
    var state = { last: null, ready: false };

    window.__tvDetailVisible = function () {
        return activeDetail();
    };
    window.__tvDetailClear = function () {
        state.last = null;
        state.ready = false;
        window.__tvDetailPending = false;
    };
    window.__tvDetailInit = function () {
        if (!activeDetail()) return;
        var g = build();
        if (!g) return;
        state.ready = true;
        window.__tvDetailPending = false;
        var target = firstContent(g);
        if (target) {
            state.last = target;
            focusEl(target);
        }
    };

    /**
     * 返回 'handled' 表示本层已处理；BACK 返回空串，交给 tv_nav 的 closeTopModal，
     * 这样返回时的搜索页焦点恢复逻辑不会丢。
     */
    window.__tvDetailKey = function (name) {
        if (!activeDetail()) return '';
        if (name === 'BACK') return '';
        if (window.__tvDetailPending) return 'handled';
        var g = build();
        if (!g) return '';
        var loc = current(g);
        if (!loc) {
            var first = firstContent(g);
            if (first) { state.last = first; focusEl(first); }
            return 'handled';
        }
        if (name === 'OK') {
            var el = loc.el;
            if (loc.kind === 'season') window.__tvDetailPending = true;
            try { el.click(); } catch (e) {}
            if (loc.kind === 'season') return 'handled';
            /* 模式切换后仍停在 tab 上；要进内容再按“下”，避免抢焦点。 */
            state.last = el;
            return 'handled';
        }
        var dir = name === 'LEFT' ? 'left' : name === 'RIGHT' ? 'right' : name === 'UP' ? 'up' : name === 'DOWN' ? 'down' : '';
        if (!dir) return 'handled';
        var target = null;
        function step(arr, delta) {
            if (!arr.length) return null;
            var n = arr.indexOf(loc.el);
            if (n < 0) n = 0;
            return arr[Math.max(0, Math.min(arr.length - 1, n + delta))];
        }
        if (loc.kind === 'seasons') {
            if (dir === 'left' || dir === 'right') target = step(g.seasons, dir === 'left' ? -1 : 1);
            else if (dir === 'down') target = modeBtn(g);
        } else if (loc.kind === 'modes') {
            if (dir === 'left' || dir === 'right') target = step(g.modes, dir === 'left' ? -1 : 1);
            else if (dir === 'down') target = firstContent(g);
            else target = lastSeason(g);
        } else if (loc.kind === 'resume') {
            if (dir === 'up') target = modeBtn(g) || lastSeason(g);
            else if (dir === 'down') target = g.tools[0] || g.episodes[0] || modeBtn(g);
        } else if (loc.kind === 'tools') {
            if (dir === 'left' || dir === 'right') target = step(g.tools, dir === 'left' ? -1 : 1);
            else if (dir === 'up') target = g.resume || modeBtn(g) || lastSeason(g);
            else if (dir === 'down') target = g.episodes[0] || modeBtn(g);
        } else if (loc.kind === 'episodes') {
            var n = g.episodes.indexOf(loc.el);
            if (n < 0) n = 0;
            if (dir === 'left') target = g.episodes[Math.max(0, n - 1)];
            else if (dir === 'right') target = g.episodes[Math.min(g.episodes.length - 1, n + 1)];
            else if (dir === 'down') target = n + 6 < g.episodes.length ? g.episodes[n + 6] : null;
            else if (dir === 'up') {
                if (n >= 6) target = g.episodes[n - 6];
                else target = g.tools.length ? g.tools[g.tools.length - 1] : (g.resume || modeBtn(g) || lastSeason(g));
            }
        } else if (loc.kind === 'webs') {
            if (dir === 'up') target = g.webs[loc.index - 1] || modeBtn(g) || lastSeason(g);
            else if (dir === 'down') target = g.webs[loc.index + 1] || null;
            else if (dir === 'left' || dir === 'right') target = null;
        }
        if (target) {
            state.last = target;
            focusEl(target);
        }
        return 'handled';
    };
})();

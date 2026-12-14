/* ============================================================
 * web_shim.js —— 网页版适配层（4.4.0-web）
 *
 * 只做两件事：
 *   1. 把 Tauri 的 make_http_request 契约，用 fetch + 边缘代理实现。
 *      全项目 15 处 `window.__TAURI_INTERNALS__.invoke(...)` 因此自动走代理，
 *      业务代码一行不改。
 *   2. 在没有 MSE 的浏览器（iOS < 17.1）上，给 hls.js 提供原生 HLS 替身，
 *      loadSource / attachMedia / on(Events.*) / startLoad 全部照原契约实现。
 *
 * 真 Tauri 容器内立即退出，对 App 零影响。
 * 兼容 Chromium 74：不用可选链、空值合并、箭头函数。
 * ============================================================ */
(function () {
    'use strict';
    if (window.__LV_WEB_SHIM__) return;
    window.__LV_WEB_SHIM__ = 1;

    /* 真容器判定：命中任意一条就完全退出 */
    if (window.__TAURI_INTERNALS__ && window.__TAURI_INTERNALS__.invoke) return;
    if (window.__TAURI_IPC__ || window.__TAURI_METADATA__) return;
    if (window.location.protocol === 'tauri:') return;
    if (navigator.userAgent.indexOf('Tauri') >= 0) return;

    var PROXY = window.LV_WEB_PROXY || '/p?u=';
    var DEBUG = /[?&]lvdebug=1/.test(location.search);

    function log() {
        if (!DEBUG || !window.console) return;
        var a = ['[web]'];
        for (var i = 0; i < arguments.length; i++) a.push(arguments[i]);
        console.log.apply(console, a);
    }

    /* 任何绝对地址 -> 代理地址 */
    function toProxy(url) {
        var s = String(url || '');
        if (!s) return s;
        if (s.indexOf(PROXY) === 0) return s;
        if (!/^https?:\/\//i.test(s)) return s;
        return PROXY + encodeURIComponent(s);
    }
    window.LV_WEB_TO_PROXY = toProxy;

    /* 媒体地址策略（2026-12-14 实测修正）：
       - http 必代理：https 页面混内容会被浏览器拦
       - https 一律直连：采集站的 m3u8 / key / 分片都带 `Access-Control-Allow-Origin: *`，
         iOS 原生 HLS 和安卓 hls.js 都能直吃。此前强制 m3u8 走代理有两个坏处：
           ① Cloudflare 出境到国内采集站常 500（huyall/gsuus 实测）
           ② 视频流量全压在 Worker 上，免费额度扛不住
       只有当源站不给 CORS 时，才需要在 hlsConfig.loader 层做按需代理。 */
    function toProxyMedia(url) {
        var s = String(url || '');
        if (!/^https?:\/\//i.test(s)) return s;
        if (/^http:\/\//i.test(s)) return toProxy(s);
        return s;
    }

    /* ---------- 1. make_http_request 的网页实现 ---------- */
    /* ---------- 豆瓣封面数据层改写（第七轮最终方案） ----------
       之前在 DOM 层用 MutationObserver 拦 <img src>，真机上仍偶发黑图——时序不可控。
       现改为在豆瓣 API 的 JSON 返回业务代码之前，直接把 cover 字段里的
       doubanio.com 地址替换成代理地址。业务代码拿到的 cover 天然就是代理 URL，
       渲染出的 <img src> 无需任何前端拦截，不存在时序问题。
       JSON 里豆瓣返回的是 https:\/\/img2.doubanio.com\/... 转义形式，一并处理。 */
    function rewriteDoubanCovers(text) {
        if (!text || typeof text !== 'string' || text.length > 3e6) return text;
        if (text.indexOf('doubanio.com') < 0) return text;
        /* 豆瓣 JSON 的斜杠转义是混合形式：https://img2.doubanio.com\/view\/...
           （前半普通、路径部分 \/）。所以不能按域名开头精确匹配——
           改为匹配所有 https URL（字符集允许 \ 和 /），回调里只改豆瓣的，
           其余原样返回。 */
        return text.replace(/https:[^\s"',}{]+/g, function (m) {
            if (!/doubanio\.com/i.test(m)) return m;
            var real = m.split('\\/').join('/');
            return PROXY + encodeURIComponent(real);
        });
    }

    function proxyFetch(o) {
        o = o || {};
        var target = toProxy(o.url);
        var secs = Math.max(3, Number(o.timeout_secs) || 20);
        var ctl = new AbortController();
        var timer = setTimeout(function () { try { ctl.abort(); } catch (e) {} }, secs * 1000);
        var opt = { method: o.method || 'GET', signal: ctl.signal, cache: 'no-store', redirect: 'follow' };
        if (o.headers) opt.headers = o.headers;

        log('GET', o.url);
        return fetch(target, opt).then(function (r) {
            clearTimeout(timer);
            return r.text().then(function (body) {
                var h = {};
                r.headers.forEach(function (v, k) { h[k] = v; });
                if (o.url && /movie\.douban\.com/i.test(o.url)) {
                    body = rewriteDoubanCovers(body);
                }
                return { status: r.status, headers: h, body: body };
            });
        }).catch(function (e) {
            clearTimeout(timer);
            throw new Error('web proxy failed: ' + ((e && e.message) || e));
        });
    }

    function invoke(cmd, args) {
        if (cmd === 'make_http_request') return proxyFetch(args && args.options);
        /* 下载、更新、文件系统等原生能力，网页版没有，明确失败而不是静默挂起 */
        return Promise.reject(new Error('web: command "' + cmd + '" is not available in browser'));
    }

    window.__TAURI_INTERNALS__ = { invoke: invoke };
    /* apiUtils 的 isLikelyTauriEnvironment() 只认 __TAURI__ / __TAURI_IPC__ / __TAURI_METADATA__，
       所以这个也必须设，否则 executeApiRequest 会退到裸 fetch 分支 */
    window.__TAURI__ = { invoke: invoke, core: { invoke: invoke }, tauri: { invoke: invoke } };

    /* ---------- 2. 无 MSE 时的原生 HLS 替身 ---------- */
    var EV = {
        MANIFEST_PARSED: 'hlsManifestParsed',
        ERROR: 'hlsError',
        FRAG_LOADED: 'hlsFragLoaded',
        LEVEL_LOADED: 'hlsLevelLoaded'
    };
    var ET = {
        NETWORK_ERROR: 'networkError',
        MEDIA_ERROR: 'mediaError',
        OTHER_ERROR: 'otherError'
    };

    function NativeHls(cfg) {
        this._ev = {};
        this._media = null;
        this._url = '';
        this._cfg = cfg || {};
        this._started = false;
    }
    NativeHls.prototype.on = function (ev, fn) {
        (this._ev[ev] = this._ev[ev] || []).push(fn);
        return this;
    };
    NativeHls.prototype._fire = function (ev, data) {
        var a = this._ev[ev] || [];
        for (var i = 0; i < a.length; i++) {
            try { a[i](ev, data); } catch (e) { console.warn('[web] hls handler error', e); }
        }
    };
    NativeHls.prototype.loadSource = function (u) {
        this._url = u || '';
        if (this._media) this._bind();
        return this;
    };
    NativeHls.prototype.attachMedia = function (v) {
        this._media = v;
        if (this._url) this._bind();
        return this;
    };
    NativeHls.prototype._bind = function () {
        var self = this;
        var v = this._media;
        if (!v || v.__lvNativeBound) return;
        v.__lvNativeBound = 1;

        /* 原生通道没有 manifest 解析阶段，用元数据就绪代替。
           注意 handler 在这里面调 video.play()，不触发就不会自动播 */
        v.addEventListener('loadedmetadata', function () {
            self._fire(EV.MANIFEST_PARSED, { levels: [{ bitrate: 0 }] });
        });
        /* loading 遮罩靠 FRAG_LOADED / LEVEL_LOADED 关闭，原生通道用首帧事件代替 */
        v.addEventListener('loadeddata', function () {
            self._fire(EV.LEVEL_LOADED, {});
            self._fire(EV.FRAG_LOADED, { frag: { duration: 0 } });
        });
        v.addEventListener('error', function () {
            var c = (v.error && v.error.code) || 0;
            var type = (c === 3 || c === 4) ? ET.MEDIA_ERROR : ET.NETWORK_ERROR;
            self._fire(EV.ERROR, {
                fatal: true,
                type: type,
                details: 'nativeError' + c,
                response: { code: 0 }
            });
        });

        try {
            v.src = this._url;
            v.load();
        } catch (e) {
            console.warn('[web] native attach failed', e);
        }
    };
    NativeHls.prototype.startLoad = function () {
        try { if (this._media) this._media.load(); } catch (e) {}
    };
    NativeHls.prototype.recoverMediaError = function () {
        /* 原生通道无可恢复的 SourceBuffer，交给 failover 换源 */
    };
    NativeHls.prototype.swapAudioCodec = function () {};
    NativeHls.prototype.destroy = function () {
        var v = this._media;
        if (v && v.__lvNativeBound) {
            v.__lvNativeBound = 0;
            try { v.pause(); v.removeAttribute('src'); v.load(); } catch (e) {}
        }
        this._media = null;
        this._ev = {};
    };

    function installNativeHls() {
        if (!window.Hls || window.__LV_NATIVE_HLS__) return;

        var Orig = window.Hls;
        /* MSE 可用（安卓 / 桌面 / iOS 17.1+ 的 MMS）就完全不碰，走 hls.js 原路径 */
        var ok = false;
        try { ok = typeof Orig.isSupported === 'function' && Orig.isSupported(); } catch (e) {}
        if (ok) { log('MSE available, keep hls.js'); return; }

        /* 事件名和错误类型沿用原库常量，否则 handler 里的 === 比较会失配 */
        EV = Orig.Events || EV;
        ET = Orig.ErrorTypes || ET;

        /* 注意：不能整体替换 window.Hls。
           player_dplayer_handler.js:542 有 `class LvHlsLoader extends Hls.DefaultConfig.loader`，
           在脚本解析期就求值，DefaultConfig 缺失会让整个播放器文件直接抛错。
           所以只换构造行为，静态属性逐个透传。 */
        var Patched = function (cfg) { return new NativeHls(cfg); };
        var names = [];
        try { names = Object.getOwnPropertyNames(Orig); } catch (e) {}
        for (var i = 0; i < names.length; i++) {
            var k = names[i];
            if (k === 'prototype' || k === 'length' || k === 'name') continue;
            try { Object.defineProperty(Patched, k, Object.getOwnPropertyDescriptor(Orig, k)); } catch (e) {}
        }
        Patched.isSupported = function () { return true; };
        if (!Patched.DefaultConfig) Patched.DefaultConfig = Orig.DefaultConfig;

        window.Hls = Patched;
        window.__LV_NATIVE_HLS__ = 1;
        log('no MSE, native HLS shim installed');
    }

    /* ---------- 2b. 海报代理 ----------
       cover.js:379 把图片地址直接写进 <img src>，源站一律校验 Referer，
       网页域打开就是黑图。用 MutationObserver 扫描所有 img，把跨域图片改走代理。
       同时处理 data-cover：LVCover.fail 会读它回填 src。 */
    function isCrossOrigin(u) {
        return /^https?:\/\//i.test(u) && u.indexOf(location.origin) !== 0 && u.indexOf(PROXY) !== 0;
    }
    function patchImg(img) {
        /* 2026-12-14 第三次实测修正，按图床分策略：
           - doubanio.com：防盗链只认豆瓣自己的 Referer，直连 418/403 → 必须走代理
             （代理自动带源站 Referer，实测 200）
           - 其余图床（img.guangsuimage / pic.wujintupian / imgzy360:7788 等）：
             浏览器直连全 200，<img> 又不受 CORS 限制 → 直连
           之前两版都错在"一刀切"：第一版全代理（图床经 CF 被拒→黑），第二版全直连
           （豆瓣图 418→黑）。 */
        try {
            var src = img.getAttribute('src') || '';
            if (isDoubanImg(src) && src.indexOf(PROXY) !== 0) {
                img.setAttribute('src', toProxy(src));
                return;
            }
            var orig = img.getAttribute('data-orig-src') || '';
            if (orig && isCrossOrigin(orig)) {
                if (isDoubanImg(orig)) {
                    img.setAttribute('src', toProxy(orig));
                } else {
                    img.setAttribute('src', orig);
                }
                img.removeAttribute('data-orig-src');
            }
        } catch (e) {}
    }
    function isDoubanImg(u) {
        return /doubanio\.com|douban\.com/i.test(String(u || ''));
    }
    function scanImages() {
        var list = document.querySelectorAll ? document.querySelectorAll('img[src],img[data-cover]') : [];
        for (var i = 0; i < list.length; i++) patchImg(list[i]);

        /* 体检走 Cloudflare 出口，国内源被拒是云端网络限制，不代表本机不能播。
           给体检弹窗补一行说明，避免把红色误读成"片子坏了"。只注入一次。 */
        try {
            var meta = document.getElementById('lvUpMeta');
            if (meta && !meta.__lvWebNote) {
                meta.__lvWebNote = 1;
                var tip = document.createElement('div');
                tip.style.cssText = 'color:#fbbf24;font-size:11px;margin-top:4px;line-height:1.5';
                tip.textContent = '网页版提示：本结果由 Cloudflare 云端出口测得，国内源被拒属正常；不代表你手机直连不能播，实际以点片播放为准。';
                meta.appendChild(tip);
            }
        } catch (e) {}
    }
    function installImageProxy() {
        scanImages();
        if (!window.MutationObserver) {
            setInterval(scanImages, 1500);
            return;
        }
        var mo = new MutationObserver(function () { scanImages(); });
        try {
            mo.observe(document.documentElement || document, {
                childList: true, subtree: true,
                attributes: true, attributeFilter: ['src', 'data-cover']
            });
        } catch (e) {
            setInterval(scanImages, 1500);
        }

        /* 兜底：MutationObserver 可能晚于图片请求触发，豆瓣图直连已 418 → onerror
           → LVCover.fail 要隐藏。拦一次 fail：豆瓣图改走代理重试，其余照旧。 */
        var tries = 0;
        var timer = setInterval(function () {
            var LC = window.LVCover;
            if (LC && typeof LC.fail === 'function' && !LC.__lvWrapped) {
                LC.__lvWrapped = 1;
                var origFail = LC.fail;
                LC.fail = function (img) {
                    try {
                        var src = img && img.getAttribute && (img.getAttribute('src') || '');
                        if (src && isDoubanImg(src) && src.indexOf(PROXY) !== 0 && !img.__lvDbRetry) {
                            img.__lvDbRetry = 1;
                            img.setAttribute('src', toProxy(src));
                            return;
                        }
                    } catch (e) {}
                    return origFail(img);
                };
                clearInterval(timer);
            }
            if (++tries > 100) clearInterval(timer);
        }, 100);
    }

    /* ---------- 2c. 诊断文本域 ----------
       捕获控制台错误、未处理异常、播放器事件，写进页面右下角可复制的文本框。
       用户点一次新片，复制全文发回来即可，不用开开发者工具。 */
    function installDiag() {
        var lines = [];
        var MAX = 400;
        function push(tag, args) {
            var parts = [];
            for (var i = 0; i < args.length; i++) {
                var a = args[i];
                try {
                    parts.push(typeof a === 'string' ? a : JSON.stringify(a));
                } catch (e) { parts.push(String(a)); }
            }
            lines.push(new Date().toISOString().slice(11, 19) + ' [' + tag + '] ' + parts.join(' '));
            if (lines.length > MAX) lines.shift();
            if (ta) ta.value = lines.join('\n');
        }
        window.LVWebDiag = {
            push: push,
            dump: function () { return lines.join('\n'); },
            clear: function () { lines.length = 0; if (ta) ta.value = ''; }
        };

        var box = document.createElement('div');
        box.id = 'lvWebDiag';
        box.style.cssText = 'position:fixed;right:8px;bottom:8px;z-index:99999;width:270px;' +
            'font:12px/1.4 monospace;color:#ddd;background:#111;border:1px solid #444;border-radius:6px;overflow:hidden';
        var bar = document.createElement('div');
        bar.style.cssText = 'display:flex;gap:6px;padding:6px;background:#222;align-items:center';
        var title = document.createElement('span');
        title.textContent = 'web diag';
        title.style.cssText = 'flex:1;color:#7bd';
        var btnCopy = document.createElement('button');
        btnCopy.textContent = 'copy';
        var btnClose = document.createElement('button');
        btnClose.textContent = 'hide';
        var btnShow = document.createElement('button');
        btnShow.textContent = 'diag';
        btnShow.style.cssText = 'position:fixed;right:8px;bottom:8px;z-index:99999;display:none;' +
            'font:12px monospace;padding:5px 9px;color:#ddd;background:#111;border:1px solid #444;border-radius:6px';
        var ta = document.createElement('textarea');
        ta.readOnly = true;
        ta.style.cssText = 'display:block;width:100%;height:210px;box-sizing:border-box;' +
            'border:0;background:#111;color:#ccc;font:11px/1.35 monospace;padding:6px;resize:none';
        bar.appendChild(title);
        bar.appendChild(btnCopy);
        bar.appendChild(btnClose);
        box.appendChild(bar);
        box.appendChild(ta);

        function ready() {
            var host = document.body || document.documentElement;
            if (!host || typeof host.appendChild !== 'function') return;
            /* 2026-12-14 用户要求隐藏：默认不显示任何诊断 UI（含右下角按钮），
               URL 加 ?lvdebug=1 才显示。日志收集照常，需要时加参数即可取。 */
            if (!DEBUG) return;
            host.appendChild(box);
            host.appendChild(btnShow);
            push('env', 'url=' + location.href);
            push('env', 'ua=' + navigator.userAgent);
            push('env', 'proxy=' + PROXY + ' nativeHls=' + !!window.__LV_NATIVE_HLS__ +
                ' MSE=' + (window.MediaSource ? 'MediaSource' : (window.ManagedMediaSource ? 'ManagedMediaSource' : 'none')));
        }
        if (document.body) ready(); else document.addEventListener('DOMContentLoaded', ready);

        btnClose.onclick = function () { box.style.display = 'none'; btnShow.style.display = 'block'; };
        btnShow.onclick = function () { box.style.display = 'block'; btnShow.style.display = 'none'; };
        btnCopy.onclick = function () {
            ta.value = lines.join('\n');
            ta.focus(); ta.select();
            var ok = false;
            try { ok = document.execCommand('copy'); } catch (e) {}
            if (!ok && navigator.clipboard) navigator.clipboard.writeText(ta.value).catch(function () {});
            btnCopy.textContent = ok ? 'copied' : 'select+copy';
            setTimeout(function () { btnCopy.textContent = 'copy'; }, 1500);
        };

        /* 控制台与异常兜底 */
        var origErr = console.error, origWarn = console.warn;
        console.error = function () { push('error', arguments); origErr.apply(console, arguments); };
        console.warn = function () { push('warn', arguments); origWarn.apply(console, arguments); };
        window.addEventListener('error', function (e) {
            push('onerror', (e.message || '') + ' @ ' + (e.filename || '') + ':' + (e.lineno || '') +
                (e.target && e.target.src ? ' src=' + e.target.src : ''));
        }, true);
        window.addEventListener('unhandledrejection', function (e) {
            push('reject', (e.reason && (e.reason.message || e.reason)) || e);
        });

        /* 记录所有代理请求的状态，定位新片到底卡在 manifest / key / 分片哪一段 */
        var origFetch = window.fetch;
        window.fetch = function (url, opt) {
            var u = String(url && url.url ? url.url : url);
            if (u.indexOf(PROXY) === 0 || u.indexOf('/p?u=') === 0) {
                push('fetch>', u.slice(0, 180));
                return origFetch.apply(window, arguments).then(function (r) {
                    push('fetch<', r.status + ' ' + (r.headers.get('content-type') || '') + ' ' + u.slice(0, 120));
                    return r;
                }, function (e) {
                    push('fetch!', (e && e.message) + ' ' + u.slice(0, 120));
                    throw e;
                });
            }
            return origFetch.apply(window, arguments);
        };

        /* 播放器关键事件：playing / error / waiting */
        document.addEventListener('playing', function (e) {
            try { push('playing', 't=' + (e.target.currentTime || 0).toFixed(2) + ' ' + (e.target.currentSrc || '').slice(0, 140)); } catch (x) {}
        }, true);
        document.addEventListener('error', function (e) {
            try {
                if (e.target && e.target.tagName === 'VIDEO') {
                    push('video-error', 'code=' + (e.target.error && e.target.error.code) +
                        ' src=' + (e.target.currentSrc || '').slice(0, 160));
                }
            } catch (x) {}
        }, true);
    }

    /* ---------- 3. DPlayer 构造时改写播放地址 ---------- */
    function wrapDPlayer() {
        var O = window.DPlayer;
        if (!O || window.__LV_DP_WRAPPED__) return;
        window.__LV_DP_WRAPPED__ = 1;
        var W = function (opts) {
            try {
                if (opts && opts.video && opts.video.url) {
                    opts.video.url = toProxyMedia(opts.video.url);
                    log('media ->', opts.video.url);
                }
            } catch (e) {}
            return new O(opts);
        };
        W.prototype = O.prototype;
        window.DPlayer = W;
    }

    /* ---------- 启动 ---------- */
    installDiag();      /* 先装诊断，才能捕获后续所有错误 */
    installNativeHls();
    wrapDPlayer();
    installImageProxy();

    /* 脚本在 body 末尾、业务脚本之后加载时兜底：等 DOM 就绪再包一次 */
    if (!window.__LV_DP_WRAPPED__ || !window.__LV_NATIVE_HLS__) {
        var tries = 0;
        var timer = setInterval(function () {
            installNativeHls();
            wrapDPlayer();
            if ((window.__LV_DP_WRAPPED__ && window.__LV_NATIVE_HLS__) || ++tries > 40) clearInterval(timer);
        }, 50);
    }

    log('shim ready, proxy =', PROXY, 'nativeHls =', !!window.__LV_NATIVE_HLS__);
})();

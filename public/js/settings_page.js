/* ============================================================
 * 4.0.2 · 设置页「备份与清理」「关于」
 *
 * 只做三件事：
 *   1. 全量备份（设置 + 源 + 网页源 + 观看记录）走 config_io.js
 *   2. 安全清理缓存（封面/榜单/网页目录/接口缓存），不动观看记录和源
 *   3. 关于：版本、检查更新（读远端 package.json）；重置所有数据放到页面最底部
 *
 * 兼容 Chromium 74；不碰搜索/播放。
 * ============================================================ */
(function () {
  'use strict';

  var CACHE_KEYS = [
    'lvCoverIndex',          // 片名 → 封面
    'lvFeedCache',           // 首页信号流
    'lvWebCatalogLocalV2',   // 网页目录
    'lvSrcReach',            // 源探活
    'lvSrcLastV1',           // 源体检结果
    'chartsJson', 'chartsDay' // 豆瓣榜单快照
  ];
  var UA = 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36';

  function $(id) { return document.getElementById(id); }
  function log() {
    try { console.log.apply(console, ['[set]'].concat([].slice.call(arguments))); } catch (e) {}
  }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function toast(m, t) { if (typeof showToast === 'function') showToast(m, t || 'info'); }
  function ui() { return window.LVSrcUI || null; }

  function injectCss() {
    if ($('lvSetCss')) return;
    var st = document.createElement('style');
    st.id = 'lvSetCss';
    st.textContent = [
      '.lv-set-body > * + *{margin-top:10px}',
      '.lv-set-h{font-size:11.5px;letter-spacing:.04em;color:#7b869c;margin:8px 2px 0;font-weight:600}',
      '.lv-set-h:first-child{margin-top:0}',
      '.lv-set-card{background:#151515;border:1px solid #242424;border-radius:12px;padding:2px 12px 10px}',
      '.lv-set-row{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:11px 0;border-bottom:1px solid #1d2330}',
      '.lv-set-name{font-size:13px;color:#dbe3f0;line-height:1.35}',
      '.lv-set-sub{font-size:11px;color:#7b869c;line-height:1.45;margin-top:3px}',
      '.lv-set-note{font-size:10.5px;color:#5f6878;line-height:1.5;padding-top:10px}',
      '.lv-set-btn{background:#1e2534;border:1px solid #2d3748;color:#dbe3f0;border-radius:8px;padding:7px 12px;font-size:12px;cursor:pointer;flex:0 0 auto}',
      '.lv-set-btn[disabled]{opacity:.5}',
      '.lv-set-btn.danger{border-color:#7f1d1d;background:#2a1215;color:#fca5a5}',
      '.lv-set-seg{display:flex;gap:8px;padding:2px 0 8px;flex-wrap:wrap}',
      '.lv-set-seg .fsdir-btn{flex:1;min-width:84px;padding:8px 10px;border-radius:9px;border:1px solid #2d3748;background:#1a1a1a;color:#c7d0de;font-size:12.5px;cursor:pointer}',
      '.lv-set-switch{position:relative;display:inline-block;width:44px;height:22px;flex:0 0 auto}',
      '.lv-set-switch input{position:absolute;left:0;top:0;right:0;bottom:0;width:100%;height:100%;opacity:0;z-index:2;cursor:pointer;margin:0}',
      '.lv-set-switch .toggle-bg{position:absolute;left:0;top:0;right:0;bottom:0;border-radius:999px;background:#333;transition:background .3s}',
      '.lv-set-switch .toggle-dot{position:absolute;left:2px;top:2px;width:18px;height:18px;border-radius:50%;background:#fff;transition:transform .3s}',
      '.lv-set-switch input:checked + .toggle-bg{background:var(--primary-color,#00ccff)}',
      '.lv-set-switch input:checked ~ .toggle-dot{transform:translateX(22px)}',
      '.lv-set-link{display:inline-block;margin-top:8px;padding:7px 12px;border-radius:8px;background:#1e2534;border:1px solid #2d3748;color:#93c5fd;font-size:12px;text-decoration:none}',
      '.lv-set-note2{font-size:11px;color:#8b96a8;line-height:1.6;margin-top:6px}',
      '.lv-upd-row{display:flex;gap:8px;margin-top:8px;flex-wrap:wrap}',
      '.lv-set-btn.pri{background:#7f1d4d;border-color:#db2777;color:#fff}',
      '.lv-upd-bar{height:6px;border-radius:999px;background:#222a36;margin-top:10px;overflow:hidden;display:none}',
      '.lv-upd-notes{max-height:88px;overflow:hidden;white-space:pre-line}',
      '.lv-upd-notes.open{max-height:none}',
      '.lv-upd-bar i{display:block;height:100%;width:0;background:linear-gradient(90deg,#db2777,#f472b6);transition:width .25s}',
      '.lv-diag-hd{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:12px 0}',
      '.lv-diag-grid{display:grid;grid-template-columns:1fr 1fr;gap:8px;padding:2px 0 6px}',
      '.lv-diag-cell{background:#101010;border:1px solid #222;border-radius:10px;padding:9px 10px;min-width:0}',
      '.lv-diag-k{font-size:11px;color:#7b869c}',
      '.lv-diag-v{font-size:20px;font-weight:700;color:#e5e7eb;line-height:1.25;font-variant-numeric:tabular-nums}',
      '.lv-diag-s{font-size:10.5px;color:#6b7280;margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.lv-diag-note{font-size:10.5px;color:#6b7280;line-height:1.6;padding:6px 0 8px}',
      '.lv-diag-btns{display:flex;gap:8px;padding:2px 0 10px;flex-wrap:wrap}',
      '.lv-diag-sub{font-size:11px;letter-spacing:.04em;color:#7b869c;font-weight:600;margin:10px 0 4px}',
      '.lv-hc{background:#101010;border:1px solid #222;border-radius:10px;padding:10px}',
      '.lv-hc-line{font-size:13px;color:#e5e7eb;font-weight:600;line-height:1.5}',
      '.lv-hc-dot{display:inline-block;width:7px;height:7px;border-radius:50%;margin-right:6px;vertical-align:1px}',
      '.lv-hc-items{padding-top:4px}',
      '.lv-hc-item{font-size:11.5px;line-height:1.65}',
      '.lv-hc-at{font-size:10px;color:#5f6878;padding-top:6px}',
      '.lv-src-board{background:#101010;border:1px solid #222;border-radius:10px;padding:10px}',
      '.lv-src-board-h{font-size:12.5px;color:#dbe3f0;font-weight:600}',
      '.lv-src-board-h span{font-weight:400;color:#7b869c;font-size:11px}',
      '.lv-src-board-line{font-size:11.5px;color:#9aa4b2;line-height:1.7}'
    ].join('\n');
    document.head.appendChild(st);
  }

  /* ---------------- 备份 ---------------- */
  function renderData() {
    var box = $('lvSetDataCard');
    if (!box) return;
    box.innerHTML = ''
      + '<div class="lv-set-row"><div><div class="lv-set-name">导出备份</div>'
      + '<div class="lv-set-sub">设置、采集源、网页源、观看记录打包成一个 JSON</div></div>'
      + '<button class="lv-set-btn" id="lvSetExport" type="button">导出</button></div>'
      + '<div class="lv-set-row"><div><div class="lv-set-name">导入备份</div>'
      + '<div class="lv-set-sub">整包覆盖，导入前会列出会替换的内容</div></div>'
      + '<button class="lv-set-btn" id="lvSetImport" type="button">导入</button></div>'
      + '<div class="lv-set-row" style="border-bottom:0"><div><div class="lv-set-name">清理缓存</div>'
      + '<div class="lv-set-sub" id="lvSetCacheSize">正在估算…</div></div>'
      + '<button class="lv-set-btn" id="lvSetCache" type="button">清理</button></div>';
    $('lvSetExport').addEventListener('click', function () {
      if (typeof exportConfig === 'function') exportConfig();
      else toast('导出功能未加载', 'warning');
    });
    $('lvSetImport').addEventListener('click', function () {
      if (typeof importConfig === 'function') importConfig();
      else toast('导入功能未加载', 'warning');
    });
    $('lvSetCache').addEventListener('click', clearCache);
    paintCacheSize();
  }

  function cacheBytes() {
    var total = 0;
    CACHE_KEYS.forEach(function (k) {
      try {
        var v = localStorage.getItem(k);
        if (v) total += (k.length + v.length) * 2;
      } catch (e) {}
    });
    try {
      for (var i = 0; i < sessionStorage.length; i++) {
        var key = sessionStorage.key(i) || '';
        if (key.indexOf('douban_api_cache_') === 0) {
          total += (key.length + (sessionStorage.getItem(key) || '').length) * 2;
        }
      }
    } catch (e) {}
    return total;
  }
  function fmtBytes(n) {
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(0) + ' KB';
    return (n / 1024 / 1024).toFixed(1) + ' MB';
  }
  function paintCacheSize() {
    var el = $('lvSetCacheSize');
    if (!el) return;
    var n = cacheBytes();
    el.textContent = n > 0 ? ('可清理 ' + fmtBytes(n) + '（封面、榜单、网页目录、接口缓存）') : '没有可清理的缓存';
  }
  function clearCache() {
    var before = cacheBytes();
    CACHE_KEYS.forEach(function (k) { try { localStorage.removeItem(k); } catch (e) {} });
    try {
      var keys = [];
      for (var i = 0; i < sessionStorage.length; i++) {
        var key = sessionStorage.key(i) || '';
        if (key.indexOf('douban_api_cache_') === 0) keys.push(key);
      }
      keys.forEach(function (k) { try { sessionStorage.removeItem(k); } catch (e) {} });
      try { sessionStorage.removeItem('homePageState'); } catch (e) {}
    } catch (e) {}
    paintCacheSize();
    toast(before > 0 ? ('已清理 ' + fmtBytes(before)) : '没有可清理的缓存', 'success');
  }

  /* ---------------- 关于 / 更新 ---------------- */
  function version() {
    try { if (typeof SITE_CONFIG !== 'undefined' && SITE_CONFIG.version) return SITE_CONFIG.version; } catch (e) {}
    return '4.4.0';
  }
  function httpText(url, ms) {
    var inv = null;
    try { if (window.__TAURI__ && window.__TAURI__.core && window.__TAURI__.core.invoke) inv = window.__TAURI__.core.invoke; } catch (e) {}
    try { if (!inv && window.__TAURI_INTERNALS__ && window.__TAURI_INTERNALS__.invoke) inv = window.__TAURI_INTERNALS__.invoke; } catch (e) {}
    if (inv) {
      return inv('make_http_request', {
        options: { url: url, method: 'GET', headers: { 'User-Agent': UA, Accept: 'application/json' }, timeout_secs: 8 }
      }).then(function (r) {
        if (!r || r.status < 200 || r.status >= 400) throw new Error('HTTP ' + (r && r.status));
        return r.body || '';
      });
    }
    var ctl = new AbortController();
    var t = setTimeout(function () { ctl.abort(); }, ms || 8000);
    return fetch(url, { signal: ctl.signal, headers: { 'User-Agent': UA } }).then(function (r) {
      clearTimeout(t);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.text();
    });
  }
  function vcmp(a, b) {
    var pa = String(a).split('.'), pb = String(b).split('.');
    for (var i = 0; i < Math.max(pa.length, pb.length); i++) {
      var x = parseInt(pa[i] || '0', 10) || 0, y = parseInt(pb[i] || '0', 10) || 0;
      if (x > y) return 1;
      if (x < y) return -1;
    }
    return 0;
  }
  /* 只负责把文本塞进剪贴板，不弹文案；不支持时返回 false */
  function copyRaw(t) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(t);
        return true;
      }
    } catch (e) {}
    try {
      var ta = document.createElement('textarea');
      ta.value = t;
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      document.body.appendChild(ta);
      ta.select();
      var ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return !!ok;
    } catch (e) { return false; }
  }

  function copyText(t) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(t);
        toast('下载地址已复制', 'success');
        return;
      }
    } catch (e) {}
    try {
      var ta = document.createElement('textarea');
      ta.value = t;
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      toast('下载地址已复制', 'success');
    } catch (e) { toast('复制失败，地址：' + t, 'info'); }
  }

  /* ---------- 应用内更新（4.0.3） ----------
     发布侧：一个版本一个 release（v<版本>），里面放手机/电视两个 APK + update.json。
     客户端：读 update.json → 应用内下载（Rust，失败自动换镜像）→ 校验 sha256 → 系统安装器（Kotlin）。
     4.0.2 里没有安装代码，所以 4.0.2 → 4.0.3 这一次仍要手动装；之后才能一键。 */
  var UPD_URLS = [
    'https://ghfast.top/https://raw.githubusercontent.com/kidhsuevdb/LibreTV-App/main/update.json',
    'https://raw.githubusercontent.com/kidhsuevdb/LibreTV-App/main/update.json',
    'https://cdn.jsdelivr.net/gh/kidhsuevdb/LibreTV-App@main/update.json'
  ];
  var updState = { asset: null, info: null, path: '', urls: [], idx: 0 };
  var updTimer = null;

  function inv() {
    try { if (window.__TAURI_INTERNALS__ && window.__TAURI_INTERNALS__.invoke) return window.__TAURI_INTERNALS__.invoke; } catch (e) {}
    try { if (window.__TAURI__ && window.__TAURI__.core && window.__TAURI__.core.invoke) return window.__TAURI__.core.invoke; } catch (e) {}
    return null;
  }
  function isTv() {
    try { if (window.__TV_MODE) return true; } catch (e) {}
    try { return !!(document.body && document.body.classList.contains('tv-rail')); } catch (e) { return false; }
  }
  /* 走原生 HTTP 拿 update.json：WebView 的 fetch 有 CORS，ghfast 这类镜像常常没有
     Access-Control-Allow-Origin，直接用 fetch 会失败；原生请求没有这个限制 */
  function getText(url, ms) {
    var v = inv();
    var nativeP = null;
    if (v) {
      try {
        nativeP = v('make_http_request', {
          options: { url: url, method: 'GET', headers: { 'User-Agent': UA }, timeout_secs: Math.max(3, Math.round((ms || 9000) / 1000)) }
        }).then(function (r) {
          if (!r || r.status < 200 || r.status >= 400 || !r.body) throw new Error('http ' + (r && r.status));
          return r.body;
        });
      } catch (e) { nativeP = null; }
    }
    var fetchP = function () { return httpText(url, ms); };
    if (nativeP) return nativeP.catch(fetchP);
    return fetchP();
  }
  function firstOk(urls, ms) {
    var i = 0;
    function step() {
      if (i >= urls.length) return Promise.reject(new Error('no url'));
      var u = urls[i++];
      return getText(u, ms || 9000).then(function (t) {
        if (!t || !t.trim()) throw new Error('empty');
        return t;
      }).catch(step);
    }
    return step();
  }
  function mb(n) {
    var v = Number(n) || 0;
    if (v <= 0) return '';
    return (v / 1048576).toFixed(1) + ' MB';
  }
  function updBox() { return $('lvSetUpdCard'); }
  function boxHtml(html) { var b = updBox(); if (b) b.innerHTML = html; }
  function showRow(on) { var r = updBox(); if (r) r.style.display = on ? 'block' : 'none'; }
  function setBtn(txt, dis) {
    var b = $('lvSetCheck');
    if (!b) return;
    b.disabled = !!dis;
    b.textContent = txt;
  }
  function tip(t) { var el = $('lvUpdTip'); if (el) el.textContent = t; }
  function tipHtml(t) { var el = $('lvUpdTip'); if (el) el.innerHTML = t; }
  function bar(on) { var b = $('lvUpdBar'); if (b) b.style.display = on ? 'block' : 'none'; }
  function fill(pct) { var f = $('lvUpdFill'); if (f) f.style.width = pct + '%'; }

  function checkUpdate() {
    if (!updBox()) return;
    showRow(true);
    setBtn('检查中…', true);
    if (updTimer) { clearInterval(updTimer); updTimer = null; }
    boxHtml('<div class="lv-set-sub">正在读线上版本…</div>');
    firstOk(UPD_URLS, 9000).then(function (txt) {
      var j = JSON.parse(txt);
      if (!j || !j.version) throw new Error('bad update.json');
      var cur = version();
      if (vcmp(String(j.version), cur) <= 0) {
        setBtn('检查更新', false);
        boxHtml('<div class="lv-set-sub">已是最新版本（' + esc(cur) + '）</div>');
        return;
      }
      var key = isTv() ? 'tv' : 'phone';
      var a = (j.assets && (j.assets[key] || j.assets.phone)) || null;
      if (!a || !a.url) throw new Error('no asset');
      updState.info = j;
      updState.asset = a;
      renderFound(j, a);
    }).catch(function () {
      setBtn('检查更新', false);
      showRow(false);
      toast('检查失败：网络不通或版本文件取不到，稍后再试', 'info');
    });
  }

  function renderFound(j, a) {
    var cur = version();
    setBtn('重新检查', false);
    var html = ''
      + '<div class="lv-set-name" style="padding-top:10px">版本更新</div>'
      + '<div class="lv-set-sub">发现新版本 <b style="color:#f472b6">' + esc(j.version) + '</b>（当前 ' + esc(cur) + '）'
      + (a.size ? ' · ' + mb(a.size) : '') + '</div>'
      + (j.notes ? '<div class="lv-set-note2 lv-upd-notes" id="lvUpdNotes">' + esc(j.notes) + '</div>'
        + '<button class="lv-set-btn" id="lvUpdNotesMore" type="button" style="margin-top:4px">展开说明</button>' : '')
      + '<div class="lv-upd-row">'
      + '<button class="lv-set-btn pri" type="button" id="lvUpdGo">立即更新</button>'
      + '<button class="lv-set-btn" type="button" id="lvUpdCopy">复制直链</button>'
      + '</div>'
      + '<div class="lv-upd-bar" id="lvUpdBar"><i id="lvUpdFill"></i></div>'
      + '<div class="lv-set-note2" id="lvUpdTip"></div>';
    boxHtml(html);
    var go = $('lvUpdGo');
    if (go) go.onclick = function () { startUpdate(j, a); };
    var cp = $('lvUpdCopy');
    if (cp) cp.onclick = function () { copyText(a.url); };
    var more = $('lvUpdNotesMore');
    if (more) more.onclick = function () {
      var n = $('lvUpdNotes');
      if (!n) return;
      var open = n.classList.toggle('open');
      more.textContent = open ? '收起说明' : '展开说明';
    };
  }

  /* 清单里的下载地址：url（ghfast）→ mirror（jsDelivr）→ mirrors[...]（GitHub 直连等） */
  function assetUrls(a) {
    var out = [];
    var push = function (u) { if (u && out.indexOf(u) < 0) out.push(u); };
    if (a) {
      push(a.url);
      push(a.mirror);
      if (a.mirrors && a.mirrors.length) {
        for (var i = 0; i < a.mirrors.length; i++) push(a.mirrors[i]);
      }
    }
    return out;
  }

  function startDownload(j, a) {
    var v = inv();
    if (!v) return;
    updState.path = '';
    var url = updState.urls[updState.idx] || a.url;
    var tag = updState.idx ? ('（镜像 ' + updState.idx + '/' + (updState.urls.length - 1) + '）') : '';
    tip('准备下载' + tag + '…');
    fill(0);
    bar(true);
    var begin = function () {
      try {
        var p = v('update_download', { url: url, name: a.name || ('LibreTV-' + j.version + '-update.apk') });
        if (p && p.catch) p.catch(function () {});
      } catch (e) {}
    };
    /* clear 和 download 都写同一个状态文件，不能并发 */
    var cl = null;
    try { cl = v('update_clear'); } catch (e) {}
    if (cl && cl.then) cl.then(begin).catch(begin); else begin();
  }

  function startUpdate(j, a) {
    var go = $('lvUpdGo');
    if (go) go.disabled = true;
    var v = inv();
    if (!v) {
      /* 网页版/老壳：没有原生下载与安装，退回直链 */
      tip('当前环境不支持应用内安装，已打开下载页。');
      try { window.open(a.url, '_blank'); } catch (e) {}
      copyText(a.url);
      return;
    }
    updState.urls = assetUrls(a);
    updState.idx = 0;
    startDownload(j, a);
    if (updTimer) clearInterval(updTimer);
    updTimer = setInterval(function () { pollUpdate(j, a); }, 500);
  }

  function pollUpdate(j, a) {
    var v = inv();
    if (!v) return;
    v('update_state').then(function (raw) {
      var st;
      try { st = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch (e) { return; }
      var d = st && st.download;
      if (!d) return;
      if (d.phase === 'downloading') {
        var pct = d.total > 0 ? Math.min(100, Math.round(d.got / d.total * 100)) : 0;
        fill(pct);
        tip('下载中 ' + pct + '%' + (d.total ? '（' + mb(d.got) + ' / ' + mb(d.total) + '）' : ''));
        return;
      }
      if (d.phase === 'done') {
        fill(100);
        updState.path = d.path;
        tip('下载完成，正在校验并拉起安装器…');
        clearInterval(updTimer); updTimer = null;
        installNow(j, a);
        return;
      }
      if (d.phase === 'error') {
        if (updState.idx + 1 < updState.urls.length) {
          updState.idx++;
          fill(0);
          startDownload(j, a);
          return;
        }
        tip('下载失败：' + (d.msg || '网络异常'));
        failUpdate(j, a);
        return;
      }
      if (d.phase === 'cancel') {
        tip('已取消');
        failUpdate(j, a);
      }
    }).catch(function () {});
  }

  function installNow(j, a) {
    var v = inv();
    if (!v || !updState.path) return;
    bar(true);
    tip('正在拉起安装器…');
    try { v('update_install', { path: updState.path, sha256: a.sha256 || '' }); } catch (e) {}
    if (updTimer) clearInterval(updTimer);
    var tries = 0;
    updTimer = setInterval(function () {
      if (++tries > 60) {   /* 30 秒没回音：给出口，不再干等 */
        clearInterval(updTimer); updTimer = null;
        tip('安装器没有响应，可以点「复制直链」手动下载安装。');
        failUpdate(j, a);
        return;
      }
      pollInstall(j, a);
    }, 500);
  }

  function pollInstall(j, a) {
    var v = inv();
    if (!v) return;
    v('update_state').then(function (raw) {
      var st;
      try { st = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch (e) { return; }
      var ins = st && st.install;
      if (!ins || !ins.phase) return;
      if (ins.phase === 'installing') {
        tip('已拉起系统安装器，点「安装」完成升级。');
        clearInterval(updTimer); updTimer = null;
        var go = $('lvUpdGo');
        if (go) { go.disabled = false; go.textContent = '完成'; go.onclick = null; }
        return;
      }
      if (ins.phase === 'need_permission') {
        tipHtml('需要允许「安装未知应用」。<br>设置里打开后回到这里点「重试安装」。');
        clearInterval(updTimer); updTimer = null;
        var g2 = $('lvUpdGo');
        if (g2) {
          g2.disabled = false;
          g2.textContent = '重试安装';
          g2.onclick = function () { installNow(j, a); };
        }
        return;
      }
      if (ins.phase === 'done') {
        tip('安装完成，如未自动重启请手动打开 LibreTV。');
        clearInterval(updTimer); updTimer = null;
        return;
      }
      if (ins.phase === 'error') {
        tip('安装失败：' + (ins.msg || '未知错误'));
        clearInterval(updTimer); updTimer = null;
        failUpdate(j, a);
      }
    }).catch(function () {});
  }

  function failUpdate(j, a) {
    if (updTimer) { clearInterval(updTimer); updTimer = null; }
    bar(false);
    var go = $('lvUpdGo');
    if (go) {
      go.disabled = false;
      go.textContent = '重试';
      go.onclick = function () { startUpdate(j, a); };
    }
  }

  function resetAll() {
    var u = ui();
    var doReset = function () {
      try { localStorage.clear(); } catch (e) {}
      try {
        var cookies = document.cookie.split(';');
        for (var i = 0; i < cookies.length; i++) {
          var c = cookies[i];
          var eq = c.indexOf('=');
          var name = eq > -1 ? c.substr(0, eq).trim() : c.trim();
          document.cookie = name + '=;expires=Thu, 01 Jan 1970 00:00:00 GMT;path=/';
        }
      } catch (e) {}
      toast('已清空，正在重启…', 'success');
      setTimeout(function () { location.reload(); }, 900);
    };
    if (!u) {
      if (window.confirm('会清空采集源、网页源、观看记录和全部设置，确定？')) doReset();
      return;
    }
    u.sheet('重置所有数据', '<div class="lv-src-confirm">会把下面这些一起清空，清完回到首次安装：<br>'
      + '· 采集源 / 网页源清单与启用状态<br>· 观看记录与播放进度<br>· 全部开关与播放设置<br><br>'
      + '这个操作不可恢复。要备份就先导出。</div>'
      + '<div class="lv-src-btnrow"><button class="lv-src-btn" type="button" data-no>取消</button>'
      + '<button class="lv-src-btn pri" type="button" data-yes>确认重置</button></div>', function (m) {
      m.querySelector('[data-no]').addEventListener('click', u.closeSheet);
      m.querySelector('[data-yes]').addEventListener('click', function () { u.closeSheet(); doReset(); });
    });
  }

  /* ---------------- 关于 / 更新 / 高级诊断（4.3.2 拆卡） ----------------
     3.x 把「版本+更新+性能诊断+实验特性」塞进同一张卡：更新块插在诊断数字
     和实验特性之间，长文说明把整张卡撑成一面墙。4.3.2 拆成四块，各管一件事：
       关于卡   = 版本 + 检查更新 + 一行健康度
       更新卡   = 有新版才出现；说明、按钮、进度都在自己卡里
       诊断卡   = 默认折叠；展开才有四个数 + 复制/导出/清空 + 体检卡 + 源台账
       实验卡   = 逃生开关，单独一张
     ---------------------------------------------------------------- */
  function nm(id) {
    id = String(id || '');
    if (/^https?:/i.test(id) && window.LVWebSites && LVWebSites.list) {
      try {
        var arr = LVWebSites.list();
        for (var i = 0; i < arr.length; i++) {
          if (String(arr[i].url || '').replace(/\/+$/, '') === id.replace(/\/+$/, '')) return arr[i].name || id;
        }
      } catch (e0) {}
      return id.replace(/^https?:\/\//, '').slice(0, 24);
    }
    try { if (window.LVSourcePool && LVSourcePool.nameOf) return LVSourcePool.nameOf(id); } catch (e) {}
    return id;
  }
  function hcard() {
    try { return window.LVHealth ? LVHealth.maybe() : null; } catch (e) { return null; }
  }
  function diagOpen() {
    try { return localStorage.getItem('lvDiagOpen') === '1'; } catch (e) { return false; }
  }
  function setDiagOpen(on) {
    try { localStorage.setItem('lvDiagOpen', on ? '1' : '0'); } catch (e) {}
  }
  function bms(v) {
    v = Number(v) || 0;
    if (!v) return '暂无';
    return v >= 1000 ? (Math.round(v / 100) / 10) + 's' : Math.round(v) + 'ms';
  }
  function cell(label, value, sub) {
    return '<div class="lv-diag-cell"><div class="lv-diag-k">' + esc(label) + '</div>'
      + '<div class="lv-diag-v">' + esc(value) + '</div>'
      + '<div class="lv-diag-s">' + esc(sub) + '</div></div>';
  }
  function metricHtml() {
    var ps = null;
    try { ps = (window.LVPerf && LVPerf.summary) ? LVPerf.summary() : null; } catch (e0) {}
    if (!ps || !ps.n) {
      return '<div class="lv-diag-note">这一版还没有样本。播放几次后再回来，这里会给出结论；'
        + '起播至少 3 次、成功率至少 1 次才开始出数。</div>';
    }
    var se = ps.search.n;
    var tt = ps.ttff.n;
    var rateN = ps.play.ok + ps.play.fail;
    var cells = '';
    cells += (se >= 1)
      ? cell('首卡', bms(ps.search.p50), 'P95 ' + bms(ps.search.p95) + ' · n=' + se)
      : cell('首卡', '暂无样本', '搜一次就有了');
    cells += (tt >= 3)
      ? cell('起播', bms(ps.ttff.p50), 'P95 ' + bms(ps.ttff.p95) + ' · n=' + tt)
      : cell('起播', '暂无样本', '需要至少 3 次起播（n=' + tt + '）');
    cells += (rateN >= 1)
      ? cell('成功率', ps.play.rate + '%', '成 ' + ps.play.ok + ' / 败 ' + ps.play.fail + ' / 中止 ' + ps.play.abort)
      : cell('成功率', '暂无样本', '需要至少 1 次起播');
    cells += (tt >= 1)
      ? cell('卡顿', ps.stall + ' 次', '每段 ≥300ms 记一次')
      : cell('卡顿', '暂无样本', '先播一次');
    return '<div class="lv-diag-grid">' + cells + '</div>'
      + '<div class="lv-diag-note">近 7 天样本 ' + ps.n + ' 条 · 环形共 ' + ps.nTotal + ' 条 · 日汇总留 30 天</div>';
  }

  function srcBoardHtml() {
    if (!window.LVSrcHealth) return '';
    var sh;
    try { sh = LVSrcHealth.summary(); } catch (e) { return ''; }
    if (!sh || !sh.total) return '<div class="lv-diag-note">源台账还没有记录。搜一次片或点上面的「体检」就有了。</div>';
    var h = '<div class="lv-src-board"><div class="lv-src-board-h">源健康台账 <span>' + sh.total + ' 个有记录' +
      (sh.down ? ' · ' + sh.down + ' 个最近不通' : '') + '</span></div>';
    if (sh.rows && sh.rows.length) {
      var rows = sh.rows.slice().sort(function (a, b) {
        var ra = a.rate7 < 0 ? 999 : a.rate7;
        var rb = b.rate7 < 0 ? 999 : b.rate7;
        return ra - rb;
      });
      for (var i = 0; i < rows.length && i < 8; i++) {
        var r = rows[i];
        var rate = r.rate7 >= 0 ? (r.rate7 + '%（' + r.ok7 + '/' + r.total7 + '）') : '暂无';
        h += '<div class="lv-src-board-line">' + esc(nm(r.id)) + ' · ' + esc(r.status) +
          ' · ' + rate + (r.p50 ? ' · ' + bms(r.p50) : '') + '</div>';
      }
    }
    if (sh.downs.length) {
      h += '<div class="lv-src-board-line">不通 ' + sh.downs.map(function (x) {
        return nm(x.id) + '（' + String(x.why || '不可用').slice(0, 14) + '）';
      }).join('、') + '</div>';
    }
    h += '<div class="lv-diag-note">只记录，不会自动改你的启用状态；点「体检」才会按三态应用。</div></div>';
    return h;
  }

  function additionsHtml() {
    var out = '';
    /* 死点击 Top 5 */
    try {
      var dc = window.LVDeadClick ? LVDeadClick.summary() : null;
      if (dc && dc.dead > 0) {
        var parts = [];
        var top = LVDeadClick.top(5);
        for (var i = 0; i < top.length; i++) parts.push(esc(top[i].el) + ' ×' + top[i].dead);
        out += '<div class="lv-src-board-line">死点击 Top 5：' + parts.join(' · ') +
          (dc.suspect ? '（另有 ' + dc.suspect + ' 次疑似未确认）' : '') + '</div>';
      } else if (dc && dc.suspect > 0) {
        out += '<div class="lv-src-board-line" style="color:#6b7280">死点击 Top 5：还没有确认记录（' + dc.suspect + ' 次疑似待定）</div>';
      } else {
        out += '<div class="lv-src-board-line" style="color:#6b7280">死点击 Top 5：还没有记录</div>';
      }
    } catch (eD) {}
    /* 操作链 */
    try {
      var fl = window.LVFunnel ? LVFunnel.line() : '';
      out += '<div class="lv-src-board-line">本次操作链：' + (fl ? esc(fl) : '暂无完整链（n=0）') + '</div>';
    } catch (eF) {}
    /* 空态归因 */
    try {
      var ps = (window.LVPerf && LVPerf.summary) ? LVPerf.summary() : null;
      if (ps && ps.empty) {
        out += '<div class="lv-src-board-line">搜不到的原因：源不可达 ' + ps.empty.unreach +
          ' · 源里没有 ' + ps.empty.noresult + ' · 被过滤 ' + ps.empty.filtered +
          ' · 无可用源 ' + ps.empty.nosource + '</div>';
      }
    } catch (eE) {}
    /* flag 快照 */
    try {
      var f = (window.LVFlags && LVFlags.read) ? LVFlags.read() : {};
      function on(k, dft) { return f[k] === undefined ? dft : f[k] !== false; }
      out += '<div class="lv-src-board-line">当前配置：流式 ' + (on('stream', 1) ? '开' : '关') +
        ' · 空态 ' + (on('emptyState', 1) ? '开' : '关') +
        ' · 单文档 ' + (on('bootV2', 1) ? '开' : '关') +
        ' · 补页 ' + (on('page2', 1) ? '开' : '关') +
        ' · 设置合并 ' + (on('settingsIA', 0) ? '开' : '关') + '</div>';
    } catch (eG) {}
    try {
      var env = (window.LVPerf && LVPerf.env) ? LVPerf.env() : '';
      if (env) out += '<div class="lv-src-board-line" style="color:#6b7280">样本环境：' + esc(env) + '</div>';
    } catch (eH) {}
    return out;
  }

  function lastRunHtml() {
    var r = null;
    try { r = window.LVHealth3 && LVHealth3.lastRun ? LVHealth3.lastRun() : null; } catch (e) { r = null; }
    if (!r) return '<div class="lv-diag-note">还没有跑过三段式体检。点「数据源 → 体检」开始。</div>';
    var d = new Date((r.at || 0) + 8 * 3600 * 1000);
    var stamp = d.toISOString().slice(5, 16).replace('T', ' ');
    return '<div class="lv-diag-note">上次体检 ' + esc(stamp) + ' · ' + esc(r.text || '') + '</div>';
  }

  function diagBodyHtml(card) {
    return '<div class="lv-diag-note">首卡＝搜索第一个结果出现；起播＝点播放到出画面；'
      + '成功率＝成功 /（成功＋失败），中止不计；卡顿＝播放中每次 ≥300ms 的等待。</div>'
      + metricHtml()
      + '<div class="lv-diag-btns"><button class="lv-set-btn" id="lvSetPerf" type="button">复制</button>'
      + '<button class="lv-set-btn" id="lvSetPerfFile" type="button">导出</button>'
      + '<button class="lv-set-btn" id="lvSetPerfClear" type="button">清空</button></div>'
      + '<div class="lv-diag-sub">体检卡</div>'
      + lastRunHtml()
      + (window.LVHealth ? LVHealth.html(card) : '')
      + '<div class="lv-diag-sub">源台账</div>'
      + srcBoardHtml()
      + '<div class="lv-diag-sub">新增项</div>'
      + additionsHtml();
  }

  function renderDiag() {
    var box = $('lvSetDiagCard');
    if (!box) return;
    var open = diagOpen();
    var card = hcard();
    var line = (card && card.line) ? card.line : '数据不足 · 暂无样本';
    var tone = card ? ({ good: '#34d399', warn: '#fbbf24', bad: '#f87171', info: '#7b869c' }[card.level] || '#7b869c') : '#7b869c';
    var merged = true;
    try { merged = window.LVFlags ? LVFlags.get('settingsIA') : false; } catch (e) {}
    var title = merged ? '运行状态' : '高级诊断';
    var rh = $('lvRunHead');
    if (rh) rh.style.display = merged ? 'block' : 'none';
    box.innerHTML = ''
      + '<div class="lv-diag-hd"><div style="flex:1;min-width:0">'
      + '<div class="lv-set-name">' + title + '</div>'
      + '<div class="lv-src-board-line" style="margin-top:3px"><span style="color:' + tone + '">●</span> ' + esc(line) + '</div>'
      + '</div><button class="lv-set-btn" id="lvDiagToggle" type="button">' + (open ? '收起' : '展开') + '</button></div>'
      + '<div id="lvDiagBody" style="display:' + (open ? 'block' : 'none') + '">'
      + diagBodyHtml(card)
      + '</div>';
    var tg = $('lvDiagToggle');
    if (tg) tg.addEventListener('click', function () {
      setDiagOpen(!diagOpen());
      renderDiag();
    });
    var pb = $('lvSetPerf');
    if (pb) pb.addEventListener('click', function () {
      var raw = window.LVPerf ? LVPerf.dump() : '[]';
      var n = 0;
      try { n = (JSON.parse(raw) || []).length; } catch (e) {}
      var text = (window.LVPerf && LVPerf.exportText ? LVPerf.exportText() : '') + '\n\n' + raw;
      if (!copyRaw(text)) {
        toast('这台设备不能复制，用「导出」', 'warning');
        return;
      }
      toast('已复制 ' + n + ' 条样本与摘要', 'success');
    });
    var cb = $('lvSetPerfClear');
    if (cb) cb.addEventListener('click', function () {
      try { if (window.LVPerf && LVPerf.clear) LVPerf.clear(); } catch (e0) {}
      try { if (window.LVHealth && LVHealth.clear) LVHealth.clear(); } catch (e1) {}
      try { if (window.LVDeadClick && LVDeadClick.clear) LVDeadClick.clear(); } catch (e2) {}
      try { if (window.LVFunnel && LVFunnel.clear) LVFunnel.clear(); } catch (e3) {}
      toast('已清空本机性能样本、死点击、漏斗与体检卡', 'success');
      renderDiag();
      renderAbout();
    });
    var fb = $('lvSetPerfFile');
    if (fb) fb.addEventListener('click', function () {
      var raw = window.LVPerf ? LVPerf.dump() : '[]';
      var text = (window.LVPerf && LVPerf.exportText ? LVPerf.exportText() : '') + '\n\n' + raw;
      var inv = (typeof tauriConstants !== 'undefined' && tauriConstants.invoke) ? tauriConstants.invoke : null;
      if (!inv) { toast('当前环境不支持导出', 'warning'); return; }
      toast('正在导出…', 'info');
      inv('perf_dump', { text: text }).then(function (path) {
        toast('已导出：' + path, 'success');
      }).catch(function (e) {
        toast('导出失败：' + (e && e.message ? e.message : e), 'error');
      });
    });
  }
  function paintHealthCost() {
    var el = $('lvCheckCost');
    if (!el) return;
    var txt = '';
    try { txt = (window.LVHealth3 && LVHealth3.costText) ? LVHealth3.costText() : ''; } catch (e) {}
    el.textContent = txt || '';
  }
  function refreshDiag() { renderDiag(); paintHealthCost(); }

  function renderAbout() {
    var box = $('lvSetAboutCard');
    if (!box) return;
    var ver = version();
    var plat = '';
    try { plat = isTv() ? '电视版' : '手机版'; } catch (e) { plat = '手机版'; }
    var card = hcard();
    var line = (card && card.line) ? card.line : '还没有样本，播放几次后再看';
    var tone = card ? ({ good: '#34d399', warn: '#fbbf24', bad: '#f87171', info: '#7b869c' }[card.level] || '#7b869c') : '#7b869c';
    var merged = true;
    try { merged = window.LVFlags ? LVFlags.get('settingsIA') : false; } catch (eM) {}
    var statusRow = merged ? '' :
      ('<div class="lv-set-row" style="border-bottom:0"><div style="min-width:0">'
        + '<div class="lv-set-name">运行状态</div>'
        + '<div class="lv-set-sub" style="color:' + tone + '">' + esc(line) + '</div></div>'
        + '<span class="lv-set-sub" style="flex:0 0 auto">展开见「高级诊断」</span></div>');
    box.innerHTML = ''
      + '<div class="lv-set-row"><div><div class="lv-set-name">LibreTV</div>'
      + '<div class="lv-set-sub" id="lvSetVer">版本 ' + esc(ver) + ' · ' + plat + '</div></div>'
      + '<button class="lv-set-btn" id="lvSetCheck" type="button">检查更新</button></div>'
      + statusRow
      + '<div style="height:8px"></div>';
    $('lvSetCheck').addEventListener('click', checkUpdate);
    renderDiag();
  }

  /* 4.4.3：重置放在设置页最底部，避免和版本/更新/诊断挤在“关于”里。 */
  function renderResetCard() {
    var box = $('lvSetResetCard');
    if (!box) return;
    box.innerHTML = ''
      + '<div class="lv-set-row" style="border-bottom:0"><div><div class="lv-set-name" style="color:#f87171">重置所有数据</div>'
      + '<div class="lv-set-sub">清空源、记录和设置，回到首次安装</div></div>'
      + '<button class="lv-set-btn danger" id="lvSetReset" type="button">重置</button></div>';
    $('lvSetReset').addEventListener('click', resetAll);
  }

  function renderFlagsCard() {
    var box = $('lvSetFlagsCard');
    if (!box) return;
    box.innerHTML = '<div class="lv-set-name">实验特性</div>'
      + '<div class="lv-set-sub">出问题就关掉对应项，立刻回到旧行为（下一个动作生效）</div>'
      + '<div id="lvFlagList" style="margin-top:6px"></div>';
    renderFlags();
  }

  /* 逃生开关：统一从 flags.js 的注册表来；关掉 = 回到旧行为，不用重启 */
  function flagDefs() {
    try { return (window.LVFlags && LVFlags.DEFS) ? LVFlags.DEFS : []; } catch (e) { return []; }
  }

  function readFlags() {
    try { return JSON.parse(localStorage.getItem('lvFlags') || '{}') || {}; } catch (e) { return {}; }
  }
  function writeFlags(f) {
    try { localStorage.setItem('lvFlags', JSON.stringify(f || {})); } catch (e) {}
  }
  function renderFlags() {
    var box = $('lvFlagList');
    if (!box) return;
    var defs = flagDefs();
    var html = '';
    defs.forEach(function (d) {
      if (d.tvOnly && !isTv()) return;
      var on = true;
      try { on = window.LVFlags ? LVFlags.get(d.k) : true; } catch (e) {}
      html += '<div style="display:flex;align-items:center;gap:10px;padding:8px 0;border-bottom:1px solid #1f2733">'
        + '<div style="flex:1;min-width:0"><div style="font-size:14px;color:#e5e7eb">' + d.name + '</div>'
        + '<div style="font-size:12px;color:#8b96a7;line-height:1.5">' + d.sub + '</div></div>'
        + '<button type="button" class="lv-set-btn" data-flag="' + d.k + '" '
        + 'style="min-width:64px;color:' + (on ? '#34d399' : '#9aa4b2') + '">' + (on ? '已开' : '已关') + '</button></div>';
    });
    box.innerHTML = html;
    var btns = box.querySelectorAll('[data-flag]');
    for (var i = 0; i < btns.length; i++) {
      btns[i].onclick = function () {
        var k = this.getAttribute('data-flag');
        var on = true;
        try { on = window.LVFlags ? LVFlags.get(k) : true; } catch (e0) {}
        var cur = readFlags();
        cur[k] = !on;
        writeFlags(cur);
        renderFlags();
        /* 4.3.0-TV：重绘会把焦点元素换掉，电视上焦点会跳回页面顶部。
           这里把焦点还给同一个开关，长列表里不用重新滚。 */
        try {
          if (window.__TV_MODE) {
            var again = document.querySelector('[data-flag="' + k + '"]');
            if (again && window.__tvFocus) window.__tvFocus(again);
          }
        } catch (eF) {}
        var hit = defs.filter(function (d) { return d.k === k; })[0];
        toast((hit ? hit.name : k) + '：' + (on ? '已关' : '已开'), 'info');
        /* 布局开关要立刻看到效果，不用等下次进设置页 */
        if (k === 'settingsIA') { try { renderAbout(); } catch (eL) {} }
      };
    }
  }

  /* 4.4.0：设置页的「全屏方向」以前只有 HTML 没有监听（双端都是死控件） */
  function bindFsDir() {
    var btns = document.querySelectorAll('.fsdir-btn[data-fsdir]');
    if (!btns.length) return;
    var cur = 'auto';
    try { cur = localStorage.getItem('lv-fs-dir') || 'auto'; } catch (e) {}
    for (var i = 0; i < btns.length; i++) {
      var b = btns[i];
      var v = b.getAttribute('data-fsdir');
      var on = (v === cur);
      b.style.borderColor = on ? '#ec4899' : '#2d3748';
      b.style.color = on ? '#f9a8d4' : '#c7d0de';
      b.onclick = function () {
        var dir = this.getAttribute('data-fsdir');
        try { localStorage.setItem('lv-fs-dir', dir); } catch (e) {}
        bindFsDir();
        toast('全屏方向：' + (dir === 'auto' ? '自动' : (dir === 'portrait' ? '始终竖屏' : '始终横屏')), 'success');
      };
    }
  }

  function render() {
    injectCss();
    renderData();
    renderAbout();
    renderFlagsCard();
    renderResetCard();
    bindFsDir();
    paintHealthCost();
  }

  window.LVSettingsPage = { render: render, refreshDiag: refreshDiag, refresh: render };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', render);
  else render();
})();

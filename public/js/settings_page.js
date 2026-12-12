/* ============================================================
 * 4.0.2 · 设置页「备份与清理」「关于」
 *
 * 只做三件事：
 *   1. 全量备份（设置 + 源 + 网页源 + 观看记录）走 config_io.js
 *   2. 安全清理缓存（封面/榜单/网页目录/接口缓存），不动观看记录和源
 *   3. 关于：版本、检查更新（读远端 package.json）、重置所有数据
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
      '.lv-set-link{display:inline-block;margin-top:8px;padding:7px 12px;border-radius:8px;background:#1e2534;border:1px solid #2d3748;color:#93c5fd;font-size:12px;text-decoration:none}'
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
    return '4.0.2';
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

  function checkUpdate() {
    var btn = $('lvSetCheck');
    var row = $('lvSetUpdRow');
    var out = $('lvSetUpdText');
    if (!btn || !row || !out) return;
    btn.disabled = true;
    btn.textContent = '检查中…';
    row.style.display = 'flex';
    out.textContent = '正在读线上版本…';
    var urls = [
      'https://cdn.jsdelivr.net/gh/kidhsuevdb/LibreTV-App@main/package.json',
      'https://ghfast.top/https://raw.githubusercontent.com/kidhsuevdb/LibreTV-App/main/package.json',
      'https://raw.githubusercontent.com/kidhsuevdb/LibreTV-App/main/package.json'
    ];
    var idx = 0;
    function next() {
      if (idx >= urls.length) {
        out.textContent = '检查失败：网络不通或版本文件取不到，稍后再试。';
        btn.disabled = false; btn.textContent = '检查更新';
        return;
      }
      var u = urls[idx++];
      httpText(u, 8000).then(function (txt) {
        var j = null;
        try { j = JSON.parse(txt); } catch (e) {}
        if (!j || !j.version) throw new Error('bad json');
        var latest = String(j.version);
        var cur = version();
        if (vcmp(latest, cur) > 0) {
          out.innerHTML = '发现新版本 <b style="color:#f472b6">' + esc(latest) + '</b>（当前 ' + esc(cur) + '）';
          var rel = 'https://github.com/kidhsuevdb/LibreTV-App/releases/latest';
          var a = document.createElement('a');
          a.className = 'lv-set-link';
          a.href = rel;
          a.target = '_blank';
          a.rel = 'noopener';
          a.textContent = '打开发布页下载（地址会自动复制）';
          a.onclick = function () {
            /* WebView 对 target=_blank 支持不一致：顺手把地址复制一份，点了没反应也能拿到 */
            copyText(rel);
          };
          out.appendChild(document.createElement('br'));
          out.appendChild(a);
        } else {
          out.textContent = '已是最新版本（' + cur + '）';
        }
        btn.disabled = false; btn.textContent = '检查更新';
      }).catch(function () { next(); });
    }
    next();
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

  function renderAbout() {
    var box = $('lvSetAboutCard');
    if (!box) return;
    var ver = version();
    var plat = '';
    try { plat = window.__TV_MODE ? '电视版' : '手机版'; } catch (e) { plat = '手机版'; }
    box.innerHTML = ''
      + '<div class="lv-set-row"><div><div class="lv-set-name">LibreTV</div>'
      + '<div class="lv-set-sub" id="lvSetVer">版本 ' + esc(ver) + ' · ' + plat + '</div></div>'
      + '<button class="lv-set-btn" id="lvSetCheck" type="button">检查更新</button></div>'
      + '<div class="lv-set-row" id="lvSetUpdRow" style="display:none;border-bottom:0">'
      + '<div class="lv-set-sub" id="lvSetUpdText"></div></div>'
      + '<div class="lv-set-row" style="border-bottom:0"><div><div class="lv-set-name" style="color:#f87171">重置所有数据</div>'
      + '<div class="lv-set-sub">清空源、记录和设置，回到首次安装</div></div>'
      + '<button class="lv-set-btn danger" id="lvSetReset" type="button">重置</button></div>';
    $('lvSetCheck').addEventListener('click', checkUpdate);
    $('lvSetReset').addEventListener('click', resetAll);
  }

  function render() {
    injectCss();
    renderData();
    renderAbout();
  }

  window.LVSettingsPage = { render: render };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', render);
  else render();
})();

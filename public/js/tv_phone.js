/* 电视端：搜索页「手机扫码输入」
 * 只在 tv 变体加载。二维码地址来自 Rust 局域网服务（phone_input_info）。
 * 手机提交后，phone_input_take 轮询取回查询并触发电视搜索。
 */
(function () {
  'use strict';
  if (window.__LVTvPhone) return;
  window.__LVTvPhone = true;

  var bootTries = 0;
  var mounted = false;
  var card = null;
  var qrBox = null;
  var statusEl = null;
  var shownUrl = '';
  var infoBusy = false;
  var takeBusy = false;

  function invoke(cmd, args) {
    try {
      if (window.__TAURI_INTERNALS__ && typeof window.__TAURI_INTERNALS__.invoke === 'function') {
        return window.__TAURI_INTERNALS__.invoke(cmd, args || {});
      }
      if (window.__TAURI__ && window.__TAURI__.core && typeof window.__TAURI__.core.invoke === 'function') {
        return window.__TAURI__.core.invoke(cmd, args || {});
      }
    } catch (e) {}
    return Promise.reject(new Error('tauri unavailable'));
  }

  function ensureUi() {
    if (mounted) return true;
    var input = document.getElementById('searchInput');
    var recent = document.getElementById('recentSearches');
    var area = recent ? recent.parentElement : null;
    if (!input || !area) return false;
    var row = input;
    while (row && row.parentElement !== area) row = row.parentElement;
    if (!row) return false;

    card = document.createElement('div');
    card.id = 'phoneSearchCard';
    card.setAttribute('aria-label', '手机扫码输入');
    card.style.cssText = 'display:none;align-items:center;gap:20px;width:100%;margin:0 0 16px;padding:16px 20px;border-radius:16px;background:#111;border:1px solid #333;box-sizing:border-box;';
    card.innerHTML =
      '<div id="phoneSearchQr" style="width:140px;height:140px;flex:0 0 140px;background:#fff;border-radius:10px;padding:8px;box-sizing:border-box;"></div>' +
      '<div style="min-width:0;flex:1;">' +
        '<div style="font-size:22px;font-weight:700;color:#fff;margin-bottom:8px;">手机扫码输入</div>' +
        '<div style="font-size:15px;line-height:1.55;color:#b9b9c3;">手机和电视连同一个 WiFi，扫码后在手机上打字，点“发送到电视”就会在这里搜索。</div>' +
        '<div id="phoneSearchStatus" style="font-size:13px;color:#8a8a96;margin-top:8px;line-height:1.5;word-break:break-all;"></div>' +
      '</div>';
    qrBox = card.querySelector('#phoneSearchQr');
    statusEl = card.querySelector('#phoneSearchStatus');
    if (row.parentElement) {
      row.parentElement.insertBefore(card, row.nextSibling);
    } else {
      area.appendChild(card);
    }
    mounted = true;
    return true;
  }

  function renderQr(url) {
    if (!qrBox) return false;
    if (typeof window.qrcode !== 'function') {
      qrBox.style.display = 'none';
      return false;
    }
    try {
      var qr = window.qrcode(0, 'M');
      qr.addData(url);
      qr.make();
      qrBox.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
      var svg = qrBox.querySelector('svg');
      if (svg) {
        svg.style.width = '100%';
        svg.style.height = '100%';
        svg.style.display = 'block';
      }
      qrBox.style.display = 'block';
      return true;
    } catch (e) {
      qrBox.style.display = 'none';
      return false;
    }
  }

  function setStatus(text) {
    if (statusEl) statusEl.textContent = text || '';
  }

  function showUnavailable() {
    if (!ensureUi()) return;
    card.style.display = 'flex';
    if (qrBox) qrBox.style.display = 'none';
    setStatus('暂时获取不到手机地址，请确认电视已连接 WiFi；恢复后二维码会自动出现。');
  }

  function refreshInfo() {
    if (infoBusy) return;
    infoBusy = true;
    invoke('phone_input_info').then(function (info) {
      infoBusy = false;
      if (!ensureUi()) return;
      if (!info || !info.url || !info.ip || info.ip.indexOf('127.') === 0) {
        showUnavailable();
        return;
      }
      card.style.display = 'flex';
      if (info.url !== shownUrl) {
        shownUrl = info.url;
        var ok = renderQr(info.url);
        setStatus(ok ? info.url : '二维码生成失败，请用手机浏览器打开：' + info.url);
      } else if (qrBox && qrBox.style.display === 'none') {
        if (renderQr(info.url)) setStatus(info.url);
      }
    }).catch(function () {
      infoBusy = false;
      showUnavailable();
    });
  }

  function applyQuery(q) {
    var input = document.getElementById('searchInput');
    var page = document.getElementById('page-search');
    if (!page) return;
    if (page.classList.contains('hidden')) {
      if (typeof window.navigateToTab === 'function') {
        try { window.navigateToTab('search'); } catch (e) {}
      } else {
        var nav = document.querySelector('#bottomNav .nav-item[data-page="search"]');
        if (nav) { try { nav.click(); } catch (e) {} }
      }
      setTimeout(function () { applyQuery(q); }, 200);
      return;
    }
    if (!input) return;
    try {
      if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    } catch (e) {}
    input.value = q;
    try {
      var ev = document.createEvent('Event');
      ev.initEvent('input', true, true);
      input.dispatchEvent(ev);
    } catch (e) {}
    if (typeof window.search === 'function') {
      try { window.search(); } catch (e) {}
    }
    if (typeof window.showToast === 'function') {
      try { window.showToast('手机搜索：' + q, 'info'); } catch (e) {}
    }
    setTimeout(function () {
      if (window.__TV_MODE && typeof window.__tvFocusResults === 'function') {
        try { window.__tvFocusResults(); } catch (e) {}
      }
    }, 300);
  }

  function pollQuery() {
    if (takeBusy) return;
    takeBusy = true;
    invoke('phone_input_take').then(function (q) {
      takeBusy = false;
      if (q) applyQuery(String(q));
    }).catch(function () {
      takeBusy = false;
    });
  }

  function boot() {
    if (!window.__TV_MODE) {
      if (++bootTries < 60) setTimeout(boot, 300);
      return;
    }
    if (!document.getElementById('searchInput')) {
      if (++bootTries < 60) setTimeout(boot, 300);
      return;
    }
    if (!ensureUi()) return;
    refreshInfo();
    setInterval(refreshInfo, 15000);
    setInterval(pollQuery, 600);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();

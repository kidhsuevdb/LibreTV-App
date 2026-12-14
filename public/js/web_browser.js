/* ============================================================
 * 内嵌浏览器（3.9 / 4.4.1-TV 光标）
 *
 * 只做两件事：
 *   1. 在 App 内用一个全屏 iframe 打开第三方网页，上面一条工具条；
 *   2. 电视端给一个“虚拟光标”：方向键移指针、OK 当鼠标点（原生触摸注入），
 *      网页自己的上下滚动用光标碰边触发。
 *
 * 为什么用 iframe：麦田、dmtt、omofun、红果搬运站都没有 X-Frame-Options，
 * 也没有 CSP frame-ancestors，实测可以直接嵌。
 *
 * 兼容 Chromium 74：不用 inset 简写、不用可选链。
 * ============================================================ */
(function () {
  'use strict';
  if (window.LVWebBrowse) return;

  var HOST_ID = 'lvWebBrowseHost';
  var ov = null, frame = null, urlText = null, titleText = null, cursor = null;
  var history = [];
  var cur = '';
  var cx = 0, cy = 0;
  var STEP = 60;

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
  function isOpen() {
    return !!(ov && ov.style.display !== 'none');
  }
  function toast(msg) {
    try {
      if (typeof window.__lvToast === 'function') return window.__lvToast(msg, 1800);
      if (typeof showToast === 'function') return showToast(msg, 'info');
    } catch (e) {}
  }

  function injectCss() {
    if (document.getElementById('lvb-css')) return;
    var s = document.createElement('style');
    s.id = 'lvb-css';
    s.textContent = [
      '#lvWebBrowseHost .lvb-cursor{position:fixed;z-index:2147483647;width:34px;height:34px;margin:-17px 0 0 -17px;border-radius:50%;',
      'border:3px solid #f5c518;background:rgba(245,197,24,.22);box-shadow:0 0 0 2px rgba(0,0,0,.55),0 0 20px rgba(245,197,24,.65);',
      'pointer-events:none;display:none;transition:transform .06s linear,background .1s linear}',
      '#lvWebBrowseHost.lvb-cursor-on .lvb-cursor{display:block}',
      '#lvWebBrowseHost .lvb-cursor.hit{transform:scale(.72);background:rgba(245,197,24,.7)}',
      '#lvWebBrowseHost .lvb-tip2{position:absolute;left:50%;top:64px;transform:translateX(-50%);z-index:20;',
      'background:rgba(0,0,0,.8);border:1px solid #3a3a3a;color:#e8e8e8;border-radius:10px;padding:8px 14px;font-size:14px;',
      'opacity:0;transition:opacity .2s;pointer-events:none}',
      '#lvWebBrowseHost .lvb-tip2.show{opacity:1}'
    ].join('');
    document.head.appendChild(s);
  }

  function build() {
    if (ov) return;
    injectCss();
    ov = document.createElement('div');
    ov.id = HOST_ID;
    ov.style.cssText = 'position:fixed;top:0;right:0;bottom:0;left:0;z-index:9000;background:#0b0d12;display:none;flex-direction:column';
    ov.innerHTML =
      '<div style="display:flex;align-items:center;gap:8px;padding:10px 12px;background:#12161f;border-bottom:1px solid #232a36">'
      + '  <button id="lvbBack" type="button" style="background:#1b2130;border:1px solid #2d3748;color:#e2e8f0;border-radius:8px;padding:6px 10px;font-size:14px">←</button>'
      + '  <button id="lvbReload" type="button" style="background:#1b2130;border:1px solid #2d3748;color:#e2e8f0;border-radius:8px;padding:6px 10px;font-size:14px">⟳</button>'
      + '  <div style="flex:1;min-width:0;text-align:center">'
      + '    <div id="lvbTitle" style="font-size:13px;color:#e2e8f0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap"></div>'
      + '    <div id="lvbUrl" style="font-size:11px;color:#7b869c;overflow:hidden;text-overflow:ellipsis;white-space:nowrap"></div>'
      + '  </div>'
      + '  <button id="lvbOut" type="button" title="用系统浏览器打开" style="background:#1b2130;border:1px solid #2d3748;color:#e2e8f0;border-radius:8px;padding:6px 10px;font-size:14px">↗</button>'
      + '  <button id="lvbClose" type="button" style="background:#2a1518;border:1px solid #4a2026;color:#f2a0a8;border-radius:8px;padding:6px 10px;font-size:14px">✕</button>'
      + '</div>'
      + '<div style="flex:1;position:relative;background:#000">'
      + '  <iframe id="lvbFrame" style="position:absolute;top:0;right:0;bottom:0;left:0;width:100%;height:100%;border:0;background:#000" '
      + '    allow="autoplay; fullscreen; encrypted-media; picture-in-picture" allowfullscreen referrerpolicy="no-referrer"></iframe>'
      + '  <div id="lvbTip" style="position:absolute;left:0;right:0;bottom:12px;text-align:center;font-size:12px;color:#8892a6;pointer-events:none;display:none">'
      + '    页面没加载出来？点右上角 ↗ 用系统浏览器打开</div>'
      + '</div>'
      + '<div class="lvb-cursor" id="lvbCursor"></div>'
      + '<div class="lvb-tip2" id="lvbTip2">方向键移动光标 · OK 点击 · 返回退出</div>';
    document.body.appendChild(ov);
    frame = ov.querySelector('#lvbFrame');
    urlText = ov.querySelector('#lvbUrl');
    titleText = ov.querySelector('#lvbTitle');
    cursor = ov.querySelector('#lvbCursor');

    ov.querySelector('#lvbClose').addEventListener('click', close);
    ov.querySelector('#lvbBack').addEventListener('click', back);
    ov.querySelector('#lvbReload').addEventListener('click', reload);
    ov.querySelector('#lvbOut').addEventListener('click', function () {
      if (!cur) return;
      try {
        if (window.__TAURI__ && window.__TAURI__.opener && window.__TAURI__.opener.openUrl) {
          window.__TAURI__.opener.openUrl(cur);
          return;
        }
      } catch (e) {}
      try { window.open(cur, '_blank'); } catch (e) {}
    });
    frame.addEventListener('load', function () {});
    setTimeout(function () {
      try {
        var tip = ov.querySelector('#lvbTip');
        if (tip) tip.style.display = 'block';
        setTimeout(function () { try { tip.style.display = 'none'; } catch (e) {} }, 6000);
      } catch (e) {}
    }, 2500);
  }

  function paintCursor() {
    if (!cursor) return;
    cursor.style.left = cx + 'px';
    cursor.style.top = cy + 'px';
  }
  function frameRect() {
    try {
      return frame ? frame.getBoundingClientRect() : null;
    } catch (e) {
      return null;
    }
  }
  function centerCursor() {
    var r = frameRect();
    if (!r) return;
    cx = Math.round(r.left + r.width / 2);
    cy = Math.round(r.top + r.height / 2);
    paintCursor();
  }
  function showTip(text) {
    var t = ov && ov.querySelector('#lvbTip2');
    if (!t) return;
    t.textContent = text;
    t.classList.add('show');
    clearTimeout(t.__timer);
    t.__timer = setTimeout(function () { t.classList.remove('show'); }, 2200);
  }

  function nativeApi() {
    try { return window.LVNative || null; } catch (e) { return null; }
  }
  function scrollPage(dir) {
    var r = frameRect();
    var n = nativeApi();
    if (r && n && typeof n.swipe === 'function') {
      var mx = Math.round(r.left + r.width / 2);
      var my = Math.round(r.top + r.height / 2);
      try {
        n.swipe(mx, my + dir * 150, mx, my - dir * 150, 260);
        return true;
      } catch (e) {}
    }
    try {
      frame.contentWindow.scrollBy(0, dir * 280);
      return true;
    } catch (e2) {}
    return false;
  }
  function moveCursor(dx, dy) {
    var r = frameRect();
    if (!r) return;
    var pad = 20;
    var nx = cx + dx, ny = cy + dy;
    if (ny < r.top + pad) {
      if (dy < 0) { scrollPage(-1); return; }
      ny = r.top + pad;
    }
    if (ny > r.bottom - pad) {
      if (dy > 0) { scrollPage(1); return; }
      ny = r.bottom - pad;
    }
    if (nx < r.left + pad) nx = r.left + pad;
    if (nx > r.right - pad) nx = r.right - pad;
    cx = Math.round(nx);
    cy = Math.round(ny);
    paintCursor();
  }
  function tapCursor() {
    var n = nativeApi();
    if (n && typeof n.tap === 'function') {
      try {
        n.tap(cx, cy);
        if (cursor) {
          cursor.classList.add('hit');
          setTimeout(function () { if (cursor) cursor.classList.remove('hit'); }, 130);
        }
        return;
      } catch (e) {}
    }
    showTip('这台设备没有触摸注入，暂时只能看；请用系统浏览器打开');
    toast('这台设备暂不支持光标点击');
  }

  function open(url) {
    if (!url) return;
    build();
    if (!isOpen()) centerCursor();
    cur = String(url);
    history.push(cur);
    apply();
    ov.style.display = 'flex';
    /* 光标只在电视端出现；手机/网页版还是直接手指点 iframe */
    if (window.__TV_MODE) ov.classList.add('lvb-cursor-on');
    document.body.style.overflow = 'hidden';
    setTimeout(centerCursor, 120);
    if (window.__TV_MODE) showTip('方向键移动光标 · OK 点击 · 返回退出');
    try { if (window.__tvFocusOverlay) window.__tvFocusOverlay(); } catch (e) {}
  }

  function apply() {
    if (!frame) return;
    frame.src = cur;
    try { urlText.textContent = cur.replace(/^https?:\/\//, '').slice(0, 80); } catch (e) {}
    try { titleText.textContent = '网页源'; } catch (e) {}
  }

  function back() {
    if (history.length > 1) {
      history.pop();
      cur = history[history.length - 1];
      apply();
      return;
    }
    close();
  }

  function reload() {
    if (!frame) return;
    try { frame.src = cur; } catch (e) {}
  }

  function close() {
    if (!ov) return;
    ov.style.display = 'none';
    ov.classList.remove('lvb-cursor-on');
    document.body.style.overflow = '';
    try { frame.src = 'about:blank'; } catch (e) {}
    history = [];
    cur = '';
  }

  /** 电视遥控器：返回 handled / unhandled，交给 tv_nav 继续兜底 */
  function key(name) {
    if (!isOpen()) return 'unhandled';
    if (name === 'BACK') { close(); return 'handled'; }
    if (name === 'OK') { tapCursor(); return 'handled'; }
    if (name === 'UP') { moveCursor(0, -STEP); return 'handled'; }
    if (name === 'DOWN') { moveCursor(0, STEP); return 'handled'; }
    if (name === 'LEFT') { moveCursor(-STEP, 0); return 'handled'; }
    if (name === 'RIGHT') { moveCursor(STEP, 0); return 'handled'; }
    return 'unhandled';
  }

  window.LVWebBrowse = {
    open: open,
    close: close,
    back: back,
    reload: reload,
    key: key,
    isOpen: isOpen,
    current: function () { return cur; }
  };
})();

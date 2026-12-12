/* ============================================================
 * 内嵌浏览器（3.9）
 *
 * 只做一件事：在 App 内用一个全屏 iframe 打开第三方网页，
 * 上面一条自己的工具条（返回上一页 / 刷新 / 关掉 / 用系统浏览器打开）。
 *
 * 为什么用 iframe 而不是原生 WebView 插件：
 * 麦田、dmtt、omofun、红果搬运站四个站都没有 X-Frame-Options，
 * 也没有 CSP frame-ancestors，实测可以直接嵌。少一个 Android 插件，
 * 就少一条能装不上的风险。
 * 万一某个站以后加了限制，工具条上的「对外打开」就是兜底。
 * ============================================================ */
(function () {
  'use strict';
  if (window.LVWebBrowse) return;

  var HOST_ID = 'lvWebBrowseHost';
  var ov = null, frame = null, urlText = null, titleText = null;
  var history = [];
  var cur = '';

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function build() {
    if (ov) return;
    ov = document.createElement('div');
    ov.id = HOST_ID;
    ov.style.cssText = 'position:fixed;inset:0;z-index:9000;background:#0b0d12;display:none;flex-direction:column';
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
      + '  <iframe id="lvbFrame" style="position:absolute;inset:0;width:100%;height:100%;border:0;background:#000" '
      + '    allow="autoplay; fullscreen; encrypted-media; picture-in-picture" allowfullscreen referrerpolicy="no-referrer"></iframe>'
      + '  <div id="lvbTip" style="position:absolute;left:0;right:0;bottom:12px;text-align:center;font-size:12px;color:#8892a6;pointer-events:none;display:none">'
      + '    页面没加载出来？点右上角 ↗ 用系统浏览器打开</div>'
      + '</div>';
    document.body.appendChild(ov);
    frame = ov.querySelector('#lvbFrame');
    urlText = ov.querySelector('#lvbUrl');
    titleText = ov.querySelector('#lvbTitle');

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
    // 撑不住（被站方拒绝）时给一句提示，别让人对着黑屏
    frame.addEventListener('load', function () {});
    setTimeout(function () {
      try {
        var tip = ov.querySelector('#lvbTip');
        if (tip) tip.style.display = 'block';
        setTimeout(function () { try { tip.style.display = 'none'; } catch (e) {} }, 6000);
      } catch (e) {}
    }, 2500);
  }

  function open(url) {
    if (!url) return;
    build();
    cur = String(url);
    history.push(cur);
    apply();
    ov.style.display = 'flex';
    document.body.style.overflow = 'hidden';
    // 电视端：把遥控器焦点搬进浮层，否则 OK 会点到底下的卡片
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
    document.body.style.overflow = '';
    try { frame.src = 'about:blank'; } catch (e) {}
    history = [];
    cur = '';
  }

  window.LVWebBrowse = { open: open, close: close, back: back, reload: reload, current: function () { return cur; } };
})();

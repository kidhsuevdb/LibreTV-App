/* ============================================================
 * LibreTV 方向声明（首页 / 播放页共用）
 * 页面只负责“声明”当前应该是竖屏还是全屏，原生 MainActivity 负责执行。
 * 任何页面一进来先归零为 normal；播放页真正进入全屏时由 DPlayer 事件再置 fullscreen。
 * ============================================================ */
(function () {
  'use strict';

  function invokeFn() {
    try {
      if (window.__TAURI__ && window.__TAURI__.core && window.__TAURI__.core.invoke) return window.__TAURI__.core.invoke;
    } catch (e) {}
    try {
      if (window.__TAURI_INTERNALS__ && window.__TAURI_INTERNALS__.invoke) return window.__TAURI_INTERNALS__.invoke;
    } catch (e) {}
    return null;
  }

  function set(mode) {
    var inv = invokeFn();
    if (!inv) return false;
    try {
      inv('set_ui_mode', { mode: mode }).catch(function () {});
      return true;
    } catch (e) {
      return false;
    }
  }

  function normal() { set('normal'); }

  window.LVUI = {
    set: set,
    normal: normal,
    fullscreen: function () { set('fullscreen'); }
  };

  // 加载即归零：这是“首页/冷启动一定是竖屏”的兜底
  normal();

  document.addEventListener('DOMContentLoaded', function () {
    normal();
    setTimeout(normal, 200);
  });

  // 从播放页返回、或页面被 bfcache 恢复时，再归零一次
  window.addEventListener('pageshow', function () {
    normal();
    setTimeout(normal, 200);
  });
})();

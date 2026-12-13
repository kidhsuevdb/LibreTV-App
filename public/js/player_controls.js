/* ============================================================
 * player_controls.js —— 控件显隐的唯一事实源（4.3.3）
 *
 * 4.3.2 以前有三个计时器同时管自动隐藏：
 *   DPlayer setAutoHide 3000ms / player_extras 3200ms / player_gestures 3400ms
 * 谁先到谁生效，所以「直接进全屏」时控件总是比手动点全屏短一截。
 *
 * 现在：关掉 DPlayer 自己的 timer（controller.disableAutoHide = true），
 * 只留这一个 API，所有入口都走它：
 *   show(dp, ms)  显示；ms=0 表示不自动收（暂停时用）
 *   hide(dp)      立刻收
 *   toggle(dp)    单击语义
 *   schedule(dp)  只在播放中排 4s 后收
 *
 * 兼容 Chromium 74。
 * ============================================================ */
(function () {
  'use strict';
  var HIDE_MS = 4000;
  var timer = null;
  var bound = null;

  function clear() {
    if (timer) { clearTimeout(timer); timer = null; }
  }
  function bind(dp) {
    if (!dp || !dp.controller) return false;
    try { dp.controller.disableAutoHide = true; } catch (e) {}
    bound = dp;
    return true;
  }
  function hide(dp) {
    clear();
    try { if (dp && dp.controller) dp.controller.hide(); } catch (e) {}
  }
  function show(dp, ms) {
    if (!dp) return;
    bind(dp);
    try { if (dp.controller) dp.controller.show(); } catch (e) {}
    clear();
    if (ms === 0) return;
    timer = setTimeout(function () {
      var playing = false;
      try { playing = !!(dp.video && !dp.video.paused); } catch (e) {}
      if (playing) hide(dp);
    }, ms || HIDE_MS);
  }
  function schedule(dp) {
    if (!dp) return;
    bind(dp);
    clear();
    var playing = false;
    try { playing = !!(dp.video && !dp.video.paused); } catch (e) {}
    if (!playing) return;
    timer = setTimeout(function () { hide(dp); }, HIDE_MS);
  }
  function toggle(dp) {
    var shown = true;
    try { shown = dp.controller.isShow ? dp.controller.isShow() : true; } catch (e) { shown = true; }
    if (shown) hide(dp);
    else show(dp);
  }

  /* 进度条精确点按：DPlayer 自己的点击在接近片尾时会直接跳结尾。
     这里只接管「点按/拖完松手」的落点，拖动过程仍由 DPlayer 处理。 */
  function setupProgressBarPreciseClicks() {
    var dp = window.__lvdp;
    if (!dp || !dp.container || !dp.video) return;
    var wrap = dp.container.querySelector('.dplayer-bar-wrap');
    if (!wrap || wrap.__lvPrecise) return;
    wrap.__lvPrecise = true;

    function seekAt(clientX) {
      var dur = Number(dp.video.duration) || 0;
      if (!dur) return;
      var r = wrap.getBoundingClientRect();
      if (!r.width) return;
      var ratio = (clientX - r.left) / r.width;
      if (ratio < 0) ratio = 0;
      if (ratio > 1) ratio = 1;
      var t = ratio * dur;
      if (dur - t < 1.5) t = Math.max(0, dur - 1.5);   /* 别一点就跳结尾 */
      try { if (dp.seek) dp.seek(t); else dp.video.currentTime = t; } catch (e) {}
    }

    var down = false, moved = false;
    wrap.addEventListener('touchstart', function () { down = true; moved = false; }, { passive: true });
    wrap.addEventListener('touchmove', function () { if (down) moved = true; }, { passive: true });
    wrap.addEventListener('touchend', function (e) {
      if (!down) return;
      down = false;
      var t = e.changedTouches && e.changedTouches[0];
      if (t) seekAt(t.clientX);
    }, { passive: true });
    wrap.addEventListener('mousedown', function () { down = true; moved = false; });
    wrap.addEventListener('mouseup', function (e) {
      if (!down) return;
      down = false;
      seekAt(e.clientX);
    });
  }

  window.LVControls = {
    show: show,
    hide: hide,
    toggle: toggle,
    schedule: schedule,
    clear: clear,
    bind: bind,
    HIDE_MS: HIDE_MS,
    setupBar: setupProgressBarPreciseClicks
  };

  /* player_core_logic / player_dplayer_handler 里有 typeof 判断，这里补上实现 */
  window.setupProgressBarPreciseClicks = setupProgressBarPreciseClicks;

  /* 没有手势层（电视/网页）时也要把 DPlayer 自己的 timer 关掉：
     监听 dp 的 play/pause，同样走 4s。 */
  var poll = setInterval(function () {
    var d = window.__lvdp;
    if (!d || !d.video || bound === d) return;
    bind(d);
    try {
      d.video.addEventListener('play', function () { schedule(d); });
      d.video.addEventListener('pause', function () { show(d, 0); });
      d.video.addEventListener('loadedmetadata', function () { setupProgressBarPreciseClicks(); });
    } catch (e) {}
    if (d.video && d.video.readyState >= 1) setupProgressBarPreciseClicks();
  }, 500);
})();

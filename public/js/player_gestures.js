/* ============================================================
 * 播放页手势层 + 倍速（4.0.3）
 *
 * 职责边界（只做这四件事，不碰换源/连播/下载/全屏逻辑）：
 *   1. 控制栏「1.0x」按钮 → 速度面板（0.5–3.0），跨集保留
 *   2. 横滑快进/快退：全屏宽 = ±90 秒，气泡跟手、进度条同步预览、松手即跳
 *   3. 竖滑：左半屏亮度（画面遮罩，不要系统权限）、右半屏音量
 *   4. 双击左右 1/3 屏 ±10 秒，带涟漪与累计提示；单击呼出/收起控制栏
 *
 * 手势判定：12px 内锁轴（横/竖），屏幕两端各留 24px 给系统返回手势；
 * 锁定控制（controlsLocked）时整层静默。电视（__TV_MODE）不接触摸，只保留面板。
 *
 * 单击改由这里接管（不再让 DPlayer 的遮罩把单击当播放/暂停），
 * 否则双击快进会顺带把片子暂停；控制器里的按钮点击不受影响。
 *
 * 兼容 Chromium 74：不写可选链、空值合并与箭头函数（babel 会再降级一次）。
 * ============================================================ */
(function () {
  'use strict';
  if (window.__LV_GESTURES__) return;
  window.__LV_GESTURES__ = true;

  var RATE_KEY = 'lv_play_rate';
  var RATES = [0.5, 0.75, 1, 1.25, 1.5, 2, 3];
  var AXIS_LOCK = 12;      /* px：小于它不算滑动 */
  var EDGE_GUARD = 24;     /* px：边缘让给系统返回手势 */
  var SWIPE_SPAN = 90;     /* 秒：手指滑满屏宽对应的时间 */
  var DBL_MS = 320;        /* 双击间隔 */
  var DBL_GAP = 40;        /* 双击位移容差 */
  var TAP_DELAY = 270;     /* 单击等这么久再执行，给双击留判断窗口 */

  var boundDp = null;
  var panel = null;
  var bubble = null;
  var preview = null;
  var dim = null;
  var rippleBox = null;
  var uiHost = null;

  var g = null;
  var swallowClickUntil = 0;
  var tapTimer = null;
  var lastTapAt = 0, lastTapX = 0, lastTapSide = '';
  var brightLevel = 1;

  function log() {
    try { console.log.apply(console, ['[gest]'].concat([].slice.call(arguments))); } catch (e) {}
  }
  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function fmt(sec) {
    sec = Math.max(0, Math.floor(Number(sec) || 0));
    var h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    return h > 0 ? (h + ':' + pad2(m) + ':' + pad2(s)) : (pad2(m) + ':' + pad2(s));
  }
  function fmtDelta(sec) {
    var v = Math.round(sec);
    var sign = v < 0 ? '-' : '+';
    v = Math.abs(v);
    if (v < 60) return sign + v + ' 秒';
    return sign + Math.floor(v / 60) + ':' + pad2(v % 60);
  }

  /* ---------------- 倍速 ---------------- */
  function readRate() {
    var v = 1;
    try { v = parseFloat(localStorage.getItem(RATE_KEY) || '1'); } catch (e) { v = 1; }
    if (!isFinite(v) || v <= 0) v = 1;
    return clamp(v, 0.25, 4);
  }
  function rateLabel(r) {
    var s = String(Number(r) || 1);
    if (s.indexOf('.') < 0) s += '.0';
    return s + 'x';
  }
  function applyRate(r, silent) {
    var d = boundDp || window.__lvdp;
    if (!d || !d.video) return;
    try {
      d.video.playbackRate = r;
      if (d.video.defaultPlaybackRate !== undefined) d.video.defaultPlaybackRate = r;
    } catch (e) {}
    try { localStorage.setItem(RATE_KEY, String(r)); } catch (e) {}
    updateRateBtn(r);
    if (!silent) {
      if (typeof showToast === 'function') { try { showToast('倍速 ' + rateLabel(r), 'info'); return; } catch (e) {} }
      if (typeof showShortcutHint === 'function') { try { showShortcutHint(rateLabel(r), 'right'); } catch (e) {} }
    }
  }
  function updateRateBtn(r) {
    var d = boundDp;
    if (!d || !d.container) return;
    var b = d.container.querySelector('.lv-speed-btn');
    if (b) {
      b.textContent = rateLabel(r);
      b.setAttribute('data-balloon', '播放速度 ' + rateLabel(r));
    }
    if (panel) {
      var items = panel.querySelectorAll('.lv-sp-item');
      for (var i = 0; i < items.length; i++) {
        var on = Math.abs(parseFloat(items[i].getAttribute('data-rate')) - r) < 0.001;
        items[i].className = 'lv-sp-item' + (on ? ' on' : '');
      }
    }
  }

  /* ---------------- 速度面板 ---------------- */
  function buildPanel(d) {
    if (panel) return panel;
    panel = document.createElement('div');
    panel.className = 'lv-speed-panel';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', '播放速度');
    var head = document.createElement('div');
    head.className = 'lv-sp-head';
    head.textContent = '播放速度';
    panel.appendChild(head);
    for (var i = 0; i < RATES.length; i++) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'lv-sp-item';
      b.setAttribute('data-rate', String(RATES[i]));
      b.setAttribute('role', 'button');
      b.setAttribute('tabindex', '0');
      b.textContent = rateLabel(RATES[i]);
      b.addEventListener('click', function (ev) {
        ev.preventDefault(); ev.stopPropagation();
        applyRate(parseFloat(this.getAttribute('data-rate')));
        closePanel();
      });
      panel.appendChild(b);
    }
    panel.style.display = 'none';
    d.container.appendChild(panel);
    return panel;
  }
  function openPanel() {
    var d = boundDp;
    if (!d || !d.container) return false;
    buildPanel(d);
    updateRateBtn(readRate());
    panel.style.display = 'block';
    try { if (d.controller && d.controller.show) d.controller.show(); } catch (e) {}
    try {
      var cur = panel.querySelector('.lv-sp-item.on') || panel.querySelector('.lv-sp-item');
      if (window.__TV_MODE && cur && window.__tvFocus) window.__tvFocus(cur);
      else if (cur) cur.focus();
    } catch (e) {}
    return true;
  }
  function closePanel() {
    if (!panel) return;
    panel.style.display = 'none';
    try {
      var d = boundDp;
      if (window.__TV_MODE && d && d.container && window.__tvFocus) window.__tvFocus(d.container);
    } catch (e) {}
  }
  function panelOpen() { return !!(panel && panel.style.display !== 'none'); }
  /* 电视：面板开着时，方向键只在面板里选档，别让几何寻焦跑到后面的选集/换源按钮上 */
  function panelStep(dir) {
    if (!panel || panel.style.display === 'none') return false;
    var items = panel.querySelectorAll('.lv-sp-item');
    if (!items.length) return false;
    var idx = -1;
    for (var i = 0; i < items.length; i++) {
      if (items[i].classList.contains('tv-focus')) { idx = i; break; }
    }
    var step = (dir === 'up' || dir === 'left') ? -1 : 1;
    var next = idx < 0 ? 0 : clamp(idx + step, 0, items.length - 1);
    try {
      if (window.__tvFocus) window.__tvFocus(items[next]); else items[next].focus();
    } catch (e) {}
    return true;
  }

  function addSpeedButton(d) {
    if (!d || !d.container) return;
    var right = d.container.querySelector('.dplayer-icons-right');
    if (!right || right.querySelector('.lv-speed-btn')) return;
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'dplayer-icon lv-speed-btn';
    b.setAttribute('role', 'button');
    b.setAttribute('tabindex', '0');
    b.setAttribute('data-balloon-pos', 'up');
    b.textContent = rateLabel(readRate());
    b.addEventListener('click', function (ev) {
      ev.preventDefault(); ev.stopPropagation();
      if (panelOpen()) closePanel(); else openPanel();
    });
    var anchor = right.querySelector('.dplayer-full-in-icon') || right.querySelector('.dplayer-full-icon');
    if (anchor && anchor.parentNode === right) right.insertBefore(b, anchor);
    else right.appendChild(b);
  }

  /* ---------------- 手势 UI ---------------- */
  function ensureUi(d) {
    if (!d || !d.container) return;
    /* 换集/换源会 dp.destroy() 后重建 DPlayer，容器还是同一个 #player，
       但它的 innerHTML 被整体替换——旧的气泡/面板/预览条已经从 DOM 上掉了，
       必须整组重建，不能只看 uiHost 是否相同 */
    var alive = !!(bubble && d.container.contains(bubble));
    if (uiHost === d.container && alive) return;
    uiHost = d.container;
    bubble = null; dim = null; rippleBox = null; preview = null; panel = null;

    bubble = document.createElement('div');
    bubble.className = 'lv-gest-bubble';
    bubble.style.display = 'none';
    d.container.appendChild(bubble);

    dim = document.createElement('div');
    dim.className = 'lv-gest-dim';
    dim.style.opacity = '0';
    d.container.appendChild(dim);

    rippleBox = document.createElement('div');
    rippleBox.className = 'lv-gest-ripple';
    d.container.appendChild(rippleBox);

    preview = document.createElement('div');
    preview.className = 'lv-gest-preview';
    preview.style.display = 'none';
    var barWrap = d.container.querySelector('.dplayer-bar-wrap');
    if (barWrap) barWrap.appendChild(preview);
  }
  function showBubble(html, x, y) {
    if (!bubble) return;
    bubble.innerHTML = html;
    bubble.style.display = 'block';
    var w = bubble.offsetWidth || 150;
    var vw = window.innerWidth || 360;
    bubble.style.left = clamp(x - w / 2, 8, vw - w - 8) + 'px';
    bubble.style.top = (y || 0) + 'px';
  }
  function hideBubble() { if (bubble) bubble.style.display = 'none'; }

  function durationOf() {
    var d = boundDp;
    try {
      var v = d && d.video ? d.video.duration : 0;
      return (isFinite(v) && v > 0) ? v : 0;
    } catch (e) { return 0; }
  }
  function currentOf() {
    var d = boundDp;
    try { return (d && d.video) ? (d.video.currentTime || 0) : 0; } catch (e) { return 0; }
  }
  function isLocked() {
    try { return typeof controlsLocked !== 'undefined' && !!controlsLocked; } catch (e) { return false; }
  }
  function isUiTarget(t) {
    if (!t || !t.closest) return false;
    try {
      return !!t.closest('.dplayer-controller, .dplayer-mobile-play, .lv-topbar, .lv-speed-panel, .dplayer-setting-box, .dplayer-notice, .lv-src-mask, .lv-sheet');
    } catch (e) { return false; }
  }

  /* ---------------- 单击 / 双击 ---------------- */
  function toggleController() {
    var d = boundDp;
    if (!d || !d.controller) return;
    var shown = true;
    try { shown = d.controller.isShow ? d.controller.isShow() : true; } catch (e) { shown = true; }
    try {
      if (shown) {
        d.controller.hide();
        if (panelOpen()) closePanel();
      } else {
        d.controller.show();
        clearTimeout(toggleController.__t);
        toggleController.__t = setTimeout(function () {
          try { if (!panelOpen() && d.video && !d.video.paused) d.controller.hide(); } catch (e) {}
        }, 3400);
      }
    } catch (e) {}
  }
  function doubleSeek(side, x) {
    var d = boundDp;
    if (!d || !d.video) return;
    var dur = durationOf();
    if (!dur) return;
    var delta = side === 'L' ? -10 : 10;
    var t = clamp(currentOf() + delta, 0, Math.max(0, dur - 0.5));
    try { if (d.seek) d.seek(t); else d.video.currentTime = t; } catch (e) {}
    swallowClickUntil = Date.now() + 500;

    var acc = (d.__lvDblAcc && Date.now() - (d.__lvDblAt || 0) < 900) ? d.__lvDblAcc + delta : delta;
    d.__lvDblAcc = acc; d.__lvDblAt = Date.now();

    if (rippleBox) {
      var label = (delta < 0 ? '« 10 秒' : '10 秒 »');
      var tip = (Math.abs(acc) > 10 ? '<small>累计 ' + fmtDelta(acc) + '</small>' : '');
      rippleBox.className = 'lv-gest-ripple show ' + (side === 'L' ? 'left' : 'right');
      rippleBox.innerHTML = '<em>' + label + tip + '</em>';
      clearTimeout(rippleBox.__t);
      rippleBox.__t = setTimeout(function () {
        rippleBox.className = 'lv-gest-ripple';
        rippleBox.innerHTML = '';
      }, 640);
    }
  }

  /* ---------------- 触摸手势 ---------------- */
  function onStart(e) {
    if (window.__TV_MODE || isLocked()) return;
    if (!e.touches || e.touches.length !== 1) return;
    if (isUiTarget(e.target)) return;
    clearTimeout(tapTimer);
    var d = boundDp;
    if (!d || !d.video || !d.container) return;
    var rect = d.container.getBoundingClientRect();
    var x = e.touches[0].clientX - rect.left;
    var y = e.touches[0].clientY - rect.top;
    if (x < EDGE_GUARD || x > rect.width - EDGE_GUARD) return;
    g = {
      x0: x, y0: y, t0: Date.now(), axis: '',
      startTime: currentOf(), dur: durationOf(), rectW: rect.width, rectH: rect.height,
      vol0: (d.video.volume === undefined ? 1 : d.video.volume),
      bright0: brightLevel, target: undefined, delta: 0, mode: ''
    };
  }

  function onMove(e) {
    if (!g || window.__TV_MODE || !e.touches || !e.touches.length) return;
    var d = boundDp;
    if (!d || !d.container) return;
    var rect = d.container.getBoundingClientRect();
    var x = e.touches[0].clientX - rect.left;
    var y = e.touches[0].clientY - rect.top;
    var ax = Math.abs(x - g.x0), ay = Math.abs(y - g.y0);
    if (!g.axis) {
      if (ax <= AXIS_LOCK && ay <= AXIS_LOCK) return;
      g.axis = ax >= ay ? 'h' : 'v';
      if (g.axis === 'h') {
        if (!g.dur) { g = null; return; }           /* 直播/时长未知：不做进度手势 */
        try { d.controller.hide(); } catch (e) {}
      }
    }
    if (g.axis === 'h') {
      e.preventDefault();
      var span = clamp(rect.width, 200, 1200);
      var delta = clamp(((x - g.x0) / span) * SWIPE_SPAN, -SWIPE_SPAN, SWIPE_SPAN);
      var target = clamp(g.startTime + delta, 0, Math.max(0, g.dur - 0.5));
      g.target = target;
      g.delta = target - g.startTime;
      showBubble('<b>' + fmt(target) + '</b><span>/ ' + fmt(g.dur) + '</span><i>' + fmtDelta(g.delta) + '</i>', x, rect.height * 0.32);
      if (preview) {
        preview.style.display = 'block';
        preview.style.width = (g.dur > 0 ? (target / g.dur * 100) : 0) + '%';
      }
    } else if (g.axis === 'v') {
      e.preventDefault();
      var ratio = (g.y0 - y) / Math.max(120, rect.height);
      if (g.x0 < rect.width / 2) {
        g.mode = 'bright';
        brightLevel = clamp(g.bright0 + ratio, 0.15, 1);
        if (dim) dim.style.opacity = String((1 - brightLevel) * 0.85);
        showBubble('<b>亮度 ' + Math.round(brightLevel * 100) + '%</b>', x, rect.height * 0.42);
      } else {
        g.mode = 'volume';
        try { d.video.volume = clamp(g.vol0 + ratio, 0, 1); } catch (e) {}
        showBubble('<b>音量 ' + Math.round((d.video.volume || 0) * 100) + '%</b>', x, rect.height * 0.42);
      }
    }
  }

  function endGesture(commit) {
    var d = boundDp;
    if (g && g.axis === 'h' && commit && g.target !== undefined) {
      try { if (d && d.seek) d.seek(g.target); else if (d && d.video) d.video.currentTime = g.target; } catch (e) {}
      if (typeof showToast === 'function') {
        try { showToast((g.delta >= 0 ? '快进到 ' : '快退到 ') + fmt(g.target), 'info'); } catch (e) {}
      }
    }
    if (preview) preview.style.display = 'none';
    hideBubble();
    g = null;
  }

  function onEnd(e) {
    if (!g) return;
    var wasAxis = g.axis;
    var t = e.changedTouches && e.changedTouches.length ? e.changedTouches[0] : null;
    var d = boundDp;
    if (wasAxis) {
      swallowClickUntil = Date.now() + 500;
      endGesture(true);
      return;
    }
    if (isLocked()) { g = null; return; }
    /* 单击/双击：全程自己处理，吞掉 DPlayer 遮罩的播放暂停 */
    swallowClickUntil = Date.now() + 560;
    var rect = d && d.container ? d.container.getBoundingClientRect() : null;
    var x = t && rect ? (t.clientX - rect.left) : 0;
    var side = rect ? (x < rect.width / 3 ? 'L' : (x > rect.width * 2 / 3 ? 'R' : 'C')) : 'C';
    var now = Date.now();
    g = null;
    if (side !== 'C' && now - lastTapAt < DBL_MS && Math.abs(x - lastTapX) < DBL_GAP && lastTapSide === side) {
      clearTimeout(tapTimer);
      lastTapAt = 0;
      doubleSeek(side, x);
      return;
    }
    lastTapAt = now; lastTapX = x; lastTapSide = side;
    clearTimeout(tapTimer);
    tapTimer = setTimeout(function () { toggleController(); }, TAP_DELAY);
  }

  /* ---------------- 挂载 ---------------- */
  function bind(d) {
    if (!d || !d.container || !d.video || boundDp === d) return;
    boundDp = d;
    ensureUi(d);
    addSpeedButton(d);
    applyRate(readRate(), true);
    try {
      d.video.addEventListener('loadedmetadata', function () { applyRate(readRate(), true); });
      d.video.addEventListener('ratechange', function () { updateRateBtn(d.video.playbackRate); });
    } catch (e) {}

    var c = d.container;
    if (!c.__lvGestBound) {
      c.__lvGestBound = true;
      c.addEventListener('touchstart', onStart, { passive: true });
      c.addEventListener('touchmove', onMove, { passive: false });
      c.addEventListener('touchend', onEnd, { passive: true });
      c.addEventListener('touchcancel', function () { endGesture(false); }, { passive: true });
      /* 滑动/点击之后吞掉紧随其后的 click：只吞画面上的，控制器里的按钮照常 */
      c.addEventListener('click', function (e) {
        if (window.__TV_MODE) return;
        if (Date.now() >= swallowClickUntil) return;
        if (isUiTarget(e.target)) return;
        e.preventDefault();
        e.stopPropagation();
        try { e.stopImmediatePropagation(); } catch (_) {}
      }, true);
      /* 手机端双击只做快进，不再进全屏 */
      c.addEventListener('dblclick', function (e) {
        if (window.__TV_MODE) return;
        e.preventDefault();
        e.stopPropagation();
        try { e.stopImmediatePropagation(); } catch (_) {}
      }, true);
      /* 点空白关面板 */
      c.addEventListener('click', function (e) {
        if (!panelOpen()) return;
        if (e.target && e.target.closest && e.target.closest('.lv-speed-panel, .lv-speed-btn')) return;
        closePanel();
      }, false);
    }
    log('已挂载手势层');
  }

  function poll() {
    var d = window.__lvdp;
    if (d && d.container && d.video && boundDp !== d) bind(d);
  }

  function injectCss() {
    if (document.getElementById('lvGestCss')) return;
    var st = document.createElement('style');
    st.id = 'lvGestCss';
    st.textContent = [
      '.lv-speed-btn{font-size:12px!important;font-weight:600;letter-spacing:.02em;min-width:42px;text-align:center;line-height:38px!important;padding:0 4px!important;color:#eee}',
      '.lv-speed-panel{position:absolute;right:14px;bottom:58px;z-index:120;background:rgba(16,18,22,.96);border:1px solid rgba(255,255,255,.16);border-radius:12px;padding:8px;min-width:118px;box-shadow:0 10px 30px rgba(0,0,0,.55)}',
      '.lv-sp-head{font-size:11px;color:#8b96a8;padding:2px 8px 6px;letter-spacing:.05em}',
      '.lv-sp-item{display:block;width:100%;margin:2px 0;padding:9px 12px;border-radius:8px;border:1px solid transparent;background:transparent;color:#dbe3f0;font-size:14px;text-align:left;cursor:pointer}',
      '.lv-sp-item.on{background:rgba(219,39,119,.18);border-color:rgba(219,39,119,.5);color:#fff}',
      '.lv-sp-item:hover{background:rgba(255,255,255,.08)}',
      '.lv-sp-item.tv-focus{background:rgba(245,197,24,.2)!important;border-color:#f5c518!important;color:#fff!important;outline:none!important}',
      '.lv-gest-bubble{position:absolute;z-index:110;pointer-events:none;background:rgba(0,0,0,.8);border:1px solid rgba(255,255,255,.2);border-radius:10px;padding:7px 12px;color:#fff;font-size:13px;line-height:1.25;white-space:nowrap;transform:translateY(-50%)}',
      '.lv-gest-bubble b{font-size:17px;font-weight:700}',
      '.lv-gest-bubble span{opacity:.72;margin-left:4px}',
      '.lv-gest-bubble i{display:block;font-style:normal;font-size:11px;color:#7ee0a1;margin-top:2px}',
      '.lv-gest-dim{position:absolute;left:0;top:0;right:0;bottom:0;background:#000;pointer-events:none;z-index:12;transition:opacity .08s linear}',
      '.lv-gest-preview{position:absolute;left:0;top:0;bottom:0;background:rgba(255,255,255,.5);pointer-events:none;z-index:11;border-radius:2px}',
      '.lv-gest-ripple{position:absolute;top:0;bottom:0;width:50%;display:none;align-items:center;justify-content:center;background:rgba(255,255,255,.1);pointer-events:none;z-index:13;color:#fff;font-size:15px}',
      '.lv-gest-ripple.left{left:0;border-top-right-radius:18px;border-bottom-right-radius:18px}',
      '.lv-gest-ripple.right{left:50%;border-top-left-radius:18px;border-bottom-left-radius:18px}',
      '.lv-gest-ripple.show{display:flex}',
      '.lv-gest-ripple em{font-style:normal;background:rgba(0,0,0,.5);padding:6px 14px;border-radius:999px;text-align:center}',
      '.lv-gest-ripple small{display:block;font-size:11px;opacity:.85;margin-top:2px}'
    ].join('\n');
    document.head.appendChild(st);
  }

  window.LVPlayerSpeed = {
    isOpen: panelOpen,
    open: openPanel,
    close: closePanel,
    rate: readRate,
    step: panelStep,
    setRate: function (r) { applyRate(clamp(parseFloat(r) || 1, 0.25, 4)); }
  };

  injectCss();
  setInterval(poll, 400);
  poll();
})();

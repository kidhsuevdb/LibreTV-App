/* ============================================================
 * 4.1.0 · 单文档起播（bootV2）
 *
 * 旧路径：auto=1 → player.html 整页加载 → player_gate 测速（3 秒软超时）
 *        → location.replace 再整页加载一次 → 播放。
 * 新路径：直接用 URL 里的源起播；后台只测 3 个候选，1.2 秒没画面才在
 *        同一个播放器里换源。不换文档，所以连接池/JS 都不重来。
 *
 * 开关：localStorage.lvFlags.bootV2 === false 回到旧 gate（保留一版）。
 * ============================================================ */
(function () {
  'use strict';

  var qs = new URLSearchParams(location.search);
  if (qs.get('auto') !== '1' || qs.get('manual') || !qs.get('title')) return;
  var flags = {};
  try { flags = JSON.parse(localStorage.getItem('lvFlags') || '{}') || {}; } catch (e) { flags = {}; }
  if (flags.bootV2 === false) return;

  var TITLE = String(qs.get('title') || '').trim();
  var IDX = parseInt(qs.get('index') || '0', 10);
  if (!isFinite(IDX) || IDX < 0) IDX = 0;
  var POS = Math.floor(Number(qs.get('position') || 0) || 0);
  var CUR_ID = qs.get('source_id') || qs.get('source_code') || '';
  var CUR_NAME = qs.get('source') || '';

  var t0 = Date.now();
  var first = null;
  var switched = false;
  var finished = false;
  var started = false;
  var errTimer = null;

  function log() {
    try { console.log.apply(console, ['[bootv2]'].concat([].slice.call(arguments))); } catch (e) {}
  }
  function playing() {
    try {
      var v = window.__lvdp && window.__lvdp.video;
      return !!(v && v.readyState >= 2 && v.currentTime > 0.3 && !v.paused);
    } catch (e) { return false; }
  }
  function toast(msg) {
    try { if (typeof window.__lvToast === 'function') return window.__lvToast(msg, 2200); } catch (e) {}
    try { if (typeof showToast === 'function') return showToast(msg, 'info'); } catch (e) {}
  }

  /* 迟迟没画面才报错：别在慢网刚起播时误判 */
  function failIfStillDead() {
    if (playing() || switched) return;
    finished = true;
    /* 判死要落一条失败样本，否则「12 秒没画面」会被当成用户自己退出（abort），成功率虚高 */
    try { if (window.LVPerf) LVPerf.finish('no_picture'); } catch (e0) {}
    try { if (typeof showError === 'function') showError('这个源播不了，换一个源试试'); } catch (e) {}
    try { if (window.LVFailover && LVFailover.open) LVFailover.open(); } catch (e) {}
  }
  function scheduleFail() {
    if (errTimer) return;
    errTimer = setTimeout(failIfStillDead, 8000);
  }

  function switchTo(item) {
    if (switched || finished || !item || !item.ok || !item.eps || !item.eps.length) return;
    if (playing()) { finished = true; return; }
    var idx = Math.min(IDX, item.eps.length - 1);
    var url = item.eps[idx];
    if (!url) return;
    if ((item.sourceId && item.sourceId === CUR_ID) || (!item.sourceId && item.sourceName === CUR_NAME)) return;
    switched = true;
    var pos = POS;
    try {
      var vv = window.__lvdp && window.__lvdp.video;
      if (vv && vv.currentTime > 10) pos = Math.floor(vv.currentTime);
    } catch (e) {}
    try { if (window.LVPerf) LVPerf.switchStart({ id: item.sourceId, source: item.sourceName }); } catch (eP) {}
    var ok = false;
    try {
      ok = window.lvSwitchToSource(url, idx, pos, item.sourceName, item.sourceId, item.eps);
    } catch (e) { ok = false; }
    if (ok) {
      try { if (window.LVPerf) LVPerf.switchBegin(); } catch (e) {}
      toast('已换到 ' + (item.sourceName || '备用源'));
      return;
    }
    /* 极少数情况下换源函数不可用：退回整页重载，别把用户卡死 */
    try {
      var u = new URL(location.href);
      u.searchParams.set('url', url);
      u.searchParams.set('index', String(idx));
      u.searchParams.set('source', item.sourceName || '');
      u.searchParams.set('source_id', item.sourceId || '');
      if (pos > 0) u.searchParams.set('position', String(pos)); else u.searchParams.delete('position');
      u.searchParams.set('auto', '0');
      u.searchParams.set('picked', '1');
      location.replace(u.toString());
    } catch (e) {}
  }

  function start() {
    if (started) return;
    started = true;
    try { if (window.LVPerf) LVPerf.mark('bootdone'); } catch (e) {}
    var lp = window.LVPlay;
    if (!lp || !TITLE) return;
    /* 先给当前源 1.2 秒：能出画面就不测速，别让探测抢首片的带宽。
       1.2 秒还没画面，才在后台测 2 个候选（不测当前源），有结果就换。 */
    setTimeout(function () {
      if (playing()) { finished = true; return; }
      lp.build(TITLE, {
        needIndex: IDX,
        concurrency: 1,
        limit: 2,
        skipId: CUR_ID,
        onProgress: function (done, total, item) {
          if (switched || finished) return;
          if (item && item.ok && item.eps && item.eps.length) {
            if (!first) first = item;
            if (playing()) { finished = true; return; }
            switchTo(item);
          }
          if (done >= total && !playing() && !switched && !first) scheduleFail();
        }
      }).then(function (items) {
        /* 命中 10 分钟缓存时 onProgress 不会被调用，这里补一次 */
        if (playing() || switched) return;
        var best = null;
        for (var i = 0; i < (items || []).length; i++) {
          var it = items[i];
          if (it && it.ok && it.eps && it.eps.length) { best = it; break; }
        }
        if (best) { switchTo(best); return; }
        scheduleFail();
      }).catch(function () {});
    }, 1200);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { setTimeout(start, 0); });
  } else {
    setTimeout(start, 0);
  }
})();

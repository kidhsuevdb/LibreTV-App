/* ============================================================
 * 起播测速页：先并行测完各源，再带最优源跳回 player.html
 * URL 约定：&auto=1 触发；跳转后 auto=0&picked=1，不再重复测速
 * ============================================================ */
(function () {
  'use strict';
  var qs = new URLSearchParams(location.search);
  var TITLE = (qs.get('title') || '').trim();
  var CUR_SRC = qs.get('source') || '';
  var IDX = parseInt(qs.get('index') || '0', 10) || 0;
  var POS = qs.get('position') || '0';
  var RETURN_URL = qs.get('returnUrl') || '';
  /* 3.4.2：跳转不能把封面和 source_code 弄丢，否则历史存不住图、换源也认不回来源 */
  var PIC = qs.get('pic') || '';
  var SRC_CODE = qs.get('source_code') || '';

  window.__lvGateActive = true;
  if (!window.LVPlay || !TITLE) { fallbackCurrent(''); return; }

  var mask = document.createElement('div');
  mask.id = 'lv-gate';
  mask.innerHTML = '<style>' +
    '#lv-gate{position:fixed;inset:0;z-index:9999;background:#0b0b0b;color:#e8e8e8;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;font:14px/1.6 system-ui,-apple-system,"PingFang SC",sans-serif}' +
    '#lv-gate .sp{width:34px;height:34px;border-radius:50%;border:3px solid #2b2b2b;border-top-color:#00ccff;animation:lvg .9s linear infinite}' +
    '@keyframes lvg{to{transform:rotate(360deg)}}' +
    '#lv-gate .tt{font-size:17px;font-weight:600;max-width:80vw;text-align:center}' +
    '#lv-gate .st{color:#8b8b8b;font-size:13px;text-align:center;max-width:80vw}' +
    '#lv-gate .bar{width:64vw;max-width:420px;height:4px;border-radius:2px;background:#242424;overflow:hidden}' +
    '#lv-gate .bar i{display:block;height:100%;width:0;background:#00ccff;transition:width .25s}' +
    '</style>' +
    '<div class="sp"></div><div class="tt">' + esc(TITLE) + '</div>' +
    '<div class="st" id="lv-gate-st">正在测速各源…</div>' +
    '<div class="bar"><i id="lv-gate-bar"></i></div>';
  (document.body || document.documentElement).appendChild(mask);

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function say(txt) {
    var el = document.getElementById('lv-gate-st');
    if (el) el.textContent = txt;
  }
  function progress(done, total) {
    var bar = document.getElementById('lv-gate-bar');
    if (bar && total) bar.style.width = Math.round(done / total * 100) + '%';
  }

  function targetUrl(item) {
    if (!item || !item.eps || !item.eps.length) return '';
    var i = Math.min(IDX, item.eps.length - 1);
    return (item.mediaUrl && (item.probedIndex === undefined || item.probedIndex === i))
      ? item.mediaUrl
      : (item.eps[i] || item.eps[0]);
  }

  function buildUrl(url, item, picked) {
    var q = [
      'url=' + encodeURIComponent(url),
      'title=' + encodeURIComponent(TITLE),
      'index=' + IDX,
      'position=' + encodeURIComponent(POS || '0'),
      'source=' + encodeURIComponent(item ? (item.sourceName || '') : CUR_SRC),
      'source_id=' + encodeURIComponent(item ? (item.sourceId || '') : ''),
      'auto=0',
      picked ? 'picked=1' : 'manual=1'
    ];
    if (PIC) q.push('pic=' + encodeURIComponent(PIC));
    if (SRC_CODE) q.push('source_code=' + encodeURIComponent(SRC_CODE));
    if (RETURN_URL) q.push('returnUrl=' + encodeURIComponent(RETURN_URL));
    return 'player.html?' + q.join('&');
  }

  function remember(msg) {
    try { sessionStorage.setItem('lvpickmsg', msg); } catch (e) {}
  }

  /** 测不出更好的就用当前源继续，不再反复测 */
  function fallbackCurrent(why) {
    var u = qs.get('url') || '';
    var box = document.getElementById('lv-gate');
    if (!u) { if (box) box.innerHTML = '<div class="tt">没有可播放的地址</div>'; return; }
    location.replace(buildUrl(u, { sourceName: CUR_SRC }, false));
  }

  var t0 = Date.now();
  var settled = false;
  /* 3.5.0：3 秒软超时——测不完就先用当前源起播，别让人对着"正在测速"干等 14 秒。
     代价是这一次没走自动选源；10 分钟缓存在，下一次打开就是秒开。 */
  var softTimer = setTimeout(function () {
    if (settled) return;
    settled = true;
    say('测速还没完，先用当前源开播…');
    fallbackCurrent('soft-timeout');
  }, 3000);

  window.LVPlay.build(TITLE, {
    needIndex: IDX,
    concurrency: 3,
    limit: 3,
    preferId: SRC_CODE || qs.get('source_id') || '',
    onProgress: function (done, total) {
      progress(done, total);
      say('正在测速 ' + done + '/' + total + '（' + ((Date.now() - t0) / 1000).toFixed(1) + 's）');
    }
  }).then(function (items) {
    if (settled) return;
    settled = true;
    clearTimeout(softTimer);
    var best = window.LVPlay.best(items);
    if (!best) { say('全部源都不可用，先用当前源试播…'); setTimeout(function () { fallbackCurrent('none'); }, 400); return; }
    var wasCurrent = CUR_SRC && best.sourceName === CUR_SRC;
    var msg = (wasCurrent ? '已选当前源 ' : '已自动选 ') + best.sourceName +
      (best.ms ? ' · ' + (best.ms >= 1000 ? (best.ms / 1000).toFixed(1) + 's' : best.ms + 'ms') : '') +
      (best.mbps ? ' · ' + best.mbps.toFixed(1) + 'Mbps' : '');
    remember(msg);
    say(msg);
    var url = targetUrl(best);
    if (!url) { fallbackCurrent('nourl'); return; }
    setTimeout(function () { location.replace(buildUrl(url, best, true)); }, 220);
  }).catch(function () { fallbackCurrent('err'); });
})();

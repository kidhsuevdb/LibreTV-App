/* ============================================================
 * home_sheet.js —— 新片首页统一操作层
 *
 * 一张卡只做一件事：打开同一层；能播的给「播放/最新集/续看 + 选集」，
 * 只有短剧给「选集」，只有旧数据的 search 项给「搜片源」。
 * 数据全部来自 feed（eps 已带），打开不请求网络。
 * 兼容 Chromium 74：不用可选链、空值合并、箭头函数。
 * ============================================================ */
(function () {
  'use strict';
  if (window.LVSheet) return;

  var current = null;
  var lastFocus = null;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function normTitle(t) {
    var s = String(t == null ? '' : t).toLowerCase();
    s = s.replace(/\[[^\]]*\]|【[^】]*】|\([^)]*\)|（[^）]*）/g, ' ');
    s = s.replace(/(19|20)\d{2}/g, ' ');
    s = s.replace(/第[0-9一二三四五六七八九十百零]+季/g, ' ');
    s = s.replace(/[\s\p{P}\p{S}]/gu, '');
    return s || String(t == null ? '' : t);
  }
  function fmt(sec) {
    var s = Math.max(0, Math.floor(Number(sec) || 0));
    var h = Math.floor(s / 3600);
    var m = Math.floor((s % 3600) / 60);
    var r = s % 60;
    function p2(n) { return (n < 10 ? '0' : '') + n; }
    return h > 0 ? h + ':' + p2(m) + ':' + p2(r) : m + ':' + p2(r);
  }
  function epsOf(item) {
    if (item && Array.isArray(item.eps) && item.eps.length) return item.eps;
    if (item && item.url) return [item.url];
    return [];
  }
  function metaOf(item) {
    var out = [];
    if (item.source) out.push(item.source);
    if (item.episode) out.push(item.episode);
    else if (item.episodes_count > 1) out.push('共 ' + item.episodes_count + ' 集');
    if (item.rating) out.push('★ ' + item.rating);
    return out.join(' · ');
  }
  function findResume(title) {
    if (!window.LVHist || typeof window.LVHist.resumeGroups !== 'function') return null;
    var n = normTitle(title);
    var gs = window.LVHist.resumeGroups(50);
    for (var i = 0; i < gs.length; i++) {
      if (normTitle(gs[i].title) === n) return gs[i].target || null;
    }
    return null;
  }
  function toast(msg) {
    try { if (typeof window.showToast === 'function') return window.showToast(msg, 'info'); } catch (e) {}
    try { if (typeof window.__lvToast === 'function') return window.__lvToast(msg, 2200); } catch (e2) {}
  }
  function close() {
    var ov = document.getElementById('lvSheetOverlay');
    if (ov && ov.parentNode) ov.parentNode.removeChild(ov);
    document.body.style.overflow = '';
    current = null;
    try { window.__lvSheetOpen = false; } catch (e) {}
    if (lastFocus && document.body.contains(lastFocus)) {
      try {
        if (window.__TV_MODE && window.__tvFocus) window.__tvFocus(lastFocus);
        else lastFocus.focus();
      } catch (e2) {}
    }
  }
  function openShort(item) {
    close();
    try {
      if (window.LVShort && typeof window.LVShort.open === 'function') window.LVShort.open(item.vid, item.sid, item.title);
      else toast('短剧库还没准备好');
    } catch (e) { toast('短剧打开失败'); }
  }
  function searchTitle(item) {
    close();
    try {
      if (typeof window.fillAndSearchWithDouban === 'function') window.fillAndSearchWithDouban(item.title);
      else toast('搜索还没准备好');
    } catch (e) { toast('搜索打开失败'); }
  }
  function play(item, index, position) {
    var eps = epsOf(item);
    if (!eps.length) { toast('这条没有可播地址'); return; }
    var i = Number(index);
    if (!isFinite(i) || i < 0) i = 0;
    if (i > eps.length - 1) i = eps.length - 1;
    if (typeof window.playVideo !== 'function') { toast('播放器还没准备好'); return; }
    var opts = {
      sourceName: item.source || '',
      episodes: eps,
      position: Math.max(0, Number(position) || 0)
    };
    close();
    try {
      window.playVideo(eps[i], item.title, item.sid || item.source_code || '', i, item.cover || '', opts);
    } catch (e) {
      toast('起播失败：' + (e && e.message ? e.message : '未知错误'));
    }
  }
  function open(item) {
    if (!item) return;
    if (item.resume && item.recKey && window.LVHist && typeof window.LVHist.openGroup === 'function') {
      window.LVHist.openGroup(item.recKey);
      return;
    }
    lastFocus = document.activeElement;
    /* 操作层就是“详情”这一段：它一出现就说明点卡已经落到可操作界面 */
    try { if (window.LVFunnel) LVFunnel.detailReady(); } catch (eFN) {}
    var eps = epsOf(item);
    var res = findResume(item.title);
    var latest = Math.max(0, Math.min(Number(item.latest_index) || 0, Math.max(0, eps.length - 1)));
    var isShort = item.action === 'short' || item.type === 'short';
    var isSearch = item.action === 'search';

    var primaryLabel = '播放';
    var primaryIdx = latest;
    var primaryPos = 0;
    if (isShort) primaryLabel = '选集';
    else if (isSearch) primaryLabel = '搜片源';
    else if (res && eps.length) {
      primaryIdx = Math.max(0, Math.min(Number(res.index) || 0, eps.length - 1));
      primaryPos = Math.max(0, Number(res.position) || 0);
      primaryLabel = '继续看 第' + (primaryIdx + 1) + '集' + (primaryPos > 10 ? ' · ' + fmt(primaryPos) : '');
    } else if (eps.length > 1) {
      primaryLabel = '播放最新集 第' + (latest + 1) + '集';
    }

    var cover = item.cover || '';
    var poster = '';
    try {
      poster = window.LVCover && typeof window.LVCover.img === 'function'
        ? window.LVCover.img(cover, item.title)
        : (cover ? '<img src="' + esc(cover) + '" alt="" referrerpolicy="no-referrer" style="width:100%;height:100%;object-fit:cover">' : '');
    } catch (e) { poster = ''; }

    var reasons = (item.reason || []).filter(Boolean).slice(0, 3);
    var reasonsHtml = reasons.length
      ? '<ul style="list-style:none;padding:0;margin:0 0 12px">' + reasons.map(function (r) {
          return '<li style="font-size:12px;color:#bdbdc6;line-height:1.7;padding-left:10px;position:relative"><span style="position:absolute;left:0;top:8px;width:4px;height:4px;border-radius:50%;background:#ff4f9a"></span>' + esc(r) + '</li>';
        }).join('') + '</ul>'
      : '';

    var epHtml = '';
    if (!isShort && !isSearch && eps.length) {
      var btns = '';
      for (var i = 0; i < eps.length; i++) {
        var active = i === primaryIdx;
        btns += '<button type="button" data-idx="' + i + '" tabindex="0" style="min-width:56px;padding:7px 8px;border-radius:8px;border:1px solid ' +
          (active ? '#ff4f9a' : '#2b2b33') + ';background:' + (active ? '#3a1626' : '#1a1a1f') + ';color:' +
          (active ? '#ff9bc4' : '#d8d8de') + ';font-size:12px">第' + (i + 1) + '集</button>';
      }
      epHtml = '<div style="margin:2px 0 14px">' +
        '<div style="font-size:12px;color:#8b8b95;margin:0 0 6px">选集 · 共 ' + eps.length + ' 集</div>' +
        '<div style="display:flex;flex-wrap:wrap;gap:6px;max-height:196px;overflow:auto;padding:1px">' + btns + '</div></div>';
    }

    var secondary = '';
    if (isShort) secondary = '';
    else if (isSearch) secondary = '';
    else secondary = '<button type="button" id="lvSheetSearch" tabindex="0" style="flex:1;padding:10px 12px;border-radius:10px;border:1px solid #2b2b33;background:#17171c;color:#bdbdc6;font-size:13px">搜其他源</button>';

    var html =
      '<div id="lvSheetOverlay" style="position:fixed;top:0;right:0;bottom:0;left:0;background:rgba(0,0,0,.72);z-index:100000;display:flex;align-items:' + (window.__TV_MODE ? 'center' : 'flex-end') + ';justify-content:center">' +
      '<div id="lvSheet" role="dialog" aria-modal="true" style="width:100%;max-width:' + (window.__TV_MODE ? '720px' : '560px') + ';max-height:' + (window.__TV_MODE ? '82vh' : '88vh') + ';overflow:auto;background:#121216;border:1px solid #26262e;border-radius:' + (window.__TV_MODE ? '16px' : '16px 16px 0 0') + ';padding:16px 16px 18px;box-shadow:0 -12px 40px rgba(0,0,0,.5)">' +
      '<div style="display:flex;gap:12px;align-items:flex-start">' +
      '<div style="flex:0 0 92px;width:92px;height:138px;border-radius:8px;overflow:hidden;background:#1a1a1f">' + poster + '</div>' +
      '<div style="flex:1;min-width:0">' +
      '<div style="display:flex;align-items:flex-start;justify-content:space-between;gap:8px">' +
      '<h3 style="margin:0;font-size:17px;line-height:1.3;color:#fff;font-weight:700;overflow:hidden;text-overflow:ellipsis;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical">' + esc(item.title) + '</h3>' +
      '<button type="button" id="lvSheetClose" tabindex="0" style="flex:0 0 auto;background:none;border:0;color:#8b8b95;font-size:22px;line-height:1;padding:0 2px">×</button>' +
      '</div>' +
      '<div style="font-size:12px;color:#9a9aa4;margin:6px 0 10px">' + esc(metaOf(item)) + '</div>' +
      reasonsHtml + '<div id="lvSheetSeasons"></div>' +
      '</div></div>' +
      '<div style="display:flex;gap:8px;margin:2px 0 14px">' +
      '<button type="button" id="lvSheetPlay" tabindex="0" style="flex:2;padding:11px 12px;border-radius:10px;border:0;background:#ff4f9a;color:#fff;font-size:14px;font-weight:700">' + esc(primaryLabel) + '</button>' +
      secondary +
      '</div>' +
      epHtml +
      '<div style="font-size:11px;color:#6f6f78;line-height:1.6">' + (item.matchConfidence === 'low' && item.rating ? '同名条目待确认，播放以源站为准' : '已验可播 · 链接来自源站，失效可换源') + '</div>' +
      '</div></div>';

    if (!document.getElementById('lvSheetStyle')) {
      var st = document.createElement('style');
      st.id = 'lvSheetStyle';
      st.textContent = '#lvSheet img{width:100%;height:100%;object-fit:cover;display:block}#lvSheet button{font-family:inherit}#lvSheet button:focus{outline:2px solid #ff4f9a;outline-offset:2px}';
      document.head.appendChild(st);
    }
    var old = document.getElementById('lvSheetOverlay');
    if (old && old.parentNode) old.parentNode.removeChild(old);
    document.body.insertAdjacentHTML('beforeend', html);
    document.body.style.overflow = 'hidden';
    current = item;
    try { window.__lvSheetOpen = true; } catch (e) {}

    var ov = document.getElementById('lvSheetOverlay');
    if (ov) ov.addEventListener('click', function (ev) {
      if (ev.target === ov) close();
    });
    var closeBtn = document.getElementById('lvSheetClose');
    if (closeBtn) closeBtn.addEventListener('click', close);
    var playBtn = document.getElementById('lvSheetPlay');
    if (playBtn) playBtn.addEventListener('click', function () {
      if (isShort) openShort(item);
      else if (isSearch) searchTitle(item);
      else play(item, primaryIdx, primaryPos);
    });
    var searchBtn = document.getElementById('lvSheetSearch');
    if (searchBtn) searchBtn.addEventListener('click', function () { searchTitle(item); });
    var epWrap = document.getElementById('lvSheet');
    if (epWrap) epWrap.addEventListener('click', function (ev) {
      var b = ev.target;
      while (b && b !== epWrap && !(b.getAttribute && b.getAttribute('data-idx') !== null)) b = b.parentNode;
      if (!b || b === epWrap) return;
      var idx = parseInt(b.getAttribute('data-idx'), 10);
      if (isFinite(idx)) play(item, idx, 0);
    });
    if (window.__TV_MODE && window.__tvFocus) {
      setTimeout(function () {
        try { window.__tvFocus(playBtn); } catch (e) {}
      }, 30);
    }
    if (!isShort && !isSearch) attachSeasons(item);
  }

  function attachSeasons(item) {
    if (!window.LVSeries || typeof window.LVSeries.resolve !== 'function') return;
    if (!item || !item.vod_id) return;
    var atItem = item;
    window.LVSeries.resolve(item.title, {
      source: item.source_code || '', id: item.vod_id, title: item.title
    }).then(function (show) {
      if (!show || !show.seasons || show.seasons.length < 2) return;
      if (current !== atItem) return;
      var box = document.getElementById('lvSheetSeasons');
      if (!box) return;
      var si = window.LVSeries.pickSeasonIndex(show, atItem.title, atItem.source_code || '', atItem.vod_id, 0);
      if (si < 0) si = show.defaultSeason || 0;
      var pills = show.seasons.map(function (x, i) {
        return '<button type="button" role="tab" aria-selected="' + (i === si ? 'true' : 'false') + '" class="lv-dt-season' + (i === si ? ' active' : '') + (x.hasNative ? '' : ' web') + '" data-sheet-si="' + i + '">'
          + esc(x.label + (x.episodes > 0 ? ' ' + x.episodes + '集' : '')) + '</button>';
      }).join('');
      box.innerHTML = '<div class="lv-dt-seasonbar lv-sheet-seasonbar"><span class="lv-dt-seasonlab">选季</span>'
        + '<div class="lv-dt-seasons" role="tablist" aria-label="选择季">' + pills + '</div></div>';
      var btns = box.querySelectorAll('[data-sheet-si]');
      for (var i = 0; i < btns.length; i++) {
        btns[i].onclick = function (ev) {
          try { ev.preventDefault(); ev.stopPropagation(); } catch (e) {}
          var k = parseInt(this.getAttribute('data-sheet-si'), 10);
          close();
          if (window.LVSeries && typeof window.LVSeries.openShow === 'function') window.LVSeries.openShow(show, k);
        };
      }
    }).catch(function () {});
  }

  document.addEventListener('keydown', function (ev) {
    if (!current) return;
    if (ev.key === 'Escape' || ev.key === 'Backspace') {
      ev.preventDefault();
      close();
    }
  });

  window.LVSheet = { open: open, close: close, isOpen: function () { return !!current; } };
  window.__lvSheetClose = close;
})();

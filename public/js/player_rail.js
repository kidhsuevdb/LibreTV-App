/* ============================================================
 * 播放页底部「接着看」推荐区（3.9）
 *
 * 两种形态：
 *   1. 当前剧带季数 → 先把同一主体的所有季列出来，当前季高亮，
 *      其它季点一下直接换到那一季的第 1 集（还能看上一季/下一季）。
 *   2. 没有季数 → 推 4~6 部「同源同分类」的片（按更新时间倒序）。
 *
 * 铁律：这里只做只读展示 + 跳转，不碰 DPlayer、换源、自动连播、下载。
 * 任何一步拿不到数据就整块静默隐藏，绝不影响播放。
 * 兼容 Chromium 74：不写可选链、空值合并与箭头函数（注释里也不能出现这两个符号，
 * ci/prepare.mjs 是正则扫描，会直接判死）。
 * ============================================================ */
(function () {
  'use strict';
  if (window.LVPlayerRail) return;

  var qs = new URLSearchParams(location.search);
  var TITLE = (qs.get('title') || '').trim();
  var SRC_CODE = (qs.get('source_code') || '').trim();
  var SRC_NAME = (qs.get('source') || '').trim();

  var UA = 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36';
  var mounted = false;
  var lastTitle = '';

  function log() {
    try { console.log.apply(console, ['[rail]'].concat([].slice.call(arguments))); } catch (e) {}
  }
  function invokeFn() {
    try { if (window.__TAURI__ && window.__TAURI__.core && window.__TAURI__.core.invoke) return window.__TAURI__.core.invoke; } catch (e) {}
    try { if (window.__TAURI_INTERNALS__ && window.__TAURI_INTERNALS__.invoke) return window.__TAURI_INTERNALS__.invoke; } catch (e) {}
    return null;
  }
  function getJSON(url) {
    var inv = invokeFn();
    if (inv) {
      return inv('make_http_request', {
        options: {
          url: url, method: 'GET',
          headers: { 'User-Agent': UA, Accept: 'application/json' },
          timeout_secs: 12
        }
      }).then(function (r) {
        if (!r || r.status < 200 || r.status >= 300 || !r.body) throw new Error('status ' + (r && r.status));
        return JSON.parse(r.body);
      });
    }
    return Promise.resolve(null);
  }

  /* ---------------- 源解析 ---------------- */
  function baseOf(code) {
    code = String(code || '');
    try {
      if (code.indexOf('custom_') === 0) {
        var c = (typeof getCustomApiInfo === 'function') ? getCustomApiInfo(code.replace('custom_', '')) : null;
        return c && c.url ? String(c.url) : '';
      }
      var s = (window.API_SITES || {})[code];
      return s && s.api ? String(s.api) : '';
    } catch (e) { return ''; }
  }
  function nameOf(code) {
    try {
      if (String(code).indexOf('custom_') === 0) {
        var c = (typeof getCustomApiInfo === 'function') ? getCustomApiInfo(String(code).replace('custom_', '')) : null;
        return c ? String(c.name || '') : '';
      }
      var s = (window.API_SITES || {})[code];
      return s ? String(s.name || '') : '';
    } catch (e) { return ''; }
  }

  /* ---------------- 选集地址 ---------------- */
  /** vod_play_url: 第1集$http://a.m3u8#第2集$http://b.m3u8（多线路用 $$$ 分隔） */
  function firstEpisodeUrl(item) {
    var raw = item && item.vod_play_url;
    if (!raw) return '';
    var groups = String(raw).split('$$$');
    for (var g = 0; g < groups.length; g++) {
      var eps = groups[g].split('#');
      for (var i = 0; i < eps.length; i++) {
        var seg = eps[i];
        var p = seg.indexOf('$');
        var url = p >= 0 ? seg.slice(p + 1) : seg;
        if (/^https?:\/\//i.test(url)) return url;
      }
    }
    return '';
  }

  /* ---------------- 取数 ---------------- */
  function searchSource(base, word) {
    var u = base.replace(/\/+$/, '') + '/api.php/provide/vod/?ac=videolist&wd=' + encodeURIComponent(word);
    return getJSON(u).then(function (j) { return (j && j.list) || []; }).catch(function () { return []; });
  }
  function detailById(base, id) {
    var u = base.replace(/\/+$/, '') + '/api.php/provide/vod/?ac=videolist&ids=' + encodeURIComponent(id);
    return getJSON(u).then(function (j) { return (j && j.list && j.list[0]) || null; }).catch(function () { return null; });
  }
  function byType(base, typeId) {
    var u = base.replace(/\/+$/, '') + '/api.php/provide/vod/?ac=videolist&t=' + encodeURIComponent(typeId) + '&pg=1';
    return getJSON(u).then(function (j) { return (j && j.list) || []; }).catch(function () { return []; });
  }

  /* ---------------- 渲染 ---------------- */
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function ensureHost() {
    var host = document.getElementById('lvRail');
    if (host) return host;
    var main = document.querySelector('main');
    if (!main) return null;
    host = document.createElement('section');
    host.id = 'lvRail';
    host.className = 'player-container lv-rail';
    host.style.cssText = 'margin-top:18px;display:none';
    main.appendChild(host);
    return host;
  }

  function cardHtml(item, label) {
    var pic = String(item.vod_pic || item.cover || '');
    var name = String(item.vod_name || item.t || '');
    var img = /^https?:\/\//i.test(pic)
      ? '<img src="' + esc(pic) + '" alt="" loading="lazy" style="width:100%;height:100%;object-fit:cover">'
      : '<div style="display:flex;align-items:center;justify-content:center;height:100%;color:#3f4757;font-size:22px">▶</div>';
    return '<div class="lv-rail-card" tabindex="0" data-name="' + esc(name) + '" data-label="' + esc(label || '') + '" '
      + 'style="flex:0 0 auto;width:104px;cursor:pointer">'
      + '<div style="position:relative;width:104px;height:150px;border-radius:8px;overflow:hidden;background:#151a24;border:1px solid #262d3a">'
      + img
      + (label ? '<span style="position:absolute;left:0;right:0;bottom:0;background:rgba(0,0,0,.62);font-size:11px;line-height:16px;padding:1px 4px;color:#e2e8f0;text-align:center">' + esc(label) + '</span>' : '')
      + '</div>'
      + '<div style="margin-top:4px;font-size:12px;line-height:16px;color:#cbd5e1;max-height:32px;overflow:hidden">' + esc(name) + '</div>'
      + '</div>';
  }

  function paint(host, heading, cards, note) {
    if (!cards.length) { host.style.display = 'none'; return; }
    host.innerHTML = '<div style="display:flex;align-items:baseline;justify-content:space-between;margin-bottom:8px">'
      + '<h3 style="font-size:15px;font-weight:600;color:#e2e8f0">' + esc(heading) + '</h3>'
      + '<span style="font-size:12px;color:#8892a6">' + esc(note || '') + '</span></div>'
      + '<div class="lv-rail-row" style="display:flex;gap:10px;overflow-x:auto;padding-bottom:6px">' + cards.join('') + '</div>';
    host.style.display = 'block';
  }

  /* ---------------- 跳转 ---------------- */
  function playItem(item, code) {
    var url = firstEpisodeUrl(item);
    if (!url) { log('该条没有可播地址', item && item.vod_name); return; }
    var title = String(item.vod_name || '');
    var name = nameOf(code) || SRC_NAME;
    var q = new URLSearchParams();
    q.set('url', url);
    q.set('title', title);
    q.set('index', '0');
    q.set('auto', '1');
    if (name) q.set('source', name);
    if (code) q.set('source_code', code);
    var pic = String(item.vod_pic || '');
    if (/^https?:\/\//i.test(pic)) q.set('pic', pic);
    location.href = 'player.html?' + q.toString();
  }

  /** 先拿详情（要它的播放地址），拿不到就退回搜索结果里的原始字段 */
  function playById(code, base, id, fallbackItem) {
    return detailById(base, id).then(function (full) {
      var item = full || fallbackItem;
      if (item && firstEpisodeUrl(item)) { playItem(item, code); return; }
      if (fallbackItem && firstEpisodeUrl(fallbackItem)) { playItem(fallbackItem, code); return; }
      log('详情里没有播放地址，放弃跳转');
    }).catch(function () {});
  }

  /* ---------------- 主流程 ---------------- */
  function build() {
    var title = TITLE;
    try {
      var el = document.getElementById('videoTitle');
      if (el && el.textContent.trim()) title = el.textContent.trim();
    } catch (e) {}
    if (!title || title === lastTitle) return;
    lastTitle = title;

    var host = ensureHost();
    if (!host) return;
    host.style.display = 'none';
    host.innerHTML = '';

    var R = window.LVSearchRank;
    if (!R) return;
    var parsed = R.parseSeason(title);
    var baseTitle = R.stripSeasonLabel(title) || title;
    var curSeason = parsed.season || 0;

    var code = SRC_CODE;
    var base = baseOf(code);
    if (!base) return;

    // 1) 先查同主体有哪些季（一次搜索，最便宜）
    searchSource(base, baseTitle).then(function (list) {
      var ranked = R.rank(baseTitle, list, []);
      var show = null;
      if (ranked && ranked.shows && ranked.shows.length) {
        // 取和当前剧同主体的那一条
        for (var i = 0; i < ranked.shows.length; i++) {
          if (R.norm(ranked.shows[i].title) === R.norm(baseTitle)) { show = ranked.shows[i]; break; }
        }
        if (!show && ranked.shows[0]) show = ranked.shows[0];
      }
      var seasons = (show && show.seasons) || [];
      if (seasons.length > 1) {
        var cards = seasons.map(function (s) {
          var label = s.label || '第1季';
          var isCur = (s.season === curSeason) || (curSeason === 0 && s.season === 1);
          return {
            html: cardHtml(s.best || {}, isCur ? '当前 · ' + label : label),
            season: s,
            cur: isCur
          };
        });
        // 排除当前季（当前季不用再点进去）
        var others = cards.filter(function (c) { return !c.cur; });
        if (others.length) {
          paint(host, '这部剧还有 ' + others.length + ' 季', cards.map(function (c) { return c.html; }), '点一下接着看');
          bind(host, cards);
          mounted = true;
          return;
        }
      }
      // 当前这部在源里的条目：播放页 URL 里没有 vod_id，只能按标题回查
      var curItem = null;
      for (var ci = 0; ci < list.length; ci++) {
        if (R.norm(list[ci].vod_name) === R.norm(title)) { curItem = list[ci]; break; }
      }
      if (!curItem) {
        for (var si = 0; si < seasons.length; si++) {
          if ((seasons[si].season || 1) === (curSeason || 1)) { curItem = seasons[si].best; break; }
        }
      }
      // 2) 没有季 → 推同源同分类的最新几部
      if (!curItem || !curItem.vod_id) return;
      return detailById(base, String(curItem.vod_id)).then(function (full) {
        var typeId = full && full.type_id;
        if (!typeId) return;
        return byType(base, typeId).then(function (rows) {
          var seen = {};
          seen[R.norm(title)] = 1;
          if (show) seen[R.norm(show.title)] = 1;
          var picks = [];
          for (var i = 0; i < rows.length && picks.length < 6; i++) {
            var it = rows[i];
            var nm = String(it.vod_name || '');
            if (!nm) continue;
            var p = R.parseSeason(nm);
            if (!p.base || seen[p.base]) continue;
            seen[p.base] = 1;
            picks.push(it);
          }
          if (!picks.length) return;
          var cached = picks.slice();
          paint(host, '看过这部的人也在看', cached.map(function (it) { return cardHtml(it, ''); }), '同分类 · 最新');
          var nodes = host.querySelectorAll('.lv-rail-card');
          for (var k = 0; k < nodes.length; k++) {
            (function (node, item) {
              node.addEventListener('click', function () {
                playById(code, base, String(item.vod_id || ''), item);
              });
            })(nodes[k], cached[k]);
          }
          mounted = true;
        });
      });
    }).catch(function (e) { log('构建失败', e && e.message); });
  }

  function bind(host, cards) {
    var nodes = host.querySelectorAll('.lv-rail-card');
    for (var i = 0; i < nodes.length; i++) {
      (function (node, idx) {
        if (!cards[idx] || cards[idx].cur) {
          node.style.opacity = '0.55';
          node.style.cursor = 'default';
          return;
        }
        node.addEventListener('click', function () {
          var s = cards[idx].season;
          var best = s.best || {};
          var code = String(best.source_code || SRC_CODE);
          var base = baseOf(code);
          if (!base) return;
          playById(code, base, String(best.vod_id || ''), best);
        });
      })(nodes[i], i);
    }
  }

  function start() {
    if (mounted) return;
    build();
    // 标题是异步填进来的：变了就重建一次
    try {
      var el = document.getElementById('videoTitle');
      if (el && window.MutationObserver) {
        var mo = new MutationObserver(function () { build(); });
        mo.observe(el, { childList: true, characterData: true, subtree: true });
      }
    } catch (e) {}
  }

  window.LVPlayerRail = { refresh: function () { lastTitle = ''; mounted = false; start(); } };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }
  setTimeout(start, 1200);
})();

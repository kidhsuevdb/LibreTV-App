/* ============================================================
 * cover.js —— 封面解析层（全站唯一入口）
 *
 * 1) 归一化：对象 {normal/large/cover/url/pic}、`&amp;` 双重转义、
 *    `//` 协议相对、豆瓣 http → https
 * 2) 选路：豆瓣图床防盗链（无 Referer 418 / 外部 Referer 403），
 *    只能走原生 fetch_image 带 Referer 转 dataURL；已知坏域名直接占位
 * 3) 兜底：任何失败都退到同一款 2:3 占位，不再出现碎图图标
 *
 * 兼容 Chromium 74（不用可选链、空值合并）
 * ============================================================ */
(function () {
  'use strict';
  if (window.LVCover) return;

  /* 已知在国内网络不可达 / 无意义的图床：直接占位，不发请求 */
  var BLOCK = {
    'encrypted-tbn0.gstatic.com': 1,
    'encrypted-tbn1.gstatic.com': 1,
    'encrypted-tbn2.gstatic.com': 1,
    'encrypted-tbn3.gstatic.com': 1,
    'tbn0.gstatic.com': 1,
    'tbn1.gstatic.com': 1,
    'tbn2.gstatic.com': 1,
    'tbn3.gstatic.com': 1,
    'www.gstatic.com': 1,
    'ssl.gstatic.com': 1,
    'lh3.googleusercontent.com': 1
  };

  var PH_SVG =
    '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="450" viewBox="0 0 300 450">' +
    '<rect width="300" height="450" fill="#151517"/>' +
    '<circle cx="150" cy="198" r="30" fill="none" stroke="#3a3a42" stroke-width="3"/>' +
    '<path d="M141 184l22 14-22 14z" fill="#3a3a42"/>' +
    '<rect x="96" y="252" width="108" height="8" rx="4" fill="#242429"/>' +
    '<rect x="120" y="272" width="60" height="6" rx="3" fill="#1e1e22"/>' +
    '</svg>';
  var PH = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(PH_SVG);

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function unamp(s) {
    return String(s).replace(/&amp;/gi, '&').replace(/&#0*38;/gi, '&');
  }
  function hostOf(u) {
    var m = /^https?:\/\/([^\/?#]+)/i.exec(String(u || ''));
    return m ? m[1].toLowerCase() : '';
  }
  function isDouban(u) {
    return /(^|\.)doubanio\.com(:|$)/.test(hostOf(u)) || /(^|\.)douban\.com(:|$)/.test(hostOf(u));
  }
  function isBlocked(u) {
    return !!BLOCK[hostOf(u)];
  }

  function normalize(raw) {
    var v = raw;
    if (v && typeof v === 'object') {
      v = v.normal || v.large || v.cover || v.url || v.pic || v.small || v.medium || '';
    }
    var s = String(v == null ? '' : v).trim();
    if (!s) return '';
    s = unamp(s);
    if (s.indexOf('//') === 0) s = 'https:' + s;
    if (!/^https?:\/\//i.test(s)) return '';
    if (isDouban(s) && /^http:\/\//i.test(s)) s = 'https://' + s.slice(7);
    if (isBlocked(s)) return '';
    return s;
  }

  function invokeFn() {
    try {
      return (window.__TAURI__ && window.__TAURI__.core && window.__TAURI__.core.invoke) || null;
    } catch (e) {
      return null;
    }
  }

  /* ---------------- 豆瓣图转码队列 ---------------- */
  var cache = {};
  var pending = {};
  var queue = [];
  var running = 0;
  var MAX = 4;

  function revealPlaceholder(img) {
    var box = img && img.parentNode;
    if (!box || !box.querySelector) return;
    var ph =
      box.querySelector('.lvf-ph') ||
      box.querySelector('.lv-ph') ||
      box.querySelector('.lv-poster-ph-icon');
    if (ph && ph.style) ph.style.display = 'flex';
  }

  function fail(img) {
    if (!img) return;
    img.__lvDone = true;
    try {
      img.onerror = null;
    } catch (e) {}
    if (img.style) img.style.display = 'none';
    revealPlaceholder(img);
  }

  function apply(img, url) {
    if (!img || !cache[url]) return;
    if (typeof img.isConnected !== 'undefined' && !img.isConnected) return;
    img.__lvDone = true;
    if (img.style) img.style.display = '';
    img.setAttribute('src', cache[url]);
  }

  function pump() {
    var inv = invokeFn();
    if (!inv) return;
    while (running < MAX && queue.length) {
      var job = queue.shift();
      var url = job.url;
      running++;
      (function (url) {
        inv('fetch_image', { url: url, referer: 'https://movie.douban.com/' }).then(
          function (res) {
            if (res && res.data_b64) {
              cache[url] = 'data:' + (res.content_type || 'image/jpeg') + ';base64,' + res.data_b64;
              var wait = pending[url] || [];
              for (var i = 0; i < wait.length; i++) apply(wait[i], url);
            } else {
              var w2 = pending[url] || [];
              for (var j = 0; j < w2.length; j++) fail(w2[j]);
            }
            delete pending[url];
            running--;
            pump();
          },
          function () {
            var w3 = pending[url] || [];
            for (var k = 0; k < w3.length; k++) fail(w3[k]);
            delete pending[url];
            running--;
            pump();
          }
        );
      })(url);
    }
  }

  function enqueue(img, url) {
    if (!img || !url) return;
    if (cache[url]) {
      apply(img, url);
      return;
    }
    if (!pending[url]) pending[url] = [];
    pending[url].push(img);
    queue.push({ url: url });
    pump();
  }

  /* ---------------- DOM 扫描 ---------------- */
  function consider(img) {
    if (!img || img.__lvQueued || img.__lvDone) return;
    var dc = img.getAttribute('data-cover') || '';
    var src = img.getAttribute('src') || '';
    var url = normalize(dc || src);
    if (!url) return;

    if (isBlocked(url)) {
      fail(img);
      return;
    }
    if (isDouban(url)) {
      img.__lvQueued = url;
      img.setAttribute('data-cover', url);
      if (img.getAttribute('src') !== PH) img.setAttribute('src', PH);
      if (!invokeFn()) return; // 网页版无原生取图：保持占位，不发起必 418 的请求
      enqueue(img, url);
      return;
    }
    img.__lvQueued = url;
    img.onerror = function () {
      fail(img);
    };
  }

  function scan(root) {
    if (!root) return;
    var imgs = [];
    if (root.tagName === 'IMG') imgs = [root];
    else if (root.querySelectorAll) {
      var nl = root.querySelectorAll('img');
      for (var i = 0; i < nl.length; i++) imgs.push(nl[i]);
    }
    for (var k = 0; k < imgs.length; k++) consider(imgs[k]);
  }

  /* ---------------- 记住「片名 → 封面」，给续看用 ---------------- */
  var K_INDEX = 'lvCoverIndex';

  function readIndex() {
    try {
      return JSON.parse(localStorage.getItem(K_INDEX) || '{}') || {};
    } catch (e) {
      return {};
    }
  }
  function keyOf(title) {
    return String(title || '')
      .replace(/[\s\p{P}\p{S}]/gu, '')
      .toLowerCase();
  }
  function remember(title, raw) {
    var url = normalize(raw);
    var key = keyOf(title);
    if (!url || !key) return;
    try {
      var idx = readIndex();
      idx[key] = url;
      var keys = Object.keys(idx);
      if (keys.length > 300) delete idx[keys[0]];
      localStorage.setItem(K_INDEX, JSON.stringify(idx));
    } catch (e) {}
  }
  /* 同一条片可能有多个写法：带 [电影解说]、年份、季数、国语 之类的后缀。
     精确匹配不到就逐个变体再试，别让一张海报因为一个方括号丢了。 */
  function variants(title) {
    var base = String(title || '');
    if (!base) return [];
    var out = [base];
    out.push(base.replace(/\[[^\]]*\]/g, ' '));
    out.push(base.replace(/[（(][^）)]*[）)]/g, ' '));
    out.push(base.replace(/(19|20)\d{2}/g, ' '));
    out.push(base.replace(/第[一二三四五六七八九十\d]+季/g, ' '));
    out.push(
      base.replace(/\[[^\]]*\]/g, ' ').replace(/[（(][^）)]*[）)]/g, ' ').replace(/(19|20)\d{2}/g, ' ').replace(/第[一二三四五六七八九十\d]+季/g, ' ')
    );
    out.push(
      base.replace(/(国语|粤语|英语|中字|中文字幕|高清|蓝光|HD|4K|完整版|未删减|合集|全集|全\d+集|更新至\d+集|电影解说|解说)/g, ' ')
    );
    return out;
  }

  function coverForTitle(title) {
    if (!title) return '';
    var idx = readIndex();
    var list = variants(title);
    for (var i = 0; i < list.length; i++) {
      var k = keyOf(list[i]);
      if (!k) continue;
      var hit = normalize(idx[k] || '');
      if (hit) return hit;
    }
    /* 仍然没有：退一步做前缀/包含匹配，取最短的候选（最能代表母片） */
    var key = keyOf(title);
    if (!key) return '';
    var bestKey = '';
    var keys = Object.keys(idx);
    for (var j = 0; j < keys.length; j++) {
      var k2 = keys[j];
      if (k2.length < 2) continue;
      if (k2 === key || key.indexOf(k2) >= 0 || k2.indexOf(key) >= 0) {
        if (!bestKey || k2.length < bestKey.length) bestKey = k2;
      }
    }
    return bestKey ? normalize(idx[bestKey]) : '';
  }

  /* ---------------- 老记录回填（一次性，失败不重试） ---------------- */
  var bfPending = {};
  function pickSuggest(items, title) {
    var key = keyOf(title);
    var loose = '';
    for (var i = 0; i < (items || []).length; i++) {
      var it = items[i];
      if (!it || !it.img) continue;
      var k = keyOf(it.title);
      if (!k) continue;
      if (k === key) return it.img;
      if (!loose && (k.indexOf(key) === 0 || key.indexOf(k) === 0)) loose = it.img;
    }
    return loose;
  }

  function backfill(title, cb) {
    var key = keyOf(title);
    var done = cb || function () {};
    if (!key) {
      done('');
      return;
    }
    var hit = coverForTitle(title);
    if (hit) {
      done(hit);
      return;
    }
    if (bfPending[key]) {
      bfPending[key].push(done);
      return;
    }
    bfPending[key] = [done];
    var finish = function (url) {
      var list = bfPending[key] || [];
      delete bfPending[key];
      if (url) remember(title, url);
      for (var i = 0; i < list.length; i++) {
        try {
          list[i](url);
        } catch (e) {}
      }
    };
    var S = window.LVSearchRank;
    if (!S || typeof S.suggest !== 'function') {
      finish('');
      return;
    }
    var timer = setTimeout(function () {
      finish('');
    }, 3200);
    var p;
    try {
      p = S.suggest(title);
    } catch (e) {
      p = null;
    }
    if (!p || typeof p.then !== 'function') {
      clearTimeout(timer);
      finish('');
      return;
    }
    p.then(
      function (items) {
        clearTimeout(timer);
        finish(pickSuggest(items, title));
      },
      function () {
        clearTimeout(timer);
        finish('');
      }
    );
  }

  /* 把补到的封面写回观看历史，下次进「历史」页也有图 */
  function saveHistoryCover(title, cover) {
    var url = normalize(cover);
    if (!url) return;
    try {
      var hist = JSON.parse(localStorage.getItem('viewingHistory') || '[]');
      if (!Array.isArray(hist)) return;
      var changed = false;
      for (var i = 0; i < hist.length; i++) {
        if (hist[i] && hist[i].title === title && !hist[i].cover) {
          hist[i].cover = url;
          changed = true;
        }
      }
      if (changed) localStorage.setItem('viewingHistory', JSON.stringify(hist));
    } catch (e) {}
  }

  /* ---------------- 给渲染器用的 img 片段 ---------------- */
  function imgTag(raw, title) {
    var url = normalize(raw);
    if (!url) return '';
    var alt = esc(title || '');
    if (isDouban(url)) {
      return (
        '<img src="' + PH + '" data-cover="' + esc(url) + '" alt="' + alt +
        '" loading="lazy" onerror="LVCover.fail(this)">'
      );
    }
    if (isBlocked(url)) {
      return '<img src="' + PH + '" alt="' + alt + '" loading="lazy">';
    }
    return (
      '<img src="' + esc(url) + '" alt="' + alt +
      '" loading="lazy" referrerpolicy="no-referrer" onerror="LVCover.fail(this)">'
    );
  }

  function boot() {
    scan(document.body || document);
    var MO = window.MutationObserver;
    if (!MO || !document.body) return;
    try {
      new MO(function (muts) {
        for (var i = 0; i < muts.length; i++) {
          var m = muts[i];
          if (m.type === 'attributes' && m.target && m.target.tagName === 'IMG') {
            if (!m.target.__lvQueued && !m.target.__lvDone) consider(m.target);
          } else if (m.addedNodes) {
            for (var j = 0; j < m.addedNodes.length; j++) scan(m.addedNodes[j]);
          }
        }
      }).observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['src']
      });
    } catch (e) {}
  }

  window.LVCover = {
    normalize: normalize,
    host: hostOf,
    isDouban: isDouban,
    isBlocked: isBlocked,
    img: imgTag,
    fail: fail,
    hydrate: scan,
    remember: remember,
    rememberCover: function (title, cover) { remember(title, cover); },
    coverForTitle: coverForTitle,
    variants: variants,
    backfill: backfill,
    saveHistoryCover: saveHistoryCover,
    placeholder: PH
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();

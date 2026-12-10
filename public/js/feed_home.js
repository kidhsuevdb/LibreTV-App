/* ============================================================
 * feed_home.js —— 首页「今日推荐」：信号流版
 * 数据：remote/feed.json（每天 08:00 由 scripts/feed.mjs 生成）
 * 设计：maintenance/60-首页与筛选错位-规格.md
 * 原则：
 *   - 每段必须有 why（由头），没有由头不渲染
 *   - 首页不出现 类型/地区/年份/排序，这些归筛选
 *   - 拉不到 feed.json 就整页回落到旧首页，不留空白
 * 兼容：Chromium 74（不用可选链、空值合并）
 * ============================================================ */
(function () {
  'use strict';

  var OWNER = 'kidhsuevdb', REPO = 'LibreTV-App', BRANCH = 'main';
  var RAW = 'https://raw.githubusercontent.com/' + OWNER + '/' + REPO + '/' + BRANCH + '/remote/';
  /* 不用 jsdelivr：它对 @main 最长 12 小时缓存，会稳定拿到昨天的 feed */
  /* 第一个是相对路径：本地预览时把 feed.json 放到 public/remote/ 就能跑；
     App 里会 404，立刻走远程，不影响启动 */
  var MIRRORS = ['./remote/', RAW, 'https://ghfast.top/' + RAW, 'https://gh-proxy.com/' + RAW];
  var K_OFF = 'lvFeedHome';
  var K_CACHE = 'lvFeedCache';

  var LF = (window.LV_FEED_HOME = {
    enabled: lsGet(K_OFF) !== '0',
    data: null,
    items: []
  });

  /* 详情页用：按片名从 feed 缓存里取「值不值得看」。
     关掉信号流也保留，因为它只读缓存、不参与首页渲染。 */
  window.lvVerdict = function (title) {
    try {
      var c = JSON.parse(lsGet(K_CACHE) || 'null');
      if (!c || !c.sections) return '';
      var n = String(title || '').replace(/[\s\p{P}\p{S}]/gu, '').toLowerCase();
      if (!n) return '';
      var hit = null;
      for (var i = 0; i < c.sections.length && !hit; i++) {
        var items = c.sections[i].items || [];
        for (var j = 0; j < items.length; j++) {
          var t = String(items[j].title || '').replace(/[\s\p{P}\p{S}]/gu, '').toLowerCase();
          if (t && (t === n || n.indexOf(t) >= 0 || t.indexOf(n) >= 0)) {
            hit = items[j];
            break;
          }
        }
      }
      if (!hit || !hit.reason || !hit.reason.length) return '';
      var lis = hit.reason
        .slice(0, 3)
        .map(function (r) {
          return '<li style="font-size:12px;color:#c2c2c2;line-height:1.7">· ' + esc(r) + '</li>';
        })
        .join('');
      return (
        '<div style="background:#121216;border:1px solid #232329;border-radius:12px;padding:10px 12px;margin-bottom:12px">' +
        '<div style="font-size:12px;color:#ff4f9a;font-weight:600;margin-bottom:4px">值不值得看</div>' +
        '<ul style="list-style:none;padding:0;margin:0">' + lis + '</ul>' +
        '</div>'
      );
    } catch (e) {
      return '';
    }
  };

  if (!LF.enabled) return;

  /* ---------------- 小工具 ---------------- */
  function lsGet(k) {
    try {
      return localStorage.getItem(k);
    } catch (e) {
      return null;
    }
  }
  function lsSet(k, v) {
    try {
      localStorage.setItem(k, v);
    } catch (e) {}
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function weekOf(dateStr) {
    var d = new Date(String(dateStr || '').replace(/-/g, '/'));
    if (isNaN(d.getTime())) return '';
    return '周' + '日一二三四五六'.charAt(d.getDay());
  }
  function shortDate(dateStr) {
    var s = String(dateStr || '');
    if (!s) return '';
    return s.slice(5, 10) + ' ' + weekOf(s);
  }
  function isPlayable(it) {
    return it && it.playable !== false;
  }

  /* ---------------- 样式（内联，不动 tailwind 构建） ---------------- */
  function injectStyle() {
    if (document.getElementById('lvf-style')) return;
    var css = [
      '.lvf-wrap{color:#e9e9e9;padding:4px 0 12px;width:100%;max-width:100%;overflow-x:hidden;box-sizing:border-box}',
      '.lvf-wrap *{box-sizing:border-box}',
      'html,body{overflow-x:hidden;max-width:100%}',
      '.lvf-top{display:flex;align-items:baseline;gap:8px;padding:10px 2px 2px}',
      '.lvf-date{font-size:13px;color:#cfcfcf;font-weight:600}',
      '.lvf-tagline{font-size:11px;color:#6f6f6f}',
      '.lvf-sec{margin:18px 0 2px;min-width:0}',
      '.lvf-hd{display:flex;align-items:baseline;padding:0 2px 8px;gap:8px}',
      '.lvf-hd h2{font-size:17px;font-weight:700;margin:0;color:#fff;flex:0 0 auto}',
      '.lvf-why{font-size:11px;color:#7b7b7b;flex:1 1 auto;text-align:right;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.lvf-rail{display:flex;gap:10px;max-width:100%;overflow-x:auto;-webkit-overflow-scrolling:touch;padding:0 2px 8px;scrollbar-width:none}',
      '.lvf-rail::-webkit-scrollbar{display:none}',
      '.lvf-card{flex:0 0 144px;width:144px;min-width:0;max-width:100%;outline:none}',
      '.lvf-card:focus{outline:2px solid #ff4f9a;border-radius:10px}',
      '.lvf-poster{position:relative;width:100%;padding-top:150%;border-radius:8px;overflow:hidden;background:#151515}',
      '.lvf-poster img{position:absolute;left:0;top:0;width:100%;height:100%;object-fit:cover;display:block;z-index:1}',
      '.lvf-ph{position:absolute;inset:0;z-index:0;display:flex;align-items:center;justify-content:center;font-size:26px;font-weight:700;color:#3a3a42;background:linear-gradient(135deg,#1b1b1b,#262626)}',
      '.lvf-badge{position:absolute;left:6px;bottom:6px;z-index:2;background:rgba(0,0,0,.66);border-radius:4px;font-size:11px;line-height:16px;padding:0 5px;color:#ffd43b}',
      '.lvf-flag{position:absolute;right:6px;top:6px;z-index:2;background:rgba(0,0,0,.72);border:1px solid #4a4a52;border-radius:4px;font-size:11px;line-height:16px;padding:0 5px;color:#e8e8e8}',
      '.lvf-name{font-size:12.5px;margin-top:6px;color:#ececec;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.lvf-r1{font-size:11px;color:#8b8b8b;margin-top:2px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.lvf-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;padding:0 2px}',
      '.lvf-grid .lvf-card{flex:none;width:auto}',
      '.lvf-hero{display:flex;gap:12px;max-width:100%;background:#121216;border:1px solid #232329;border-radius:14px;padding:12px}',
      '.lvf-hero-p{flex:0 0 104px;width:104px}',
      '.lvf-hero-b{flex:1 1 auto;min-width:0;display:flex;flex-direction:column}',
      '.lvf-hero-title{font-size:17px;font-weight:700;color:#fff;margin:0 0 4px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.lvf-hero-meta{font-size:11px;color:#9a9a9a;margin-bottom:8px}',
      '.lvf-reasons{list-style:none;padding:0;margin:0 0 10px}',
      '.lvf-reasons li{font-size:12px;color:#c2c2c2;line-height:1.65;padding-left:10px;position:relative}',
      '.lvf-reasons li:before{content:"";position:absolute;left:0;top:8px;width:4px;height:4px;border-radius:50%;background:#ff4f9a}',
      '.lvf-cta{align-self:flex-start;margin-top:auto;background:#ff4f9a;color:#fff;font-size:12.5px;font-weight:600;padding:7px 16px;border-radius:999px}',
      '.lvf-cta.off{background:#2a2a30;color:#cfcfcf}',
      '.lvf-empty{padding:10px 2px;color:#666;font-size:12px}',
      '.lvf-tv .lvf-card{flex:0 0 190px;width:190px}',
      '.lvf-tv .lvf-grid{grid-template-columns:repeat(6,1fr)}',
      '.lvf-tv .lvf-hero-p{flex:0 0 150px;width:150px}',
      '.lvf-tv .lvf-hd h2{font-size:20px}'
    ].join('');
    var st = document.createElement('style');
    st.id = 'lvf-style';
    st.textContent = css;
    document.head.appendChild(st);
  }

  /* ---------------- 卡片 ---------------- */
  function badgeOf(it) {
    if (it.badge && it.badge.text) return esc(it.badge.text);
    if (it.rate) return '★ ' + esc(it.rate);
    return '';
  }
  function posterHTML(it) {
    var C = window.LVCover;
    var cover = C ? C.normalize(it.cover) : it.cover;
    if (C) C.remember(it.title, cover);
    var img = C
      ? C.img(cover, it.title)
      : cover
        ? '<img loading="lazy" referrerpolicy="no-referrer" src="' + esc(cover) + '" alt="">'
        : '';
    /* 占位常驻在底层：图加载成功会盖住它，失败/无图时露出片名首字 */
    var ph = '<span class="lvf-ph">' + esc(String(it.title || '?').trim().charAt(0) || '?') + '</span>';
    var badge = badgeOf(it);
    return (
      '<div class="lvf-poster">' +
      ph +
      img +
      (badge ? '<span class="lvf-badge">' + badge + '</span>' : '') +
      (!isPlayable(it) ? '<span class="lvf-flag">未上架</span>' : '') +
      '</div>'
    );
  }

  function cardHTML(it, i) {
    return (
      '<article class="lvf-card cursor-pointer" tabindex="0" data-i="' + i + '" onclick="__lvfOpen(' + i + ')">' +
      posterHTML(it) +
      '<div class="lvf-name">' + esc(it.title) + '</div>' +
      (it.reason && it.reason[0] ? '<div class="lvf-r1">' + esc(it.reason[0]) + '</div>' : '') +
      '</article>'
    );
  }

  function heroHTML(it, i) {
    var meta = [];
    if (it.rate) meta.push('豆瓣 ' + esc(it.rate));
    if (it.episode) meta.push(esc(it.episode));
    if (it.source) meta.push(esc(it.source));
    var reasons = (it.reason || [])
      .map(function (r) {
        return '<li>' + esc(r) + '</li>';
      })
      .join('');
    return (
      '<div class="lvf-hero cursor-pointer" tabindex="0" onclick="__lvfOpen(' + i + ')">' +
      '<div class="lvf-hero-p">' + posterHTML(it) + '</div>' +
      '<div class="lvf-hero-b">' +
      '<h3 class="lvf-hero-title">' + esc(it.title) + '</h3>' +
      (meta.length ? '<div class="lvf-hero-meta">' + meta.join(' · ') + '</div>' : '') +
      (reasons ? '<ul class="lvf-reasons">' + reasons + '</ul>' : '') +
      '<span class="lvf-cta' + (isPlayable(it) ? '' : ' off') + '">' + (isPlayable(it) ? '今晚就看' : '去找这部') + '</span>' +
      '</div>' +
      '</div>'
    );
  }

  /* ---------------- 段落 ---------------- */
  function sectionHead(sec) {
    /* 没有由头的段不渲染（规格 §3.2） */
    if (!sec.why) return null;
    return (
      '<div class="lvf-hd"><h2>' + esc(sec.title) + '</h2><span class="lvf-why">' + esc(sec.why) + '</span></div>'
    );
  }

  function buildSection(sec, base) {
    var head = sectionHead(sec);
    if (!head) return '';
    var items = sec.items || [];
    if (!items.length) return '';

    var body;
    if (sec.kind === 'pick') {
      body = heroHTML(items[0], base);
    } else {
      body =
        '<div class="lvf-rail">' +
        items
          .map(function (it, k) {
            return cardHTML(it, base + k);
          })
          .join('') +
        '</div>';
    }
    return '<section class="lvf-sec lvf-sec-' + esc(sec.id) + '">' + head + body + '</section>';
  }

  /* 续看：只读本地历史，不进 feed.json（规格 §3.1 注） */
  function resumeSection() {
    try {
      var h = JSON.parse(lsGet('viewingHistory') || '[]');
      if (!Array.isArray(h) || !h.length) return null;
      var items = [];
      for (var i = 0; i < h.length && items.length < 6; i++) {
        var it = h[i];
        if (!it || !it.title) continue;
        var mins = it.playbackPosition > 10 ? Math.round(it.playbackPosition / 60) : 0;
        var ep = typeof it.episodeIndex === 'number' && it.episodes && it.episodes.length > 1 ? '第' + (it.episodeIndex + 1) + '集' : '';
        var r = [mins ? '看到 ' + mins + ' 分钟' : '上次看到一半'];
        if (ep) r.push(ep);
        items.push({
          title: it.title,
          cover: it.cover || it.vod_pic || (window.LVCover ? window.LVCover.coverForTitle(it.title) : ''),
          rate: '',
          playable: true,
          reason: r,
          resume: true,
          rurl: it.url || '',
          directUrl: it.directVideoUrl || '',
          episodeIndex: typeof it.episodeIndex === 'number' ? it.episodeIndex : 0,
          playbackPosition: it.playbackPosition || 0,
          episodes: Array.isArray(it.episodes) ? it.episodes : [],
          sourceName: it.sourceName || '',
          url: it.directVideoUrl || ''
        });
      }
      if (!items.length) return null;
      return { id: 'resume', kind: 'rail', title: '继续看', why: items.length + ' 部没看完', items: items };
    } catch (e) {
      return null;
    }
  }

  function mount(data) {
    injectStyle();
    LF.data = data;
    LF.items = [];
    var html = ['<div class="lvf-wrap' + (window.__TV_MODE ? ' lvf-tv' : '') + '">'];
    html.push(
      '<div class="lvf-top"><span class="lvf-date">' +
        esc(shortDate(data.date)) +
        '</span><span class="lvf-tagline">今天从这几部开始</span></div>'
    );
    var n = 0;
    var resume = resumeSection();
    var sections = (resume ? [resume] : []).concat(data.sections || []);
    for (var i = 0; i < sections.length; i++) {
      var sec = sections[i];
      var items = sec.items || [];
      if (!sec.why || !items.length) continue;
      html.push(buildSection(sec, n));
      LF.items = LF.items.concat(items);
      n += items.length;
    }
    html.push('</div>');

    var host = document.getElementById('lvFeedHome');
    if (!host) {
      host = document.createElement('div');
      host.id = 'lvFeedHome';
      var home = document.getElementById('home-content-area');
      if (home) home.insertBefore(host, home.firstChild);
      else {
        var rec = document.getElementById('douban-recommendations-container');
        if (rec && rec.parentNode) rec.parentNode.insertBefore(host, rec);
        else return;
      }
    }
    host.innerHTML = html.join('');
    hideOldHome();
    backfillResume();
  }

  function hideOldHome() {
    var tags = document.getElementById('douban-tags');
    if (tags) {
      var box = tags.closest ? tags.closest('.mb-6') : null;
      if (box) box.style.display = 'none';
    }
    var rec = document.getElementById('douban-recommendations-container');
    if (rec) rec.style.display = 'none';
  }

  function skeleton() {
    injectStyle();
    var host = document.getElementById('lvFeedHome');
    if (!host) {
      host = document.createElement('div');
      host.id = 'lvFeedHome';
      var home = document.getElementById('home-content-area');
      if (!home) return;
      home.insertBefore(host, home.firstChild);
    }
    var cells = '';
    for (var i = 0; i < 6; i++) {
      cells +=
        '<div class="lvf-card"><div class="lvf-poster" style="background:#141414"></div>' +
        '<div style="height:10px;width:70%;background:#1b1b1b;border-radius:3px;margin-top:8px"></div></div>';
    }
    host.innerHTML =
      '<div class="lvf-wrap"><div class="lvf-top"><span class="lvf-date">今日推荐</span></div>' +
      '<section class="lvf-sec"><div class="lvf-hd"><h2>正在排今天的片单</h2></div>' +
      '<div class="lvf-rail">' + cells + '</div></section></div>';
  }

  /* ---------------- 点击 ---------------- */
  /* 续看：直接回到上次那一集、那个时间点。
     以前走 playVideo(裸 m3u8, 0)，既丢进度又会把历史记录改坏。 */
  function resumePlay(it) {
    var cover = it.cover || (window.LVCover ? window.LVCover.coverForTitle(it.title) : '');
    var pos = it.playbackPosition > 10 ? Math.floor(it.playbackPosition) : 0;
    var idx = it.episodeIndex || 0;
    var target = '';

    if (it.rurl && it.rurl.indexOf('player.html?') === 0) {
      /* 老记录里存的就是播放页地址，参数最全（含 source_code），只改 index/position */
      var q = new URLSearchParams(it.rurl.split('?')[1] || '');
      q.set('index', String(idx));
      if (pos) q.set('position', String(pos));
      else q.delete('position');
      if (cover) q.set('pic', cover);
      q.set('auto', '0');
      target = 'player.html?' + q.toString();
    } else if (it.directUrl) {
      target =
        'player.html?url=' + encodeURIComponent(it.directUrl) +
        '&title=' + encodeURIComponent(it.title) +
        '&index=' + idx +
        (it.sourceName ? '&source=' + encodeURIComponent(it.sourceName) : '') +
        (pos ? '&position=' + pos : '') +
        (cover ? '&pic=' + encodeURIComponent(cover) : '') +
        '&auto=0';
    }

    if (!target) {
      if (typeof window.fillAndSearchWithDouban === 'function') window.fillAndSearchWithDouban(it.title);
      return;
    }
    try {
      localStorage.setItem('currentEpisodes', JSON.stringify(it.episodes || []));
      localStorage.setItem('currentVideoTitle', it.title);
    } catch (e) {}
    if (typeof window.showVideoPlayer === 'function') window.showVideoPlayer(target);
    else location.href = target;
  }

  /* 老记录没有封面：按片名补一次（有缓存、失败不重试），补到就换图并写回历史 */
  function backfillResume() {
    if (!window.LVCover) return;
    var host = document.getElementById('lvFeedHome');
    if (!host) return;
    var queue = [];
    for (var i = 0; i < LF.items.length; i++) {
      if (LF.items[i] && LF.items[i].resume && !LF.items[i].cover) queue.push(i);
    }
    var step = 0;
    function next() {
      if (step >= queue.length) return;
      var index = queue[step++];
      var it = LF.items[index];
      window.LVCover.backfill(it.title, function (url) {
        if (url) {
          it.cover = url;
          window.LVCover.saveHistoryCover(it.title, url);
          var card = host.querySelector('[data-i="' + index + '"]');
          var box = card && card.querySelector('.lvf-poster');
          if (box) box.outerHTML = posterHTML(it);
        }
        setTimeout(next, 120);
      });
    }
    next();
  }

  window.__lvfOpen = function (i) {
    var it = LF.items[i];
    if (!it) return;
    if (window.LVCover) {
      window.LVCover.remember(it.title, it.cover);
      window.__lvPlayPic = it.cover || '';
    }
    if (it.resume) {
      resumePlay(it);
      return;
    }
    if (it.url && typeof window.playVideo === 'function') {
      window.playVideo(it.url, it.title, it.source || '', 0);
      return;
    }
    if (typeof window.fillAndSearchWithDouban === 'function') {
      window.fillAndSearchWithDouban(it.title);
      return;
    }
    location.href =
      'watch.html?title=' + encodeURIComponent(it.title || '') + '&source=' + encodeURIComponent(it.source || '');
  };

  /* ---------------- 拉数据 ---------------- */
  function fetchFeed() {
    if (window.LibreTVRemote && typeof window.LibreTVRemote.getJSON === 'function') {
      return window.LibreTVRemote.getJSON('feed.json', 6000, { mirrors: MIRRORS }).then(function (j) {
        return j && j.sections && j.sections.length ? j : null;
      });
    }
    return new Promise(function (resolve) {
      var idx = 0;
      function next() {
        if (idx >= MIRRORS.length) return resolve(null);
        var url = MIRRORS[idx++] + 'feed.json?t=' + Date.now();
        var ctl = new AbortController();
        var t = setTimeout(function () {
          ctl.abort();
        }, 6000);
        fetch(url, { signal: ctl.signal, cache: 'no-store' })
          .then(function (r) {
            clearTimeout(t);
            return r.ok ? r.json() : null;
          })
          .then(function (j) {
            if (j && j.sections && j.sections.length) resolve(j);
            else next();
          })
          .catch(function () {
            clearTimeout(t);
            next();
          });
      }
      next();
    });
  }

  function fallbackToOld() {
    LF.enabled = false;
    var host = document.getElementById('lvFeedHome');
    if (host && host.parentNode) host.parentNode.removeChild(host);
    try {
      if (typeof window.initDouban === 'function') window.initDouban({ forceMainView: true });
    } catch (e) {}
    try {
      if (window.LibreTVRemote && typeof window.LibreTVRemote.renderDaily === 'function') {
        window.LibreTVRemote.renderDaily(true);
      }
    } catch (e) {}
  }

  function boot() {
    injectStyle();
    var cached = null;
    try {
      cached = JSON.parse(lsGet(K_CACHE) || 'null');
    } catch (e) {
      cached = null;
    }
    if (cached && cached.sections && cached.sections.length) mount(cached);
    else skeleton();

    fetchFeed()
      .then(function (data) {
        if (!data) throw new Error('no feed');
        LF.enabled = true;
        mount(data);
        try {
          lsSet(K_CACHE, JSON.stringify(data));
        } catch (e) {}
      })
      .catch(function () {
        console.warn('[feed] 拉取失败');
        if (!cached) fallbackToOld();
      });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }

  /* 供调试与验收脚本调用 */
  LF.build = { buildSection: buildSection, cardHTML: cardHTML, heroHTML: heroHTML, esc: esc };
  LF.reload = boot;
})();

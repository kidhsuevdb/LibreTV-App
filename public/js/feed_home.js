/* ============================================================
 * feed_home.js —— 4.3.1「新片」首页
 *
 * 只展示 action=play/short 的条目；无源条目不进首页。
 * 八个栏目：继续看 / 今晚就看它 / 今日上线(Grid) / 本周新片 /
 *           新剧追更 / 口碑新片 / 新短剧 / 新番速递
 * 卡片统一打开 home_sheet 操作层；不再从卡片自动切搜索。
 * 兼容 Chromium 74：不用可选链 / 空值合并 / 箭头函数。
 * ============================================================ */
(function () {
  'use strict';
  var OWNER = 'kidhsuevdb', REPO = 'LibreTV-App', BRANCH = 'main';
  var RAW = 'https://raw.githubusercontent.com/' + OWNER + '/' + REPO + '/' + BRANCH + '/remote/';
  /* 4.4.2：首页片单只能从远端取，包内 ./remote 只做断网兜底。
     旧版的 ./remote 永远先到，getJSON 又按先到先得，导致新片一直停在装机那天。 */
  var MIRRORS = ['https://cdn.jsdelivr.net/gh/' + OWNER + '/' + REPO + '@' + BRANCH + '/remote/', 'https://ghfast.top/' + RAW, 'https://gh-proxy.com/' + RAW, RAW];
  var CACHE_KEY = 'lvFeedV2Cache';
  var CACHE_TTL = 30 * 60 * 1000;

  var LF = (window.LV_FEED_HOME = {
    enabled: true,
    data: null,
    items: [],
    fetching: false,
    pending: false
  });

  function lsGet(k) {
    try { return localStorage.getItem(k); } catch (e) { return null; }
  }
  function lsSet(k, v) {
    try { localStorage.setItem(k, v); } catch (e) {}
  }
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
  function shortDate(dateStr) {
    var s = String(dateStr || '');
    if (!s) return '';
    var d = new Date(s.replace(/-/g, '/') + ' 00:00:00');
    if (isNaN(d.getTime())) return s;
    return s.slice(5, 10) + ' 周' + '日一二三四五六'.charAt(d.getDay());
  }
  function bjToday() {
    var d = new Date(Date.now() + 8 * 3600 * 1000);
    return d.toISOString().slice(0, 10);
  }
  function fmt(sec) {
    var s = Math.max(0, Math.floor(Number(sec) || 0));
    var h = Math.floor(s / 3600);
    var m = Math.floor((s % 3600) / 60);
    var r = s % 60;
    function p2(n) { return (n < 10 ? '0' : '') + n; }
    return h > 0 ? h + ':' + p2(m) + ':' + p2(r) : m + ':' + p2(r);
  }

  /* ---------------- 样式 ---------------- */
  function injectStyle() {
    if (document.getElementById('lvf-style')) return;
    var css = [
      '.lvf-wrap{color:#e9e9e9;padding:0 0 12px;width:100%;max-width:100%;overflow-x:hidden;box-sizing:border-box}',
      '.lvf-wrap *{box-sizing:border-box}',
      '.lvf-bar{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:20px 2px 10px}',
      '.lvf-bar-logo{display:flex;align-items:center;gap:6px;color:#fff;font-weight:800;font-size:16px;text-decoration:none}',
      '.lvf-bar-logo svg{width:22px;height:22px;color:#ff4f9a}',
      '.lvf-bar-meta{font-size:11px;color:#7d7d86;flex:1 1 auto;text-align:right;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.lvf-bar-refresh{flex:0 0 auto;background:#1a1a1f;border:1px solid #2b2b33;color:#bdbdc6;border-radius:8px;font-size:11px;padding:5px 9px}',
      '.lvf-sec{margin:14px 0 2px;min-width:0}',
      '.lvf-hd{display:flex;align-items:baseline;padding:0 2px 8px;gap:8px}',
      '.lvf-hd h2{font-size:17px;font-weight:700;margin:0;color:#fff;flex:0 0 auto}',
      '.lvf-why{font-size:11px;color:#7b7b85;flex:1 1 auto;text-align:right;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.lvf-rail{display:flex;gap:10px;max-width:100%;overflow-x:auto;-webkit-overflow-scrolling:touch;padding:0 2px 8px;scrollbar-width:none}',
      '.lvf-rail::-webkit-scrollbar{display:none}',
      '.lvf-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;padding:0 2px 8px}',
      '.lvf-card{flex:0 0 144px;width:144px;min-width:0;max-width:100%;outline:none;cursor:pointer;position:relative}',
      '.lvf-grid .lvf-card{flex:none;width:auto}',
      '.lvf-card:focus{outline:2px solid #ff4f9a;border-radius:10px}',
      '.lvf-poster{position:relative;width:100%;padding-top:150%;border-radius:8px;overflow:hidden;background:#151515}',
      '.lvf-poster img{position:absolute;left:0;top:0;width:100%;height:100%;object-fit:cover;display:block;z-index:1}',
      '.lvf-ph{position:absolute;top:0;right:0;bottom:0;left:0;z-index:0;display:flex;align-items:center;justify-content:center;font-size:26px;font-weight:700;color:#3a3a42;background:linear-gradient(135deg,#1b1b1b,#262626)}',
      '.lvf-badge{position:absolute;left:6px;top:6px;z-index:3;background:rgba(0,0,0,.72);border-radius:4px;font-size:10px;line-height:16px;padding:0 5px;color:#ffd43b}',
      '.lvf-badge.hot{color:#ff8ab8}',
      '.lvf-rate{position:absolute;left:6px;bottom:6px;z-index:3;background:rgba(0,0,0,.66);border-radius:4px;font-size:10px;line-height:16px;padding:0 5px;color:#ffd43b}',
      '.lvf-progress{position:absolute;left:0;right:0;bottom:0;height:3px;background:rgba(255,255,255,.16);z-index:3}',
      '.lvf-progress i{display:block;height:100%;background:#ff4f9a}',
      '.lvf-name{font-size:12.5px;margin-top:6px;color:#ececec;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.lvf-meta{font-size:10.5px;color:#8b8b95;margin-top:2px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.lvf-hero{display:flex;gap:12px;max-width:100%;background:#121216;border:1px solid #232329;border-radius:14px;padding:12px;cursor:pointer}',
      '.lvf-hero-p{flex:0 0 104px;width:104px}',
      '.lvf-hero-b{flex:1 1 auto;min-width:0;display:flex;flex-direction:column}',
      '.lvf-hero-title{font-size:17px;font-weight:700;color:#fff;margin:0 0 4px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.lvf-hero-meta{font-size:11px;color:#9a9aa4;margin-bottom:8px}',
      '.lvf-reasons{list-style:none;padding:0;margin:0 0 10px}',
      '.lvf-reasons li{font-size:12px;color:#c2c2c8;line-height:1.65;padding-left:10px;position:relative}',
      '.lvf-reasons li:before{content:"";position:absolute;left:0;top:8px;width:4px;height:4px;border-radius:50%;background:#ff4f9a}',
      '.lvf-cta{align-self:flex-start;margin-top:auto;background:#ff4f9a;color:#fff;font-size:12.5px;font-weight:600;padding:7px 16px;border-radius:999px;border:0}',
      '.lvf-err{padding:28px 10px;text-align:center;color:#8b8b95;font-size:13px}',
      '.lvf-err button{margin-top:10px;background:#ff4f9a;color:#fff;border:0;border-radius:999px;padding:8px 18px;font-size:13px}',
      '.lvf-tv .lvf-bar{padding-top:10px}',
      '.lvf-tv .lvf-card{flex:0 0 190px;width:190px}',
      '.lvf-tv .lvf-grid .lvf-card{flex:none;width:auto}',
      '.lvf-tv .lvf-grid{grid-template-columns:repeat(6,minmax(0,1fr))}',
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
    if (it.action === 'short' || it.type === 'short') return { text: '短剧', cls: 'hot' };
    /* 4.3.2：服务端按「事件」算好角标，客户端不再拿 remarks 猜
       new=今天第一次进可播池 / upd=今天集数涨了 / done=今天完结 */
    if (it.badge === 'new') return { text: '新', cls: '' };
    if (it.badge === 'upd') return { text: it.badge_n > 1 ? '更 ' + it.badge_n + ' 集' : '更', cls: 'hot' };
    if (it.badge === 'done') return { text: '完结', cls: '' };
    /* 旧 feed 兜底 */
    if (it.is_ongoing) return { text: '更', cls: 'hot' };
    var today = LF.data && LF.data.date ? String(LF.data.date) : '';
    if (it.first_seen && today && String(it.first_seen) === today) return { text: '新', cls: '' };
    return null;
  }
  function metaOf(it) {
    var out = [];
    if (it.source && it.action !== 'short') out.push(it.source);
    if (it.episode) out.push(it.episode);
    else if (it.episodes_count > 1) out.push('共 ' + it.episodes_count + ' 集');
    if (it.rating) out.push('★ ' + it.rating);
    return out.join(' · ');
  }
  function posterHTML(it, extra) {
    var C = window.LVCover;
    var cover = C ? C.normalize(it.cover) : it.cover;
    if (C) C.remember(it.title, cover);
    var img = C
      ? C.img(cover, it.title)
      : cover
        ? '<img loading="lazy" referrerpolicy="no-referrer" src="' + esc(cover) + '" alt="">'
        : '';
    var ph = '<span class="lvf-ph">' + esc(String(it.title || '?').trim().charAt(0) || '?') + '</span>';
    var b = badgeOf(it);
    return '<div class="lvf-poster">' + ph + img +
      (b ? '<span class="lvf-badge ' + b.cls + '">' + esc(b.text) + '</span>' : '') +
      (it.rating ? '<span class="lvf-rate">★ ' + esc(it.rating) + '</span>' : '') +
      (extra || '') +
      '</div>';
  }
  function cardHTML(it, i, opts) {
    opts = opts || {};
    var prog = '';
    if (opts.progress > 0) {
      var pct = Math.max(3, Math.min(100, Math.round(opts.progress * 100)));
      prog = '<div class="lvf-progress"><i style="width:' + pct + '%"></i></div>';
    }
    return '<article class="lvf-card" tabindex="0" data-i="' + i + '" onclick="__lvfOpen(' + i + ')">' +
      posterHTML(it, prog) +
      '<div class="lvf-name">' + esc(it.title) + '</div>' +
      '<div class="lvf-meta">' + esc(opts.meta || metaOf(it)) + '</div>' +
      '</article>';
  }
  function heroHTML(it, i) {
    var meta = [];
    if (it.rating) meta.push('豆瓣 ' + esc(it.rating));
    if (it.episode) meta.push(esc(it.episode));
    if (it.source) meta.push(esc(it.source));
    var reasons = (it.reason || []).filter(Boolean).slice(0, 3).map(function (r) {
      return '<li>' + esc(r) + '</li>';
    }).join('');
    return '<div class="lvf-hero" tabindex="0" onclick="__lvfOpen(' + i + ')">' +
      '<div class="lvf-hero-p">' + posterHTML(it) + '</div>' +
      '<div class="lvf-hero-b">' +
      '<h3 class="lvf-hero-title">' + esc(it.title) + '</h3>' +
      (meta.length ? '<div class="lvf-hero-meta">' + meta.join(' · ') + '</div>' : '') +
      (reasons ? '<ul class="lvf-reasons">' + reasons + '</ul>' : '') +
      '<button type="button" class="lvf-cta" tabindex="-1">去看</button>' +
      '</div></div>';
  }

  /* ---------------- 继续看 ---------------- */
  function resumeSection() {
    var H = window.LVHist;
    if (!H) return null;
    try {
      var gs = H.resumeGroups(10);
      if (!gs.length) return null;
      var items = gs.map(function (grp) {
        var t = grp.target || {};
        var line = '';
        if (t.fromNext) line = '接着看第' + (t.index + 1) + '集';
        else if (t.position > 10) line = '看到 ' + fmt(t.position);
        else line = '上次看到一半';
        var dur = Number(grp.main && grp.main.duration) || 0;
        var pos = Number(grp.main && grp.main.playbackPosition) || 0;
        return {
          title: grp.title,
          cover: grp.cover || (window.LVCover ? window.LVCover.coverForTitle(grp.title) : ''),
          reason: [line],
          resume: true,
          recKey: grp.key,
          action: 'play',
          progress: dur > 0 ? Math.min(1, pos / dur) : 0
        };
      });
      return { id: 'resume', kind: 'rail', title: '继续看', why: items.length + ' 部没看完', items: items };
    } catch (e) { return null; }
  }

  /* ---------------- 段落 ---------------- */
  function sectionHead(sec) {
    if (!sec.why) return '';
    return '<div class="lvf-hd"><h2>' + esc(sec.title) + '</h2><span class="lvf-why">' + esc(sec.why) + '</span></div>';
  }
  function buildSection(sec, base) {
    var items = sec.items || [];
    if (!items.length) return '';
    var body;
    if (sec.kind === 'pick') body = heroHTML(items[0], base);
    else if (sec.kind === 'grid') {
      body = '<div class="lvf-grid">' + items.map(function (it, k) { return cardHTML(it, base + k); }).join('') + '</div>';
    } else {
      body = '<div class="lvf-rail">' + items.map(function (it, k) { return cardHTML(it, base + k); }).join('') + '</div>';
    }
    return '<section class="lvf-sec lvf-sec-' + esc(sec.id) + '">' + sectionHead(sec) + body + '</section>';
  }
  function hideOldHome() {
    var page = document.getElementById('page-home');
    if (!page) return;
    var h = page.querySelector('header');
    if (h) h.style.display = 'none';
    var btns = page.querySelector('div.flex.gap-2.mb-5');
    if (btns) btns.style.display = 'none';
    var tags = document.getElementById('douban-tags');
    if (tags && tags.parentNode) tags.parentNode.style.display = 'none';
    var rec = document.getElementById('douban-recommendations-container');
    if (rec) rec.style.display = 'none';
  }
  function headerHTML(data) {
    var day = String(data.date || '');
    var stale = !!day && day !== bjToday();
    var stamp = String(data.updated || '').slice(11, 16);
    return '<div class="lvf-bar">' +
      '<a class="lvf-bar-logo" tabindex="-1" href="#" onclick="navigateToTab(\'home\');return false;">' +
      '<svg fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 10l4.553-2.276A1 1 0 0121 8.618v6.764a1 1 0 01-1.447.894L15 14M5 18h8a2 2 0 002-2V8a2 2 0 00-2-2H5a2 2 0 00-2 2v8a2 2 0 002 2z"></path></svg>' +
      '<span>LibreTV</span></a>' +
      '<span class="lvf-bar-meta" id="lvHomeMeta">' + esc((stale ? '上次片单 · ' : '更新于 ') + (day ? shortDate(day) + ' ' : '') + stamp) + '</span>' +
      '<button type="button" tabindex="0" aria-label="刷新" class="lvf-bar-refresh" id="lvHomeRefresh">刷新</button></div>';
  }
  function mount(data) {
    if (!data || !Array.isArray(data.sections)) return;
    injectStyle();
    hideOldHome();
    LF.data = data;
    LF.items = [];
    var sections = [];
    var resume = resumeSection();
    if (resume) sections.push(resume);
    for (var i = 0; i < data.sections.length; i++) {
      var s = data.sections[i];
      var items = (s.items || []).filter(function (it) {
        return it && (it.action === 'play' || it.action === 'short');
      });
      if (!items.length) continue;
      if (s.id === 'this_week' && items.length < 4) continue;
      if (s.id === 'ongoing' && items.length < 3) continue;
      if (s.id === 'quality' && items.length < 3) continue;
      if (s.id === 'anime' && items.length < 6) continue;
      if (s.id === 'short_new' && items.length < 4) continue;
      sections.push({ id: s.id, kind: s.kind, title: s.title, why: s.why, items: items });
    }
    var html = ['<div class="lvf-wrap' + (window.__TV_MODE ? ' lvf-tv' : '') + '">', headerHTML(data)];
    var n = 0;
    for (var j = 0; j < sections.length; j++) {
      var sec = sections[j];
      if (sec.id === 'resume') {
        var base0 = n;
        var cards = sec.items.map(function (it, k) {
          return cardHTML(it, base0 + k, { meta: it.reason && it.reason[0], progress: it.progress });
        }).join('');
        html.push('<section class="lvf-sec lvf-sec-resume">' + sectionHead(sec) + '<div class="lvf-rail">' + cards + '</div></section>');
        LF.items = LF.items.concat(sec.items);
        n += sec.items.length;
        continue;
      }
      html.push(buildSection(sec, n));
      LF.items = LF.items.concat(sec.items);
      n += sec.items.length;
    }
    html.push('</div>');
    var host = document.getElementById('lvFeedHome');
    if (!host) {
      host = document.createElement('div');
      host.id = 'lvFeedHome';
      var area = document.getElementById('home-content-area');
      if (area) area.insertBefore(host, area.firstChild);
      else return;
    }
    host.innerHTML = html.join('');
    var refresh = document.getElementById('lvHomeRefresh');
    if (refresh) refresh.addEventListener('click', function () { LF.reload(true); });
    try { if (window.LVPerf && LVPerf.mark) LVPerf.mark('home_mount'); } catch (e) {}
  }
  function skeletonHTML() {
    var cells = '';
    for (var i = 0; i < 6; i++) {
      cells += '<div class="lvf-card"><div class="lvf-poster" style="background:#151515"></div><div style="height:10px;width:70%;background:#1b1b1b;border-radius:3px;margin-top:8px"></div></div>';
    }
    return '<div class="lvf-wrap"><div class="lvf-bar"><span class="lvf-bar-logo">LibreTV</span><span class="lvf-bar-meta">正在排今天的片单…</span></div><section class="lvf-sec"><div class="lvf-rail">' + cells + '</div></section></div>';
  }
  function errHTML() {
    return '<div class="lvf-wrap"><div class="lvf-bar"><span class="lvf-bar-logo">LibreTV</span><span class="lvf-bar-meta">首页加载失败</span></div><div class="lvf-err">没拉到今天的片单<br><button type="button" onclick="LV_FEED_HOME.reload(true)">重试</button></div></div>';
  }

  /* ---------------- 拉数据 ---------------- */
  function pickNewest(got) {
    if (!got.length) return null;
    var best = got[0];
    for (var i = 1; i < got.length; i++) {
      if (String(got[i].updated || got[i].date || '') > String(best.updated || best.date || '')) best = got[i];
    }
    return best;
  }
  function fetchFeed() {
    /* 4.3.2：优先走原生 HTTP + 统一镜像层；feed.json 80KB，1.8s 的抢跑在慢网必挂 */
    if (window.LibreTVRemote && typeof window.LibreTVRemote.getJSON === 'function') {
      return window.LibreTVRemote.getJSON('feed.json', 9000, { mirrors: MIRRORS, wait: 7000, newest: true }).then(function (j) {
        if (j && Array.isArray(j.sections) && j.sections.length) return j;
        return null;
      }).catch(function () { return null; }).then(function (j) {
        if (j) return j;
        /* 所有远端镜像都失败、或拿到空内容时才用包内快照，不能让它抢在远端前面。 */
        return fetch('./remote/feed.json', { cache: 'no-store' }).then(function (r) {
          return r && r.ok ? r.json() : null;
        }).catch(function () { return null; });
      });
    }
    var urls = MIRRORS.map(function (m) { return m + 'feed.json?t=' + Date.now(); });
    return new Promise(function (resolve) {
      var done = false, got = [], pending = urls.length;
      function finish() {
        if (done) return;
        done = true;
        resolve(pickNewest(got));
      }
      function settle() {
        pending--;
        if (pending <= 0) finish();
      }
      urls.forEach(function (u) {
        fetch(u, { cache: 'no-store' }).then(function (r) {
          return r && r.ok ? r.json() : null;
        }).then(function (j) {
          if (done) return;
          if (j && Array.isArray(j.sections) && j.sections.length) got.push(j);
        }).catch(function () {}).then(settle, settle);
      });
      /* 不等最慢的镜像：窗口内拿到的多份里按 updated 取最新 */
      setTimeout(finish, 7000);
    });
  }
  function normalize(data) {
    if (!data || !Array.isArray(data.sections)) return null;
    var out = { schema: data.schema || 1, date: data.date || '', updated: data.updated || '', sections: [] };
    for (var i = 0; i < data.sections.length; i++) {
      var s = data.sections[i];
      var items = [];
      for (var j = 0; j < (s.items || []).length; j++) {
        var it = s.items[j];
        if (!it) continue;
        var action = it.action || (it.sid && it.vid ? 'short' : it.url ? 'play' : 'search');
        if (action === 'search') continue;
        var eps = Array.isArray(it.eps) && it.eps.length ? it.eps : (it.url ? [it.url] : []);
        if (action === 'play' && !eps.length) continue;
        if (action === 'short' && (!it.sid || !it.vid)) continue;
        items.push({
          doubanId: it.doubanId || '',
          title: it.title || '',
          cover: it.cover || '',
          rate: it.rate || '',
          playable: true,
          source: it.source || '',
          episode: it.episode || '',
          reason: Array.isArray(it.reason) ? it.reason : [],
          url: it.url || '',
          eps: eps,
          sid: it.sid || it.source_code || '',
          vid: it.vid || it.vod_id || '',
          type: it.type || 'tv',
          action: action,
          first_seen: it.first_seen || '',
          updated_at: it.updated_at || '',
          episodes_count: Number(it.episodes_count) || eps.length,
          latest_index: (it.latest_index !== undefined && it.latest_index !== null && it.latest_index !== '' && Number(it.latest_index) >= 0) ? Number(it.latest_index) : Math.max(0, eps.length - 1),
          is_ongoing: !!it.is_ongoing,
          rating: it.rating || it.rate || '',
          rating_count: Number(it.rating_count) || 0,
          matchConfidence: it.matchConfidence || 'low',
          badge: it.badge || '',
          badge_n: Number(it.badge_n) || 0
        });
      }
      if (items.length) out.sections.push({ id: s.id, kind: s.kind, title: s.title, why: s.why, items: items });
    }
    return out;
  }

  /* ---------------- boot ---------------- */
  function refreshBtn() { return document.getElementById('lvHomeRefresh'); }
  function setRefresh(txt, dis) {
    var b = refreshBtn();
    if (!b) return;
    b.textContent = txt;
    b.disabled = !!dis;
  }
  function boot(force) {
    injectStyle();
    hideOldHome();
    var host = document.getElementById('lvFeedHome');
    var cached = null;
    try { cached = JSON.parse(lsGet(CACHE_KEY) || 'null'); } catch (e) { cached = null; }
    var cacheData = cached && cached.data ? normalize(cached.data) : null;
    if (cacheData && (!host || force)) mount(cacheData);
    else if (!host) {
      host = document.createElement('div');
      host.id = 'lvFeedHome';
      var area = document.getElementById('home-content-area');
      if (area) area.insertBefore(host, area.firstChild);
      host.innerHTML = skeletonHTML();
    }
    /* 4.4.0：正在拉的时候点刷新不再“无声无息”，排队等这一轮结束再拉一次 */
    if (LF.fetching) {
      if (force) {
        LF.pending = true;
        setRefresh('刷新中…', true);
      }
      return;
    }
    LF.fetching = true;
    if (force) setRefresh('刷新中…', true);
    fetchFeed().then(function (data) {
      LF.fetching = false;
      var norm = normalize(data);
      if (!norm) throw new Error('bad feed');
      mount(norm);
      try { lsSet(CACHE_KEY, JSON.stringify({ at: Date.now(), data: norm })); } catch (e) {}
      if (force) {
        setRefresh('已更新', false);
        setTimeout(function () { setRefresh('刷新', false); }, 1800);
      }
      if (LF.pending) { LF.pending = false; boot(true); }
    }).catch(function () {
      LF.fetching = false;
      if (force) {
        setRefresh('重试', false);
        if (typeof showToast === 'function') showToast('刷新失败：网络不通，先显示上次的片单', 'warning');
        var meta = document.getElementById('lvHomeMeta');
        if (meta && cacheData) meta.textContent = '更新失败 · 显示上次片单';
      }
      if (!cacheData) {
        var h = document.getElementById('lvFeedHome');
        if (h) h.innerHTML = errHTML();
      }
      if (LF.pending) { LF.pending = false; boot(true); }
    });
  }

  /* 详情弹窗的「值不值得看」：只读缓存，不参与首页渲染 */
  window.lvVerdict = function (title) {
    try {
      var c = JSON.parse(lsGet(CACHE_KEY) || 'null');
      if (!c || !c.data || !c.data.sections) return '';
      var n = normTitle(title);
      if (!n) return '';
      for (var i = 0; i < c.data.sections.length; i++) {
        var items = c.data.sections[i].items || [];
        for (var j = 0; j < items.length; j++) {
          var t = normTitle(items[j].title);
          if (t && (t === n || n.indexOf(t) >= 0 || t.indexOf(n) >= 0)) {
            var rs = items[j].reason || [];
            if (!rs.length) return '';
            return '<div style="background:#121216;border:1px solid #232329;border-radius:12px;padding:10px 12px;margin-bottom:12px">' +
              '<div style="font-size:12px;color:#ff4f9a;font-weight:600;margin-bottom:4px">值不值得看</div><ul style="list-style:none;padding:0;margin:0">' +
              rs.slice(0, 3).map(function (r) { return '<li style="font-size:12px;color:#c2c2c8;line-height:1.7">· ' + esc(r) + '</li>'; }).join('') +
              '</ul></div>';
          }
        }
      }
      return '';
    } catch (e) { return ''; }
  };

  window.__lvfOpen = function (i) {
    var it = LF.items[i];
    if (!it) return;
    try {
      if (window.LVFunnel) LVFunnel.cardClick({ title: it.title, id: it.sid || it.vid || '', source: it.source || '' });
    } catch (eFN) {}
    if (it.resume && it.recKey && window.LVHist) {
      window.LVHist.openGroup(it.recKey);
      return;
    }
    if (window.LVSheet && typeof window.LVSheet.open === 'function') {
      window.LVSheet.open(it);
      return;
    }
    if (it.action === 'short' && window.LVShort) {
      window.LVShort.open(it.vid, it.sid, it.title);
      return;
    }
    if (it.url && typeof window.playVideo === 'function') {
      window.playVideo(it.url, it.title, it.sid || it.source_code || '', 0, it.cover || '');
    }
  };

  LF.reload = boot;
  LF.build = { buildSection: buildSection, cardHTML: cardHTML, heroHTML: heroHTML, normalize: normalize };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { boot(false); });
  else boot(false);

  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState !== 'visible') return;
    var c = null;
    try { c = JSON.parse(lsGet(CACHE_KEY) || 'null'); } catch (e) {}
    if (!c || !c.at || Date.now() - c.at > CACHE_TTL) boot(false);
  });
})();

/* ============================================================
 * resume_core.js —— 观看记录与「继续看」的唯一数据层
 *
 * 问题背景（3.4.2）：
 *   - 记录以前由首页点集数时先建一条「裸地址」版，能不能补全全靠播放页
 *     3 秒后那一次 saveToHistory；那次没落地，记录就永远停在裸地址，
 *     首页续看只好退化成「按片名去搜索」。
 *   - 进度同理，没写进去就永远是「上次看到一半」。
 *
 * 这一层只做三件事：
 *   1. 一条记录 = 一部片 + 一个源（key = 片名 \u0001 源名），字段一次写全
 *   2. 合并写入：进度只升不降、地址只补不覆盖、封面只补不覆盖
 *   3. 「看到哪」的计算集中在这里：>=90% 且还有下一集 → 指下一集；
 *      最后一集 >=90% → 标已看完，从「继续看」移出
 *
 * 兼容 Chromium 74：不用可选链 / 空值合并 / URL 新 API 之外的语法。
 * 手机与电视共用同一份。
 * ============================================================ */
(function (g) {
  'use strict';

  var KEY = 'viewingHistory';
  var SCHEMA_KEY = 'lvHistSchema';
  var SCHEMA = '2';
  var MAX = 50;
  var SEEN = 0.9; // 看到 90% 算看完这一集
  var MIN_POS = 10; // 不到 10 秒不记，免得刚点开就被记成 0

  function ls() {
    try {
      return g.localStorage;
    } catch (e) {
      return null;
    }
  }

  function read() {
    var s = ls();
    if (!s) return [];
    try {
      var arr = JSON.parse(s.getItem(KEY) || '[]');
      if (!Array.isArray(arr)) return [];
      var out = [];
      for (var i = 0; i < arr.length; i++) {
        if (arr[i] && arr[i].title) out.push(arr[i]);
      }
      return out;
    } catch (e) {
      return [];
    }
  }

  var MAX_BYTES = 2000000; /* 一份历史最多占 2MB，超过就丢最老的，别把整个 localStorage 撑爆 */
  var MAX_EPS = 800; /* 单部片最多记 800 集，采集站偶尔有几千集的假数据 */

  function writeList(list) {
    var s = ls();
    if (!s) return false;
    var arr = list.slice(0, MAX);
    var str = JSON.stringify(arr);
    while (arr.length > 1 && str.length > MAX_BYTES) {
      arr.pop();
      str = JSON.stringify(arr);
    }
    try {
      s.setItem(KEY, str);
      return true;
    } catch (e) {
      /* 还是超配额：只留最近 12 条再试 */
      try {
        s.setItem(KEY, JSON.stringify(arr.slice(0, 12)));
        return true;
      } catch (e2) {
        return false;
      }
    }
  }

  function keyOf(title, source) {
    return String(title == null ? '' : title).trim() + '\u0001' + String(source == null ? '' : source).trim();
  }

  function toNum(v) {
    var n = Number(v);
    return isFinite(n) ? n : 0;
  }

  function ratio(rec) {
    var d = toNum(rec && rec.duration);
    var p = toNum(rec && rec.playbackPosition);
    if (!d || d <= 0) return 0;
    return Math.max(0, Math.min(1, p / d));
  }

  function fmt(sec) {
    var s = Math.max(0, Math.floor(toNum(sec)));
    var h = Math.floor(s / 3600);
    var m = Math.floor((s % 3600) / 60);
    var r = s % 60;
    function p2(n) {
      return (n < 10 ? '0' : '') + n;
    }
    return h > 0 ? h + ':' + p2(m) + ':' + p2(r) : m + ':' + p2(r);
  }

  /* ---------------- 「看到哪」 ---------------- */
  /* 返回 {index, position, finished, fromNext}
     fromNext=true 表示上一集已看完，这一条该从下一集开头接。 */
  function targetOf(rec) {
    if (!rec) return { index: 0, position: 0, finished: true, fromNext: false };
    var eps = Array.isArray(rec.episodes) ? rec.episodes : [];
    var idx = Math.max(0, Math.floor(toNum(rec.episodeIndex)));
    var pos = toNum(rec.playbackPosition);
    var dur = toNum(rec.duration);
    var done = rec.finished === true || ratio(rec) >= SEEN;
    var out = { index: idx, position: pos, finished: false, fromNext: false };

    if (done) {
      if (eps.length > idx + 1) {
        out.index = idx + 1;
        out.position = 0;
        out.fromNext = true;
      } else {
        out.finished = true;
        out.position = 0;
      }
      return out;
    }
    /* 快结束了（差 5 秒内）也当从头，不然点进去立刻播完 */
    if (pos < MIN_POS || (dur > 0 && pos > dur - 5)) out.position = 0;
    return out;
  }

  /* 记录 → player.html 地址；没有可用地址返回 ''（调用方再决定要不要搜索） */
  function playerUrlOf(rec, t) {
    if (!rec) return '';
    var tg = t || targetOf(rec);
    var base = String(rec.playerUrl || '');
    if (base.indexOf('player.html?') === 0) {
      var q = new URLSearchParams(base.split('?')[1] || '');
      var oldIndex = q.get('index');
      q.set('index', String(tg.index));
      if (q.get('local') === '1' && oldIndex !== String(tg.index)) q.delete('ep');
      if (tg.position > MIN_POS) q.set('position', String(Math.floor(tg.position)));
      else q.delete('position');
      if (rec.cover) q.set('pic', rec.cover);
      q.set('auto', '0');
      return 'player.html?' + q.toString();
    }
    if (rec.directVideoUrl) {
      var s =
        'player.html?url=' + encodeURIComponent(rec.directVideoUrl) +
        '&title=' + encodeURIComponent(rec.title || '') +
        '&index=' + tg.index +
        (rec.sourceName ? '&source=' + encodeURIComponent(rec.sourceName) : '') +
        (rec.sourceCode ? '&source_code=' + encodeURIComponent(rec.sourceCode) : '') +
        (tg.position > MIN_POS ? '&position=' + Math.floor(tg.position) : '') +
        (rec.cover ? '&pic=' + encodeURIComponent(rec.cover) : '') +
        '&auto=0';
      return s;
    }
    return '';
  }

  /* ---------------- 合并写入 ---------------- */
  function merge(cur, rec) {
    var now = Date.now();
    var out = {
      schema: 2,
      title: rec.title || (cur && cur.title) || '',
      sourceName: rec.sourceName || (cur && cur.sourceName) || '',
      sourceCode: rec.sourceCode || (cur && cur.sourceCode) || '',
      episodeIndex: cur ? toNum(cur.episodeIndex) : 0,
      playbackPosition: cur ? toNum(cur.playbackPosition) : 0,
      duration: cur ? toNum(cur.duration) : 0,
      directVideoUrl: (cur && cur.directVideoUrl) || '',
      playerUrl: (cur && cur.playerUrl) || '',
      cover: (cur && cur.cover) || '',
      episodes: (cur && Array.isArray(cur.episodes) && cur.episodes.length ? cur.episodes.slice(0, MAX_EPS) : []),
      updatedAt: now,
      finished: cur ? cur.finished === true : false
    };
    if (typeof rec.episodeIndex === 'number' && isFinite(rec.episodeIndex)) {
      out.episodeIndex = Math.max(0, Math.floor(rec.episodeIndex));
    }
    var newPos = toNum(rec.playbackPosition);
    if (newPos > MIN_POS) out.playbackPosition = newPos;
    var newDur = toNum(rec.duration);
    if (newDur > 0) out.duration = newDur;
    /* 地址：新值优先，但不许用空值把好地址冲掉 */
    if (rec.directVideoUrl) out.directVideoUrl = rec.directVideoUrl;
    if (rec.playerUrl) out.playerUrl = rec.playerUrl;
    if (rec.cover) out.cover = rec.cover;
    if (Array.isArray(rec.episodes) && rec.episodes.length) out.episodes = rec.episodes.slice(0, MAX_EPS);
    if (rec.updatedAt) out.updatedAt = rec.updatedAt;
    /* finished 只描述「最后一集看完」，中间集看完由 targetOf 往下一集推。
       没有剧集列表的（电影/单集）按单集算。 */
    var epsN = out.episodes.length;
    out.finished = ratio(out) >= SEEN && (epsN === 0 || toNum(out.episodeIndex) >= epsN - 1);
    return out;
  }

  function push(rec) {
    if (!rec || !rec.title) return null;
    var list = read();
    var key = keyOf(rec.title, rec.sourceName);
    var idx = -1;
    for (var i = 0; i < list.length; i++) {
      if (keyOf(list[i].title, list[i].sourceName) === key) {
        idx = i;
        break;
      }
    }
    var cur = idx >= 0 ? list[idx] : null;
    var merged = merge(cur, rec);
    if (idx >= 0) list.splice(idx, 1);
    list.unshift(merged);
    var ok = writeList(list);
    writeStatus(merged, ok, rec);
    return merged;
  }

  function find(key) {
    var list = read();
    for (var i = 0; i < list.length; i++) {
      if (keyOf(list[i].title, list[i].sourceName) === key) return list[i];
    }
    return null;
  }

  /* ---------------- 首页「继续看」 ---------------- */
  function resumeList(max) {
    var list = read();
    var out = [];
    list.sort(function (a, b) {
      return toNum(b.updatedAt) - toNum(a.updatedAt);
    });
    for (var i = 0; i < list.length && out.length < (max || 6); i++) {
      var t = targetOf(list[i]);
      if (t.finished) continue;
      if (!playerUrlOf(list[i], t)) continue; /* 没地址的不占位，点开只会去搜索 */
      out.push(list[i]);
    }
    return out;
  }

  /* ---------------- 打开一条记录（首页/历史共用） ---------------- */
  /* 有播放页地址 → 改 index/position/pic 复用；只有直链 → 现拼；
     都没有 → 按片名搜一次。返回是否进了播放页。 */
  function open(key) {
    var rec = find(key);
    if (!rec) return false;
    var t = targetOf(rec);
    var target = playerUrlOf(rec, t);
    if (!target) {
      try {
        if (typeof g.fillAndSearchWithDouban === 'function') g.fillAndSearchWithDouban(rec.title);
      } catch (e) {}
      return false;
    }
    try {
      g.localStorage.setItem('currentEpisodes', JSON.stringify(rec.episodes || []));
      g.localStorage.setItem('currentVideoTitle', rec.title);
      g.localStorage.setItem('currentEpisodeIndex', String(t.index));
    } catch (e) {}
    try {
      if (rec.cover && g.LVCover) g.LVCover.remember(rec.title, rec.cover);
    } catch (e) {}
    if (typeof g.showVideoPlayer === 'function') g.showVideoPlayer(target);
    else g.location.href = target;
    return true;
  }

  /* ---------------- 按片聚合（3.4.3） ---------------- */
  /* 片名归一化：剥掉 [解说] / （国语）/ 年份 / 第N季，再去标点空格。
     和封面回填同一套思路，只为了让「同一部片的不同叫法」合成一条。 */
  function normTitle(t) {
    var s = String(t == null ? '' : t).toLowerCase();
    s = s.replace(/\[[^\]]*\]|【[^】]*】|\([^)]*\)|（[^）]*）/g, ' ');
    s = s.replace(/(19|20)\d{2}/g, ' ');
    s = s.replace(/第[0-9一二三四五六七八九十百零]+季/g, ' ');
    s = s.replace(/[\s\p{P}\p{S}]/gu, '');
    return s || String(t == null ? '' : t);
  }

  function groups() {
    var list = read();
    var map = {};
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var r = list[i];
      var g = normTitle(r.title);
      if (!map[g]) {
        map[g] = { key: g, title: r.title, items: [], updatedAt: 0 };
        out.push(map[g]);
      }
      map[g].items.push(r);
      if (toNum(r.updatedAt) >= map[g].updatedAt) {
        map[g].updatedAt = toNum(r.updatedAt);
        map[g].title = r.title;
      }
    }
    for (var j = 0; j < out.length; j++) {
      var g2 = out[j];
      g2.items.sort(function (a, b) {
        return toNum(b.updatedAt) - toNum(a.updatedAt);
      });
      var main = g2.items[0];
      g2.main = main;
      g2.target = targetOf(main);
      g2.finished = g2.target.finished;
      g2.cover = main.cover || '';
      g2.sourceName = main.sourceName || '';
      g2.multiSource = g2.items.length > 1;
      g2.resumable = !!playerUrlOf(main, g2.target);
    }
    out.sort(function (a, b) {
      return b.updatedAt - a.updatedAt;
    });
    return out;
  }

  function findGroup(key) {
    var gs = groups();
    for (var i = 0; i < gs.length; i++) {
      if (gs[i].key === key) return gs[i];
    }
    return null;
  }

  /* 首页继续看：未看完、可续、最多 max 条 */
  function resumeGroups(max) {
    var gs = groups();
    var out = [];
    for (var i = 0; i < gs.length && out.length < (max || 10); i++) {
      if (gs[i].finished || !gs[i].resumable) continue;
      out.push(gs[i]);
    }
    return out;
  }

  /* 打开一个聚合组；fromStart=true 时忽略上次进度，从第 1 集开头 */
  function openGroup(key, fromStart) {
    var grp = findGroup(key);
    if (!grp) return false;
    var t = fromStart ? { index: 0, position: 0, finished: false, fromNext: false } : grp.target;
    var target = playerUrlOf(grp.main, t);
    if (!target) {
      try {
        if (typeof g.fillAndSearchWithDouban === 'function') g.fillAndSearchWithDouban(grp.main.title);
      } catch (e) {}
      return false;
    }
    try {
      g.localStorage.setItem('currentEpisodes', JSON.stringify(grp.main.episodes || []));
      g.localStorage.setItem('currentVideoTitle', grp.main.title);
      g.localStorage.setItem('currentEpisodeIndex', String(t.index));
    } catch (e) {}
    try {
      if (grp.main.cover && g.LVCover) g.LVCover.remember(grp.main.title, grp.main.cover);
    } catch (e) {}
    if (typeof g.showVideoPlayer === 'function') g.showVideoPlayer(target);
    else g.location.href = target;
    return true;
  }

  /* 删除整部（组内所有源）；返回被删的记录，供撤销 */
  function removeGroup(key) {
    if (!findGroup(key)) return [];
    var list = read();
    var removed = [];
    var keep = [];
    for (var i = 0; i < list.length; i++) {
      if (normTitle(list[i].title) === key) removed.push(list[i]);
      else keep.push(list[i]);
    }
    writeList(keep);
    return removed;
  }

  function restore(records) {
    if (!records || !records.length) return;
    var list = read();
    for (var i = records.length - 1; i >= 0; i--) list.unshift(records[i]);
    writeList(list);
  }

  /* ---------------- 状态行（设置页展示用） ---------------- */
  function writeStatus(rec, ok, raw) {
    var s = ls();
    if (!s) return;
    try {
      s.setItem(
        'lvLastSave',
        JSON.stringify({
          title: rec.title,
          ep: toNum(rec.episodeIndex),
          pos: Math.floor(toNum(raw && raw.playbackPosition)),
          total: Math.floor(toNum(rec.duration)),
          ok: ok === true,
          at: Date.now()
        })
      );
    } catch (e) {}
  }

  function lastStatus() {
    var s = ls();
    if (!s) return null;
    try {
      return JSON.parse(s.getItem('lvLastSave') || 'null');
    } catch (e) {
      return null;
    }
  }

  /* ---------------- 迁移：3.4.2 首次启动整份清空 ---------------- */
  function migrate() {
    var s = ls();
    if (!s) return { cleared: false };
    try {
      if (s.getItem(SCHEMA_KEY) === SCHEMA) return { cleared: false };
      var had = 0;
      try {
        var old = JSON.parse(s.getItem(KEY) || '[]');
        had = Array.isArray(old) ? old.length : 0;
      } catch (e) {}
      s.removeItem(KEY);
      s.setItem(SCHEMA_KEY, SCHEMA);
      return { cleared: true, removed: had };
    } catch (e) {
      return { cleared: false };
    }
  }

  g.LVHist = {
    KEY: KEY,
    SCHEMA: SCHEMA,
    MAX: MAX,
    SEEN: SEEN,
    MIN_POS: MIN_POS,
    read: read,
    writeList: writeList,
    keyOf: keyOf,
    find: find,
    push: push,
    ratio: ratio,
    targetOf: targetOf,
    playerUrlOf: playerUrlOf,
    resumeList: resumeList,
    lastStatus: lastStatus,
    open: open,
    normTitle: normTitle,
    groups: groups,
    findGroup: findGroup,
    resumeGroups: resumeGroups,
    openGroup: openGroup,
    removeGroup: removeGroup,
    restore: restore,
    migrate: migrate,
    fmt: fmt
  };
})(window);

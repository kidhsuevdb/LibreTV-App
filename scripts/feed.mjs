// 生成 remote/feed.json：首页「今日推荐」唯一的每日快照。
// 设计见 maintenance/60-首页与筛选错位-规格.md
// 原则：首页只读这一份；理由全部在这里算好，客户端零计算。
// 数据源：remote/daily.json（已验可播）+ remote/charts.json（豆瓣榜单快照）
//        + 微博热搜（反向匹配）+ 豆瓣实时热门 + 豆瓣搜索（把资源站片名对到豆瓣条目）
// 兜底：任何外部源挂了，缺哪段就少哪段，绝不编造。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DIR = new URL('../remote/', import.meta.url);
const OUT = new URL('feed.json', DIR);
const CACHE_DIR = path.join(os.tmpdir(), 'libretv-feed-cache');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36';

const LIMIT = { new: 6, hot: 6, weekly: 8, overseas: 6, curation: 6, shortNew: 10 };
const DD = 'https://m.douban.com';
const ENRICH_MAX = 40; // 每天最多补这么多个条目，控制对豆瓣的请求量

/* ---------------- 工具 ---------------- */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const readJSON = (name, fallback) => {
  try {
    return JSON.parse(fs.readFileSync(new URL(name, DIR), 'utf8'));
  } catch {
    return fallback;
  }
};
const norm = (s) => String(s || '').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');

/* 封面归一化：只允许 https 字符串，去掉 &amp;、协议相对、必死的图床。
   2026-12-10 之前这里直接透传，导致 feed 里出现 {large,normal} 对象和 gstatic 图。 */
const BLOCK_COVER_HOSTS = new Set([
  'encrypted-tbn0.gstatic.com',
  'encrypted-tbn1.gstatic.com',
  'encrypted-tbn2.gstatic.com',
  'encrypted-tbn3.gstatic.com',
  'tbn0.gstatic.com',
  'tbn1.gstatic.com',
  'tbn2.gstatic.com',
  'tbn3.gstatic.com',
  'www.gstatic.com',
  'ssl.gstatic.com',
  'lh3.googleusercontent.com'
]);
const COVER_HOST_RE = /^https?:\/\/([^/?#]+)/i;
function coverHost(u) {
  const m = COVER_HOST_RE.exec(u || '');
  return m ? m[1].toLowerCase() : '';
}
function normalizeCover(raw) {
  let v = raw;
  if (v && typeof v === 'object') v = v.normal || v.large || v.cover || v.url || v.pic || v.small || '';
  let s = String(v == null ? '' : v).trim();
  if (!s) return '';
  s = s.replace(/&amp;/gi, '&').replace(/&#0*38;/gi, '&');
  if (s.startsWith('//')) s = 'https:' + s;
  if (!/^https?:\/\//i.test(s)) return '';
  const host = coverHost(s);
  if (BLOCK_COVER_HOSTS.has(host)) return '';
  if (/^http:\/\//i.test(s) && /(^|\.)doubanio\.com$/.test(host)) s = 'https:' + s.slice(7);
  return s;
}

const bj = () => new Date(Date.now() + 8 * 3600 * 1000);
const bjDate = () => bj().toISOString().slice(0, 10);
const bjStamp = () => bj().toISOString().replace('T', ' ').slice(0, 16) + ' +08';
const dayIndex = () => Math.floor(Date.UTC(+bjDate().slice(0, 4), +bjDate().slice(5, 7) - 1, +bjDate().slice(8, 10)) / 86400000);
const clip = (s, n) => {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n) + '…' : t;
};
const firstClause = (s, n) => {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  const one = (t.split(/[。！？；]/)[0] || t).replace(/^(本片|影片|该片|本剧|剧集)?(讲述|描写|围绕|改编自)(了)?/, '');
  return clip(one, n);
};
const wan = (n) => {
  if (!n) return '';
  if (n >= 10000) return (n / 10000).toFixed(n >= 100000 ? 0 : 1) + ' 万';
  return String(n);
};

async function getJSON(url, referer, ms = 12000) {
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), ms);
  try {
    const r = await fetch(url, {
      headers: { 'User-Agent': UA, Referer: referer, Accept: 'application/json,text/plain,*/*' },
      signal: c.signal
    });
    if (!r.ok) return null;
    return JSON.parse((await r.text()).replace(/^\uFEFF/, ''));
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

/* ---------------- 豆瓣条目补全 ---------------- */
const enrichCache = new Map();
let enrichUsed = 0;
let searchUsed = 0;

const cacheFile = (id) => path.join(CACHE_DIR, 'e-' + id + '.json');
function cacheGet(id) {
  try {
    const st = fs.statSync(cacheFile(id));
    if (Date.now() - st.mtimeMs > 7 * 86400000) return null;
    return JSON.parse(fs.readFileSync(cacheFile(id), 'utf8'));
  } catch {
    return null;
  }
}
function cacheSet(id, v) {
  try {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
    fs.writeFileSync(cacheFile(id), JSON.stringify(v));
  } catch {}
}

async function enrich(id) {
  if (!id) return null;
  if (enrichCache.has(id)) return enrichCache.get(id);
  const hit = cacheGet(id);
  if (hit) return enrichCache.set(id, hit).get(id);
  if (enrichUsed >= ENRICH_MAX) return null;
  enrichUsed++;

  for (const kind of ['movie', 'tv']) {
    const j = await getJSON(`${DD}/rexxar/api/v2/${kind}/${id}?ck=x`, `${DD}/movie/subject/${id}/`);
    if (j && j.title) {
      const data = {
        genres: (j.genres || []).slice(0, 3),
        countries: (j.countries || []).slice(0, 2),
        year: j.year || '',
        minutes: parseInt((j.durations || [])[0], 10) || 0,
        intro: j.intro || '',
        rate: j.rating && j.rating.value ? String(j.rating.value) : '',
        rateCount: (j.rating && j.rating.count) || 0,
        directors: (j.directors || []).map((x) => x.name).slice(0, 1),
        actors: (j.actors || []).map((x) => x.name).slice(0, 2),
        tags: (j.tags || []).map((x) => (typeof x === 'string' ? x : x && x.name)).filter(Boolean).slice(0, 4),
        isTv: kind === 'tv' || !!j.is_tv
      };
      cacheSet(id, data);
      enrichCache.set(id, data);
      await sleep(300);
      return data;
    }
    await sleep(250);
  }
  return null;
}

/* ---------------- 资源站片名 → 豆瓣条目 ---------------- */
function cleanQuery(title) {
  return String(title || '')
    .replace(/[【\[（(].*?[】\]）)]/g, '')
    .replace(/第[一二三四五六七八九十百0-9]+[季部]/g, '')
    .replace(/(更新至|全)\s*\d+\s*集?/g, '')
    .replace(/\b(HDTV|HD|4K|1080P|中字|国语|粤语|双语)\b/gi, '')
    .trim();
}

const hash = (str) => {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
};

const resolveCache = new Map();
async function searchOnce(q) {
  const f = path.join(CACHE_DIR, 's-' + hash(q) + '.json');
  try {
    const st = fs.statSync(f);
    if (Date.now() - st.mtimeMs < 7 * 86400000) return JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch {}
  let items = [];
  for (let attempt = 0; attempt < 2; attempt++) {
    const j = await getJSON(`${DD}/rexxar/api/v2/search?q=${encodeURIComponent(q)}&count=5`, `${DD}/search/`);
    items = (j && ((j.subjects && j.subjects.items) || (j.contents && j.contents.items))) || [];
    if (items.length) break;
    await sleep(1500 * (attempt + 1));
  }
  if (items.length) {
    try {
      fs.mkdirSync(CACHE_DIR, { recursive: true });
      fs.writeFileSync(f, JSON.stringify(items));
    } catch {}
  }
  return items;
}

async function resolveDouban(title, idByTitle) {
  const key = norm(title);
  if (!key) return null;
  if (resolveCache.has(key)) return resolveCache.get(key);
  const direct = idByTitle.get(key);
  if (direct) {
    const r = { id: direct, title, from: 'charts' };
    resolveCache.set(key, r);
    return r;
  }
  const q = cleanQuery(title);
  if (!q || searchUsed >= 6) return null;
  searchUsed++;
  const items = await searchOnce(q);
  await sleep(700);
  const nq = norm(q);
  for (const it of items) {
    const t = it && it.target;
    if (!t || !t.id || !t.title) continue;
    const nt = norm(t.title);
    if (nt === nq || nt.startsWith(nq) || nq.startsWith(nt) || (nq.length >= 3 && nt.includes(nq))) {
      const r = { id: String(t.id), title: t.title, year: t.year || '', from: 'search' };
      resolveCache.set(key, r);
      return r;
    }
  }
  return null;
}

/* ---------------- 理由生成（确定性模板，不现调模型） ---------------- */
function reasonFor(item, extra) {
  const d = item.enrich;
  const out = [];
  const source = (extra && extra.source) || item.source;
  const episode = (extra && extra.episode) || item.episode;

  if (d && d.intro) out.push(firstClause(d.intro, 20));
  if (d && d.genres.length) {
    const g = d.genres.slice(0, 2).join('·');
    const ppl = wan(d.rateCount);
    const rate = d.rate || item.rate;
    out.push(rate ? (ppl ? `${g}，豆瓣 ${rate}（${ppl}人评）` : `${g}，豆瓣 ${rate}`) : `${g}${d.year ? ' · ' + d.year : ''}`);
  } else if (item.rate) {
    out.push(`豆瓣 ${item.rate}`);
  }

  const g = d ? d.genres.join('') : '';
  if (d && (d.isTv || episode)) out.push(episode ? `${episode}，可以追起来` : '正在更新，适合追');
  else if (d && d.minutes && d.minutes <= 95) out.push(`${d.minutes} 分钟，睡前刚好`);
  else if (d && d.minutes >= 140) out.push(`${d.minutes} 分钟，周末留整块时间`);
  else if (/恐怖|惊悚/.test(g)) out.push('胆子大的深夜看');
  else if (/家庭|儿童/.test(g)) out.push('适合全家一起');

  if (source && !(extra && extra.hideSource)) out.push(`${source}${episode ? '·' + episode : '·已验可播'}`);
  return out.filter(Boolean).slice(0, 3).map((s) => clip(s, 26));
}

/* ---------------- 输入 ---------------- */
const daily = readJSON('daily.json', { items: [] });
const charts = readJSON('charts.json', { lists: {}, subjects: {} });
const hotwords = readJSON('hotwords.json', { items: [] });
const curations = readJSON('curations.json', { weeks: [] });

const subjects = charts.subjects || {};
const lists = charts.lists || {};
const dailyItems = (daily.items || []).slice(0, 24);

const idByTitle = new Map();
for (const id of Object.keys(subjects)) {
  const n = norm(subjects[id].t);
  if (n && !idByTitle.has(n)) idByTitle.set(n, id);
}

const playableTitles = new Set(dailyItems.map((x) => norm(x.title)));
const used = new Set();
const usedTitles = new Set();
function take(id, title) {
  if (title) usedTitles.add(norm(title));
  if (!id || used.has(id)) return false;
  used.add(id);
  return true;
}
const alreadyShown = (id, title) => (id && used.has(id)) || (title && usedTitles.has(norm(title)));

function makeItem({ id, title, cover, rate, extra }) {
  return {
    doubanId: id || '',
    title: String(title || ''),
    cover: normalizeCover(cover),
    rate: String(rate || ''),
    playable: playableTitles.has(norm(title)),
    source: (extra && extra.source) || '',
    episode: (extra && extra.episode) || '',
    reason: [],
    url: (extra && extra.url) || '',
    badge: (extra && extra.badge) || null,
    enrich: null
  };
}
function strip(it) {
  return {
    doubanId: it.doubanId,
    title: it.title,
    cover: it.cover,
    rate: it.rate,
    playable: it.playable !== false,
    source: it.source || '',
    episode: it.episode || '',
    reason: (it.reason || []).slice(0, 3),
    url: it.url || '',
    sid: it.sid || '',
    vid: it.vid || '',
    badge: it.badge || null
  };
}

const sections = [];

/* ---------------- 0. 先把今日可播对到豆瓣 ---------------- */
// 只给前 10 条对豆瓣：够选出主推，也不至于把豆瓣搜到风控
const resolved = [];
for (let i = 0; i < dailyItems.length; i++) {
  const it = dailyItems[i];
  const r = i < 10 ? await resolveDouban(it.title, idByTitle) : null;
  resolved.push({ daily: it, rid: r || null });
}

/* ---------------- 1. 今晚就看它（只从已验可播里选） ---------------- */
const hotMovieIds = new Set((lists.hot_movie && lists.hot_movie.ids) || []);
const hotWords = await fetchHotWords();

for (const r of resolved.slice(0, 8)) r.enrich = r.rid ? await enrich(r.rid.id) : null;

for (const r of resolved) {
  const daysOld = r.daily.time ? Math.max(0, Math.round((Date.now() - new Date(String(r.daily.time).replace(/-/g, '/')).getTime()) / 86400000)) : null;
  const rate = parseFloat((r.enrich && r.enrich.rate) || '') || 0;
  const cnt = (r.enrich && r.enrich.rateCount) || 0;
  const cntFactor = cnt >= 1000 ? Math.min(1, Math.log10(cnt) / 5) : cnt ? Math.max(0.2, Math.log10(cnt) / 3) : 0.6;
  const hotHit = hotWords.some((w) => {
    const n = norm(r.daily.title);
    return n.length >= 2 && norm(w.word).includes(n);
  });
  let score = 30;
  score += (rate / 10) * 30 * cntFactor;
  score += hotHit ? 20 : (r.rid && hotMovieIds.has(r.rid.id)) ? 10 : 0;
  score += daysOld === null ? 10 : daysOld <= 7 ? 20 : daysOld <= 30 ? 10 : 0;
  r.score = Math.round(score);
}
resolved.sort((a, b) => b.score - a.score);
const top = resolved.find((r) => r.enrich && parseFloat(r.enrich.rate) > 0) || resolved[0];
if (top && !top.enrich && top.rid) top.enrich = await enrich(top.rid.id);

if (top) {
  const id = top.rid ? top.rid.id : '';
  take(id, top.daily.title);
  const rate = (top.enrich && top.enrich.rate) || '';
  const it = makeItem({
    id,
    title: top.daily.title,
    cover: (top.enrich && top.enrich.cover) || top.daily.pic,
    rate,
    extra: { source: top.daily.source, episode: top.daily.remarks, url: top.daily.url }
  });
  it.enrich = top.enrich;
  it.reason = reasonFor(it, { source: top.daily.source, episode: top.daily.remarks, hideSource: true });
  if (!top.enrich) it.reason.unshift('今天刚上架，豆瓣还没出分');
  const day = String(top.daily.time || '').slice(5, 10);
  sections.push({
    id: 'today_pick',
    kind: 'pick',
    title: '今晚就看它',
    why: `${day || '今日'} 上线 · ${rate ? '豆瓣 ' + rate + ' · ' : ''}已验可播 ${top.daily.source || ''}`.trim(),
    items: [strip(it)]
  });
}

/* ---------------- 2. 今日上线 ---------------- */
const newItems = [];
for (const r of resolved) {
  if (newItems.length >= LIMIT.new) break;
  const id = r.rid ? r.rid.id : '';
  if (alreadyShown(id, r.daily.title)) continue;
  take(id, r.daily.title);
  const sub = id ? subjects[id] : null;
  const item = makeItem({
    id,
    title: r.daily.title,
    cover: (r.enrich && r.enrich.cover) || (sub && sub.c) || r.daily.pic || '',
    rate: (r.enrich && r.enrich.rate) || (sub && sub.r) || '',
    extra: { source: r.daily.source, episode: r.daily.remarks, url: r.daily.url }
  });
  item.enrich = r.enrich;
  item.reason = reasonFor(item, { source: r.daily.source, episode: r.daily.remarks });
  newItems.push(item);
}
if (newItems.length) {
  /* 「实时」必须是算出来的事实：daily.json 超过 6 小时就不再这么写 */
  const stamp = String(daily.updated || daily.date || '').replace(/\s*\+08$/, '');
  const upMs = Date.parse(stamp.replace(/-/g, '/'));
  const ageH = isFinite(upMs) ? Math.max(0, (Date.now() - upMs) / 3600000) : 999;
  const whyNew =
    ageH <= 6
      ? `实时 · ${stamp.slice(11) || '刚刚'} 已验可播`
      : `截至 ${stamp.slice(5, 16)} · ${Math.round(ageH)} 小时前`;
  sections.push({
    id: 'today_new',
    kind: 'grid',
    title: '今日上线',
    why: whyNew,
    items: newItems.map(strip)
  });
}

/* ---------------- 2.5 今日新短剧（数据来自 shorts.json，与筛选页同一份） ---------------- */
/* 短剧没有豆瓣条目，卡片直接带源站 id，点了进选集 */
const shorts = readJSON('shorts.json', null);
if (shorts && (shorts.recent || (shorts.genres && shorts.genres.length))) {
  const pool = [];
  const seenShort = new Set();
  const grab = (arr, genreLabel) => {
    for (const it of arr || []) {
      if (!it || !it.t || !it.id) continue;
      const k = norm(it.t);
      if (!k || seenShort.has(k)) continue;
      seenShort.add(k);
      pool.push({ ...it, gl: genreLabel || '' });
    }
  };
  grab(shorts.recent, '');
  for (const g of shorts.genres || []) grab(g.items, g.label);
  grab(shorts.manju, 'AI漫剧');

  pool.sort((a, b) => (a.u === b.u ? 0 : a.u > b.u ? -1 : 1));
  /* 按源限流，避免十部全来自同一个源，首页看着像源站列表 */
  const perSrc = new Map();
  const picked = [];
  for (const x of pool) {
    if (picked.length >= LIMIT.shortNew) break;
    const n = perSrc.get(x.s) || 0;
    if (n >= 3) continue;
    perSrc.set(x.s, n + 1);
    picked.push(x);
  }
  if (picked.length) {
    const today = bjDate();
    const fresh = picked.filter((x) => x.u === today).length;
    const srcs = new Set(picked.map((x) => x.s));
    const items = picked.map((x) => {
      const r = makeItem({
        id: '',
        title: x.t,
        cover: x.c,
        rate: '',
        extra: { source: x.s, episode: x.r }
      });
      r.sid = x.s;
      r.vid = x.id;
      r.playable = true;
      r.reason = [clip((x.gl ? x.gl + ' · ' : '') + (x.u ? x.u.slice(5) + ' 更新' : '刚更新'), 24)];
      return strip(r);
    });
    sections.push({
      id: 'short_new',
      kind: 'rail',
      title: '今日新短剧',
      why: `${fresh ? '今日 ' + fresh + ' 部 · ' : ''}${srcs.size} 个源 · ${shorts.date || ''} 抓取`.trim(),
      items
    });
  }
}

/* ---------------- 3. 全网在聊（微博热搜命中 + 豆瓣实时热门） ---------------- */
const hotHits = [];
const seenHot = new Set();
for (const hw of hotwords.items || []) {
  const id = String((hw && hw.doubanId) || '');
  const s = subjects[id];
  if (!id || !s || used.has(id) || seenHot.has(id)) continue;
  seenHot.add(id);
  hotHits.push({ id, title: s.t, cover: normalizeCover(s.c), rate: s.r, hot: 1e6, from: 'weibo', word: hw.word || s.t });
}

if (hotWords.length) {
  const pool = [];
  for (const id of Object.keys(subjects)) {
    const s = subjects[id];
    const n = norm(s.t);
    if (!n || n.length < 2 || !s.r) continue;
    pool.push({ id, title: s.t, cover: normalizeCover(s.c), rate: s.r, n });
  }
  for (const w of hotWords) {
    const wn = norm(w.word);
    if (!wn) continue;
    for (const p of pool) {
      if (!wn.includes(p.n)) continue;
      if (seenHot.has(p.id)) break;
      if (used.has(p.id)) break;
      seenHot.add(p.id);
      hotHits.push({ ...p, hot: w.hot || 0, from: 'weibo', word: w.word });
      break;
    }
  }
}

const realtime = await fetchRealtimeHot();
for (const r of realtime) {
  if (hotHits.length >= LIMIT.hot) break;
  if (used.has(r.id) || seenHot.has(r.id)) continue;
  seenHot.add(r.id);
  hotHits.push({ ...r, hot: (r.rating && r.rating.count) || 0, from: 'douban' });
}

let weiboCount = 0;
let dbCount = 0;
if (hotHits.length) {
  const picked = hotHits.slice(0, LIMIT.hot);
  for (const h of picked) take(h.id);
  const items = picked.map((h) => {
    if (h.from === 'weibo') weiboCount++;
    else dbCount++;
    const item = makeItem({ id: h.id, title: h.title, cover: h.cover || h.cover_url, rate: h.rate || (h.rating && h.rating.value) || '' });
    item.playable = false;
    item.cover = normalizeCover(h.cover || h.cover_url);
    item.reason = h.from === 'weibo' ? [clip('热搜：' + h.word, 24)] : ['豆瓣实时热门'];
    const play = resolved.find((r) => r.daily.title && norm(r.daily.title) === norm(h.title));
    if (play) {
      item.playable = true;
      item.source = play.daily.source || '';
      item.reason = [clip('热搜：' + (h.word || h.title), 22), play.daily.remarks || '站内已可播'];
    }
    return strip(item);
  });
  sections.push({
    id: 'hot_talk',
    kind: 'rail',
    title: '全网在聊',
    why: `${weiboCount ? '微博热搜 ' + weiboCount + ' 部' : ''}${weiboCount && dbCount ? ' · ' : ''}${dbCount ? '豆瓣实时 ' + dbCount + ' 部' : ''} · ${bjStamp().slice(11, 16)} 更新`,
    items
  });
}

/* ---------------- 4. 本周口碑 ---------------- */
const weeklyIds = [].concat(
  ((lists.word_of_mouth && lists.word_of_mouth.ids) || []).slice(0, 16),
  ((lists.top250 && lists.top250.ids) || []).slice(0, 12)
);
const weeklyItems = [];
for (const id of weeklyIds) {
  if (weeklyItems.length >= LIMIT.weekly) break;
  const s = subjects[id];
  if (!s || alreadyShown(id, s.t) || !take(id, s.t)) continue;
  const item = makeItem({ id, title: s.t, cover: s.c, rate: s.r });
  item.enrich = await enrich(id);
  item.reason = reasonFor(item, {});
  weeklyItems.push(item);
}
if (weeklyItems.length) {
  const rates = weeklyItems.map((x) => parseFloat(x.rate)).filter((n) => n > 0);
  const avg = rates.length ? (rates.reduce((a, b) => a + b, 0) / rates.length).toFixed(1) : '';
  sections.push({
    id: 'weekly_word',
    kind: 'rail',
    title: '本周口碑',
    why: `豆瓣口碑榜${avg ? ' · 均分 ' + avg : ''} · ${weeklyItems.length} 部`,
    items: weeklyItems.map(strip)
  });
}

/* ---------------- 5. 海外反响（配了 TMDB_API_KEY 才有这一段） ---------------- */
if (process.env.TMDB_API_KEY) {
  const pool = [].concat(
    ((lists.top250 && lists.top250.ids) || []).slice(0, 20),
    ((lists.hot_movie && lists.hot_movie.ids) || []).slice(0, 10)
  );
  const items = [];
  for (const id of pool) {
    if (items.length >= LIMIT.overseas) break;
    if (used.has(id)) continue;
    const s = subjects[id];
    if (!s) continue;
    const e = await enrich(id);
    if (!e || /中国|香港|台湾/.test((e.countries || []).join(''))) continue;
    const q = new URLSearchParams({ api_key: process.env.TMDB_API_KEY, query: s.t, language: 'zh-CN', include_adult: 'false' });
    const j = await getJSON('https://api.tmdb.org/3/search/movie?' + q, 'https://www.themoviedb.org/');
    const hit = j && Array.isArray(j.results) ? j.results.find((r) => Number(r.vote_count) >= 50) : null;
    await sleep(200);
    if (!hit) continue;
    take(id);
    const item = makeItem({ id, title: s.t, cover: s.c, rate: s.r });
    item.enrich = e;
    item.badge = { type: 'tmdb', text: 'TMDB ' + Number(hit.vote_average).toFixed(1) };
    item.reason = reasonFor(item, {});
    items.push(strip(item));
  }
  if (items.length) {
    sections.push({ id: 'overseas', kind: 'rail', title: '海外反响', why: `TMDB 评分 · ${items.length} 部海外片`, items });
  }
}

/* ---------------- 6. 主题策展 ---------------- */
if (curations.weeks && curations.weeks.length) {
  const c = curations.weeks[dayIndex() % curations.weeks.length];
  const ids = (lists[c.list] && lists[c.list].ids) || [];
  const items = [];
  for (const id of ids) {
    if (items.length >= LIMIT.curation) break;
    const s = subjects[id];
    if (!s || alreadyShown(id, s.t) || !take(id, s.t)) continue;
    const item = makeItem({ id, title: s.t, cover: s.c, rate: s.r });
    item.enrich = await enrich(id);
    item.reason = reasonFor(item, {});
    items.push(item);
  }
  if (items.length) {
    sections.push({ id: 'curation', kind: 'rail', title: c.title, why: c.note || '每周一换', items: items.map(strip) });
  }
}

/* ---------------- 输出 ---------------- */
if (!sections.length) {
  console.error('✗ 一段都没生成，保留旧 feed.json');
  process.exit(1);
}

const out = { date: bjDate(), updated: bjStamp(), source: 'feed.mjs', sections };
fs.writeFileSync(OUT, JSON.stringify(out, null, 0) + '\n');
console.log(
  `✓ remote/feed.json：${sections.length} 段 / ${sections.reduce((n, s) => n + s.items.length, 0)} 部 / 补全 ${enrichUsed} 次 / 搜索 ${searchUsed} 次`
);
for (const s of sections) console.log(`  - ${s.id} ${s.title} ${s.items.length} 部 | ${s.why}`);

/* ---------------- 外部信号 ---------------- */
async function fetchHotWords() {
  const j = await getJSON('https://weibo.com/ajax/statuses/hot_band', 'https://weibo.com/');
  const list = j && j.data && j.data.band_list;
  if (!Array.isArray(list)) {
    console.log('! 微博热搜不可用，跳过微博信号');
    return [];
  }
  const out = list
    .slice(0, 50)
    .map((x) => ({ word: String(x.word || '').trim(), hot: Number(x.raw_hot || x.num || 0) }))
    .filter((x) => x.word.length >= 2);
  console.log(`· 微博热搜 ${out.length} 条`);
  return out;
}

async function fetchRealtimeHot() {
  const j = await getJSON(`${DD}/rexxar/api/v2/subject_collection/movie_real_time_hotest/items?start=0&count=8`, `${DD}/subject_collection/movie_real_time_hotest`);
  const items = (j && j.subject_collection_items) || [];
  return items
    .map((x) => ({
      id: String(x.id || ''),
      title: x.title || '',
      cover: normalizeCover(x.cover_url || x.pic || ''),
      rating: x.rating || null
    }))
    .filter((x) => x.id && x.title);
}

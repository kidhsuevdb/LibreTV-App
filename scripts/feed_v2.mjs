// 生成 remote/feed.json（schema 2）：新片首页只放「已验证可播」的条目。
// 数据源：daily_history.json（7 天滚动池）+ daily.json + shorts.json + charts.json（豆瓣评分）
// 原则：宁可少一段，不塞一条不可播；旧客户端忽略新字段，仍能按 url 直接播。
import fs from 'node:fs';

const DIR = new URL('../remote/', import.meta.url);
const readJSON = (name, fallback) => {
  try {
    return JSON.parse(fs.readFileSync(new URL(name, DIR), 'utf8'));
  } catch {
    return fallback;
  }
};
const norm = (s) => String(s || '').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');
const bj = () => new Date(Date.now() + 8 * 3600 * 1000);
const bjDate = () => bj().toISOString().slice(0, 10);
const bjStamp = () => bj().toISOString().replace('T', ' ').slice(0, 16) + ' +08';
const addDays = (dateStr, n) => {
  const d = new Date(String(dateStr).replace(/-/g, '/') + ' 00:00:00');
  d.setDate(d.getDate() + n);
  const p = (x) => (x < 10 ? '0' + x : '' + x);
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
};
const esc = (s) => String(s == null ? '' : s);

const daily = readJSON('daily.json', { date: '', updated: '', items: [] });
const hist = readJSON('daily_history.json', null);
const charts = readJSON('charts.json', { subjects: {} });
const shorts = readJSON('shorts.json', null);

/* 豆瓣评分只做「同名条目」参考；集数/类型冲突时降置信，客户端不挂评分。 */
const chartByTitle = new Map();
for (const id of Object.keys(charts.subjects || {})) {
  const s = charts.subjects[id];
  const n = norm(s && s.t);
  if (n && !chartByTitle.has(n)) chartByTitle.set(n, { id: id, rate: String(s.r || ''), cover: s.c || '' });
}

/* ---------- 7 天池 ---------- */
let days = hist && hist.days && typeof hist.days === 'object' ? hist.days : {};
if (!Object.keys(days).length && daily.date) days = { [daily.date]: daily.items || [] };

const byTitle = new Map();
for (const day of Object.keys(days).sort()) {
  for (const it of days[day] || []) {
    if (!it || !it.title) continue;
    const eps0 = Array.isArray(it.eps) && it.eps.length ? it.eps : it.url ? [it.url] : [];
    const eps = eps0.filter((u) => /\.m3u8/i.test(String(u)));
    if (!eps.length) continue;
    const n = norm(it.title);
    if (!n) continue;
    const ch = chartByTitle.get(n) || null;
    const rate = String(it.rate || (ch && ch.rate) || '');
    const type = it.type || 'tv';
    const rawLatest = Number(it.latest_index);
    const latest = Math.max(0, Math.min(isFinite(rawLatest) && rawLatest >= 0 ? rawLatest : eps.length - 1, Math.min(eps.length, 240) - 1));
    const item = {
      title: it.title,
      cover: it.pic || (ch && ch.cover) || '',
      source: it.source || '',
      sid: it.source_code || '',
      vid: it.vod_id || '',
      url: eps[0],
      eps: eps.slice(0, 240),
      type: type,
      episode: it.remarks || '',
      remarks: it.remarks || '',
      time: it.time || '',
      first_seen: day,
      updated_at: it.time || '',
      episodes_count: Math.min(eps.length, 240),
      latest_index: Math.min(latest, Math.min(eps.length, 240) - 1),
      is_ongoing: !!it.ongoing || (type === 'tv' || type === 'anime') && /更新至|第\s*\d+\s*集/.test(String(it.remarks || '')) && !/全集|完结/.test(String(it.remarks || '')),
      rating: rate,
      rating_count: 0,
      matchConfidence: ch && rate ? 'high' : rate ? 'medium' : 'low',
      doubanId: (ch && ch.id) || it.doubanId || '',
      action: 'play'
    };
    const prev = byTitle.get(n);
    if (!prev || String(item.time) > String(prev.time)) byTitle.set(n, item);
  }
}
const pool = Array.from(byTitle.values()).sort((a, b) => String(b.time).localeCompare(String(a.time)));

const today = bjDate();
const used = new Set();
function take(arr, n) {
  const out = [];
  for (const it of arr) {
    if (out.length >= n) break;
    const k = norm(it.title);
    if (!k || used.has(k)) continue;
    used.add(k);
    out.push(it);
  }
  return out;
}
const typeLabel = (t) => (t === 'movie' ? '电影' : t === 'anime' ? '动漫' : t === 'tv' ? '剧集' : t === 'short' ? '短剧' : '');
function reasonOf(it) {
  const r = [];
  if (it.episode) r.push(it.episode);
  if (it.type) r.push(typeLabel(it.type));
  if (it.rating) r.push('豆瓣 ' + it.rating);
  return r.filter(Boolean).slice(0, 3);
}
function strip(it) {
  return {
    doubanId: it.doubanId || '',
    title: it.title,
    cover: it.cover || '',
    rate: it.rating || '',
    playable: true,
    source: it.source || '',
    episode: it.episode || '',
    reason: reasonOf(it),
    url: it.url || '',
    eps: it.eps || [],
    /* 4.3.0 客户端看到 sid+vid 会当短剧；普通条目用 source_code/vod_id 传，
       避免旧包把正片误送进短剧库。短剧条目在下面单独保留 sid/vid。 */
    sid: '',
    vid: '',
    source_code: it.sid || '',
    vod_id: it.vid || '',
    type: it.type || 'tv',
    action: 'play',
    first_seen: it.first_seen || '',
    updated_at: it.updated_at || '',
    episodes_count: it.episodes_count || 1,
    latest_index: it.latest_index || 0,
    is_ongoing: !!it.is_ongoing,
    rating: it.rating || '',
    rating_count: it.rating_count || 0,
    matchConfidence: it.matchConfidence || 'low',
    badge: null
  };
}

const sections = [];
const todayItems = pool.filter((x) => x.first_seen === today);
const latestDay = Object.keys(days).sort().pop() || today;
const fallbackToday = pool.filter((x) => x.first_seen === latestDay);
const sourceToday = todayItems.length ? todayItems : fallbackToday;

/* 1. 今晚就看它：评分 + 更新速度 + 连载加权 */
function heroScore(x) {
  return (parseFloat(x.rating) || 0) * 10
    + (x.type === 'movie' ? 8 : 0)
    + ((Number(x.episodes_count) || 1) <= 2 ? 5 : 0)
    + (x.is_ongoing ? 2 : 0)
    + (x.title ? 0 : -99);
}
const heroPool = sourceToday.filter((x) => (Number(x.episodes_count) || 1) <= 30);
const scored = (heroPool.length ? heroPool : sourceToday).slice().sort((a, b) => heroScore(b) - heroScore(a));
const hero = take(scored, 1)[0];
if (hero) {
  const day = String(hero.first_seen || '').slice(5, 10) || '今日';
  sections.push({
    id: 'today_pick',
    kind: 'pick',
    title: '今晚就看它',
    why: `${day} 上线 · ${hero.rating ? '豆瓣 ' + hero.rating + ' · ' : ''}已验可播 ${hero.source || ''}`.trim(),
    items: [strip(hero)]
  });
}

/* 2. 新番：先给动漫留位，避免被今日/追更吃光（不足 6 部客户端隐藏） */
const anime = take(pool.filter((x) => x.type === 'anime'), 8);

/* 3. 今日上线：当天可播，Grid */
const todayNew = take(sourceToday, 12);
if (todayNew.length) {
  const stamp = String(daily.updated || daily.date || '').replace(/\s*\+08$/, '');
  sections.push({
    id: 'today_new',
    kind: 'grid',
    title: '今日上线',
    why: `实时 · ${stamp.slice(11) || '刚刚'} 已验可播 ${todayNew.length} 部`,
    items: todayNew.map(strip)
  });
}

/* 3. 本周新片：过去 7 天，排除今天已出现 */
const weekFrom = addDays(today, -6);
const week = take(pool.filter((x) => x.first_seen >= weekFrom && x.first_seen < today), 12);
if (week.length) {
  sections.push({
    id: 'this_week',
    kind: 'rail',
    title: '本周新片',
    why: `过去 7 天 · 除今日外 ${week.length} 部`,
    items: week.map(strip)
  });
}

/* 4. 新剧追更：连载中，按更新时间排 */
const ongoing = take(pool.filter((x) => x.is_ongoing && (x.type === 'tv' || x.type === 'anime')), 10);
if (ongoing.length) {
  const latest = ongoing.reduce((m, x) => Math.max(m, Number(x.latest_index) || 0), 0);
  sections.push({
    id: 'ongoing',
    kind: 'rail',
    title: '新剧追更',
    why: `连载中 · 最晚更新至第 ${latest + 1} 集`,
    items: ongoing.map(strip)
  });
}

/* 5. 口碑新片：豆瓣 7.5+ */
const quality = take(pool.filter((x) => (parseFloat(x.rating) || 0) >= 7.5), 8);
if (quality.length) {
  sections.push({
    id: 'quality',
    kind: 'rail',
    title: '口碑新片',
    why: `豆瓣 7.5+ · 可播 ${quality.length} 部`,
    items: quality.map(strip)
  });
}


/* 6. 新番速递：动漫单独一栏 */
if (anime.length) {
  sections.push({
    id: 'anime',
    kind: 'rail',
    title: '新番速递',
    why: `新番/动漫 · ${anime.length} 部`,
    items: anime.map(strip)
  });
}

/* 7. 新短剧：与筛选页同一份 shorts.json */
if (shorts && (shorts.recent || (shorts.genres && shorts.genres.length))) {
  const seenShort = new Set();
  const poolShort = [];
  const grab = (arr) => {
    for (const it of arr || []) {
      if (!it || !it.t || !it.id) continue;
      const k = norm(it.t);
      if (!k || seenShort.has(k)) continue;
      seenShort.add(k);
      poolShort.push(it);
    }
  };
  grab(shorts.recent);
  for (const g of shorts.genres || []) grab(g.items);
  grab(shorts.manju);
  poolShort.sort((a, b) => String(b.u || '').localeCompare(String(a.u || '')));
  const perSrc = new Map();
  const pickedShort = [];
  for (const x of poolShort) {
    if (pickedShort.length >= 10) break;
    const n = perSrc.get(x.s) || 0;
    if (n >= 3) continue;
    perSrc.set(x.s, n + 1);
    pickedShort.push(x);
  }
  if (pickedShort.length) {
    const fresh = pickedShort.filter((x) => x.u === today).length;
    sections.push({
      id: 'short_new',
      kind: 'rail',
      title: '新短剧',
      why: `${fresh ? '今日 ' + fresh + ' 部 · ' : ''}${new Set(pickedShort.map((x) => x.s)).size} 个源 · ${shorts.date || ''} 抓取`.trim(),
      items: pickedShort.map((x) => ({
        doubanId: '',
        title: x.t,
        cover: x.c || '',
        rate: '',
        playable: true,
        source: x.s || '',
        episode: x.r || '',
        reason: [x.y ? String(x.y) : '', x.u ? String(x.u).slice(5) + ' 更新' : '刚更新'].filter(Boolean),
        url: '',
        eps: [],
        sid: x.s || '',
        vid: String(x.id || ''),
        type: 'short',
        action: 'short',
        first_seen: x.u || '',
        updated_at: x.u || '',
        episodes_count: 0,
        latest_index: 0,
        is_ongoing: false,
        rating: '',
        rating_count: 0,
        matchConfidence: 'high',
        badge: null
      }))
    });
  }
}

const out = {
  schema: 2,
  date: today,
  updated: daily.updated || bjStamp(),
  source: 'feed_v2.mjs',
  sections
};
fs.writeFileSync(new URL('feed.json', DIR), JSON.stringify(out, null, 2) + '\n');

const report = {
  schema: 2,
  date: today,
  updated: out.updated,
  pool: pool.length,
  sections: sections.reduce((a, s) => ((a[s.id] = s.items.length), a), {}),
  playable: sections.reduce((a, s) => a + (s.id === 'short_new' ? 0 : s.items.length), 0),
  short: sections.find((s) => s.id === 'short_new')?.items.length || 0
};
fs.writeFileSync(new URL('feed_report.json', DIR), JSON.stringify(report, null, 2) + '\n');
console.log('✓ feed.json schema=2', JSON.stringify(report.sections));

// 每天生成 remote/daily.json：取各源最新入库，实测 m3u8 能取到流才收录
import fs from 'node:fs';

const UA = 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36';
const MAX_ITEMS = 24;
const PER_SOURCE = 12;
// 短剧/漫剧/综艺/体育 这类流水线内容不进推送
const BLOCK = ['短剧', '漫剧', '体育', '解说', '综艺', '预告', '花絮'];
const TAIL = /(短剧|漫剧|综艺|体育|解说)$/;

const cfg = JSON.parse(fs.readFileSync(new URL('../remote/sources.json', import.meta.url), 'utf8'));
const sources = (cfg.sources || []).filter(s => s && s.url);

// 源站偶尔给出 Google 缩略图、带 &amp; 的坏地址；这种图在国内必打不开，直接丢掉让前端显示占位
function cleanPic(u) {
  let s = String(u || '').trim();
  if (!s) return '';
  s = s.replace(/&amp;/g, '&').replace(/&quot;/g, '"');
  if (!/^https?:\/\//i.test(s)) return '';
  if (/(gstatic|googleusercontent|google\.com|encrypted-tbn)/i.test(s)) return '';
  return s;
}

function normTitle(s) {
  return String(s || '').replace(/\s+/g, ' ').replace(/[|]/g, ' ').trim();
}
function typeOf(v) {
  return [v.type_name, v.vod_class, v.vod_sub].filter(Boolean).join(' ');
}
function withQuery(base, q) {
  return base + (base.includes('?') ? '&' : '?') + q;
}
// sources.json 里可能是裸域名（App 搜索会自己拼 API 路径），也可能带完整路径；
// 这里统一补成可用的接口地址，两种写法都能跑。
function apiEndpoint(u) {
  const s = String(u || '').trim().replace(/\/+$/, '');
  if (/api\.php|json\.html|\/provide\//i.test(s)) return s;
  return s + '/api.php/provide/vod/';
}
async function fetchText(url, ms = 15000) {
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), ms);
  try {
    const r = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json,text/plain,*/*' }, signal: c.signal });
    clearTimeout(t);
    if (!r.ok) return null;
    return await r.text();
  } catch { clearTimeout(t); return null; }
}
async function playable(u) {
  if (!/\.m3u8/i.test(u)) return false;
  const txt = await fetchText(u, 12000);
  if (!txt || !/#EXTM3U/.test(txt)) return false;
  if (/#EXT-X-STREAM-INF/.test(txt)) {
    const variant = txt.split('\n').map(l => l.trim()).find(l => l && !l.startsWith('#'));
    if (!variant) return false;
    const vurl = new URL(variant, u).href;
    const vtxt = await fetchText(vurl, 12000);
    return !!vtxt && /#EXTM3U/.test(vtxt);
  }
  return true;
}

const picked = [];
const seen = new Set();
const normalPool = [];
const fallbackPool = [];

for (const s of sources) {
  const raw = await fetchText(withQuery(apiEndpoint(s.url), 'ac=videolist&pg=1'));
  if (!raw) { console.log(`✗ ${s.name} 接口无响应`); continue; }
  let list = [];
  try { list = (JSON.parse(raw.replace(/^\uFEFF/, '')).list) || []; } catch { console.log(`✗ ${s.name} 非 JSON`); continue; }
  list.sort((a, b) => String(b.vod_time || '').localeCompare(String(a.vod_time || '')));
  let n = 0, f = 0;
  for (const v of list.slice(0, 40)) {
    const title0 = normTitle(v.vod_name);
    if (!title0) continue;
    const blob = typeOf(v) + ' ' + title0;
    const rec = { v, source: s.name, sourceId: s.id, title: title0 };
    if (BLOCK.some(k => blob.includes(k))) { if (f++ < 6) fallbackPool.push(rec); }
    else if (n++ < 10) normalPool.push(rec);
  }
}


function typeOfItem(v) {
  const blob = [v.type_name, v.vod_class, v.vod_sub, v.vod_name].filter(Boolean).join(' ');
  if (/动漫|动画|番剧|国漫|日漫|新番/.test(blob)) return 'anime';
  if (/短剧|漫剧/.test(blob)) return 'short';
  if (/电视剧|剧集|连续剧|国产剧|美剧|韩剧|日剧|港剧|台剧|综艺|纪录片/.test(blob)) return 'tv';
  if (/电影|影片|片/.test(blob)) return 'movie';
  return 'tv';
}
function ongoingOf(remarks, type) {
  if (type !== 'tv' && type !== 'anime') return false;
  const r = String(remarks || '');
  if (!r) return false;
  if (/全集|完结|已完结/.test(r)) return false;
  return /更新至|连载|第\s*\d+\s*集/.test(r);
}
function scoreOf(v) {
  const n = parseFloat(String(v.vod_score || '').replace(/[^0-9.]/g, ''));
  return isFinite(n) ? n : 0;
}

const perSource = {};
const PER_SOURCE_CAP = 5;
async function take(rec) {
  if (picked.length >= MAX_ITEMS) return;
  if ((perSource[rec.source] || 0) >= PER_SOURCE_CAP) return;
  const v = rec.v;
  let title = normTitle(v.vod_name).replace(TAIL, '').trim();
  if (!title || seen.has(title)) return;
  // 有些源第一组是分享页：在所有线路里挑 m3u8 最多的一组
  const groups = String(v.vod_play_url || '').split('$$$').map(function (g) {
    return g.split('#').map(function (x) { return x.split('$'); })
      .filter(function (p) { return p.length > 1 && /^https?:/.test(p[1]); })
      .map(function (p) { return p[1]; });
  }).filter(function (eps) { return eps.length; });
  const withM3u8 = groups.map(function (eps) {
    return { eps: eps, n: eps.filter(function (u) { return /\.m3u8/i.test(u); }).length };
  }).filter(function (g) { return g.n > 0; }).sort(function (a, b) { return b.n - a.n; });
  const url = withM3u8.length
    ? withM3u8[0].eps.find(function (u) { return /\.m3u8/i.test(u); })
    : (groups.length ? groups[0][0] : '');
  if (!url || !(await playable(url))) return;
  seen.add(title);
  perSource[rec.source] = (perSource[rec.source] || 0) + 1;
  const epsRaw = withM3u8.length ? withM3u8[0].eps : (groups.length ? groups[0] : []);
  const eps = (epsRaw || []).filter(function (u) { return /\.m3u8/i.test(u); });
  const type = typeOfItem(v);
  const remarks = String(v.vod_remarks || '');
  picked.push({
    title,
    source: rec.source,
    source_code: String(rec.sourceId || ''),
    vod_id: String(v.vod_id || ''),
    url,
    eps,
    pic: cleanPic(v.vod_pic),
    time: String(v.vod_time || '').slice(0, 16),
    remarks,
    type,
    year: String(v.vod_year || ''),
    rate: scoreOf(v) ? String(scoreOf(v)) : '',
    ongoing: ongoingOf(remarks, type),
    episodes_count: eps.length,
    latest_index: eps.length ? eps.length - 1 : 0
  });
  console.log(`✓ ${rec.source} | ${title} | ${String(v.vod_time || '').slice(0, 10)}`);
}

// 第一轮：只要正片/剧集/动漫
for (const rec of normalPool) await take(rec);
// 第二轮：实在不够再用短剧/综艺补位
if (picked.length < MAX_ITEMS) {
  console.log(`\n正片只凑到 ${picked.length} 条，用其他类型补位…`);
  for (const rec of fallbackPool) await take(rec);
}

// 抓得太少说明链路有问题：不覆盖上一版数据，并让工作流显示失败
if (picked.length < 3) {
  console.error(`✗ 只抓到 ${picked.length} 条，判定为生成失败，保留上一版 remote/daily.json`);
  process.exit(1);
}

// 统一用北京时间：cron 在 UTC 23:00 跑，用 UTC 会把日期算成前一天
const now = new Date();
const bj = new Date(now.getTime() + 8 * 3600 * 1000);
const out = {
  date: bj.toISOString().slice(0, 10),
  updated: bj.toISOString().replace('T', ' ').slice(0, 16) + ' +08',
  count: picked.length,
  items: picked
};
fs.writeFileSync(new URL('../remote/daily.json', import.meta.url), JSON.stringify(out, null, 2) + '\n');

/* 7 天滚动池：首页「本周新片 / 新剧追更 / 口碑 / 新番」都从这里取。
   同一天跑两次时按 source_code+title 合并，保留最新一条。 */
const HISTORY = new URL('../remote/daily_history.json', import.meta.url);
let hist = { updated: '', days: {} };
try { hist = JSON.parse(fs.readFileSync(HISTORY, 'utf8')); } catch (e) { hist = { updated: '', days: {} }; }
if (!hist.days || typeof hist.days !== 'object') hist.days = {};
const prevDay = Array.isArray(hist.days[out.date]) ? hist.days[out.date] : [];
const dayMap = new Map();
for (const it of prevDay.concat(picked)) {
  if (!it || !it.title) continue;
  if (!Array.isArray(it.eps) || !it.eps.length) continue;
  dayMap.set(String(it.source_code || '') + '|' + String(it.title), it);
}
hist.days[out.date] = Array.from(dayMap.values());
const dayKeys = Object.keys(hist.days).sort();
while (dayKeys.length > 9) delete hist.days[dayKeys.shift()];
hist.updated = out.updated;
fs.writeFileSync(HISTORY, JSON.stringify(hist, null, 2) + '\n');
console.log(`\n共 ${picked.length} 条 -> remote/daily.json；7 天池 ${Object.keys(hist.days).length} 天`);

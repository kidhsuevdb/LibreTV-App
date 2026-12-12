// 每天抓网页站的目录，合并成 remote/web_catalog.json
// 只抓列表页（标题/海报/年份/分类），不碰播放页。
// 站点改版或打不开时保留旧文件，不让工作流把片库清空。
import fs from 'node:fs';

const UA = 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36';
const CAP = 1000;          // 每个站最多收多少部
const MAX_PAGES = 60;      // 每个分类最多翻多少页
const TIMEOUT = 15000;
const OUT = new URL('../remote/web_catalog.json', import.meta.url);

// 第一版只接 maccms 站（麦田）。Omofun/dmtt 是自研站，等单独适配器。
const SITES = [
  { name: '麦田影院', base: 'https://www.mtyy1.com', kind: 'maccms' },
  { name: '77dpw', base: 'https://www.77dpw.vip', kind: 'maccms' },
  { name: '4K片库', base: 'https://4k01.pianku.online', kind: 'maccms' }
];

function log() {
  console.log.apply(console, ['[webcat]'].concat([].slice.call(arguments)));
}

async function fetchText(url, ms = TIMEOUT) {
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), ms);
  try {
    const r = await fetch(url, {
      headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml,*/*' },
      signal: c.signal
    });
    clearTimeout(t);
    if (!r.ok) return null;
    return await r.text();
  } catch {
    clearTimeout(t);
    return null;
  }
}

function stripTags(s) {
  return String(s || '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
}

function classify(label) {
  const t = String(label || '');
  if (/短剧/.test(t)) return 'short';
  if (/漫剧/.test(t)) return 'manju';
  if (/综艺/.test(t)) return 'variety';
  if (/动漫|动画/.test(t)) return 'tv';
  if (/电影|片/.test(t)) return 'movie';
  if (/电视剧|连续剧|剧/.test(t)) return 'tv';
  return '';
}

function extractCats(html, base) {
  const out = [];
  const seen = {};
  const re = /<a[^>]+href="([^"]*\/vod(?:show|type)\/[^"]+)"[^>]*>([\s\S]{0,120}?)<\/a>/g;
  let m;
  while ((m = re.exec(html))) {
    const href = m[1];
    const label = stripTags(m[2]);
    const k = classify(label);
    if (!k) continue;
    const key = k;
    if (seen[key]) continue;
    seen[key] = 1;
    // 首页里大多是相对路径，直接拿去 fetch 会解析失败
    let abs = href;
    try { abs = new URL(href, base).href; } catch (e) {}
    out.push({ k: k, label: label, href: abs, page: 1 });
  }
  return out;
}

function pageUrl(cat, n) {
  let h = cat.href;
  if (n <= 1) return h;
  if (/--------1---\.html/.test(h)) return h.replace('--------1---.html', '--------' + n + '---.html');
  if (/\/vodtype\/\d+\.html/.test(h)) return h.replace(/\.html$/, '-' + n + '.html');
  if (/\/vodshow\/\d+\.html/.test(h)) return h.replace(/\.html$/, '-' + n + '.html');
  return h;
}

function extractItems(html, base) {
  const out = [];
  const seen = {};
  const anchors = [];
  const re = /href="([^"]*voddetail\/(\d+)\.html[^"]*)"/g;
  let m;
  while ((m = re.exec(html))) anchors.push({ id: m[2], at: m.index });
  for (let i = 0; i < anchors.length; i++) {
    const id = anchors[i].id;
    if (seen[id]) continue;
    seen[id] = 1;
    const next = anchors[i + 1] ? anchors[i + 1].at : html.length;
    const block = html.slice(anchors[i].at, Math.min(next, anchors[i].at + 1400));
    let title = '';
    let tm = block.match(/title="([^"]{1,120})"/) || block.match(/alt="([^"]{1,120})"/);
    if (tm) title = tm[1];
    if (!title) {
      tm = block.match(/<h[34][^>]*>([\s\S]{1,200}?)<\/h[34]>/);
      if (tm) title = stripTags(tm[1]);
    }
    if (!title) {
      tm = block.match(/>([^<>]{2,60})<\/a>/);
      if (tm) title = stripTags(tm[1]);
    }
    title = String(title || '').replace(/&amp;/g, '&').trim();
    if (!title || title.length < 2) continue;
    // 封面常是 data-src，且地址不一定带扩展名；base64 占位图跳过
    let pic = '';
    const picM = block.match(/data-(?:original|src)="([^"]+)"/i) || block.match(/src="([^"]+\.(?:jpg|jpeg|png|webp)[^"]*)"/i);
    if (picM && !/^data:/i.test(picM[1])) pic = picM[1];
    const yearM = block.match(/public-prt[^>]*>\s*((?:19|20)\d{2})\s*</) || block.match(/(19|20)\d{2}/);
    const year = yearM ? (yearM[1] && yearM[1].length === 4 ? yearM[1] : yearM[0]) : '';
    out.push({ id, t: title, c: pic, y: year, u: '' });
  }
  return out;
}

function normalizeItem(it, k) {
  return {
    t: String(it.t || '').trim(),
    y: String(it.y || ''),
    c: String(it.c || ''),
    k: k,
    id: String(it.id || ''),
    u: ''
  };
}

function typeToK(typeName, className) {
  const t = String(typeName || '') + ' ' + String(className || '');
  if (/短剧/.test(t)) return 'short';
  if (/漫剧/.test(t)) return 'manju';
  if (/综艺/.test(t)) return 'variety';
  if (/动漫|动画/.test(t)) return 'tv';
  if (/电影|片/.test(t)) return 'movie';
  if (/电视剧|连续剧|剧/.test(t)) return 'tv';
  return '';
}

// maccms 站多半带采集接口；有接口就别去啃分类页 HTML。
async function crawlApi(site) {
  const items = [], seen = {};
  for (let pg = 1; pg <= 60 && items.length < CAP; pg++) {
    const url = site.base + '/api.php/provide/vod/?ac=videolist&pg=' + pg;
    const txt = await fetchText(url);
    log(site.name, 'api', pg, txt ? ('len ' + txt.length) : 'FAIL');
    if (!txt) break;
    let j = null;
    try { j = JSON.parse(txt.replace(/^\uFEFF/, '')); } catch (e) { log('api 非 JSON', txt.slice(0, 80)); break; }
    const list = (j && j.list) || [];
    if (!list.length) break;
    for (const v of list) {
      const t = String(v.vod_name || '').trim();
      if (!t) continue;
      const y = String(v.vod_year || '');
      const key = (t + '|' + y).toLowerCase().replace(/\s+/g, '');
      if (seen[key]) continue;
      seen[key] = 1;
      const k = typeToK(v.type_name, v.vod_class) || 'tv';
      items.push({ t, y, c: String(v.vod_pic || ''), k, id: String(v.vod_id || ''), u: String(v.vod_time || '').slice(0, 10) });
      if (items.length >= CAP) break;
    }
  }
  return items;
}

async function crawlSite(site) {
  const viaApi = await crawlApi(site);
  log(site.name, '接口合计', viaApi.length);
  if (viaApi.length >= 20) return viaApi;

  const home = await fetchText(site.base + '/');
  if (!home) { log(site.name, '首页打不开，跳过'); return []; }
  const cats = extractCats(home, site.base);
  log(site.name, '分类', cats.map(c => c.label + ':' + c.k).join(' | ') || '（没认出来）');
  if (!cats.length) return [];

  const items = [], seen = {};
  for (const cat of cats) {
    if (items.length >= CAP) break;
    let empty = 0;
    for (let n = 1; n <= MAX_PAGES && items.length < CAP; n++) {
      const url = pageUrl(cat, n);
      const html = await fetchText(url);
      const links = html ? (html.match(/voddetail\//g) || []).length : -1;
      log(site.name, cat.label, 'page', n, 'html', html ? html.length : 'FAIL', 'detailLinks', links);
      if (html && !links) log('sample', String(html).replace(/\s+/g, ' ').slice(0, 500));
      if (!html) { empty++; if (empty >= 2) break; continue; }
      const list = extractItems(html, site.base);
      if (!list.length) { empty++; if (empty >= 2) break; continue; }
      const before = items.length;
      for (const it of list) {
        const norm = (it.t + '|' + it.y).toLowerCase().replace(/\s+/g, '');
        if (seen[norm]) continue;
        seen[norm] = 1;
        items.push(normalizeItem(it, cat.k));
        if (items.length >= CAP) break;
      }
      log(site.name, cat.label, 'page', n, 'items', items.length);
      // 站点翻到上限后会把最后一页重复返回：整页都是已收条目就停
      if (items.length === before) { empty++; if (empty >= 2) break; } else { empty = 0; }
    }
  }
  return items;
}

async function main() {
  const all = [];
  const stats = [];
  for (const site of SITES) {
    const t0 = Date.now();
    let items = [];
    let err = '';
    try {
      items = await crawlSite(site);
      log(site.name, '合计', items.length);
    } catch (e) {
      err = String((e && e.message) || 'error').slice(0, 120);
      log(site.name, '失败', err);
    }
    stats.push({
      name: site.name,
      base: site.base,
      ok: items.length >= 20,
      count: items.length,
      ms: Date.now() - t0,
      err: err
    });
    all.push.apply(all, items);
  }
  if (all.length < 20) {
    log('抓到', all.length, '条，太少，保留旧文件');
    return;
  }
  const payload = {
    at: new Date().toISOString(),
    version: 2,
    note: '网页站目录：只收标题/海报/年份/形态，不抓播放页。sites 是本次抓取结果，items 为空时客户端要说“还没抓到”。',
    sites: stats,
    items: all.slice(0, CAP * SITES.length)
  };
  fs.writeFileSync(OUT, JSON.stringify(payload));
  log('写入', OUT.pathname || 'remote/web_catalog.json', all.length, '条');
}

main().catch(e => { log('整体失败', e && e.message); });

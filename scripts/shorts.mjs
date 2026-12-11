// 生成 remote/shorts.json：短剧 / AI漫剧 的每日快照（筛选页「短剧」「AI漫剧」两格）。
// 设计见 maintenance/61-短剧与漫剧分层-规格.md
//
// 为什么单独一份：
//   豆瓣没有 AI漫剧 这个条目（实测 0 条），「短剧」tag 只有 20 条且混着普通剧。
//   这两个类目只存在于资源站的分类库里，所以只能按 type_id 去源站抓。
//
// 规则（用户 2026-12-11 定）：
//   1. 短剧 = 真人短剧，与 AI漫剧 分开；源站本来就是两个类目，不靠猜
//   2. 短剧二级题材照源站 8 个，各源叫法不同，这里做一张归一表
//   3. 每个题材存 200 条，AI漫剧 300 条
//   4. 同一部剧多源都有时，留集数最全、更新时间最近的
//   5. 擦边短剧 / 伦理 / 里番 一律不抓
import fs from 'node:fs';

const OUT = new URL('../remote/shorts.json', import.meta.url);
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36';

const PER_GENRE = 240;
const PER_MANJU = 600;
const PER_RECENT = 240;      // 父类「短剧」只给「全部」用
// 每源配额：防止更新勤的几个站把名额吃满（2026-12-11 定）
const SRC_GENRE = 40;
const SRC_MANJU = 60;
const SRC_RECENT = 40;
const PAGES_PER_SOURCE = 5; // 每个源每类抓 5 页（100 条）：只有红牛/无尽两个大源有题材，再多页都是重复
const PAGES_MANJU = 6;       // 漫剧条目少，多抓几页才够 300
const CONCURRENCY = 4;

/* 源站：只列有短剧/漫剧分类的。key 与客户端 config.js 的源 key 对齐 */
const SOURCES = [
  { key: 'mdzy', api: 'https://www.mdzyapi.com' },
  { key: 'hongniu', api: 'https://www.hongniuzy2.com' },
  { key: 'jyzy', api: 'https://jyzyapi.com' },
  { key: 'guangsu', api: 'https://api.guangsuapi.com' },
  { key: 'huya', api: 'https://www.huyaapi.com' },
  { key: 'hhzy', api: 'https://hhzyapi.com' },
  { key: 'subo', api: 'https://subocj.com' },
  { key: 'iqiyi', api: 'https://iqiyizyapi.com' },
  { key: 'wujin', api: 'https://api.wujinapi.com' }, // .me 被 Cloudflare 挑战，.com 正常
  { key: 'zuid', api: 'https://api.zuidapi.com' },
  { key: 'baidu', api: 'https://api.apibdzy.com' },
  // 360资源：爽文短剧里混着大量漫剧（名字带「漫剧/AI」），抓回来按名字分流
  { key: 'zy360', api: 'https://360zy.com', split: true }
];

/* 题材归一：各源 class 名不一致，这里统一到一个 key */
const GENRES = [
  { key: 'gufeng', label: '古装仙侠', names: ['古装仙侠', '仙侠'] },
  { key: 'dushi', label: '现代都市', names: ['现代都市'] },
  { key: 'chuanyue', label: '年代穿越', names: ['穿越年代', '年代穿越'] },
  { key: 'zongcai', label: '言情总裁', names: ['言情总裁'] },
  { key: 'minguo', label: '重生民国', names: ['重生民国'] },
  { key: 'shuangju', label: '反转爽剧', names: ['反转爽剧'] },
  { key: 'xuanyi', label: '脑洞悬疑', names: ['脑洞悬疑'] },
  { key: 'nvyu', label: '女频恋爱', names: ['女频恋爱'] }
];

/* 短剧总池（无题材细分的源，只有父类） */
const SHORT_PARENT = ['短剧', '爽文短剧', 'ai短剧'];
/* AI漫剧：部分源叫「漫剧」 */
const MANJU = ['AI漫剧', '漫剧'];
/* 明确排除：成人向，不进任何类别 */
const BANNED = /擦边|伦理|里番|三级|写真|两性|韩国伦理|西方伦理|日本伦理/;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const norm = (s) => String(s || '').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');

async function getJSON(url, ms = 12000) {
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), ms);
  try {
    const r = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: c.signal });
    if (!r.ok) return null;
    return JSON.parse((await r.text()).replace(/^\uFEFF/, ''));
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

/* 一个源有哪些类：name -> type_id */
async function classMap(api) {
  for (const path of ['/api.php/provide/vod/?ac=list', '/?ac=list']) {
    const d = await getJSON(api + path);
    const cls = (d && d.class) || [];
    if (!cls.length) continue;
    const map = new Map();
    for (const c of cls) {
      const name = String(c.type_name || c.type || '').trim();
      const id = c.type_id != null ? c.type_id : c.type;
      if (name && id != null) map.set(name, String(id));
    }
    return map;
  }
  return null;
}

/* 封面归一：只要 https 字符串 */
function cover(raw) {
  let s = String(raw == null ? '' : raw).trim().replace(/&amp;/gi, '&');
  if (s.startsWith('//')) s = 'https:' + s;
  if (!/^https?:\/\//i.test(s)) return '';
  if (/^http:\/\//i.test(s)) s = 'https://' + s.slice(7);
  return s;
}

/* 集数：从「全集完结」「更新至 80 集」「全 120 集」里解出数字，用于挑最全的源 */
function episodes(remarks) {
  const s = String(remarks || '');
  let m = /(\d{2,4})\s*集/.exec(s);
  if (m) return +m[1];
  m = /全\s*(\d{1,4})/.exec(s);
  if (m) return +m[1];
  if (/完结|全集/.test(s)) return 9999;
  return 0;
}

function makeKey(vod) {
  return norm(vod.vod_name);
}

function shape(vod, srcKey, genreKey) {
  return {
    id: String(vod.vod_id || ''),
    t: String(vod.vod_name || '').trim(),
    c: cover(vod.vod_pic),
    y: String(vod.vod_year || '').slice(0, 4),
    r: String(vod.vod_remarks || '').slice(0, 16),
    u: String(vod.vod_time || '').slice(0, 10),
    s: srcKey,
    g: genreKey || ''
  };
}

/* 抓一个源的某个类，最多 PAGES 页 */
async function fetchClass(src, typeId, genreKey, pages) {
  const maxPages = pages || PAGES_PER_SOURCE;
  const out = [];
  for (let pg = 1; pg <= maxPages; pg++) {
    const d = await getJSON(`${src.api}/api.php/provide/vod/?ac=videolist&t=${typeId}&pg=${pg}`);
    const list = (d && d.list) || [];
    if (!list.length) break;
    for (const v of list) {
      if (!v || !v.vod_name) continue;
      const item = shape(v, src.key, genreKey);
      if (!item.t || BANNED.test(v.type_name || '')) continue;
      out.push(item);
    }
    if (list.length < 20) break;
    await sleep(150);
  }
  return out;
}

/* 合并 + 去重：同名留集数最全，再留更新最近的 */
function merge(list, cap, perSrc) {
  const best = new Map();
  for (const it of list) {
    const k = norm(it.t);
    if (!k) continue;
    const prev = best.get(k);
    if (!prev) {
      best.set(k, it);
      continue;
    }
    const a = episodes(it.r), b = episodes(prev.r);
    const keep = (a > b || (a === b && it.u > prev.u)) ? it : prev;
    const drop = keep === it ? prev : it;
    // 同名多源：留一条主记录，其余源记进 a（备选），客户端按本机可达性挑
    if (keep !== prev) keep.a = (prev.a || []).slice();
    keep.a = keep.a || [];
    if (keep.s !== drop.s && keep.a.length < 4 && !keep.a.some((x) => x.s === drop.s)) {
      keep.a.push({ s: drop.s, id: drop.id });
    }
    best.set(k, keep);
  }
  const arr = Array.from(best.values());
  arr.sort((x, y) => (y.u > x.u ? 1 : y.u < x.u ? -1 : 0));
  if (!perSrc) return arr.slice(0, cap);
  const out = [];
  const used = {};
  for (const it of arr) {
    const k = it.s || '?';
    if ((used[k] || 0) >= perSrc) continue;
    used[k] = (used[k] || 0) + 1;
    out.push(it);
    if (out.length >= cap) break;
  }
  return out;
}

/* 并发池 */
async function pool(tasks, n) {
  const out = new Array(tasks.length);
  let i = 0;
  async function worker() {
    while (i < tasks.length) {
      const idx = i++;
      try {
        out[idx] = await tasks[idx]();
      } catch {
        out[idx] = null;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(n, tasks.length) }, worker));
  return out;
}

const bj = () => new Date(Date.now() + 8 * 3600 * 1000);
const bjDate = () => bj().toISOString().slice(0, 10);
const bjStamp = () => bj().toISOString().replace('T', ' ').slice(0, 16) + ' +08';

async function main() {
  /* 1. 每个源先拿类目表 */
  const maps = await pool(
    SOURCES.map((s) => () => classMap(s.api)),
    CONCURRENCY
  );
  const alive = [];
  SOURCES.forEach((s, i) => {
    const m = maps[i];
    if (m && m.size) alive.push({ src: s, map: m });
    else console.log('! 源不可用，跳过：', s.key);
  });
  console.log(`· 可用源 ${alive.length}/${SOURCES.length}`);

  /* 2. 组装任务：每个题材 × 每个有此类的源 */
  const genreTasks = [];
  const manjuTasks = [];
  const parentTasks = [];

  for (const { src, map } of alive) {
    for (const g of GENRES) {
      const id = g.names.map((n) => map.get(n)).find(Boolean);
      if (id) genreTasks.push({ src, id, g });
    }
    const mid = MANJU.map((n) => map.get(n)).find(Boolean);
    if (mid) manjuTasks.push({ src, id: mid });
    for (const n of SHORT_PARENT) {
      const id = map.get(n);
      if (id) {
        parentTasks.push({ src, id });
        break;
      }
    }
  }
  console.log(`· 题材任务 ${genreTasks.length} / 漫剧任务 ${manjuTasks.length} / 父类任务 ${parentTasks.length}`);

  /* 3. 抓 */
  const buckets = {};
  for (const g of GENRES) buckets[g.key] = [];

  const genreResults = await pool(
    genreTasks.map((t) => () => fetchClass(t.src, t.id, t.g.key)),
    CONCURRENCY
  );
  genreResults.forEach((arr) => {
    if (arr) for (const it of arr) buckets[it.g].push(it);
  });

  const manjuRaw = (await pool(
    manjuTasks.map((t) => () => fetchClass(t.src, t.id, 'manju', PAGES_MANJU)),
    CONCURRENCY
  )).filter(Boolean).flat();

  /* 父类只补「全部短剧」，不进题材桶（它们没有题材标记） */
  const parentRaw = (await pool(
    parentTasks.map((t) => () => fetchClass(t.src, t.id, '')),
    CONCURRENCY
  )).filter(Boolean).flat();

  /* 360zy 的「爽文短剧」其实是漫剧合集：名字带「漫剧/AI」的分到漫剧池，其余留短剧池 */
  const isAiComic = (it) => it.s === 'zy360' && /漫剧|AI/i.test(it.t);
  const splitManju = parentRaw.filter(isAiComic).map((it) => Object.assign({}, it, { g: 'manju' }));
  const parentShort = parentRaw.filter((it) => !isAiComic(it));
  const allManju = manjuRaw.concat(splitManju);

  /* 4. 合并
     注意：父类（没有题材标记）的条目只进 recent，绝不塞进题材桶——
     以前塞过一次，结果「古装仙侠」里出现了都市剧，题材就串味了。 */
  const genres = GENRES.map((g) => ({
    key: g.key,
    label: g.label,
    items: merge(buckets[g.key], PER_GENRE, SRC_GENRE)
  }));

  const manju = merge(allManju, PER_MANJU, SRC_MANJU);
  const recent = merge(parentShort, PER_RECENT, SRC_RECENT);

  const total = genres.reduce((n, g) => n + g.items.length, 0) + manju.length + recent.length;
  if (!manju.length || total < 50) {
    console.error('✗ 抓到的条目太少（' + total + '），保留旧 shorts.json');
    process.exit(1);
  }

  const out = { date: bjDate(), updated: bjStamp(), source: 'shorts.mjs', genres, manju, recent };
  fs.writeFileSync(OUT, JSON.stringify(out) + '\n');
  console.log(`✓ remote/shorts.json：${genres.length} 题材 / ${manju.length} 漫剧 / ${recent.length} 全部池 / 共 ${total} 部`);
  for (const g of genres) console.log(`  - ${g.label} ${g.items.length} 部`);
}

await main();

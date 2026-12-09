// 生成 remote/charts.json：把豆瓣各榜单抓成一份快照，App 只读快照，不再实时打豆瓣。
// 存储做去重：subjects 存 id -> {t,r,c}，lists 存 榜单 -> id 数组，避免同一部片的海报重复几十份。
import fs from 'node:fs';

const OUT = new URL('../remote/charts.json', import.meta.url);
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36';
const PER_LIST = 20;
const MIN_OK = 20; // 少于这么多榜单成功，判定为链路故障，不覆盖旧文件

// key 要和 App 端 home_pool 对上；title 只用于排查
const LISTS = [
  // 电影 · 榜单
  { key: 'top250', title: '豆瓣高分', type: 'movie', tag: '豆瓣高分', sort: 'rank' },
  { key: 'new_movie', title: '新片榜', type: 'movie', tag: '最新', sort: 'recommend' },
  { key: 'hot_movie', title: '热门推荐', type: 'movie', tag: '热门', sort: 'recommend' },
  { key: 'word_of_mouth', title: '口碑榜', type: 'movie', tag: '豆瓣高分', sort: 'recommend' },
  { key: 'classic', title: '经典', type: 'movie', tag: '经典', sort: 'recommend' },
  { key: 'cold_gem', title: '冷门佳片精选', type: 'movie', tag: '冷门佳片', sort: 'rank' },
  // 电影 · 地区
  { key: 'chinese', title: '华语电影', type: 'movie', tag: '华语', sort: 'time' },
  { key: 'american', title: '美国电影', type: 'movie', tag: '美国', sort: 'rank' },
  { key: 'japanese', title: '日本电影', type: 'movie', tag: '日本', sort: 'rank' },
  { key: 'korean', title: '韩国电影', type: 'movie', tag: '韩国', sort: 'rank' },
  { key: 'british', title: '英国电影', type: 'movie', tag: '英国', sort: 'rank' },
  { key: 'french', title: '法国电影', type: 'movie', tag: '法国', sort: 'rank' },
  // 电影 · 类型
  { key: 'scifi', title: '科幻电影', type: 'movie', tag: '科幻', sort: 'rank' },
  { key: 'comedy', title: '喜剧电影', type: 'movie', tag: '喜剧', sort: 'rank' },
  { key: 'action', title: '动作电影', type: 'movie', tag: '动作', sort: 'rank' },
  { key: 'suspense', title: '悬疑电影', type: 'movie', tag: '悬疑', sort: 'rank' },
  { key: 'romance', title: '爱情电影', type: 'movie', tag: '爱情', sort: 'rank' },
  { key: 'horror', title: '恐怖电影', type: 'movie', tag: '恐怖', sort: 'rank' },
  { key: 'crime', title: '犯罪电影', type: 'movie', tag: '犯罪', sort: 'rank' },
  { key: 'german', title: '德国电影', type: 'movie', tag: '德国', sort: 'rank' },
  { key: 'italian', title: '意大利电影', type: 'movie', tag: '意大利', sort: 'rank' },
  { key: 'spanish', title: '西班牙电影', type: 'movie', tag: '西班牙', sort: 'rank' },
  { key: 'indian', title: '印度电影', type: 'movie', tag: '印度', sort: 'rank' },
  { key: 'thai', title: '泰国电影', type: 'movie', tag: '泰国', sort: 'rank' },
  { key: 'wuxia', title: '武侠电影', type: 'movie', tag: '武侠', sort: 'rank' },
  { key: 'fantasy', title: '奇幻电影', type: 'movie', tag: '奇幻', sort: 'rank' },
  { key: 'adventure', title: '冒险电影', type: 'movie', tag: '冒险', sort: 'rank' },
  { key: 'war', title: '战争电影', type: 'movie', tag: '战争', sort: 'rank' },
  { key: 'thriller', title: '惊悚电影', type: 'movie', tag: '惊悚', sort: 'rank' },
  { key: 'family', title: '家庭电影', type: 'movie', tag: '家庭', sort: 'rank' },
  { key: 'drama', title: '剧情电影', type: 'movie', tag: '剧情', sort: 'rank' },
  { key: 'animation', title: '动画电影', type: 'movie', tag: '动画', sort: 'rank' },
  { key: 'documentary', title: '纪录片', type: 'movie', tag: '纪录片', sort: 'rank' },
  { key: 'short', title: '精选短片', type: 'movie', tag: '短片', sort: 'rank' },
  // 剧集
  { key: 'hot_tv', title: '热门剧集', type: 'tv', tag: '热门', sort: 'rank' },
  { key: 'chinese_tv', title: '国产剧', type: 'tv', tag: '国产剧', sort: 'recommend' },
  { key: 'american_tv', title: '美剧', type: 'tv', tag: '美剧', sort: 'rank' },
  { key: 'british_tv', title: '英剧', type: 'tv', tag: '英剧', sort: 'rank' },
  { key: 'korean_tv', title: '韩剧', type: 'tv', tag: '韩剧', sort: 'rank' },
  { key: 'japanese_tv', title: '日剧', type: 'tv', tag: '日剧', sort: 'rank' },
  { key: 'hk_tv', title: '港剧', type: 'tv', tag: '港剧', sort: 'rank' },
  { key: 'anime_tv', title: '日本动画', type: 'tv', tag: '日本动画', sort: 'rank' },
  { key: 'variety', title: '综艺', type: 'tv', tag: '综艺', sort: 'rank' },
  { key: 'documentary_tv', title: '纪录片剧集', type: 'tv', tag: '纪录片', sort: 'rank' }
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getJSON(url, ms = 15000) {
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), ms);
  try {
    const r = await fetch(url, {
      headers: { 'User-Agent': UA, Referer: 'https://movie.douban.com/', Accept: 'application/json,text/plain,*/*' },
      signal: c.signal
    });
    clearTimeout(t);
    if (!r.ok) return null;
    const txt = await r.text();
    return JSON.parse(txt.replace(/^\uFEFF/, ''));
  } catch {
    clearTimeout(t);
    return null;
  }
}

function listURL(item) {
  const q = new URLSearchParams();
  q.append('type', item.type);
  q.append('tag', item.tag);
  q.append('sort', item.sort);
  q.append('page_limit', String(PER_LIST));
  q.append('page_start', '0');
  return 'https://movie.douban.com/j/search_subjects?' + q.toString();
}

const old = (() => {
  try {
    return JSON.parse(fs.readFileSync(OUT, 'utf8'));
  } catch {
    return null;
  }
})();

const subjects = {};
const lists = {};
let ok = 0;
const failed = [];

for (const item of LISTS) {
  let data = null;
  for (let attempt = 0; attempt < 3 && !data; attempt++) {
    data = await getJSON(listURL(item));
    if (!data || !Array.isArray(data.subjects)) {
      data = null;
      await sleep(1200 * (attempt + 1));
    }
  }

  const items = data && Array.isArray(data.subjects) ? data.subjects : null;
  if (!items) {
    failed.push(item.key);
    // 单个榜单挂了就沿用旧快照里的那份，不要整份作废
    if (old && old.lists && old.lists[item.key] && old.subjects) {
      lists[item.key] = old.lists[item.key];
      for (const id of old.lists[item.key].ids || []) {
        if (old.subjects[id] && !subjects[id]) subjects[id] = old.subjects[id];
      }
      console.log(`! ${item.key} 抓取失败，沿用旧数据`);
    } else {
      lists[item.key] = { title: item.title, type: item.type, tag: item.tag, sort: item.sort, ids: [] };
    }
    continue;
  }

  const ids = [];
  for (const s of items) {
    const id = String(s.id || '').trim();
    const title = String(s.title || '').trim();
    if (!id || !title || subjects[id]) {
      if (id && title && subjects[id]) ids.push(id);
      continue;
    }
    subjects[id] = {
      t: title,
      r: String(s.rate || '').trim(),
      c: String(s.cover || '').trim()
    };
    ids.push(id);
  }
  lists[item.key] = { title: item.title, type: item.type, tag: item.tag, sort: item.sort, ids };
  ok++;
  console.log(`✓ ${item.key} ${ids.length}`);
  await sleep(250);
}

if (ok < MIN_OK) {
  console.error(`✗ 只有 ${ok}/${LISTS.length} 个榜单成功，判定故障，保留旧 charts.json`);
  process.exit(1);
}

const now = new Date();
const bj = new Date(now.getTime() + 8 * 3600 * 1000);
const out = {
  date: bj.toISOString().slice(0, 10),
  generated: bj.toISOString().replace('T', ' ').slice(0, 16) + ' +08',
  count: Object.keys(subjects).length,
  lists,
  subjects
};
fs.writeFileSync(OUT, JSON.stringify(out) + '\n');

const size = fs.statSync(OUT).size;
console.log(`\n写入 remote/charts.json：${Object.keys(lists).length} 个榜单 / ${out.count} 部去重条目 / ${(size / 1024).toFixed(1)} KB`);
if (failed.length) console.log('失败榜单：' + failed.join(', '));

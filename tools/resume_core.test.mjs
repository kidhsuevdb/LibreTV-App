// resume_core.js 单测：记录合并、看完判定、续播地址、迁移。
// 运行：node tools/resume_core.test.mjs
import fs from 'node:fs';
import vm from 'node:vm';

const SRC = new URL('../public/js/resume_core.js', import.meta.url);
const code = fs.readFileSync(SRC, 'utf8');

let pass = 0;
let fail = 0;
function ok(cond, msg) {
  if (cond) {
    pass++;
    console.log('  ✓ ' + msg);
  } else {
    fail++;
    console.log('  ✗ ' + msg);
  }
}

function makeStore() {
  const data = {};
  return {
    data,
    getItem(k) {
      return Object.prototype.hasOwnProperty.call(data, k) ? data[k] : null;
    },
    setItem(k, v) {
      data[k] = String(v);
    },
    removeItem(k) {
      delete data[k];
    }
  };
}

function load(store) {
  const ctx = { console, URLSearchParams, Date, Math, JSON, Number, String, Array, isFinite };
  ctx.window = ctx;
  ctx.localStorage = store || makeStore();
  vm.createContext(ctx);
  vm.runInContext(code, ctx);
  return ctx;
}

/* ---------------- 写入与合并 ---------------- */
{
  console.log('写入与合并');
  const store = makeStore();
  const w = load(store);
  const H = w.LVHist;

  H.push({
    title: '步步惊心(泰国版)',
    sourceName: '魔都资源',
    sourceCode: 'mdzy',
    cover: 'http://img/a.jpg',
    directVideoUrl: 'https://a.com/1.m3u8',
    playerUrl: 'player.html?url=x&title=y&index=0&source=mdzy',
    episodeIndex: 0,
    episodes: ['https://a.com/1.m3u8', 'https://a.com/2.m3u8']
  });
  const list = H.read();
  ok(list.length === 1, '第一条记录写进去了');
  ok(list[0].schema === 2, '带 schema:2');
  ok(list[0].directVideoUrl === 'https://a.com/1.m3u8', '直链落库');
  ok(list[0].updatedAt > 0, '带 updatedAt');

  // 只报 3 秒：不该把进度写成 3
  H.push({ title: '步步惊心(泰国版)', sourceName: '魔都资源', playbackPosition: 3, duration: 2700 });
  ok(H.read()[0].playbackPosition === 0, '不到 10 秒不记进度');

  // 报 300 秒：进度写入
  H.push({ title: '步步惊心(泰国版)', sourceName: '魔都资源', playbackPosition: 300, duration: 2700 });
  ok(H.read()[0].playbackPosition === 300, '进度落库');

  // 再报一次空地址：不许把好地址冲掉
  H.push({ title: '步步惊心(泰国版)', sourceName: '魔都资源', playbackPosition: 320 });
  const r = H.read()[0];
  ok(r.directVideoUrl === 'https://a.com/1.m3u8', '空直链不覆盖已有直链');
  ok(r.playerUrl.indexOf('player.html?') === 0, '播放页地址还在');
  ok(r.cover === 'http://img/a.jpg', '封面不被空值覆盖');
  ok(r.playbackPosition === 320, '进度只升不降');
  ok(H.read().length === 1, '同一片同一源只有一条');

  // 换个源 → 另一条
  H.push({ title: '步步惊心(泰国版)', sourceName: '非凡影视', directVideoUrl: 'https://b.com/1.m3u8' });
  ok(H.read().length === 2, '换源算另一条记录');
}

/* ---------------- 容量保护 ---------------- */
{
  console.log('容量保护');
  const w = load(makeStore());
  const H = w.LVHist;
  const many = [];
  for (let i = 0; i < 2000; i++) many.push('https://v.example/' + i + '.m3u8');
  H.push({ title: '超长剧', sourceName: 's', directVideoUrl: 'https://v/1.m3u8', episodes: many });
  ok(H.read()[0].episodes.length === 800, '单部片最多存 800 集');

  const list = [];
  for (let i = 0; i < 50; i++) {
    list.push({ title: '片' + i, sourceName: 's', ep: 'x'.repeat(60000), episodes: many.slice(0, 800) });
  }
  H.writeList(list);
  const raw = JSON.parse(w.localStorage.getItem('viewingHistory'));
  ok(raw.length < 50, '超过 2MB 自动丢最老的（剩 ' + raw.length + ' 条）');
  ok(w.localStorage.getItem('viewingHistory').length <= 2000000, '落盘体积不超 2MB');
}

/* ---------------- 看到哪 ---------------- */
{
  console.log('看到哪 / 看完');
  const w = load(makeStore());
  const H = w.LVHist;
  const eps = ['u0', 'u1', 'u2'];

  const mid = { title: 'A', episodeIndex: 0, playbackPosition: 600, duration: 2700, episodes: eps };
  let t = H.targetOf(mid);
  ok(t.index === 0 && t.position === 600 && !t.finished, '看了一半：同一集同一时间点');

  const done = { title: 'A', episodeIndex: 0, playbackPosition: 2500, duration: 2700, episodes: eps };
  t = H.targetOf(done);
  ok(t.index === 1 && t.position === 0 && t.fromNext && !t.finished, '看完第 1 集：指向第 2 集开头');

  const last = { title: 'A', episodeIndex: 2, playbackPosition: 2600, duration: 2700, episodes: eps };
  t = H.targetOf(last);
  ok(t.finished === true, '最后一集看完：标已看完');

  const movie = { title: 'B', episodeIndex: 0, playbackPosition: 5000, duration: 5400, episodes: [] };
  t = H.targetOf(movie);
  ok(t.finished === true, '单集电影看到 92%：算看完');

  const nearEnd = { title: 'C', episodeIndex: 0, playbackPosition: 2699, duration: 2700, episodes: eps };
  ok(H.targetOf(nearEnd).position === 0, '差 5 秒结束：从 0 开始（否则点进去立刻播完）');
}

/* ---------------- 续播地址 ---------------- */
{
  console.log('续播地址');
  const w = load(makeStore());
  const H = w.LVHist;

  const rec = {
    title: '是，首相 第一季',
    sourceName: '360资源',
    sourceCode: '360',
    cover: 'http://img/b.jpg',
    playerUrl: 'player.html?url=https%3A%2F%2Fa.com%2F1.m3u8&title=t&source=360&source_code=360&auto=1',
    episodeIndex: 0,
    playbackPosition: 754,
    duration: 2700,
    episodes: ['a', 'b']
  };
  const url = H.playerUrlOf(rec);
  ok(url.indexOf('player.html?') === 0, '有播放页地址就复用');
  ok(/[?&]index=0/.test(url), 'index 带上');
  ok(/[?&]position=754/.test(url), 'position 带上');
  ok(/[?&]auto=0/.test(url), 'auto=0，不再重复测速');
  ok(decodeURIComponent(url).indexOf('pic=http://img/b.jpg') > 0, '封面带上');
  ok(url.indexOf('source_code=360') > 0, 'source_code 没丢');

  const next = Object.assign({}, rec, { playbackPosition: 2600 });
  ok(/[?&]index=1/.test(H.playerUrlOf(next)), '上一集看完：地址指到下一集');

  const onlyDirect = {
    title: 'D',
    directVideoUrl: 'https://c.com/9.m3u8',
    sourceName: '非凡',
    episodeIndex: 2,
    playbackPosition: 100,
    duration: 2700,
    episodes: []
  };
  const u2 = H.playerUrlOf(onlyDirect);
  ok(u2.indexOf('player.html?url=' + encodeURIComponent('https://c.com/9.m3u8')) === 0, '只有直链就现拼');

  const none = { title: 'E' };
  ok(H.playerUrlOf(none) === '', '两样都没有 → 空，交给调用方去搜索');
}

/* ---------------- 首页续看列表 ---------------- */
{
  console.log('首页续看列表');
  const w = load(makeStore());
  const H = w.LVHist;
  const mk = (title, pos, dur, ep, eps, at) =>
    H.push({
      title,
      sourceName: 's',
      directVideoUrl: 'https://x/' + title + '.m3u8',
      playbackPosition: pos,
      duration: dur,
      episodeIndex: ep,
      episodes: eps
    });

  mk('旧的', 100, 2700, 0, ['a', 'b']);
  mk('新的', 200, 2700, 0, ['a', 'b']);
  mk('看完的', 2700, 2700, 0, ['a']);
  mk('没进度的', 0, 0, 0, []);
  // 手动拉开时间，保证排序稳定
  H.writeList(
    H.read().map((r, i) => Object.assign({}, r, { updatedAt: 1000 + (r.title === '新的' ? 999 : i) }))
  );

  const list = H.resumeList(6);
  const names = list.map((r) => r.title);
  ok(names[0] === '新的', '最近看的排最前');
  ok(names.indexOf('看完的') < 0, '已看完的不进继续看');
  ok(names.indexOf('没进度的') >= 0, '没进度但有地址的照样能续（从头）');
  ok(H.resumeList(1).length === 1, 'limit 生效');
}

/* ---------------- 迁移 ---------------- */
{
  console.log('迁移');
  const store = makeStore();
  store.setItem('viewingHistory', JSON.stringify([{ title: '旧记录', url: 'https://x' }, { title: '旧2' }]));
  store.setItem('videoSearchHistory', JSON.stringify([{ keyword: '不要动' }]));
  let w = load(store);
  let res = w.LVHist.migrate();
  ok(res.cleared === true && res.removed === 2, '首次迁移清掉 2 条旧记录');
  ok(w.LVHist.read().length === 0, 'viewingHistory 已清空');
  ok(store.getItem('videoSearchHistory').indexOf('不要动') > 0, '搜索历史不动');
  res = w.LVHist.migrate();
  ok(res.cleared === false, '第二次启动不再清');
}

/* ---------------- 按片聚合（3.4.3） ---------------- */
{
  console.log('按片聚合');
  const w = load(makeStore());
  const H = w.LVHist;
  let target = '';
  w.showVideoPlayer = (u) => { target = u; };

  ok(H.normTitle('悲惨世界2019[电影解说]') === H.normTitle('悲惨世界'), '带年份和[解说]的变体归一');
  ok(H.normTitle('是，首相 第一季') === H.normTitle('是，首相'), '第一季后缀归一');

  const now = Date.now();
  H.push({ title: '悲惨世界2019[电影解说]', sourceName: 'a', directVideoUrl: 'https://v/a.m3u8', episodeIndex: 0, playbackPosition: 600, duration: 2700, episodes: ['a1', 'a2'], updatedAt: now - 100 });
  H.push({ title: '悲惨世界', sourceName: 'b', directVideoUrl: 'https://v/b.m3u8', episodeIndex: 1, playbackPosition: 900, duration: 2700, episodes: ['b1', 'b2'], updatedAt: now });

  const gs = H.groups();
  ok(gs.length === 1, '同片两个源合成一条');
  ok(gs[0].items.length === 2 && gs[0].multiSource === true, '组内保留 2 个源');
  ok(gs[0].main.sourceName === 'b', '主记录取最近看的那条');
  ok(gs[0].target.index === 1 && gs[0].target.position === 900, '组进度取主记录');

  H.openGroup(gs[0].key);
  ok(target.indexOf('source=b') > 0 || decodeURIComponent(target).indexOf('source=b') > 0, '点组 = 续播主记录');
  ok(/[?&]index=1/.test(target), '带主记录的集数');

  target = '';
  H.openGroup(gs[0].key, true);
  ok(/[?&]index=0/.test(target), '从头重看：index=0');
  ok(target.indexOf('position=') < 0, '从头重看：不带 position');

  const removed = H.removeGroup(gs[0].key);
  ok(removed.length === 2 && H.read().length === 0, '删整部：两个源一起删');
  H.restore(removed);
  ok(H.read().length === 2, '撤销：两条都回来');

  // 已看完的组不进继续看
  const H2 = load(makeStore());
  H2.LVHist.push({ title: '完结片', sourceName: 's', directVideoUrl: 'https://v/x.m3u8', episodeIndex: 0, playbackPosition: 2700, duration: 2700, episodes: ['x'] });
  const g2 = H2.LVHist.groups()[0];
  ok(g2.finished === true, '组带已看完标记');
  ok(H2.LVHist.resumeGroups(10).length === 0, '已看完不进继续看');
}

console.log('\n' + (fail ? '✗ ' : '✓ ') + pass + ' 项通过，' + fail + ' 项失败');
process.exit(fail ? 1 : 0);

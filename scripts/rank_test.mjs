// 搜索排序 fixture 自测：node scripts/rank_test.mjs
// 只验证纯计算部分（search_rank.js 的 rank/aliasCanonicals），不联网。
import fs from 'node:fs';
import vm from 'node:vm';

const src = fs.readFileSync(new URL('../public/js/search_rank.js', import.meta.url), 'utf8');
const store = {};
const ctx = {
  window: {},
  sessionStorage: {
    getItem: (k) => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: (k) => { delete store[k]; }
  },
  console: { log() {}, warn() {} },
  setTimeout,
  clearTimeout,
  Promise,
  encodeURIComponent,
  Date
};
ctx.window.window = ctx.window;
vm.createContext(ctx);
vm.runInContext(src, ctx);
const R = ctx.window.LVSearchRank;

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra ? ' → ' + extra : '')); }
}
function titles(groups) { return groups.map((g) => g.best.vod_name); }
function item(name, extra) { return Object.assign({ vod_name: name, vod_id: '1', source_code: 'x', source_name: '红牛资源', vod_pic: 'https://x/1.jpg', vod_remarks: '正片' }, extra || {}); }

console.log('1) 是，首相 第二季：完全同名 > 同系列第一季 > 只沾“第二季”的无关项');
{
  const items = [
    item('转生成为魔剑了 第二季'),
    item('佐佐木与文鸟小哔第二季'),
    item('是，首相 第一季'),
    item('是，首相 第二季')
  ];
  const r = R.rank('是，首相 第二季', items, []);
  // 3.9.5：显示单位是 shows（一部剧一条），季在卡内按升序
  const sh = r.shows[0];
  check('一部剧一条', r.shows.length === 1, 'shows ' + r.shows.length);
  check('卡内季数升序', sh.seasons[0].season === 1 && sh.seasons[1].season === 2,
    sh.seasons.map((x) => x.season).join(' | '));
  check('默认季=用户搜的那季', sh.seasons[sh.defaultSeason].season === 2, 'default ' + sh.defaultSeason);
  check('无关项不上屏', r.shows.every((x) => !/魔剑|佐佐木/.test(x.title)),
    r.shows.map((x) => x.title).join(' | '));
}

console.log('2) 悲惨世界：正片 > 演唱会 > 白种元的悲惨世界');
{
  const items = [
    item('白种元的悲惨世界', { vod_remarks: '第1期' }),
    item('悲惨世界：十周年纪念演唱会'),
    item('悲惨世界', { vod_year: '2019' })
  ];
  const r = R.rank('悲惨世界', items, []);
  const t = titles(r.groups);
  check('正片第一', t[0] === '悲惨世界', t.join(' | '));
  check('演唱会第二', t[1] === '悲惨世界：十周年纪念演唱会', t.join(' | '));
  check('白种元第三', t[2] === '白种元的悲惨世界', t.join(' | '));
}

console.log('3) 哪吒2：别名/豆瓣归一后，闹海排到降世前面');
{
  const items = [
    item('哪吒之魔童降世', { vod_year: '2019' }),
    item('哪吒之魔童闹海', { vod_year: '2025' })
  ];
  const before = R.rank('哪吒2', items, []);
  const after = R.rank('哪吒2', items, [{ title: '哪吒之魔童闹海', year: '2025' }]);
  check('无归一：没有任何强匹配（触发豆瓣兜底）', before.topTier >= 3, 'tier ' + before.topTier);
  check('归一后：闹海精确命中', after.groups[0].best.vod_name === '哪吒之魔童闹海' && after.topTier === 0,
    'tier ' + after.topTier + ' / ' + titles(after.groups).join(' | '));
}

console.log('4) 同系列聚簇：季数升序');
{
  const items = [
    item('是，首相 第二季'),
    item('是，首相 第一季'),
    item('是，首相 圣诞特辑'),
    item('大明王朝1566')
  ];
  const r = R.rank('是，首相', items, []);
  const t = titles(r.groups);
  check('无季查询：簇内季数升序', t[0] === '是，首相 第一季' && t[1] === '是，首相 第二季', t.join(' | '));
  check('无季标记的排在同簇最后', t[2] === '是，首相 圣诞特辑', t.join(' | '));
  check('别的作品在簇之后', t[3] === '大明王朝1566', t.join(' | '));
}

console.log('5) 同名多源合并成一张卡');
{
  const items = [
    item('悲惨世界', { source_code: 'a', vod_id: '11' }),
    item('悲惨世界', { source_code: 'b', vod_id: '22' }),
    item('悲惨世界 2019', { source_code: 'c', vod_id: '33' })
  ];
  const r = R.rank('悲惨世界', items, []);
  const g = r.groups.find((x) => x.best.vod_name === '悲惨世界');
  check('合并成一组', r.groups.length === 2, '组数 ' + r.groups.length);
  check('组内两条源', g && g.items.length === 2, g ? g.items.length : 'none');
  check('候选去重', g && g.cands.length === 2, g ? g.cands.length : 'none');
}

console.log('6) 季号解析：中文/阿拉伯/Season/S01');
{
  const cases = [['第二季', 2], ['第12季', 12], ['Season 3', 3], ['S02', 2], ['第十季', 10]];
  cases.forEach(([s, n]) => {
    const got = R.parseSeason('某某' + s).season;
    check('解析 ' + s, got === n, 'got ' + got);
  });
  check('第X部也算季', R.parseSeason('某某 第二部').season === 2);
  check('片名里的数字不算季', R.parseSeason('复仇者联盟4').season === 0);
}

console.log('7) 别名表：remote/aliases.json 能直接命中');
{
  const aliases = JSON.parse(fs.readFileSync(new URL('../remote/aliases.json', import.meta.url), 'utf8')).items;
  const c1 = R.aliasCanonicals('哪吒2', aliases);
  check('哪吒2 → 哪吒之魔童闹海', c1.length === 1 && c1[0].title === '哪吒之魔童闹海', JSON.stringify(c1));
  const c2 = R.aliasCanonicals('庆余年2', aliases);
  check('庆余年2 → 庆余年 第二季', c2.length === 1 && c2[0].title === '庆余年 第二季', JSON.stringify(c2));
  const items2 = [item('庆余年'), item('庆余年 第二季', { vod_year: '2024' })];
  const r2 = R.rank('庆余年2', items2, c1.length ? R.aliasCanonicals('庆余年2', aliases) : []);
  const sh2 = r2.shows[0];
  check('别名归一后默认进第二季', sh2.seasons[sh2.defaultSeason].season === 2,
    JSON.stringify(sh2.seasons.map((x) => x.season)) + ' default ' + sh2.defaultSeason);
  const c3 = R.aliasCanonicals('随便什么', aliases);
  check('无关查询不产生别名', c3.length === 0, JSON.stringify(c3));
}

console.log('8) 海报：代表项没图时借组内其他源，全组没有就留空');
{
  const noPic = item('悲惨世界', { source_code: 'a', vod_id: '1', vod_pic: '' });
  const withPic = item('悲惨世界', { source_code: 'b', vod_id: '2', vod_pic: 'https://x/b.jpg' });
  const r = R.rank('悲惨世界', [noPic, withPic], []);
  check('组封面借到有图那条', r.groups[0].cover === 'https://x/b.jpg', r.groups[0].cover);
  const r2 = R.rank('悲惨世界', [item('悲惨世界', { vod_pic: '' })], []);
  check('全组无图时封面为空（渲染占位框）', r2.groups[0].cover === '', JSON.stringify(r2.groups[0].cover));
}

console.log('9) 3.9.5：无关项闸门 / 网页标题清洗 / 同音档位');
{
  const junk = [
    item('斯嘉丽小姐探案集第七季'),
    item('武动乾坤第七季'),
    item('超神宠兽店第二季'),
    item('喵喵我爱我家第二季')
  ];
  const r = R.rank('老友记 第二季', junk, []);
  check('只有无关项时一条都不显示', r.shows.length === 0, 'shows ' + r.shows.length);

  const cleaned = R.cleanWebTitle('美剧《老友记第七季》在线观看免费完整版全集高清播放');
  check('网页标题清掉美剧/《》/SEO 尾巴', cleaned === '老友记第七季', cleaned);
  const cleaned2 = R.cleanWebTitle('老友记 第七季-麦田影院');
  check('网页标题清掉站名尾巴', cleaned2 === '老友记 第七季', cleaned2);

  const items3 = [item('老友记 第七季'), item('斯嘉丽小姐探案集第七季')];
  const r3 = R.rank('老友记第七季', items3, []);
  check('无关项被档位闸门挡掉', r3.shows.length === 1 && /^老友记/.test(r3.shows[0].title), r3.shows.map((x) => x.title).join(' | '));
}

console.log('\n通过 ' + pass + ' · 失败 ' + fail);
process.exit(fail ? 1 : 0);

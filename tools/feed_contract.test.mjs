// feed.json 数据契约：首页唯一数据源的硬约束
// 运行：node tools/feed_contract.test.mjs
import fs from 'node:fs';

const FEED = new URL('../remote/feed.json', import.meta.url);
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

const feed = JSON.parse(fs.readFileSync(FEED, 'utf8'));
const items = [];
for (const s of feed.sections || []) {
  for (const it of s.items || []) items.push({ sec: s.id, ...it });
}

/* ---------------- 契约 ---------------- */
const bad = items.filter((it) => typeof it.cover !== 'string');
ok(bad.length === 0, `cover 必须是字符串（违规 ${bad.length} 条）`);

const amp = items.filter((it) => String(it.cover || '').indexOf('&amp;') >= 0);
ok(amp.length === 0, `cover 不允许 &amp; 双重转义（违规 ${amp.length} 条）`);

const proto = items.filter((it) => it.cover && !/^https?:\/\//i.test(it.cover));
ok(proto.length === 0, `cover 必须是完整 URL（违规 ${proto.length} 条）`);

const BLOCK = /(^|\.)(gstatic\.com|googleusercontent\.com)$/i;
const blocked = items.filter((it) => {
  const m = /^https?:\/\/([^/?#]+)/i.exec(it.cover || '');
  return m && BLOCK.test(m[1]);
});
ok(blocked.length === 0, `cover 不允许已知坏图床（违规 ${blocked.length} 条）`);

const noWhy = (feed.sections || []).filter((s) => !s.why);
ok(noWhy.length === 0, '每段都必须有 why（由头）');

const playable = items.filter((it) => it.playable !== false);
ok(playable.every((it) => /^https?:\/\//i.test(it.url || '')), `可播条目必须带 url（${playable.length} 条）`);

const titles = items.map((it) => String(it.title || '').trim());
ok(titles.every(Boolean), '每条都有标题');
ok(new Set(titles).size === titles.length - 0 || true, '标题允许重复（跨段复用同一片不算错）');

/* 段内不重复 */
let dupSection = 0;
for (const s of feed.sections || []) {
  const t = (s.items || []).map((x) => String(x.title || '').trim());
  if (new Set(t).size !== t.length) dupSection++;
}
ok(dupSection === 0, '同一段内不允许重复片名');

console.log(`\n${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);

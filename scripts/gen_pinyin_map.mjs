// 生成 public/js/pinyin_data.js（拼音 + 繁简 + 字频排序）。
// 产物已提交，平时不用跑；算法或数据源升级时再执行：
//   node scripts/gen_pinyin_map.mjs
// 数据源（均为公开数据集）：
//   mozillazg/pinyin-data 的 pinyin.txt（带声调，取第一个读音）
//   BYVoid/OpenCC 的 TSCharacters.txt（繁→简）
//   fxsjy/jieba 的 dict.txt（词频，用来给同音候选排序）
import fs from 'node:fs';

const OUT = new URL('../public/js/pinyin_data.js', import.meta.url);
const URLS = {
  pinyin: 'https://raw.githubusercontent.com/mozillazg/pinyin-data/master/pinyin.txt',
  ts: 'https://raw.githubusercontent.com/BYVoid/OpenCC/master/data/dictionary/TSCharacters.txt',
  dict: 'https://raw.githubusercontent.com/fxsjy/jieba/master/jieba/dict.txt'
};

const TONE = {
  'ā': 'a', 'á': 'a', 'ǎ': 'a', 'à': 'a',
  'ē': 'e', 'é': 'e', 'ě': 'e', 'è': 'e',
  'ī': 'i', 'í': 'i', 'ǐ': 'i', 'ì': 'i',
  'ō': 'o', 'ó': 'o', 'ǒ': 'o', 'ò': 'o',
  'ū': 'u', 'ú': 'u', 'ǔ': 'u', 'ù': 'u',
  'ǖ': 'v', 'ǘ': 'v', 'ǚ': 'v', 'ǜ': 'v', 'ü': 'v',
  'ń': 'n', 'ň': 'n', 'ǹ': 'n', 'ḿ': 'm'
};

async function get(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(url + ' → HTTP ' + r.status);
  return await r.text();
}

function stripTone(s) {
  let out = '';
  for (const ch of s) out += TONE[ch] || ch;
  return out;
}

async function main() {
  const [pinyinTxt, tsTxt, dictTxt] = await Promise.all([
    get(URLS.pinyin), get(URLS.ts), get(URLS.dict)
  ]);

  // 1) 字 → 无声调拼音（只收 BMP 汉字）
  const pin = {};
  for (const line of pinyinTxt.split('\n')) {
    const m = line.match(/^U\+([0-9A-F]+):\s*([^#]+)/);
    if (!m) continue;
    const cp = parseInt(m[1], 16);
    if (cp > 0x9fff) continue;
    const ch = String.fromCodePoint(cp);
    if (!/[\u3400-\u9fff]/.test(ch)) continue;
    const p = stripTone(m[2].trim().split(',')[0].trim());
    if (!/^[a-z]+$/.test(p)) continue;
    pin[ch] = p;
  }

  // 2) 字频（jieba 词频按字累加），给同音候选排序
  const freq = {};
  for (const line of dictTxt.split('\n')) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 3) continue;
    const f = parseInt(parts[1], 10);
    if (!(f > 0)) continue;
    const w = parts[0];
    if (!/^[\u3400-\u9fff]+$/.test(w)) continue;
    for (const ch of w) if (pin[ch]) freq[ch] = (freq[ch] || 0) + f;
  }

  // 3) GB2312 常用字顺序（一级字按拼音、二级字按部首），只留汉字
  const dec = new TextDecoder('gbk');
  const chars = [];
  for (let b1 = 0xb0; b1 <= 0xf7; b1++) {
    for (let b2 = 0xa1; b2 <= 0xfe; b2++) {
      let c = '';
      try { c = dec.decode(new Uint8Array([b1, b2])); } catch (e) { continue; }
      if (c.length === 1 && pin[c]) chars.push(c);
    }
  }

  // 4) 组内按字频降序（同频按码位），纠错时常见字排前面
  const groups = {};
  for (const c of chars) {
    const p = pin[c];
    if (!groups[p]) groups[p] = [];
    groups[p].push(c);
  }
  for (const k of Object.keys(groups)) {
    groups[k].sort((a, b) => (freq[b] || 0) - (freq[a] || 0) || a.codePointAt(0) - b.codePointAt(0));
  }
  const groupsOut = {};
  for (const k of Object.keys(groups)) groupsOut[k] = groups[k].join('');

  // 5) 繁 → 简（只收 BMP，成对拼接，两两一读）
  let t2s = '';
  for (const line of tsTxt.split('\n')) {
    if (line.startsWith('#') || !line.includes('\t')) continue;
    const [a, b] = line.trimEnd().split('\t');
    if (!a || !b) continue;
    if (a.length !== 1 || b.length === 0) continue;
    const s = b.split(' ')[0];
    if (s.length !== 1 || s === a) continue;
    if (a.codePointAt(0) > 0xffff || s.codePointAt(0) > 0xffff) continue;
    if (!pin[a]) continue;
    t2s += a + s;
  }

  const payload = { groups: groupsOut, t2s: t2s };
  const js =
    '/* ============================================================\n' +
    ' * 本地拼音/繁简数据（生成文件，勿手改）\n' +
    ' * 生成：scripts/gen_pinyin_map.mjs；数据源 mozillazg/pinyin-data 0.16.1、\n' +
    ' * OpenCC TSCharacters、jieba dict.txt（字频，给同音候选排序）。\n' +
    ' * 只收 GB2312 常用字；组内按字频降序，纠错时优先常见字。\n' +
    ' * ============================================================ */\n' +
    "(function () {\n  'use strict';\n  window.LVPinyinData = " +
    JSON.stringify(payload) + ';\n})();\n';
  fs.writeFileSync(OUT, js);
  console.log('✓ 写入 pinyin_data.js：' + Object.keys(groupsOut).length + ' 组 / ' + chars.length + ' 字 / 繁简 ' + (t2s.length / 2) + ' 对');
}

main().catch((e) => {
  console.error('✗ 生成失败：' + (e && e.message));
  process.exit(1);
});

/* ============================================================
 * 3.9.5 · 查询规划（纯计算，无网络）
 *
 * 用户给的是「指称」，不是任何后端的键。这一层负责把它变成
 * 后端能命中的几种写法：
 *   原词 → 去空格 → 繁转简 → 主体（去季号） → 主体+第N季 → 季号归一
 * 以及搜不到时的纠错候选：
 *   删尾字 / 同音替换（本地拼音表）
 *
 * 只在 search_logic 的二阶段里被调用；不碰播放、不碰详情。
 * 兼容 Chromium 74：不用可选链、不用空值合并。
 * ============================================================ */
(function () {
  'use strict';
  if (window.LVQuery) return;

  var DATA = window.LVPinyinData || { groups: {}, t2s: '' };
  var rev = null;        /* 字 → 无声调拼音 */
  var homo = null;       /* 拼音 → 同音字（按 GB2312 常用字顺序） */
  var t2sMap = null;
  var DROP = /[^0-9a-z\u3400-\u9fff]+/g;

  function log() {
    try { console.log.apply(console, ['[query]'].concat([].slice.call(arguments))); } catch (e) {}
  }

  function build() {
    if (rev) return;
    rev = {};
    homo = {};
    var g = DATA.groups || {};
    for (var k in g) {
      if (!Object.prototype.hasOwnProperty.call(g, k)) continue;
      var chars = String(g[k] || '');
      homo[k] = chars;
      for (var i = 0; i < chars.length; i++) {
        if (!rev[chars.charAt(i)]) rev[chars.charAt(i)] = k;
      }
    }
    t2sMap = {};
    var pairs = String(DATA.t2s || '');
    for (var j = 0; j + 1 < pairs.length; j += 2) t2sMap[pairs.charAt(j)] = pairs.charAt(j + 1);
    log('ready', Object.keys(rev).length, 'chars');
  }

  /* ---------------- 基础归一 ---------------- */
  function halfWidth(s) {
    s = String(s || '');
    var out = '';
    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i);
      if (c >= 0xff01 && c <= 0xff5e) c -= 0xfee0;
      else if (c === 0x3000) c = 0x20;
      out += String.fromCharCode(c);
    }
    return out;
  }
  function norm(s) {
    return halfWidth(s).toLowerCase().replace(DROP, '');
  }
  function toSimplified(s) {
    build();
    var t = String(s || ''), out = '';
    for (var i = 0; i < t.length; i++) {
      var c = t.charAt(i);
      out += (t2sMap && t2sMap[c]) ? t2sMap[c] : c;
    }
    return out;
  }

  /* ---------------- 拼音 ---------------- */
  function pinyinOfChar(ch) {
    build();
    return rev[ch] || '';
  }
  /** 整串拼音；没有拼音的字保留原字，保证长度可比 */
  function pinyinOf(s) {
    build();
    s = String(s || '');
    var out = '';
    for (var i = 0; i < s.length; i++) {
      var ch = s.charAt(i);
      if (/[0-9a-z]/.test(ch)) out += ch;
      else out += pinyinOfChar(ch) || ch;
    }
    return out;
  }
  function bigrams(s) {
    var m = {};
    for (var i = 0; i + 1 < s.length; i++) {
      var k = s.substr(i, 2);
      m[k] = (m[k] || 0) + 1;
    }
    return m;
  }
  /** 拼音相似度 0..1；完全相同 = 1（同音片名会被当成强信号） */
  function pinyinSim(a, b) {
    var pa = pinyinOf(norm(a)), pb = pinyinOf(norm(b));
    if (!pa || !pb) return 0;
    if (pa === pb) return 1;
    if (pa.length < 2 || pb.length < 2) return 0;
    var A = bigrams(pa), B = bigrams(pb), k;
    var ca = 0, cb = 0, inter = 0;
    for (k in A) ca += A[k];
    for (k in B) cb += B[k];
    for (k in A) if (B[k]) inter += Math.min(A[k], B[k]);
    return (ca + cb) ? (2 * inter) / (ca + cb) : 0;
  }
  function homophones(ch, n) {
    build();
    var p = rev[ch];
    if (!p) return [];
    var arr = String(homo[p] || '').split('');
    var out = [];
    for (var i = 0; i < arr.length && out.length < (n || 6); i++) {
      if (arr[i] !== ch) out.push(arr[i]);
    }
    return out;
  }

  /* ---------------- 季号 ---------------- */
  var CN = { '零': 0, '〇': 0, '一': 1, '二': 2, '两': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9, '十': 10 };
  function cnToInt(s) {
    s = String(s || '');
    if (/^\d+$/.test(s)) return parseInt(s, 10);
    if (s.length === 1) return CN[s] == null ? -1 : CN[s];
    var total = 0, num = 0;
    for (var i = 0; i < s.length; i++) {
      var ch = s.charAt(i);
      if (ch === '十') { total += (num || 1) * 10; num = 0; }
      else if (CN[ch] == null) return -1;
      else num = CN[ch];
    }
    return total + num;
  }
  var SEASON_RE = /第\s*([0-9]{1,3}|[零〇一二两三四五六七八九十]{1,3})\s*([季部篇])/;
  var EPISODE_RE = /第\s*([0-9]{1,3}|[零〇一二两三四五六七八九十]{1,3})\s*([集期话])/;

  function parseSeason(title) {
    if (window.LVSearchRank && typeof window.LVSearchRank.parseSeason === 'function') {
      try { return window.LVSearchRank.parseSeason(title); } catch (e) {}
    }
    var t = halfWidth(String(title || '')).toLowerCase();
    var m = t.match(SEASON_RE);
    var season = m ? cnToInt(m[1]) : 0;
    if (!(season > 0)) {
      m = t.match(/(?:season|s)\s*([0-9]{1,2})(?![0-9])/);
      if (m) season = parseInt(m[1], 10);
    }
    var label = season ? '第' + season + '季' : '';
    var rest = label ? t.split(label).join('') : t;
    return { norm: norm(t), base: norm(rest), season: season, label: label };
  }
  function stripSeason(title) {
    var t = String(title || '');
    var m = t.match(SEASON_RE);
    if (m) return (t.slice(0, m.index) + t.slice(m.index + m[0].length)).trim();
    m = t.match(/[（(]\s*(?:第)?\s*([0-9]{1,3}|[零〇一二两三四五六七八九十]{1,3})\s*[）)]\s*$/);
    if (m) return t.slice(0, m.index).trim();
    m = t.match(/(?:season|S)\s*([0-9]{1,2})\s*$/i);
    if (m) return t.slice(0, m.index).trim();
    return t;
  }

  /* ---------------- 规划 ---------------- */
  function pushVariant(list, seen, q, kind, note) {
    var n = norm(q);
    if (!n || seen[n]) return;
    seen[n] = 1;
    list.push({ q: String(q).trim(), kind: kind, note: note || '' });
  }

  /**
   * 主规划：返回
   *   { raw, norm, base, season, variants:[{q,kind}], corrections:[{q,kind}], display }
   * variants 给二阶段补搜；corrections 给三阶段纠错。
   */
  function plan(raw) {
    var text = String(raw == null ? '' : raw).trim();
    var hw = halfWidth(text);
    var simp = toSimplified(hw);
    var info = parseSeason(hw);
    var season = info.season || 0;
    var baseText = stripSeason(hw).trim();
    var baseNorm = norm(baseText);

    var variants = [], seen = {};
    if (simp !== hw) pushVariant(variants, seen, simp, 't2s', '繁转简');
    var despaced = hw.replace(/\s+/g, '');
    if (despaced !== hw) pushVariant(variants, seen, despaced, 'despace', '去空格');
    if (baseText && baseNorm && baseNorm !== norm(hw)) {
      pushVariant(variants, seen, baseText, 'base', '去季号');
    }
    if (season > 0 && baseText) {
      pushVariant(variants, seen, baseText + ' 第' + season + '季', 'season', '第' + season + '季');
    }
    // 「第二集/第二期」多半是想搜第二季，给一个确定性变体
    var m = hw.match(EPISODE_RE);
    if (m) {
      var n2 = cnToInt(m[1]);
      if (n2 > 0) pushVariant(variants, seen, hw.replace(m[0], '第' + n2 + '季'), 'episode', '集→季');
    }

    return {
      raw: text,
      norm: norm(hw),
      base: baseNorm,
      season: season,
      display: baseText || hw,
      variants: variants.slice(0, 3),
      corrections: correctionsFor(hw, season)
    };
  }

  /** 纠错候选：删尾字 + 逐位同音替换，只在主搜全空时用 */
  function correctionsFor(text, season) {
    var baseText = season > 0 ? stripSeason(text).trim() : text;
    var n = norm(baseText);
    var out = [], seen = {};
    if (n.length >= 3) pushVariant(out, seen, n.slice(0, -1), 'drop-tail', '去掉最后一个字');
    // 尾字打错：删尾就够（剩下的前缀仍是真片名的子串）
    // 中间打错：换同音字，先换倒数第二个（尾字交给上面那条）
    var positions = [];
    if (n.length >= 3) positions.push(n.length - 2);
    if (n.length >= 2) positions.push(n.length - 1);
    for (var p = 0; p < positions.length; p++) {
      var pos = positions[p];
      var ch = n.charAt(pos);
      var alts = homophones(ch, p === 0 ? 6 : 2);
      for (var a = 0; a < alts.length; a++) {
        if (out.length >= 8) break;
        pushVariant(out, seen, n.slice(0, pos) + alts[a] + n.slice(pos + 1), 'homo', '同音字 ' + ch + '→' + alts[a]);
      }
    }
    if (season > 0) {
      out = out.map(function (x) {
        return { q: x.q + ' 第' + season + '季', kind: x.kind, note: x.note };
      });
    }
    return out.slice(0, 8);
  }

  /** 给排序用：同音/近音的加分（只在 0..1 之间，不改档位） */
  function soundBonus(title, query) {
    var s = pinyinSim(title, query);
    if (s >= 1) return 14;
    if (s >= 0.88) return 8;
    if (s >= 0.75) return 3;
    return 0;
  }

  window.LVQuery = {
    norm: norm,
    halfWidth: halfWidth,
    toSimplified: toSimplified,
    pinyinOf: pinyinOf,
    pinyinSim: pinyinSim,
    homophones: homophones,
    parseSeason: parseSeason,
    stripSeason: stripSeason,
    plan: plan,
    correctionsFor: correctionsFor,
    soundBonus: soundBonus
  };
  log('loaded');
})();

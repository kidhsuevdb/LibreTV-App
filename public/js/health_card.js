/* ============================================================
 * health_card.js —— 体检卡（4.3.2）
 *
 * 只读：LVPerf（播放体验）+ LVSrcHealth（源台账），不发起任何探测、不改任何配置。
 * 生成时机：升级后第一次（版本变了）+ 每 7 天一次；只在设置页出现，不弹窗。
 * 历史：lvHealthHist 保留最近 6 次，用来做「上一版 → 这一版」的对比。
 * 兼容 Chromium 74。
 * ============================================================ */
(function () {
  'use strict';
  if (window.LVHealth) return;

  var K_CARD = 'lvHealthCard';
  var K_HIST = 'lvHealthHist';
  var WEEK = 7 * 86400000;

  function lsGet(k) {
    try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return null; }
  }
  function lsSet(k, v) {
    try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {}
  }
  function ver() {
    try { return (typeof SITE_CONFIG !== 'undefined' && SITE_CONFIG && SITE_CONFIG.version) || ''; } catch (e) { return ''; }
  }
  function nameOf(id) {
    id = String(id || '');
    if (/^https?:/i.test(id)) {
      try {
        var arr = window.LVWebSites && LVWebSites.list ? LVWebSites.list() : [];
        for (var i = 0; i < arr.length; i++) {
          if (String(arr[i].url || '').replace(/\/+$/, '') === id.replace(/\/+$/, '')) return arr[i].name || id;
        }
      } catch (e0) {}
      return id.replace(/^https?:\/\//, '').slice(0, 20);
    }
    try { if (window.LVSourcePool && LVSourcePool.nameOf) return LVSourcePool.nameOf(id); } catch (e) {}
    return id;
  }
  function ms(v) {
    v = Number(v) || 0;
    if (!v) return '暂无样本';
    return v >= 1000 ? (Math.round(v / 100) / 10) + 's' : Math.round(v) + 'ms';
  }
  function rate(ps) {
    var ok = ps.play.ok, fail = ps.play.fail;
    if (ok + fail <= 0) return -1;
    return Math.round(ok * 1000 / (ok + fail)) / 10;
  }

  /* 上一个版本的起播/成功率：从环形里按 ver 分组算。
     4.3.2 是第一次有体检卡，没有 lvHealthHist，但 4.3.1 的样本还在环里，
     所以升级后第一次打开就能看到「4.3.1 → 4.3.2」的对比。 */
  function prevFromSamples() {
    if (!window.LVPerf || !LVPerf.dump) return null;
    var list;
    try { list = JSON.parse(LVPerf.dump() || '[]'); } catch (e) { return null; }
    if (!Array.isArray(list) || !list.length) return null;
    var cur = ver();
    var groups = {};
    for (var i = 0; i < list.length; i++) {
      var e = list[i];
      if (!e || !e.ver || e.ver === cur) continue;
      var g = groups[e.ver] || (groups[e.ver] = { ver: e.ver, tt: [], ok: 0, fail: 0, at: 0 });
      if (e.ts > g.at) g.at = e.ts;
      if (e.kind === 'play' || e.kind === 'switch') {
        if (e.ok === 0) g.fail++;
        else if (e.ttff) { g.ok++; g.tt.push(e.ttff); }
      }
    }
    var best = null;
    for (var k in groups) {
      if (!groups[k].tt.length) continue;
      if (!best || groups[k].at > best.at) best = groups[k];
    }
    if (!best) return null;
    best.tt.sort(function (a, b) { return a - b; });
    var idx = Math.round((best.tt.length - 1) * 0.5);
    return {
      ver: best.ver,
      ttff: best.tt[idx],
      rate: (best.ok + best.fail) ? Math.round(best.ok * 1000 / (best.ok + best.fail)) / 10 : -1
    };
  }

  /* ---------------- 生成 ---------------- */
  function build() {
    var ps = (window.LVPerf && LVPerf.summary) ? LVPerf.summary() : null;
    var sh = (window.LVSrcHealth && LVSrcHealth.summary) ? LVSrcHealth.summary() : null;
    var items = [];
    var level = 'good';
    var n = ps ? (ps.ttff.n + ps.play.fail) : 0;
    var rt = ps ? rate(ps) : -1;

    if (!ps || ps.n === 0) {
      items.push({ tone: 'info', text: '这一版还没有样本。播放几次后再回来，这里会给出结论。' });
      return {
        ver: ver(), at: Date.now(), level: 'info', line: '数据不足 · 暂无样本', items: items,
        suggest: ['暂无可执行建议'], env: (window.LVPerf && LVPerf.env) ? LVPerf.env() : ''
      };
    }
    if (n < 5) {
      items.push({ tone: 'info', text: '样本只有 ' + n + ' 次，结论先不下；起播 ' + ms(ps.ttff.p50) + '。' });
    }

    /* 起播 */
    if (ps.ttff.n >= 3) {
      var t = ps.ttff.p50;
      var tone = t > 8000 ? 'bad' : (t > 4000 ? 'warn' : 'good');
      if (tone === 'bad') level = 'bad';
      else if (tone === 'warn' && level === 'good') level = 'warn';
      items.push({
        tone: tone,
        text: '起播 P50 ' + ms(t) + '（P95 ' + ms(ps.ttff.p95) + '，n=' + ps.ttff.n + '）' +
          (tone === 'bad' ? '，偏慢：优先换源或换线路。' : (tone === 'warn' ? '，可以接受，但还有优化空间。' : '，正常。'))
      });
    }
    /* 成功率 */
    if (rt >= 0) {
      var t2 = rt < 80 ? 'bad' : (rt < 95 ? 'warn' : 'good');
      if (t2 === 'bad') level = 'bad';
      else if (t2 === 'warn' && level === 'good') level = 'warn';
      items.push({
        tone: t2,
        text: '起播成功率 ' + rt + '%（成 ' + ps.play.ok + ' / 败 ' + ps.play.fail + ' / 中止 ' + ps.play.abort + '）' +
          (t2 === 'good' ? '' : '，失败多半来自源而不是播放器。')
      });
    }
    /* 卡顿 */
    if (ps.stall > 0) {
      if (ps.stall >= 5 && level === 'good') level = 'warn';
      items.push({ tone: ps.stall >= 5 ? 'warn' : 'info', text: '卡顿 ' + ps.stall + ' 次（每段 ≥300ms 记一次）。' });
    }
    /* 详情 / 首卡 */
    if (ps.detail.n >= 3 && ps.detail.p50 > 2500) {
      if (level === 'good') level = 'warn';
      items.push({ tone: 'warn', text: '详情 P50 ' + ms(ps.detail.p50) + '，接口偏慢。' });
    }
    if (ps.search.n >= 3 && ps.search.p50 > 3000) {
      if (level === 'good') level = 'warn';
      items.push({ tone: 'warn', text: '首卡 P50 ' + ms(ps.search.p50) + '，搜索链路偏慢。' });
    }
    /* 源台账 */
    if (sh && sh.total) {
      if (sh.down) {
        if (level === 'good') level = 'warn';
        var nm = sh.downs.slice(0, 2).map(function (x) { return nameOf(x.id); }).join('、');
        items.push({ tone: 'warn', text: sh.down + ' 个源最近不通（' + nm + '），点「体检」可复测。' });
      } else if (sh.ups.length) {
        items.push({ tone: 'good', text: '最近恢复：' + sh.ups.slice(-1).map(function (x) { return nameOf(x.id); }).join('') + '。' });
      }
    }

    /* 跨版本对比：只跟「上一个不同版本」比 */
    var hist = lsGet(K_HIST) || [];
    var prev = null;
    for (var i = hist.length - 1; i >= 0; i--) {
      if (hist[i] && hist[i].ver && hist[i].ver !== ver()) { prev = hist[i]; break; }
    }
    if (!prev) prev = prevFromSamples();
    if (prev && prev.ttff && ps.ttff.n >= 3) {
      var d = ps.ttff.p50 - prev.ttff;
      if (Math.abs(d) >= 300) {
        items.push({
          tone: d < 0 ? 'good' : 'warn',
          text: '对比 ' + prev.ver + '：起播 ' + ms(prev.ttff) + ' → ' + ms(ps.ttff.p50) +
            '（' + (d < 0 ? '快 ' : '慢 ') + ms(Math.abs(d)) + '）。'
        });
      }
    }

    /* 折叠行只承担一句结论：有样本就给数，没样本只给状态，不逐项占位 */
    var word = level === 'bad' ? '体验偏差' : (level === 'warn' ? '可用' : '运行良好');
    var line;
    if (!ps.n) {
      level = 'info';
      line = '数据不足 · 暂无样本';
    } else if (!ps.ttff.n) {
      line = word + ' · 暂无样本';
    } else {
      line = word + ' · 起播 ' + ms(ps.ttff.p50) + (rt >= 0 ? ' · 成功率 ' + rt + '%' : '');
    }

    /* 建议动作：只给建议，绝不执行 */
    var suggest = [];
    try {
      var sh2 = (window.LVSrcHealth && LVSrcHealth.summary) ? LVSrcHealth.summary() : null;
      if (sh2 && sh2.rows) {
        for (var si = 0; si < sh2.rows.length; si++) {
          var row = sh2.rows[si];
          if (row.p50 > 2000 && row.rate7 >= 0 && row.rate7 < 60 && row.total7 >= 2) {
            suggest.push('建议停用 ' + nameOf(row.id) + '（延迟 ' + ms(row.p50) + '，成功率 ' + row.rate7 + '%）');
          }
        }
      }
    } catch (eS) {}
    if (!suggest.length && ps.ttff.n >= 3 && ps.ttff.p50 > 4000 && rt >= 90) {
      suggest.push('起播偏慢但成功率正常，多为带宽，建议先不换源');
    }
    try {
      if (window.LVDeadClick) {
        var top1 = LVDeadClick.top(1)[0];
        if (top1 && (top1.dead || 0) > 0) {
          suggest.push('「' + top1.el + '」按钮无响应，已记录，将在下版修复');
        }
      }
    } catch (eD) {}
    if (!suggest.length) suggest.push('暂无可执行建议');

    return {
      ver: ver(), at: Date.now(), level: level, line: line,
      items: items.slice(0, 5),
      suggest: suggest.slice(0, 3),
      env: (window.LVPerf && LVPerf.env) ? LVPerf.env() : '',
      ttff: ps.ttff.p50, rate: rt
    };
  }

  function save(card) {
    lsSet(K_CARD, card);
    var hist = lsGet(K_HIST) || [];
    hist.push({ ver: card.ver, at: card.at, ttff: card.ttff || 0, rate: card.rate });
    if (hist.length > 6) hist = hist.slice(hist.length - 6);
    lsSet(K_HIST, hist);
  }

  var L = (window.LVHealth = {
    /* 该不该重新生成：没卡 / 版本变了 / 超过 7 天且有样本 */
    maybe: function () {
      var card = lsGet(K_CARD);
      if (!card || !card.items) return L.regen();
      if (card.ver !== ver()) return L.regen();
      if (Date.now() - (card.at || 0) > WEEK) return L.regen();
      return card;
    },
    regen: function () {
      var c = build();
      save(c);
      return c;
    },
    get: function () { return lsGet(K_CARD); },
    clear: function () {
      try { localStorage.removeItem(K_CARD); } catch (e) {}
      try { localStorage.removeItem(K_HIST); } catch (e) {}
    },
    /* 给设置页用：一行 + 明细 */
    html: function (card) {
      card = card || L.maybe();
      if (!card) return '';
      var tone = { good: '#34d399', warn: '#fbbf24', bad: '#f87171', info: '#7b869c' };
      var h = '<div class="lv-hc"><div class="lv-hc-line"><span class="lv-hc-dot" style="background:' +
        (tone[card.level] || tone.info) + '"></span>' + esc(card.line) + '</div>';
      h += '<div class="lv-hc-items">';
      for (var i = 0; i < card.items.length; i++) {
        var it = card.items[i];
        h += '<div class="lv-hc-item" style="color:' + (tone[it.tone] || tone.info) + '">· ' + esc(it.text) + '</div>';
      }
      h += '</div>';
      if (card.suggest && card.suggest.length) {
        for (var s2 = 0; s2 < card.suggest.length; s2++) {
          h += '<div class="lv-hc-item" style="color:#fbbf24">建议：' + esc(card.suggest[s2]) + '</div>';
        }
      }
      if (card.env) h += '<div class="lv-hc-at">样本环境：' + esc(card.env) + '</div>';
      h += '<div class="lv-hc-at">' + (card.ver ? 'v' + esc(card.ver) + ' · ' : '') + '本机 ' + fmt(card.at) + '</div></div>';
      return h;
    }
  });

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }
  function fmt(ts) {
    try {
      var d = new Date(Number(ts) + 8 * 3600 * 1000);
      return d.toISOString().slice(5, 16).replace('T', ' ');
    } catch (e) { return ''; }
  }
})();

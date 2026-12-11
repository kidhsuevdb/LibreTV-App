/* ============================================================
 * lv_reach.js —— 源可达性（全局公共能力，所有类别共用）
 * 用途：判断「当前这条网络到不到得了某个源」，供筛选页卡片、
 *       换源面板、起播顺延共用，不给任何类别开小灶。
 * 判据：打一次 ac=list（最小的 JSON），3 秒超时；失败即不可达。
 * 缓存：localStorage，10 分钟；换网络（online 事件）清空重探。
 * 兼容 Chromium 74。
 * ============================================================ */
(function () {
  'use strict';
  if (window.LVReach) return;

  var K = 'lvSrcReach';
  var TTL = 10 * 60 * 1000;
  var map = null;
  var inflight = {};

  function log() {
    try { console.log.apply(console, ['[lvreach]'].concat([].slice.call(arguments))); } catch (e) {}
  }

  function load() {
    if (map) return map;
    map = {};
    try {
      var c = JSON.parse(localStorage.getItem(K) || 'null');
      if (c && c.ts && Date.now() - c.ts < TTL && c.map) map = c.map;
    } catch (e) {}
    return map;
  }
  function save() {
    try { localStorage.setItem(K, JSON.stringify({ ts: Date.now(), map: map || {} })); } catch (e) {}
  }

  function apiOf(key) {
    try {
      var sites = window.API_SITES || {};
      var s = sites[key];
      return s && s.api ? String(s.api) : '';
    } catch (e) { return ''; }
  }

  var UA = 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36';

  function invokeFn() {
    try { if (window.__TAURI__ && window.__TAURI__.core && window.__TAURI__.core.invoke) return window.__TAURI__.core.invoke; } catch (e) {}
    try { if (window.__TAURI_INTERNALS__ && window.__TAURI_INTERNALS__.invoke) return window.__TAURI_INTERNALS__.invoke; } catch (e) {}
    return null;
  }

  /** 走 Rust 取 JSON（不受 CORS 限制）；没有原生层时退回 fetch */
  function getJSON(url) {
    var inv = invokeFn();
    if (inv) {
      return inv('make_http_request', {
        options: {
          url: url,
          method: 'GET',
          headers: { 'User-Agent': UA, Accept: 'application/json' },
          timeout_secs: 3
        }
      }).then(function (r) {
        if (!r || r.status < 200 || r.status >= 300 || !r.body) throw new Error('status ' + (r && r.status));
        return JSON.parse(r.body);
      });
    }
    return fetch(url, { cache: 'no-store' }).then(function (r) {
      if (!r.ok) throw new Error('http ' + r.status);
      return r.json();
    });
  }

  function probeOne(key) {
    if (inflight[key]) return inflight[key];
    var base = apiOf(key);
    if (!base) return Promise.resolve('unknown');
    var url = base.replace(/\/+$/, '') + '/api.php/provide/vod/?ac=list&pg=1';
    var p = getJSON(url)
      .then(function (j) { return (j && (j.class || j.list)) ? 'ok' : 'bad'; })
      .catch(function () { return 'bad'; })
      .then(function (v) {
        load()[key] = { v: v, ts: Date.now() };
        save();
        delete inflight[key];
        return v;
      });
    inflight[key] = p;
    return p;
  }

  /** 并发探测一批源，返回 {key: 'ok'|'bad'|'unknown'} */
  function probe(keys) {
    var uniq = [], seen = {};
    (keys || []).forEach(function (k) {
      k = String(k || '');
      if (!k || seen[k]) return;
      seen[k] = 1;
      uniq.push(k);
    });
    if (!uniq.length) return Promise.resolve(status());
    var i = 0;
    function worker() {
      if (i >= uniq.length) return Promise.resolve();
      var k = uniq[i++];
      return probeOne(k).then(worker);
    }
    var n = Math.min(3, uniq.length), tasks = [];
    for (var j = 0; j < n; j++) tasks.push(worker());
    return Promise.all(tasks).then(function () { return status(); });
  }

  /** 单个源：'ok' | 'bad' | 'unknown' */
  function status(key) {
    var m = load()[String(key || '')];
    return (m && m.v) || 'unknown';
  }
  function isBad(key) { return status(key) === 'bad'; }
  /** 这一组源是不是全都已知不可达（空组返回 false） */
  function allBad(keys) {
    var arr = (keys || []).filter(Boolean);
    if (!arr.length) return false;
    for (var i = 0; i < arr.length; i++) if (status(arr[i]) !== 'bad') return false;
    return true;
  }

  /** 清空缓存（换网络 / 手动重探） */
  function reset() {
    map = {};
    try { localStorage.removeItem(K); } catch (e) {}
  }

  /** 按片名在某个源里搜一次，返回 {id, s, t} 或 null（只认带 m3u8 的） */
  function search(key, title) {
    var base = apiOf(key);
    if (!base || !title) return Promise.resolve(null);
    var url = base.replace(/\/+$/, '') + '/api.php/provide/vod/?ac=videolist&wd=' + encodeURIComponent(title);
    return getJSON(url).then(function (j) {
      var list = (j && j.list) || [];
      for (var i = 0; i < list.length; i++) {
        var v = list[i];
        if (!v || !v.vod_id) continue;
        if (!/\.m3u8/i.test(String(v.vod_play_url || ''))) continue;
        return { id: String(v.vod_id), s: key, t: v.vod_name || title };
      }
      return null;
    }).catch(function () { return null; });
  }

  /** 给容器里的卡片打「本机连不上」标记；卡片需带 data-src */
  function paint(root) {
    var el = root || document;
    var cards = el.querySelectorAll('[data-src]');
    for (var i = 0; i < cards.length; i++) {
      var alts = [];
      try { alts = JSON.parse(cards[i].getAttribute('data-alts') || '[]'); } catch (e) {}
      var bad = allBad([cards[i].getAttribute('data-src')].concat(alts));
      cards[i].classList.toggle('lv-bad', bad);
    }
  }

  function injectStyle() {
    if (document.getElementById('lv-reach-style')) return;
    var s = document.createElement('style');
    s.id = 'lv-reach-style';
    s.textContent = [
      '.lv-bad{position:relative;opacity:.55;filter:grayscale(.75)}',
      '.lv-bad:after{content:"本机连不上";position:absolute;left:6px;top:6px;z-index:3;background:rgba(0,0,0,.78);color:#ff9b93;font-size:11px;line-height:1.4;padding:2px 7px;border-radius:6px;font-weight:400}'
    ].join('\n');
    document.head.appendChild(s);
  }

  try {
    window.addEventListener('online', function () { reset(); log('online → 清空'); });
  } catch (e) {}

  window.LVReach = {
    status: status,
    isBad: isBad,
    allBad: allBad,
    probe: probe,
    search: search,
    reset: reset,
    paint: paint,
    style: injectStyle
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', injectStyle);
  else injectStyle();
})();

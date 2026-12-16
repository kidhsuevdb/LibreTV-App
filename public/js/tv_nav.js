/* ============================================================
 * LibreTV TV 模式：遥控器焦点导航
 * - 只在原生层声明 __TV_MODE（Android TV / 盒子）时启用，手机版行为不变
 * - 方向键 = 按几何位置找最近的可见控件；OK = 点击 / 弹输入法；BACK = 关闭弹窗 / 回首页 / 确认退出
 * - 播放页：OK 播放暂停，左右快进后退，BACK 退出影院模式
 * 全部逻辑对任何一步失败都静默降级，不影响页面本身。
 * ============================================================ */
(function () {
  'use strict';

  if (window.__LV_TV_NAV__) return;
  window.__LV_TV_NAV__ = true;
  var IS_PLAYER = /player\.html$/i.test(location.pathname.split('?')[0]);
  var active = false;
  var curEl = null;
  var lastContentEl = null;
  var lastBackAt = 0;
  var autoCinemaDone = false;
  var userExitedCinema = false;
  var lastSeekAt = 0;
  var seekHoldDir = 0;
  var seekHoldStart = 0;
  var seekHoldLast = 0;
  var seekHoldTotal = 0;
  var speedApi = function () {
    try { return window.LVPlayerSpeed || null; } catch (e) { return null; }
  };
  function log() {
    try {
      console.log.apply(console, ['[tv]'].concat([].slice.call(arguments)));
    } catch (e) {}
  }
  function qs(id) {
    try {
      return document.getElementById(id);
    } catch (e) {
      return null;
    }
  }
  function rect(el) {
    return el.getBoundingClientRect();
  }
  function visible(el) {
    if (!el || !el.getBoundingClientRect) return false;
    var r = el.getBoundingClientRect();
    if (r.width < 6 || r.height < 6) return false;
    if (r.bottom < -4000 || r.top > 40000) return false;
    var cs;
    try {
      cs = getComputedStyle(el);
    } catch (e) {
      return false;
    }
    if (!cs) return false;
    if (cs.display === 'none' || cs.visibility === 'hidden') return false;
    if (parseFloat(cs.opacity) < 0.15) return false;
    return true;
  }
  function shown(el) {
    if (!el) return false;
    if (el.classList && el.classList.contains('hidden')) return false;
    return visible(el);
  }

  /* ---------------- 样式 ---------------- */
  function injectCss() {
    if (qs('lv-tv-css')) return;
    var st = document.createElement('style');
    st.id = 'lv-tv-css';
    st.textContent = ['html{font-size:18px}', '::-webkit-scrollbar{width:0;height:0}', '.tv-focus{outline:4px solid #f5c518 !important;outline-offset:-4px !important;', '  border-radius:10px;box-shadow:0 0 0 7px rgba(245,197,24,.22);z-index:9;position:relative}', 'body.tv-cinema .tv-focus{outline:none !important;box-shadow:none}', '#lv-tv-toast{position:fixed;left:50%;bottom:56px;transform:translateX(-50%);z-index:2147483647;', '  background:rgba(0,0,0,.86);color:#fff;padding:10px 22px;border-radius:999px;font-size:15px;', '  border:1px solid rgba(255,255,255,.18);display:none;pointer-events:none}', '#lv-tv-toast.show{display:block}', 'body.tv-rail #bottomNav{top:0;bottom:0;right:auto;left:0;width:112px;height:auto;flex-direction:column;justify-content:center;align-items:stretch;gap:4px;padding:14px 10px;background:#0b0d12;border-top:0;border-right:1px solid #2a2f3a}', 'body.tv-rail #bottomNav .nav-item{flex:0 0 auto;width:100%;padding:12px 4px;border-radius:14px;opacity:.62;transition:opacity .15s,background .15s}', 'body.tv-rail #bottomNav .nav-item.active{opacity:1;background:rgba(219,39,119,.16)}', 'body.tv-rail #bottomNav .nav-item svg{width:32px;height:32px;margin-bottom:6px}', 'body.tv-rail #bottomNav .nav-item span{font-size:15px;line-height:1}', 'body.tv-rail #bottomNav .nav-item.tv-focus{opacity:1;background:rgba(245,197,24,.18);outline-offset:-4px !important}', 'body.tv-rail main{padding-left:112px !important;padding-bottom:96px !important}', 'body.tv-rail footer,body.tv-player footer{display:none !important}', '.tv-card-focus.tv-focus{outline:none !important;position:relative !important;box-shadow:none !important}', '.tv-card-focus.tv-focus::after{content:"";position:absolute;left:0;top:0;right:0;bottom:0;border:4px solid #f5c518;border-radius:inherit;pointer-events:none;z-index:20}', '.dplayer.tv-focus{outline-offset:-4px !important}',/* 4.4.1：海报→选集浮层。电视上把弹层和集数按钮放大，三米外能看清 */'.lv-resume-btn{display:block;width:100%;margin:0 0 14px;padding:16px 18px;border-radius:12px;border:1px solid rgba(0,204,255,.5);background:rgba(0,204,255,.12);color:#4fd6ff;font-size:22px;font-weight:700;text-align:center}','.lv-resume-btn.tv-focus{outline:4px solid #f5c518 !important;outline-offset:-4px !important}','#modalContent #episodesGrid{grid-template-columns:repeat(6,minmax(0,1fr)) !important;gap:10px !important}','#modalContent .episode-btn{min-height:58px !important;font-size:19px !important;padding:8px 10px !important}','#modalContent .episode-btn.lv-current{border-color:#00ccff !important;color:#00ccff !important;background:rgba(0,204,255,.12) !important}','#modal .max-w-3xl,#modal .max-w-4xl{max-width:92vw !important}','#modal{max-height:92vh !important}','body.tv-doc .lv-ep-tools,body.tv-player .lv-ep-tools{display:none !important}'].join('\n');
    document.head.appendChild(st);
  }
  function toast(msg, ms) {
    var t = qs('lv-tv-toast');
    if (!t) {
      t = document.createElement('div');
      t.id = 'lv-tv-toast';
      document.body.appendChild(t);
    }
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(t.__timer);
    t.__timer = setTimeout(function () {
      t.classList.remove('show');
    }, ms || 1600);
  }

  /* ---------------- 可聚焦控件 ---------------- */
  var MODAL_IDS = ['lvSheetOverlay', 'modal', 'customTagModal', 'passwordModal', 'disclaimerModal', 'lvWebBrowseHost'];
  function scopeRoot() {
    if (kbEl && kbEl.style.display !== 'none') return kbEl;
    for (var i = 0; i < MODAL_IDS.length; i++) {
      var m = qs(MODAL_IDS[i]);
      if (m && shown(m)) return m;
    }
    var drawers = document.querySelectorAll('.lv-src-panel,.lv-ep-panel,.lv-drawer,.lv-panel');
    for (var j = 0; j < drawers.length; j++) {
      if (shown(drawers[j])) return drawers[j];
    }
    return document.body;
  }
  function collect(root) {
    var sel = 'a[href],button,input,select,textarea,[onclick],[tabindex],[role="button"],[class*="cursor-pointer"]';
    var nodes = [].slice.call((root || document.body).querySelectorAll(sel));
    var out = [];
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      if (el.tagName === 'INPUT' && el.type === 'hidden') continue;
      if (el.hasAttribute('disabled') || el.getAttribute('aria-hidden') === 'true') continue;
      // 播放页的“返回”按钮交给遥控器 BACK，不进焦点表，避免一进来 OK 就退出
      if (IS_PLAYER && el.id === 'goBack') continue;
      var clicky = el.hasAttribute('onclick') || el.getAttribute('role') === 'button' || String(el.className || '').indexOf('cursor-pointer') >= 0;
      if (el.tabIndex < 0 && !clicky) continue;
      if (!visible(el)) continue;
      out.push(el);
    }
    // 同一个 onclick 的嵌套元素只留最外层，避免海报和标题按钮重复聚焦
    out = out.filter(function (el) {
      var oc = el.getAttribute && el.getAttribute('onclick');
      if (!oc) return true;
      for (var k = 0; k < out.length; k++) {
        var o = out[k];
        if (o !== el && o.contains(el) && o.getAttribute && o.getAttribute('onclick') === oc) return false;
      }
      return true;
    });
    // 一张海报卡在 DOM 里常被拆成「海报 / 标题」两个可点节点：
    // 这里按“卡容器”归并，一张卡只留一个焦点位
    var roots = [],
      cands = [];
    for (var m = 0; m < out.length; m++) {
      var rt = cardRoot(out[m]) || out[m];
      var at = roots.indexOf(rt);
      if (at === -1) {
        roots.push(rt);
        cands.push([out[m]]);
      } else {
        cands[at].push(out[m]);
      }
    }
    // 焦点框画在卡容器上，但 OK 必须点“自带动作”的那个节点：
    // 卡容器自己常有 cursor-pointer却没有 onclick，点它不会向下冒泡到海报的 onclick。
    for (var n = 0; n < roots.length; n++) {
      var pick = null;
      if (hasAction(roots[n])) {
        pick = roots[n];
      } else {
        var cs = cands[n];
        for (var q = 0; q < cs.length; q++) {
          if (cs[q] !== roots[n] && hasAction(cs[q])) {
            pick = cs[q];
            break;
          }
        }
      }
      try {
        roots[n].__tvAction = pick && pick !== roots[n] ? pick : null;
      } catch (e) {}
    }
    return roots;
  }
  /** 这个节点自己是否带动作（onclick / 外链 / data-url） */
  function hasAction(el) {
    if (!el || !el.getAttribute) return false;
    if (el.getAttribute('onclick')) return true;
    if (el.getAttribute('data-url')) return true;
    if (el.tagName === 'A') return true;
    return false;
  }
  /** 真要点的节点：自己没有动作时，取卡内第一个有动作且可见的后代 */
  function actionOf(el) {
    if (!el) return el;
    if (hasAction(el)) return el;
    var kids = [];
    try {
      kids = el.querySelectorAll ? el.querySelectorAll('[onclick],[data-url],a[href]') : [];
    } catch (e) {}
    for (var i = 0; i < kids.length; i++) {
      if (hasAction(kids[i]) && visible(kids[i])) return kids[i];
    }
    return el;
  }
  /** 找一张卡的容器：先向上找到最近的含图祖先，再在「同宽、更高、图片数 1~2」的范围里继续上探 */
  function cardRoot(el) {
    if (!el || !el.getBoundingClientRect) return el;
    /* 4.4.2：按钮是独立控件，不要把它和整个弹层/卡片归并成一个焦点位。
       首页新片详情里「播放最新集」是 button，曾被上探到内含海报的 #lvSheet，
       结果按 ↓ 会先跳到弹层根节点（看起来像整个详情框），再去关×/搜其他源。 */
    if (el.tagName === 'BUTTON') return el;
    // 筛选控件区是窄按钮 + 宽分组头混排，按「卡容器」归并会把分组头全吃掉，
    // 表现就是方向键从筛选项直接跳到结果卡片。这里整块豁免。
    if (el.closest && el.closest('#douban-filter-controls-area')) return el;
    var baseW = el.getBoundingClientRect().width;
    if (baseW < 80) return el;
    var card = el,
      i = 0;
    while (card && i++ < 4) {
      if (card.getElementsByTagName && card.getElementsByTagName('img').length > 0) break;
      var up = card.parentElement;
      if (!up || up === document.body) {
        card = null;
        break;
      }
      var ur = up.getBoundingClientRect();
      if (ur.width > baseW * 1.6 + 24) {
        card = null;
        break;
      }
      card = up;
    }
    if (!card) return el;
    for (var hops = 0; hops < 4; hops++) {
      var p = card.parentElement;
      if (!p || p === document.body) break;
      var imgs = p.getElementsByTagName('img').length;
      if (imgs < 1 || imgs > 2) break;
      var cr = card.getBoundingClientRect(),
        pr = p.getBoundingClientRect();
      if (pr.width < 80 || Math.abs(pr.width - cr.width) > 6) break;
      if (pr.height < cr.height + 10) break;
      card = p;
    }
    return card;
  }
  function list() {
    return collect(scopeRoot());
  }
  function clearRing() {
    if (curEl && curEl.classList) curEl.classList.remove('tv-focus');
    curEl = null;
  }
  /* 聚焦停留 250ms 就预取详情，OK 时直接出弹窗（对标“秒进”详情页） */
  var prefetchTimer = null;
  function schedulePrefetch(el) {
    if (IS_PLAYER || !el) return;
    var action = el.__tvAction || actionOf(el);
    var oc = action && action.getAttribute ? action.getAttribute('onclick') : null;
    if (!oc) return;
    var m = oc.match(/showDetails\('([^']*)','([^']*)','([^']*)'\)/);
    if (!m) return;
    clearTimeout(prefetchTimer);
    prefetchTimer = setTimeout(function () {
      if (curEl !== el) return;
      try {
        if (typeof window.lvPrefetchDetail === 'function') window.lvPrefetchDetail(m[1], m[3]);
      } catch (e) {}
    }, 250);
  }
  function focusEl(el, scroll) {
    if (!el) return;
    if (curEl === el) return;
    if (curEl && curEl !== el && (curEl.tagName === 'INPUT' || curEl.tagName === 'TEXTAREA')) {
      try {
        curEl.blur();
      } catch (e) {}
    }
    if (curEl && curEl.classList) curEl.classList.remove('tv-focus');
    curEl = el;
    try {
      el.classList.add('tv-focus');
      // 海报卡用内侧描边，避免被 carousel 的 overflow 裁掉
      if (el.querySelector && el.querySelector('img')) {
        var pr = el.getBoundingClientRect();
        if (pr.width >= 120 && pr.height >= 150) el.classList.add('tv-card-focus');
      }
    } catch (e) {}
    try {
      el.focus({
        preventScroll: true
      });
    } catch (e) {
      try {
        el.focus();
      } catch (e2) {}
    }
    if (zoneOf(el) !== 'nav') lastContentEl = el;
    try {
      schedulePrefetch(el);
    } catch (e) {}
    if (scroll !== false && zoneOf(el) !== 'nav') {
      try {
        el.scrollIntoView({
          block: 'nearest',
          inline: 'center'
        });
      } catch (e) {}
    }
  }
  function pickDefault() {
    if (IS_PLAYER) {
      var dp = playerDp();
      if (dp && dp.container && visible(dp.container)) return dp.container;
    }
    var l = list();
    if (!l.length) return null;
    var header = document.querySelector('header');
    var footer = document.querySelector('footer');
    var page = document.querySelector('.page-content:not(.hidden)');
    var fallback = null;
    for (var i = 0; i < l.length; i++) {
      var el = l[i];
      if (footer && footer.contains(el)) continue;
      if (zoneOf(el) === 'nav') continue;
      if (header && header.contains(el)) {
        if (!fallback) fallback = el;
        continue;
      }
      if (page && page.contains(el)) return el;
      if (!fallback) fallback = el;
    }
    return fallback || l[0];
  }

  /** 弹窗打开后把焦点收进弹窗，别留在背后的卡片上 */

  /* ---------------- 电视自带软键盘（绕开系统 T9） ---------------- */
  var kbEl = null;
  var kbInput = null;
  var KB_ROWS = ['1234567890'.split(''), 'QWERTYUIOP'.split(''), 'ASDFGHJKL'.split(''), 'ZXCVBNM'.split('')];
  function kbCss() {
    if (document.getElementById('lv-kb-css')) return;
    var st = document.createElement('style');
    st.id = 'lv-kb-css';
    st.textContent = ['#lv-kb{position:fixed;left:0;right:0;bottom:0;z-index:2147483000;display:none;flex-direction:column;background:rgba(12,14,20,.97);border-top:1px solid #2a2f3a;padding:10px 16px 14px}', '#lv-kb .kb-head{display:flex;align-items:center;margin-bottom:8px}', '#lv-kb .kb-title{color:#9aa4b2;font-size:14px}', '#lv-kb .kb-preview{color:#fff;font-size:20px;font-weight:600;min-height:30px;background:#171b24;border:1px solid #2a2f3a;border-radius:8px;padding:4px 12px;flex:1;margin:0 12px;overflow:hidden;white-space:nowrap}', '#lv-kb .kb-row{display:flex;justify-content:center;margin-top:6px}', '#lv-kb .tv-kb-key{width:58px;height:44px;border-radius:8px;background:#1e2430;color:#fff;border:1px solid #2f3745;font-size:17px;line-height:1;margin:0 3px}', '#lv-kb .tv-kb-key.wide{width:120px}', '#lv-kb .tv-kb-key.accent{background:#e11d63;border-color:#e11d63}'].join('\n');
    document.head.appendChild(st);
  }
  function updateKbPreview() {
    if (!kbEl || !kbInput) return;
    var pr = kbEl.querySelector('.kb-preview');
    if (pr) pr.textContent = kbInput.value || '';
  }
  function kbAppend(ch) {
    if (!kbInput) return;
    kbInput.value = (kbInput.value || '') + ch;
    updateKbPreview();
  }
  function kbBackspace() {
    if (!kbInput) return;
    var v = kbInput.value || '';
    kbInput.value = v.slice(0, Math.max(0, v.length - 1));
    updateKbPreview();
  }
  function kbSearch() {
    var input = kbInput;
    closeKeyboard();
    if (input && input.id === 'searchInput' && typeof window.search === 'function') {
      try {
        window.search();
      } catch (e) {}
    }
    setTimeout(function () {
      focusResults();
    }, 400);
  }
  function buildKeyboard() {
    kbCss();
    var el = document.createElement('div');
    el.id = 'lv-kb';
    var head = document.createElement('div');
    head.className = 'kb-head';
    var title = document.createElement('div');
    title.className = 'kb-title';
    title.textContent = '输入';
    var prev = document.createElement('div');
    prev.className = 'kb-preview';
    var done = document.createElement('button');
    done.className = 'tv-kb-key accent';
    done.textContent = '搜索';
    done.addEventListener('click', kbSearch);
    head.appendChild(title);
    head.appendChild(prev);
    head.appendChild(done);
    el.appendChild(head);
    KB_ROWS.forEach(function (row) {
      var r = document.createElement('div');
      r.className = 'kb-row';
      row.forEach(function (ch) {
        var b = document.createElement('button');
        b.className = 'tv-kb-key';
        b.textContent = ch;
        b.addEventListener('click', function () {
          kbAppend(ch.toLowerCase());
        });
        r.appendChild(b);
      });
      el.appendChild(r);
    });
    var last = document.createElement('div');
    last.className = 'kb-row';
    ['空格', '删除', '清空', '取消'].forEach(function (label) {
      var b = document.createElement('button');
      b.className = 'tv-kb-key wide';
      b.textContent = label;
      b.addEventListener('click', function () {
        if (label === '空格') kbAppend(' ');else if (label === '删除') kbBackspace();else if (label === '清空') {
          if (kbInput) {
            kbInput.value = '';
            updateKbPreview();
          }
        } else closeKeyboard();
      });
      last.appendChild(b);
    });
    el.appendChild(last);
    document.body.appendChild(el);
    kbEl = el;
  }
  function openKeyboard(input) {
    if (!kbEl) buildKeyboard();
    kbInput = input;
    try {
      input.readOnly = true;
    } catch (e) {}
    kbEl.style.display = 'flex';
    updateKbPreview();
    setTimeout(function () {
      var keys = kbEl.querySelectorAll('.tv-kb-key');
      focusEl(keys[10] || keys[0]);
    }, 60);
  }
  function closeKeyboard() {
    if (!kbEl) return;
    kbEl.style.display = 'none';
    var input = kbInput;
    kbInput = null;
    if (input) {
      setTimeout(function () {
        try {
          if (document.body.contains(input)) focusEl(input);
        } catch (e) {}
      }, 60);
    }
  }
  function focusResults() {
    /* 搜完落到第一张卡：结果可能在点“搜索”后 6–10 秒才到，等不到就一直等 */
    var tries = 0;
    (function step() {
      tries++;
      var box = document.getElementById('results') || document.getElementById('resultsArea');
      var first = box ? collect(box)[0] : null;
      if (first) {
        var cls = String(first.className || '');
        if (cls.indexOf('lv-empty') >= 0) { first = null; }
      }
      if (first) { focusEl(first); return; }
      if (tries < 48) setTimeout(step, 250);
    })();
  }
  function handleClickSideEffects(el) {
    var cls = String(el.className || '');
    if (cls.indexOf('nav-item') >= 0) {
      // 切页后把焦点带进新页面（比如切到“搜索”直接落在输入框）
      setTimeout(function () {
        focusEl(pickDefault());
      }, 600);
    }
    if ((el.textContent || '').trim() === '搜索') focusResults();
  }
  function focusIntoOverlay() {
    setTimeout(function () {
      var root = scopeRoot();
      if (!root || root === document.body) return;
      if (curEl && root.contains(curEl)) return;
      if (root.id === 'modal' && typeof window.__tvFocusModal === 'function') {
        window.__tvFocusModal();
        return;
      }
      var first = collect(root)[0];
      if (first) focusEl(first);
    }, 450);
  }
  /** 内嵌浏览器浮层打开后，把遥控器焦点搬进去（否则 OK 会点到底下的卡片） */
  window.__tvFocusOverlay = function () {
    setTimeout(function () {
      var root = qs('lvWebBrowseHost');
      if (!root || !shown(root)) return;
      var first = collect(root)[0];
      if (first) focusEl(first);
    }, 150);
  };

  function zoneOf(el) {
    return el && el.closest && el.closest('#bottomNav') ? 'nav' : 'content';
  }
  function navItems() {
    var n = qs('bottomNav');
    return n ? collect(n) : [];
  }
  function nearestNav(cy) {
    var items = navItems();
    var best = null,
      bd = Infinity;
    for (var i = 0; i < items.length; i++) {
      var r = rect(items[i]);
      var d = Math.abs(r.top + r.height / 2 - cy);
      if (d < bd) {
        bd = d;
        best = items[i];
      }
    }
    return best;
  }
  function focusNav() {
    var items = navItems();
    if (!items.length) return false;
    var active = document.querySelector('#bottomNav .nav-item.active');
    focusEl(active && items.indexOf(active) >= 0 ? active : items[0]);
    return true;
  }
  function pick(dir) {
    var l = list();
    if (!l.length) return null;
    if (!curEl || l.indexOf(curEl) === -1) return l[0];
    var curZone = zoneOf(curEl);
    var cr = rect(curEl);
    var ccx = cr.left + cr.width / 2,
      ccy = cr.top + cr.height / 2;
    // 左侧导航是独立分区：上下只在导航内走，右键回内容，左键到头
    if (curZone === 'nav') {
      if (dir === 'left') return null;
      if (dir === 'right') {
        if (lastContentEl && document.body.contains(lastContentEl) && visible(lastContentEl)) return lastContentEl;
        var d = pickDefault();
        return d && zoneOf(d) !== 'nav' ? d : null;
      }
      var items = navItems();
      var idx = items.indexOf(curEl);
      if (idx < 0) return items[0] || null;
      if (dir === 'up') return items[idx - 1] || null;
      if (dir === 'down') return items[idx + 1] || null;
      return null;
    }
    var best = null,
      bestScore = Infinity;
    var far = null,
      farScore = Infinity;
    for (var i = 0; i < l.length; i++) {
      var el = l[i];
      if (el === curEl) continue;
      if (zoneOf(el) === 'nav') continue;
      var r = rect(el);
      if (r.width < 6 || r.height < 6) continue;
      var x = r.left + r.width / 2,
        y = r.top + r.height / 2;
      var dx = x - ccx,
        dy = y - ccy;
      var score;
      if (dir === 'right' || dir === 'left') {
        if (dir === 'right' ? dx < 6 : dx > -6) continue;
        var ov = Math.max(0, Math.min(cr.bottom, r.bottom) - Math.max(cr.top, r.top));
        score = Math.abs(dx) + (ov > 0 ? 0 : Math.abs(dy) * 3);
        if (ov <= 0) {
          // 不同行（比如上面那排分类条）不参与左右移动，只作最后兜底
          if (score < farScore) {
            farScore = score;
            far = el;
          }
          continue;
        }
      } else {
        if (dir === 'down' ? dy < 6 : dy > -6) continue;
        var ovx = Math.max(0, Math.min(cr.right, r.right) - Math.max(cr.left, r.left));
        score = Math.abs(dy) + (ovx > 0 ? 0 : Math.abs(dx) * 3);
      }
      if (score < bestScore) {
        bestScore = score;
        best = el;
      }
    }
    if (best) return best;
    // 同一行已经到头：← 进左侧导航（导航不在时退回旧行为）
    if (dir === 'left' && qs('bottomNav')) return nearestNav(ccy);
    if (far) return far;
    return null;
  }
  function move(dir) {
    var el = pick(dir);
    if (el) focusEl(el);else if (!curEl) focusEl(pickDefault());
  }

  /* ---------------- 弹窗 ---------------- */
  function closeTopModal() {
    for (var i = 0; i < MODAL_IDS.length; i++) {
      var m = qs(MODAL_IDS[i]);
      if (!m || !shown(m)) continue;
      var id = MODAL_IDS[i];
      // 内嵌浏览器浮层：交给它自己的 close，保证 iframe 地址和标题也清掉
      if (id === 'lvSheetOverlay' && window.LVSheet && typeof window.LVSheet.close === 'function') {
        window.LVSheet.close();
        return true;
      }
      if (id === 'lvWebBrowseHost' && window.LVWebBrowse && typeof window.LVWebBrowse.close === 'function') {
        window.LVWebBrowse.close();
        return true;
      }
      if (id === 'modal' && typeof window.closeModal === 'function') {
        window.closeModal();
        return true;
      }
      if (id === 'customTagModal' && typeof window.hideAddCustomApiForm === 'function') {
        window.hideAddCustomApiForm();
        return true;
      }
      m.classList.add('hidden');
      m.style.display = 'none';
      return true;
    }
    var drawers = document.querySelectorAll('.lv-src-panel,.lv-ep-panel,.lv-drawer,.lv-panel');
    for (var j = 0; j < drawers.length; j++) {
      if (!shown(drawers[j])) continue;
      var mask = drawers[j].closest ? drawers[j].closest('.lv-src-mask') : null;
      var host = mask || drawers[j].parentElement;
      try {
        if (mask) mask.remove();else drawers[j].remove();
      } catch (e) {}
      if (host && typeof window.lvCloseDrawer === 'function') {
        try {
          window.lvCloseDrawer();
        } catch (e) {}
      }
      // 关掉抽屉后把焦点还给内容区，别停在已删除的节点上
      setTimeout(function () {
        if (!curEl || !document.body.contains(curEl)) focusEl(pickDefault());
      }, 60);
      return true;
    }
    return false;
  }

  /* ---------------- 播放页 ---------------- */
  function playerDp() {
    // player_vars.js 用 `let dp` 声明：它是全局词法绑定，不是 window 属性，
    // 所以必须直接读 dp，读 window.dp 永远是 undefined
    try {
      if (typeof dp !== 'undefined' && dp) return dp;
    } catch (e) {}
    try {
      return window.dp || null;
    } catch (e) {
      return null;
    }
  }
  function inCinema() {
    var dp = playerDp();
    try {
      return !!(dp && dp.fullScreen && dp.fullScreen.isFullScreen && dp.fullScreen.isFullScreen('web'));
    } catch (e) {
      return false;
    }
  }
  function enterCinema() {
    var dp = playerDp();
    if (!dp || !dp.fullScreen) return;
    try {
      dp.fullScreen.request('web');
    } catch (e) {}
    setTimeout(function () {
      if (inCinema()) {
        document.body.classList.add('tv-cinema');
        clearRing();
        toast('OK 暂停/继续 · ↓ 选操作 · ←/→ 快进/快退 · 返回回列表', 2600);
      }
    }, 500);
  }
  function exitCinema() {
    var dp = playerDp();
    try {
      // 必须传 'web'，DPlayer 的 cancel() 默认是浏览器全屏，传空会退不掉
      if (dp && dp.fullScreen) dp.fullScreen.cancel('web');
    } catch (e) {}
    document.body.classList.remove('tv-cinema');
    setTimeout(function () {
      try {
        if (dp && dp.container && dp.container.classList.contains('dplayer-fulled')) {
          dp.container.classList.remove('dplayer-fulled');
          document.body.classList.remove('dplayer-web-fullscreen-fix');
        }
      } catch (e) {}
    }, 400);
    userExitedCinema = true;
    setTimeout(function () {
      var dp = playerDp();
      focusEl(dp && dp.container ? dp.container : qs('goBack'), true);
    }, 250);
  }
  /* 起播自动进影院：默认开，设置里「播放时自动全屏」关掉即恢复手动 */
  function cinemaWanted() {
    try {
      var f = JSON.parse(localStorage.getItem('lvFlags') || '{}') || {};
      return f.tvCinema !== false;
    } catch (e) {
      return true;
    }
  }
  /* 顶栏补一个「全屏」按钮：焦点几何选不到视频时也有明确入口 */
  function injectFullBtn() {
    var hd = document.querySelector('header');
    if (!hd || qs('tvFullBtn')) return;
    var b = document.createElement('button');
    b.type = 'button';
    b.id = 'tvFullBtn';
    b.textContent = '⛶ 全屏';
    b.style.cssText = 'margin-left:8px;padding:6px 12px;border-radius:8px;border:1px solid #333;'
      + 'background:#222;color:#e5e7eb;font-size:14px;white-space:nowrap';
    b.addEventListener('click', function () {
      if (inCinema()) exitCinema(); else enterCinema();
    });
    hd.appendChild(b);
  }
  window.__tvEnterCinema = enterCinema;
  window.__tvExitCinema = exitCinema;
  function togglePlay() {
    var dp = playerDp();
    if (!dp) return;
    try {
      if (dp.video && !dp.video.paused) dp.pause();else dp.play();
    } catch (e) {}
  }
  function fmtJump(sec) {
    sec = Math.max(0, Math.round(Number(sec) || 0));
    var m = Math.floor(sec / 60), s = sec % 60;
    if (!m) return sec + ' 秒';
    return m + ' 分' + (s ? s + ' 秒' : '');
  }
  function seekByHold(dir) {
    var dp = playerDp();
    if (!dp || !dp.video) return;
    /* 遥控器长按只发重复方向键，没有抬起事件；用“最后一次连发”判断松手。
       按住越久，每步从 10 秒逐档升到 30/60/120 秒；200ms 节流防止一秒跳飞。 */
    var now = Date.now();
    if (seekHoldDir !== dir || now - seekHoldLast > 260) {
      seekHoldDir = dir;
      seekHoldStart = now;
      seekHoldTotal = 0;
    }
    seekHoldLast = now;
    if (now - lastSeekAt < 200) return;
    lastSeekAt = now;
    var held = now - seekHoldStart;
    var step = held >= 4500 ? 120 : held >= 2500 ? 60 : held >= 1000 ? 30 : 10;
    var delta = dir * step;
    try {
      var d = dp.video.duration || 0;
      var t = (dp.video.currentTime || 0) + delta;
      if (t < 0) t = 0;
      if (d > 0 && t > d - 1) t = d - 1;
      dp.seek(t);
      seekHoldTotal += step;
      toast((dir > 0 ? '快进 ' : '快退 ') + fmtJump(step) +
        (seekHoldTotal > step ? ' · 本次已 ' + fmtJump(seekHoldTotal) : ''), 900);
    } catch (e) {}
  }
  function bindCinema() {
    if (autoCinemaDone) return;
    var dp = playerDp();
    if (!dp) return;
    autoCinemaDone = true;
    try {
      // 视频框自己成为可聚焦元素
      if (dp.container) {
        dp.container.setAttribute('tabindex', '0');
        dp.container.setAttribute('data-lv-video', '1');
        // 4.3.0-TV：焦点必须落在视频上，不能留在右上角「上一页」（OK 会误退出）
        setTimeout(function () {
          if (!curEl || !document.body.contains(curEl)) focusEl(dp.container, true);
        }, 400);
        setTimeout(function () {
          if (inCinema() || !visible(dp.container)) return;
          var hd = document.querySelector('header');
          if (!curEl || (hd && hd.contains(curEl))) focusEl(dp.container, true);
        }, 1200);
      }
      // 起播自动进影院（可在设置里关）；只做一次，用户退出后不再强拉
      try {
        if (dp.video) {
          var onFirstPlay = function () {
            try { dp.video.removeEventListener('playing', onFirstPlay); } catch (e) {}
            if (cinemaWanted()) enterCinema();
          };
          dp.video.addEventListener('playing', onFirstPlay);
        }
      } catch (e) {}
      injectFullBtn();
      dp.on('fullscreen', function () {
        document.body.classList.remove('tv-cinema');
      });
      dp.on('fullscreen_cancel', function () {
        document.body.classList.remove('tv-cinema');
      });
    } catch (e) {}
  }
  function isVideoEl(el) {
    var dp = playerDp();
    return !!(dp && dp.container && el === dp.container);
  }
  function controlsOn() {
    var dp = playerDp();
    try {
      return !!(dp && dp.container && !dp.container.classList.contains('dplayer-hide-controller'));
    } catch (e) {
      return false;
    }
  }
  function showControls() {
    var dp = playerDp();
    if (!dp) return;
    /* 4.3.3：统一走 LVControls（4 秒、单一计时器）；没有它时退回旧逻辑 */
    if (window.LVControls) { LVControls.show(dp); return; }
    try {
      dp.container.classList.remove('dplayer-hide-controller');
      if (dp.controller && dp.controller.setAutoHide) dp.controller.setAutoHide();
    } catch (e) {}
  }
  function webOverlayOpen() {
    var h = document.getElementById('lvWebBrowseHost');
    return !!(h && shown(h));
  }
  function drawerOpen() {
    var m = document.getElementById('lv-src-mask') || document.getElementById('lv-ep-mask');
    return !!(m && shown(m));
  }
  function playerKey(name) {
    var dir = name === 'UP' ? 'up' : name === 'DOWN' ? 'down' : name === 'LEFT' ? 'left' : name === 'RIGHT' ? 'right' : '';

    /* 0. 网页源浮层：光标模式 */
    if (webOverlayOpen() && window.LVWebBrowse && typeof window.LVWebBrowse.key === 'function') {
      return window.LVWebBrowse.key(name);
    }

    /* 1. 右侧抽屉打开：按键只服务抽屉，避免误触播放/快进 */
    if (drawerOpen()) {
      if (name === 'BACK') {
        closeTopModal();
        if (window.LVTVHUD) setTimeout(function () { window.LVTVHUD.show(true); }, 60);
        return 'handled';
      }
      if (name === 'OK') {
        if (curEl) { try { curEl.click(); } catch (e) {} }
        return 'handled';
      }
      if (dir) { move(dir); return 'handled'; }
      return 'handled';
    }

    /* 2. 片尾连播倒计时：OK 取消，BACK 回列表 */
    if (window.LVTVHUD && window.LVTVHUD.isNextCounting && window.LVTVHUD.isNextCounting()) {
      if (name === 'OK') { window.LVTVHUD.cancelNext(); return 'handled'; }
      if (name === 'BACK') { window.LVTVHUD.leave(); return 'handled'; }
      if (dir) return 'handled';
    }

    /* 3. HUD 有焦点：只服务 HUD */
    if (window.LVTVHUD && window.LVTVHUD.isFocus && window.LVTVHUD.isFocus()) {
      if (name === 'OK') { window.LVTVHUD.activate(); return 'handled'; }
      if (dir) { window.LVTVHUD.move(dir); return 'handled'; }
      if (name === 'BACK') { window.LVTVHUD.hide(); return 'handled'; }
      return 'handled';
    }

    /* 4. 全屏：OK 暂停/继续，↓ 进按钮，↑ 只看信息，←/→ ±10 秒 */
    var __immersive = false;
    try { __immersive = document.documentElement.className.indexOf('lv-tv-immersive') >= 0; } catch (eImm) {}
    if (inCinema() || __immersive || (window.LVTVHUD && window.LVTVHUD.isShown && window.LVTVHUD.isShown())) {
      if (name === 'OK') { togglePlay(); return 'handled'; }
      if (name === 'LEFT') { seekByHold(-1); if (window.LVTVHUD) window.LVTVHUD.show(false, 2200); return 'handled'; }
      if (name === 'RIGHT') { seekByHold(1); if (window.LVTVHUD) window.LVTVHUD.show(false, 2200); return 'handled'; }
      if (name === 'UP') { if (window.LVTVHUD) window.LVTVHUD.show(false, 4000); return 'handled'; }
      if (name === 'DOWN') { if (window.LVTVHUD) window.LVTVHUD.show(true); return 'handled'; }
      if (name === 'BACK') { if (window.LVTVHUD) window.LVTVHUD.leave(); return 'handled'; }
    }

    /* 4.3.0-TV：视频容器很高（竖屏片可达 2000px），几何最近邻选不中它，
       于是顶栏按「下」永远到不了视频。这里给一条显式顺序：顶栏 → 视频。 */
    if (name === 'DOWN' && !inCinema()) {
      var dpv = playerDp();
      if (dpv && dpv.container && curEl !== dpv.container) {
        var hd0 = document.querySelector('header');
        if (!curEl || (hd0 && hd0.contains(curEl))) {
          focusEl(dpv.container, true);
          return 'handled';
        }
      }
    }
    // 倍速面板开着时，方向键在面板内选档，BACK 只关面板
    var sp = speedApi();
    if (sp && sp.isOpen && sp.isOpen()) {
      if (name === 'BACK') { sp.close(); return 'handled'; }
      if (name === 'OK') {
        if (curEl) { try { curEl.click(); } catch (e) {} }
        return 'handled';
      }
      if (name === 'UP' || name === 'DOWN' || name === 'LEFT' || name === 'RIGHT') {
        var dir2 = name === 'UP' ? 'up' : name === 'DOWN' ? 'down' : name === 'LEFT' ? 'left' : 'right';
        if (sp.step && sp.step(dir2)) return 'handled';
        move(dir2);
        return 'handled';
      }
    }
    if (name === 'BACK') {
      // 播放页永远先回列表/搜索页，不再先“清焦点”白按一次
      clearRing();
      // 兜底：goBack 走 history 时可能被 bfcache 吞掉，300ms 还在播放页就直接回首页
      setTimeout(function () {
        try {
          if (/player\.html/i.test(location.pathname)) location.replace('index.html');
        } catch (e) {}
      }, 300);
      if (typeof window.goBack === 'function') {
        try {
          window.goBack({
            preventDefault: function () {}
          });
          return 'handled';
        } catch (e) {}
      }
      if (history.length > 1) {
        history.back();
        return 'handled';
      }
      window.location.href = 'index.html';
      return 'handled';
    }
    if (name === 'OK') {
      if (!curEl) {
        focusEl(pickDefault());
        return 'handled';
      }
      if (isVideoEl(curEl)) {
        enterCinema();
        return 'handled';
      }
      var el = curEl;
      if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
        try {
          el.focus();
        } catch (e) {}
        return 'ime';
      }
      try {
        var act = el.__tvAction;
        if (!act || !document.body.contains(act)) act = actionOf(el);
        act.click();
      } catch (e) {}
      handleClickSideEffects(el);
      focusIntoOverlay();
      return 'handled';
    }
    move(name === 'UP' ? 'up' : name === 'DOWN' ? 'down' : name === 'LEFT' ? 'left' : 'right');
    return 'handled';
  }

  /* ---------------- 首页 / 其他页 ---------------- */
  function currentPageId() {
    var pages = document.querySelectorAll('.page-content');
    for (var i = 0; i < pages.length; i++) {
      if (shown(pages[i])) return pages[i].id || '';
    }
    return '';
  }
  function homeBack() {
    if (closeTopModal()) return 'handled';
    /* 3.4.3：历史页多选时，返回先退多选，不要直接回首页 */
    if (typeof window.lvHistoryBack === 'function' && window.lvHistoryBack()) return 'handled';
    var id = currentPageId();
    if (id && id !== 'page-home') {
      if (typeof window.navigateToTab === 'function') {
        try {
          window.navigateToTab('home');
          return 'handled';
        } catch (e) {}
      }
    }
    if (!qs('bottomNav')) {
      if (history.length > 1) {
        history.back();
        return 'handled';
      }
      window.location.href = 'index.html';
      return 'handled';
    }
    /* 4.3.0-TV：首页第一次返回就提示退出并进入确认窗口（以前要三次才退，
       和电视习惯不符），期间焦点收回导航区。 */
    if (curEl && zoneOf(curEl) !== 'nav') focusNav();
    var now = Date.now();
    if (now - lastBackAt < 2200) return 'exit';
    lastBackAt = now;
    toast('再按一次返回键退出 LibreTV', 1800);
    return 'handled';
  }
  function press() {
    if (!curEl) {
      var d = pickDefault();
      if (d) focusEl(d);
      return 'handled';
    }
    var el = curEl;
    if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
      // 交给原生 showIme()，拉起系统输入法（酷开 T9）
      return 'ime';
    }
    if (el.tagName === 'SELECT') {
      return 'ime';
    }
    try {
      var act2 = el.__tvAction;
      if (!act2 || !document.body.contains(act2)) act2 = actionOf(el);
      act2.click();
    } catch (e) {}
    handleClickSideEffects(el);
    focusIntoOverlay();
    return 'handled';
  }
  function navKey(name) {
    if (name === 'BACK') {
      if (kbEl && kbEl.style.display !== 'none') {
        closeKeyboard();
        return 'handled';
      }
      if (window.LVSheet && typeof window.LVSheet.isOpen === 'function' && window.LVSheet.isOpen()) {
        window.LVSheet.close();
        return 'handled';
      }
      return homeBack();
    }
    if (name === 'OK') return press();
    move(name === 'UP' ? 'up' : name === 'DOWN' ? 'down' : name === 'LEFT' ? 'left' : 'right');
    return 'handled';
  }
  function handle(name) {
    if (!active) activate();
    try {
      /* 网页源浮层：方向键交给虚拟光标，不再在工具条按钮间打转 */
      if (webOverlayOpen() && window.LVWebBrowse && typeof window.LVWebBrowse.key === 'function') {
        return window.LVWebBrowse.key(name);
      }
      /* 4.4.2：TV 详情弹层有自己的显式焦点顺序，先于几何焦点表处理。 */
      if (!IS_PLAYER && window.__tvDetailVisible && window.__tvDetailVisible()) {
        var __td = window.__tvDetailKey ? window.__tvDetailKey(name) : '';
        if (__td) return __td;
      }
      if (IS_PLAYER) return playerKey(name);
      return navKey(name);
    } catch (e) {
      log('key error', name, e);
      return 'handled';
    }
  }
  /** 电视版不打开任何外部网页：点外链只提示，不让 WebView 跳走 */
  function blockExternal() {
    if (window.__lvBlockExt) return;
    window.__lvBlockExt = true;
    document.addEventListener('click', function (e) {
      var t = e.target;
      var a = null;
      try {
        a = t && t.closest ? t.closest('a[href]') : null;
      } catch (err) {}
      if (!a) return;
      var href = String(a.getAttribute('href') || '');
      if (!href || href.charAt(0) === '#' || href.indexOf('javascript:') === 0) return;
      if (/^(\.\/)?(index|player|about|privacy|watch)\.html/i.test(href) || href.indexOf('./') === 0) return;
      if (/^https?:/i.test(href) || a.getAttribute('target') === '_blank') {
        e.preventDefault();
        e.stopPropagation();
        toast('电视版不打开外部网页', 1600);
      }
    }, true);
    try {
      window.open = function () {
        toast('电视版不打开外部网页', 1600);
        return null;
      };
    } catch (e) {}
  }
  var bodyTvClass = '';
  function activate() {
    if (active) return;
    active = true;
    injectCss();
    /* 电视标志由 tv_nav 自己兜底：原生注入的 __TV_MODE 在整页导航后会丢，
       丢了会让「关于」显示手机版、首页 feed 走手机布局 */
    try { window.__TV_MODE = true; } catch (e0) {}
    try {
      bodyTvClass = qs('bottomNav') ? 'tv-rail' : IS_PLAYER ? 'tv-player' : 'tv-doc';
      document.body.classList.add(bodyTvClass);
    } catch (e) {}
    blockExternal();
    // 输入框交回系统输入法（酷开 T9 全拼）；自绘键盘只打英文，已停用
    setTimeout(function () {
      var si = document.getElementById('searchInput');
      if (si) {
        try {
          si.readOnly = false;
          si.removeAttribute('readonly');
        } catch (e) {}
      }
    }, 800);
    log('TV mode on', IS_PLAYER ? 'player' : 'main');
    if (IS_PLAYER) {
      var tries = 0;
      var t = setInterval(function () {
        tries++;
        if (playerDp()) {
          clearInterval(t);
          bindCinema();
        } else if (tries > 60) clearInterval(t);
      }, 250);
    } else {
      setTimeout(function () {
        if (!curEl) focusEl(pickDefault());
      }, 900);
      /* 从播放页返回时，把焦点还给上次点开的那张卡（结果会重新搜一遍） */
      try {
        var rt = sessionStorage.getItem('lvReturnTitle');
        if (rt) {
          sessionStorage.removeItem('lvReturnTitle');
          var tries2 = 0;
          var iv = setInterval(function () {
            tries2++;
            var cards = document.querySelectorAll('#results .lv-search-card, #lvFeedHome .lvf-card, #lvFeedHome .lvf-hero');
            for (var ci = 0; ci < cards.length; ci++) {
              if ((cards[ci].innerText || '').indexOf(rt) >= 0) {
                focusEl(cards[ci], true);
                clearInterval(iv);
                return;
              }
            }
            if (tries2 > 24) clearInterval(iv);
          }, 500);
        }
      } catch (eR) {}
    }
    // 页面切换后，焦点元素可能被移除，自动兜底
    setInterval(function () {
      if (!active) return;
      // 切页时 ui.js 会重写 body.className，tv-rail/tv-player 会被抹掉，补回来
      try {
        if (bodyTvClass && !document.body.classList.contains(bodyTvClass)) {
          document.body.classList.add(bodyTvClass);
        }
        window.__TV_MODE = true;
      } catch (eB) {}
      if (curEl && (!document.body.contains(curEl) || !visible(curEl))) {
        clearRing();
        focusEl(pickDefault());
      }
    }, 1500);
  }

  // 输入法/键盘的回车：搜索框里直接回车就提交，省得再挪到搜索按钮
  document.addEventListener('keydown', function (e) {
    if (!active || e.key !== 'Enter') return;
    var t = e.target;
    if (!t || t.tagName !== 'INPUT' && t.tagName !== 'TEXTAREA') return;
    if (t.id === 'searchInput') {
      e.preventDefault();
      // 按 id 找搜索按钮：输入框旁边现在还有「清空」，不能取第一个 button
      var btn = document.getElementById('searchSubmitBtn');
      if (!btn) {
        var wrap = t.parentElement;
        btn = wrap ? wrap.querySelector('button') : null;
      }
      if (btn) {
        try {
          btn.click();
        } catch (err) {}
      }
      try {
        t.blur();
      } catch (err) {}
    }
  }, true);
  window.__tvKey = function (name) {
    return handle(String(name || '').toUpperCase());
  };
  window.__tvFocus = function (el) {
    try {
      focusEl(el);
    } catch (e) {}
  };
  /** 详情弹窗是异步填充的：填完再进弹窗，优先落在第一集，少按两次方向键 */
  window.__tvFocusModal = function () {
    /* 详情页正在异步填料，或电视专属详情已接管，别再让旧逻辑抢焦点。 */
    if (window.__tvDetailPending || (window.__tvDetailVisible && window.__tvDetailVisible())) return;
    var tries = 0;
    (function step() {
      tries++;
      setTimeout(function () {
        var m = qs('modal');
        if (!m || !shown(m)) return;
        var eps = m.querySelectorAll('.episode-btn');
        var first = null;
        /* 4.4.1：“继续第 N 集”优先；没有就落在当前集，再没有才第一集 */
        var resume = m.querySelector('#lvResumeBtn');
        if (resume && visible(resume)) first = resume;
        if (!first) {
          var curEp = m.querySelector('.episode-btn.lv-current');
          if (curEp && visible(curEp)) first = curEp;
        }
        if (!first) {
          for (var i = 0; i < eps.length; i++) {
            if (visible(eps[i])) { first = eps[i]; break; }
          }
        }
        if (!first) {
          /* 分集还没渲染：先别抢焦点（否则会落在右上角「×」，一按 OK 就把弹窗关了） */
          if (tries < 12) { step(); return; }
          var play = m.querySelector('.lv-mode-tabs button:not([disabled]), #modalContent button');
          first = play && visible(play) ? play : collect(m)[0];
        }
        if (first) focusEl(first);
      }, 120);
    })();
  };
  /** 搜索出结果后把焦点送进结果区：点海报 → 搜索 这条链路上不能丢焦点 */
  window.__tvFocusResults = function () {
    focusResults();
  };
  window.__tvBoot = function () {
    try {
      activate();
    } catch (e) {}
  };

  // 4.4.2：TV 构建在 <head> 就写入了 __TV_MODE，这里立即激活，不再等第一轮 300ms 计时。
  // 原生层稍后才写 __TV_MODE 的情况继续轮询兜底。
  if (window.__TV_MODE) {
    activate();
  } else {
    var bootTries = 0;
    var bootTimer = setInterval(function () {
      if (window.__TV_MODE) {
        clearInterval(bootTimer);
        activate();
        return;
      }
      if (++bootTries > 60) clearInterval(bootTimer);
    }, 300);
  }
})();

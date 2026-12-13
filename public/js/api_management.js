/* ============================================================
 * 4.0.1 · 设置页「采集源」卡片（原内置 API + 自定义 API 合并）
 *
 * 设计原则：
 *   1. 一张卡只放一种能力：采集源（直连 API）与网页源分开。
 *   2. 行 = 源：状态灯 / 名称 / 域名 / 延迟 / 开关 / ⋯（测试·改地址·停用）
 *   3. 生命周期：内置源只停用不删除，可改地址；自定义源才真删。
 *   4. 「更新源」= 全池深度测（搜索→m3u8→首分片），通过的自动收录并勾选。
 *
 * 兼容 Chromium 74；不碰搜索/播放逻辑，只改 selectedAPIs 与 API_SITES 地址。
 * ============================================================ */
(function () {
  'use strict';

  var K_LAST = 'lvSrcLastV1';
  var running = false;

  function log() {
    try { console.log.apply(console, ['[srcui]'].concat([].slice.call(arguments))); } catch (e) {}
  }
  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }
  function readLast() {
    try { return JSON.parse(localStorage.getItem(K_LAST) || '{}') || {}; } catch (e) { return {}; }
  }
  function writeLast(m) {
    try { localStorage.setItem(K_LAST, JSON.stringify(m)); } catch (e) {}
  }
  function lastOf(id) { return readLast()[id] || null; }
  function hostOf(u) {
    var m = String(u || '').match(/^https?:\/\/([^\/]+)/i);
    return m ? m[1] : String(u || '').replace(/^https?:\/\//i, '');
  }
  function fmtMs(ms) {
    if (!ms && ms !== 0) return '';
    return ms < 1000 ? ms + 'ms' : (ms / 1000).toFixed(1) + 's';
  }
  function fmtAgo(ts) {
    if (!ts) return '还没体检';
    var d = new Date(ts);
    function p(n) { return n < 10 ? '0' + n : n; }
    return (d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }
  function pool() { return window.LVSourcePool || null; }
  function sel() {
    return Array.isArray(selectedAPIs) ? selectedAPIs : [];
  }
  function setSel(a) {
    selectedAPIs = a;
    try { localStorage.setItem('selectedAPIs', JSON.stringify(a)); } catch (e) {}
    if (typeof window.LVSourcePool !== 'undefined' && LVSourcePool.markKnown) {
      LVSourcePool.markKnown(a.filter(function (id) { return id.indexOf('custom_') !== 0; }));
    }
    try { if (window.LVReach && LVReach.reset) LVReach.reset(); } catch (e) {}
    updateCounts();
  }
  function isCustom(id) { return /^custom_\d+$/.test(id); }
  function customIndexOf(id) { return parseInt(String(id).slice(7), 10); }

  /* ---------------- 样式 ---------------- */
  function injectCss() {
    if ($('lvSrcCss')) return;
    var st = document.createElement('style');
    st.id = 'lvSrcCss';
    st.textContent = [
      '.lv-src-card{background:#151515;border:1px solid #242424;border-radius:12px;padding:12px 12px 10px}',
      '.lv-src-head{display:flex;align-items:flex-start;justify-content:space-between;gap:8px}',
      '.lv-src-title{font-size:14px;color:#e5e7eb;font-weight:600;line-height:1.3}',
      '.lv-src-title small{display:block;font-weight:400;font-size:11px;color:#7b869c;margin-top:3px}',
      '.lv-src-actions{display:flex;gap:6px;flex-shrink:0}',
      '.lv-src-btn{background:#1e2534;border:1px solid #2d3748;color:#dbe3f0;border-radius:8px;padding:5px 10px;font-size:12px;cursor:pointer}',
      '.lv-src-btn[disabled]{opacity:.5}',
      '.lv-src-btn.pri{background:#be185d;border-color:#be185d;color:#fff}',
      '.lv-src-meta{font-size:11px;color:#6b7280;margin:6px 0 2px}',
      '.lv-src-row{display:flex;align-items:center;gap:8px;padding:7px 4px;border-bottom:1px solid #1d2330;min-height:40px}',
      '.lv-src-row:last-child{border-bottom:0}',
      '.lv-src-dot{width:8px;height:8px;border-radius:50%;background:#4b5563;flex:0 0 auto}',
      '.lv-src-dot.ok{background:#34d399;box-shadow:0 0 6px rgba(52,211,153,.6)}',
      '.lv-src-dot.bad{background:#f87171}',
      '.lv-src-main{flex:1;min-width:0}',
      '.lv-src-name{font-size:12.5px;color:#dbe3f0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.lv-src-name .lv-src-tag{font-size:9px;color:#93c5fd;border:1px solid #1e40af;border-radius:4px;padding:0 3px;margin-left:4px;vertical-align:1px}',
      '.lv-src-host{font-size:10.5px;color:#6b7280;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:1px}',
      '.lv-src-ms{font-size:10.5px;color:#8b95a7;flex:0 0 auto}',
      '.lv-src-ms.bad{color:#f87171}',
      '.lv-src-switch{width:34px;height:19px;border-radius:10px;background:#374151;border:0;position:relative;flex:0 0 auto;cursor:pointer}',
      '.lv-src-switch:after{content:"";position:absolute;left:2px;top:2px;width:15px;height:15px;border-radius:50%;background:#e5e7eb;transition:transform .15s}',
      '.lv-src-switch.on{background:#be185d}',
      '.lv-src-switch.on:after{transform:translateX(15px)}',
      '.lv-src-more{background:none;border:0;color:#8b95a7;font-size:18px;line-height:1;padding:2px 4px;cursor:pointer}',
      '.lv-src-fold{font-size:11.5px;color:#7b869c;padding:8px 2px 2px;cursor:pointer;user-select:none}',
      '.lv-src-offlist{opacity:.75}',
      '.lv-src-add{width:100%;background:none;border:1px dashed #333c4d;color:#93a3bd;border-radius:8px;padding:7px;font-size:12px;margin-top:8px;cursor:pointer}',
      '.lv-src-form{margin-top:8px;background:#101318;border:1px solid #242b38;border-radius:10px;padding:8px}',
      '.lv-src-form input{width:100%;box-sizing:border-box;background:#0b0e13;border:1px solid #2a3242;color:#e5e7eb;border-radius:7px;padding:6px 8px;font-size:12px;margin-bottom:6px}',
      '.lv-src-form .row{display:flex;gap:6px}',
      '.lv-src-form .row .lv-src-btn{flex:1}',
      '.lv-src-menu{position:absolute;right:10px;background:#1b2130;border:1px solid #2d3748;border-radius:10px;box-shadow:0 10px 30px rgba(0,0,0,.55);z-index:60;overflow:hidden;min-width:132px}',
      '.lv-src-menu button{display:block;width:100%;background:none;border:0;border-bottom:1px solid #232b3a;color:#dbe3f0;text-align:left;padding:10px 12px;font-size:12.5px;cursor:pointer}',
      '.lv-src-menu button:last-child{border-bottom:0}',
      '.lv-src-menu button.danger{color:#f87171}',
      '#lvSrcMask{position:fixed;left:0;top:0;right:0;bottom:0;background:rgba(0,0,0,.62);z-index:2147483000;display:flex;align-items:flex-end;justify-content:center}',
      '#lvSrcMask .lv-src-panel{width:100%;max-width:640px;max-height:82vh;overflow:auto;background:#141414;border:1px solid #2c2c2c;border-radius:16px 16px 0 0;padding:14px;color:#eee;box-sizing:border-box}',
      '.lv-src-sheet-h{display:flex;align-items:center;justify-content:space-between;font-size:14px;margin-bottom:10px}',
      '.lv-src-sheet-h button{background:none;border:0;color:#93a3bd;font-size:13px;cursor:pointer}',
      '.lv-src-prog{height:5px;background:#232b3a;border-radius:3px;overflow:hidden;margin:6px 0 10px}',
      '.lv-src-prog i{display:block;height:100%;background:#ec4899;width:0;transition:width .2s}',
      '.lv-src-log{font-size:11.5px;line-height:1.7;max-height:44vh;overflow:auto;color:#9aa4b5}',
      '.lv-src-log .ok{color:#34d399}',
      '.lv-src-log .bad{color:#f87171}',
      '.lv-src-confirm{font-size:13px;color:#c7d0de;line-height:1.6;margin:4px 0 14px}',
      '.lv-src-btnrow{display:flex;gap:8px}',
      '.lv-src-btnrow .lv-src-btn{flex:1;padding:9px 10px;font-size:13px}',
      '@media(max-width:360px){.lv-src-ms{display:none}}'
    ].join('\n');
    document.head.appendChild(st);
  }

  /* ---------------- 共享弹层 ---------------- */
  function closeSheet() {
    var m = $('lvSrcMask');
    if (m && m.parentNode) m.parentNode.removeChild(m);
  }
  function sheet(title, bodyHtml, onMount) {
    closeSheet();
    var mask = document.createElement('div');
    mask.id = 'lvSrcMask';
    mask.className = 'lv-src-mask';
    mask.innerHTML = '<div class="lv-src-panel"><div class="lv-src-sheet-h"><span>' + esc(title) + '</span>'
      + '<button type="button" data-x>关闭</button></div>' + bodyHtml + '</div>';
    document.body.appendChild(mask);
    mask.addEventListener('click', function (e) {
      if (e.target === mask) closeSheet();
    });
    var x = mask.querySelector('[data-x]');
    if (x) x.addEventListener('click', closeSheet);
    if (onMount) onMount(mask);
    return mask;
  }
  window.LVSrcUI = { sheet: sheet, closeSheet: closeSheet, esc: esc, ensureCss: injectCss, toast: function (m, t) { if (typeof showToast === 'function') showToast(m, t || 'info'); } };

  function confirmBox(title, msg, okText, cb, danger) {
    sheet(title, '<div class="lv-src-confirm">' + esc(msg) + '</div>'
      + '<div class="lv-src-btnrow"><button class="lv-src-btn" data-no>取消</button>'
      + '<button class="lv-src-btn ' + (danger ? 'pri' : '') + '" data-yes>' + esc(okText) + '</button></div>',
      function (m) {
        m.querySelector('[data-no]').addEventListener('click', closeSheet);
        m.querySelector('[data-yes]').addEventListener('click', function () { closeSheet(); cb(); });
      });
  }

  /* ---------------- 行 ---------------- */
  function dotClass(id) {
    var l = lastOf(id);
    if (!l) return '';
    return l.ok ? 'ok' : 'bad';
  }
  function msText(id) {
    var l = lastOf(id);
    if (!l) return '';
    return l.ok ? fmtMs(l.ms) : (l.reason || '不可用');
  }
  function builtinName(id) {
    var p = pool();
    return p ? p.nameOf(id) : id;
  }
  function builtinApi(id) {
    var p = pool();
    var s = p ? p.siteOf(id) : null;
    return s ? s.api : '';
  }
  function customName(i) {
    var c = (typeof customAPIs !== 'undefined' && customAPIs) ? customAPIs[i] : null;
    return c ? (c.name || '自定义源') : '';
  }
  function customUrl(i) {
    var c = (typeof customAPIs !== 'undefined' && customAPIs) ? customAPIs[i] : null;
    return c ? (c.url || c.api || '') : '';
  }

  function stateTag(id, last) {
    try {
      if (!window.LVFlags || !LVFlags.get('srcState') || !window.LVSrcState) return '';
      if (isCustom(id)) return '';
      var st = LVSrcState.stateOf(id);
      if (st === 'manual_on' && last && last.ok === false) {
        return '<div class="lv-src-host" style="color:#fbbf24">体检失败·可疑，保留你的选择</div>';
      }
      if (st === 'manual_off' && last && last.ok === true) {
        return '<div class="lv-src-host" style="color:#34d399">体检通过，可手动开启</div>';
      }
      if (st === 'manual_on') return '<span class="lv-src-tag" style="color:#93c5fd;border-color:#1e40af">手动开</span>';
      if (st === 'manual_off') return '<span class="lv-src-tag" style="color:#9aa4b2;border-color:#374151">手动关</span>';
      if (st === 'legacy') return '<span class="lv-src-tag" style="color:#fbbf24;border-color:#92400e">待确认</span>';
    } catch (e) {}
    return '';
  }
  function rowHtml(id) {
    var custom = isCustom(id);
    var i = custom ? customIndexOf(id) : -1;
    var name = custom ? customName(i) : builtinName(id);
    var url = custom ? customUrl(i) : builtinApi(id);
    var on = sel().indexOf(id) >= 0;
    var tag = custom ? '<span class="lv-src-tag">自定义</span>' : '';
    var extra = custom ? '' : (pool() && pool().overrideOf(id) ? '<span class="lv-src-tag" style="color:#fbbf24;border-color:#92400e">改址</span>' : '');
    return '<div class="lv-src-row" data-id="' + esc(id) + '">'
      + '<span class="lv-src-dot ' + dotClass(id) + '"></span>'
      + '<div class="lv-src-main"><div class="lv-src-name">' + esc(name) + tag + extra + stateTag(id, lastOf(id)) + '</div>'
      + '<div class="lv-src-host">' + esc(hostOf(url)) + '</div></div>'
      + '<span class="lv-src-ms ' + (lastOf(id) && !lastOf(id).ok ? 'bad' : '') + '">' + esc(msText(id)) + '</span>'
      + '<button class="lv-src-switch ' + (on ? 'on' : '') + '" role="switch" aria-checked="' + on + '" data-toggle="' + esc(id) + '" type="button"></button>'
      + '<button class="lv-src-more" type="button" data-more="' + esc(id) + '">⋯</button>'
      + '</div>';
  }

  /* ---------------- 菜单 ---------------- */
  function openMenu(btn, id) {
    var old = document.querySelector('.lv-src-menu');
    if (old && old.parentNode) old.parentNode.removeChild(old);
    var custom = isCustom(id);
    var items = '<button type="button" data-act="test">测试这个源</button>';
    if (!custom) items += '<button type="button" data-act="edit">改地址</button>';
    if (custom) items += '<button type="button" data-act="edit">编辑名称/地址</button>';
    items += '<button type="button" data-act="' + (custom ? 'remove' : 'stop') + '" class="danger">' + (custom ? '删除' : '停用') + '</button>';
    var m = document.createElement('div');
    m.className = 'lv-src-menu lv-panel';
    m.innerHTML = items;
    document.body.appendChild(m);
    var r = btn.getBoundingClientRect();
    m.style.top = (r.bottom + window.scrollY + 4) + 'px';
    m.style.left = Math.max(8, Math.min(r.right - 132, window.innerWidth - 140)) + 'px';
    m.style.right = 'auto';
    m.style.position = 'absolute';
    function away(e) {
      if (!m.contains(e.target) && e.target !== btn) { cleanup(); }
    }
    function cleanup() {
      if (m.parentNode) m.parentNode.removeChild(m);
      document.removeEventListener('click', away, true);
    }
    setTimeout(function () { document.addEventListener('click', away, true); }, 0);
    m.querySelectorAll('button').forEach(function (b) {
      b.addEventListener('click', function () {
        var act = b.getAttribute('data-act');
        cleanup();
        if (act === 'test') testOne(id);
        if (act === 'edit') editSource(id);
        if (act === 'stop') stopSource(id);
        if (act === 'remove') removeCustom(id);
      });
    });
  }

  /* ---------------- 动作 ---------------- */
  function toggle(id, on) {
    /* 用户手动开关 = 表态；体检从此不许覆盖 */
    try {
      if (window.LVFlags && LVFlags.get('srcState') && window.LVSrcState) LVSrcState.setUser(id, on);
    } catch (eS) {}
    var a = sel().slice();
    var at = a.indexOf(id);
    if (on && at < 0) a.push(id);
    if (!on && at >= 0) a.splice(at, 1);
    setSel(a);
    render();
  }
  function stopSource(id) {
    toggle(id, false);
    LVSrcUI.toast('已停用，源还在「已停用」里，随时能开回来', 'info');
  }
  function removeCustom(id) {
    var i = customIndexOf(id);
    var name = customName(i);
    confirmBox('删除自定义源', '「' + name + '」会从列表和勾选里一起删掉，确定？', '删除', function () {
      resetCustomSelection(id);
      render();
      LVSrcUI.toast('已删除 ' + name, 'info');
    }, true);
  }
  function resetCustomSelection(id) {
    var i = customIndexOf(id);
    customAPIs.splice(i, 1);
    try { localStorage.setItem('customAPIs', JSON.stringify(customAPIs)); } catch (e) {}
    var a = sel().filter(function (x) { return x !== id; }).map(function (x) {
      var m = /^custom_(\d+)$/.exec(x);
      if (!m) return x;
      var n = parseInt(m[1], 10);
      return n > i ? 'custom_' + (n - 1) : x;
    });
    setSel(a);
  }

  function testOne(id) {
    LVSrcUI.toast('正在测试 ' + (isCustom(id) ? customName(customIndexOf(id)) : builtinName(id)) + '…', 'info');
    var target = id;
    var api = isCustom(id) ? customUrl(customIndexOf(id)) : builtinApi(id);
    if (!api) { LVSrcUI.toast('没有地址', 'warning'); return; }
    // 自定义源临时塞进 API_SITES 让测试统一走同一个入口
    var tmpId = isCustom(id) ? ('__custom_test__' + customIndexOf(id)) : id;
    var sites = (typeof API_SITES !== 'undefined') ? API_SITES : null;
    if (!sites || !pool()) { LVSrcUI.toast('源池未加载', 'warning'); return; }
    var backup = sites[tmpId];
    sites[tmpId] = { api: api, name: 'tmp' };
    pool().deepTest(tmpId).then(function (r) {
      if (!backup) delete sites[tmpId]; else sites[tmpId] = backup;
      var last = readLast();
      last[target] = { ok: r.ok, ms: r.ms, reason: r.reason, at: Date.now() };
      writeLast(last);
      render();
      LVSrcUI.toast(r.ok ? ('通了 · ' + fmtMs(r.ms)) : ('不通：' + (r.reason || '未知')), r.ok ? 'success' : 'warning');
    });
  }

  function editSource(id) {
    var custom = isCustom(id);
    var i = custom ? customIndexOf(id) : -1;
    var name = custom ? customName(i) : builtinName(id);
    var url = custom ? customUrl(i) : builtinApi(id);
    sheet(custom ? '编辑自定义源' : '改地址', '<div class="lv-src-form" style="margin-top:0">'
      + '<input id="lvEdName" placeholder="名称" value="' + esc(name) + '">'
      + '<input id="lvEdUrl" placeholder="https://站点" value="' + esc(url) + '">'
      + '<div class="row"><button class="lv-src-btn" data-no>取消</button><button class="lv-src-btn pri" data-yes>保存并测试</button></div>'
      + '</div>', function (m) {
      m.querySelector('[data-no]').addEventListener('click', closeSheet);
      m.querySelector('[data-yes]').addEventListener('click', function () {
        var nm = m.querySelector('#lvEdName').value.trim();
        var u = m.querySelector('#lvEdUrl').value.trim();
        if (!/^https?:\/\/.+/i.test(u)) { LVSrcUI.toast('地址要 http(s) 开头', 'warning'); return; }
        if (custom) {
          var c = customAPIs[i];
          c.name = nm || c.name;
          c.url = u.replace(/\/+$/, '');
          try { localStorage.setItem('customAPIs', JSON.stringify(customAPIs)); } catch (e) {}
          closeSheet();
          render();
          LVSrcUI.toast('已保存，正在测试…', 'info');
          testOne(id);
        } else {
          var ok = pool().setOverride(id, u);
          closeSheet();
          render();
          if (!ok) { LVSrcUI.toast('地址不合法', 'warning'); return; }
          LVSrcUI.toast('地址已改，正在测试…', 'info');
          testOne(id);
        }
      });
    });
  }

  function addSource() {
    sheet('添加采集源', '<div class="lv-src-form" style="margin-top:0">'
      + '<input id="lvAddName" placeholder="名称（可留空）">'
      + '<input id="lvAddUrl" placeholder="https://采集站地址">'
      + '<div class="lv-src-confirm" style="font-size:11px;color:#7b869c">会先测搜索、m3u8 和首分片，通过才加入。</div>'
      + '<div class="row"><button class="lv-src-btn" data-no>取消</button><button class="lv-src-btn pri" data-yes>测试并添加</button></div>'
      + '</div>', function (m) {
      m.querySelector('[data-no]').addEventListener('click', closeSheet);
      m.querySelector('[data-yes]').addEventListener('click', function () {
        var nm = m.querySelector('#lvAddName').value.trim();
        var u = m.querySelector('#lvAddUrl').value.trim();
        if (!/^https?:\/\/.+/i.test(u)) { LVSrcUI.toast('地址要 http(s) 开头', 'warning'); return; }
        u = u.replace(/\/+$/, '');
        var btn = m.querySelector('[data-yes]');
        btn.disabled = true;
        btn.textContent = '测试中…';
        var builtin = pool().urlToBuiltinId(u);
        if (builtin) {
          closeSheet();
          setSel(sel().concat([builtin]).filter(function (v, i2, arr) { return arr.indexOf(v) === i2; }));
          render();
          LVSrcUI.toast('这个地址已在池子里，已勾选 ' + builtinName(builtin), 'success');
          return;
        }
        customAPIs.push({ name: nm || hostOf(u), url: u, detail: '', isAdult: false });
        try { localStorage.setItem('customAPIs', JSON.stringify(customAPIs)); } catch (e) {}
        var cid = 'custom_' + (customAPIs.length - 1);
        var sites = (typeof API_SITES !== 'undefined') ? API_SITES : null;
        sites['__add_test__'] = { api: u, name: 'tmp' };
        pool().deepTest('__add_test__').then(function (r) {
          delete sites['__add_test__'];
          if (!r.ok) {
            customAPIs.pop();
            try { localStorage.setItem('customAPIs', JSON.stringify(customAPIs)); } catch (e) {}
            btn.disabled = false;
            btn.textContent = '测试并添加';
            LVSrcUI.toast('没通过：' + (r.reason || '未知') + '，没有加入', 'warning');
            return;
          }
          closeSheet();
          setSel(sel().concat([cid]).filter(function (v, i2, arr) { return arr.indexOf(v) === i2; }));
          render();
          LVSrcUI.toast('已加入并启用 · ' + fmtMs(r.ms), 'success');
        });
      });
    });
  }

  /* ---------------- 体检（4.3.2 合并入口） ----------------
     以前这里是「更新源」按钮：只测采集源、只弹 toast。
     现在由 check_all.js 统一调度（采集源 + 网页源），这里只负责：
       测 → 应用 → 把 before/after 交给调用方做变更提示与撤销。
     取消 = 整轮不应用（事务性）。 */
  function updateAll(opts) {
    opts = opts || {};
    if (running) return Promise.resolve(null);
    running = true;
    var btn = $('lvApiUpdate');
    if (btn) { btn.disabled = true; btn.textContent = '测试中…'; }
    var total = pool().allIds().length;
    var done = 0, okCount = 0;
    var mask = sheet('体检 · 采集源全池深度测',
      '<div class="lv-src-meta" id="lvUpMeta">准备中… 共 ' + total + ' 个</div>'
      + '<div class="lv-src-prog"><i id="lvUpBar"></i></div>'
      + '<div class="lv-src-log" id="lvUpLog"></div>'
      + '<div class="lv-src-btnrow" style="margin-top:10px"><button class="lv-src-btn" data-cancel>取消</button></div>',
      function (m) {
        m.querySelector('[data-cancel]').addEventListener('click', function () {
          if (window.LVSourcePool && LVSourcePool._cancel) LVSourcePool._cancel();
          closeSheet();
        });
      });
    var logEl = mask.querySelector('#lvUpLog');
    var barEl = mask.querySelector('#lvUpBar');
    var metaEl = mask.querySelector('#lvUpMeta');
    return pool().testAll(function (d, t, id, r) {
      done = d;
      if (r.ok) okCount++;
      if (barEl) barEl.style.width = Math.round(d / t * 100) + '%';
      if (metaEl) metaEl.textContent = '已测 ' + d + '/' + t + ' · 可播 ' + okCount;
      if (logEl) {
        var line = document.createElement('div');
        line.className = r.ok ? 'ok' : 'bad';
        line.textContent = (r.ok ? '✓ ' : '✗ ') + builtinName(id) + ' · ' + (r.ok ? fmtMs(r.ms) : (r.reason || '不可用'));
        logEl.appendChild(line);
        logEl.scrollTop = logEl.scrollHeight;
      }
      var last = readLast();
      last[id] = { ok: r.ok, ms: r.ms, reason: r.reason, at: Date.now() };
      writeLast(last);
      try { if (window.LVSrcHealth) LVSrcHealth.probe(r); } catch (eH) {}
    }, 6).then(function (res) {
      running = false;
      if (btn) { btn.disabled = false; btn.textContent = '更新源'; }
      if (res.cancelled) { render(); closeSheet(); if (opts.onDone) opts.onDone({ cancelled: true }); return { cancelled: true }; }
      var before = sel().slice();
      var beforeKnown = pool().known().slice();
      var beforeAt = pool().lastTestAt();
      var applied = pool().applyResults(res.results);
      var after = sel().slice();
      if (applied.ok) saveUndo(before, beforeKnown, beforeAt);
      closeSheet();
      render();
      if (!applied.ok) {
        LVSrcUI.toast(applied.reason, 'warning');
      } else {
        LVSrcUI.toast('采集源：' + applied.usable.length + ' 个可播，已启用', 'success');
      }
      var out = { cancelled: false, applied: applied, before: before, after: after, results: res.results };
      if (opts.onDone) opts.onDone(out);
      return out;
    });
  }

  /* 撤销快照：只存最近一次，1 小时内有效 */
  var K_UNDO = 'lvCheckUndoV1';
  function saveUndo(selArr, knownArr, testedAt) {
    try {
      localStorage.setItem(K_UNDO, JSON.stringify({
        at: Date.now(), sel: selArr, known: knownArr, testedAt: testedAt || 0
      }));
    } catch (e) {}
  }

  /* ---------------- 渲染 ---------------- */
  function visibleIds() {
    var s = sel();
    var known = pool().known();
    var out = [], off = [];
    var seen = {};
    var ids = pool().allIds().concat(Object.keys(customAPIs || {}).map(function (_, i) { return 'custom_' + i; }));
    // 正在用的排前面：内置在前、自定义在后
    s.forEach(function (id) {
      if (seen[id]) return;
      if (isCustom(id) && !customAPIs[customIndexOf(id)]) return;
      if (!isCustom(id) && !pool().siteOf(id)) return;
      seen[id] = 1; out.push(id);
    });
    ids.forEach(function (id) {
      if (seen[id]) return;
      if (isCustom(id)) {
        seen[id] = 1;
        if (s.indexOf(id) < 0) off.push(id);
        return;
      }
      if (known.indexOf(id) < 0) return;
      if (!pool().siteOf(id)) return;
      seen[id] = 1;
      off.push(id);
    });
    return { on: out, off: off };
  }

  function updateCounts() {
    var v = visibleIds();
    var el = $('srcApiCount');
    if (el) el.innerHTML = '已启用 <b style="color:#ec4899">' + v.on.length + '</b> · 池中 ' + pool().allIds().length;
    var at = $('srcApiAt');
    if (at) at.textContent = '上次体检 ' + fmtAgo(pool().lastTestAt());
    var offEl = $('srcApiOff');
    if (offEl) {
      if (v.off.length) {
        offEl.classList.remove('hidden');
        offEl.querySelector('span').textContent = '已停用 ' + v.off.length + ' 个';
        var list = $('srcApiOffList');
        if (list) list.innerHTML = v.off.map(rowHtml).join('');
      } else {
        offEl.classList.add('hidden');
      }
    }
  }

  function bindRows(root) {
    root.querySelectorAll('[data-toggle]').forEach(function (b) {
      b.addEventListener('click', function () {
        var id = b.getAttribute('data-toggle');
        toggle(id, sel().indexOf(id) < 0);
      });
    });
    root.querySelectorAll('[data-more]').forEach(function (b) {
      b.addEventListener('click', function (e) {
        e.stopPropagation();
        openMenu(b, b.getAttribute('data-more'));
      });
    });
  }

  function render() {
    injectCss();
    var card = $('srcApiCard');
    if (!card) return;
    var v = visibleIds();
    var at = pool().lastTestAt();
    card.innerHTML = ''
      + '<div class="lv-src-head"><div class="lv-src-title">采集源'
      + '<small>直连采集接口，直接出播放地址；勾选后参与搜索</small></div>'
      + '</div>'
      + '<div class="lv-src-meta" id="srcApiCount"></div>'
      + '<div class="lv-src-meta" id="srcApiAt" style="margin:2px 0 4px"></div>'
      + '<div class="lv-src-list">' + (v.on.length ? v.on.map(rowHtml).join('') : '<div class="lv-src-meta">还没有启用的源，点上面的「体检」自动测一遍</div>') + '</div>'
      + '<div class="lv-src-fold hidden" id="srcApiOff"><span>已停用</span> <span style="float:right">▸</span></div>'
      + '<div class="lv-src-offlist hidden" id="srcApiOffList"></div>'
      + '<button class="lv-src-add" id="lvApiAdd" type="button">＋ 添加采集源</button>';

    var offEl = $('srcApiOff');
    if (offEl) {
      offEl.addEventListener('click', function () {
        var list = $('srcApiOffList');
        if (!list) return;
        list.classList.toggle('hidden');
        offEl.querySelector('span:last-child').textContent = list.classList.contains('hidden') ? '▸' : '▾';
      });
    }
    $('lvApiAdd').addEventListener('click', addSource);
    bindRows(card);
    updateCounts();
    bindRows($('srcApiOffList') || card);
    if (window.LVWebSites && LVWebSites.renderSettings) {
      try { LVWebSites.renderSettings(); } catch (e) { log('web render fail', e); }
    }
  }

  /* 撤销体检时，把内存里的 selectedAPIs 重新对齐 localStorage */
  function reloadSel() {
    try {
      var a = JSON.parse(localStorage.getItem('selectedAPIs') || '[]');
      if (Array.isArray(a)) selectedAPIs = a;
    } catch (e) {}
  }

  /* 行内重绘（轻量）：测试后只重画列表，不整卡重建 */
  function renderListOnly() {
    var v = visibleIds();
    var list = document.querySelector('#srcApiCard .lv-src-list');
    if (list) { list.innerHTML = v.on.map(rowHtml).join(''); bindRows(list); }
    var offList = $('srcApiOffList');
    if (offList) { offList.innerHTML = v.off.map(rowHtml).join(''); bindRows(offList); }
    updateCounts();
  }

  /* ---------------- 兼容旧调用 ---------------- */
  function checkAdultAPIsSelected() {
    var hasAdult = false;
    sel().forEach(function (id) {
      if (isCustom(id)) {
        var c = customAPIs[customIndexOf(id)];
        if (c && c.isAdult) hasAdult = true;
      } else if (pool() && pool().siteOf(id) && pool().siteOf(id).adult) {
        hasAdult = true;
      }
    });
    var t = $('yellowFilterToggle');
    if (!t) return;
    var box = t.closest('div').parentNode;
    var desc = box.querySelector('p.filter-description');
    if (hasAdult) {
      t.checked = false;
      t.disabled = true;
      localStorage.setItem('yellowFilterEnabled', 'false');
      box.classList.add('filter-disabled');
      if (desc) desc.innerHTML = '<strong class="text-pink-300">选中黄色资源站时无法启用此过滤</strong>';
    } else {
      t.disabled = false;
      box.classList.remove('filter-disabled');
      if (desc) desc.innerHTML = '过滤"伦理片"等黄色内容';
    }
  }

  function removeCustom_legacy(index) {
    var id = 'custom_' + index;
    if (customAPIs[index]) resetCustomSelection(id);
    render();
  }

  window.LVSourceSettings = { render: render, renderListOnly: renderListOnly, updateCounts: updateCounts, updateAll: updateAll, saveUndo: saveUndo, reloadSel: reloadSel };

  window.initAPICheckboxes = function () { render(); };
  window.renderCustomAPIsList = function () { render(); };
  window.updateSelectedApiCount = function () { updateCounts(); };
  window.updateSelectedAPIs = function () {
    try { localStorage.setItem('selectedAPIs', JSON.stringify(sel())); } catch (e) {}
    updateCounts();
  };
  window.selectAllAPIs = function (all) {
    var ids = pool().allIds();
    setSel(all ? ids : []);
    render();
  };
  window.checkAdultAPIsSelected = checkAdultAPIsSelected;
  window.removeCustomApi = removeCustom_legacy;
  window.getCustomApiInfo = function (idx) {
    var i = parseInt(idx, 10);
    if (isNaN(i) || i < 0 || i >= customAPIs.length) return null;
    return customAPIs[i];
  };
})();

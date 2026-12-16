/* ============================================================
 * download_ui.js —— 手机版离线下载的全部界面
 *
 * 只由手机包加载（ci/prepare.mjs 在电视包里删掉本文件）。
 * 下载引擎在 Rust：m3u8 解析/解密/拼接/本地 HTTP 服务。
 * 本文件负责：播放页下载按钮、选集批量、设置里的下载路径/任务、
 * 历史页「已下载」列表、权限引导。
 * ============================================================ */
(function () {
  'use strict';
  if (window.LVDownload) return;

  var IS_PLAYER = /player\.html/.test(location.pathname);
  var QS = new URLSearchParams(location.search);
  var IS_LOCAL = QS.get('local') === '1';

  var initialTab = 'history';
  try { if (sessionStorage.getItem('lvHistTab') === 'downloads') initialTab = 'downloads'; } catch (e) {}
  window.lvHistTab = initialTab;
  var state = {
    items: [],
    settings: { root: '' },
    server: null,
    ready: false,
    tab: initialTab,
    selMode: false,
    sel: {},
    pending: null,
    notify: true,
    libSig: '',
    sheetTimer: null
  };

  function invoke(cmd, args) {
    try {
      if (window.__TAURI__ && window.__TAURI__.core && window.__TAURI__.core.invoke) {
        return window.__TAURI__.core.invoke(cmd, args || {});
      }
    } catch (e) {}
    try {
      if (window.__TAURI_INTERNALS__ && window.__TAURI_INTERNALS__.invoke) {
        return window.__TAURI_INTERNALS__.invoke(cmd, args || {});
      }
    } catch (e) {}
    return Promise.reject(new Error('no tauri'));
  }

  function delay(ms) {
    return new Promise(function (r) { setTimeout(r, ms); });
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
  }

  function toast(msg) {
    try {
      if (typeof showToast === 'function') return showToast(msg, 'success');
    } catch (e) {}
    try {
      var el = document.getElementById('lvDlToast');
      if (!el) {
        el = document.createElement('div');
        el.id = 'lvDlToast';
        el.style.cssText = 'position:fixed;left:50%;bottom:84px;transform:translateX(-50%);background:rgba(20,20,20,.96);border:1px solid #333;color:#eee;padding:9px 16px;border-radius:10px;font-size:13px;z-index:2147483647;max-width:82vw;text-align:center;line-height:1.45;box-shadow:0 6px 22px rgba(0,0,0,.5)';
        document.body.appendChild(el);
      }
      el.textContent = msg;
      el.style.display = 'block';
      clearTimeout(el.__t);
      el.__t = setTimeout(function () { el.style.display = 'none'; }, 2400);
    } catch (e) {}
  }

  function fmtSize(n) {
    n = Number(n) || 0;
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    if (n < 1024 * 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + ' MB';
    return (n / 1024 / 1024 / 1024).toFixed(2) + ' GB';
  }

  function fmtSpeed(bps) {
    var n = Number(bps) || 0;
    if (n <= 0) return '';
    if (n < 1024) return n + ' B/s';
    if (n < 1024 * 1024) return (n / 1024).toFixed(0) + ' KB/s';
    return (n / 1024 / 1024).toFixed(1) + ' MB/s';
  }

  function fmtEta(sec) {
    var n = Math.round(Number(sec) || 0);
    if (n <= 0) return '';
    if (n < 60) return n + ' 秒';
    var m = Math.floor(n / 60), s = n % 60;
    if (m < 60) return m + ' 分' + (s ? s + ' 秒' : '');
    return Math.floor(m / 60) + ' 小时 ' + (m % 60) + ' 分';
  }

  function fmtDur(sec) {
    sec = Math.max(0, Math.floor(Number(sec) || 0));
    var h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    function p2(n) { return (n < 10 ? '0' : '') + n; }
    return h > 0 ? h + ':' + p2(m) + ':' + p2(s) : m + ':' + p2(s);
  }

  function normTitle(t) {
    return String(t == null ? '' : t).replace(/[\s\p{P}\p{S}]/gu, '').toLowerCase();
  }

  function itemTitle(it) { return it && it.title ? it.title : '未命名'; }
  function itemLabel(it) {
    if (it.episode_label) return it.episode_label;
    return it.total_episodes > 1 ? '第' + (it.episode_index + 1) + '集' : '';
  }
  function isActive(it) {
    return ['queued', 'parsing', 'downloading', 'paused', 'processing'].indexOf(it.status) >= 0;
  }

  function dropLocalHistory(title) {
    try {
      var H = window.LVHist;
      if (!H || !H.read || !H.writeList) return;
      var key = H.normTitle(title);
      var list = H.read().filter(function (r) {
        return !(r && r.sourceName === '本地' && H.normTitle(r.title) === key);
      });
      H.writeList(list);
    } catch (e) {}
  }

  function findFor(title, idx) {
    for (var i = 0; i < state.items.length; i++) {
      var it = state.items[i];
      if (it.title === title && it.episode_index === idx) return it;
    }
    return null;
  }

  function serverUrl(it) {
    if (!state.server || !state.server.port) return '';
    var base = 'http://127.0.0.1:' + state.server.port;
    var id = encodeURIComponent(it.id);
    if (/\.ts$/i.test(String(it.path || ''))) return base + '/hls/' + state.server.token + '/' + id + '.m3u8';
    return base + '/media/' + state.server.token + '/' + id;
  }

  function ensureServer(n) {
    if (state.server && state.server.port) return Promise.resolve(state.server);
    return invoke('local_server_info').then(function (s) {
      if (s && s.port) {
        state.server = s;
        return s;
      }
      if (n > 0) return delay(300).then(function () { return ensureServer(n - 1); });
      throw new Error('本地服务未就绪');
    });
  }

  function refresh() {
    return Promise.all([
      invoke('download_list').catch(function () { return []; }),
      invoke('download_settings').catch(function () { return { root: '' }; }),
      invoke('download_notify_state').catch(function () { return { enabled: true }; })
    ]).then(function (r) {
      state.items = r[0] || [];
      state.settings = r[1] || { root: '' };
      state.notify = !r[2] || r[2].enabled !== false;
      state.ready = true;
      paintPlayer();
      renderSettings();
      renderTasks();
      renderActiveBox();
      renderSheet();
      if (state.tab === 'downloads') renderLibrary(document.getElementById('historyList'));
      return state.items;
    });
  }

  function upsert(it) {
    if (!it || !it.id) return;
    var found = false;
    var prev = '';
    for (var i = 0; i < state.items.length; i++) {
      if (state.items[i].id === it.id) {
        prev = state.items[i].status;
        state.items[i] = it;
        found = true;
        break;
      }
    }
    if (!found) state.items.unshift(it);
    paintPlayer();
    renderTasks();
    renderActiveBox();
    renderSheet();
    if (state.tab === 'downloads' && prev !== it.status) renderLibrary(document.getElementById('historyList'));
  }

  function bindEvents() {
    try {
      var ev = window.__TAURI__ && window.__TAURI__.event;
      if (ev && ev.listen) {
        ev.listen('lv-download', function (e) { upsert(e.payload); });
        ev.listen('lv-download-done', function () { refresh(); });
      }
    } catch (e) {}
    setInterval(function () {
      if (!state.ready || document.hidden) return;
      invoke('download_list').then(function (list) {
        var sig = libSig(list);
        state.items = list || [];
        paintPlayer();
        renderTasks();
        renderActiveBox();
        renderSheet();
        if (state.tab === 'downloads' && sig !== state.libSig) {
          state.libSig = sig;
          renderLibrary(document.getElementById('historyList'));
        }
      }).catch(function () {});
    }, 2500);
  }

  /* ---------------- 播放页 ---------------- */
  function currentMeta() {
    var title = '';
    try { title = (typeof currentVideoTitle !== 'undefined' && currentVideoTitle) || ''; } catch (e) {}
    if (!title) {
      var el = document.getElementById('videoTitle');
      if (el) title = el.textContent || '';
    }
    if (!title) title = QS.get('title') || '';
    var url = '';
    try { url = (typeof currentVideoUrl !== 'undefined' && currentVideoUrl) || ''; } catch (e) {}
    if (!url) url = QS.get('url') || '';
    var idx = 0;
    try { idx = (typeof currentEpisodeIndex !== 'undefined' && typeof currentEpisodeIndex === 'number') ? currentEpisodeIndex : 0; } catch (e) {}
    var total = 0;
    try { total = (typeof currentEpisodes !== 'undefined' && currentEpisodes && currentEpisodes.length) ? currentEpisodes.length : 0; } catch (e) {}
    if (!total) {
      try {
        var arr = JSON.parse(localStorage.getItem('currentEpisodes') || '[]');
        total = arr.length || 0;
      } catch (e) {}
    }
    var cover = QS.get('pic') || window.__lvPlayPic || '';
    var source = QS.get('source') || '';
    var label = total > 1 ? '第' + (idx + 1) + '集' : '';
    return { title: title, url: url, index: idx, total: total, cover: cover, source: source, label: label };
  }

  function paintPlayer() {
    if (!IS_PLAYER || IS_LOCAL) return;
    var meta = currentMeta();
    var it = findFor(meta.title, meta.index);
    var btns = document.querySelectorAll('.lv-dl-btn');
    for (var i = 0; i < btns.length; i++) {
      var b = btns[i];
      var lab = b.querySelector('.lv-pa-label');
      var txt = '下载';
      var tip = '下载这一集';
      b.classList.remove('lv-dl-done', 'lv-dl-busy', 'lv-dl-fail');
      if (it && it.status === 'done') {
        txt = '已下载';
        tip = '这一集已下载';
        b.classList.add('lv-dl-done');
      } else if (it && it.status === 'paused') {
        txt = '暂停';
        tip = '已暂停 ' + Math.round(it.progress || 0) + '%';
        b.classList.add('lv-dl-busy');
      } else if (it && isActive(it)) {
        txt = Math.round(it.progress || 0) + '%';
        tip = '下载中 ' + Math.round(it.progress || 0) + '%';
        b.classList.add('lv-dl-busy');
      } else if (it && it.status === 'failed') {
        txt = '重试';
        tip = '下载失败，点一下重试';
        b.classList.add('lv-dl-fail');
      } else if (it && it.status === 'missing') {
        txt = '丢失';
        tip = '文件丢失，点一下重新下载';
        b.classList.add('lv-dl-fail');
      }
      b.title = tip;
      if (lab) lab.textContent = txt; else b.innerHTML = txt;
    }
  }

  function makeDownloadBtn(cls, withIcon) {
    var b = document.createElement('button');
    b.type = 'button';
    b.className = cls + ' lv-dl-btn';
    if (withIcon) {
      b.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" class="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">'
        + '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 17v2a2 2 0 002 2h12a2 2 0 002-2v-2M7 11l5 5 5-5M12 16V4"/>'
        + '</svg><span class="lv-pa-label">下载</span>';
      b.title = '下载这一集';
    } else {
      b.textContent = '下载';
    }
    b.onclick = function (e) {
      e.preventDefault();
      e.stopPropagation();
      onDownloadClick();
    };
    return b;
  }

  function ensurePlayerButton() {
    if (!IS_PLAYER) return;
    if (IS_LOCAL) {
      hideSourceUi();
      return;
    }
    /* 4.4.4：手机播放页四等分工具条固定顺序：倒序 → 下载 → 复制 → 换源。
       下载按钮插在倒序后面；没有新排版的旧页面才退回原来“插在换源后面”的兜底。 */
    var row = document.getElementById('lvPlayerActionRow');
    if (row && !row.querySelector('.lv-dl-btn')) {
      var order = document.getElementById('orderBtn');
      var btn = makeDownloadBtn('lv-pa-btn', true);
      row.insertBefore(btn, (order && order.nextSibling) ? order.nextSibling : row.firstChild);
    }
    var src = row ? null : document.querySelector('button[onclick*="lvOpenSources"]');
    if (src && src.parentNode && !src.parentNode.querySelector('.lv-dl-btn')) {
      var b = makeDownloadBtn('lv-pa-btn', true);
      src.parentNode.insertBefore(b, src.nextSibling);
    }
    var tb = document.querySelector('.lv-tb-actions');
    if (tb && !tb.querySelector('.lv-dl-btn')) {
      var t = makeDownloadBtn('lv-tb-btn');
      tb.insertBefore(t, tb.firstChild);
    }
    paintPlayer();
  }

  function resolveMedia(url) {
    if (!url) return Promise.resolve(url);
    if (/\.(m3u8|mp4)(\?|$)/i.test(url)) return Promise.resolve(url);
    try {
      if (typeof window.lvResolveMedia === 'function') {
        return window.lvResolveMedia(url).then(function (u) { return u || url; }).catch(function () { return url; });
      }
    } catch (e) {}
    return Promise.resolve(url);
  }

  function onDownloadClick() {
    var meta = currentMeta();
    if (!meta.title) { toast('还没拿到片名，稍等再试'); return; }
    if (!/^https?:/i.test(meta.url)) { toast('这一集没有可下载的直链'); return; }
    var it = findFor(meta.title, meta.index);
    if (it && it.status === 'done') { toast('这一集已经下载了，去「历史 → 已下载」看'); return; }
    if (it && isActive(it)) { openTasksSheet(); return; }
    if (it && it.status === 'failed') {
      if (it.url) {
        invoke('download_resume', { id: it.id }).then(function () {
          toast('接着上次的进度继续下');
          openTasksSheet();
          return refresh();
        }).catch(function (e) { toast('续传失败：' + e); });
        return;
      }
      invoke('download_delete', { id: it.id }).catch(function () {});
    }
    ensureNotify().then(function () {
      resolveMedia(meta.url).then(function (u) {
        meta.url = u;
        return enqueue(meta);
      }).catch(function (e) { toast('下载失败：' + (e && e.message ? e.message : e)); });
    });
  }

  /** 第一次下载前解释通知权限；被拒过就只靠下载中心里的「去开启」。 */
  function ensureNotify() {
    return invoke('download_notify_state').then(function (st) {
      return !st || st.enabled !== false;
    }).catch(function () { return true; }).then(function (ok) {
      state.notify = ok;
      if (ok) return true;
      try { if (localStorage.getItem('lvNotifyAsked') === '1') return true; } catch (e) {}
      return notifyPrompt();
    });
  }

  function notifyPrompt() {
    return new Promise(function (resolve) {
      var mask = document.getElementById('lvNotifyPrompt');
      if (!mask) {
        mask = document.createElement('div');
        mask.id = 'lvNotifyPrompt';
        mask.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.78);z-index:2147483647;display:flex;align-items:center;justify-content:center;padding:22px';
        mask.innerHTML =
          '<div style="background:#161616;border:1px solid #333;border-radius:14px;max-width:420px;width:100%;padding:20px;color:#ddd">' +
          '<div style="font-size:17px;font-weight:600;color:#fff;margin-bottom:8px">开启下载通知</div>' +
          '<div style="font-size:13px;line-height:1.7;color:#aaa">开启后通知栏会显示下载进度、速度和剩余时间，还能直接暂停或取消；锁屏、切到别的 App 也看得到。</div>' +
          '<div style="display:flex;gap:10px;margin-top:16px;justify-content:flex-end">' +
          '<button id="lvNotifyLater" style="background:transparent;border:1px solid #3a3a3a;color:#aaa;border-radius:8px;padding:8px 14px;font-size:13px">暂不开启</button>' +
          '<button id="lvNotifyGo" style="background:#00a8d6;border:0;color:#fff;border-radius:8px;padding:8px 16px;font-size:13px">去开启</button></div></div>';
        document.body.appendChild(mask);
      }
      mask.style.display = 'flex';
      var later = function () {
        mask.style.display = 'none';
        try { localStorage.setItem('lvNotifyAsked', '1'); } catch (e) {}
        state.notify = false;
        resolve(true);
      };
      mask.onclick = function (e) { if (e.target === mask) later(); };
      mask.querySelector('#lvNotifyGo').onclick = function () {
        mask.style.display = 'none';
        try { localStorage.setItem('lvNotifyAsked', '1'); } catch (e) {}
        invoke('download_notify_request').catch(function () {});
        setTimeout(function () {
          invoke('download_notify_state').then(function (st) {
            state.notify = !st || st.enabled !== false;
            renderActiveBox();
            renderTasks();
          }).catch(function () {});
        }, 1800);
        resolve(true);
      };
      mask.querySelector('#lvNotifyLater').onclick = later;
    });
  }

  function enqueueNow(meta) {
    return invoke('download_start', {
      req: {
        url: meta.url,
        title: meta.title,
        episode_index: meta.index,
        episode_label: meta.label,
        total_episodes: meta.total,
        source: meta.source,
        cover: meta.cover
      }
    }).then(function (id) {
      toast('已加入下载队列');
      return refresh().then(function () { return id; });
    });
  }

  function ensureEnv() {
    return invoke('download_check_env').then(function (s) { return !!(s && s.ok); }).catch(function () { return false; });
  }

  function enqueue(meta) {
    return ensureEnv().then(function (ok) {
      if (ok) return enqueueNow(meta);
      return askPermission(meta);
    });
  }

  function askPermission(meta, retryFn) {
    state.pending = meta;
    state.pendingFn = retryFn || function () { enqueueNow(meta).catch(function (e) { toast('下载失败：' + e); }); };
    var mask = document.getElementById('lvDlPerm');
    if (!mask) {
      mask = document.createElement('div');
      mask.id = 'lvDlPerm';
      mask.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.78);z-index:2147483647;display:flex;align-items:center;justify-content:center;padding:22px';
      mask.innerHTML =
        '<div style="background:#161616;border:1px solid #333;border-radius:14px;max-width:420px;width:100%;padding:20px;color:#ddd">' +
        '<div style="font-size:17px;font-weight:600;color:#fff;margin-bottom:8px">需要一次存储权限</div>' +
        '<div style="font-size:13px;line-height:1.7;color:#aaa">下载要把 MP4 写进 <b style="color:#ddd">Download/LibreTV</b>。Android 11 以后需要你在系统设置里给 LibreTV 开「所有文件访问」，只需要开这一次。</div>' +
        '<div id="lvDlPermErr" style="font-size:12px;color:#ff8b8b;margin-top:8px;display:none"></div>' +
        '<div style="display:flex;gap:10px;margin-top:16px;justify-content:flex-end">' +
        '<button id="lvDlPermCancel" style="background:transparent;border:1px solid #3a3a3a;color:#aaa;border-radius:8px;padding:8px 14px;font-size:13px">取消</button>' +
        '<button id="lvDlPermGo" style="background:#00a8d6;border:0;color:#fff;border-radius:8px;padding:8px 16px;font-size:13px">去授权</button>' +
        '</div></div>';
      document.body.appendChild(mask);
      mask.querySelector('#lvDlPermCancel').onclick = function () { mask.style.display = 'none'; };
      mask.querySelector('#lvDlPermGo').onclick = function () {
        invoke('download_request_permission').catch(function () {});
        var err = mask.querySelector('#lvDlPermErr');
        err.style.display = 'block';
        err.style.color = '#9ad';
        err.textContent = '已打开系统设置，打开「所有文件访问」后回来，这里会自动继续。';
        var tries = 0;
        var timer = setInterval(function () {
          tries++;
          ensureEnv().then(function (ok) {
            if (ok) {
              clearInterval(timer);
              mask.style.display = 'none';
              toast('权限已开，开始下载');
              if (state.pendingFn) state.pendingFn();
            } else if (tries > 80) {
              clearInterval(timer);
              err.style.color = '#ff8b8b';
              err.textContent = '还没检测到权限。可以关掉弹窗重试，或到系统设置 → 应用 → LibreTV → 所有文件访问 里手动打开。';
            }
          });
        }, 1500);
      };
    }
    mask.style.display = 'flex';
  }

  function hideSourceUi() {
    var selectors = [
      'button[onclick*="lvOpenSources"]',
      'button[onclick*="copyLinks"]',
      '.lv-tb-btn[data-act="sources"]'
    ];
    selectors.forEach(function (sel) {
      var list = document.querySelectorAll(sel);
      for (var i = 0; i < list.length; i++) list[i].style.display = 'none';
    });
    var container = document.getElementById('playerContainer');
    if (container && !document.getElementById('lvLocalBadge')) {
      var badge = document.createElement('div');
      badge.id = 'lvLocalBadge';
      badge.textContent = '本地播放 · 不换源';
      badge.style.cssText = 'display:inline-flex;align-items:center;gap:5px;margin:8px 0 0;padding:3px 9px;border-radius:999px;background:rgba(0,204,255,.12);border:1px solid rgba(0,204,255,.35);color:#4fd6ff;font-size:12px';
      container.parentNode.insertBefore(badge, container.nextSibling);
    }
    if (!document.getElementById('lvLocalMeta')) {
      var item = window.__LV_LOCAL_CUR || window.__LV_LOCAL_ITEM;
      if (item) {
        var meta = document.createElement('div');
        meta.id = 'lvLocalMeta';
        meta.style.cssText = 'color:#777;font-size:12px;margin-top:4px';
        meta.textContent = (item.label || item.episode_label ? (item.label || item.episode_label) + ' · ' : '') + fmtSize(item.bytes) + (item.duration ? ' · ' + fmtDur(item.duration) : '');
        container.parentNode.insertBefore(meta, document.getElementById('lvLocalBadge').nextSibling);
      }
    }
    if (!document.getElementById('lvLocalDel')) {
      var host = document.querySelector('button[onclick*="lvOpenSources"]');
      if (host && host.parentNode) {
        var del = document.createElement('button');
        del.id = 'lvLocalDel';
        del.type = 'button';
        del.className = 'px-3 py-1 bg-[#222] hover:bg-[#333] border border-[#333] rounded-lg transition-colors flex items-center space-x-1 flex-shrink-0';
        del.innerHTML = '<span>删除本集</span>';
        del.onclick = function () {
          var it = window.__LV_LOCAL_ITEM;
          if (!it) return;
          if (!confirm('删除这一集的本地文件？')) return;
          var t = it.title;
          invoke('download_delete', { id: it.id }).then(function () {
            return refresh();
          }).then(function () {
            var remain = state.items.some(function (x) { return x.title === t && x.status === 'done'; });
            if (!remain) dropLocalHistory(t);
            toast('已删除');
            try { sessionStorage.setItem('lvHistTab', 'downloads'); } catch (e) {}
            setTimeout(function () { location.href = 'index.html'; }, 600);
          }).catch(function (e) { toast('删除失败：' + e); });
        };
        host.parentNode.insertBefore(del, host);
      }
    }
  }

  /* ---------------- 选集批量 ---------------- */
  function episodesNow() {
    try {
      if (typeof currentEpisodes !== 'undefined' && currentEpisodes && currentEpisodes.length) return currentEpisodes;
    } catch (e) {}
    try { return JSON.parse(localStorage.getItem('currentEpisodes') || '[]'); } catch (e) { return []; }
  }

  function enhanceEpisodeSheet(mask) {
    if (!mask || mask.__lvDl || IS_LOCAL) return;
    mask.__lvDl = true;
    var grid = mask.querySelector('.lv-ep-grid');
    var head = mask.querySelector('.lv-src-head');
    if (!grid || !head) return;

    var batch = document.createElement('button');
    batch.type = 'button';
    batch.className = 'lv-sheet-x lv-dl-batch';
    batch.style.marginRight = '8px';
    batch.textContent = '批量下载';
    batch.onclick = function (e) {
      e.stopPropagation();
      toggleBatch(mask);
    };
    head.insertBefore(batch, head.querySelector('.lv-sheet-x'));

    var footer = document.createElement('div');
    footer.className = 'lv-dl-batchbar';
    footer.style.cssText = 'display:none;position:sticky;bottom:0;background:#141414;padding:10px 0 4px;margin-top:8px;gap:10px;align-items:center';
    footer.innerHTML = '<span class="lv-dl-count" style="flex:1;font-size:13px;color:#ddd">已选 0 集</span>' +
      '<button type="button" class="lv-dl-do" style="background:#00a8d6;border:0;color:#fff;border-radius:8px;padding:8px 16px;font-size:13px">下载选中</button>';
    mask.querySelector('.lv-src-panel').appendChild(footer);
    footer.querySelector('.lv-dl-do').onclick = function () { enqueueSelected(mask); };

    var timer = null;
    grid.addEventListener('touchstart', function (e) {
      var b = e.target && e.target.closest ? e.target.closest('.lv-ep-item') : null;
      if (!b) return;
      clearTimeout(timer);
      timer = setTimeout(function () {
        if (!mask.__lvBatch) toggleBatch(mask);
        selectEp(mask, b, true);
      }, 550);
    }, { passive: true });
    grid.addEventListener('touchend', function () { clearTimeout(timer); });
    grid.addEventListener('touchmove', function () { clearTimeout(timer); });
    grid.addEventListener('click', function (e) {
      if (!mask.__lvBatch) return;
      var b = e.target && e.target.closest ? e.target.closest('.lv-ep-item') : null;
      if (!b) return;
      e.preventDefault();
      e.stopPropagation();
      selectEp(mask, b, !b.__lvSel);
    }, true);
  }

  function toggleBatch(mask) {
    mask.__lvBatch = !mask.__lvBatch;
    var grid = mask.querySelector('.lv-ep-grid');
    var items = grid ? grid.querySelectorAll('.lv-ep-item') : [];
    for (var i = 0; i < items.length; i++) {
      items[i].__lvSel = false;
      items[i].classList.toggle('lv-ep-sel', false);
      if (mask.__lvBatch && !items[i].querySelector('.lv-ep-check')) {
        var c = document.createElement('span');
        c.className = 'lv-ep-check';
        c.style.cssText = 'display:inline-block;width:14px;height:14px;border:1px solid #555;border-radius:4px;margin-right:6px;vertical-align:-2px';
        items[i].insertBefore(c, items[i].firstChild);
      }
    }
    var bar = mask.querySelector('.lv-dl-batchbar');
    if (bar) bar.style.display = mask.__lvBatch ? 'flex' : 'none';
    var batchBtn = mask.querySelector('.lv-dl-batch');
    if (batchBtn) batchBtn.textContent = mask.__lvBatch ? '取消批量' : '批量下载';
    updateBatchCount(mask);
  }

  function updateBatchCount(mask) {
    var n = mask.querySelectorAll('.lv-ep-item.lv-ep-sel').length;
    var el = mask.querySelector('.lv-dl-count');
    if (el) el.textContent = '已选 ' + n + ' 集';
  }

  function selectEp(mask, b, on) {
    b.__lvSel = !!on;
    b.classList.toggle('lv-ep-sel', !!on);
    var c = b.querySelector('.lv-ep-check');
    if (c) {
      c.style.background = on ? '#00a8d6' : 'transparent';
      c.style.borderColor = on ? '#00a8d6' : '#555';
    }
    updateBatchCount(mask);
  }

  function enqueueSelected(mask) {
    var grid = mask.querySelector('.lv-ep-grid');
    var all = grid ? grid.querySelectorAll('.lv-ep-item') : [];
    var eps = episodesNow();
    var picked = [];
    for (var i = 0; i < all.length; i++) if (all[i].__lvSel) picked.push(parseInt(all[i].dataset.i, 10));
    if (!picked.length) { toast('先勾几集'); return; }
    if (!eps.length) { toast('这一集没有剧集列表，只能单集下载'); return; }
    var meta = currentMeta();
    ensureEnv().then(function (ok) {
      if (!ok) return askPermission(meta, function () { enqueueSelected(mask); });
      return ensureNotify().then(function () { return enqueueSelectedNow(mask, meta, eps, picked); });
    });
  }

  function enqueueSelectedNow(mask, meta, eps, picked) {
    var chain = Promise.resolve();
    var n = 0;
    picked.forEach(function (idx) {
      chain = chain.then(function () {
        if (findFor(meta.title, idx)) return null;
        return resolveMedia(eps[idx]).then(function (u) {
          return invoke('download_start', {
            req: {
              url: u,
              title: meta.title,
              episode_index: idx,
              episode_label: '第' + (idx + 1) + '集',
              total_episodes: eps.length,
              source: meta.source,
              cover: meta.cover
            }
          });
        }).then(function () { n++; });
      }).then(function () { return delay(120); });
    });
    return chain.then(function () {
      toast('已加入 ' + n + ' 集到下载队列');
      mask.style.display = 'none';
      if (mask.parentNode) mask.parentNode.removeChild(mask);
      refresh();
    });
  }

  function watchEpisodes() {
    var obs = new MutationObserver(function () {
      var mask = document.getElementById('lv-ep-mask');
      if (mask && mask.style.display !== 'none') enhanceEpisodeSheet(mask);
    });
    obs.observe(document.body, { childList: true, subtree: true });
  }

  /* ---------------- 历史页：已下载 ---------------- */
  function libSig(list) {
    return (list || []).map(function (it) { return it.id + ':' + it.status + ':' + (it.bytes || 0); }).join('|');
  }

  function groupItems() {
    var map = {};
    var out = [];
    state.items.forEach(function (it) {
      if (['done', 'missing'].indexOf(it.status) < 0) return;
      var k = normTitle(it.title) || it.title;
      if (!map[k]) {
        map[k] = { key: k, title: it.title, items: [], cover: it.cover || '', size: 0, at: 0, missing: 0 };
        out.push(map[k]);
      }
      var g = map[k];
      g.items.push(it);
      if (it.cover && !g.cover) g.cover = it.cover;
      g.size += Number(it.bytes) || 0;
      g.at = Math.max(g.at, it.finished_at || it.created_at || 0);
      if (it.status === 'missing') g.missing++;
    });
    out.forEach(function (g) {
      g.items.sort(function (a, b) { return a.episode_index - b.episode_index; });
    });
    out.sort(function (a, b) { return b.at - a.at; });
    return out;
  }

  /* ---------------- 下载中（历史页顶部 / 播放页浮层共用） ---------------- */
  function activeList() {
    return state.items.filter(function (it) { return isActive(it) || it.status === 'failed'; });
  }

  function actBtn(act, label, id, plain) {
    return '<button data-act="' + act + '" data-id="' + esc(id) + '" style="background:' +
      (plain ? 'transparent' : '#2a2a30') + ';border:1px solid #3a3a40;color:' + (plain ? '#999' : '#ddd') +
      ';border-radius:7px;font-size:12px;padding:5px 10px;margin-left:6px;flex-shrink:0">' + label + '</button>';
  }

  function taskRow(it) {
    var pct = Math.round(it.progress || 0);
    var paused = it.status === 'paused';
    var failed = it.status === 'failed';
    var processing = it.status === 'processing';
    var status;
    if (processing) {
      status = '封装 MP4…';
    } else if (paused) {
      status = '已暂停 · ' + pct + '%';
    } else if (failed) {
      status = '失败：' + (it.error || '未知错误');
    } else {
      var sp = fmtSpeed(it.speed_bps), eta = fmtEta(it.eta_secs);
      status = pct + '%' + (sp ? ' · ' + sp : '') + (eta ? ' · 剩 ' + eta : '');
    }
    var btns = '';
    if (processing) {
      btns = actBtn('cancel', '取消', it.id, true);
    } else if (failed) {
      btns = actBtn('resume', '重试', it.id) + actBtn('delete', '删除', it.id, true);
    } else if (paused) {
      btns = actBtn('resume', '继续', it.id) + actBtn('cancel', '取消', it.id, true);
    } else {
      btns = actBtn('pause', '暂停', it.id) + actBtn('cancel', '取消', it.id, true);
    }
    var barColor = failed ? '#ff5f6d' : paused ? '#5a5a63' : '#00a8d6';
    return '<div style="padding:9px 0;border-bottom:1px solid #222">' +
      '<div style="display:flex;align-items:center;gap:8px;min-width:0">' +
      '<span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13px;color:#ddd">' +
      esc(it.title) + (itemLabel(it) ? ' · ' + esc(itemLabel(it)) : '') + '</span>' + btns + '</div>' +
      '<div style="display:flex;gap:8px;align-items:center;margin-top:6px">' +
      '<div style="flex:1;height:4px;background:#262626;border-radius:9px;overflow:hidden">' +
      '<div style="width:' + pct + '%;height:100%;background:' + barColor + '"></div></div>' +
      '<span style="font-size:11px;color:' + (failed ? '#ff8b8b' : '#777') + ';max-width:58%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(status) + '</span></div></div>';
  }

  function notifyBanner() {
    return '<div style="display:flex;align-items:center;gap:8px;padding:8px 10px;background:rgba(255,170,60,.08);border:1px solid rgba(255,170,60,.25);border-radius:9px;margin:4px 0 8px">' +
      '<span style="flex:1;font-size:12px;color:#e8b86a;line-height:1.5">系统通知被关掉了，通知栏看不到下载进度</span>' +
      '<button data-act="notify" style="flex-shrink:0;background:transparent;border:1px solid rgba(255,170,60,.4);color:#e8b86a;border-radius:7px;font-size:12px;padding:5px 10px">去开启</button></div>';
  }

  function bindTaskActs(host) {
    if (!host) return;
    host.querySelectorAll('button[data-act]').forEach(function (b) {
      b.onclick = function () {
        var act = b.getAttribute('data-act');
        var id = b.getAttribute('data-id');
        if (act === 'notify') {
          invoke('download_notify_settings').catch(function () {});
          toast('已打开通知设置，开启后回来');
          return;
        }
        var cmd = act === 'pause' ? 'download_pause' : act === 'resume' ? 'download_resume' :
          act === 'cancel' ? 'download_cancel' : 'download_delete';
        invoke(cmd, { id: id }).then(function () {
          toast(act === 'pause' ? '已暂停' : act === 'resume' ? '已继续' : act === 'cancel' ? '已取消' : '已删除');
          return refresh();
        }).catch(function (e) { toast('操作失败：' + e); });
      };
    });
  }

  function renderActiveBox() {
    var box = document.getElementById('lvDlActiveBox');
    if (!box) return;
    var list = activeList();
    if (!list.length) { box.innerHTML = ''; return; }
    var act = state.items.filter(isActive).length;
    var extra = list.length - act;
    var head = act ? '下载中 ' + act + ' 项' : '';
    if (extra) head += (head ? ' · ' : '') + extra + ' 个失败';
    var html = '<div style="display:flex;align-items:center;gap:8px;padding:2px 0 4px">' +
      '<span style="flex:1;font-size:12px;color:#666">' + head + '</span></div>';
    if (!state.notify) html += notifyBanner();
    html += list.map(taskRow).join('');
    box.innerHTML = html;
    bindTaskActs(box);
  }

  function renderLibrary(el) {
    if (!el) return;
    var gs = groupItems();
    var bar = document.getElementById('lvHistBar');
    var manage = document.getElementById('lvHistManage');
    var clear = document.getElementById('lvHistClear');
    if (manage) manage.style.display = 'none';
    if (clear) clear.style.display = 'none';
    if (!gs.length) {
      if (bar) { bar.style.display = 'none'; bar.innerHTML = ''; }
      if (activeList().length) {
        el.innerHTML = '<div id="lvDlActiveBox"></div>';
      } else {
        el.innerHTML = '<div id="lvDlActiveBox"></div><div class="text-center text-gray-500 py-8">还没有下载的片子' +
          '<div style="font-size:12px;color:#555;margin-top:6px">在播放页点「下载」，下完会出现在这里，断网也能看</div></div>';
      }
      renderActiveBox();
      return;
    }
    var total = 0;
    gs.forEach(function (g) { total += g.size; });
    var parts = ['<div id="lvDlActiveBox"></div>', '<div style="display:flex;align-items:center;gap:8px;padding:2px 0 10px"><span style="flex:1;font-size:12px;color:#666">共 ' + gs.length + ' 部 · ' + fmtSize(total) + '</span>' +
      '<button onclick="LVDownload.enterSelect()" style="background:#242428;border:1px solid #3a3a40;color:#ddd;border-radius:8px;font-size:12px;padding:6px 12px">管理</button></div>'];
    gs.forEach(function (g) {
      var on = !!state.sel[g.key];
      var check = state.selMode
        ? '<span style="flex:0 0 22px;width:22px;height:22px;border-radius:50%;border:2px solid ' + (on ? '#ff4f9a' : '#4a4a52') + ';background:' + (on ? '#ff4f9a' : 'transparent') + ';display:flex;align-items:center;justify-content:center;color:#fff;font-size:13px">' + (on ? '✓' : '') + '</span>'
        : '';
      var initial = esc(String(g.title || '?').trim().charAt(0) || '?');
      var cover = g.cover || (window.LVCover ? window.LVCover.coverForTitle(g.title) : '') || '';
      var meta = '已下载 ' + g.items.length + ' 集 · ' + fmtSize(g.size);
      if (g.missing) meta += ' · ' + g.missing + ' 集文件丢失';
      parts.push('<div class="history-item lv-dl-group" data-gkey="' + esc(g.key) + '" onclick="LVDownload.openGroup(this)" ' +
        'style="display:flex;align-items:center;gap:12px;padding:8px 0">' + check +
        '<div class="history-poster" style="position:relative;flex:0 0 56px;width:56px;height:84px;border-radius:6px;overflow:hidden;background:#242424">' +
        '<span class="lvf-ph" style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;color:#4a4a52;font-weight:700;font-size:20px">' + initial + '</span>' +
        (cover ? '<img src="' + esc(cover) + '" alt="" loading="lazy" referrerpolicy="no-referrer" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover;z-index:1" onerror="this.style.display=\'none\'">' : '') +
        '</div>' +
        '<div style="flex:1;min-width:0"><div class="history-title">' + esc(g.title) + '</div>' +
        '<div class="history-meta">' + meta + '</div>' +
        '<div class="history-time">' + (g.at ? new Date(g.at).toLocaleDateString() : '') + '</div></div>' +
        '<span style="color:#555;font-size:18px">›</span></div>');
    });
    el.innerHTML = parts.join('');
    renderActiveBox();
    if (bar) {
      if (state.selMode) renderSelBar(bar);
      else { bar.style.display = 'none'; bar.innerHTML = ''; }
    }
    bindGroupLongPress(el);
  }

  function renderSelBar(bar) {
    if (!bar) return;
    if (!state.selMode) {
      bar.style.display = 'none';
      bar.innerHTML = '';
      return;
    }
    bar.style.display = 'flex';
    bar.innerHTML = '<span style="flex:1;font-size:13px;color:#ddd">已选 ' + Object.keys(state.sel).length + ' 部</span>' +
      '<button onclick="LVDownload.selectAll()" style="background:#2a2a30;border:1px solid #3a3a40;color:#ddd;border-radius:8px;font-size:12px;padding:6px 12px">全选</button>' +
      '<button onclick="LVDownload.deleteSelected()" style="background:#ff4f9a;border:0;color:#fff;border-radius:8px;font-size:12px;padding:6px 12px;margin-left:8px">删除</button>' +
      '<button onclick="LVDownload.exitSelect()" style="background:transparent;border:1px solid #3a3a40;color:#aaa;border-radius:8px;font-size:12px;padding:6px 12px;margin-left:8px">取消</button>';
  }

  function bindGroupLongPress(el) {
    if (el.__lvLongBound) return;
    el.__lvLongBound = true;
    var timer = null;
    el.addEventListener('touchstart', function (e) {
      if (state.selMode) return;
      var row = e.target.closest ? e.target.closest('.lv-dl-group') : null;
      if (!row) return;
      clearTimeout(timer);
      timer = setTimeout(function () {
        state.selMode = true;
        state.sel[row.getAttribute('data-gkey')] = true;
        renderLibrary(el);
      }, 500);
    }, { passive: true });
    el.addEventListener('touchend', function () { clearTimeout(timer); });
    el.addEventListener('touchmove', function () { clearTimeout(timer); });
  }

  function openGroup(row) {
    var key = row.getAttribute('data-gkey');
    var gs = groupItems();
    var g = null;
    for (var i = 0; i < gs.length; i++) if (gs[i].key === key) g = gs[i];
    if (!g) return;
    if (state.selMode) {
      state.sel[key] = !state.sel[key];
      renderLibrary(document.getElementById('historyList'));
      return;
    }
    var rows = g.items.map(function (it, idx) {
      var bad = it.status === 'missing';
      return '<div data-idx="' + idx + '" style="display:flex;align-items:center;gap:10px;padding:11px 2px;border-bottom:1px solid #222;' + (bad ? 'opacity:.45' : '') + '">' +
        '<span style="flex:1;color:#ddd;font-size:14px">' + esc(itemLabel(it) || g.title) + '</span>' +
        '<span style="color:#777;font-size:12px">' + (bad ? '文件丢失' : fmtSize(it.bytes)) + '</span>' +
        (bad ? '' : '<span style="color:#4fd6ff;font-size:12px">播放</span>') +
        '</div>';
    }).join('');
    var mask = document.createElement('div');
    mask.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.66);z-index:2147483647;display:flex;align-items:flex-end';
    mask.innerHTML = '<div style="width:100%;max-height:72vh;overflow:auto;background:#141414;border-radius:16px 16px 0 0;padding:10px 14px 20px;color:#eee">' +
      '<div style="display:flex;align-items:center;padding:6px 2px 10px"><span style="flex:1;font-size:15px;font-weight:600">' + esc(g.title) + '</span>' +
      '<button class="lv-dl-x" style="background:transparent;border:1px solid #3a3a3a;color:#aaa;border-radius:999px;padding:4px 12px;font-size:12px">关闭</button></div>' +
      '<div style="font-size:12px;color:#666;padding-bottom:6px">共 ' + g.items.length + ' 集 · ' + fmtSize(g.size) + '。点一集直接本地播放。</div>' +
      rows + '</div>';
    document.body.appendChild(mask);
    mask.addEventListener('click', function (e) { if (e.target === mask) mask.remove(); });
    mask.querySelector('.lv-dl-x').onclick = function () { mask.remove(); };
    mask.querySelectorAll('[data-idx]').forEach(function (r) {
      var idx = parseInt(r.getAttribute('data-idx'), 10);
      var it = g.items[idx];
      if (!it || it.status === 'missing') return;
      r.onclick = function () {
        mask.remove();
        playItem(it, g);
      };
    });
  }

  function playItem(it, g) {
    ensureServer(8).then(function () {
      var idx = 0;
      for (var i = 0; i < g.items.length; i++) {
        if (g.items[i].status !== 'done') continue;
        if (g.items[i].id === it.id) break;
        idx++;
      }
      try { sessionStorage.setItem('lvHistTab', 'downloads'); } catch (e) {}
      var url = 'player.html?local=1&id=' + encodeURIComponent(it.id) + '&index=' + idx +
        '&ep=' + encodeURIComponent(it.episode_index) +
        '&title=' + encodeURIComponent(g.title) + '&source=' + encodeURIComponent('本地') +
        (it.cover ? '&pic=' + encodeURIComponent(it.cover) : '') + '&auto=0';
      if (typeof showVideoPlayer === 'function') showVideoPlayer(url);
      else location.href = url;
    }).catch(function (e) { toast('本地服务没起来：' + e); });
  }

  window.LVDownload = {
    refresh: refresh,
    renderLibrary: renderLibrary,
    openGroup: openGroup,
    enterSelect: function () {
      state.selMode = true;
      state.sel = {};
      renderLibrary(document.getElementById('historyList'));
    },
    exitSelect: function () {
      state.selMode = false;
      state.sel = {};
      renderLibrary(document.getElementById('historyList'));
    },
    selectAll: function () {
      var gs = groupItems();
      var all = gs.every(function (g) { return state.sel[g.key]; });
      state.sel = {};
      if (!all) gs.forEach(function (g) { state.sel[g.key] = true; });
      renderLibrary(document.getElementById('historyList'));
    },
    deleteSelected: function () {
      var gs = groupItems();
      var ids = [];
      var titles = {};
      gs.forEach(function (g) {
        if (!state.sel[g.key]) return;
        titles[g.title] = true;
        g.items.forEach(function (it) { ids.push(it.id); });
      });
      if (!ids.length) return;
      if (!confirm('删除 ' + ids.length + ' 个本地文件？删了就找不回来了。')) return;
      var chain = Promise.resolve();
      ids.forEach(function (id) {
        chain = chain.then(function () { return invoke('download_delete', { id: id }).catch(function () {}); });
      });
      chain.then(function () { return refresh(); }).then(function () {
        Object.keys(titles).forEach(function (t) {
          var remain = state.items.some(function (x) { return x.title === t && x.status === 'done'; });
          if (!remain) dropLocalHistory(t);
        });
        state.selMode = false;
        state.sel = {};
        toast('已删除');
        renderLibrary(document.getElementById('historyList'));
      });
    },
    onSettingsShown: function () { refresh(); renderSettings(); },
    setTab: function (tab) { state.tab = tab; }
  };

  /* ---------------- 设置：路径 / 任务 ---------------- */
  function renderSettings() {
    var box = document.getElementById('lvDlSettings');
    if (!box) return;
    box.style.display = '';
    var pathEl = document.getElementById('lvDlPath');
    if (pathEl) pathEl.textContent = state.settings.root || '（未设置）';
    var usage = document.getElementById('lvDlUsage');
    if (usage) {
      var total = 0, n = 0;
      state.items.forEach(function (it) { if (it.status === 'done') { total += Number(it.bytes) || 0; n++; } });
      usage.textContent = '已下载 ' + n + ' 集 · 占用 ' + fmtSize(total);
    }
    var qBox = document.getElementById('lvDlQuality');
    if (qBox) {
      if (!qBox.__ready) {
        qBox.__ready = true;
        qBox.innerHTML = '<button data-q="auto" type="button">自动</button><button data-q="best" type="button">最高</button>';
      }
      var cur = state.settings.quality === 'best' ? 'best' : 'auto';
      qBox.querySelectorAll('[data-q]').forEach(function (b) {
        var on = b.getAttribute('data-q') === cur;
        b.style.cssText = 'background:' + (on ? 'rgba(0,204,255,.14)' : '#242428') + ';border:1px solid ' +
          (on ? 'rgba(0,204,255,.5)' : '#3a3a40') + ';color:' + (on ? '#4fd6ff' : '#bbb') +
          ';border-radius:8px;font-size:12px;padding:6px 12px';
        b.onclick = function () {
          var q = b.getAttribute('data-q');
          invoke('download_set_quality', { quality: q }).then(function (st) {
            if (st) state.settings = st;
            renderSettings();
            toast(q === 'best' ? '之后新下载用最高画质' : '之后新下载自动 ≈720p');
          }).catch(function (e) { toast('设置失败：' + e); });
        };
      });
    }
    var hint = document.getElementById('lvDlQualityHint');
    if (hint) hint.textContent = state.settings.quality === 'best' ? '最高码率，画质最好、流量最大' : '自动 ≈720p，更快更省流量';
    renderTasks();
  }

  function renderTasks() {
    var box = document.getElementById('lvDlTasks');
    if (!box) return;
    var list = activeList();
    if (!list.length) {
      box.innerHTML = '<div style="font-size:12px;color:#666;padding:8px 0">没有进行中的下载</div>';
      return;
    }
    box.innerHTML = (state.notify ? '' : notifyBanner()) + list.slice(0, 8).map(taskRow).join('');
    bindTaskActs(box);
  }

  function openDirPicker() {
    var mask = document.getElementById('lvDirModal');
    if (mask) { mask.style.display = 'flex'; loadDir(state.settings.root); return; }
    mask = document.createElement('div');
    mask.id = 'lvDirModal';
    mask.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.7);z-index:2147483647;display:flex;align-items:flex-end';
    mask.innerHTML = '<div style="width:100%;max-height:78vh;display:flex;flex-direction:column;background:#141414;border-radius:16px 16px 0 0;padding:10px 14px 18px;color:#eee">' +
      '<div style="display:flex;align-items:center;gap:8px;padding:6px 0 10px"><span style="font-size:15px;font-weight:600;flex:1">选择下载目录</span>' +
      '<button id="lvDirClose" style="background:transparent;border:1px solid #3a3a3a;color:#aaa;border-radius:999px;padding:4px 12px;font-size:12px">关闭</button></div>' +
      '<div id="lvDirCur" style="font-size:11px;color:#777;padding:2px 0 8px;word-break:break-all"></div>' +
      '<div id="lvDirList" style="flex:1;overflow:auto;min-height:160px"></div>' +
      '<div style="display:flex;gap:10px;padding-top:10px;border-top:1px solid #222;margin-top:8px">' +
      '<button id="lvDirUp" style="background:#242428;border:1px solid #3a3a40;color:#ddd;border-radius:8px;padding:8px 12px;font-size:13px">上一级</button>' +
      '<button id="lvDirPick" style="flex:1;background:#00a8d6;border:0;color:#fff;border-radius:8px;padding:8px 12px;font-size:13px">选择这个文件夹</button></div></div>';
    document.body.appendChild(mask);
    mask.querySelector('#lvDirClose').onclick = function () { mask.style.display = 'none'; };
    mask.querySelector('#lvDirUp').onclick = function () { if (mask.__parent) loadDir(mask.__parent); };
    mask.querySelector('#lvDirPick').onclick = function () {
      var p = mask.__path;
      if (!p) return;
      invoke('download_set_path', { path: p }).then(function (s) {
        state.settings = s;
        renderSettings();
        mask.style.display = 'none';
        toast('下载目录已改');
      }).catch(function (e) { toast('改不了：' + e); });
    };
    loadDir(state.settings.root);
  }

  function loadDir(path) {
    var mask = document.getElementById('lvDirModal');
    var list = mask.querySelector('#lvDirList');
    var cur = mask.querySelector('#lvDirCur');
    list.innerHTML = '<div style="color:#777;font-size:12px;padding:10px">读取中…</div>';
    invoke('list_dirs', { path: path || '' }).then(function (r) {
      mask.__path = r.path;
      mask.__parent = r.parent || '';
      cur.textContent = r.path;
      if (!r.dirs.length) {
        list.innerHTML = '<div style="color:#666;font-size:12px;padding:10px">这个文件夹下面没有子目录</div>';
        return;
      }
      list.innerHTML = r.dirs.map(function (d) {
        return '<div data-p="' + esc(d.path) + '" style="display:flex;align-items:center;gap:8px;padding:11px 4px;border-bottom:1px solid #222;font-size:14px;color:#ddd">' +
          '<span style="color:#4fd6ff">📁</span><span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(d.name) + '</span><span style="color:#555">›</span></div>';
      }).join('');
      list.querySelectorAll('[data-p]').forEach(function (row) {
        row.onclick = function () { loadDir(row.getAttribute('data-p')); };
      });
    }).catch(function (e) {
      list.innerHTML = '<div style="color:#ff8b8b;font-size:12px;padding:10px">读不了这个目录：' + esc(e) + '</div>';
    });
  }

  /* ---------------- 任务浮层（播放页用） ---------------- */
  function openTasksSheet() {
    var mask = document.getElementById('lvDlTasksSheet');
    if (!mask) {
      mask = document.createElement('div');
      mask.id = 'lvDlTasksSheet';
      mask.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.66);z-index:2147483647;display:flex;align-items:flex-end';
      mask.innerHTML = '<div style="width:100%;max-height:70vh;overflow:auto;background:#141414;border-radius:16px 16px 0 0;padding:10px 14px 20px;color:#eee">' +
        '<div style="display:flex;align-items:center;padding:4px 0 8px"><span style="flex:1;font-size:15px;font-weight:600">下载任务</span><button class="lv-dl-x" style="background:transparent;border:1px solid #3a3a3a;color:#aaa;border-radius:999px;padding:4px 12px;font-size:12px">关闭</button></div>' +
        '<div id="lvDlTasksSheetBody"></div></div>';
      document.body.appendChild(mask);
      mask.querySelector('.lv-dl-x').onclick = function () { closeTasksSheet(); };
      mask.addEventListener('click', function (e) { if (e.target === mask) closeTasksSheet(); });
    }
    mask.style.display = 'flex';
    renderSheet();
    clearInterval(state.sheetTimer);
    state.sheetTimer = setInterval(renderSheet, 1000);
  }

  function closeTasksSheet() {
    var mask = document.getElementById('lvDlTasksSheet');
    if (mask) mask.style.display = 'none';
    clearInterval(state.sheetTimer);
    state.sheetTimer = null;
  }

  function renderSheet() {
    var mask = document.getElementById('lvDlTasksSheet');
    if (!mask || mask.style.display === 'none') return;
    var body = mask.querySelector('#lvDlTasksSheetBody');
    if (!body) return;
    var list = activeList();
    if (!list.length) {
      body.innerHTML = '<div style="color:#777;font-size:13px;padding:16px 2px">没有进行中的下载</div>';
      return;
    }
    body.innerHTML = (state.notify ? '' : notifyBanner()) + list.map(taskRow).join('');
    bindTaskActs(body);
  }

  /* ---------------- 启动 ---------------- */
  function boot() {
    var style = document.createElement('style');
    style.textContent = '.lv-ep-sel{border-color:#00a8d6 !important;background:rgba(0,168,214,.14) !important}' +
      '#lvHistTabs button{background:#1a1a1a;border:1px solid #333;color:#999;border-radius:999px;padding:6px 15px;font-size:13px}' +
      '#lvHistTabs button.lv-on{background:rgba(0,204,255,.14);border-color:rgba(0,204,255,.5);color:#4fd6ff}' +
      '.lv-dl-btn.lv-dl-done{color:#63d471 !important;border-color:rgba(99,212,113,.4) !important}' +
      '.lv-dl-btn.lv-dl-busy{color:#4fd6ff !important;border-color:rgba(79,214,255,.4) !important}' +
      '.lv-dl-btn.lv-dl-fail{color:#ff8b8b !important;border-color:rgba(255,139,139,.4) !important}';
    document.head.appendChild(style);

    if (IS_PLAYER) {
      setInterval(ensurePlayerButton, 700);
      setTimeout(ensurePlayerButton, 300);
      watchEpisodes();
    }

    if (!IS_PLAYER) {
      var tabs = document.getElementById('lvHistTabs');
      if (tabs) {
        tabs.style.display = 'flex';
        tabs.querySelectorAll('[data-lvtab]').forEach(function (b) {
          b.onclick = function () {
            state.tab = b.getAttribute('data-lvtab');
            window.lvHistTab = state.tab;
            tabs.querySelectorAll('[data-lvtab]').forEach(function (x) { x.classList.toggle('lv-on', x === b); });
            if (typeof lvSelectMode !== 'undefined' && lvSelectMode && typeof lvHistExitSelect === 'function') lvHistExitSelect();
            if (state.tab === 'downloads' && state.selMode) { state.selMode = false; state.sel = {}; }
            var h = document.querySelector('#page-history h3');
            if (h) h.textContent = state.tab === 'downloads' ? '已下载' : '观看历史';
            if (typeof loadViewingHistory === 'function') loadViewingHistory();
          };
        });
        tabs.querySelectorAll('[data-lvtab]').forEach(function (x) {
          x.classList.toggle('lv-on', x.getAttribute('data-lvtab') === state.tab);
        });
        var h = document.querySelector('#page-history h3');
        if (h) h.textContent = state.tab === 'downloads' ? '已下载' : '观看历史';
      }
      var pathBtn = document.getElementById('lvDlChange');
      if (pathBtn) pathBtn.onclick = openDirPicker;
    }

    refresh().catch(function () {});
    bindEvents();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();

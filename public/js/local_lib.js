/* ============================================================
 * local_lib.js —— 已下载片子 → 本地播放地址
 * 只由手机包加载。播放页 local=1 时用它把 download id 解析成
 * 本机 HTTP 地址和可播放的集数列表。
 * ============================================================ */
(function () {
  'use strict';
  if (window.LVLocal) return;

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

  function server(n) {
    return invoke('local_server_info').then(function (s) {
      if (s && s.port) return s;
      if (n > 0) return new Promise(function (r) { setTimeout(r, 250); }).then(function () { return server(n - 1); });
      throw new Error('本地服务未就绪');
    });
  }

  function urlOf(info, it) {
    var base = 'http://127.0.0.1:' + info.port;
    var id = encodeURIComponent(it.id);
    // 3.8.2 起成品是单个 .ts，靠本机 m3u8 + BYTERANGE 播放；老的 .mp4 仍走 /media
    if (/\.ts$/i.test(String(it.path || ''))) return base + '/hls/' + info.token + '/' + id + '.m3u8';
    return base + '/media/' + info.token + '/' + id;
  }

  function normTitle(t) {
    return String(t == null ? '' : t).replace(/[\s\p{P}\p{S}]/gu, '').toLowerCase();
  }

  function resolve(id) {
    return Promise.all([invoke('download_list'), server(12)]).then(function (r) {
      var items = (r[0] || []).filter(function (x) { return x.status === 'done'; });
      var hit = null;
      for (var i = 0; i < items.length; i++) if (items[i].id === id) { hit = items[i]; break; }
      if (!hit) throw new Error('本地文件不存在或已删除');
      var key = normTitle(hit.title);
      var same = items.filter(function (x) { return normTitle(x.title) === key; });
      same.sort(function (a, b) { return a.episode_index - b.episode_index; });
      var episodes = same.map(function (x) {
        return {
          id: x.id,
          episodeIndex: x.episode_index,
          label: x.episode_label || (x.total_episodes > 1 ? '第' + (x.episode_index + 1) + '集' : ''),
          url: urlOf(r[1], x),
          bytes: x.bytes,
          duration: x.duration
        };
      });
      return {
        id: hit.id,
        title: hit.title,
        cover: hit.cover || '',
        source: '本地',
        bytes: hit.bytes,
        duration: hit.duration,
        episodes: episodes
      };
    });
  }

  window.LVLocal = {
    resolve: resolve
  };
})();

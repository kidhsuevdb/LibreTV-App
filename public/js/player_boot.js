/* 起播分流：auto=1 时先进测速页（player_gate.js），否则正常加载播放器模块 */
(function () {
  'use strict';
  try { if (window.LVPerf) LVPerf.boot(); } catch (e) {}
  var qs = new URLSearchParams(location.search);
  /* 封面随片走：带 pic 进来就记住，换集/换源时 history 还能留住海报 */
  window.__lvPlayPic = qs.get('pic') || window.__lvPlayPic || '';
  var auto = qs.get('auto') === '1' && !qs.get('manual') && !!qs.get('title') && !!window.LVPlay;
  var mods = [
    'player_vars', 'player_ui_helpers', 'player_utils', 'player_navigation',
    'player_dplayer_handler', 'player_core_logic', 'player_extras', 'player_gestures'
  ];
  if (auto) {
    document.write('<script src="js/player_gate.js"><\/script>');
    return;
  }
  for (var i = 0; i < mods.length; i++) {
    document.write('<script src="js/' + mods[i] + '.js"><\/script>');
  }
})();

/* 起播分流：
   auto=1 + bootV2（默认）→ 直接加载播放器，立即起播，后台选源（player_autoboot.js）
   auto=1 + bootV2=false  → 旧测速页（player_gate.js），保留一版可回滚
   其余（picked / manual / 直链）→ 正常加载
*/
(function () {
  'use strict';
  try { if (window.LVPerf) LVPerf.boot(); } catch (e) {}
  try { if (window.LVFunnel) LVFunnel.playAttempt(); } catch (eF) {}
  var qs = new URLSearchParams(location.search);
  /* 封面随片走：带 pic 进来就记住，换集/换源时 history 还能留住海报 */
  window.__lvPlayPic = qs.get('pic') || window.__lvPlayPic || '';
  var flags = {};
  try { flags = JSON.parse(localStorage.getItem('lvFlags') || '{}') || {}; } catch (e) { flags = {}; }
  var bootV2 = flags.bootV2 !== false;
  var auto = qs.get('auto') === '1' && !qs.get('manual') && !!qs.get('title') && !!window.LVPlay;
  var mods = [
    'player_vars', 'player_ui_helpers', 'player_controls', 'player_utils', 'player_navigation',
    'player_dplayer_handler', 'player_core_logic', 'player_extras', 'player_gestures',
    'player_autoboot'
  ];
  if (auto && !bootV2) {
    document.write('<script src="js/player_gate.js"><\/script>');
    return;
  }
  for (var i = 0; i < mods.length; i++) {
    document.write('<script src="js/' + mods[i] + '.js"><\/script>');
  }
})();

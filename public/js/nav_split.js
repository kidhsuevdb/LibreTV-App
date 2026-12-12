/* ============================================================
 * 3.9 首页「新片」/ 片库分工的胶水
 *
 * - 底部导航：首页 → 新片，筛选 → 片库（文案在 index.html）
 * - 首页顶部两个入口：今日新片（滚到今日上线那一屏）/ 进片库
 * - 片库的「只看现在能播的」：把 lv_reach 判死的卡藏掉，选择记在本地
 * ============================================================ */
(function () {
  'use strict';
  if (window.LVNavSplit) return;

  /** 今日新片：回首页并滚到「今日上线」；找不到就滚到第一屏 */
  function goNewReleases() {
    try {
      if (typeof navigateToTab === 'function') navigateToTab('home');
    } catch (e) {}
    setTimeout(function () {
      var target = document.querySelector('.lvf-sec-today_new')
        || document.querySelector('.lvf-sec-today_pick')
        || document.getElementById('home-content-area');
      if (!target) return;
      try { target.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
      catch (e) { try { target.scrollIntoView(); } catch (e2) {} }
    }, 260);
  }

  window.lvGoNewReleases = goNewReleases;
  window.LVNavSplit = {};

  function start() {}

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();

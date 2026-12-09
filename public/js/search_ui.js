/* ============================================================
 * LibreTV 3.2.5 · 搜索框清空
 * - 只清输入框文字并回焦，不触发搜索、不清空下面的结果
 * - 清空按钮显隐由 CSS（:placeholder-shown）控制，这里不碰状态
 * ============================================================ */
function clearSearchInput() {
  var input = document.getElementById('searchInput');
  if (!input) return;
  input.value = '';
  try { input.focus(); } catch (e) {}
  // 让依赖 input 事件的逻辑（如果有）同步一次，纯防御
  try {
    var ev = document.createEvent('Event');
    ev.initEvent('input', true, true);
    input.dispatchEvent(ev);
  } catch (e) {}
  // 电视端：焦点框回到输入框，别停在一个已经隐藏的按钮上
  if (typeof window.__tvFocus === 'function') {
    try { window.__tvFocus(input); } catch (e) {}
  }
}

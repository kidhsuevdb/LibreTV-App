// 单文档换源的状态迁移测试：确认「先落盘旧键 → 再换 currentVideoUrl → 再 initPlayer」。
// 这条顺序是 C3 的契约：写反了旧源的进度会写进新源的键。
// 运行：node tools/bootv2.test.mjs
import fs from 'node:fs';
import vm from 'node:vm';

const src = fs.readFileSync(new URL('../public/js/player_core_logic.js', import.meta.url), 'utf8');

let pass = 0;
let fail = 0;
function ok(cond, msg) {
  if (cond) {
    pass++;
    console.log('  ✓ ' + msg);
  } else {
    fail++;
    console.log('  ✗ ' + msg);
  }
}

function makeCtx(href) {
  const log = [];
  const store = {};
  const loc = { href };
  const ctx = {
    console,
    URL,
    URLSearchParams,
    location: loc,
    history: {
      replaceState(_s, _t, u) { loc.href = String(u); }
    },
    localStorage: {
      getItem(k) { return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null; },
      setItem(k, v) { store[k] = String(v); },
      removeItem(k) { delete store[k]; }
    },
    document: {
      addEventListener() {},
      getElementById() { return null; }
    },
    isPasswordVerified() { return true; }
  };
  ctx.window = ctx;
  ctx.clearInterval = function () {};
  vm.createContext(ctx);
  vm.runInContext(src, ctx);
  ctx.__log = log;
  ctx.dp = {
    video: { currentTime: 100, duration: 1000 },
    destroy() { log.push('destroy-dp'); }
  };
  ctx.currentHls = { destroy() { log.push('destroy-hls'); } };
  ctx.currentEpisodes = ['old-ep1', 'old-ep2'];
  ctx.currentVideoUrl = 'old-url';
  ctx.currentEpisodeIndex = 0;
  ctx.videoHasEnded = false;
  ctx.progressSaveInterval = 123;
  ctx.saveCurrentProgress = function () { log.push('save:' + ctx.currentVideoUrl); };
  ctx.initPlayer = function (u) { log.push('init:' + u); };
  ctx.updateEpisodeInfo = function () {};
  ctx.renderEpisodes = function () {};
  return ctx;
}

console.log('单文档换源');
{
  const ctx = makeCtx('http://x/player.html?url=old-url&title=T&index=0&auto=1');
  const ret = ctx.lvSwitchToSource('new-url', 1, 100, 'S', 'sid', ['n1', 'n2']);
  ok(ret === true, '返回 true');
  ok(ctx.__log[0] === 'save:old-url', '第一步先落盘：save 看到的是旧 URL');
  ok(ctx.__log.indexOf('init:new-url') > ctx.__log.indexOf('destroy-hls'), '先销毁旧 HLS，再 initPlayer');
  ok(ctx.currentVideoUrl === 'new-url', 'currentVideoUrl 已切到新 URL');
  ok(ctx.currentEpisodeIndex === 1, '集数同步');
  ok(ctx.currentEpisodes.length === 2 && ctx.currentEpisodes[0] === 'n1', '集数列表换成新源的');
  ok(/[?&]position=100/.test(ctx.location.href), 'position 带进 URL');
  ok(/[?&]picked=1/.test(ctx.location.href), 'picked=1');
  ok(/[?&]auto=0/.test(ctx.location.href), 'auto=0，避免再次进自动选源');
  ok(ctx.__log[ctx.__log.length - 1] === 'init:new-url', '最后才 initPlayer');
}

{
  const ctx = makeCtx('http://x/player.html?url=old-url&title=T&index=0&position=100&auto=1');
  ctx.lvSwitchToSource('new-url', 0, 0, 'S', 'sid', ['n1']);
  ok(!/[?&]position=/.test(ctx.location.href), 'pos=0 时删掉 position，不把旧位置带过去');
}

console.log(`\n${pass} 通过 / ${fail} 失败`);
if (fail) process.exit(1);

/* 模拟 iOS 16（无 MSE）环境，验证 web_shim 的降级路径
   node web/test-shim.mjs */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', 'public');

function makeSandbox() {
  const el = () => ({
    style: {}, appendChild() {}, addEventListener() {}, removeEventListener() {},
    setAttribute() {}, removeAttribute() {}, load() {}, pause() {}, play() { return Promise.resolve(); }
  });
  const sb = {
    console,
    setTimeout, clearTimeout, setInterval, clearInterval,
    AbortController, Promise, JSON, Object, Array, String, Number, Math, Date, Error,
    fetch: () => Promise.reject(new Error('no network in sandbox')),
    navigator: { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1' },
    location: { protocol: 'http:', hostname: 'localhost', search: '', href: 'http://localhost/' },
    document: {
      getElementById: () => null,
      createElement: el,
      addEventListener() {},
      querySelectorAll: () => [],
      documentElement: el(),
      body: el(),
      execCommand: () => false
    }
  };
  sb.window = sb;
  sb.self = sb;
  sb.addEventListener = () => {};
  sb.removeEventListener = () => {};
  return vm.createContext(sb);
}

const sb = makeSandbox();
let fail = 0;
const check = (name, fn) => {
  try { const m = fn(); console.log('  PASS  ' + name + (m ? '  ' + m : '')); }
  catch (e) { fail++; console.log('  FAIL  ' + name + '  ' + e.message); }
};

/* 1. 加载真 hls.min.js，确认在这个环境里 isSupported 为 false（等价 iOS 16） */
vm.runInContext(fs.readFileSync(path.join(ROOT, 'libs/hls.min.js'), 'utf8'), sb, { filename: 'hls.min.js' });

check('hls.js 已加载', () => {
  if (typeof sb.Hls !== 'function') throw new Error('Hls 不是构造函数: ' + typeof sb.Hls);
  return 'typeof = function';
});
check('无 MSE 环境判定', () => {
  if (sb.Hls.isSupported() !== false) throw new Error('意外支持 MSE');
  return 'isSupported() = false';
});
check('DefaultConfig.loader 存在（继承链前提）', () => {
  if (!sb.Hls.DefaultConfig || typeof sb.Hls.DefaultConfig.loader !== 'function') throw new Error('缺失');
  return 'ok';
});

/* 2. 加载 shim */
vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/web_shim.js'), 'utf8'), sb, { filename: 'web_shim.js' });

check('Tauri 契约已注入', () => {
  if (!sb.window.__TAURI__ || typeof sb.window.__TAURI__.invoke !== 'function') throw new Error('缺 __TAURI__');
  if (!sb.window.__TAURI_INTERNALS__ || typeof sb.window.__TAURI_INTERNALS__.invoke !== 'function') throw new Error('缺 __TAURI_INTERNALS__');
  return '__TAURI__ + __TAURI_INTERNALS__';
});
check('原生替身已接管', () => {
  if (!sb.__LV_NATIVE_HLS__) throw new Error('未安装');
  return 'installed';
});
check('Hls.DefaultConfig 仍可用（否则 LvHlsLoader 解析必炸）', () => {
  const L = sb.Hls.DefaultConfig && sb.Hls.DefaultConfig.loader;
  if (typeof L !== 'function') throw new Error('DefaultConfig.loader 丢失');
  /* 真的做一次 class extends，复现 handler:542 的写法 */
  const Sub = new Function('Base', 'return class X extends Base { constructor(c){ super(c); } }')(L);
  if (typeof Sub !== 'function') throw new Error('extends 失败');
  return 'extends ok';
});
check('Hls.Events / ErrorTypes 与原生一致', () => {
  if (sb.Hls.Events.ERROR !== 'hlsError') throw new Error('Events.ERROR=' + sb.Hls.Events.ERROR);
  if (sb.Hls.ErrorTypes.MEDIA_ERROR !== 'mediaError') throw new Error('ErrorTypes 不对');
  return sb.Hls.Events.ERROR + ' / ' + sb.Hls.ErrorTypes.MEDIA_ERROR;
});

/* 3. 走一遍 handler 的真实调用序列 */
check('new Hls + loadSource + attachMedia', () => {
  const video = sb.document.createElement('video');
  const events = [];
  video.addEventListener = (ev, fn) => { (video.__h = video.__h || {})[ev] = fn; };
  const hls = new sb.Hls({ loader: null });
  if (typeof hls.loadSource !== 'function') throw new Error('无 loadSource');
  hls.on(sb.Hls.Events.MANIFEST_PARSED, () => events.push('manifest'));
  hls.on(sb.Hls.Events.ERROR, () => events.push('error'));
  hls.loadSource('http://x/a.m3u8');
  hls.attachMedia(video);
  if (video.src !== 'http://x/a.m3u8') throw new Error('src 未设置: ' + video.src);
  if (!video.__h.loadedmetadata) throw new Error('未绑定 loadedmetadata');
  video.__h.loadedmetadata();
  if (events.indexOf('manifest') < 0) throw new Error('MANIFEST_PARSED 未触发');
  return '触发 ' + events.join(',') + '；src 已设';
});
check('destroy 清理干净', () => {
  const video = sb.document.createElement('video');
  video.addEventListener = (ev, fn) => { (video.__h = video.__h || {})[ev] = fn; };
  const hls = new sb.Hls({});
  hls.loadSource('http://x/b.m3u8');
  hls.attachMedia(video);
  hls.destroy();
  if (video.__lvNativeBound) throw new Error('标志未清');
  return 'ok';
});

/* 4. 代理地址改写 */
check('媒体地址改写策略', () => {
  const f = sb.window.LV_WEB_TO_PROXY;
  const a = f('http://a.com/x.m3u8');
  if (!a.startsWith('/p?u=')) throw new Error('http 未代理');
  return a.slice(0, 24) + '...';
});

/* 5. 反向验证：MSE 可用时（安卓 / iOS 17.1+）不得动 hls.js */
const sb2 = makeSandbox();
vm.runInContext(fs.readFileSync(path.join(ROOT, 'libs/hls.min.js'), 'utf8'), sb2, { filename: 'hls2.min.js' });
const RealHls = sb2.Hls;
sb2.Hls.isSupported = () => true;
vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/web_shim.js'), 'utf8'), sb2, { filename: 'web_shim2.js' });

check('MSE 可用时 hls.js 原样保留', () => {
  if (sb2.Hls !== RealHls) throw new Error('被 shim 替换了');
  if (sb2.__LV_NATIVE_HLS__) throw new Error('错误安装了替身');
  return 'untouched';
});
check('MSE 可用时 Tauri 契约仍注入', () => {
  if (!sb2.window.__TAURI__ || typeof sb2.window.__TAURI__.invoke !== 'function') throw new Error('未注入');
  return 'ok';
});

console.log(fail ? '\n  ' + fail + ' 项失败\n' : '\n  全部通过\n');
process.exit(fail ? 1 : 0);

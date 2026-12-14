/* ============================================================
 * LibreTV Web —— Cloudflare Worker（静态托管 + /p?u= 代理，同域名）
 *
 * 部署：wrangler deploy web/worker.js --name libretv-web
 * 静态资源：./public（由 wrangler.toml 的 assets 绑定）
 *
 * 代理逻辑与 web/dev-server.mjs、public/functions/p.js 一致：
 *   CORS / 移动 UA / Referer / JSON 嗅探 / m3u8 URI 重写 / Range 透传
 * ============================================================ */

const UA = 'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/122.0.0.0 Mobile Safari/537.36';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Expose-Headers': 'Content-Length,Content-Range,Accept-Ranges,Content-Type',
  'Access-Control-Allow-Methods': 'GET,HEAD,OPTIONS',
  'Access-Control-Allow-Headers': '*'
};

function proxify(uri, base) {
  const s = String(uri || '').trim();
  if (!s || /^data:/i.test(s)) return s;
  /* 幂等：已经代理过的地址不再包第二层，否则会变成
     /p?u=https://host/p?u=... 的死链（maowushi 源实测卡在这里） */
  if (s.indexOf('/p?u=') === 0 || /(^|\/)p\?u=/.test(s)) return s;
  let abs;
  try { abs = new URL(s, base).href; } catch { return s; }
  if (!/^https?:/i.test(abs)) return s;
  if (abs.indexOf('/p?u=') >= 0) return abs.replace(/^.*?(\/p\?u=)/, '$1');
  return '/p?u=' + encodeURIComponent(abs);
}

function rewriteM3u8(text, base) {
  return String(text).split(/\r?\n/).map((line) => {
    const s = line.trim();
    if (!s) return line;
    if (s.charAt(0) === '#') {
      return line.replace(/URI="([^"]+)"/g, (m, u) => 'URI="' + proxify(u, base) + '"');
    }
    return proxify(s, base);
  }).join('\n');
}

async function handleProxy(request, env, ctx) {
  const url = new URL(request.url);
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS });
  }

  const raw = url.searchParams.get('u');
  if (!raw) return new Response('missing u', { status: 400, headers: CORS });

  let target;
  try { target = new URL(raw); } catch { return new Response('bad u', { status: 400, headers: CORS }); }
  if (target.protocol !== 'http:' && target.protocol !== 'https:') {
    return new Response('bad protocol', { status: 400, headers: CORS });
  }

  /* 2026-12-14：采集站会间歇性限制 Cloudflare 出口（同 IP 短时间大量请求触发风控，
     表现为搜索全 403/500 但播放正常——播放是浏览器直连不走代理）。
     两层缓存抗限流：
       1. 浏览器端：响应带 Cache-Control（JSON 300s / 图片 3600s），同一用户重复搜索不再发请求
       2. 边缘端：cf.cacheEverything（Cloudflare 官方 fetch 缓存），跨用户复用
     分片与 m3u8 不缓存（实时性 + Range 语义）。 */
  const canCache = request.method === 'GET' && !request.headers.get('range') &&
    !/\.m3u8(\?|$)/i.test(target.pathname);
  const cfOpts = canCache ? { cacheEverything: true, cacheTtl: 300 } : { cacheTtl: 0 };

  const headers = {
    'User-Agent': UA,
    'Accept': request.headers.get('accept') || '*/*',
    'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
    'Referer': target.origin + '/'
  };
  const range = request.headers.get('range');
  if (range) headers.Range = range;

  let upstream;
  try {
    upstream = await fetch(target.href, { headers, redirect: 'follow', cf: cfOpts });
  } catch (e) {
    return new Response('upstream failed: ' + e.message, { status: 502, headers: CORS });
  }

  const ct = upstream.headers.get('content-type') || '';
  const isM3u8 = /mpegurl/i.test(ct) || /\.m3u8$/i.test(target.pathname);

  if (isM3u8) {
    const text = await upstream.text();
    const body = text.replace(/^\uFEFF/, '').trimStart().startsWith('#EXTM3U')
      ? rewriteM3u8(text, target.href)
      : text;
    return new Response(body, {
      status: upstream.status,
      headers: {
        ...CORS,
        'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8',
        'Cache-Control': 'no-store'
      }
    });
  }

  const looksMedia = /^(video|audio|image)\//i.test(ct) ||
    /\.(ts|m4s|mp4|m4a|aac|jpg|jpeg|png|webp|key)(\?|$)/i.test(target.pathname);

  if (!looksMedia) {
    const text = await upstream.text();
    const head = text.replace(/^\uFEFF/, '').trimStart().charAt(0);
    if (head === '{' || head === '[') {
      let isJson = false;
      try { JSON.parse(text); isJson = true; } catch (e) {}
      if (isJson) {
        /* 只缓存成功的：403/500 别缓存，否则限流结果被钉住 */
        return new Response(text, {
          status: upstream.status,
          headers: {
            ...CORS,
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': canCache && upstream.status === 200 ? 'public, max-age=300' : 'no-store'
          }
        });
      }
    }
    return new Response(text, {
      status: upstream.status,
      headers: { ...CORS, 'Content-Type': ct || 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }
    });
  }

  const isImage = /^image\//i.test(ct);
  const out = { ...CORS };
  out['Content-Type'] = ct || 'application/octet-stream';
  out['Accept-Ranges'] = upstream.headers.get('accept-ranges') || 'bytes';
  out['Cache-Control'] = isImage ? 'public, max-age=3600' : 'public, max-age=600';
  const cl = upstream.headers.get('content-length');
  if (cl) out['Content-Length'] = cl;
  const cr = upstream.headers.get('content-range');
  if (cr) out['Content-Range'] = cr;

  return new Response(upstream.body, { status: upstream.status, headers: out });
}

/* ============================================================
 * 版本衔接设计（2026-12-14 定稿）：
 * public/ 保持与 App 仓库完全一致（零修改），shim 引用与密码 hash
 * 由 Worker 在返回 HTML 时运行时注入。App 更新（如 4.4.0→4.4.1）后
 * 只需 git merge main（零冲突）+ 重新 deploy，两条命令完成同步。
 * ============================================================ */
const SHIM_TAG = '<script src="/js/web_shim.js?v=7"></script>';
const PASSWORD_HASH = 'd00555bde6590e0e8429225576d8a4f28a0474687d7ce5f1a84bd025e29acf0c'; /* lv2026 */

async function serveAsset(request, url, env) {
  const resp = await env.ASSETS.fetch(request);
  const ct = resp.headers.get('content-type') || '';
  if (!ct.includes('text/html')) return resp;
  let html = await resp.text();
  /* 按内容特征判断主页面，不按 pathname——Pages 的 auto-trailing-slash 会把
     /player.html 308 到 /player，路径白名单会漏。about/privacy 无 config.js 不注入。 */
  if (html.indexOf('js/config.js') < 0) return new Response(html, { status: resp.status, headers: resp.headers });
  html = html.replace('{{PASSWORD}}', PASSWORD_HASH);
  if (html.indexOf('web_shim.js') < 0) html = html.replace('</head>', SHIM_TAG + '</head>');
  return new Response(html, { status: resp.status, headers: resp.headers });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === '/p') return handleProxy(request, env, ctx);
    return serveAsset(request, url, env);
  }
};

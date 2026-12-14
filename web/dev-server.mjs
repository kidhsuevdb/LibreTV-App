/* ============================================================
 * dev-server.mjs —— 网页版本地开发服务（零依赖）
 *
 *   node web/dev-server.mjs          默认 8787
 *   PORT=9000 node web/dev-server.mjs
 *
 * 三件事：
 *   1. 静态托管 ../public
 *   2. /p?u=<encoded>  通用代理：补 CORS、固定 UA、补 Referer、透传 Range
 *   3. 命中 m3u8 时重写内部分片 / 密钥 / init 段地址，否则分片仍会打回源站
 *
 * 手机同 Wi-Fi 直接开 http://<电脑IP>:8787 即可验证。
 * ============================================================ */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import dns from 'node:dns';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';

/* 部分采集站的 AAAA 记录不可达，Node 默认 happy-eyeballs 会先卡 IPv6 再回退，
   表现为 8s 超时。强制 IPv4 优先，起播成功率明显不同 */
dns.setDefaultResultOrder('ipv4first');

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', 'public');
const PORT = Number(process.env.PORT || 8787);

/* 采集站普遍按 UA 分流，桌面 UA 常拿到 403，默认用移动 UA */
const UA = process.env.LV_UA ||
  'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Mobile Safari/537.36';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.m3u8': 'application/vnd.apple.mpegurl',
  '.ts': 'video/mp2t',
  '.mp4': 'video/mp4'
};

function end(res, code, msg) {
  res.writeHead(code, { 'content-type': 'text/plain; charset=utf-8' });
  res.end(msg);
}

function serveStatic(pathname, res) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  let file = path.join(ROOT, rel);
  if (!path.extname(file)) file = path.join(file, 'index.html');

  const norm = path.resolve(file);
  if (!norm.startsWith(ROOT)) return end(res, 403, 'forbidden');

  fs.readFile(norm, (err, buf) => {
    if (err) return end(res, 404, 'not found: ' + rel);
    res.writeHead(200, {
      'content-type': MIME[path.extname(norm).toLowerCase()] || 'application/octet-stream',
      'cache-control': 'no-store'
    });
    res.end(buf);
  });
}

/* 把 m3u8 里所有 URI 换成代理地址；相对路径按 m3u8 自身地址解析 */
function proxify(uri, base) {
  const s = String(uri || '').trim();
  if (!s) return s;
  if (/^data:/i.test(s)) return s;
  if (s.indexOf('/p?u=') === 0 || /(^|\/)p\?u=/.test(s)) return s;
  let abs;
  try { abs = new URL(s, base).href; } catch { return s; }
  if (!/^https?:/i.test(abs)) return s;
  if (abs.indexOf('/p?u=') >= 0) return abs.replace(/^.*?(\/p\?u=)/, '$1');
  return '/p?u=' + encodeURIComponent(abs);
}

function rewriteM3u8(text, base) {
  const out = [];
  const lines = String(text).split(/\r?\n/);
  for (const line of lines) {
    const s = line.trim();
    if (!s) { out.push(line); continue; }
    if (s.charAt(0) === '#') {
      /* EXT-X-KEY / EXT-X-MAP / EXT-X-MEDIA 等都带 URI="..." */
      out.push(line.replace(/URI="([^"]+)"/g, (m, u) => 'URI="' + proxify(u, base) + '"'));
    } else {
      out.push(proxify(s, base));
    }
  }
  return out.join('\n');
}

async function handleProxy(rawTarget, req, res) {
  if (!rawTarget) return end(res, 400, 'missing u');
  let target;
  try { target = new URL(rawTarget); } catch { return end(res, 400, 'bad u'); }
  if (target.protocol !== 'http:' && target.protocol !== 'https:') return end(res, 400, 'bad protocol');

  const headers = {
    'user-agent': UA,
    'accept': req.headers.accept || '*/*',
    'accept-language': req.headers['accept-language'] || 'zh-CN,zh;q=0.9,en;q=0.8'
  };
  if (req.headers.range) headers.range = req.headers.range;
  /* 多数采集站校验同域 Referer；用它自己的 origin 最稳 */
  headers.referer = target.origin + '/';

  let upstream;
  try {
    upstream = await fetch(target.href, { headers, redirect: 'follow' });
  } catch (e) {
    return end(res, 502, 'upstream failed: ' + e.message);
  }

  const ct = upstream.headers.get('content-type') || '';
  const isM3u8 = /mpegurl/i.test(ct) || /\.m3u8$/i.test(target.pathname);
  const base = {
    'access-control-allow-origin': '*',
    'access-control-expose-headers': 'content-length,content-range,accept-ranges,content-type'
  };

  if (isM3u8) {
    const text = await upstream.text();
    const body = text.replace(/^\uFEFF/, '').trimStart().startsWith('#EXTM3U')
      ? rewriteM3u8(text, target.href)
      : text;
    res.writeHead(upstream.status, {
      ...base,
      'content-type': 'application/vnd.apple.mpegurl; charset=utf-8',
      'cache-control': 'no-store'
    });
    return res.end(body);
  }

  const outHeaders = {
    ...base,
    'content-type': ct || 'application/octet-stream',
    'accept-ranges': upstream.headers.get('accept-ranges') || 'bytes',
    'cache-control': 'public, max-age=600'
  };

  /* 采集站普遍用 PHP 直出 JSON 却标 text/html，而 apiRequestCore 遇到
     非 application/json 会直接抛错。这里按内容嗅探纠正。
     媒体分片必须走流式，不能读全量。 */
  const looksMedia = /^(video|audio|image)\//i.test(ct) ||
    /\.(ts|m4s|mp4|m4a|aac|jpg|jpeg|png|webp|key)(\?|$)/i.test(target.pathname);

  if (!looksMedia) {
    const text = await upstream.text();
    const head = text.replace(/^\uFEFF/, '').trimStart().charAt(0);
    if (head === '{' || head === '[') {
      let isJson = false;
      try { JSON.parse(text); isJson = true; } catch (e) {}
      if (isJson) {
        res.writeHead(upstream.status, {
          ...base,
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store'
        });
        return res.end(text);
      }
    }
    res.writeHead(upstream.status, {
      ...base,
      'content-type': ct || 'text/plain; charset=utf-8',
      'cache-control': 'no-store'
    });
    return res.end(text);
  }

  const cl = upstream.headers.get('content-length');
  if (cl) outHeaders['content-length'] = cl;
  const cr = upstream.headers.get('content-range');
  if (cr) outHeaders['content-range'] = cr;

  res.writeHead(upstream.status, outHeaders);
  if (!upstream.body) return res.end();
  Readable.fromWeb(upstream.body).pipe(res);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'access-control-allow-origin': '*',
      'access-control-allow-headers': '*',
      'access-control-allow-methods': 'GET,HEAD,OPTIONS'
    });
    return res.end();
  }

  if (url.pathname === '/p') return void handleProxy(url.searchParams.get('u'), req, res);
  return serveStatic(url.pathname, res);
});

server.listen(PORT, '0.0.0.0', () => {
  const nets = os.networkInterfaces();
  const lan = [];
  for (const k of Object.keys(nets)) {
    for (const n of nets[k] || []) {
      if (n.family === 'IPv4' && !n.internal) lan.push(n.address);
    }
  }
  console.log('\n  LibreTV web dev server');
  console.log('  local   http://localhost:' + PORT);
  for (const ip of lan) console.log('  phone   http://' + ip + ':' + PORT + '   <- 手机用这个');
  console.log('  proxy   /p?u=<encoded>   静态目录 ' + ROOT + '\n');
});

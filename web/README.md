# 网页版（4.4.0-web）

不改任何业务 JS。整套适配只有两个入口：

| 文件 | 作用 |
|---|---|
| `public/js/web_shim.js` | 把 Tauri 的 `make_http_request` 用 fetch+代理实现；无 MSE 时给 hls.js 装原生替身 |
| `web/dev-server.mjs` | 本地静态托管 + `/p?u=` 代理（m3u8 重写、Range 透传、content-type 嗅探） |

注入点只有两行：
- `public/index.html` → `config.js` 之前
- `public/player.html` → `DPlayer.min.js` 之后

## 为什么零侵入

全项目 15 处都是这个写法：

```js
if (window.__TAURI_INTERNALS__ && window.__TAURI_INTERNALS__.invoke) return window.__TAURI_INTERNALS__.invoke;
```

只要注入一个假的 `invoke`，整站数据层就跑在浏览器 fetch 上了。`apiUtils.js` 的
`isLikelyTauriEnvironment()` 只认 `__TAURI__` / `__TAURI_IPC__` / `__TAURI_METADATA__`，
所以 `__TAURI__` 也必须一起设，否则 `executeApiRequest` 会退到裸 fetch 分支。

真 Tauri 容器里 `__TAURI_INTERNALS__.invoke` 已存在，shim 第一行就 return，对 App 零影响。

## 本地跑

```bash
node web/dev-server.mjs            # 8787
PORT=9000 node web/dev-server.mjs
```

手机同 Wi-Fi 打开启动日志里打印的 `http://<局域网IP>:8787`。

自检：

```bash
node web/smoke.mjs        # 静态页 / JSON 代理 / m3u8 重写 / 分片 206
node web/test-shim.mjs    # 无 MSE 与有 MSE 两条路径
```

## 上线到 Cloudflare Pages

一个项目、一个 `pages.dev` 域名，静态站和代理一起部署：

1. 注册 https://dash.cloudflare.com/sign-up （邮箱即可，不用绑卡）
2. 本地 `npm_config_cache=C:/Users/Administrator/AppData/Local/cc-cache/npm-cache npx wrangler login`
3. 部署：

```bash
npm_config_cache=C:/Users/Administrator/AppData/Local/cc-cache/npm-cache \
  npx wrangler pages deploy public --project-name libretv-web
```

- 静态目录：`public/`
- 代理函数：`public/functions/p.js`（自动变成 `/p?u=`）
- shim 用相对地址 `/p?u=`，**不用改任何配置**

部署后自检：

```bash
node web/smoke-cloud.mjs https://libretv-web.pages.dev
```

### 访问密码

默认 `lv2026`。两个 HTML 里的 `window.__ENV__.PASSWORD` 已写入它的 SHA-256：

```
d00555bde6590e0e8429225576d8a4f28a0474687d7ce5f1a84bd025e29acf0c
```

要改密码，先算新 hash 再替换两个 HTML 里的那一串（必须两处都改）：

```bash
node -e "console.log(require('crypto').createHash('sha256').update('你的新密码').digest('hex'))"
```

家人朋友拿到网址后需要过这一关；`localStorage` 记住 90 天。

### 为什么 pages.dev 会被限

Cloudflare 免费版对代理视频流有条款限制，个人/家人朋友少量使用风险低；
真要公开分享请换自建反代。

## 已知限制

- **iOS < 17.1 走原生 HLS**：`hlsConfig` 里的缓冲、ABR、超时参数全部失效；`#EXT-X-ENDLIST`
  修补和广告过滤（`LvHlsLoader` / `CustomHlsJsLoader`）也不生效，因为那两个 loader 挂在 MSE 通道上。
- **iPhone 全屏**：通用 Fullscreen API 至今不支持，`webkitEnterFullscreen()` 后 UI 归系统。
- **音量/亮度手势**：iOS 上 `video.volume` 只读，系统亮度也无法由网页设置。
- **视频流量必须过代理**：`m3u8` 走 XHR（安卓 hls.js 需要 CORS），分片被重写成同源地址。
  个人自用没问题，公开发布要考虑带宽与 Cloudflare 对视频代理的条款限制。
- `download_ui.js` / `version-check.js` 在网页版是死代码，`invoke` 会直接 reject，不影响主流程。

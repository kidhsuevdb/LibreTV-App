# LibreTV 网页版维护手册（web 分支）

> 本分支 = v4.4.0 基线 + 纯新增网页层，**不触碰 App（手机/电视）任何内容**。
> App 的 CI 只盯 main（build-apk.yml 手动触发、ci.yml 只跑 main/tag），推本分支零影响。

## 架构（为什么能做到跟 App 零冲突）

```
浏览器 → Cloudflare Pages
            └─ public/_worker.js（唯一入口）
                 ├─ /p?u=<encoded>  → 代理：CORS/UA/Referer/JSON嗅探/m3u8重写/Range
                 └─ 其余 → ASSETS 静态资源
                      └─ HTML 返回前注入：shim 引用 + 密码 hash（运行时）
```

- `public/` **与 App 仓库完全一致，零修改**。shim 引用和密码由 `web/worker.js`
  编译出的 `_worker.js` 在返回 HTML 时注入（`SHIM_TAG` / `PASSWORD_HASH` 常量）。
- `public/js/web_shim.js`：网页适配层（唯一业务耦合点见下）。
- 因此 App 每次更新（4.4.0→4.4.1→…）同步网页版只需：

```bash
git checkout web && git merge main        # 纯新增文件，零冲突
npm run ...                               # 无构建
npx wrangler pages deploy public --project-name libretv-web --branch main
```

- shim 的兼容性依赖两个契约：Tauri 的 `invoke('make_http_request')` 返回
  `{status, headers, body}`，以及 hls.js/DPlayer 的公开 API。App 大版本改动这两个契约时才需要适配 shim。

## 部署命令（已验证可复制粘贴）

```bash
cd <仓库目录>
env -u HTTP_PROXY -u HTTPS_PROXY -u http_proxy -u https_proxy -u ALL_PROXY -u all_proxy \
  NODE_OPTIONS="--require <仓库>/tunnel/ipv4first.cjs" \
  npm_config_cache=C:/Users/Administrator/AppData/Local/cc-cache/npm-cache \
  npx -y wrangler@latest pages deploy public --project-name libretv-web --branch main
```

关键点（少一个都失败）：
1. **必须清代理**：本机 HTTP_PROXY(127.0.0.1:62521) 到 api.cloudflare.com 不通
2. **必须 IPv4 preload**：Node/undici 走 IPv6 优先，Cloudflare API 的 AAAA 不可达
   （ipv4first.cjs 覆写 dns.lookup 强制 family=4；`dns.setDefaultResultOrder` 对 undici 无效）
3. **必须 --branch main**：否则部署成 Preview，正式域名 404 "Deployment Not Found"
4. **改 web/worker.js 后必须 `cp web/worker.js public/_worker.js`**：
   `wrangler pages deploy` 编译的是 `public/_worker.js`，wrangler.toml 的 main
   只对 `wrangler deploy`（Workers 架构）有效——这是踩过的最大坑
5. wrangler OAuth 凭据在本机 `~/AppData/Roaming/xdg.config/.wrangler/config/default.toml`，新窗口免登录
6. `.gitignore` 已排除 `.wrangler/`，**永不提交**（内含 OAuth token）

## 踩坑清单（按时间序，已全部修复）

| # | 现象 | 根因 | 修法 |
|---|------|------|------|
| 1 | iPhone 播放必黑屏 | `new Hls()` 无 isSupported 检测，iOS<17.1 无 MSE | web_shim 原生 HLS 替身；`class LvHlsLoader extends Hls.DefaultConfig.loader`（handler:542）解析期求值，**不能整体替换 window.Hls**，只换构造行为+静态属性透传 |
| 2 | 搜索全失败 | 采集 API 无 CORS（ACAO null），必须走代理 | Tauri 契约注入：全项目 15 处直读 `__TAURI_INTERNALS__.invoke`，注入假 invoke 即通；`isLikelyTauriEnvironment()` 只认 `__TAURI__`，两者都要设 |
| 3 | JSON 解析失败 | 采集站 PHP 直出 JSON 却标 text/html | 代理端按首字符嗅探纠正 content-type |
| 4 | 部分源卡 8s | AAAA 记录不可达，Node IPv6 优先 | dns 强制 IPv4 |
| 5 | 片库卡 100s | 豆瓣 403 后 douban_api.js 重试 6 次×指数退避 | 豆瓣风控是间歇的，等恢复；网页版未额外加防 |
| 6 | 海报黑（豆瓣段） | 豆瓣图床防盗链：no-referer 418、外域 Referer 403、**豆瓣 Referer 才 200**；filter_v3.js:655 的 img 写死 no-referrer 且不走 cover.js | **数据层改写**：豆瓣 API JSON 返回业务代码前，cover 的 doubanio.com URL 直接替换为代理地址（见下"改写三坑"） |
| 7 | 海报黑（采集段） | 图床直连全 200 但经 Cloudflare 被拒 | 采集图床保持直连（<img> 不受 CORS 限制），只有豆瓣图走代理 |
| 8 | 部分片 404 | m3u8 里已是 /p?u= 的 URI 被再包一层（maowushi 实测） | proxify 幂等：`/^\/p?u=/` 或含 `/p?u=` 直接返回 |
| 9 | 体检全红 | Cloudflare 出口被国内源限流/拒绝，属真实云端限制 | 不改逻辑（避免与 App 分叉），shim 给体检弹窗注入黄色说明 |

### 豆瓣封面改写三坑（rewriteDoubanCovers）

1. 豆瓣 JSON 斜杠转义是**混合形式**：`https://img2.doubanio.com\/view\/...`（前半普通后半转义）→ 不能按域名前缀匹配，改为匹配所有 https URL、回调里只改豆瓣的
2. `\/` 是两个字符，`\`→`/` 会产生双斜杠 → 必须 `\/` 整体替换（`split('\\/').join('/')`）
3. 正则转义地狱 → 用字符串操作替代

### 缓存与限流

- 搜索全失败但播放正常 = Cloudflare 出口被采集站**间歇性限流**（同 IP 32 源并发触发风控）；
  播放是浏览器直连（https 媒体一律直连，源站带 ACAO:*）不走代理
- 缓解：响应带 Cache-Control（JSON 300s / 图片 3600s）+ `cf.cacheEverything`；m3u8 不缓存
- 无法根除，属集中出口架构的固有代价

## 未完成 / 待验证

- [ ] iOS 真机端到端未验证（MMS 路线 iOS 17.1+、原生替身 <17.1）
- [ ] 夸克浏览器（UA 伪装 Chrome 但 MSE=none）真机未验证
- [ ] 搜索间歇限流只有缓存缓解，没有根治
- [ ] 体检结果仅代表云端视角，不代表手机直连
- [ ] 密码 lv2026 为弱密码且 hash 随公开仓库暴露（用户知情选择保留）；换密码：改
      `web/worker.js` 的 `PASSWORD_HASH`（`node -e "console.log(require('crypto').createHash('sha256').update('新密码').digest('hex'))"`）后重新部署

## 本地自检

```bash
node web/smoke.mjs          # 本地代理 4 项
node web/test-shim.mjs      # 有/无 MSE 双路径沙箱
node web/smoke-cloud.mjs https://libretv-web-6xj.pages.dev   # 云端 5 项
```

诊断：URL 加 `?lvdebug=1` 显示右下角日志面板（默认隐藏）。

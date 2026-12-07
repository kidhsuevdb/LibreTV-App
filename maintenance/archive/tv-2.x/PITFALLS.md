# 踩坑记录（电视线）

> 每条：现象 → 原因 → 解法。**动手前先扫一遍。**

## 1. `INSTALL_FAILED_NO_MATCHING_ABIS`
电视 `ro.product.cpu.abilist` = `armeabi-v7a,armeabi`，而手机线产物是 arm64。
构建必须 `--target armv7`（workflow 默认已改）。

## 2. 样式全失效：logo 变巨大、底部导航发白
电视 WebView 是 **Chromium 74**：
- 不支持 `:where()` → Tailwind preflight 的按钮重置整条被丢弃，按钮露出系统默认 `#EFEFEF` 底色
- 不支持 `inset` 简写（Chrome 87+）→ `inset-0` 失效，固定层退化成内容宽度

解法：`public/css/tv-compat.css` 用长写法补回（`button{background:transparent}`、`.inset-0{top/right/bottom/left}`）。

## 3. 搜索/详情/豆瓣/筛选整条链不工作
5 个文件用了 `?.`/`??`：`apiSearchHandlers.js`、`apiDetailHandlers.js`、`search_logic.js`、`douban_logic.js`、`douban_filters.js`。
Chromium 74 解析失败 → 整个文件不执行 → `initDouban` 未定义、搜索结果渲染缺失。

验证方法：在电视 WebView 里 `new Function(源码)` 逐个试。
解法：Babel（`targets: chrome 74`）降级 `public/js` 全部文件后再提交。

## 4. 搜索按钮选不中
输入框聚焦后网页一直处于编辑态，方向键被输入框吃掉（光标/选区在动）。
解法（进行中）：自绘键盘 + 输入态由网页显式上报原生；不再依赖 `isAcceptingText()`。

## 5. 全屏后没有控制条、返回直接回首页
自己加的“开播自动进影院全屏”把页面控制条（含换源）盖住；OK 又被拦成播放暂停；没有返回栈。
解法（2.0.2 已做）：去掉自动全屏；视频框做成可聚焦元素，OK 进全屏；全屏内 OK 先呼出控制条；BACK 先退全屏回播放页。

## 6. 底部导航和内容重叠
导航是 `position:fixed` 的 72px 条，最后一行卡片被压住，方向键也在两者间乱跳。
解法（2.0.2 已做）：底栏改左侧 112px 竖排导航，不再覆盖内容；内容区 `padding-left:112px`，← 进导航、→ 回内容。

## 7. 豆瓣“接口 200 但页面空”
Tauri 命令 `make_http_request` 调豆瓣是通的（200），空是因为 `douban_logic.js` 没执行（见第 3 条），不是网络。

## 8. 点「捐赠」跳进 UNICEF 官网，退不出来
播放页页脚的 `target="_blank"` 外链在 Tauri WebView 里没有新窗口可开，直接在当前页打开，LibreTV 被顶掉。
外链页上没有 `tv_nav.js`，原生注入 `__tvKey` 返回空；而 `dispatchKeyEvent` 在 TV 模式永远 `return true`，
方向键全被吞、BACK 只走「连按 3 次退出」的兜底 —— 用户以为中了广告，两下就被踢回桌面。

解法（2.0.2 已做）：
- 删掉所有外链（`unicef.org` 8 处），JS 层再拦一层（capture click + 覆盖 `window.open`）
- 原生 BACK：网页没接管时先 `webView.canGoBack() → goBack()`
- 当前 URL 不是本站（非 `tauri.localhost` / `file://`）时，方向键交还 WebView
- 长按返回 2 秒直接退出，连续 BACK 兜底 5 次

## 9. 播放页 TV 按键全不生效
`player_vars.js` 用 `let dp = null` 声明 DPlayer 实例。`let` 是全局词法绑定，**不是 `window` 属性**，
所以 `playerDp()` 里 `window.dp` 永远 `undefined` → 进全屏/快进/控制条全部静默失效。
解法：直接读 `dp`（`typeof dp !== 'undefined' && dp`），`window.dp` 只作兜底。

## 10. 全屏按返回退不出来
`DPlayer.fullScreen.cancel()` 不带参数时默认退的是**浏览器全屏**，而 TV 用的是 web 全屏（`dplayer-fulled`）。
解法：`cancel('web')`，并在 400ms 后兜底移除 `dplayer-fulled` / `dplayer-web-fullscreen-fix`。

## 11. 一张海报要按三四次方向键才能过
豆瓣/筛选的海报卡在 DOM 里是「海报 div + 标题 button」两个独立可点节点，焦点层按“任意可点元素”收集，
于是同一张卡占了两个焦点位；标题按钮的焦点框又被卡片 `overflow:hidden` 裁掉，看起来像“选中了一条横线”。
解法（2.0.9）：`tv_nav.js` 的 `collect()` 按“卡容器”归并（同宽、更高、图片数 1~2），一张卡一个焦点位；
OK 时点 `__tvAction` 记录的原始节点。

## 12. 自绘键盘打不了中文
自绘键盘只发送 26 个字母 + 数字，而采集站搜索必须用中文片名，等于不可用。
解法（2.0.9）：停用自绘键盘，输入框不再 `readOnly`，OK 返回 `ime` 交给原生 `showIme()` 拉起系统输入法。

## 13. 升级后还是慢：老 localStorage 里还选着一堆自定义源
源列表精简只影响 `API_SITES`；用户之前的 `selectedAPIs` 仍可能是一堆 `custom_*`。
解法（2.0.7）：`app_globals.js` 加一次性迁移，`tvSourceMigrated` 标记，首次启动重置为 5 个内置源；
自定义源定义保留，可在设置里重勾。

## 14. 卡片焦点框缺一条边
`outline` 画在元素背景之上、**子元素之下**；海报图铺满整卡时会把上/右/下边盖住，只剩左边可见。
解法（2.0.9）：卡片焦点框改用 `::after` 绝对定位覆盖层 + `border`，并给卡片补 `position:relative`。

## 9. 播放一直转圈（2.1 修）
现象：点播放后无限转圈，既不出错也不退出。
原因：`player_dplayer_handler.js` 对 `data.fatal` 的 `NETWORK_ERROR` 无脑 `hls.startLoad()`——404/502 是永久错误，重启 → 再失败 → 再重启，`showError` 永远走不到。
解法：按 `data.response.code` 分型；4xx/5xx 直接判死；网络错误退避 3 次；加 12s 首帧看门狗；判死交给 `__lvPlayFail` 自动换源。

## 10. 换源面板遥控器进不去
现象：抽屉打开后只有“关闭”能聚焦，↑↓ 没反应。
原因：行是 `<div>`，点击用 `row.onclick = fn` 赋值——这是 JS 属性，**不生成 HTML 的 `onclick` 属性**；`tv_nav.collect()` 只认 `[onclick]` / `tabindex` / `role=button`。
解法：行改成 `<button type="button">`。

## 11. BACK 关掉抽屉后整页变暗
原因：`closeTopModal()` 只删 `.lv-src-panel`，留下 `.lv-src-mask`；`window.lvCloseDrawer` 从未定义。
解法：按 `.lv-src-mask` 祖先整层删除，并调用面板自己的 close；`playerKey('BACK')` 先关抽屉再退出播放页。

## 12. `dp.play()` 没有返回值
现象：`Uncaught TypeError: Cannot read properties of undefined (reading 'catch')`，loadedmetadata 后续逻辑（进度恢复、历史保存）全被跳过。
解法：`const p = dp.play(); if (p && p.catch) p.catch(...)`，并包 try/catch。

## 13. jsdelivr 对私有仓库永远 404
现象：首页 `daily.json` 每次先等 2.8s 再换镜像。
解法：三镜像并行竞速，谁先返回合法 JSON 用谁；不要顺序重试。

## 14. 采集站只给第一组线路不够用
现象：线路1 死链、线路2 可用，但详情页永远用 `$$$[0]`。
解法：解析全部组，按 m3u8 集数选；换源面板也按“源 × 线路”给候选。

## 15. 今日新片时间不变
- 现象：首页「今日新片」一直显示旧日期，如 `12-05 04:02`。
- 原因有两层：① 手机版 `daily.mjs` 因 `sources.json` 改成裸域名而抓不到数据，生成了 `count:0`；② App 拉到空数组时保留旧缓存，不覆盖、不提示。
- 解法：手机版修 `daily.mjs`（补 API 路径、少于 3 条不写、+08 时间）；电视端 `remote_bundle.js` 在空/失败时显示「更新失败 · 数据 日期」。数据在手机仓库，电视只读。

## 16. `el.click()` 不会向下冒泡
现象：首页/筛选的整卡焦点正常，按 OK 毫无反应（连 loading 都不出）。
原因：卡片 onclick 在内层海报/标题，焦点归并到外层 `div.card-hover` 后点外层，事件不会“向下”触发。
解法：归并时记录“带动作的节点”，OK 优先点它；节点被重渲染掉时用 `actionOf()` 现场找。

## 17. 每日数据的三层缓存
现象：每天都停在旧日期。
原因：① Actions cron 一天只跑一次且可能失败；② jsdelivr 对 `@main` 缓存最长 12h，加 `?t=` 也不保证绕开；③ 客户端拿“本地日期”当缓存键，当天拉到过一次旧数据就再也不请求。
解法：每次打开都拉；按数据自身 `date`/`updated` 判新鲜；镜像“谁新用谁”；远端不可用时用各源 `h=24` 现算。

## 18. 采集站改分享页后“源全挂了”
现象：非凡/量子/红牛/火狐的 `vod_play_url` 是 `/share/<id>`、`/play/<id>`，探针拿到 HTML 判死，最后只剩 360 能播。
解法：解析网页里的 `const url=` / `var main=` / 裸 m3u8 链接（带 `sign`），相对路径按页面 origin 补全，缓存 5 分钟；`/play/<id>` 可兜底加 `/index.m3u8`。

## 19. 媒体列表重复 `#EXT-X-ENDLIST`
现象：源探测显示可播（首片 206），进播放器 10 秒后提示换源；控制台 `levelParsingError 200`。
原因：采集站播放列表尾部贴「签名行 + 重复最后两集 + 第二个 ENDLIST」，hls.js 1.6 直接拒绝整条列表。
解法：自定义 loader 在 manifest/level 成功回调里截到第一个 `ENDLIST`；探针只测首片发现不了这类问题。

# LibreTV TV 线 · 台账（镜像）

> 本目录随代码提交，是 `~/.dsh/apk-build/projects/libretv-tv/` 的公开镜像。
> 手机版（LibreTV-App / 1.0.33）已冻结，不再演进；电视线是独立产品。

| 项 | 值 |
| --- | --- |
| 应用名 | LibreTV 电视版（桌面显示 LibreTV TV） |
| 包名 | `com.libretv.tv`（与手机版 `com.libretv.app` 不冲突，可共存） |
| 版本线 | `2.1.<run_number>`（2.1 起：自动选源 + 失败换源） |
| 目标设备 | 创维 65A3：Android 10 / SDK 29 / **armv7 32 位** / WebView Chromium 74 / 1920×1080@240dpi |
| 构建 | GitHub Actions `build-apk.yml`，默认 `target=armv7`，产物 `LibreTV-TV-<ver>.apk` |
| 技术路线 | Tauri 2 + 系统 WebView + 注入式 TV 焦点层（`public/js/tv_nav.js`） |

## 目录

- `CHANGELOG.md` 版本变更
- `PITFALLS.md` 踩坑记录（**动这个项目前先看**）
- `ARCHITECTURE.md` 电视层架构与交互约定

## 关键约定

1. 电视端**不做首字母输入**（采集站只认中文关键词，首字母需要本地词库，暂缓）。
2. 遥控器是唯一输入：方向键 = 焦点，OK = 确认，BACK = 逐级回退。
   输入框按 OK 走**系统输入法**（酷开 T9 全拼），不再用自绘键盘。
3. 左侧竖排导航固定 112px（仅电视模式），内容区 `padding-left:112px`；← 进导航、→ 回内容。
4. 播放器不做“自动进全屏”，全屏由用户按 OK 触发，返回先退全屏。
5. 电视端**不打开任何外部网页**：外链删除 + JS 拦截 + 原生 `canGoBack()` 回退。
6. 播放**先起播、后测速**：不为了“选最优源”让用户等；后台探针建立备用队列，失败 12 秒内必须换源或给出口。
7. 换源面板的每一行必须是原生 `<button>`，否则遥控器焦点进不去。

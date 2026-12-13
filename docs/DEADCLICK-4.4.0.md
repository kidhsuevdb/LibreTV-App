# 死点击清单 · LibreTV 4.4.0

审计对象：`public/index.html`、`public/player.html`、`public/js/*.js`、`platform/tv/*.js`
判定三层：L1 有没有监听器 → L2 事件能不能到达 → L3 handler 执行后是否因条件恒假直接 return。

## 一、已修

### 1. 首页「新片」右上角「刷新」`#lvHomeRefresh`（A1）

- **L1**：有绑定，`feed_home.js` mount 时 `addEventListener('click', LF.reload(true))`。
- **L2**：无遮挡。但电视上 `tabindex="-1"`，`tv_nav.js` 的焦点收集器跳过 `tabIndex < 0`，遥控器永远选不中。
- **L3**：手机端 `boot()` 先挂缓存再 `if (LF.fetching) return`；启动 fetch 最长 7s，这期间点击完全无操作。失败且已有缓存时 catch 什么都不做，无 spinner、无 toast、时间戳不变。
- **修复**：`tabindex="0"` + `aria-label`；`fetching` 时点击排队，本轮结束再拉；成功「已更新」、失败「重试 + 先显示上次片单」；失败时 meta 改「更新失败 · 显示上次片单」。

### 2. 设置页「全屏方向」三个按钮 `.fsdir-btn`（A2）

- **L1**：**双端都没有任何监听器**。HTML 从 4.0 起就在，JS 只写了样式，没有任何 `data-fsdir` 的绑定代码。
- **L2/L3**：不适用。
- **修复**：`settings_page.js` 新增 `bindFsDir()`，读写 `lv-fs-dir`，选中态 + toast；手机/电视同一份实现。

### 3. 电视「起播超时收紧」开关（A2，非点击但同类）

- `platform/tv/player_dplayer_handler.js` 把 `manifestLoadingTimeOut: 8000` / `fragLoadingTimeOut: 12000` 写死，设置页开关在电视上不生效。
- **修复**：改为读 `timeout` flag，关掉回 20s。

## 二、未修（有原因）

| 元素 | 现象 | 为什么不改 |
|---|---|---|
| 关于卡「展开见『高级诊断』」 | 是 `<span>`，看起来像链接 | 纯文案，无点击态；`settingsIA` 打开后整行消失。保留作为旧布局引导 |
| 详情弹层「内嵌网页」按钮（网页源） | 电视上部分站点无法内嵌 | 平台能力问题，不是死点击；已有"打开站点"降级出口 |
| 播放器「全屏」图标 | Android WebView 的 `requestFullscreen` 在 Tauri 未实现（tauri#12063） | 已用 CSS 伪全屏绕开，功能可用；4.5 再评估 |

## 三、排查统计

- 静态可点元素：29 个（button / `[onclick]` / `[data-action]` / `role=button` / `.card` / `.tab`）。
- 动态生成按钮：14 个文件，约 70 个。
- 结果：**完全无监听 2 处**（刷新为"有监听但三层都漏"，全屏方向为"完全无监听"）；其余均能到达 handler 且有反馈。
- 新增 `deadclick.js` 后，未来同类问题会在「运行状态 → 展开 → 新增项」里以 `Top 5：按钮 ×N` 的形式出现，不需要再靠人肉审计。

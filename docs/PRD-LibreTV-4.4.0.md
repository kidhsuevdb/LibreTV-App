# LibreTV 4.4.0 · PRD + Spec + 优化执行建议

- 产品：LibreTV（Tauri v2 + 原生 JS 影视聚合播放器）
- 端：手机 `com.libretv.app`（arm64）/ 电视 `com.libretv.tv`（armv7，WebView Chromium 74）
- 基线：4.3.3（v4.3.3 双包已发，main CI #139 成功）
- 本版：4.4.0（versionCode 4004000）
- 性质：契约修复 + 体检补全 + 诊断增强 + 设置页重构
- 证据等级：状态机夹具验证 + 单源真实网络抽样；未做真机端到端验证

---

## 0. 执行摘要

4.4.0 不是"加功能"，而是把三处**契约断裂**补上：

1. **界面承诺与结果之间没有对账** —— 按钮看起来能点，点了没反应也没人知道。A 组修掉已知死点击，C1 建立"承诺-结果账本"，让新增死点击自动暴露。
2. **源状态没有所有权** —— 体检用覆盖式写法改 `selectedAPIs`，会吞掉用户手动选择。B 组引入四态（manual_on / manual_off / auto / legacy），体检只动 `auto`。
3. **诊断只有结果、没有过程与负结果** —— 只能看到"慢"，看不到慢在哪一段，也看不到"搜不到是源挂了还是真没有"。C 组补漏斗、空态归因、flag 快照、7 天成功率。

D 组把重复的"运行状态"合并，但因为整体重排风险高，`settingsIA` **默认关**，先跑一版观察。

---

## 1. 现状审计（4.3.3 实测）

| 项 | 现状 | 问题 |
|---|---|---|
| 版本 | `package.json` 4.3.3；`public/VERSION.txt` 4.0.2（无人读）；`update.json` 由 CI 生成 | 版本事实源唯一，但存在历史遗留文件 |
| 源 | 采集源 32（`API_SITES` 29 + `EXTRA` 3）；网页源 SEED 3 | 规格里的「4 个网页源」是设备 localStorage 残留，新装只有 3 |
| 体检 | 2 段：采集源深测（并发 6，9s 超时）→ 网页源串行探活 | 第 2 段无进度；无第 3 段；结果覆盖式写回 |
| 源状态 | 只有 `selectedAPIs` 数组 + `lvSrcKnownV1` | 无 manual/auto 标记；撤销只回滚 sel/known，1 小时 |
| 诊断 | 首卡/起播/成功率/详情（卡顿塞在"详情"的 sub） | 与规格的"卡顿"不一致；`—` 占位；发版清零 |
| 设置页 | 「关于」卡内一行运行状态 + 独立「高级诊断」卡 | 同一句指标最多同屏 3 次，两套时间基准 |
| 平台覆盖 | `platform/tv` 仅 2 个文件，且 copy 在 Babel 之后 | TV 覆盖文件不过 Chrome74 转译/检查 |
| flag | `lvFlags` + 8 项，`!== false` 默认开 | 无统一 getter；6 处各自 JSON.parse |

---

## 2. 第一性原理与因果链

### 2.1 死点击 = 缺少"承诺-结果"对账

界面用视觉 affordance（按钮、卡片、指针）给出"可点"的承诺；系统没有记录"这次点击有没有兑现"。没有账本，就没有人会发现违约。
→ 修 A1 是还债；建 C1 才是止损。C1 的 800ms/2s 分级是为了让账本可读：`suspect` 是"慢"，`dead` 是"死"，修法不同。

### 2.2 自动处置覆盖用户意图 = 状态没有 provenance

`selectedAPIs` 只是一个数组，不记录"谁写的、为什么"。任何自动写回都在猜。
→ 三态不是加布尔，是把"所有权"显式化。`legacy` 是对历史数据的诚实：分不清就不猜，让用户确认一次。

### 2.3 诊断无法指导下一版 = 缺过程指标与负结果

首卡/起播/成功率/卡顿都是"结果"。用户点卡到出画面中间的 3 段、搜不到的 4 种原因，都不在指标里。
→ 漏斗回答"卡在哪一段"，emptyReason 回答"是源挂了还是真没有"，死点击回答"哪个按钮是假的"。

### 2.4 TV 死控件 = 覆盖边界与 UI 契约脱节

`platform/tv` 只覆盖 2 个文件，UI 却按"全平台都有"渲染。`fsDir` 的按钮在 HTML 里存在，实现只写在 `public/js/player_extras.js`，而 TV 用覆盖文件替换了它。
→ 规则：平台覆盖必须覆盖"UI 契约"本身；新增控件要么双端实现，要么在平台层隐藏。

### 2.5 指标口径 = 产品承诺的一部分

"近 7 天成功率"如果按版本过滤，发版就清零——指标名承诺了时间窗口，实现却按版本切。口径不一致比没有指标更糟。
→ 所有"近 N 天"必须用时间窗口，版本只作为分组维度。

---

## 3. 目标 / 非目标

### 目标
- 修掉已知死点击，并建立自动发现机制。
- 体检一次跑完三段，按三态处置，可中断/可重入/可撤销/可回看。
- 诊断六项只在展开区出现，能回答"下一版改什么"。
- 设置页不再重复展示同一份数据（flag 控制）。
- 双端同源，Chrome74 兼容，不改播放器内核。

### 非目标
- 不做服务端上报、账号、埋点平台。
- 不自动优化、不自动改配置（体检按三态除外）。
- 不加弹窗；升级后最多一条可关闭提示条。
- 不为了让指标更全而加指标。
- 不换 DPlayer / hls.js，不上 TS，不引依赖。

---

## 4. 用户与场景

| 用户 | 场景 | 4.4.0 的回应 |
|---|---|---|
| 老用户（升级前就在用） | 源被旧体检悄悄关过，自己不知道 | 首次体检列具体失败源，默认不动，可勾选停用；4.4.1 补"恢复已停用源" |
| 手动调过源的人 | 体检又把我开的源关了 | `manual_on` 永不自动关，只标"体检失败·可疑" |
| 电视用户 | 遥控器选不到刷新；全屏方向点了没反应 | tabindex 修复 + 焦点可达；fsDir 双端绑定 |
| 想反馈问题的用户 | 起播 5.8s，不知道是 4G 还是晚高峰 | 环境指纹上屏；导出带人类可读摘要 |
| 开发者（你） | 下一版改什么 | 死点击 Top5 / 漏斗 / 空态归因 / 7 天成功率 / 建议动作 |

---

## 5. 功能规格

### A. 死点击

**A1 首页刷新**
- 电视：`tabindex="0"`，可被焦点层选中，OK 触发。
- 手机：`fetching` 时点击 → `pending=true`，按钮显示「刷新中…」；本轮结束自动再拉一次。
- 成功：按钮「已更新」1.8s 后回「刷新」；meta 用新数据时间。
- 失败：按钮「重试」，toast「刷新失败：网络不通，先显示上次的片单」，meta「更新失败 · 显示上次片单」；无缓存时才显示错误页。

**A2 全站排查**
- 三层判定：L1 绑定 / L2 到达 / L3 分支。
- 修复：`#lvHomeRefresh`、`.fsdir-btn`、TV 超时开关。
- 保留计数通道（C1），不再依赖人肉审计。

### B. 体检三段

**B1 第 1 段 · 采集源**
- 遍历 `LVSourcePool.allIds()`（运行时数量，当前 32）。
- `deepTest`：搜索 → m3u8 → 首分片；并发 6，单请求 9s。
- 进度：「第 N/总数 · 源名」+ 进度条 + 逐条日志。
- 处置：只对 `auto` 的源启用/停用；`manual_*` 只给建议；`legacy` 不动。
- 结束：「启用 N / 停用 M / 不变 K」。

**B2 第 2 段 · 网页源**
- 遍历 `LVWebSites.enabled()`（运行时数量，当前 3），`webApi[]` 参与，`webCustom[]` 不参与。
- 结果三分类：可搜 / 不可达 / 需登录。
- 处置同三态。

**B3 第 3 段 · 关联诊断**
- 刷新体检卡、源台账、四指标；写入 `lvHealthRunV1`。
- 下次打开显示「上次体检 12-14 07:30 · 启用… · 网页源…」。

**B4 三态与迁移**
- `manual_on`：体检失败 → 「体检失败·可疑（保留你的选择）」。
- `manual_off`：体检通过 → 「体检通过，可手动开启」。
- `auto`：自由开关。
- `legacy`：升级前既有的源；首次体检弹确认，**列出具体源名 + 原因**，默认不勾；勾选=停用；确认后转 `auto`；可一键恢复。
- **legacy 只影响体检，不影响搜索**：升级后不进设置页，源照常参与搜索。

**B5 触发与代价**
- 不自动跑；点「体检」才跑。
- 按钮旁文案：「本次将探测 N 个采集源 + M 个网页源，约消耗 30–60MB」。
- 网络类型拿不到（WebView 只有 `effectiveType`），不做 WiFi 自动判定；4.5 再评估原生命令。

### C. 诊断

**C1 死点击**
- 800ms 无变化 → `suspect`（记录，不进 Top5）。
- 2s 仍无变化 → `dead`（进 Top5）。
- 响应信号：DOM/类名/文本变化、history/location、滚动。
- 白名单：输入框、媒体、播放器容器、`[data-no-deadclick]`。
- 聚合：按 `sel`；展示「死点击 Top 5：刷新 ×7 · 片库筛选 ×3」。

**C2 漏斗**
- `card_click → detail_ready → play_attempt → playing`，同一 sid。
- 缺任何一段不落库；展示「点卡 120ms → 详情 340ms → 起播 2.1s（n=9）」；无完整链显示 `n=0`。

**C3 flag 快照**
- 每条样本带 `flags:{stream,emptyState,bootV2,page2,…}` 0/1。
- 展示「当前配置：流式 开 · 空态 开 · 单文档 开 · 补页 开 · 设置合并 关」。

**C4 空态归因**
- 四因计数：源不可达 / 源里没有 / 被过滤 / 无可用源。
- 展示「搜不到的原因：源不可达 12 · 源里没有 5 · 被过滤 2 · 无可用源 1」。

**C5 源台账**
- 每行：近 7 天成功率（成/总）、状态（稳定/偶发失败/持续失败/已恢复）、P50。
- 只记录，不自动改状态。

**C6 建议动作**
- 延迟 >2s 且成功率 <60% → 「建议停用 X（延迟 1.4s，成功率 42%）」。
- 起播慢但成功率正常 → 「起播偏慢但成功率正常，多为带宽，建议先不换源」。
- 死点击 Top1 → 「「刷新」按钮无响应，已记录，将在下版修复」。
- 无异常 → 「暂无可执行建议」。
- **只建议，不执行**。

**C7 环境指纹**
- 「样本环境：4G · 晚高峰 · 下行 9.9Mbps」。
- 时段：19–23 晚高峰，0–6 凌晨，7–9 早高峰，其余平峰。

**C8 导出**
- 人类可读摘要 + 空行 + 原始 JSON；复制同样带摘要。

**口径修正**
- `summary()` 改为近 7 天滚动窗口；版本只作分组，不再清零。

### D. 设置页

- **D1** `settingsIA=on`：关于卡只留版本/更新/重置；诊断卡改名「运行状态」，一行摘要 + 展开按钮；新增「运行状态」小标题；删除重复行。
- **D2** 缺样本：卡片显示「暂无样本」+ 原因（如「需要至少 3 次起播（n=1）」）；不再用「—」。
- **D3** 展开区顶部：四指标一句话解释。
- **D4** 「重置所有数据」保留在关于卡单独一行，不放进运行状态。
- **D5** 展开顺序：四指标 → 体检卡 → 源台账 → 新增项。
- **默认关**：`settingsIA` 关闭时保持 4.3.3 布局（旧路径保活），但四个新功能的入口仍在旧位置可用。

---

## 6. 数据模型（localStorage）

| Key | 内容 | 写入方 | 清理 |
|---|---|---|---|
| `lvFlags` | `{stream:1, …, settingsIA:0}` | flags.js | 重置 |
| `lvPerfV1` | 环形事件 600 条 / ≤256KB，每条带 `ver/sid/did/bucket/flags` | perf_probe.js | 清空 |
| `lvPerfDays` | 30 天日汇总 | perf_probe.js | 清空 |
| `lvDeadV1` | `{items:{sel:{sel,el,page,suspect,dead,last}}}` ≤80 | deadclick.js | 清空 |
| `lvFunnelV1` | `{list:[{sid,c2d,d2p,p2s,total,at}]}` ≤50 | funnel.js | 清空 |
| `lvFunnelCur` | 进行中的链（session） | funnel.js | 完成/过期 |
| `lvSrcHealthV1` | 每源 `days:{日期:{ok,fail}}`、`ms[]`、`streak` | src_health.js | 清空 |
| `lvSrcStateV1` | `{map:{id:manual_on/manual_off/auto/legacy}, legacy:0/1}` | src_state.js | 重置 |
| `lvHealthRunV1` | `{at, text, stage1, stage2}` | health3.js | 重置 |
| `lvCheckUndoV2` | 体检前快照（sel/web/map），一键恢复 | health3.js | 恢复后删 |

---

## 7. Flag 矩阵

| flag | 默认 | 管什么 | 关掉后 |
|---|---|---|---|
| stream | 开 | 流式搜索 | 等全部源结算再画 |
| emptyState | 开 | 空态四态说明 | 旧一句话 |
| bootV2 | 开 | 单文档起播 | 旧测速页 |
| page2 | 开 | 条件补页 | 只取第 1 页 |
| split | 开 | 同名拆分/折叠 | 旧合并 |
| timeout | 开 | 8s/12s 超时 | 20s |
| perf | 开 | 性能埋点 | 不记录 |
| tvCinema | 开 | 电视起播进影院 | 带顶栏播放页 |
| health3 | 开 | 三段式体检 | 旧"只测采集源" |
| srcState | 开 | 三态保护 | 旧覆盖式 |
| deadclick | 开 | 死点击计数 | 不记录 |
| funnel | 开 | 操作链 | 不记录 |
| settingsIA | **关** | 设置页合并 | 4.3.3 双卡布局 |

正交性：`settingsIA` 只管布局，不影响其余 12 个 flag 的功能可用性。

---

## 8. 质量与证据

- 静态闸门：`node --check` 全量 → `ci/boundary.mjs` → `prepare/guard phone` → `prepare/guard tv`（Babel Chrome74，66 文件）→ `git checkout -- public/`。
- 单测：新增 4 个模块 49 条断言全绿；集成冒烟 13 条全绿；既有 14 个测试里 11 个绿，3 个历史红灯保持原样并记录。
- 证据：
  - `docs/evidence/health3-fixture.log`：三段状态机夹具实跑（6 源 4 通 2 断，3 网页源三分类）。
  - `docs/evidence/light-probe.json`：32 源真实网络轻量探测（每源 1 次列表请求）。
  - `docs/evidence/samples.json`：deadclick / funnel / flags / emptyReason 各一条，由 jsdom 跑真实代码路径生成。
- 证据等级声明：**逻辑正确**，不是真机行为。CHANGELOG 与交付说明不得写"端到端已验证"。

---

## 9. 发布与回滚

- 版本：`package.json` 4.4.0（唯一事实源）→ CI 写 `tauri.conf.json` / `Cargo.toml` / `update.json`。
- 分支：`feat/4.4.0` → 快进 `main` → tag `v4.4.0` → `workflow_dispatch`（rc=false）。
- 双包同一 run：矩阵 phone/tv 共享 `package.json`；`publish.needs:[apk]`；`update.json` 生成时硬校验双包齐全。
- 签名沿用 `ANDROID_KEYSTORE_B64` / `ANDROID_KEYSTORE_PASSWORD`（alias `livetv`），覆盖安装。
- 回滚：任一行为开关可在「设置 → 实验特性」关掉；`settingsIA` 默认关本身就是回滚位。整包回滚发 4.4.1 或重发 4.3.3（versionCode 4003003，需允许降级安装）。

---

## 10. 风险登记

| 风险 | 影响 | 缓解 |
|---|---|---|
| TV 覆盖文件不过 Babel/Chrome74 检查 | 电视白屏 | 覆盖文件只用 ES5 语法；本次改动为三元表达式；4.4.1 把覆盖文件纳入检查 |
| 首次体检确认被误点"完成" | 误停用源 | 默认全不勾；一键恢复；文案写明"不勾＝保持现状" |
| 32 源深测耗流量/时间 | 用户流量 | 明示 30–60MB；不自动跑；可取消 |
| `settingsIA` 重排回归 | 设置页不可用 | 默认关；旧路径保活一版 |
| 7 天窗口口径变化 | 与旧数据不可比 | CHANGELOG 说明；保留原始环形，可重算 |
| 死点击误报（动画/toast） | Top5 污染 | 800/2000 分级 + 三信号 + 白名单 |

---

## 11. 4.4.1+ 建议（按优先级）

1. **P0 · 清历史欠账**：首次进设置页列出「当前已停用的 N 个源」，让用户勾选恢复；不判断来源、不自动开。
2. **P0 · 把测试接进 CI**：当前 `ci.yml` 不跑 `tools/`，3 个红灯长期存在。先修 3 个红灯（先判断是测试过期还是代码回归），再在 `build-apk.yml` 前加 `node tools/*.test.mjs`。
3. **P1 · TV 覆盖文件纳入闸门**：`prepare.mjs` 把 copy 移到 Babel 之前，或对 `platform/tv` 单独跑 Chrome74 语法检查。
4. **P1 · 原生网络类型**：加一个只读命令返回 `ConnectivityManager` 的 WiFi/移动网络，替代 `effectiveType` 猜测；体检可做"仅 WiFi 自动跑"。
5. **P2 · DPlayer 适配层**：DPlayer 最后 Release 2022-08，实质停维护；把它包成可替换适配层，评估 ArtPlayer（上游已用）。全屏用 CSS 伪全屏绕开 tauri#12063。
6. **P2 · 源健康状态机**：连续失败阈值 + 阶梯退避（30 分钟 → 24 小时 → 长期），参考上游 LibreTV 的做法；当前只有"体检一次"。
7. **P3 · 诊断指标按 flag 分组展示**：数据已经有快照，界面还只显示当前配置；可加"默认配置 vs 关流式"的对比。

---

## 12. 外部参考

- 上游 LibreTV（Next.js 重写版）：https://github.com/LibreSpark/LibreTV （v2.24.3，2026-12-06）
- DPlayer 最后 Release：https://github.com/DIYgod/DPlayer/releases/tag/v1.27.0 （2022-08）
- hls.js：https://github.com/video-dev/hls.js/releases/tag/v1.7.5
- Tauri WebView 全屏问题：https://github.com/tauri-apps/tauri/issues/12063
- Clarity 死点击定义：https://learn.microsoft.com/en-us/clarity/insights/semantic-metrics
- PostHog rage/dead click：https://posthog.com/docs/product-analytics/autocapture#rage-clicks-autocapture
- INP 阈值：https://web.dev/articles/inp
- MacCMS API：https://docs.mac-cms.com/cms/cms-api
- Chromium 74 分支：https://chromium.googlesource.com/chromium/src/+log/74.0.3729.108..74.0.3729.131

---

## 附录 · 交付物

1. 手机 / 电视 APK（同一 CI run，tag `v4.4.0`）
2. `CHANGELOG-4.4.0.md`（A/B/C/D 分组，含已知未修）
3. `docs/DEADCLICK-4.4.0.md`（已修/未修/统计）
4. `docs/evidence/health3-fixture.log`（三段实跑日志）
5. `docs/evidence/samples.json`（四类样例各一条）+ `light-probe.json`（32 源真探）
6. 本文档

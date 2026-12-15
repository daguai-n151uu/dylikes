# DYLikes - 抖音喜欢内容库

本地采集抖音「喜欢」列表 → IndexedDB 存储 → 规则 + 可选 AI 分类 → 检索看板与洞察面板的浏览器扩展（Chromium MV3，无构建原生 JS）。

> 详细操作步骤、FAQ 与自测验收清单见 **[使用说明书.md](./使用说明书.md)**。

## 三条合规铁律（任何改动不得突破）

1. **只读页面已渲染数据或页面自身请求的响应**，不得向抖音主动发送任何请求。
2. **不读、不存、不传登录态**（cookie/token）；不模拟点击、不自动翻页、不自动滚动、不绕过验证码。
3. **数据只存本机浏览器**，不上传任何服务器；仅用户自配 AI 接口例外，且只发送标题/话题标签/作者纯文本。

## 安装（本地加载已解压扩展）

1. 使用 Chrome / Edge 等 Chromium **111+**（`world: "MAIN"` 需要）。
2. 打开 `chrome://extensions`（Edge 为 `edge://extensions`），开启右上角「开发者模式」。
3. 点击「加载已解压的扩展程序」，选择本目录 `dylikes/`（含 `manifest.json` 的目录）。
4. 点击工具栏扩展图标，弹窗显示「0 条记录」即加载成功；无红字报错。

> 验证确认项（需真机抓包）：`collector/endpoints.js` 的接口 URL 特征与页面白名单、`collector/selectors.js` 的 DOM 选择器已按常见结构预置，但抖音改版频繁，首次使用请打开喜欢页滚动并用 DevTools 控制台确认出现 `DYL_HOOK / DY_RAW` 消息；不符时只改这两个配置文件（R6）。

## 使用

1. 打开抖音网页版「喜欢」页（`https://www.douyin.com/user/<id>?showTab=like`），登录态用页面自身的即可。
2. 页面右下角出现悬浮球，显示 `已采 / 新增 / 跳过` 与状态色点；**手动向下滚动**喜欢列表，扩展旁听页面自身请求的响应并入本地库（不新增任何网络请求）。
3. 悬浮球面板可「暂停/继续」「打开看板」「打开洞察」；弹窗里可切「采集总开关」和「自动增量同步」。
4. 看板：分类侧栏、搜索（300ms 防抖）、筛选（类型/年份/时长/时段/作者/标签）、排序、随机回看、改分类（记 `manual`，重跑规则不覆盖）、删除（写墓碑不复活）、墓碑恢复。
5. 洞察面板：4 指标卡 + 7 图（分类分布、兴趣漂移三段、作者 Top20、发布年份、时长分桶、类型占比、话题 Top30 标签云）；点击图表元素自动打开看板并带入筛选。
6. 规则设置：13 类默认规则种子（美食/旅行/知识/音乐/影视/搞笑/生活/科技/健身/宠物/穿搭/三农/情感），可增删改并重算。
7. AI 分类（BYOK，可选，默认关闭）：在 AI 抽屉填 Base URL / API Key / Model，勾选启用并授权接口域名后才会出现「AI 补分类」「生成建议分类体系」按钮。只处理未分类，不覆盖 `manual`，只发送 `id/desc/hashtags/author_name` 纯文本。
8. 备份/导出：弹窗与看板可导出 CSV（UTF-8 BOM，Excel/WPS 中文不乱码）与 JSON 完整备份（**不含 API Key**）；导入为覆盖式，有二次确认。
9. 数据只存在本机 IndexedDB：**卸载扩展或清除浏览器数据会全部丢失**，采满 100 条会提示导出备份；被删除记录进入墓碑，恢复仅移除墓碑，不支持批量清空。

## 开发与测试

```bash
npm install          # 仅安装 devDependency: fake-indexeddb（运行时零依赖，扩展本身不需要 npm）
npm test             # node --test tests/
```

- 运行时禁止任何构建步骤：扩展代码全部为原生 JS（经典脚本挂 `globalThis.DYL` + 扩展页 ES module）。
- `node_modules/`、`package-lock.json` 与扩展运行无关，仅本地跑单测用。
- `tests/` 覆盖：数据层读写/查询/墓碑/备份往返（`db.test.js`）、聚合口径（`stats.test.js`）、钩子与解析（`parser.test.js`）、调度状态机与后台互斥/接管（`scheduler.test.js`、`background.test.js`）、规则引擎（`rules.test.js`）、导出（`exporter.test.js`）、AI 分类与建议体系 mock（`ai.test.js`）。

## 目录结构

```
dylikes/
├── manifest.json
├── background.js                  # service worker: 消息路由 / 唯一写库通道 / 打开扩展页
├── collector/                     # 内容脚本（经典脚本）
│   ├── hook.js                    # MAIN world: 旁听 fetch/XHR 响应并 postMessage
│   ├── endpoints.js               # 接口 URL 特征 + 喜欢页白名单 + 验证信号（唯一配置处）
│   ├── selectors.js               # DOM 选择器（唯一配置处）
│   ├── parser.js                  # 响应/DOM → VideoRecord
│   ├── scheduler.js               # 采集状态机（去重停止/异常深扫/暂停/心跳）
│   └── content.js                 # 白名单、驱动调度器与悬浮球
├── store/
│   ├── db.js                      # IndexedDB 封装（表结构/事务/查询/备份/墓碑）
│   └── stats.js                   # 聚合纯函数（三段法、时长分桶、StatsPayload）
├── classifier/
│   ├── rules.js                   # 规则匹配与全量重跑
│   ├── default-rules.json         # 13 类默认规则种子
│   ├── ai.js                      # BYOK AI 补分类
│   └── suggester.js               # 建议分类体系生成与采纳
├── ui/
│   ├── popup.html / popup.js
│   ├── board.html / board.js / board.css / drawers.js
│   ├── insights.html / insights.js / insights.css
│   ├── overlay.js / overlay.css   # 悬浮球（Shadow DOM 隔离）
│   └── theme.css                  # 深浅主题变量
├── exporter/
│   ├── csv.js                     # CSV（BOM + RFC4180）
│   └── json.js                    # JSON 备份（剔除 apiKey）
├── vendor/
│   └── chart.umd.min.js           # Chart.js v4.4.7 UMD（MIT，来自 npm 包 chart.js@4.4.7 的 dist/chart.umd.js）
├── tests/                         # node --test 单测 + fixtures
├── package.json                   # 仅 devDependencies: fake-indexeddb
├── 使用说明书.md                   # 面向使用者的完整操作手册与 FAQ
└── README.md
```

## 已完成任务清单（对照实施文档 T01–T15）

| 任务 | 状态 | 实现/测试证据 |
|---|---|---|
| T01 仓库骨架与扩展清单 | ✅ | `manifest.json`、§4.2 全部目录、`tests/fixtures/sample-favorite-response.json`、`ui/popup.html`（静态初始显示「0 条记录」，由 `popup.js` 刷新真实计数） |
| T02 数据层 `store/db.js` | ✅ | `store/db.js` + `tests/db.test.js`（插入/重复/墓碑/查询/排序/分页/备份往返）、`store/stats.js`（拆分以满足 ≤400 行） |
| T03 钩子 `hook.js` + `endpoints.js` | ✅ | `collector/hook.js`（fetch + XHR，克隆透传，异常吞掉）、`collector/endpoints.js`；`tests/parser.test.js` 覆盖钩子透传/非 2xx/异常不影响页面 |
| T04 解析器 `parser.js` + `selectors.js` | ✅ | `collector/parser.js`（秒/毫秒归一、图集/实况、hashtag 清洗、DOM 兜底）；`tests/parser.test.js` 覆盖解析各字段、DOM stub 兜底、endpoints 白名单与验证信号判断 |
| T05 调度器 `scheduler.js` + background 消息 | ✅ | `collector/scheduler.js`、`background.js`（START/RESUME/SUBMIT/SAVE、owner 锁、60s 心跳接管）；`tests/scheduler.test.js`、`tests/background.test.js` |
| T06 悬浮球与总开关 | ✅ | `ui/overlay.js` / `ui/overlay.css`（Shadow DOM）、`ui/popup.html/js` 总开关、`collector/content.js` 5 秒轮询生效 |
| T07 导出 CSV / JSON | ✅ | `exporter/csv.js`（BOM + RFC4180）、`exporter/json.js`（剔除 apiKey）；`tests/exporter.test.js` |
| T08 规则引擎 + 默认规则 | ✅ | `classifier/rules.js`、`classifier/default-rules.json`（13 类默认关键词种子）；`tests/rules.test.js`；看板规则抽屉 |
| T09 检索看板 | ✅ | `ui/board.html/js/css`（侧栏计数、防抖搜索、卡片墙、来源徽标、改分类、删除、封面串行限速 ≥70ms）+ `ui/drawers.js` |
| T10 排序/筛选/随机回看/墓碑恢复 | ✅ | `ui/board.js`（三排序、类型/年份/时长/时段/作者/标签筛选、随机回看、墓碑抽屉恢复） |
| T11 聚合层 `getStats` | ✅ | `store/stats.js` + `tests/stats.test.js`（空库、手算核对、仅 1 条、三段占比和为 100%） |
| T12 洞察面板 | ✅ | `ui/insights.html/js/css`（4 卡 7 图，Chart.js 本地 4.4.7，点击联动 `dyl.query`） |
| T13 AI 分类 | ✅ | `classifier/ai.js`（两种返回格式、非法类名回退、重试 1 次、不触碰 manual、只发纯文本）；`tests/ai.test.js`；看板 AI 抽屉 |
| T14 分类体系生成 | ✅ | `classifier/suggester.js`（≤200 条抽样、可编辑 JSON 预览、采纳覆盖规则并重算）；`tests/ai.test.js` |
| T15 备份/恢复 + 主题 | ✅ | `ui/drawers.js` 备份抽屉（覆盖式 + 二次确认）、`ui/theme.css` 深浅变量 + 手动切换；多入口导出 |

## 验收状态说明（诚实披露）

- **已通过自动化验证**：`node --test tests/` 45 项全绿；全部 JS 语法检查；manifest 引用文件齐全；`console.log`/TODO 清零；接口特征仅存在于 `endpoints.js`。
- **已通过本地静态预览（内置浏览器 + 真实 IndexedDB）冒烟**：灌入 40 条样本数据后，看板渲染 40 卡/侧栏计数/分类筛选（美食 9 条）/关键词搜索/排序/手动改分类→重跑规则保留 manual/删除写墓碑→墓碑抽屉恢复；洞察面板 4 指标卡 + 6 个 Chart 图表 + 30 标签云渲染无控制台错误，点击年份柱后跳看板自动带入 `year=2022` 并展示 9 条；规则抽屉 13 条、AI 未配置时运行按钮隐藏、备份抽屉按钮、主题切换、弹窗计数与覆盖率均正常。
- **已通过真实 Chrome + 真实抖音账号端到端验证（2026-12-15）**：加载未打包扩展（Chromium 158）无报错；登录账号「喜欢」页（显示 427 条）悬浮球自动出现并旁听真实 favorite 接口响应，滚动到底采集得 `已采 571 · 新增 390 · 跳过 181`，库内共 390 条（差额 37 条可能为已删除/不可见内容）；看板真实渲染 390 张卡片（封面/标题/作者/日期/话题标签）；点「规则设置 → 保存并重算」：默认 13 条规则经两轮关键词调优（补充 AI 大模型/开源搞机/法律求职/星座情侣等通用词）后分类覆盖率 **89.7%**（未分类 40 条，10.3%，满足 M1「<20%」）；洞察面板 4 指标卡与分类分布/兴趣漂移/作者榜/发布年份等图表真实数据渲染正常、无控制台报错。
- **仍需按需人工确认的项**：采集中途关浏览器续采、验证信号自动暂停、CSV 用 Excel/WPS 打开中文、AI 真实接口调用与 `chrome.permissions.request` 域名授权、备份导入导出下载弹窗（对应逻辑均有单测/预览覆盖，未在真机逐项走完）。
- 抖音页面结构若后续改版，只需调整 `collector/endpoints.js` 与 `collector/selectors.js`。

## 参考与许可

设计参考以下 MIT 项目（未整份复制代码）：`biyouhao-maker/douyin-classifier`、`DajiaoFish/Social-favboard`、`Hannah2227/douyin-favorite-MyLike`、`JoeanAmier/TikTokDownloader`、`ZhangYukwiver/DouyinDataReview`。
第三方库：Chart.js v4.4.7（MIT），见 `vendor/chart.umd.min.js` 文件头。

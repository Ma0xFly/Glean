# Glean

<img src="public/icons/icon-128.png" width="88" align="right" alt="Glean logo">

**个人情报站：从几个信源里找出「互动和讨论不错、但你自己没刷到」的知识分享和闲聊。**

平台的热门内容你早就刷到了。真正可能有用的是那些互动不错、却还没被推到你面前的经验帖、教程和闲聊。Glean 定时从 B站、X、公众号把候选抓回来，先按互动量、屏蔽规则和时效粗筛，再交给模型按你的「兴趣画像」判断值不值得看、为什么值得看，收成一份按天分组的可扫读信息流。你点的每一个 👍 / 👎 又成为下一次校准的依据。

Web 端 + Android App，单用户、自托管：一个 Node 进程 + 一个 SQLite 文件。

**它不是什么：** 不是新闻聚合（一条内容就是一条帖子或视频，不合并事件）；不是固定账号监控（候选来自关键词搜索 + 平台热度排序）；不做通知推送；不依赖托管数据库或云服务（数据在本地 SQLite，模型走本机网关）。

---

## 特性

### 采集

- 信源：**B站、X、微信公众号**，以及**手动贴链接**（`/submit`）。
- 采集脚本 `pusher/push.py` 只用 Python 标准库：读来源配置（`pusher/sources.json`），按信源取回条目、分批推送，失败也上报（`/api/ingest/failure`）。
- 更新去重：同一 `url` / `externalId` 再次推送只更新互动数据、字幕等字段，不重复生成条目。

### 规则 + 模型两级筛选

- **屏蔽规则 / 例外规则**：按关键词（正则）全局或按标签配置，命中即丢弃；例外规则可让命中的条目放行。
- **数字筛选**：按标签 × 信源设互动量上下限（B站 = 收藏数，X = 点赞数）。
- **时效门槛**：发布时间早于 N 天（默认 20 天，后台可改）淘汰为「超出范围」；提交过反馈的条目受保护，不会被覆盖。
- **模型初筛**：判定是否广告、是否含可操作步骤、属于哪个主题。
- **模型打分 + 推荐理由**：按「贴合兴趣 / 可照做」打分得出排序分（百分制），同时生成一句中文推荐理由（和评分理由分开，不参与入选与排序）。
- 每个**主题**有自己的一份**兴趣画像**，后台可视化编辑，也有 JSON API 供脚本更新。

### 信息流

- **情报**：通过筛选、还没有反馈的条目，按采集日期分组，组内按采集时间倒序。
- **精选**：排序分达到精选门槛（默认 75/100，后台可调）或点过 👍 的条目。
- **稍后读**：收藏的条目；收藏独立于反馈保存，条目被淘汰后收藏仍在。
- **落选**：带原因的列表（被屏蔽 / 超出范围 / 未达标）。
- 卡片有分数徽标、推荐理由、标签、互动数据、反馈和收藏；点进详情看完整要点、原文简介、模型判断依据。
- 点进详情自动记**已读**（卡片底色变化）；支持全文**搜索**、按**主题 / 标签**筛选、**加载更多**（游标分页）。
- 浅色 / 深色 / 跟随系统三档主题，对比度按 WCAG AA（≥4.5:1）校过。

### 手机 App（Android）

- Expo / React Native（TypeScript），与 Web 共用同一套服务端 API。
- 四个 Tab 与 Web 对齐：**情报 / 精选 / 稍后读 / 落选**；详情页有推荐理由、要点、反馈（👍/👎 + 原因）和收藏；搜索、按主题/标签筛选是底部弹层。
- 外跳深链：B站 → `bilibili://…`，X → `twitter://…`，公众号 → **App 内 WebView 阅读页**（固定移动 UA），另有链接菜单：复制链接 / 用微信打开 / 在浏览器打开。

### 性能与工程

- 单进程：Hono API + React Router SSR 共用一个 HTTP 服务；数据层是 Node 内置 `node:sqlite`，无 ORM、无外部数据库。
- gzip、ETag/304、静态资源长缓存；列表接口只返回卡片字段 + 游标分页（默认 30 条）——首屏 `/api/feed` 约 **8KB（gzip）**，页面 HTML 约 **28KB（gzip）**。
- 反馈、收藏、已读都是局部更新，不重拉整页。
- 测试直接起真实 HTTP 服务 + 临时 SQLite 库（模型用假网关）：`node --test` 共 167 条；采集脚本另有独立 unittest。
- `npm run evaluate`：用你标注过的样本（开发集 / 留出集）评测初筛模型和排序权重。

---

## 截图

**Web · 情报（浅色）**

<img src="docs/screenshots/web-home-light.png" alt="Web 情报（浅色）">

**Web · 精选**

<img src="docs/screenshots/web-worth-light.png" alt="Web 精选">

**Web · 详情页**：推荐理由、要点、模型判断依据与右栏元信息

<img src="docs/screenshots/web-item-light.png" alt="Web 详情页">

**Web · 深色主题**

<img src="docs/screenshots/web-home-dark.png" alt="Web 深色主题" width="72%">

**手机宽度下的 Web**

<img src="docs/screenshots/web-home-mobile.png" alt="Web 手机宽度" width="22%">

**Android App · 情报 / 精选 / 详情 / 公众号阅读**

<img src="docs/screenshots/app-feed.png" alt="App 情报" width="24%"> <img src="docs/screenshots/app-worth.png" alt="App 精选" width="24%"> <img src="docs/screenshots/app-detail.png" alt="App 详情" width="24%"> <img src="docs/screenshots/app-reader.png" alt="App 公众号阅读" width="24%">

---

## 技术栈

| 层 | 选型 |
|---|---|
| 语言 | TypeScript 7（Node ≥ 22.5） |
| Web | React 19 + React Router 8（framework mode，SSR）+ Vite 8 + Tailwind CSS 4 |
| 服务端 | Hono 5（`@hono/node-server`），与前端同进程 |
| 数据 | `node:sqlite`（Node 内置 SQLite）+ 只追加的 SQL 迁移 |
| 校验 | zod 4 |
| 模型接入 | 本机网关 magpie：初筛走 System One 决策接口，打分走 OpenAI 兼容接口 |
| 采集 | Python 3（仅标准库）`pusher/push.py` |
| 手机 | Expo SDK 58 · React Native 0.88 · expo-router · react-native-webview · expo-clipboard |
| 测试 | `node:test`（167 条）；`pusher` 用 `unittest` |
| 部署 | Docker 单容器 / docker-compose，数据挂 `data/` |

### 数据流

```mermaid
flowchart LR
  P[采集脚本 pusher<br/>B站 / X / 公众号] -->|POST /api/ingest| G[Glean 服务]
  G -->|规则 / 数字 / 时效初筛| DB[(SQLite<br/>data/glean.db)]
  G <-->|模型初筛 / 打分 + 推荐理由| M[模型网关 magpie]
  G -->|SSR + JSON API| W[浏览器]
  G -->|Bearer API| A[Android App]
  W -->|反馈 / 收藏 / 已读| G
  A -->|反馈 / 收藏 / 已读| G
```

规则、模型名、门槛、兴趣画像都在后台（`/admin`）里改；改了规则会按新规则重判存量条目。

### 主要页面与接口

| 路径 | 说明 |
|---|---|
| `/`、`/worth`、`/saved`、`/rejected` | 情报 / 精选 / 稍后读 / 落选 |
| `/items/:id` | 条目详情：推荐理由、要点、模型判断、反馈 |
| `/submit` | 手动添加链接 |
| `/admin/config`、`/admin/rules`、`/admin/model`、`/admin/runs` | 后台：配置与公众号订阅、规则、模型设置、采集记录 |
| `POST /api/ingest` | 采集脚本推送入口（`INGEST_TOKEN` 鉴权） |
| `GET /api/feed`、`GET /api/items/:id` | 列表（卡片字段 + 游标分页）与详情 |
| `POST /api/items/:id/feedback`、`/bookmark`、`/read` | 反馈、收藏、已读 |
| `POST /api/auth/login` | App 登录（返回 Bearer token；Web 用口令登录 + 签名 cookie） |

---

## 快速开始

要求：Node ≥ 22.5；需要模型时准备一个本机 magpie 网关（或任何 OpenAI 兼容端点）。

```bash
npm ci
cp .env.example .env     # 填 INGEST_TOKEN；要模型就填 MAGPIE_* 和 MODEL_*_NAME
npm run dev              # http://127.0.0.1:8791
```

或者用 Docker 单容器：

```bash
cp .env.example .env     # 填 INGEST_TOKEN
npm run up               # = mkdir -p data && docker compose up -d --build --wait
curl http://127.0.0.1:8791/health   # {"status":"ok"}
docker compose down      # 停止
```

不要直接执行 `docker compose up`：`data/` 不存在时 Docker 会以 root 新建它，容器里的程序写不进去。

采集脚本（另开终端或放进定时任务）：

```bash
cp pusher/sources.example.json pusher/sources.json   # 按需编辑信源、关键词、时间窗
python3 pusher/push.py
```

手机 App（需要 Android SDK + JDK 17，详见 `docs/方案-手机App.md`）：

```bash
cd mobile && npm ci
npx expo prebuild --platform android --no-install
cd android && ./gradlew assembleRelease
```

### 常用命令

| 命令 | 作用 |
|---|---|
| `npm run dev` | 开发模式（Vite 中间件 + 热更新） |
| `npm run build` / `npm start` | 生产构建 / 生产启动 |
| `npm run up` | Docker 构建并启动，等健康检查通过 |
| `npm test` | 单元与集成测试（`node --test`） |
| `npm run typecheck` | 生成路由类型 + `tsc --noEmit` |
| `npm run evaluate` | 用标注样本评测初筛模型 / 排序权重 |
| `cd mobile && npx tsc --noEmit` | 手机端类型检查 |

### 环境变量

见 `.env.example`。主要几项：

| 变量 | 说明 |
|---|---|
| `PORT` / `HOST` / `DATABASE_PATH` | 监听端口（默认 8791）、地址（默认 `127.0.0.1`）、SQLite 路径 |
| `INGEST_TOKEN` | 采集脚本推送口令（`POST /api/ingest`） |
| `APP_PASSWORD` | 页面访问口令；留空则不设防（App 登录共用它签发 cookie / token） |
| `MAGPIE_BASE_URL` / `MAGPIE_API_KEY` | 模型网关地址与密钥 |
| `MODEL_SCREENING_NAME` / `MODEL_SCORING_NAME` | 初筛与打分用的模型名；任一为空则模型队列不启动 |
| `MODEL_*_CONCURRENCY` / `MODEL_REQUEST_TIMEOUT_MS` | 模型并发上限、单次超时 |

---

## 文档

- [`GLOSSARY.md`](GLOSSARY.md) — 术语表（主题、标签、条目、情报、精选、反馈、标注样本……）
- [`docs/方案-v1.md`](docs/方案-v1.md) — 产品与架构方案
- [`docs/方案-流畅与体验.md`](docs/方案-流畅与体验.md) — 性能实测与优化方案（含数据与方法）
- [`docs/方案-手机App.md`](docs/方案-手机App.md) — 手机 App 方案
- `docs/调研-*.md` — 选型与信源调研
- [`docs/adr/`](docs/adr/) — 决策记录
- [`AGENTS.md`](AGENTS.md) — 开发约定

## 许可

[MIT](LICENSE)。部分前端样式变量与通用组件改编自 LumenBrief（MIT），见 [`NOTICE`](NOTICE)。

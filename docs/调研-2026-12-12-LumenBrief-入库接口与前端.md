---
status: active
last_verified: 2026-12-12
---

# LumenBrief 的入库接口与前端：接口自己写，前端照它的设计体系新写

> 目的：给项目所有者定两件事提供代码层面的依据——入库接口是复用 AIHOT（即 LumenBrief）的还是自己写；前端怎么「大量借鉴」。只写读代码和实际运行能确认的事。
> 评估方式：把 LumenBrief 已提交的版本（`main`，提交 `e0a573d`，2026-11-17）克隆到临时目录，读代码并实际运行：安装依赖、类型检查、前端构建、测试，起 PostgreSQL、api、worker 和网页，用自造的样例走通入库。行号都对应提交 `e0a573d`。没有调用真实模型，没有读 `/home/myx/Projects/LumenBrief` 里的 `.env` 和登录态，没有改动那个仓库。工作区里 62 个未提交的改动不在本次范围内。

## 结论

- **入库接口：自己写更省事，只带走它的五处约定。** 接口本身只有 210 行，但它落在 PostgreSQL、pg-boss 队列和「信源带参与模式」这套结构上，Glean 一样都用不上。它和 Glean 的需要有一处方向相反：推送到没见过的信源的条目会被存下来，但标成「隔离」，不进模型判断，也不在任何页面出现。
- **前端：照它的设计体系新写，不整份拷。** 它的外观集中在一个样式文件、两组通用组件和一个后台组件集里，约 3,200 行，几乎不依赖它的业务类型，可以原样带走。页面代码有四成多是日报、事件、榜单、专题和各种静态页的，而且每个页面都由服务端去调它的 `/api/site/*`，Glean 的页面要新写。
- **评测和提示词版本值得照做，代码不能直接用。** 评测脚本调的是它自己的评分步骤，样本格式和评测流程可以搬。它现在的 `.data/gold.jsonl` 里没有留出集。

| 块 | 可以直接拿 | 可以照着做 | 要自己写或改 |
|---|---|---|---|
| 入库接口 | 网址归一化这一个函数（含公众号的四个参数） | 令牌校验、限流、按内容哈希判断要不要重算、入库记录 | 一批 500 条、字幕和互动数据的字段、被屏蔽的条目入库、SQLite 版的落库 |
| 前端 | 样式变量、通用组件、后台组件集和后台布局，约 3,200 行 | 信息流的时间轴和筛选条、后台页面的骨架 | Glean 的 7 个页面、取数方式、反馈加原因 |
| 标注与评测 | 样本文件的格式、读文件和抽样的函数 | 两个分母的指标、评测流程 | 「各取前 20 条数一数」的脚本 |
| 提示词版本 | 按内容哈希定版本、每次模型判断都记版本 | 同样的请求不重复付费 | 提示词存库、改完即生效 |

## 调研对象

| 项 | 结果 |
|---|---|
| 仓库与版本 | `/home/myx/Projects/LumenBrief`，分支 `main`，提交 `e0a573d`（2026-11-17 13:13:49 +0800，`docs: B站 采集收进 worker，外部脚本降级为兜底`）。这是 AIHOT 的 fork：首次提交 `877d6d5` 就是上游代码，之后有 271 次提交 |
| 许可证 | MIT（`LICENSE`）；`NOTICE` 写明 AIHOT 的名称和标志不在 MIT 范围内 |
| 受版本管理的文件 | 793 个。代码、测试和配置约 8.3 万行（不算 `assets/`、`docs/`、`_bmad-output/` 和根目录的锁文件） |
| 未提交的改动 | 62 项：41 个已修改的文件（`git diff --stat`：插入 1,708 行，删除 326 行）和 21 个未跟踪的文件或目录 |

未提交的改动涉及六个方面，依据是 `git -C /home/myx/Projects/LumenBrief status --porcelain` 和 `diff --stat`：B站 采集收进 worker（`packages/backend/src/sources/bili/`，新增 `limiter.ts`、`rank.ts`、`window.ts`）；调模型之前先按互动数据筛选（新增 `packages/backend/src/editorial/engagement.ts`，改了 `industry/selection.ts` 和几份评分提示词）；接入 X 信源（新增 `industry/x-queries.json`、`deploy/x/`，`industry/sources.json` 改了 666 行）；信源的采集间隔（迁移 `0094` 到 `0096`）；标注与评测脚本；文档和部署文件。**这些改动本文不评估。**下文说「已提交版本里没有互动数据」，指的就是 `e0a573d`。

## 实测记录

| 项 | 结果 |
|---|---|
| 安装 | Node 24.22.1 下 `npm ci --offline --ignore-scripts --no-audit --no-fund`：成功，`added 299 packages in 2s`。没有联网，也没有复制 `node_modules` |
| 类型检查 | `npm run typecheck`：退出码 0，4.1 秒 |
| 前端构建 | `npm run build -w @aihot/web`：退出码 0，2.2 秒。`apps/web/build/client` 1.3 MB（62 个文件，只有 `assets/`），`build/server/index.js` 773 KB |
| 数据库 | Docker 项目 `glean-lumenbrief-research`，`postgres:17-alpine`，绑定 `127.0.0.1:35432`。`node --env-file-if-exists=.env scripts/migrate.ts`：`68 migration(s) applied`，`public` 下 47 张表（含记录迁移的 `schema_migrations`） |
| 测试（连库） | 第一次（构建网页之前）`npm test`：1039 条，1024 通过，15 失败，其中 14 条是因为网页还没构建。构建之后重跑：1040 条，1038 通过，2 失败。一条是提交里本来就有的：`tests/architecture.test.ts:208`，`jobs/bili.ts` 和 `publication/coverage.ts` 自己写了一遍板块过滤。另一条是 `tests/backup.test.ts` 整个文件超过 120 秒；第一次运行时这个文件的用例全部通过 |
| 测试（不连库） | `npm run test:standalone`：250 条全部通过，退出码 0 |
| 网页的测试 | `node --test apps/web/tests/*.test.ts`：72 条，58 通过，13 失败，1 条被我设的 150 秒上限打断。失败的都报 `Host system is missing dependencies to run browsers`（缺 `libmanette-0.2-0`、`libwoff1`），浏览器起不来。没有装系统库 |
| 启动 | api：`node --env-file=.env apps/api/src/main.ts`，监听 `127.0.0.1:3101`，`/api/health` 返回 `{"ok":true,"db":"ok"}`。worker：`worker started`。网页：在 `apps/web` 下 `node --env-file=../../.env server.ts`，监听 `127.0.0.1:3100` |
| 走通的步骤 | 入库的 15 种请求（2.1）；入库后队列和库里的状态（2.2）；网页首页、全部页、静态资源、经网页转发入库、后台登录后的 6 个后台页（3.1） |
| 模型与网络 | `MODEL_CALLS_ENABLED=false`、`COLLECT_ENABLED=false`，没有配模型密钥。三个进程都带了指向空端口的代理变量，发往本机以外的请求会直接失败 |
| 环境 | Node 24.22.1（取自本机 nvm；系统默认的 22.23.1 低于仓库要求的 24.11），npm 11.19.1，Docker 29.1.3，Compose v2.32.4。运行部分共约 16 分钟 |

## 1. 整体结构

| 目录 | 文件 | 行数 | 是什么 |
|---|---|---|---|
| `apps/api` | 17 | 2,090 | Fastify 接口进程，12 个路由文件 |
| `apps/web` | 147 | 18,745 | React Router 8 的网页，其中 `app/` 128 个文件 16,682 行 |
| `apps/worker` | 4 | 149 | 消费队列、按时间表跑定时任务 |
| `packages/backend` | 146 | 22,184 | 全部业务逻辑；入库在 `src/ingest/items.ts`（148 行） |
| `packages/contracts` | 10 | 1,367 | 前后端共用的类型 |
| `industry` | 52 | 3,031 | 行业包：信源清单、板块的定义、39 份提示词、门槛 |
| `site` | 25 | 5,562 | 站点名、文案、标志、模型清单 |
| `modules/boards` | 7 | 313 | 板块模块，是它扩展机制的示例 |
| `scripts` | 32 | 3,193 | 迁移、评测、探针脚本 |
| `tests` | 179 | 22,942 | 174 个测试文件，其中 45 个不连库 |
| `database` | 68 | 1,335 | 纯 SQL 的迁移，`0001` 到 `0093`，编号有空缺 |

README 里有两处数字和数出来的不一样：提示词写 40 份，`industry/prompts/` 里是 39 份（`README.md:37`）；测试文件写 171 个，数出来 188 个（`tests/` 174、`modules/` 1、`apps/web/tests/` 13；`README.md:119`）。

**三个应用怎么分工。**

| 进程 | 做什么 | 依据 |
|---|---|---|
| db | PostgreSQL 17，不向宿主机开放端口 | `docker-compose.yml:27-41` |
| setup | 跑迁移、写入演示信源，然后退出 | `docker-compose.yml:43-46` |
| api | 所有 `/api/*`：读库、调模型、入队 | `apps/api/src/main.ts:11-25` |
| worker | 消费 pg-boss 的队列，按 cron 跑定时任务 | `apps/worker/src/main.ts:17-30`，`schedules.ts:28-65` |
| web | 服务端渲染，把 `/api/*` 转给 api | `apps/web/server.ts:154-165` |
| caddy | 可选的 HTTPS | `docker-compose.yml:87-89` |

**网页怎么调接口。** 页面的数据在服务端取：每个路由的 `loader` 用 `fetch` 调 api 的 `/api/site/*`（`apps/web/app/lib/api.server.ts:23-44`），后台页带着访问者的 cookie 调 `/api/admin/*`（`lib/admin.server.ts:5-25`）。浏览器里的代码只请求同源的 `/api/*`，由网页进程转发给 api（`server.ts:154-160`，`lib/api-proxy.server.ts:18-33`），例如信息流往下翻页（`features/feed/Timeline.tsx:229-232`）和后台的操作（`features/admin/action.ts:38-44`）。网页进程不连数据库（`lib/api.server.ts:1-3`）。

**数据库怎么迁移。** `scripts/migrate.ts:29-97`：把 `database/migrations/` 和各模块的 SQL 按文件名排序，逐个在事务里执行，记进 `schema_migrations`。编号不小于 55 的迁移先过一遍「能否在线执行」的检查（`scripts/migration-safety.ts:2`）。测试时每个测试文件拿模板库的一份副本（`tests/databases.ts:1-8`）。

**怎么部署。** 一个镜像跑四个角色，基础镜像是 `node:24-trixie-slim`（`Dockerfile:3,21-23,31`）。compose 的项目名是 `aihot`，网页端口是 `${PORT:-3000}:3000`，默认绑所有网卡（`docker-compose.yml:3,81-82`）。配置都在 `.env`（`docker-compose.yml:12`）：必填的是 `SITE_URL`、`ADMIN_PASSWORD`、`SESSION_SECRET`、`IMG_PROXY_SIGN_SECRET`、`POSTGRES_PASSWORD` 和模型的 `LLM_*`；和入库有关的是 `INGEST_TOKEN`、`INGEST_RATE_LIMIT`；`COLLECT_ENABLED`、`MODEL_CALLS_ENABLED` 两个开关只有写成 `true` 才会采集和调模型。Caddy 只在 `--profile https` 时启动，把请求转给 `web:3000`（`deploy/Caddyfile:10`）。

**耦合程度。** `packages/backend/src` 的 144 个文件里有 89 个直接引数据库模块；`apps/web/app` 的 126 个文件里有 75 个引它的类型包或站点配置，30 个文件有 `loader`，31 个文件调取数函数。两边的代码都没有按「可以单独摘出来」组织。

## 2. 入库接口

### 2.1 接口本身

| 项 | LumenBrief 的做法 | 依据 |
|---|---|---|
| 路径 | `POST /api/ingest/items`。另有 `GET /api/ingest/board-schedule`，给宿主机上的采集脚本问板块到没到点 | `apps/api/src/routes/ingest.ts:42-61` |
| 鉴权 | `Authorization: Bearer <INGEST_TOKEN>`，常量时间比较。令牌不足 16 位或是占位词时一律拒绝；不配置令牌等于关闭接口 | `ingest.ts:11-21` |
| 限流 | 每个客户端每分钟最多 `INGEST_RATE_LIMIT` 次，compose 里默认 10，记在进程内存里；设成 0 关闭 | `ingest.ts:24-33,53`，`docker-compose.yml:19` |
| 请求体 | `{ sourceId, sourceName, items }`。条目认这几个字段：`title`、`url`、`publishedAt`、`author`、`bodyText`、`xPost`、`raw` | `packages/backend/src/ingest/items.ts:22-30,88-92` |
| 校验 | 手写判断，没有 schema。`sourceId` 缺失、`items` 不是数组或为空，回 400。未知字段被忽略，也不保存 | `items.ts:89-92,106-139` |
| 缺标题或网址的条目 | 整条跳过，不报错，返回值里也看不出来 | `items.ts:108-110` |
| 每批上限 | 50 条，超出回 413 | `items.ts:12,92` |
| 请求体上限 | 10 MiB，超出回 413 | `apps/api/src/app.ts:42` |
| 长度截断 | 标题 1,000 字，作者 200 字，`sourceId` 120 字，`sourceName` 200 字 | `items.ts:96`，`content/materials.ts:239` |
| 去重 | 网址归一化之后作为身份，全库唯一；X 帖子按推文 id。同一批里重复的网址只留第一条；别的信源推同一个网址，只多记一次「发现」，不新建条目 | `lib/url.ts:8-36,56-63`，`content/materials.ts:184-190,245-288` |
| 返回值 | `{"ok":true,"created":N}`。出错时 `{"ok":false,"error":"..."}`，状态码是 400、401、409、413、429、500 | `items.ts:147`，`ingest.ts:53-60` |
| 重复推送 | 内容没变时什么都不做；标题或正文变了就记一个新版本，重新排队 | `content/materials.ts:297-335`，`items.ts:143` |

实测发出的请求和结果：

| 请求 | 结果 |
|---|---|
| 不带令牌；令牌不对 | 都是 401 `Unauthorized` |
| 一批 4 条：一条带未知字段的 B站 视频、一条同网址带追踪参数、一条缺标题、一条 X 帖子 | 200 `{"ok":true,"created":2}`；`ingest_events` 里记 `received: 4, created: 2` |
| 同一批再推一次 | 200 `{"ok":true,"created":0}` |
| 同一个网址，换一个 `sourceId` 推 | 200，`created: 0`；`article_discoveries` 多一行，条目还是原来那条 |
| 50 条；51 条 | 200，`created: 50`；413 `items[] exceeds max 50 per request` |
| 请求体 9.0 MiB；10.1 MiB | 200；413 |
| 缺 `sourceId`；`items` 为空；`items` 不是数组；发纯文本 | 都是 400 `sourceId and items[] required` |
| JSON 写坏了 | 400，`application/problem+json` |

### 2.2 落库之后做什么

| 步骤 | 做什么 | 依据 |
|---|---|---|
| 1 | 按 `sourceId` 找信源，没有就建一个：`kind=external`、`T2`、**参与模式 `isolated`**、标签 `ingest:auto-created` | `items.ts:94-99` |
| 2 | 逐条 `upsertMaterial`：定身份，定时间线（发布超过 4 天的算补录，比发现时间晚 1 小时以上的发布时间不采信），写 `articles`、`article_revisions`、`article_discoveries` | `content/materials.ts:73-100,232-335` |
| 3 | 条目是新建的、改过的或需要处理，就排队；信源所在的板块被关掉时只存不排 | `items.ts:101-102,143` |
| 4 | 排队走 pg-boss。隔离的信源和「只供讨论热度」的信源直接进 `events.group`；`editorial` 信源进 `content.analyze` | `jobs/content.ts:41-54,73-91` |
| 5 | worker 处理隔离信源的条目：标成 `skipped`，写一行 `publications`，可见性是 `withdrawn`，不调模型 | `jobs/content.ts:106-114`，`publication/publish.ts:287-288` |
| 6 | 只有 `editorial` 信源的条目会调模型：预筛、两次评分、理解、写摘要、结构化，然后发布，再进 `events.group` 做事件归组 | `editorial/analyze.ts:642-679`，`jobs/content.ts:137-157` |
| 7 | 记一行 `ingest_events`，更新信源的最后成功时间 | `items.ts:145-146` |

实测看到了第 1 到第 5 步：推送后库里多了一个 `isolated` 的信源，`publications.visibility` 是 `withdrawn`，`analyses` 表是空的，队列里的任务输出 `{"verdict":"skipped"}`。第 6 步也试了：手工建一个 `editorial` 信源再推一条，队列里出现 `content.analyze`，worker 执行后把条目标成等待重试，错误写着 `Model calls are disabled (MODEL_CALLS_ENABLED=false)`。所以请求本身不调模型；调模型发生在 worker 里，而且只对 `editorial` 信源。

### 2.3 它依赖什么

- **表**：`sources`（带种类、分级、参与模式、标签、是否启用）、`articles`、`article_revisions`、`article_discoveries`、`analyses`、`publications`、`translations`、`audit_log`、`settings`、`ingest_events`，加上 pg-boss 自己的 `pgboss`（`items.ts:94-99,146`，`content/materials.ts:249-263,338-361`，`content/provenance.ts:59-93`，`board-ops.ts:55-57`，`jobs/queue.ts:61-66`）。要跑通这一个接口，得先跑完 68 个迁移、建出 47 张表。
- **模块**：`board-ops`（板块开关和节奏）、`content/materials`（所有入口共用的落库函数）、`content/provenance`（把条目归给真正的发布者）、`jobs/queue` 和 `jobs/content`、`publication/publish`、`sources/dates`、`lib/url`，以及行业包里「由标签推板块」的函数（`items.ts:4-10`）。

### 2.4 和日报、事件归组绑在哪里

入库函数本身不知道日报，它绑着三样东西。

- **信源的参与模式**决定条目进不进模型判断。推送进来的新信源默认是隔离的，要等人到后台的信源页把它改成 `editorial`（`apps/web/app/routes/admin/source.tsx:183`；`tests/ingest.test.ts:270-285` 测的就是「未知信源进来是隔离的」）。
- **板块开关**决定排不排队（`items.ts:101-102`）。
- **排队之后的流水线**是给日报定的：分析、发布、事件归组、出刊。发布超过 4 天的条目算补录，排队优先级最低，也不参与事件归组（`content/materials.ts:70-77,150-158`，`jobs/content.ts:61`）。Glean 的老内容要留在「值得读」里，这条规则不能带。

屏蔽规则不在这条路上。它的噪音过滤（`sources/filters.ts:15-27`，`keepIfMatches` 就是例外）只在自带采集器读列表时用（`sources/collect.ts:75`）。推送进来的条目不过这一道；被滤掉的候选也不会入库，没有记录。

### 2.5 逐项对照 Glean 的需要

| Glean 的需要 | 对得上吗 | 差在哪 | 要改多少 |
|---|---|---|---|
| 一批最多 500 条 | 对不上，上限是 50 | 一个常量 | 改一行。但请求体上限 10 MiB 不改的话，带字幕时 500 条多半会超 |
| 带全文或字幕 | 对上一半 | 只有 `bodyText` 一个纯文本字段，全文和字幕不分；它自己的 B站 采集把字幕放进 `bodyText`（`sources/bili/index.ts:143`） | 加一个字幕字段；库表加一列 |
| 条目带互动数据 | 对不上 | 没有字段。未知字段被丢掉，想留只能自己放进 `raw` | 采集脚本放进 `raw` 可以绕过；数字筛选要用，就得加列 |
| 缺互动数据不等于丢弃 | 对得上 | 已提交版本里没有互动数据的概念，不会因此丢条目 | 不用改 |
| 被屏蔽的条目也入库，记下命中哪条规则 | 对不上 | 没有这一步：它的屏蔽在采集端，滤掉的不入库，推送来的不过滤 | 新写：先入库再判，另加一张记录命中的表 |
| 重复推送按网址去重 | 对得上，而且更细 | 归一化会去掉 `www.` 和追踪参数；公众号文章只留 `__biz`、`mid`、`idx`、`sn` 四个参数（`lib/url.ts:17-28`） | 不用改；这个函数可以原样搬 |
| 路径 `POST /api/ingest` | 对不上 | 它是 `/api/ingest/items`，请求体必须带 `sourceId` | 改路径和请求体 |

还有两条 Glean 没提、但会碰到的：信源被停用时推送回 409（`items.ts:98-100`）；`publishedAt` 解析不了时不报错，条目按「发布时间未知」处理，算补录（`content/materials.ts:93-97`）。

### 2.6 结论：自己写

1. 它能跑起来靠的是 PostgreSQL、pg-boss 和 47 张表，Glean 是 SQLite 单进程，这些带不走。
2. 七项需要对上了两项（按网址去重、缺互动数据不丢弃），一项只对上一半，四项对不上。其中「被屏蔽的也要入库」和「推送来的默认隔离」方向相反。
3. 接口本身 210 行。照着写一遍，比把 382 行的 `content/materials.ts` 和它牵出来的模块改到 SQLite 上省事。
4. freebie-radar 的入库接口同样只有约定可取（见同目录 12-12 的调研）。两边指向同一个做法。

可以带走的五处约定：

| 约定 | 位置 | 说明 |
|---|---|---|
| 网址归一化 | `lib/url.ts:5-36` | 32 行，只依赖 Node 的 `URL` |
| 令牌校验 | `ingest.ts:11-21` | 常量时间比较，拒绝占位词和短令牌 |
| 进程内限流 | `ingest.ts:24-33` | 每个客户端一个一分钟的滑动窗口 |
| 内容哈希 | `content/materials.ts:164-166` | 标题、正文、摘要拼起来取 sha256，相同就什么都不做。第一次只推到标题和简介、后来补上字幕时，靠它判断要不要重做模型判断 |
| 入库记录 | `items.ts:145-147` | 每次推送记一行：收到几条、新建几条 |

## 3. 前端

### 3.1 技术栈

| 项 | 做法 | 依据 |
|---|---|---|
| 框架 | React 19.3、React Router 8.4（框架模式）、Vite 8.3、Tailwind 4.3，动画用 `motion` 13.4 | `apps/web/package.json:18-32` |
| 服务端渲染 | 开着。每个页面的 `loader` 在服务端执行，`entry.server.tsx` 流式输出 HTML | `react-router.config.ts:4`，`app/entry.server.tsx:12-37` |
| `node server.ts` 做什么 | 托管 `build/client` 的静态资源；把 `/api/*` 转给 api 进程；其余请求交给服务端渲染；统一写缓存的响应头，给前面的 Caddy 用 | `apps/web/server.ts:41,55-76,93-165` |
| 构建产物 | `build/client/assets/`（62 个带哈希的文件）和 `build/server/index.js`（773 KB）。**没有 `index.html`**，所以现在的产物不能直接当静态文件交给别的进程托管 | 实测 `ls apps/web/build` |
| 体积 | 最大的三个：框架 348 KB（gzip 后 110 KB）、`motion` 128 KB（gzip 后 42 KB）、样式 105 KB（gzip 后 20 KB） | 构建日志 |
| 组件库 | 没有，组件都是手写的 | `apps/web/package.json` 的依赖 |
| 实测 | `GET /` 返回 200，32,475 字节 HTML；`GET /all` 29,301 字节；`/assets/root-D4zuJFQd.css` 105,091 字节；没登录访问 `/admin` 跳到登录页；登录后 `/admin/runs`、`/admin/content`、`/admin/sources`、`/admin/settings`、`/admin/models`、`/admin/feedback` 都返回 200 | `curl`，库是空的 |

### 3.2 目录和页面清单

| 目录 | 文件 | 行数 | 内容 |
|---|---|---|---|
| `app/routes` | 36 | 6,380 | 页面 |
| `app/features` | 41 | 5,731 | 按功能分的页面部件 |
| `app/lib` | 17 | 1,634 | 取数、本地状态、SEO、动画 |
| `app/components` | 26 个文本文件 | 1,882 | `ui/` 14 个 988 行，`shell/` 10 个 797 行 |
| `app/app.css` | 1 | 578 | 全部的样式变量和通用样式 |

`app/routes.ts:15-61` 登记了 42 项（其中 1 项是后台的布局）：

| 组 | 路由 | 对 Glean |
|---|---|---|
| 信息流 | `/`（精选）、`/all`（全部）、`/hot`（热点榜）、`/starred`（收藏，只存在浏览器里）、`/more` | `/` 和 `/all` 的列表部件有用 |
| 条目 | `/items/:id`、`/items/:id/original` | 布局有用，页面要新写 |
| 日报 | `/daily`、`/weekly`、`/monthly` 和它们的归档、往期 | 用不上 |
| 事件和专题 | `/story/:publicId`、`/topics`、`/topics/:slug`。它的「主题」是按事件聚合的专题页，不是 Glean 的主题 | 用不上 |
| 后台 | `/admin/login`，以及 `/admin` 下 13 个页面：内容诊断、信源、反馈、运行、模型与评测、SelectBench、设置、审计 | 布局和组件有用 |
| 其他 | 关于、条款、隐私、更新日志、反馈表单、Agent 接入、模型消耗 | 用不上 |

### 3.3 样式做法

- **设计变量**全在 `app.css`。`@theme` 里定义语义色名（`bg`、`surface`、`ink`、`line`、`accent`、`hot`、`ok`、`amber` 等）、圆角的档位和断点（`app.css:22-80`）；浅色的值在 `:root`（`:82-150`），暗色的值在 `[data-theme="dark"]`（`:152-202`）。文件开头的注释说明了设计的取向：暖白的纸面、墨色的文字、一个青色的强调色（暗色下是青绿）、细边框、不用渐变（`:9-11`）。
- **暗色模式**靠 `<html>` 上的 `data-theme` 属性切换，Tailwind 的 `dark` 变体重定义成这个属性（`:14`）。开关有三档：深色、跟随系统、浅色（`components/shell/ThemeSwitch.tsx:8-12`），选择存在浏览器的 `localStorage` 里（`lib/local-state.ts:11-12,323-350`）。`<head>` 里有一段内联脚本，首帧之前就把主题设好，不闪白（`root.tsx:61`，`local-state.ts:395`）。
- **组件只用语义类名**，具体的值在两套主题里各写一次。卡片和「井」面板是 Tailwind 的 `@utility`（`app.css:316-328`），正文排版在 `.prose`（`:444`）。
- **响应式**：960px 以下用底部标签栏和顶栏，桌面用侧栏（`root.tsx:83-109`）。

### 3.4 国际化

没有做多语言。界面文字是写在组件里的中文；`SITE.locale` 只决定 `<html lang>`（`site/site.ts:51`，`root.tsx:53`）；时间统一按北京时间格式化（`lib/format.ts:1`）。这和 Glean 不做多语言界面一致。

### 3.5 逐页对照

| Glean 的页面 | 最接近的现成页面或组件 | 能带走多少 | 要新写什么 |
|---|---|---|---|
| 「新料」和「值得读」 | `routes/all.tsx`（161 行）加 `features/feed/` 的 `DayList`（90 行）和 `FeedItem`（126 行）。`/all` 本来就有「按时间、按相关度」的切换（`all.tsx:77-83,122-130`） | `DayHeader`、`TimelineSlot`、`EmptyState`、`Pagination`；用 `PillTabs` 做两个信息流的切换 | 页面本身。`FeedItem` 里精选、同事件、评分的部件要去掉，换成互动数据、标签和反馈按钮 |
| 按主题和标签筛选 | `features/feed/Filters.tsx` 的 `CategoryTabs`（桌面是一行标签，`:55-59`）、`FilterSheet`（手机的筛选面板，`:109-134`）、`ActiveFilters`（已选的筛选，`:137-160`） | 三个组件的结构 | 筛选项换成 Glean 的主题和标签；它一次只能选一个，Glean 要主题加标签 |
| 条目详情 | `routes/item.tsx`（617 行）和 `features/item/`（587 行） | `ReadingLayout`、`ArticleLayout`、`RailSection`（`components/ui/Page.tsx:12-77`）和 `MediaThumbs` | 页面。它的不少部分是目录、阅读工具、海报、事件后续，都用不上；互动数据、怎么找到的、反馈按钮都要新写 |
| 手动添加链接 | 没有现成的。后台的 `routes/admin/source-new.tsx`（180 行）是一个带校验的表单页 | `Field`、`Input`、`Textarea`、`Button`（`features/admin/ui.tsx:149-212`） | 页面和接口 |
| 屏蔽规则和运行状态的后台 | `routes/admin/layout.tsx`（141 行）、`routes/admin/runs.tsx`（296 行：统计卡加几张表，20 秒自动刷新）、`routes/admin/settings.tsx`（313 行：一张卡片一组设置，改动前填原因） | 布局整个能用；`AdminPage`、`Card`、`Stat`、`Badge`、`DataTable`、`FilterChips`、`Pager`、`ReasonDialog`（`features/admin/ui.tsx`，363 行） | 屏蔽规则和例外规则的增删改查；运行状态里 Glean 没有的队列和回执要删 |
| 反馈按钮加选填原因 | `features/feed/parts.tsx` 的 `StarButton` 和 `NotInterestedButton`（`:74-115`）；`ReasonDialog`（`features/admin/ui.tsx:274-350`） | 按钮的外观和动效；弹窗里填一段文字的写法 | 接口和存储。它的收藏和「没兴趣」只存在浏览器里，不发给服务器 |
| 落选列表 | `routes/admin/content.tsx`（68 行）：一个搜索框加一张带状态徽章的表，点一行进详情 | 页面的骨架 | 数据。它没有「为什么落选」这一列；按被屏蔽、超出范围、未达标来筛，再加上补标操作 |

### 3.6 「大量借鉴」的两种做法

| | 做法一：整份拷过来改 | 做法二：照它的设计体系新写 |
|---|---|---|
| 怎么做 | 把 `apps/web`、`site/`、`packages/contracts`、`industry` 拷进 Glean，删掉日报、事件、榜单等页面，保留服务端渲染和 `server.ts` | 只带走 `app.css`、`components/ui`、`components/shell`、`features/admin` 和后台布局，约 3,200 行；页面按 Glean 的数据新写 |
| 留下多少 | `apps/web/app` 的 16,682 行里，约 7,100 行是日报、事件与榜单、专题、条目详情、各种静态页和 SEO，要删或重写；剩下的里头，能原样带走的就是那 3,200 行外壳，其余页面的取数都得改 | 带走的部分几乎只依赖 `react`、`react-router` 和 `motion`；引了它的站点配置或类型的只有侧栏、导航、下拉刷新、评分标签和后台的两个小文件（逐个文件数的） |
| 取数 | 页面的 `loader` 都在调 `/api/site/*`，Glean 没有这些接口；网页进程还得通过 HTTP 调自己的接口，或者改成直接调函数 | 新写的页面按单进程来：同一个进程提供页面和接口，不用转发 |
| 能不能保持它的样子 | 能 | 能。样子来自样式变量和通用组件，这两样是原样带走的 |
| 代价 | 它的类型渗透在 75 个文件里，改的时候到处要动；以后也没法对照上游的改动 | 信息流的时间轴和卡片要自己重写一遍，第一版做不到它那么细（返回列表时恢复位置、预取、已读变灰） |

建议做法二。项目所有者中意的是它的样子，而样式变量和通用组件恰好是它最独立的部分。

## 4. 标注与评测

### 4.1 样本文件的格式

样本文件 `.data/gold.jsonl` 不进 Git；仓库里有两条示例（`industry/gold.example.jsonl`）。一行一条：

| 字段 | 含义 | 依据 |
|---|---|---|
| `caseId` | 唯一编号，重复会在读文件时报错 | `scripts/eval-tools.ts:13-30` |
| `material` | `title`、`originalTitle`、`publishedAt`、`sourceName`、`bodyZh`、`bodyOriginal` | `scripts/eval-selection-core.ts:14-21` |
| `sourceFacts` | `sourceKind`、`sourceTier`、`firstParty`、`language`、`sourceTags`。分级决定用哪个门槛，`sourceTags` 的第一个是板块 | `eval-selection-core.ts:22-30` |
| `samplingContext` | `benchmarkSplit`（`development` 或 `holdout`）和 `samplingStratum`（自己定的分组） | `eval-tools.ts:37-40` |
| `gold.decision` | `select`、`reject`、`either`；`either` 不计入指标 | `eval-selection-core.ts:8,32` |

空行和以 `//` 开头的行被跳过。整个文件先用 zod 校验一遍，有一行不对就不发任何请求（`eval-tools.ts:13-30`）。

工作区里实际的样本文件如下。它们不在提交里，是 2026-12-12 从所有者的工作目录读的，只统计了字段和数量，没有读条目的内容。

| 文件 | 条数 | 开发集和留出集 | 选和不选 |
|---|---|---|---|
| `.data/gold.jsonl` | 166 | 166 和 0 | 88 和 78 |
| `.data/gold-ai-usage.jsonl` | 55 | 37 和 18 | 9 和 46 |
| `.data/gold-bili-subtitle.jsonl` | 127 | 127 和 0 | 72 和 55 |
| `.data/gold-ai-usage.round1.jsonl` | 200 | 146 和 54 | 还没标 |

### 4.2 开发集和留出集怎么区分

靠 `samplingContext.benchmarkSplit` 这一个字段区分，评测脚本用 `--split development` 或 `--split holdout` 过滤（`eval-tools.ts:46-52`）。没有工具负责划分：两个生成标注单的脚本都把它写死成 `development`（`scripts/make-annotation-sheet.ts:97`，`scripts/make-board-annotation.ts:197`），留出集是手工标的，仓库里没找到负责划分的脚本。也没有机制阻止在留出集上调提示词，只有文档里的一句建议（`docs/selection.md:63`）。标注单是 Markdown 里的复选框，勾了是 `select`，没勾是 `reject`（`scripts/apply-annotations.ts:24-38`）。注释说标注单没提到的条目保持「两可」，但代码只是数了一下它们的个数，没有把决定改成 `either`（`:40-44`）。

### 4.3 两个脚本各做什么

| | `scripts/eval-selection.ts`（167 行） | `scripts/compare-score-models.ts`（189 行） |
|---|---|---|
| 做什么 | 每条样本走一遍线上的精选步骤：预筛，再用指定的每个模型打两次分，按信源分级的门槛判定，然后和人工标注比 | 同一批样本让几个模型各打几轮分，看分数稳不稳、分得开不开 |
| 输入 | 样本文件（默认 `.data/gold.jsonl`，最多 200 条），`--split`、`--models`、`--seed`、`--n` | 写死读 `.data/gold.jsonl`；每个板块取前 3 条选、3 条不选（`PROBE_PER_BOARD`，默认 6）；轮数和模型从命令行取 |
| 输出 | 每个模型一行：混淆矩阵、准确率、查准率、查全率、F1、覆盖率、完整准确率、token 用量；门槛从 20 到 90 每隔 2 分的扫描；判错的条目。完整报告写到 `.data/eval/`，并导入后台的 SelectBench | 每个模型的案例内极差（中位数和最差 3 条）、AUC、均分、最佳门槛和它的查准率与查全率；分板块的 AUC |
| 依据 | `eval-selection.ts:77-166`，`eval-selection-core.ts:79-134` | `compare-score-models.ts:34-35,81-91,120-189` |

四个做法值得照做：评测调的是线上那个函数本身，不是复制一份（`eval-selection-core.ts:1-2`）；两个分母，模型答出来的条目算准确率，全部决定性样本算覆盖率和完整准确率，失败的条目不会被从分母里藏掉（`eval-tools.ts:61-85`）；抽样带种子，同一个种子每次抽到同一批（`eval-tools.ts:46-52`）；重跑不花钱，提示词和输入没变时复用上一次的模型调用结果（`eval-selection.ts:7`）。

### 4.4 对 Glean 第 1 期验收意味着什么

| | 结论 | 原因 |
|---|---|---|
| 两个脚本 | 不能直接用 | 它们引的是 `@aihot/backend/editorial/analyze`，带着它的预筛、评分提示词、信源分级和板块门槛；结果记在 PostgreSQL 的回执表里；导入的 SelectBench 是它的后台页 |
| 样本格式、读文件和抽样 | 可以搬 | `eval-tools.ts` 里的 `parseCasesJsonl`、`sampleCases`、`binaryMetrics` 和 `eval-selection-core.ts` 里的指标函数是纯函数，一共 100 行左右。Glean 的样本去掉 `sourceTier` 和 `sourceTags`，加上信源和互动数据 |
| 「各取前 20 条数一数」 | 要新写，很短 | 两个脚本都没有这个指标。它的报告里每条样本有分数和标注（`eval-selection.ts:143-153`），但没有发布时间，要按 `caseId` 回样本文件里取。排序、取前 20 条、计数，二三十行 |

建议 Glean 自己写一个一百多行的评测脚本，照它的流程：读样本文件，按 `benchmarkSplit` 过滤，调 Glean 真正的模型判断函数，把每条的分数和发布时间写进报告文件，再算两种排序各取前 20 条的结果。有两点要注意：调提示词时只跑开发集，验收时才跑留出集（Glean 方案第 7 节）；LumenBrief 自己的 `gold.jsonl` 就是全部标成了开发集、留出集为空，Glean 生成标注单时就把划分写进去，不要靠事后手改。

## 5. 提示词版本

| 问题 | LumenBrief 的做法 | 依据 |
|---|---|---|
| 怎么实现 | 提示词是 `industry/prompts/*.md` 文件，支持 `{{name}}` 填值和 `{{> file}}` 引入别的文件。版本号是「文件名@哈希前 10 位」：把这一个提示词读到的所有文件的原文（引入的也算）排序后喂给 sha256。填进去的值不算在哈希里，所以改站名不会让所有结果失效 | `editorial/prompts.ts:63-83` |
| 什么时候生效 | 进程启动时读一次并缓存。改了文件要重启才生效，不是热改 | `prompts.ts:17-28` |
| 改了提示词，旧条目怎么办 | 不动。模型判断的结果记在条目的内容版本上，和提示词版本无关；没有代码会因为提示词变了去重排旧条目。要重判，得在后台对单条条目点「重跑」，带一个 `attemptTag`，算一次新的付费请求。按提示词版本批量重判的入口没有找到 | `editorial/analyze.ts:665-667`，`admin/content.ts:337-358`，`jobs/content.ts:246-256` |
| 每条结论记不记版本 | 记。`analyses.prompt_version` 是各个步骤版本拼起来的，`analyses.receipt_ids` 指向每一次模型调用；每次调用的 `receipts.request` 里存着当时的提示词版本，以及系统提示和用户输入的哈希 | `analyze.ts:57-67`，`providers/llm.ts:124-125`，`database/migrations/0001_core.sql:130-152,173-192` |
| 怎么不重复付费 | 每次调用有一个全库唯一的身份：服务、用途、模型、提示词版本、两个哈希、温度、输出上限和 `attemptTag` 拼起来的键。同样的请求第二次不发，直接用上次的结果；提示词一改，哈希变了，就是新的请求 | `providers/receipts.ts:184-186`，`llm.ts:124` |
| 在哪看 | 后台「模型与评测」页按用途、模型、提示词版本统计调用量；评测报告的 `meta` 里也带提示词版本 | `admin/models.ts:40`，`eval-selection.ts:160` |

对 Glean 的含义：方案里写的是「提示词存数据库，后台改完即生效」，和它不同，但按哈希定版本照样能用——存库时算一次 sha256 当版本号，每条模型判断记下用的是哪一版。Glean 的提示词里要带兴趣画像，画像一改，同一条条目的判断就可能变，建议把画像的哈希也算进版本号，或者单独记一列，否则「值得读」里会混着不同画像下的分数，事后分不清。

「值得读」按评分排序，旧条目的分数是旧提示词给的。LumenBrief 的做法是不重判，靠在同一批样本上评测来保证口径可比。Glean 如果希望改了提示词之后「值得读」的顺序跟着变，要自己加一个批量重判的操作。

## 6. B站 采集与字幕

| 项 | 已提交版本里的做法 | 依据 |
|---|---|---|
| 在哪跑 | 主要在 worker 里，信源的 `kind=bili`；`deploy/bili/` 的 Python 脚本降为兜底，默认停跑 | `packages/backend/src/sources/bili/index.ts:1-7`，`deploy/bili/README.md:5-6` |
| 搜索 | 匿名请求 `search/all/v2`，排序只支持 `pubdate`、`click`、`totalrank`，没有时间范围参数。逐个关键词搜，按 bvid 合并，再按 96 小时的时间窗过滤 | `sources/bili/search.ts:59-67`，`index.ts:89-122` |
| 互动数据 | 从搜索结果里取播放、点赞、收藏、评论、弹幕，放进 `raw.stats`，只用来排序 | `search.ts:16,48-54`，`index.ts:145` |
| 字幕 | 用 `pagelist` 取第一 P 的 `cid`，用 `player/wbi/v2`（WBI 签名，必须带登录 cookie）取字幕轨的地址，再去 CDN 取字幕 JSON，拼成一句一行的纯文本。字幕不足 300 字的跳过。字幕就是 `bodyText` | `sources/bili/subtitle.ts:11-13,35-76`，`index.ts:129-146` |
| 登录态 | 只读 `SESSDATA`、`bili_jct`、`DedeUserID`、`buvid3` 四个值，不写进日志；开跑前先确认登录还有效 | `index.ts:24,30-45,112-115` |
| 节流 | 共用一个每秒一次的节流器；请求带浏览器的 UA、Referer 和语言 | `index.ts:17-21,57-65,87` |

和 Agent-Reach 比：两边取字幕的办法相同，都是 WBI 签名、同一个播放器接口、同样的四个 cookie（`/home/myx/Projects/Agent-Reach/agent_reach/native/bilibili.py:76,337-385,486-498`，这次只看了函数清单）。Agent-Reach 的搜索已经支持排序和时间范围（Glean 方案第 9 节），LumenBrief 这里还不支持。所以搜索和字幕都不必从它那里拿，值得带走的是四个小做法：开跑前先确认登录有效，过期就整轮不跑（`index.ts:112-115`）；「没有字幕」当正常结果，「接口返回错误码」才当失败，有字幕的一条都没有而且有失败，就把整次采集记为失败，不静默返回空（`subtitle.ts:3-7`，`index.ts:152-155`）；每秒一次的节流（`index.ts:57-65`）；兜底脚本里的排序公式 `(3×投币 + 2×收藏 + 点赞) ÷ max(播放, 1000)` 和「互动前 2 条加最新 1 条」的取法（`deploy/bili/collect.py:303-313`，`deploy/bili/README.md:136-146`），Glean 方案说不做倍数计算，这一条只留作以后的参考。

## 7. 许可证与署名

- **MIT 要求保留的东西**：所有副本或实质部分里，都要带上版权声明和许可声明（`LICENSE:12-13`）。放到 Glean 上：带走的每个文件里，或者 Glean 自己的 `LICENSE`、`NOTICE` 里，要有 `Copyright (c) 2026 数字生命卡兹克` 和完整的 MIT 许可文本。MIT 不要求公开源码，也不要求在界面上署名。
- **`NOTICE` 的要求**：AIHOT 这个名字和标志不在 MIT 范围内，要用自己的名字和标志（`NOTICE:1-4`）。LumenBrief 自己也是这么做的：站名写在 `site/site.ts:24`，标志是自己画的（`site/brand/Logo.tsx:5-21`，`site/brand/logo.svg`），README 写明「本站不用它们」（`README.md:44`）。
- **Glean 借鉴前端时怎么做**：
  1. 带走 `app.css`、`components/`、`features/admin/` 和后台布局时，在 Glean 的 `LICENSE` 或 `NOTICE` 里写明出处（LumenBrief，提交 `e0a573d`，上游是 AIHOT）、上游的版权行和 MIT 全文。
  2. 不要带 `site/brand/` 和 `assets/` 里的图标与字体。字体 Noto Sans SC 是另一份许可（SIL OFL 1.1，`NOTICE:8`）；它的字体栈本来就是系统字体（`app.css:24`），Glean 直接用系统字体。
  3. 代码里带 `aihot` 的内部名字（包名 `@aihot/*`、环境变量 `AIHOT_*`、浏览器存储的键 `aihot-theme`、CSS 动画名 `aihot-*`）不是对外的名称。在 `docs/`、`_bmad-output/` 和锁文件之外，大写的 `AIHOT` 只出现在 `NOTICE`、`README.md`、`CONTRIBUTING.md`、`SECURITY.md`、`AGENTS.md`、issue 模板和一个测试里，`site/` 和 `apps/web` 里没有。要带走的文件里，这类名字是 `app.css` 中 38 行动画名（`app.css:356-385`）和十来行 `@aihot/...` 的导入，改成 Glean 自己的更干净。
  4. `NOTICE` 自首次提交以来没有改过，`LICENSE` 最后一次改动在 2026-10-03（提交 `1ca5d6d`），两份文件里的版权行都只有上游作者。LumenBrief 自己加的那部分代码归谁、要不要另加一行，由项目所有者决定。

## 没有核实的

- 限流（`INGEST_RATE_LIMIT`）和「令牌不足 16 位被拒」只读了代码。实测时为了连续发请求，把限流设成了 0。
- 信源停用时推送回 409、发布时间解析不了时怎么处理、内容变了会生成新版本并重新排队：只读了代码和它的测试，没有发请求验证。
- 把网页改成单页应用模式之后能不能当静态文件托管：没有试。现在的配置是服务端渲染，产物里没有 `index.html`。
- 信息流在浏览器里的交互（翻页、预取、恢复位置）只读了代码。依赖浏览器的那些测试因为缺系统库没有跑通，页面也没有在浏览器里实际打开看过，所以对它的样子只有读样式代码的了解。
- SelectBench 的后台页只看了路由和导入的函数，没有细读页面。
- `tests/backup.test.ts` 第二次运行为什么超时，没有查明。
- `.data/` 下的样本文件只统计了字段和数量；留出集是怎么划出来的，没有找到脚本。
- 未提交的 62 项改动没有评估，其中有「调模型前按互动数据筛选」和 B站 搜索的改动，可能正是 Glean 关心的。
- Agent-Reach 的 B站 模块只看了函数清单，没有逐行对比；看的是 `/home/myx/Projects/Agent-Reach` 工作区里的文件，没有核对它的提交号。
- README 里的两处数字和数出来的不一样（提示词 40 份对 39 份，测试文件 171 个对 188 个），原因没有查。

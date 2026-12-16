# 手机 App 方案（Android · Expo / React Native）

2026-12-16 定：做真 App，选方案 B（React Native），要原生体验；只做 Android 先。
手机端 UI 参考 `coder-agency-brain` 里的 `mobile-app-builder` 人设（平台惯例、触摸、性能），
上线前评审用 `ui-finish-gate-reviewer`。

## 决策

- **技术栈**：Expo SDK 58（React Native 0.88）+ TypeScript + expo-router（文件路由），
  放在本仓库 `mobile/` 下（独立 package.json，不进根 npm test/typecheck；根 tsconfig 排除 `mobile`）。
- **连云端**：`http://101.35.46.3:8791`，登录用口令换会话令牌（和网页 cookie 同一套 HMAC）。
- **不照搬网页**：手机卡片重新排版（不做桌面侧栏/胶囊筛选那一套），筛选进底部弹层、搜索在顶部；
  底部 Tab 4 个（情报 / 精选 / 稍后读 / 落选）；触控目标 ≥44dp；下拉刷新；系统深浅色跟随。
- **点标题打开源平台 App**（深链），详情页也提供「打开原文」。
- iOS 暂不做（需 Mac 打包），代码用 RN 通用组件，以后可加。

## 为什么不复用网页

桌面网页的视觉和交互是给宽屏的（侧栏、多列、横排筛选胶囊）。手机上要的是：
大标题顶栏、底部 Tab、紧凑单列卡片、拇指可达的操作、原生滚动与手势。
RN 直接调 HTTP API，不复用 React Router / Tailwind 组件。

## 服务端要补的东西（#40）

- `POST /api/auth/login`：`{password}` → `{token, expiresAt}`；口令错 401；未设 `APP_PASSWORD` 时 `{token: null}`。
  `token` 就是 cookie 里 `glean_session` 的值（`exp.sig`，30 天），app 存 SecureStore，之后每个请求带
  `Authorization: Bearer <token>`。
- 会话校验允许 Bearer 会话令牌（现有：cookie 或 Bearer `INGEST_TOKEN`）。
- `GET /api/feed` 增加 `view=saved`（稍后读），复用 `readSavedFeed`。
- 其余复用：`GET /api/feed?view=fresh|liked|rejected|saved&topicId=&tagId=&q=`（返回 `{items, topics}`）、
  `GET /api/items/:id`（含 content/transcript/judgment 等）、`POST /api/items/:id/read`、
  `POST /api/items/:id/bookmark`、`POST /api/items/:id/feedback` `{verdict, reason?}`。
- 全量列表一次返回（500 条 ≈ 1MB JSON），先不分页；列表渲染用 FlashList 或 FlatList 优化，以后再说分页。

## App 结构（#41 先做能跑的最小闭环）

```
mobile/
  app/_layout.tsx         根 Stack + 主题 Provider（useColorScheme + 配色 tokens）
  app/login.tsx           口令登录页
  app/(tabs)/_layout.tsx  底部 Tab：情报 / 精选 / 稍后读 / 落选
  app/(tabs)/index.tsx    情报（按采集日分组，今天/昨天/日期）
  app/(tabs)/worth.tsx    精选（view=liked）
  app/(tabs)/saved.tsx    稍后读（view=saved）
  app/(tabs)/rejected.tsx 落选（view=rejected）
  app/item/[id].tsx       详情
  src/api.ts              baseUrl、token 存取（SecureStore）、fetch 封装、401 → 登录页
  src/theme.ts            颜色 tokens（与网页同色，见下）
  src/deeplink.ts         item.url → 平台 scheme / 回落 URL
  src/components/…        FeedCard、DaySection、ScoreBadge、FilterSheet、SearchBar
```

### 配色（跟网页版一致）

浅色：bg `#faf9f6`、卡片 `#ffffff`、正文 `#202a30`、次要 `#5b6a70`、线 `#e6e1d7`、强调 `#176b75`、已读底 `#f0ede4`。
深色：bg `#13191c`、卡片 `#1a2226`、正文 `#e7eceb`、强调 `#12ccd8`、已读底 `#0f1619`、已读字 `#b3bfbf`。

### 卡片（情报）

- 未读白卡 / 已读换底色（`--read-bg`），和网页一致的语义。
- 标题：17–18sp 半粗，最多 2 行；**点标题 → 深链打开源平台 App**（同时标已读，本地乐观更新底色）。
- 卡片其他区域：进详情（详情加载时标已读）。
- meta 一行小字：来源 · 作者 · 时间 · 分数（百分制整数，≥75 用强调色，没有分数不显示）。
- 推荐理由：1–2 行，`ink-3`；没有就不显示。
- 按采集日分组（北京时间的 `firstSeenAt` 日期）：今天 / 昨天 / 月日。

### 深链

| 来源 | 判断 | 打开 |
|---|---|---|
| B站 | host 是 bilibili.com，路径含 `BV…` | `bilibili://video/BVxxxx` |
| X | host 是 x.com/twitter.com，路径含 `/status/<id>` | `twitter://status?id=<id>` |
| 公众号 | host 是 mp.weixin.qq.com | 没有可靠直达深链：用系统浏览器打开 |
| 其他 | — | 系统浏览器打开原 URL |

用 `Linking.openURL`，失败（没装对应 App）回落浏览器 URL。Android 11+ 需要 `<queries>` 声明
（`Linking.canOpenURL` 才准），报错就 catch 回落。

### 构建 / 安装

- 本机工具：JDK 21、Android SDK（`~/Android/Sdk`，现只有 platform 34 / build-tools 34.0.0，缺的用
  cmdline-tools 的 sdkmanager 或让 Gradle 自动下）、gradle、adb 连着测试机
  `22041211AC`（Redmi，Android 13 / API 33，1080×2400）。
- `npx expo prebuild -p android` → `cd android && ./gradlew assembleDebug` → `adb install -r`。
- 明文 HTTP：需要 `usesCleartextTraffic: true`（expo-build-properties 或 app.json）。
- 服务器地址：默认 `http://101.35.46.3:8791`，放在常量里（登录页可以留个「服务器」入口改，以后再说）。

## 里程碑

1. **#40 服务端**：app 登录接口 + Bearer 会话 + `view=saved`。
2. **#41 App 骨架**：Expo 工程 + 主题 + 登录 + 情报列表 + 卡片 + 深链 + 已读 + 底部 Tab（含精选/稍后读/落选列表）。装测试机实测。
3. **#42 App 细节**：详情页完整（正文/字幕/要点/反馈/收藏）、搜索、筛选底部弹层、下拉刷新、空态/加载/错误态。
4. **#43 打包**：图标/splash、release APK 签名（debug key 先用）、装机。

## 验证方式

- 服务端：`npm test`（新增接口测试）、typecheck、build。
- App：#41 起要求能在测试机上真跑：登录 → 看到情报列表 → 点标题拉起 B站/X app → 已读底色变化 → 进详情 → 收藏/反馈。
  （真机截图/录屏由执行器给，大脑再抽查 API 日志。）

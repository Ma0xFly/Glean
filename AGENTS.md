# Glean

个人情报站：从几个信源里找出互动和讨论不错、但你自己没刷到的知识分享和闲聊。

- spec 是 GitHub issue #1（https://github.com/Ma0xFly/Glean/issues/1），拆出来的 ticket 是它的子 issue。用词以根目录的 `GLOSSARY.md` 为准。
- `docs/方案-v1.md` 是早期框架稿，与 spec 冲突时以 spec 为准。调研文档在 `docs/` 下，文件名以「调研-」开头。

## 开发约定（给实现 ticket 的 agent）

- 按 ticket 的 issue 和 spec 做，issue 下「统筹者追加」的评论也要读。一次做一批 ticket 时用 `implement-spec` 技能，只做一张时用 `implement` 技能；测试按 spec「测试决定」里的三个接缝来写，不测内部实现。
- 进入一个新的 worktree 后先运行 `npm ci`。`gh` 访问 GitHub 偶尔报 `EOF`，隔几秒重试即可。
- 代码根是你被指派的 worktree，所有命令先进入这个目录。不要改 `/home/myx/Projects/Glean` 主仓库，也不要改别的 worktree。
- 提交只做在你所在的 ticket 分支上。不要 push，不要合并到别的分支，不要动 `main` 和 `integration/*`。
- 依赖已经装齐，不要新增依赖。不用 sudo，不安装系统包，不碰 `~/.hermes`、`~/.omp`。
- 测试不调用真实的模型、B站、X、公众号接口，用本机的假接口代替。
- 令牌和密钥只放在 `.env`（不提交），不要写进代码、日志、issue 评论。
- 数据库的迁移列表只追加、不修改已有的段落；表结构已经在 ticket 01 里一次定好，尽量不改。
- 文件数量尽量少，按职责分文件。中文注释写「为什么这样做」和「边界条件」，不复述代码。
- 命令：`npm test`、`npm run typecheck`、`npm run build`、`npm start`。
- 做完后在 ticket 的 issue 下评论：改了什么、验收命令和退出码、没把握的地方。

## Agent skills

### Issue tracker（issue 跟踪）

Issue 和 spec 存放在本仓库的 GitHub Issues（`Ma0xFly/Glean`），一律用 `gh` CLI 操作。见 `docs/agents/issue-tracker.md`。

### Triage labels（分诊标签）

五个默认分诊标签原样使用：`needs-triage`、`needs-info`、`ready-for-agent`、`ready-for-human`、`wontfix`。见 `docs/agents/triage-labels.md`。

### Domain docs（领域文档）

单上下文：仓库根目录一个 `GLOSSARY.md`（术语表），决策记录放 `docs/adr/`（还不存在，第一次用到时再创建）。见 `docs/agents/domain.md`。

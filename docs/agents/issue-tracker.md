# Issue tracker：GitHub

> 本文是 `setup-matt-pocock-skills` 种子模板的中文版（用户要求文档用中文）。技能要按原样匹配的内容保持不变：命令、标签名、`PRs as a request surface: no.` 这类标志行。
>
> 本仓库的补充约定：issue、spec、ticket 的标题和正文一律用中文。本机访问 GitHub 偶发 `EOF`，是间歇性的：重试几次再下结论，不要据此判定 GitHub 不可达。

本仓库的 issue 和 spec 存放在 GitHub Issues。所有操作都用 `gh` CLI。

## 约定（Conventions）

- **新建 issue**：`gh issue create --title "..." --body "..."`。多行正文用 heredoc。
- **读取 issue**：`gh issue view <number> --json number,title,body,labels,comments`。
- **列出 issue**：`gh issue list --state open --json number,title,body,labels,comments --jq '[.[] | {number, title, body, labels: [.labels[].name], comments: [.comments[].body]}]'`，按需加 `--label` 和 `--state` 过滤。
- **把 issue 挂到父 issue 之下（子 issue）**：`gh issue create --parent <parent> ...`，或事后再执行 `gh issue edit <parent> --add-sub-issue <child>`（`gh` 2.94+）。旧版 `gh`：`gh api --method POST repos/<owner>/<repo>/issues/<parent>/sub_issues -F sub_issue_id=<child-db-id>`（数据库 id，取法见下文**阻塞关系**）。用不了子 issue 时，在子 issue 正文顶部写一行 `Part of #<parent>`。
- **阻塞关系（Blocking）**：用 GitHub **原生的 issue 依赖**，这是权威的、在网页上可见的表示。加一条边：`gh issue create --blocked-by <n>,<n> ...` 或 `gh issue edit <child> --add-blocked-by <blocker>`（`gh` 2.94+）。旧版 `gh`：`gh api --method POST repos/<owner>/<repo>/issues/<child>/dependencies/blocked_by -F issue_id=<blocker-db-id>`，其中 `<blocker-db-id>` 是阻塞方的数字**数据库 id**（`gh api repos/<owner>/<repo>/issues/<n> --jq .id`，_不是_ `#number`，也不是 `node_id`）。用不了依赖关系时，退回到在子 issue 正文顶部写一行 `Blocked by: #<n>, #<n>`。所有阻塞方都关闭后，这张 ticket 才算解除阻塞。
- **统计未关闭的阻塞方**：`gh api repos/<owner>/<repo>/issues/<n> --jq .issue_dependencies_summary.blocked_by`（只算未关闭的阻塞方；0 表示可以开工）。`gh issue view <n> --json blockedBy` 会把已关闭的阻塞方也列出来，要过滤：`--jq '[.blockedBy.nodes[] | select(.state == "OPEN")] | length'`。
- **在 issue 上评论**：`gh issue comment <number> --body "..."`
- **添加 / 移除标签**：`gh issue edit <number> --add-label "..."` / `--remove-label "..."`
- **关闭**：先用 `gh issue comment <number> --body "..."` 写明原因，再 `gh issue close <number>`。对已经关闭的 issue 执行 `gh issue close --comment` 会丢掉评论，而且退出码仍是 0。

仓库从 `git remote -v` 推断；在克隆目录里运行时 `gh` 会自动完成这一步。

只往用户自己的仓库里提 issue。除非用户是 `mattpocock/skills`（这套技能的来源仓库）的所有者，否则绝不往那里提 issue。在 fork 里，`gh` 可能默认指向上游父仓库，所以每次会话第一次 `gh issue create` 之前，先用 `gh repo view --json nameWithOwner` 确认目标；如果不是用户的仓库，要向用户确认。

## Pull request 是否作为分诊入口

**PRs as a request surface: no.** _（如果本仓库把外部 PR 当作功能请求，把这一行改成 `yes`；`/triage` 读这个标志。）_

设为 `yes` 时，PR 和 issue 走同一套标签和状态，命令换成对应的 `gh pr` 版本：

- **读取 PR**：`gh pr view <number>`，然后 `gh pr view <number> --comments`（不在 TTY 里时，`--comments` 只打印评论，不打印正文），看改动用 `gh pr diff <number>`。
- **列出待分诊的外部 PR**：`gh api --paginate 'repos/{owner}/{repo}/pulls?state=open' --jq '.[] | select(.author_association | IN("OWNER","MEMBER","COLLABORATOR") | not) | {number, title, author: .user.login, author_association, labels: [.labels[].name]}'`。
- **评论 / 打标签 / 关闭**：`gh pr comment`、`gh pr edit --add-label` / `--remove-label`、`gh pr close`。

GitHub 的 issue 和 PR 共用一套编号，所以光看 `#42` 分不清是哪个：先用 `gh pr view 42`，不行再用 `gh issue view 42`。

## 技能说「发布到 issue tracker」时

新建一个 GitHub issue。

## 技能说「取回相关的 ticket」时

按上文**读取 issue** 的方式读取。

## Wayfinding 操作

供 `/wayfinder` 使用。**地图**是一个单独的 issue，**子** issue 是它的 ticket。

- **地图（Map）**：一个打了 `wayfinder:map` 标签的 issue，正文是「笔记 / 目前已定的决策 / 迷雾」三部分。`gh issue create --label wayfinder:map`。
- **子 ticket**：作为 GitHub 子 issue 挂到地图上的 issue（见**把 issue 挂到父 issue 之下**）。没开启子 issue 时，把子 issue 加进地图正文的任务列表，并在子 issue 正文顶部写 `Part of #<map>`。标签：`wayfinder:<type>`（`research`/`prototype`/`grilling`/`task`）。被认领后，ticket 指派给负责推进的开发者。
- **阻塞关系**：见「约定」里的**阻塞关系**。
- **前沿查询**：列出地图下未关闭的子 issue（`gh issue list --state open`，范围限定在地图的子 issue / 任务列表内），去掉还有未关闭阻塞方的（见**统计未关闭的阻塞方**，或 `Blocked by` 行里仍有未关闭的 issue）和已有指派人的；按地图里的顺序取第一个。
- **认领（Claim）**：`gh issue edit <n> --add-assignee @me`，这是会话里的第一次写操作。
- **解决（Resolve）**：`gh issue comment <n> --body "<answer>"`，然后 `gh issue close <n>`，再在地图的「目前已定的决策」里追加一条上下文指引（要点加链接）。

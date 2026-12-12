# Glean

spec 在 GitHub issue #1（https://github.com/Ma0xFly/Glean/issues/1），用词以根目录的 `GLOSSARY.md` 为准。`docs/方案-v1.md` 是早期框架稿，与 spec 冲突时以 spec 为准。

项目目前只有计划，还没有开工：用户明确说「开工第几期」之前，不派任务、不写代码。

## Agent skills

### Issue tracker（issue 跟踪）

Issue 和 spec 存放在本仓库的 GitHub Issues（`Ma0xFly/Glean`），一律用 `gh` CLI 操作。见 `docs/agents/issue-tracker.md`。

### Triage labels（分诊标签）

五个默认分诊标签原样使用：`needs-triage`、`needs-info`、`ready-for-agent`、`ready-for-human`、`wontfix`。见 `docs/agents/triage-labels.md`。

### Domain docs（领域文档）

单上下文：仓库根目录一个 `GLOSSARY.md`（术语表），决策记录放 `docs/adr/`（还不存在，第一次用到时再创建）。见 `docs/agents/domain.md`。

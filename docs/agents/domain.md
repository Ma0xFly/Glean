# 领域文档（Domain Docs）

> 本文是 `setup-matt-pocock-skills` 种子模板的中文版（用户要求文档用中文）。文件名、技能名和命令保持原样。

工程技能在浏览代码库时，应该怎样使用本仓库的领域文档。

## 动手浏览之前，先读这些

- 仓库根目录的 **`GLOSSARY.md`**；或者
- 根目录的 **`GLOSSARY-MAP.md`**（如果存在）：它指向每个上下文各自的 `GLOSSARY.md`。读其中与当前话题相关的每一份。
- **`docs/adr/`**：读与你要改动的区域有关的 ADR。多上下文仓库里，还要看 `src/<context>/docs/adr/` 下该上下文自己的决策。

这些文件有缺的，**直接继续，不要声张**。不要指出它们不存在，也不要建议预先创建。`/domain-modeling` 技能（通过 `/grill-with-docs` 和 `/improve-codebase-architecture` 进入）会在术语或决策真正定下来时才创建它们。

## 文件结构

单上下文仓库（大多数仓库）：

```
/
├── GLOSSARY.md
├── docs/adr/
│   ├── 0001-event-sourced-orders.md
│   └── 0002-postgres-for-write-model.md
└── src/
```

多上下文仓库（根目录有 `GLOSSARY-MAP.md`）：

```
/
├── GLOSSARY-MAP.md
├── docs/adr/                          ← 全局决策
└── src/
    ├── ordering/
    │   ├── GLOSSARY.md
    │   └── docs/adr/                  ← 该上下文自己的决策
    └── billing/
        ├── GLOSSARY.md
        └── docs/adr/
```

## 使用术语表里的词汇

当你的输出要给某个领域概念起名时（issue 标题、重构方案、假设、测试名），用 `GLOSSARY.md` 里定义的那个术语。不要漂移到术语表明确要求避免的同义词上。

你要用的概念还不在术语表里，这是一个信号：要么你在发明项目并不使用的说法（重新考虑），要么术语表确实有缺口（记下来，交给 `/domain-modeling`）。

## 指出与 ADR 的冲突

如果你的输出与已有 ADR 相矛盾，要明确说出来，而不是悄悄覆盖：

> _与 ADR-0007（event-sourced orders）相矛盾，但值得重新讨论，因为……_

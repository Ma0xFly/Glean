# Agent-Reach：三处搜索的改进（为 Glean 第 0C 期）

## 背景（你看不到之前的对话，这里是你需要的全部）

Agent-Reach 是一个命令行工具（命令名 `agent-reach`），让 agent 搜索和读取 X、B站、YouTube 等平台的内容，输出永远是 JSON。

另有一个个人项目要用它按"热度和讨论度"找内容：先用关键词搜索，让平台按热度排序，再用每条结果自带的互动数据（点赞、评论、收藏）设定范围。现在有三处不支持，需要你改。**改动都很小，不要重构，不要改变现有调用的行为。**

工作目录：`/home/myx/Projects/Agent-Reach`（Git 仓库）。

开工前先执行 `git status` 和 `git log --oneline -5`。注意：工作区里有一个**未提交的修改** `改造计划.md`，那是仓库主人自己的文件，**不要修改它，也不要把它加进任何提交**。

从当前分支新建分支 `glean-0c`，在其上工作。**只允许本地提交，不要 push。**

先读 `CONTRIBUTING.md`，再读下面这些代码：

- `agent_reach/native/bilibili.py` 里的 `search_videos`（约第 387 行）和 `search`（约第 848 行）
- `agent_reach/native/_items.py` 里的 `search_item`（约第 79 行）
- `agent_reach/channels/bilibili.py` 里 `search` 动作的参数定义（约第 119 行）
- `agent_reach/channels/youtube.py` 里的 `_ytdlp_search`（约第 309 行）
- `agent_reach/channels/twitter.py` 整个文件
- `tests/test_native_bilibili.py`、`tests/test_bilibili_native_channel.py`、`tests/test_channels.py`（看现有测试怎么写）

## 重要：这个仓库就是本机正在使用的版本

本机的 `agent-reach` 命令直接运行这个目录里的代码。其他程序正在用它，所以：

- **不传新参数时，行为必须和现在完全一样**（命令、输出字段都不变）。
- 每改完一处就运行一次相关测试，不要等全部改完再测。

## 改动一：B站 搜索支持排序和时间范围

接口 `x/web-interface/wbi/search/type` 已经在用，它本身支持两个参数：

- `order`：`totalrank`（综合，默认）、`click`（最多播放）、`stow`（最多收藏）、`scores`（最多评论）、`pubdate`（最新发布）。
- `pubtime_begin_s`、`pubtime_end_s`：Unix 时间戳，限定发布时间范围。

我已经在 `search_videos` 的基础上用同样的签名方式试过：加 `order=stow`、`scores`、`pubdate` 后，返回的结果顺序明显不同（前 10 条与默认排序只有 1 到 2 条重合）。时间范围参数我没有在带签名的情况下试过，需要你验证。

要做的：

1. `search_videos` 增加两个可选参数 `order` 和 `days`。传了 `days` 时，`pubtime_begin_s` 设为"当前时间减去 days 天"，`pubtime_end_s` 设为当前时间。不传时不加这两个参数。
2. 命令行增加 `--order <值>` 和 `--days <天数>`，只对 `search` 动作有效。`--order` 的值限定为上面五个之一，传了别的值要报出清楚的错误。`--days` 必须是正整数。
3. **传出互动数据。** 现在每条结果的 `raw` 里只有 `play`。接口返回的每一行还有 `like`、`favorites`、`review`（评论数）、`danmaku`（弹幕数），把它们加进 `raw`，字段名保持 `like`、`favorites`、`review`、`danmaku`，值为空或不是数字时不要加这个字段。这是对输出的一处增加，不影响已有字段。
4. 在列出命令参数的文档里补上这两个参数（用 `agent-reach channels` 能看到的帮助文本，以及仓库里说明 B站 搜索用法的 README 和技能文档），只改相关的那一两行。

## 改动二：YouTube 搜索支持按播放量排序

现在 `_ytdlp_search` 用的是 `ytsearch<数量>:<关键词>`，只有平台默认排序。

要做的：

1. `search` 动作增加可选参数 `--sort views`。传了它，就改为让 yt-dlp 读取搜索结果页 `https://www.youtube.com/results?search_query=<关键词>&sp=CAM`（`sp=CAM` 是"按播放量排序"），仍然用 `--flat-playlist --dump-json`，数量用 `--playlist-end` 限制。这个链接有人实测可用；如果你发现 yt-dlp 读这个链接有问题，可以换一种实现，但要在报告里说明。
2. 返回的每条结果 `raw` 里要有 `view_count`（现在 `_flat_video_item` 已经带了，确认按播放量排序时也有）。
3. **查清时间范围能不能用**：YouTube 的筛选条件用 `sp` 参数编码，"按播放量排序"和"限定上传时间"可能不能同时生效。请实际试一下（例如本周、本月）。如果两者能组合，就增加 `--days` 或 `--period` 参数；不能组合就不要加，在报告里写明试了什么、结果是什么。
4. 更新命令参数的帮助文本和相关文档。

## 改动三：X 搜索传出互动数据

X 这条通道在本机目前不能用（浏览器里没有登录 X），所以这一项**不能用真实数据验证**，只做代码层面能确认的部分。

要做的：

1. **确认搜索语法原样传递。** 读 `agent_reach/channels/twitter.py` 和它调用的 opencli 封装，确认 `agent-reach twitter search "<关键词> min_faves:100"` 里的查询串没有被拆开、转义或改写。如果发现中间有改写，改成原样传递；如果没有，在报告里写明依据（文件和行号）。
2. **传出互动数据。** 查清 opencli 返回的推文数据里有没有点赞、转推、回复的计数，以及现在封装时丢弃了哪些字段。如果有这些计数，把它们加进每条结果的 `raw`，字段名用 `like_count`、`retweet_count`、`reply_count`；取不到的字段不加。
3. 写一个不联网的测试：用一份模拟的 opencli 推文数据作为输入，断言这三个字段出现在 `raw` 里。模拟数据的字段名按 opencli 实际返回的来写，查它的源码或文档确认，不要凭空猜。

## 测试要求

不联网的测试，仿照现有测试的写法（把网络请求函数替换成返回预设数据的假函数）：

- B站：传 `order` 和 `days` 时，请求参数里有对应的值；不传时没有这两个参数。每条结果的 `raw` 里有 `like`、`favorites`、`review`。`--order` 传了无效值时返回错误而不是崩溃。
- YouTube：传 `--sort views` 时读取的是带 `sp=CAM` 的链接；不传时仍然用 `ytsearch`。
- X：上面第 3 条要求的模拟数据测试。

## 验收命令

由你自己执行，把真实输出和退出码写进报告：

```bash
cd /home/myx/Projects/Agent-Reach
.venv/bin/pytest -q
.venv/bin/ruff check agent_reach tests
```

然后用真实数据验证 B站 和 YouTube（这两个不需要登录）：

```bash
agent-reach bilibili search "Claude Code 教程" --limit 10 > /tmp/bili-default.json
agent-reach bilibili search "Claude Code 教程" --limit 10 --order stow --days 30 > /tmp/bili-stow.json
agent-reach bilibili search "Claude Code 教程" --limit 10 --order scores --days 30 > /tmp/bili-scores.json
agent-reach youtube search "omarchy" --limit 10 --sort views > /tmp/yt-views.json
```

对照标准（请逐条核对并写进报告）：

- `bili-stow.json` 和 `bili-default.json` 的前 10 条里，相同的视频不超过 3 条。
- `bili-stow.json` 里每条的发布时间都在最近 30 天内，`raw` 里有 `like`、`favorites`、`review`。
- 不带新参数的 `bili-default.json` 与改动前的输出结构一致（`raw` 里只是多了几个字段）。
- `yt-views.json` 返回成功，每条 `raw` 里有 `view_count`。

X 不要用真实数据运行（本机没有登录）。

## 约束

- 不新增第三方依赖，不升级现有依赖。
- 不修改 `改造计划.md`，不把它加入提交。
- 不改写已有的英文注释；新写的注释用中文，写"为什么这样做"和"边界条件"，不要复述代码。提交说明按 `CONTRIBUTING.md` 的要求用英文。
- 不改 `vendor/` 下的第三方代码。
- 不 push，不改写 Git 历史。

## 最终报告

用中文简短说明：

1. 改了哪些文件的哪些位置。
2. `pytest` 和 `ruff` 的结果（通过数、失败数、退出码）。
3. B站 和 YouTube 真实运行的对照结果，逐条写明是否达到标准，并给出关键数字。
4. YouTube 的时间范围能不能和排序组合，依据是什么。
5. X 的搜索语法是否原样传递（文件和行号），互动数据字段是否加上；没有做到的部分写明原因。
6. 你做的、这份任务书没有写明的决定。

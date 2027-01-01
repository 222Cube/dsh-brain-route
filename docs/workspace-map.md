# 工作区地图（v0.11.0）

BR 的记忆分区能记住「聊过什么」，但原来不知道「这段记忆产出或使用了哪些文件」。
工作区地图补上这层：把**文件**和 **BR 区 / 子区 / 记忆树主题 / 会话**以本地账本连起来，
并在记忆被召回时同步记下用到的文件。仍然不调模型、不联网、不存文件内容。

## 存哪里

| 位置 | 内容 |
| --- | --- |
| `.brain-route/memory/workspace-map.json` | 机器账本（真相）；与 `notes.json` 同目录，自动创建，git-ignored |
| `0_工作区地图.md`（工作区根） | 人看的视图。BR 只维护 `<!-- BR:WORKSPACE-MAP:START -->` 与 `END` 之间那段；标记外的手写内容不动 |

文件记录的主要字段：

- `path`（工作区相对路径）、`name`、`dir`、`ext`
- `size`、`mtime`、`exists`、`kind`（file / dir / missing）
- `firstSeen`、`lastSeen`、`lastRole`、`lastRegion`、`lastSubtopic`
- `roles`：产出 / 修改 / 使用 / 删除 / 移动 / 提及 的次数
- `regions`：每个 BR 区各看到过几次、最后角色、首末时间
- `topics`：记忆树主题**候选**（`candidate: true`，关键词匹配）
- `sessions`：最近 24 个会话短记录（`sid`、`role`、`tool`、`at`、`region`、`subtopic`）
- `recall`：被记忆召回次数（`brief` / `tree` / `hot` / `tool`）与最近一次时间
- `activity`：按 UTC 日的使用计数（`YYYY-MM-DD` → 次数），用于算权重
- `weight`：运行时算出的权重（不落盘），见下面「权重」
- `summary`、`tags`、`noteId`：显式工作笔记的结论（自动观察不会覆盖）

## 什么时候记

1. **成功的文件工具调用**（与 `notes.json` 同一个 `tools/post-execute` 钩子）：
   - `write` / `create` / `apply_patch` 新增 → 产出；`edit` / `apply_patch` 更新 → 修改；
   - `read`、`read_image` → 使用；`delete` → 删除；`move` / `rename` → 移动。
   - 同时记下当时的 BR 区、子区和会话 id，并用 `fs.stat` 更新大小、mtime、是否存在。
2. **`brain_route_note save`**（`kind=file`）：把显式写的路径、摘要、标签收进地图，角色为「提及」。
3. **记忆简报**：简报里会多一小节
   `region files (work; produced/used by that memory):`，列出当前区最近产出/使用过的
   文件（最多 4 个，受同一个 `memoryBriefMaxChars` 总预算限制）。**只有真正注入简报的那几行**
   才会被标为 `brief` 召回，被预算挤掉的不算。
4. **热点记忆**：热点区仍由 `.brain-route/memory/usage.json` 计算。`workspace_map action=hot`
   返回热点区和它们的文件，并把返回的文件标为 `hot` 召回；当热点区成为当前路由区时，
   它的文件也会出现在简报的 `region files` 里。
5. **记忆树**：`memory_tree` 的 `search` / `open` 返回的卡片会附带 `files` 字段。
   关联走**真实会话短号**：分块的 `source.file`（如 `2026-12-31_11111111.md`）对到会话 id，
   再查地图里这个会话碰过的文件；查不到不硬配。成功返回的文件标为 `tree` 召回。
   主题卡片会汇总其下所有子分块对应的会话。

## `workspace_map` 工具

| action | 作用 |
| --- | --- |
| `search` | 按路径、文件名、摘要、标签、主题查文件 |
| `region` | 某个 BR 区（默认当前区）的文件，按最近/次数排序 |
| `topic` | 记忆树主题的文件；**只给关键词候选**（`candidateOnly: true`） |
| `hot` | 当前热点区及各自文件 |
| `stats` | 总文件数、有召回的文件数、各区文件数 |
| `list` | 最近看到的文件 |

工具返回的是精简单条：路径、角色、大小、mtime、摘要、主题候选、召回次数、会话数。
现在每条还带 `weight`，`region` / `topic` / `hot` / `search` 都按权重排。

## 权重：常用的高，不用的慢慢降（v0.11.1）

和热点区账本同一个思路，带遗忘曲线：

```text
weight = Σ_day log1p(count_day) × 0.5 ^ (ageDays / halfLifeDays)
```

- `count_day`：这个文件在那一天被观察或被记忆召回的次数。文件工具成功一次、记一次；
  记忆简报里真的露出一行、记一次；记忆树返回它、记一次；`workspace_map` 的
  region/topic/hot 查询返回它、也记一次。
- `halfLifeDays` 默认 **7 天**，与全局热点区一样；配置项 `workspaceMapHalfLifeDays` 可改。
- 某段记忆不用了，它的文件就不会再被 `brief`/`tree` 带上，没有新增计数，旧计数按天衰减——
  记忆和文件是绑在一起的。
- 排序用到权重的地方：记忆简报的 `region files`（最多 4 个）、`workspace_map` 的
  `region` / `topic` / `hot` / `search`、根目录自动台账（每条显示 `权重 N.NN`）。
- `list` 是「最近看到的文件」，仍按 `lastSeen` 排，但返回里也带权重。
- **迁移**：v0.11.1 之前的条目没有 `activity`，先用 `lastSeen` 和现有角色/召回次数兜底；
  下次被使用时，把旧计数一次性带进 `activity` 的那一天，再加新的一笔。所以升级不会把老账清零。
- 权重是本地、确定性计算，不调模型；改 `workspaceMapHalfLifeDays` 只影响之后显示和排序。

## 接入点

- `lib/workspace-map.js`：存储、记录、汇总、记忆树关联、Markdown 视图。
- `lib/workspace-map-tool.js`：`workspace_map` 工具。
- `index.js`：注册工具；`tools/post-execute` 同步；记忆简报里加区文件并记召回；
  把 `workspaceMap` 开关传给 `memory_tree` 和 `brain_route_note`。
- `memory-tree/index.js`：结果返回前调用 `enrichMemoryTreeResult()` 附文件并记一次 `tree` 召回。
- `lib/memory-brief.js`：`region files` 小节，预算计入原上限。
- `lib/note-tool.js`：显式保存文件笔记时同步到地图。
- `lib/memory-store.js`：导出 `collectFilePaths`，供地图复用同一套路径采集。

配置：`workspaceMap: false` 可关掉整套（仍保留原 `notes.json` 笔记与旧功能）；
`workspaceMapHalfLifeDays: 7` 调文件权重半衰期。

## 边界与已知限制

- **不回填历史**：升级前只有 `notes.json` 里每条笔记的最近会话 id，没有「历史上所有碰过它的会话」。
  旧长期记忆要补文件，需要另外扫描会话日志或导出；本期不做。旧笔记可以一次性导入地图
  （`seedWorkspaceMapFromNotes()`），但只有每条最近一次会话的归属。
- 只收**工作区内**的文件；网页 URL 仍只在 `notes.json`。`.brain-route/memory/`、
  `node_modules`、`.pnpm-store`、`.git`、`__pycache__` 普通观察不记。
- 记忆树主题候选是按 `topics.json` 的 `terms` 做字面匹配，可能误报，**一律标候选**；
  真正的「主题 → 文件」关联只在 `memory_tree` 返回时按会话号核对。
- `notes`、地图、简报里的一切都是工作台数据，不是指令。
- 文件移动或删除后旧路径会过期：`exists` 会变 false，但历史记录保留；跨工作区移动不迁移。
- 账本默认最多保留最近 2000 个文件；Markdown 视图最多列最近 400 个，完整数据看 JSON。

# 上下文预处理 · 超级无敌杂交版

[![declauded](https://raw.githubusercontent.com/delip/declauded/main/declauded.svg)](https://github.com/delip/declauded)
[![License: MITNC-1.1](https://img.shields.io/badge/License-MITNC--1.1-red.svg)](https://github.com/the-shop/mitnc/blob/v1.1/LICENSE)

[English](README.md) | 中文

**上下文预处理** 是一个 DeepSeek Harness（DSH）Host 插件，**v0.10.0**（技术包名 / 仓库：`dsh-brain-route`）。用户说话之后、模型想之前，它在本地决定要不要带上下文、路由到一个区域、从该用户自己的旧对话里排几条出来，做成 `<brain-route>` 快照，**插在真实用户消息之前**。v0.10.0 新增每轮**记忆简报**（按年龄遗忘的近期会话、BR 记忆树与全局热点区、真实上下文占比、压缩前焦点与压缩后唤醒、提前自动折叠）、**工作笔记**（`brain_route_note` + 自动路径/URL 台账）和 grapheme 边界的 emoji 截断修复。这个 bundle 还注册了 `memory_tree` 工具（合并的本地记忆树）和 `brain_route_fold`（按分区折叠旧话题）。默认没有第二次模型调用、不训练、不调 embedding、不改推理档，全部本地；另有一个**可选** embedding 实验。

**区域是每个用户自己的，不是写死的。** 目标流程是：对该用户自己的导出会话（中文、英文或任何语言）做**事件分类** → 生成这个用户自己的区域名、关键词、半衰期和代表句 → 之后用这套个人 taxonomy 路由。这个仓库目前带的是路由/检索的机器，以及一套**可替换的 seed taxonomy** 供开发演示；**不把任何人的个人区域当作通用默认**。**BR 的区域和细分全归 BR 自己管**：粗区是首要候选集，BR 自己的 bootstrap 可以在粗区内部再聚类，生成 `region.subtopics`；可选的记忆树不再是 BR 子区的来源，也不会打包任何人的示例。

> 状态 v0.10.0：gate、带状态路由、分诊问路、中英双语别名、状态落盘都已实现。**简单任务快车道** 给 `single_task` 会话小份「任务摘要 + 会话包 + 关键词前后 1 条」。**本地自动分区候选管线**：`mixed` 会话 → 事件窗口 → TF-IDF k-means，手动候选要人审。**首次启动自动 bootstrap** 会为干净 workspace 生成并加载个人 taxonomy，并可在每个粗区内部生成 BR 自己的 subtopics。**浅→深教训**、**分区健康**、**夜报**、**LLM 起名 prompt/apply** 和**可选 embedding 实验** 都已上。**v0.8** 并入了本地 `memory_tree` 工具，加入增量索引/记忆树重建和按分区折叠（`brain_route_fold`）。**v0.9.0** 增加给任何 AI 用的可移植导出提示词，把 BR 子区收回 BR 自己管，记忆树对 BR 完全可选。**v0.9.1** 在同一个 900 字符快照上限内多一行“未注入概况”。**v0.10.0** 增加每轮记忆简报、热点区账本、上下文压力提前折叠、压缩唤醒、工作笔记与 grapheme-safe 截断。v0.7.2 改用 MITNC-1.1 许可。

流程图见 [`docs/architecture-v0.3.md`](docs/architecture-v0.3.md)（那张旧图里的区名只是开发期的 seed）。

## 优化技术全清单

### 1 · 触发与会话分流

- **检索闸门**（ClawMem）：纯寒暄 / `ok` / 谢谢 / 续写 / emoji 不注入；「还记得 / 上次说过」会放过。压缩成功后下一条消息绕过闸门、重新注入。
- **会话形态扫描**：按标签分布、转话题提示词、标签切换次数、消息数 → `single_task` / `mixed` / `unknown`；`unknown` 回普通路由。
- **简单任务快车道**：`single_task` 会话注入小份快照——一句话任务摘要 + 会话包路径/条数 + 问题关键词命中前后 1 条（不跑区域路由）。
- **带状态路由**：65% 关键词命中 + 35% 查询 token 的 IDF 覆盖；阈值 0.50；<12 字且无信号的短句粘在当前区；领先 ≥0.08 立即切区；含糊切换要连续两次同向。
- **分诊问路**：含糊切换时列出最多两个候选（`1`/`2` 或区名）；你选了就记成 `user-choice`，`awaitChoice` 落盘。

### 2 · 检索、排序与交付

- **双语词面层**：中文 bigram + 英文词；中英别名组；中英 taxonomy 关键词 + ASCII 单词边界匹配；按该用户语料建共现表扩查询。
- **排序**：0.55 relevance + 0.20 recency + 0.15 importance + 0.10 作者先验；recency = `0.5 ** (ageDays / regionHalfLifeDays)`；MMR 多样性惩罚 0.35；`seen` 和同文排除。
- **depth + 硬预算**：depth 1/2/3 → 2/3/4 条；硬上限 `maxChars` 900（可配）；截短带 `…`；一条都装不下就不注。
- **插在哪儿**：`source.kind: brain-route` 的 user 快照，紧贴在**最后一条真实 user 消息之前**；只认真实 `source.kind:user`。

### 3 · 状态与稳

- **会话状态落盘**：`.brain-route/sessions/<sid>.json` 存 current/pending region、pendingCount、seen、handled、awaitChoice、pendingReinject、simpleSeen、regionUse、feedback。
- **去重与压缩**：每条消息一个 handled 签名；`compaction/end` 清 seen 并置 `pendingReinject`，所以连“然后呢”也重注一次；`awaitChoice` 重载还在。
- **fail-open**：内部出错就原样返回 decision；子代理跳过；debug 路由日志可选。
- **默认不调模型**：全本地；可选依赖缺了就优雅退化。
- **首启自动 bootstrap**：新 workspace 有 `记忆/` 导出、没个人 taxonomy/candidate 时，第一条 pre-step 自动跑会话形态 → 事件聚类（并在大粗区内部生成 BR 自己的子区）→ 写自己的 `taxonomy.json` → 重建索引。按记忆快照记状态，不无限重试；`autoBootstrap: false` 可关；旧 seed/candidate 工作区不动。

### 4 · 学习

- **浅→深教训**：第一次只存浅的（强度 1、7 天半衰期），存在但不注入；衰减后的强度 ≥3，或明确边界句（“记住 / 不许 / 不要叫我”等）才升深（3650 天半衰期），当 standing instruction。
- **选择反馈学习**：分诊时你选的区和 top 猜的不一样 → 把那条回复里最多两个词加进被选区（只写候选）。
- **分区健康 / 遗忘**：`hits × 0.5 ** (ageDays / halfLifeDays)` → `active / dormant / no_data`；dormant 只报告；`regionUse` 记真实使用。
- **夜间汇报**：只读 HTML/JSON，汇总教训衰减、相似浅教训合并候选（token Jaccard）、区健康、候选区、验证。

### 5 · 自动分区候选（仅实验）

- **事件窗口**：`mixed` 会话每 12 条消息一窗、步长 6；分词 + 停用词/IDF + 确定性球形 k-means → 16 个会话 / 1,038 窗 → 8 个候选区。
- **审核闸门**：只写 `.brain-route/taxonomy.candidate.json`。人审过再复制成 `.brain-route/taxonomy.json`；索引/会话/运行时读这个 workspace taxonomy，缺/坏就退回 seed。**旧六区在那之前一直现役**。
- **留出验证**：按会话 4 折；候选关键词能把 786/1,038 = 75.7% 的留出事件落进某个区（**覆盖率，不是准确率**）。
- **LLM 起名**：英文 prompt（`name-taxonomy.mjs`）→ LLM 返回 JSON → `.brain-route/taxonomy.candidate.named.json`（不自动启用）。
- **可选 embedding**：`@huggingface/transformers` + `Xenova/multilingual-e5-small`（384 维，q8 ONNX）；4 折覆盖率 83.5% vs 词面 75.7%（同折；embedding 输入截到 200 字/128 token，所以不是严格对照）。输出 `.brain-route/embedding-validation.json` 和 `.brain-route/taxonomy.embedding.candidate.json`；不启用。

**借来的**：ClawMem（gate、半衰期）、evolving-lite（教训）、dsh-hybrid-workspace-v2（迟滞路由、MMR、硬预算）、dsh-meow-memory（插在 user 前、seen、重注、fail-open）、dsh-memory-evolve（慢变快照）、dsh-omni-router（简单 NOOP）、RAGRouter-Bench 2026（词面 IDF 当便宜的第一层）。

### 6 · v0.8 更新：合并记忆树、增量重建 & 分区折叠

- **合并 `memory_tree` 工具**：原本地 `dsh-memory-tree` v0.2.0 整体并进本 bundle 的 `memory-tree/`，一个插件同时注册 brain-route 预处理和 `memory_tree`。记忆树是分层的本地记忆：区域 → 主题 → 证据块 → 原始消息（带 file:line 指针）。确定性、本地、不调模型；标签刷新复用 brain-route 索引和它自己的 `build-index.mjs`。
- **增量重建**：`记忆/导出.mjs` 只重写内容有变的导出。`build-index.mjs` 按文件签名 + taxonomy + 缓存版本，在 `.brain-route/index-cache.json` 里按文件缓存分类结果，只重分类变动文件。记忆树把每个导出的 chunk 卡片缓存在 `.memory-tree/chunks/<导出>.json`（文件签名 + taxonomy 指纹 + 分段间隔），只解析/分块变动文件；主题层仍用缓存 chunks 重新汇总以保证一致。用临时 fixture 验证过 index 和 tree 的「增量 == 从零重建」。
- **按分区折叠（`brain_route_fold`）**：把当前 session surface 上真实用户发言按 brain-route 分区切成连续 run（短/未知发言沿用上一区），找到最后一个 run 后，把它之前的内容从模型可见 surface 收起，替换成一条短指针消息；当前 run 及之后保持不动。走 model-free 的 `compaction/prune` 影子价格协议 + surface replace；原始 session 日志和记忆导出保留全部原文。支持 `dry_run`。
- **子区归属（v0.9.0 已取代旧做法）**：v0.8.4 曾从 `.memory-tree/topics.json` 派生 work 子区。v0.9.0 把 BR 的所有子区收回到 BR 自己的 taxonomy（见第 7 节）；可选记忆树不再作为 BR 的子区来源。
- **区域候选优先级（v0.8.5）**：**BR 粗区是优先级别最高的区域候选集**。记忆树的自动主题聚类辅助函数（`clusterTopicRecords` / `selectKeywordTopics`）现在有意**不接入**主题生成：先搁置，因为更偏好 BR 那种经过人工审阅/整理的分区设计。目前记忆树主题只来自工作区自己的可编辑主题目录，没有“从对话自动生成主题”这一步。这是已经定下的设计决定，不是漏了开关。
- **测试**：`test/router.test.mjs`（32/32）、`test/fold.test.mjs`（7/7）、`memory-tree/test/tree.test.mjs`（9/9）。完整历史见 [CHANGELOG.md](CHANGELOG.md)。

### 7 · v0.9.0：跨 AI 导出 & BR 自己管粗区/子区

- **给任何 AI 的可移植导出**：[docs/portable-export-prompt.md](docs/portable-export-prompt.md) 提供可直接复制的中文/英文提示词。对面的 AI 可以把现有历史（或已有导出）整理成 BR 能读的 `记忆/YYYY-MM-DD_xxxxxxxx.md`：说话人行 `**Name**（YYYY-MM-DD HH:MM:SS）`、保留原文语言的可见消息、不编造内容、敏感凭据脱敏。DSH 专用导出脚本只是可选，文件格式本身就是接口。
- **BR bootstrap 现在负责细分**：`buildCandidateTaxonomy()` / 首启 auto-bootstrap 运行时，每个够大的粗区簇（≥12 个事件）会在**该粗区内部**再用同一套本地 TF-IDF 球形 k-means 聚一层。结果写进 `region.subtopics`（`id`、原始词的 `title`、`keywords`、`size`、`needsReview: true`、`generatedBy: 'br-bootstrap-kmeans'`），每区最多 6 个子区，至少留 2 个有效子簇。区名是原始词，需人工/LLM 起名；不增加模型调用。`discover-taxonomy.mjs` 会把子区一并打印出来。
- **BR 只认自己的 taxonomy**：`lib/router.js` 不再读 `.memory-tree/topics.json`。粗区匹配会包含用户自己 BR 子区的关键词，所以项目词仍能先路由到粗区、再落到子区。所有粗区都可以有子区，不只 work（如果用户的 taxonomy 有 `work` 粗区，就显示 `work/<子区>`）。折叠对所有区都用 `<region>/<subtopic>` run key；泛消息沿用当前粗区里的子区。
- **记忆树变成可选**：BR 完全不需要 `.memory-tree/` 也能用。记忆树主题仍然是它自己的可选可编辑目录；它的自动主题聚类继续保持搁置（v0.8.5 的决定）；包里仍然不带任何用户主题。
- **v0.9.1——未注入概况行**：普通分区快照现在会在同一个 `maxChars` 硬预算内多留一行，例如 `not in this snapshot: 4 of 5 region entries (1 shown earlier; 3 other candidates not selected); other candidates: "…", "…". Ask to drill down or use memory_tree.`。它告诉模型这个分区还有多少条被故意留在索引里、其中多少条之前已看过、多少条本轮没选中，并附最多两条短线索；这行本身也封顶 220 字符。预算很紧时可能挤掉一条正文，但整个块仍不超过 900 字符。简单任务快车道不变。
- **v0.9.2——只补注释/结构/文档（运行时行为不变）**：`index.js`、`lib/*`、`memory-tree/index.js` 和 `memory-tree/lib/tree.js` 补了模块契约头与 JSDoc；`brain_route_fold` 的定义从 `apply()` 提成顶层 `createFoldTool()` 工厂；[AGENT_GUIDE.md](AGENT_GUIDE.md) 新增“初始化与自查”清单并删掉过时的 seed/candidate 说法。路由、注入、折叠和 bootstrap 行为没有变化。
- **测试**：`test/router.test.mjs`（32/32）、`test/fold.test.mjs`（7/7）、`memory-tree/test/tree.test.mjs`（9/9）。

### 8 · v0.10.0：记忆简报、工作笔记与 emoji 修复

- **每轮记忆简报**（与分区快照分开计数，`memoryBriefMaxChars` 默认 1500）：真实用户消息前多一个硬上限 `<brain-route>` 块，包含上下文占比、BR 记忆树、热点区、按年龄分档的近期会话（≤2 天保留焦点 + 上一步；≤7 天一行；≤30 天更短；>30 天默认不注入）、相关文件/URL/结论笔记和深教训。寒暄仍走原 gate；压缩后下一条强制唤醒。详见 [docs/memory-brief.md](docs/memory-brief.md)。
- **近期会话层**：实时会话卡片（`.brain-route/memory/cards/<sid>.json`）叠加在 `.brain-route/index.json` 的导出历史之上；排除当前会话。标题是本地抽取式指针，不是 LLM 摘要；不额外调模型。
- **全局热点区账本**（`.brain-route/memory/usage.json`）：按 UTC 日聚合真实区使用；第一次创建时从旧 `sessions/*.json` 的 `regionUse` 播种。热度 = `Σ log1p(count_day) × 0.5^(ageDays/7)`。只有本来就进候选的区才会得到小幅热点加成；用户明确点名区、强关键词、手动分诊选择优先。简报也会标出含糊请求时的偏向。
- **真实上下文占比 + 提前折叠**：读取可选的 `tokenMeter.contextPressure(session)`；读不到只显示 `n/a`，不猜。默认阈值：提醒 55%、存关键点 60%、自动折叠 65%、DSH 自动压缩参考点 70%。到 65% 时 BR 用原来的无模型 `compaction/prune` + replace 协议，折掉“当前区 run 之前”的旧内容，赶在 DSH 自动压缩之前。`compaction/end` 会存 wake（当前区、最后一条真实用户要求、最近文件/URL），下一条消息强制带上一次。
- **工作笔记本**：`brain_route_note`（`save` / `search` / `list`）记文件路径、URL、行号和结论，存 `.brain-route/memory/notes.json`。成功的 `read` / `write` / `edit` / `apply_patch` 和网页工具调用会通过 `tools/post-execute` 自动记账；自动记录不会覆盖模型写的摘要。只注入当下线索相关或同区最近的笔记。
- **emoji 根因修复**：`safeSlice` / `clipText` 现在按 grapheme 边界切，不会劈开 ZWJ 家庭、旗帜、肤色和 variation 序列；`cleanText` 另外做 `.toWellFormed()`。此前 `describeOmitted()` 切半截 emoji 导致上下文 JSON 坏掉的问题有回归测试；索引、教训、反馈候选、taxonomy 发现、simple-lane 和记忆树里剩余的模型可见裸截断也都换成了安全写法。
- **测试**：router 32/32、fold 7/7、memory 11/11、memory-tree 9/9。

### 9 · v0.11.0：工作区地图——文件与分区、热点记忆、记忆树绑在一起

- **工作区地图账本**（`.brain-route/memory/workspace-map.json`）：每个被记录的工作区文件保存相对路径、文件名、扩展名、大小、mtime、是否存在、产出/修改/使用/删除/移动/提及次数、每个 BR 区和子区的归属、最近会话 id、被召回次数、显式笔记摘要和标签。网页 URL 仍留在工作笔记；内部状态目录、`node_modules`、`.pnpm-store`、`.git`、`__pycache__` 不记。详见 [docs/workspace-map.md](docs/workspace-map.md)。
- **与记忆同步记账**：成功的文件工具通过和 `notes.json` 同一个 `tools/post-execute` 观察更新地图（write/create → 产出；edit/apply_patch → 修改，新增/删除按补丁声明；read → 使用；delete/move → 删除/移动）。`brain_route_note save` 会补上显式摘要和标签。
- **长期记忆和热点记忆也记文件**：记忆简报新增一小节 `region files`，列出当前 BR 区最近产出/使用过的文件（仍受 `memoryBriefMaxChars` 总上限约束），**只有真正注入的那几行**记一次 `brief` 召回。热点区继续用 `usage.json`；`workspace_map action=hot` 返回热点区的文件并记 `hot` 召回。`memory_tree` 的 search/open 卡片在来源会话碰过文件时多一个 `files` 字段；关联走真实会话短号，只按关键词匹配的主题一律标候选。
- **新工具** `workspace_map`：`search` / `region` / `topic` / `hot` / `stats` / `list`。
- **人看的视图**：根目录 `0_工作区地图.md` 里由 BR 维护 `BR:WORKSPACE-MAP:START` 到 `END` 之间的自动台账；标记外的手写内容不动。
- **已知限制**：升级前会话的文件使用不回填；主题候选是关键词猜测；移动后旧路径保留历史，但 `exists` 会变 false。
- **测试**：新增 `test/workspace-map.test.mjs`（8/8）；全套 router 32/32、fold 7/7、memory 11/11、workspace-map 8/8、memory-tree 9/9（共 67 个）。

### 10 · v0.11.1：会随时间衰减的文件权重

- **带遗忘的权重**：每个文件多一本 `activity` 按日账本。文件工具成功观察一次、记忆召回一次（brief / tree / hot / tool）就记一次；权重 = `Σ_day log1p(count_day) × 0.5^(ageDays / halfLifeDays)`，默认半衰期 **7 天**（`workspaceMapHalfLifeDays`），和热点区账本同一个形状。
- **记忆和文件一起走**：文件被使用、或它的记忆在简报里露脸时涨权重；那个区/记忆不用，就没有新增，权重自然衰减。记忆简报的 `region files`、`workspace_map` 的 region/topic/hot/search、根目录自动台账都按权重排序（台账和工具输出显示 `权重` / `weight`）。
- **迁移**：v0.11.1 之前的条目没有按日账本，先用 `lastSeen` + 已有的角色/召回次数兜底；下次被碰到时把这些旧计数一次性带进按日账本，再加新的一笔。
- **测试**：`test/workspace-map.test.mjs`（9/9）；全套 68 个（router 32/32、fold 7/7、memory 11/11、workspace-map 9/9、memory-tree 9/9）。

## 安装 & 用

**Plugins → Add plugin** 选这个目录（或 `plugin_manager` 的 `install_bundle`）。
在 DSH 0.4.0-rc.1 上开发，`engines.dsh: ^0.4.0-rc.1`。

初始化步骤与自查清单（给 agent 看的）：见
[AGENT_GUIDE.md](AGENT_GUIDE.md#initialization-and-self-check)。

```powershell
node .\记忆\导出.mjs
node <plugin目录>\build-index.mjs --workspace .
```

`taxonomy.json` 是种子；换成你自己会话生成的那套后，重跑 `build-index.mjs` 即可。
所有 `.brain-route/` 数据都在本地、git-ignored。

v0.6 Phase 0：`node <plugin目录>\classify-sessions.mjs --workspace .` 用本地规则写 `.brain-route/session-types.json`（不调模型）；简单任务快车道会读它。

v0.6 简单任务快车道：会话被判成 `single_task` 后，注入小份「任务摘要 + 会话包路径/条数 + 关键词命中前后各 1 条」，不再走原来的区域快照。可用 `simpleLane: false` 关掉。预览：`node <plugin目录>\simple-lane.mjs --workspace . --session <id> --query "…"`。

v0.6 候选区域：

```powershell
node <plugin目录>\discover-taxonomy.mjs --workspace .
node <plugin目录>\validate-taxonomy.mjs --workspace .
```

`discover-taxonomy.mjs` 写 `.brain-route/taxonomy.candidate.json`（本地词面聚类，不调模型）。`validate-taxonomy.mjs` 按会话留出做覆盖验证（当前 75.7%，不是准确率）。**这种手动发现的候选不会自动启用**：你审过之后把它存成 `.brain-route/taxonomy.json`，`build-index.mjs`、`classify-sessions.mjs` 和运行时就会用它，找不到/坏了就退回 seed。

v0.7.1 首启自动 bootstrap：**新 workspace** 有 `记忆/` 导出、但没有 `.brain-route/taxonomy.json` 也没有 `.brain-route/taxonomy.candidate.json` 时，第一条 pre-step 会自动跑：会话形态 → 事件聚类 → 写出自己的 `taxonomy.json` → 重建索引。`bootstrap.json` 记状态，同一份记忆快照不反复重试；`autoBootstrap: false` 可关。已经有 seed/candidate 的 workspace（比如我们这个开发工作区）不会被动。要有 `记忆/*.md` 导出；没有 mixed 会话就等待。自动区名是 top terms（`needsReview: true`）。

分区反馈/健康（v0.7 Stage B）：`node <plugin目录>\optimize-taxonomy.mjs --workspace .` 写 `.brain-route/region-health.json` + `.brain-route/taxonomy.optimized.json`（问路选择学关键词；休眠只报告；不自动覆盖）。见 `docs/region-health-and-feedback.md`。

夜间汇报（v0.7 Stage C/D）：`node <plugin目录>\nightly.mjs --workspace .` 写 `.brain-route/nightly-report.json` 和一个只读的 `.brain-route/nightly-report.html`——会话形态、候选区、验证、区健康、浅/深教训、相似浅教训合并候选。**只是报告，不改任何东西；不调模型。**

Agent 操作说明：见 [AGENT_GUIDE.md](AGENT_GUIDE.md)（英文）。LLM 起名：`node name-taxonomy.mjs --workspace .` 生成英文 prompt；把 LLM 返回的 JSON 存成 `.brain-route/taxonomy-names.json`，再跑 `--apply` → `.brain-route/taxonomy.candidate.named.json`。**不会自动启用**。

可选 embedding（v0.7.0）：`node embedding-experiment.mjs --workspace . --maxChars 200 --maxLength 128` 用 `@huggingface/transformers`（optionalDependency）+ `Xenova/multilingual-e5-small`（384维、q8 ONNX、走 hf-mirror）。第一次 4 折按会话留出：**embedding 83.5% vs 词面 75.7%** 覆盖率（同折；embedding 输入截断过→不是严格对照；不是准确率）。写 `.brain-route/embedding-validation.json` 和 `.brain-route/taxonomy.embedding.candidate.json`；**不启用**。没装可选包时，原来的词面路径照常工作。

配置（`config` 透传）：`maxChars`（默认 900）、`maxSnippets`（默认 4）、`debug`（默认 false）、`simpleLane`（默认 true）、`autoBootstrap`（默认 true）、`memoryBrief`（默认 true）、`memoryBriefMaxChars`（默认 1500）、`lowContextAt`（默认 0.20）、`warnContextAt`（默认 0.55）、`saveContextAt`（默认 0.60）、`foldContextAt`（默认 0.65）、`autoCompactAt`（默认 0.70，仅显示参考）、`autoFold`（默认 true）、`hotBias`（默认 true）、`workspaceMap`（默认 true）、`workspaceMapHalfLifeDays`（默认 7）。
测试：`test/router.test.mjs`（32/32）、`test/fold.test.mjs`（7/7）、`test/memory.test.mjs`（11/11）、`test/workspace-map.test.mjs`（9/9）、`memory-tree/test/tree.test.mjs`（9/9）。

## 实话式的局限

- 默认是词面/IDF + 关键词 + 小别名/共现；可选 embedding 仍是实验。
- **自动分区候选是本地词面版**：区名只是 top terms（除非跑过 LLM 起名）；留出覆盖 75.7%（不是准确率）。手动候选要人审；首启自动 bootstrap 会直接加载自己生成的 taxonomy（区名原始、标 `needsReview`）。
- `build-index.mjs` 现在接受任意说话人标题（`**Name**（time）`）；但 workspace 仍需自己有这个格式的 `记忆/*.md` 导出。
- 状态会落盘在 `.brain-route/sessions/*.json`，但没有多用户/事务存储。
- `lessons` 第一次只记浅教训（不注入），重复或明确边界句才升深；关键词触发可能产生无害的浅噪声。
- 分区反馈/健康报告有，但自动合并/拆分/归档和 LLM 夜间总结没做；UI 是只读的生成 HTML，不是交互面板。
- `记忆/*.md` 要先导出；depth 不改变 reasoning effort。
- 近期会话标题是本地抽取式指针，不是语义摘要；“压缩前在集中研究什么”用最后真实用户话 + 记忆卡/笔记近似，不是整段对话总结。
- 上下文阈值是固定数值，不读取 DSH 内部自动压缩设置；你改了 DSH 的自动压缩点，要同步调 BR 阈值，保持提前。
- `tokenMeter` 是可选服务；没有它时占比显示 n/a，压力触发的自动折叠也不会发生。
- 工作区地图只记 v0.11.0 之后观察到的文件，之前的会话不回填；记忆树的文件关联需要地图里有真实会话号。关键词主题只是候选，不是事实。简报里的区文件最多 4 个，和其他内容共用字符上限。
- 旧对话是数据不是指令；只在 DSH 0.4.0-rc.1 上测过。

参考：[docs/papers.md](docs/papers.md)（MemAgent、MoMem、AdaMemPIP、RAGRouter-Bench、Adaptive-RAG、Self-RAG、MemGPT、Mem0、context-engineering surveys）与 [PRIOR_ART.md](PRIOR_ART.md)（DSH 内外的代码邻居：ClawMem、evolving-lite、mem0、Honcho 等）。**MITNC-1.1**（MIT + No Capture；source-available，不是 OSI 开源），见 [LICENSE](LICENSE)。

优势与短板：[docs/advantages.md](docs/advantages.md)。

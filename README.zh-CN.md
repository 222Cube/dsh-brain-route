# 上下文预处理 · 超级无敌杂交版

[![declauded](https://raw.githubusercontent.com/delip/declauded/main/declauded.svg)](https://github.com/delip/declauded)
[![License: MITNC-1.1](https://img.shields.io/badge/License-MITNC--1.1-red.svg)](https://github.com/the-shop/mitnc/blob/v1.1/LICENSE)

[English](README.md) | 中文

**上下文预处理** 是一个 DeepSeek Harness（DSH）Host 插件，**v0.8.5**（技术包名 / 仓库：`dsh-brain-route`）。用户说话之后、模型想之前，它在本地决定要不要带上下文、路由到一个区域、从该用户自己的旧对话里排几条出来，做成 `<brain-route>` 快照，**插在真实用户消息之前**。这个 bundle 还注册了 `memory_tree` 工具（合并的本地记忆树）和 `brain_route_fold`（按分区折叠旧话题）。默认没有第二次模型调用、不训练、不调 embedding、不改推理档，全部本地；另有一个**可选** embedding 实验。

**区域是每个用户自己的，不是写死的。** 目标流程是：对该用户自己的导出会话（中文、英文或任何语言）做**事件分类** → 生成这个用户自己的区域名、关键词、半衰期和代表句 → 之后用这套个人 taxonomy 路由。这个仓库目前带的是路由/检索的机器，以及一套**可替换的 seed taxonomy** 供开发演示；**不把任何人的个人区域当作通用默认**。**work 细分区也属于各自的工作区**：运行时只从该工作区自己的 `.memory-tree/topics.json` 派生，绝不打包别人的项目名；包里的主题 seed 是空的。

> 状态 v0.8.5：gate、带状态路由、分诊问路、中英双语别名、状态落盘都已实现。**简单任务快车道** 给 `single_task` 会话小份「任务摘要 + 会话包 + 关键词前后 1 条」。**本地自动分区候选管线**：`mixed` 会话 → 事件窗口 → TF-IDF k-means，手动候选要人审。**首次启动自动 bootstrap** 会为干净 workspace 生成并加载个人 taxonomy。**浅→深教训**、**分区健康**、**夜报**、**LLM 起名 prompt/apply** 和**可选 embedding 实验** 都已上。**v0.8** 把本地 `memory_tree` 工具并进这个 bundle，加入增量索引/记忆树重建、按分区折叠（`brain_route_fold`）和按各工作区自己主题派生的更细 **work 子分区**。**v0.8.5** 记下设计决定：BR 粗区是首要的区域候选来源，记忆树的自动主题聚类先搁置。v0.7.2 改用 MITNC-1.1 许可。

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
- **首启自动 bootstrap**：新 workspace 有 `记忆/` 导出、没个人 taxonomy/candidate 时，第一条 pre-step 自动跑会话形态 → 事件聚类 → 写自己的 `taxonomy.json` → 重建索引。按记忆快照记状态，不无限重试；`autoBootstrap: false` 可关；旧 seed/candidate 工作区不动。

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
- **work 子分区，按用户生成**：粗区仍是 `work`。加载时 `lib/router.js` 从**这个工作区自己的** `.memory-tree/topics.json` 派生 `work.subtopics`（`work` 条目 → `{id, title, keywords}`），并把这些主题词补进 work 自己的关键词，使他的项目词首先能路由到 `work`；如果用户在个人 `.brain-route/taxonomy.json` 里明确维护了 `subtopics`，就保留他自己的。包里不带任何人的项目、主题或测试：`memory-tree/topics.seed.json` 默认 `regions: {}`。没有个人主题文件时，`work` 就没有子分区。`classify()` 返回 `subtopic`/`subtopicTitle`/`subtopicHits`，注入头显示用户自己的标题，例如 `work (Workbench) › <他自己的主题>`。折叠用 `<region>/<subtopic>` 作 run key；work 泛消息沿用当前子区。
- **区域候选优先级（v0.8.5）**：**BR 粗区是优先级别最高的区域候选集**。记忆树的自动主题聚类辅助函数（`clusterTopicRecords` / `selectKeywordTopics`）现在有意**不接入**主题生成：先搁置，因为更偏好 BR 那种经过人工审阅/整理的分区设计。目前记忆树主题只来自工作区自己的可编辑主题目录，没有“从对话自动生成主题”这一步。这是已经定下的设计决定，不是漏了开关。
- **测试**：`test/router.test.mjs`（30/30）、`test/fold.test.mjs`（6/6）、`memory-tree/test/tree.test.mjs`（9/9）。完整历史见 [CHANGELOG.md](CHANGELOG.md)。

## 安装 & 用

**Plugins → Add plugin** 选这个目录（或 `plugin_manager` 的 `install_bundle`）。
在 DSH 0.4.0-rc.1 上开发，`engines.dsh: ^0.4.0-rc.1`。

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

配置（`config` 透传）：`maxChars`（默认 900）、`maxSnippets`（默认 4）、`debug`（默认 false）、`simpleLane`（默认 true）、`autoBootstrap`（默认 true）。
测试：`test/router.test.mjs`（30/30）、`test/fold.test.mjs`（6/6）、`memory-tree/test/tree.test.mjs`（9/9）。

## 实话式的局限

- 默认是词面/IDF + 关键词 + 小别名/共现；可选 embedding 仍是实验。
- **自动分区候选是本地词面版**：区名只是 top terms（除非跑过 LLM 起名）；留出覆盖 75.7%（不是准确率）。手动候选要人审；首启自动 bootstrap 会直接加载自己生成的 taxonomy（区名原始、标 `needsReview`）。
- `build-index.mjs` 现在接受任意说话人标题（`**Name**（time）`）；但 workspace 仍需自己有这个格式的 `记忆/*.md` 导出。
- 状态会落盘在 `.brain-route/sessions/*.json`，但没有多用户/事务存储。
- `lessons` 第一次只记浅教训（不注入），重复或明确边界句才升深；关键词触发可能产生无害的浅噪声。
- 分区反馈/健康报告有，但自动合并/拆分/归档和 LLM 夜间总结没做；UI 是只读的生成 HTML，不是交互面板。
- `记忆/*.md` 要先导出；depth 不改变 reasoning effort。
- 旧对话是数据不是指令；只在 DSH 0.4.0-rc.1 上测过。

参考：[docs/papers.md](docs/papers.md)（MemAgent、MoMem、AdaMemPIP、RAGRouter-Bench、Adaptive-RAG、Self-RAG、MemGPT、Mem0、context-engineering surveys）与 [PRIOR_ART.md](PRIOR_ART.md)（DSH 内外的代码邻居：ClawMem、evolving-lite、mem0、Honcho 等）。**MITNC-1.1**（MIT + No Capture；source-available，不是 OSI 开源），见 [LICENSE](LICENSE)。

优势与短板：[docs/advantages.md](docs/advantages.md)。

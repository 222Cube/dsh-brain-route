# 相近论文：读到的思路（2026-12-22）

不追求综述全，只记和「按需路由 → 只注入该区上下文」有关的。

| 论文 / 预印本 | 主张 | 对 dsh-brain-route 的启发 |
| --- | --- | --- |
| [MemAgent: Learning to Manage Heterogeneous Memory Providers for LLM Agents](https://arxiv.org/abs/2609.32521) | 把 agent memory 看成**路由问题**：决定从哪个 memory provider 取、要不要注入 short-term memory、结果存到哪；内容感知路由 + 训练数据合成 | 我们的五区就是五个“provider”；下一步可把“本次注不注、存不存回”做成显式动作，而不只按时路由 |
| [MoMem: A Mixture-of-Memory Architecture for Balancing Factual Recall and Experiential Reuse](https://aclanthology.org/2026.findings-emnlp.2352/) | 把 fact memory 和 experience memory 分开；推理时 router 决定注入哪些文本记录、是否启用 parametric memory | “卖萌区的旧互动”和“工程区的事实/结论”不是同一种记忆——以后分 stable/profile vs episodic 两层，别混成同一桶 |
| [AdaMemPIP: Adaptive Memory Pipeline Orchestration for LLM Agents](https://aclanthology.org/2026.findings-emnlp.1118/) | 不同 query type 选不同 retrieval/reader 路径 | 我们的区域可以各自定义检索深度；简单题 NOOP、难题多取几条 |
| [RAGRouter-Bench (2026)](https://arxiv.org/abs/2604.03455) | 7,727 条 query 上，词面 TF-IDF 等特征在 query-type 路由上比句向量高 3.1 macro-F1 | 支持“先用词面 IDF 路由”的乞丐路线：便宜、可解释，够做第一层 |
| [Adaptive-RAG](https://arxiv.org/abs/2403.14403) | 按 query 复杂度走不同 RAG 策略 | 路由可以带难度 → 检索深度/预算 |
| [Self-RAG](https://arxiv.org/abs/2310.11511) | 模型决定何时检索、并自评 | NOOP 和多取都要有理由；别每条都注 |
| [RouteLLM](https://arxiv.org/abs/2406.18665) | 用偏好数据学模型/成本路由 | 未来若加 LLM tie-break，应作为可关的兜底并计费 |
| [MemGPT](https://arxiv.org/abs/2310.08560) | 虚拟上下文管理、分层记忆 | 主上下文外要有可持续的二级存储；我们目前只读导出，还没“回写” |
| [Mem0](https://arxiv.org/abs/2504.19413) | extract → consolidate → retrieve 的记忆管线 | 长期做：从对话抽“事实/决定/教训”，别只存原句 |
| [A Survey of Context Engineering for LLMs](https://arxiv.org/abs/2507.13334) 和 [Context Engineering 2.0](https://arxiv.org/abs/2510.26493) | 上下文是一等公民：组装、分层、压缩、预算都要系统设计 | 我们 v0.2 只做了一个预处理小前端，不是“智能”本体 |

## 我们 0.2 已经借到的

- 词面 IDF + 关键词路由（RAGRouter-Bench、dsh-hybrid-workspace-v2）
- 带迟滞/确认的切换（hybrid）
- 相关度 + 新近度 + importance + MMR（hybrid / Generative Agents 式打分）
- 预算硬上限、失败放行、压缩后重注入、seen 去重（meow / memory-evolve）
- 简单任务 NOOP（omni）

## 还没做（留给以后）

- 真正的 query 复杂度估计和不同的检索路径（AdaMemPIP 式）
- fact vs episodic/profile 分层；写入/合并/过期
- LLM 只对低置信度路由做 tie-break（可关、计费、fallback）
- 严格 A/B 对答案质量的影响评测（上一次只有 n=2/4 题的小样）

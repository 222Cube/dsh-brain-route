# 超级无敌杂交版上下文预处理 · 整体框图（v0.5）

![v0.5 architecture](architecture-v0.3.png)

## 它在干嘛（人话版）

```
你的原话（source.kind = 'user'）
        │
        ▼
  ② Gate 闸门 ── 纯“好/谢谢/然后呢/哈哈/emoji” ──→ 不注，直接让模型回
        │ (爱你、卖萌、记得、上次… → 过；压缩后强制过)
        ▼
  ③ 带状态路由：keyword 65% + IDF token 35%，accept .50
     · 短句没信号 → 粘当前区
     · 领先 .08 → 切；含糊 → 连续两次同向才切
        ▼
  ④ 检索：.55 relevance + .20 recency(按区域半衰期)
           + .15 importance + .10 who-prior
     然后 MMR 去冗余（-.35*max Jaccard）；seen 与当前原话排除
        ▼
  ⑤ 预算：depth 1/2/3 → 2/3/4 条；maxChars 900 硬上限；装不下就少放
        ▼
  ⑥ 注入：<brain-route> 快照插在真实 user 消息之前（原话不改）
        ▼
     模型思考（不额外调模型，不改 reasoning effort）
```

## 杂交来源

| 来源 | 借的零件 |
| --- | --- |
| ClawMem | retrieval gate（闲话不检索）；按内容类型定半衰期（我们的“区域半衰期”） |
| evolving-lite | 用户纠正是第一种记忆（`lessons` 教训区） |
| dsh-hybrid-workspace-v2 | IDF 字段打分、迟滞/两次确认、MMR、字符硬预算裁切 |
| dsh-meow-memory | 插在 user 消息前、seen 去重、压缩后重注入、fail-open |
| dsh-memory-evolve | 缓存友好的慢变快照思路 |
| dsh-omni-router | 简单就 NOOP，不要每次都开大 |
| RAGRouter-Bench 2026 | 词面 IDF 是强基线，先别急着上向量 |

## 状态与回路

- **离线**：`记忆/*.md` → `build-index.mjs` → `.brain-route/index.json`
  （id / label / regions / at / importance；2026-12-22 21:1x：7,351 条，1,890 主标签）。
- **每会话（落盘）**：`.brain-route/sessions/<sid>.json` 里的 `currentRegion` / `pendingRegion` /
  `pendingCount` / `seen[]` / `handled[]` / `pendingReinject` / `awaitChoice`；重载后恢复。
- **压缩回路**：`session/event` 的 `compaction/end`（无 error）→ 清 `seen`、置
  `pendingReinject=true`；下一条真实用户话即使只是“然后呢”也绕过 gate，重注当前区。
- **失败模式**：整个注入 try/catch fail-open；异常只 warn 并 `return decision`。
  子代理跳过；同一消息 id 只处理一次；无匹配/无候选/超预算为空 → 什么都不注。

## 半衰期

cute 30d · work 30d · memory 180d · budget 7d · daily 14d · lessons 3650d
（`recency = 0.5 ** (ageDays / halfLifeDays)`）。

## 为什么叫“超级无敌”

- **超低开销**：零额外模型调用；多数轮次在 Gate 就 NOOP；命中才注 2–4 条，900 字符封顶。
- **无敌**（夸张说法）：门有三道——gate、accept 阈值、检索为空——任意一道都能不注；
  再加 fail-open、seen 去重、压缩后重注。只是词面小工具，不是真“无敌”，一遇到语义就瞎。

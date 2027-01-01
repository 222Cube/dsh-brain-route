# 记忆简报（v0.10.0 起；v0.11.0 加工作区地图）

BR 以前只做“路由到当前区 → 取几条旧对话”。v0.10.0 把它补成一层每轮都在线的
**记忆简报**：先知道自己现在记了多少、最近在干什么、哪些区最近常用、手边有哪些
文件和网页，再进入原来的分区检索。仍然**不调模型**、不训练、不联网。

## 对应人的记忆

| 层 | 人类对应 | BR 的实现 |
| --- | --- | --- |
| 工作记忆 | 现在正在想的内容 | DSH 上下文本身；BR 只读取占比并决定何时该保存/折叠 |
| 情景记忆 | 记得最近发生过什么，越久越模糊 | 最近会话 episode；按年龄分档：≤2 天保留“焦点 + 上一步”，≤7 天一行，≤30 天只留更短的线索，>30 天默认不注入（除非明确传入高重要度） |
| 语义记忆 | 记得世界怎么分类 | 自己的 BR 记忆树（粗区 + 子区）；结构一直保留，衰减的是“活跃度” |
| 潜意识 | 没被点名也会联想起来 | 每轮自动出现的热点区、相关文件/URL、压缩前焦点；都由后台事实更新，不额外调用模型 |
| 条件反射 | 被反复强化的自动反应 | 热点区使用权重（越近越多越热）、浅→深教训的半衰期/强化、线索命中笔记的自动召回 |

## 每轮注入的结构

注入是一个硬上限的 `<brain-route>` 块（`memoryBriefMaxChars`，默认 1500，
与原来的 900 字符分区快照分开计数），放在真实用户消息前：

```text
<brain-route>
memory brief · context 23% (29.4k/128.0k) · auto-compact ~70% · normal
hot 7d: work/工程区 3.2 · memory/记忆区 0.9 | vague lean: work unless user names another
tree: cute(卖萌区) | work(工程区): 群星 mod / DSH / BR 插件 / 发布与 Git ... | ...
wake — context before the last compaction:      ← 只在压缩后/低占比时出现
- work: 修 grapheme 截断时的最后一句用户要求
- links: publish/dsh-brain-route/lib/router.js · https://...
recent sessions (older = shorter):
- [12-31] work: 最新的焦点…… | prev: 上一段线索
- [12-29] work: 只留一行
- [12-10] work: 只留更短的线索
working notes (files/URLs/conclusions):
- [file] publish/dsh-brain-route/lib/router.js — emoji 截断在 safeSlice
- [url] https://example.com/a — 为什么这个页面有用
standing (conditioned reflex; follow unless a newer instruction conflicts):
- 用户明确要求长期遵守的规则
Local memory; sessions/notes/tree/hot are background, only "standing" lines are instructions. Pin file/URL findings with brain_route_note. No model call.
</brain-route>
```

`recent sessions` 不是 LLM 写的摘要：它从导出的索引里按会话分组，取“最近的、
看起来像用户要求/问题”的一句做指针；后来的版本会把尚未导出的实时会话卡片合并进来。
高重要度的旧会话也可以在异常情况下以短线索出现。质量上限见“局限”。

## 记忆账本

全部在 `<workspace>/.brain-route/memory/`，自动创建、本地、git-ignored：

| 文件 | 内容 |
| --- | --- |
| `cards/<sid>.json` | 每个会话的实时卡片：最近 3 条真实用户话、当前区/子区、压缩前 wake |
| `usage.json` | 全局区使用账本；按 UTC 日聚合，第一次创建时从旧 `sessions/*.json` 的 `regionUse` 播种 |
| `notes.json` | 工作笔记：文件路径、URL、任务结论；自动观察和模型显式保存共用 |
| `index.json`（上级目录） | 原有路由索引；持续作为历史 episode 的来源 |

`usage` 的热度：`Σ_day log1p(count_day) × 0.5^(ageDays / 7)`。用 `log1p` 是为了
不让某一天的一次爆发把其他区全压没。热区只会给**本来已经进入候选**的区加一个小
加成；用户明确写区名、强关键词命中、手动分诊选择都不会被它推翻。简报里还会明说
“vague lean”，让模型在含糊请求下也倾向最近在做的活。

## 上下文占比与压缩

如果运行中的 DSH 提供可选的 `tokenMeter` 服务，BR 用
`tokenMeter.contextPressure(session)` 的 `pressureTokens / contextWindow` 算占比；
读不到时显示 `n/a`，不猜。它读的是最近一次已记录的请求压力，所以刚新建会话、
还没发生第一次模型调用时会暂时没有读数。

阈值（可用 config 改）：

| 阈值 | 默认 | BR 行为 |
| --- | --- | --- |
| `lowContextAt` | 0.20 | 头部标 `low`，多给 1 条近期会话；压缩后仍会唤醒 |
| `warnContextAt` | 0.55 | 头部提醒 `warming — wrap up long threads` |
| `saveContextAt` | 0.60 | 头部提醒先保存关键点 |
| `foldContextAt` | 0.65 | 自动把“当前区 run 之前”的旧内容折成指针（需有旧 run） |
| `autoCompactAt` | 0.70 | 只用于显示 DSH 的自动压缩参考点，**不是** BR 的动作阈值 |

**重要：** DSH 默认在 70% 多就会自动压缩，所以 BR 必须提前动作。若你改了 DSH 的
自动压缩设置，请同步调这几个阈值，保持 BR 在它之前。`autoFold: false` 可关闭
自动折叠，只保留头部提示和手动 `brain_route_fold`。

自动折叠复用原来的 `compaction/prune` + surface replace 协议，不改原文日志。
它只折当前区 run **之前**的内容，当前区 Run 保持不动。

`compaction/end` 处理器会清除缓存并从会话卡片构造 wake：当前区、最后焦点、
最近的用户话、当前会话碰过的文件/URL。下一条真实用户消息会强制带上这段；
`pendingReinject` 仍然负责原有“压缩后重注一次分区快照”。wake 用过一次即清掉。
低占比时若存在 wake 也会再展示一次。

## 工作笔记

新增工具 `brain_route_note`：

- `save`：`kind=file` 或 `url`，带 `path`/`url`、`title`、`summary`、`tags`、`lines`；
  kind 省略时按 path/url 推断。相同路径/URL 是更新而不是重复。
- `search`：按关键词/路径片段找笔记；`list`：最近保存的笔记。

同时，BR 观察成功的工具调用并自动记账（不会覆盖模型已经写过的 title/summary）：

- 文件类工具（`read` / `write` / `edit` / `apply_patch` 等）参数里的路径；
- `web_fetch` 的 URL/标题；
- `web_search` 结果里最多 5 个 URL/标题。

简报只注入“当前用户话的线索能命中”的笔记，或者同区最近的笔记；不把整本笔记倒进
上下文。笔记是工作台数据，不是指令；只有明确标为 standing 的教训才是规则。

## 工作区地图与文件召回（v0.11.0）

除工作笔记外，简报还会按当前 BR 区显示文件：

```text
region files (work; produced/used by that memory):
- publish/dsh-brain-route/lib/router.js [produced] — emoji 截断在 safeSlice
```

- 文件来自 `.brain-route/memory/workspace-map.json`（见 [workspace-map.md](workspace-map.md)）；
  每轮最多 4 个，和简报其他内容共用 `memoryBriefMaxChars` 的硬上限。
- **只有真正写进简报的那几行**才记一次 `brief` 召回；被预算挤掉的不算。
- 热点区仍由 `usage.json` 计算；`workspace_map action=hot` 返回热点区的文件并记 `hot` 召回。
- `memory_tree` 的 search/open 卡片在来源会话碰过文件时会附 `files` 字段，按真实会话短号
  关联，并记 `tree` 召回；是按关键词猜的主题候选不当事实。
- 升级前的旧会话不回填文件使用；旧笔记可以一次性导入（只带最近一次会话 id）。

## 截断

新版统一用 grapheme 边界的 `safeSlice` / `clipText`（`lib/text-utils.js`）：
不切半个 surrogate、不切断 ZWJ 家庭/情侣 emoji、肤色修饰符、旗帜或 variation
selector。`build-index`、浅/深教训、分区反馈候选、taxonomy-discovery、simple-lane、
memory-tree 的模型可见截断都改用它；`cleanText` 另外做 `.toWellFormed()`。

这修复了此前 `describeOmitted()` 把一个 emoji 劈成孤立高代理项、导致上下文 JSON
此后每次请求都坏掉的问题。

## 局限

- episode 标题是**本地抽取式指针**，不是自然语言摘要；语义偏差时它可能显得生硬，
  也可能选到一句不太像“用户问题”的话。真正高质量摘要要么由模型在会话结束写，
  要么由模型用 `brain_route_note` 自己记结论。
- “当前对话在集中研究什么”用最后真实用户话 + 最近的会话记录近似，不是对整段
  对话的完整总结。
- 阈值是固定数值，不读取 DSH 内部自动压缩配置；换设置后需要手动对齐。
- 依赖可选的 `tokenMeter`；否则只有 `n/a` 和原有的行为。
- 自动记账的路径/URL 是提示，不是永久事实；工作区移动后路径会过期。

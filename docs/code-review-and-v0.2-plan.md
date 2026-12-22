# 对面代码深读 → dsh-brain-route v0.2 计划

2026-12-22 晚。读的是 GitHub 上公开的四个最相近 DSH 插件（下载快照在
`.work/prior_repos/`；括号里是原仓库路径）。这是**代码阅读 + 设计稿**，没有动它们的代码。

> 2026-12-22 20:55 更新：本计划「必做」1–8 已在 v0.2.0 实现（`index.js`、`lib/router.js`、
> `build-index.mjs`、测试 11 个）；**状态/seen 仍只在进程内存**。可选项目没做。

## 一句话结论

我们 0.1 的「关键词分五区 → 取最新 N 条 → 追加一条 user 消息」是能跑的玩具，但
**没有状态、没有相关性、没有去重、没有压缩后重注入、没有兜底**。正式版最值钱的不是
加 embedding 或再叫一个 LLM，而是把这几件“小机构”装上：
**便宜路由（带迟滞）+ 相关/新颖检索 + 预算裁切 + 失败放行 + 压缩重注入**。

## 别人到底怎么做的

### 1. dsh-hybrid-workspace-v2 — 最像“路由 + 上下文预处理”

- `lib/router.js`：按工作区字段给词加权（name/keywords/description/exemplars），词权是
  IDF 覆盖率（`0.48 routeAccept`、`0.1 routeMargin`、`0.14 switchMargin`……），工作区名在
  句中出现还加 0.18。
- 不只看本句：<12 字的短句粘住当前区（`shortSticky: 12`）；换区需要 `pendingSwitch: 2`
  两条同向；有 `explicit-new` 才立即建新区；「最近新话题」有 30 分钟窗口和相似度。
  这就是**迟滞 + 两跳确认**，防一句“好的”或一个共享词把脑区切换。
- `lib/context.js`：给上下文**按字符硬预算**；超了按优先级裁：先最旧最近对话，再未决、
  记忆尾部、全局档案，最后缩标题摘要，规则段留到最后。不是 `slice(0, max)` 硬截。
- `lib/memory.js` 的 `retrieve()`：`0.55*relevance + 0.2*recency + 0.15*importance + 0.1*typePrior`，
  然后贪心 **MMR 式去冗余**（`value - 0.35 * max Jaccard`）。还分
  decision / todo / question / fact，有 superseded/expired/archived 生命周期。
- 接线：`agent/pre-step` 读当前用户话 → `routeMessage()` → `systemPrompt.section` 的
  text 回调按会话 `workspaceId` 渲染 `buildContext(...)`；`session/event` 同步做状态。
  它还有面板、多话题拆段、隔离和大量测试——是正式产品，不是乞丐版。

### 2. dsh-omni-router — 不是每次都动，只在值得时介入

- `session/event` 里抓第一条 `source.kind === 'user'` 的 `user/message` 并分类；把
  taskType/complexity/risk 持久化到 session state；`system-prompt/assemble` 决定是否加
  task contract；**NOOP 时就 `return result`**，简单任务零注入。
- 分类默认是规则（`classifyComplexity` 等）；不确定时才 `llm.stream(... maxTokens: 300)`，
  失败回规则。只有高不确定/风险才进 `plan mode`，甚至有“plan mode 不可用→只读工具”
  的降级。
- 上下文按任务牌给预算：`retrievalBudget = round(maxContextTokens * 0.25)`；有
  `context-capsule` / `dynamic-context` / `evidence` / `completion gate`，属于另一条赛道。
- 可抄的是「**先 NOOP 再介入**」和「LLM 只当模糊时的兜底（有预算、有超时、有 fallback）」。

### 3. Phant0Meow/dsh-meow-memory — 最成熟的“注入交付”工艺

我读的 `src/index.ts` 里：

- `agent/pre-step` 里先 `await next()`，再把快照 **`splice` 到最后一条真实 user 消息之前**，
  不是追加在用户话后面。
- `source.kind === 'user'` 才是真用户话；子代理(`origin === 'subagent'`) 不注入；
  **工具轮/纯插件消息没有真用户话 → 不触发**（所以是“每条用户消息”而不是“每步”）。
- **首轮**：注入长期记忆快照（不是每轮）。**第二条起**：每条用户话跑关键词命中，top-K；
  已 `injected` / `searched` / `accessed` 的 id 不再重复注入（有持久化 seen）。
- **压缩后**：`compaction/end` 无错就 `markReinjectPending`；下一个含真实用户消息的请求
  注入“长期记忆快照 + 本会话查过的项目全景 + 写过的条目”，并清掉待办。
- 整个 `preStepInject` 包在 try/catch 里；注入失败只 `logger.warn` 然后**原样 return
  decision**（fail-open）——注入插件不能把宿主 turn 弄坏。
- 很多事件：`session/event`、`agent/turn-stopping`、`agent/pre-step`、`agent/status`… 还有
  信任门（外来 `.dsh-meow` 不信任就暂停）。我们不需要这么多，但可抄骨架。

### 4. csyangwen/dsh-memory-evolve — 缓存友好与“别注每轮会变的东西”

- 用 `ctx.systemPrompt.context({name:'memory:snapshot', text: (context)=>...})` 注快照；
  它的注释说 DSH 把它**当成 user-role tail message，只在渲染文字变化时才重新追加**，
  保持稳定的 system/history 前缀和 KV cache。
- 有意**不**把每次写入都变的 daily / project log 放进每轮快照（会每轮多一条尾巴、
  破缓存）；只放慢变的 global / user / KEY 记忆，快变的用 memory 工具按需读。
- `keyProgressiveDisclosure`：超过阈值先给摘要，不是全塞。快照还刻意**不嵌每次变化
  的计数**以保缓存。

### 5. Aik358/dsh-auto-memory — “三层车道”和“真话：预算会超”

- 它的 `RECALL-PIPELINE-CODE-DEEPDIVE` 记录了三条车道：每轮 `systemPrompt.context`
  注入（A）、模型主动 `memory_recall`（B，词法 + 语义 RRF 融合）、上下文事件触发的
  主动唤回（C，context-host → pre-step 领包 → reference-tail）。
- 有 L0 摘要索引、按 id 才展开原文（渐进披露）；有节流（新 turn 全量，之后指纹变才
  精简版）、去重、RRF(rank fusion)、重要性加权。
- `INJECT-COST-RESEARCH-20260922.md` 实测：有会话的 FULL 注入文本 **18,291 字符**，
  而 `injectBudgetChars` 是 8,000 —— 占到 **228.6%**。规则段一项就 7,634 字符。
  这是最好的提醒：**预算写的是目标，不是事实；要量真正塞进去的字符。**
- 文件很大（365 MB 仓库）；不照抄它全家桶。

## 0.1 的具体毛病（对应上面对手会怎么做）

1. 只看当前这一句有没有关键词。没命中=完全不动；短句「然后呢」「继续」不会粘上一区。
2. 没有 IDF/字段权重/差距阈值：命中一个「插件」就能把整句拉去 work。
3. `pickRecent` 只看“最新 + 主标签”，不按当前问题相关性；也没去重（下一轮可重复同一条）。
4. 只在 `step === 1`，每轮都可能再注一次同样的 2–4 条；`seen` 不存在。
5. 注入追加在用户话后面，不是**真实 user 消息之前**。
6. 没 catch：如果 index 读取/渲染抛错，可能把宿主 step 弄挂（我们 loadIndex 有 try，
   但整段没有 fail-open 兜底）。
7. 没有压缩后重注入：/compact 后快照被截掉就没了。
8. 无日志/无开关/无预算硬上限（深层时 4 条 300 字可能 888 字符，见实测）。
9. `depth` 只决定条数，没实际调 reasoning effort（这一点保持诚实，别宣称“超级思考”）。

## v0.2 “正式版”的改动清单（按性价比顺序）

**必做（小正式，先把骨架做对）**

1. **每会话路由状态**：`currentRegion`、`lastText`、`seen`（已注入 id/hash）、
   `pendingSwitch`、`lastInjectedAt`。只在内存 + 可选落盘，TTL/上限清掉。
2. **打分路由器**：给区域建立“字段表”（title + 关键词 + 代表话语 exemplar），
   用 token 覆盖 × IDF；`accept` / `margin` 阈值；<12 字粘当前区；换区需连续两次同向
   （或明确说「看 videokit / 换到工程区」立即切）。没有信号就 NOOP。
3. **检索排序**：`0.55 relevance + 0.2 recency + 0.15 importance + 0.1 prior` 的乞丐版；
   `relevance` 用 query token 命中 / 权重和；再用 Jaccard 的 MMR 惩罚压重复；
   已 seen 的 id 排除。**别只取最新**。
4. **硬预算 + 优先级裁切**：`Config.maxChars` 默认例如 900；先放 route 行→最相关记忆→
   最近对话；超出先砍最旧/最低分。字符硬上限，不做 `slice` 截半句。
5. **交付**：把快照 `splice` 到最后一条真实 user 消息**之前**；任何 step 只要含新
   `source.kind === 'user'` 都跑（用 `sid+turn+hash` 去重）；子代理跳过。
6. **fail-open**：pre-step 包 try/catch；任何失败 `return decision` 并只写本地诊断。
7. **压缩后重注入**：`session/event` 的 `compaction/end` 无 error → 标记 pending；
   下一条真实用户话：重注该会话的“脑区快照 + 本会话看过的项目状态”，清 seen 的
   injected 段。没有就只清 flag。
8. **量成本**：每次注入记录实际字符数；`Config.debug` 写 `.brain-route/trace.jsonl`。

**可选（先不做但不封死）**

- `ctx.systemPrompt.context` 的 cache-friendly 形态（像 memory-evolve），用于「区域卡」这种
  慢变内容；快变的检索结果仍走 pre-step 快照，别每轮都追加变尾巴。
- 不确定时的小 LLM tie-break（300 输出 token，规则 fallback）；默认关。
- `brain_route` 检视工具 / 一个页签看“这轮为什么选了这个区、取了什么、多少字”。
- 重复问题检测 / 题目复杂度真正映射到 reasoningEffort（现在没搞清就别说）。
- 面向库的 `trust gate`（只有自己的 `.brain-route` 被信任）。

**验收**

- 单元：路由（sticky/延迟换区/明确切换）、预算裁切到硬上限、seen 排除、压缩后 pending。
- 集成（fake ctx）：注入插在 user 前；无命中零消息；失败原样放行；任何 step 有用户话可触发。
- 实测：发一条命中话后读 session：注入字符数 ≤ maxChars；第二轮同区不重复同片段；
  发送 /compact 后下一轮有重注入。
- 不重导/不定时跑分类；build-index 仍需手动（以后再加自动）。

## 成本提醒

- 「卖个萌先」那轮账本 20:45:04 记的总 tokens 341,700，约 ¥0.009 —— 主要不是 407 字符
  的快照，而是**整个会话上下文已经 34 万 token**，光缓存重读约 ¥0.0068（0.68分），
  加输出约 0.9 分。想把短对话降回 1 分以下，要缩上下文/少把大块工具输出永远留在
  历史里，不是单靠脑区插件。
- 这次读四家代码 + 之前 0.1 那轮 20:43 记账 ¥0.74（20M tokens，工具调用多）；**0.1 的
  总工本大约 0.74，不是小钱**。0.2 建议一次只做上面 1–8，不再下载大仓库。
- `dsh-auto-memory` 的实测说明：有人把 8,000 字符预算实际注成了 18,291 字符。我们
  v0.2 的验收必须量**实际**注入字符，不量“我以为会注多少”。

## 参考（原仓库）

- https://github.com/zuoyuan333/dsh-hybrid-workspace-v2
- https://github.com/qwe225380/dsh-omni-router
- https://github.com/Phant0Meow/dsh-meow-memory
- https://github.com/csyangwen/dsh-memory-evolve
- https://github.com/Aik358/dsh-auto-memory

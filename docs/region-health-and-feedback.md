# 分区健康、反馈学习与遗忘（2026-12-23，v0.6.2）

## 状态里多记两样

- `regionUse`: 每个区 `{hits,lastUsedAt,chosen}`。每次真的走到该区就 +1；问路时用户选了它 `chosen` +1。
- `feedback`: 分诊回答和当时 top 预测不一样时记 `{predicted,chosen,text,at}`（最多 20 条）。

## 自主优化：`optimize-taxonomy.mjs`

`node <plugin-dir>\optimize-taxonomy.mjs --workspace .`

- 读 `.brain-route/sessions/*.json` 的 feedback。
- 对每个「预测和选择不一致」的问路回答，把那条回复里最多 2 个非 stop 词
  加进被选区 keywords → `.brain-route/taxonomy.optimized.json`。
- **不会自动覆盖** taxonomy：先看 optimized，再决定是否存成 `.brain-route/taxonomy.json`。
- 读当前 workspace taxonomy（无则 seed）；没有 feedback 时 optimized 与 base 同。

## 分区遗忘：`region-health.mjs`/报告

同一命令写 `.brain-route/region-health.json`。每个区：

- `vitality = hits × 0.5 ** (ageDays / halfLifeDays)`
- `status`: `no_data`（还没计数）/ `active` / `dormant`（ageDays > 2×半衰期 且 vitality < 0.5）
- 目前只是**报告**，不会自动删区或封区。

## 局限

- 还没有按半衰期自动降低分区权重、合并/拆分分区；只有可审的关键词反馈候选 + 健康报告。
- 旧 state 没有 regionUse，所以初期的 hits 是小样本；需要跑一阵才有意义。

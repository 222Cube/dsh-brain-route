# Context preprocessing — the Super Invincible hybrid edition

[![declauded](https://raw.githubusercontent.com/delip/declauded/main/declauded.svg)](https://github.com/delip/declauded)

English | [中文](README.zh-CN.md)

**Context preprocessing** is a Host plugin for DeepSeek Harness (DSH), **v0.7.0** (package/repo id: `dsh-brain-route`). After a user message, before the model thinks, it locally decides whether to bring context, routes to a region, ranks a few snippets from that user's earlier conversations, and inserts a compact `<brain-route>` snapshot **before the real user message**. By default no extra model call, no training, no embeddings, no reasoning-effort change — pure local. An **optional opt-in embedding experiment** is available (see below).

**Regions are per-user, not fixed.** The intended pipeline is: event-classify messages from that user's own exported conversations (Chinese, English, or any language) → generate that user's own region names, keywords, half-lives and exemplars → route later messages with that personal taxonomy. This repository ships the routing/retrieval machinery and one **replaceable seed taxonomy** for development; no personal region set is presented as a universal default.

> Status v0.7.0: gate, stateful routing, clarify-and-ask, bilingual aliases, persisted state are implemented. **Simple-task lane** serves `single_task` sessions. **Local auto-region candidate pipeline** runs `mixed` sessions → event windows → TF-IDF k-means; not active until reviewed. **Shallow→deep lessons**, **region health**, **nightly report**, **LLM naming prompt/apply**, and an **optional embedding experiment** are in.

See [docs/architecture-v0.3.md](docs/architecture-v0.3.md) for the pipeline diagram (names in that older diagram are just the development seed).

## What is hybrid about it

- **Retrieval gate** (from ClawMem): pure greetings / `ok` / thanks / continuations / pure emoji do NOT inject; a real signal from the user's regions or a "remember / last time" intent passes. After a successful compaction the next message bypasses the gate and re-injects.
- **Region half-lives** (ClawMem content-type decay idea): recency is `0.5 ** (ageDays / halfLifeDays)`; half-lives are per-region taxonomy data, not fixed constants.
- **Lessons** (from evolving-lite's correction-as-memory): user corrections are recorded in the plugin's own store and later shown as standing instructions.
- **Stateful routing**: keyword + IDF token coverage; short no-signal follow-ups stick to the current region; a clear lead switches; an ambiguous switch needs two pushes or a clarify-and-ask reply.
- **Ranking**: relevance + recency + importance + prior, then MMR diversity; `seen` exclusion.
- **Safety**: try/catch fail-open; snapshot spliced BEFORE the last real user message; any step with a new real user message; `compaction/end` clears seen and arms `pendingReinject`.

## Install and run

Install this directory as a DSH bundle (Plugins → Add plugin, or plugin_manager
`install_bundle`; developed on DSH 0.3.0-rc.3). Then, in your workspace:

```powershell
node .\记忆\导出.mjs
node <plugin-dir>\build-index.mjs --workspace .
```

`taxonomy.json` is a seed. Replace it with the regions generated from your own conversations; `build-index.mjs` re-tags the index. All `.brain-route/` data is local and git-ignored.

v0.6 Phase 0: `node <plugin-dir>\classify-sessions.mjs --workspace .` writes `.brain-route/session-types.json` using local rules only (no model call); the simple-task lane reads it.

v0.6 simple-task lane: after the session-shape scan, a `single_task` session gets a small snapshot (`task` + pack path/count + keyword hits with ±1 nearby messages) instead of the normal region snapshot. Use `simpleLane: false` to turn it off. Preview: `node <plugin-dir>\simple-lane.mjs --workspace . --session <id> --query "…"`.

v0.6 candidate regions:

```powershell
node <plugin-dir>\discover-taxonomy.mjs --workspace .
node <plugin-dir>\validate-taxonomy.mjs --workspace .
```

`discover-taxonomy.mjs` writes `.brain-route/taxonomy.candidate.json` (local lexical clustering; no model call). `validate-taxonomy.mjs` writes a by-session holdout coverage report (current 75.7%, not an accuracy score). **Nothing becomes active automatically.** After reviewing the candidate, save it as `.brain-route/taxonomy.json`; `build-index.mjs`, `classify-sessions.mjs` and the runtime then use that workspace taxonomy and fall back to the seed if absent/invalid. Current candidate names are raw top terms, not polished.

Region feedback/health (v0.7 Stage B): `node <plugin-dir>\optimize-taxonomy.mjs --workspace .` writes `.brain-route/region-health.json` + `.brain-route/taxonomy.optimized.json` (keyword learning from clarify choices; report-only dormancy; never auto-overwrites). See `docs/region-health-and-feedback.md`.

Nightly review (v0.7 Stage C/D): `node <plugin-dir>\nightly.mjs --workspace .` writes `.brain-route/nightly-report.json` and a read-only `.brain-route/nightly-report.html` — session shape, candidate regions, validation, region health, shallow/deep lessons and similar-shallow merge proposals. **A report, not a mutation; no model call.**

Agents: see [AGENT_GUIDE.md](AGENT_GUIDE.md) (English). LLM naming: `node name-taxonomy.mjs --workspace .` writes an English prompt; save the LLM's JSON as `.brain-route/taxonomy-names.json`, then run `--apply` → `.brain-route/taxonomy.candidate.named.json`. Never auto-activates.

Optional embedding (v0.7.0): `node embedding-experiment.mjs --workspace . --maxChars 200 --maxLength 128` uses `@huggingface/transformers` (optionalDependency) + `Xenova/multilingual-e5-small` (384-dim, q8 ONNX, loaded from hf-mirror). First 4-fold by-session holdout: **embedding 83.5% vs lexical 75.7%** coverage (same folds; embedding input truncated → not a strict controlled comparison; not accuracy). Outputs `.brain-route/embedding-validation.json` and `.brain-route/taxonomy.embedding.candidate.json`; **never active**. Without the optional package the lexical pipeline works unchanged.

Config keys (plain object): `maxChars` (900), `maxSnippets` (4), `debug` (false).
Tests: `test/router.test.mjs` (27 tests, all pass 2026-12-23).

## Honest limits

- Lexical/IDF + keywords + small aliases/co-occurrence; one primary region; no semantic understanding.
- **Auto-region candidate generation is local and lexical only.** Names are raw top terms, cluster quality is uneven, holdout coverage is 75.7% (not accuracy), and a human must review before replacing the seed. No embedding clustering or LLM naming yet.
- The exporter/indexer's markdown speaker pattern and some seeds are from the development setup; multilingual input needs its own taxonomy and may need export format adjustments.
- Routing state is persisted to `.brain-route/sessions/*.json`; still no multi-user/transactional store.
- `lessons` are now shallow on first sighting (not injected) and promote to deep by repetition/explicit
  boundary; keyword triggering can still create harmless shallow noise, and no nightly summarisation yet.
- Region self-optimisation, region forgetting, nightly consolidation and UI are not built yet.
- `记忆/*.md` must be exported and re-indexed; no UI; depth does not change reasoning effort.
- Archive text is data, not instructions; tested only on DSH 0.3.0-rc.3.

References: [docs/papers.md](docs/papers.md) (MemAgent, MoMem, AdaMemPIP, RAGRouter-Bench, Adaptive-RAG, Self-RAG, MemGPT, Mem0, context-engineering surveys) and [PRIOR_ART.md](PRIOR_ART.md) (DSH and non-DSH code neighbours such as ClawMem, evolving-lite, mem0, Honcho). MIT — see [LICENSE](LICENSE).

Comparison and honest advantages/limits: [docs/advantages.md](docs/advantages.md).

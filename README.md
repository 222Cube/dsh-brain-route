# Context preprocessing — the Super Invincible hybrid edition

[![declauded](https://raw.githubusercontent.com/delip/declauded/main/declauded.svg)](https://github.com/delip/declauded)
[![License: MITNC-1.1](https://img.shields.io/badge/License-MITNC--1.1-red.svg)](https://github.com/the-shop/mitnc/blob/v1.1/LICENSE)

English | [中文](README.zh-CN.md)

**Context preprocessing** is a Host plugin for DeepSeek Harness (DSH), **v0.7.2** (package/repo id: `dsh-brain-route`). After a user message, before the model thinks, it locally decides whether to bring context, routes to a region, ranks a few snippets from that user's earlier conversations, and inserts a compact `<brain-route>` snapshot **before the real user message**. By default no extra model call, no training, no embeddings, no reasoning-effort change — pure local. An **optional opt-in embedding experiment** is available (see below).

**Regions are per-user, not fixed.** The intended pipeline is: event-classify messages from that user's own exported conversations (Chinese, English, or any language) → generate that user's own region names, keywords, half-lives and exemplars → route later messages with that personal taxonomy. This repository ships the routing/retrieval machinery and one **replaceable seed taxonomy** for development; no personal region set is presented as a universal default.

> Status v0.7.2: gate, stateful routing, clarify-and-ask, bilingual aliases, persisted state are implemented. **Simple-task lane** serves `single_task` sessions. **Local auto-region candidate pipeline** runs `mixed` sessions → event windows → TF-IDF k-means; manual candidates wait for review. **First-run auto-bootstrap** creates/loads a personal taxonomy for a fresh workspace. **Shallow→deep lessons**, **region health**, **nightly report**, **LLM naming prompt/apply**, and an **optional embedding experiment** are in. v0.7.2 relicenses the project under MITNC-1.1.

See [docs/architecture-v0.3.md](docs/architecture-v0.3.md) for the pipeline diagram (names in that older diagram are just the development seed).

## Optimization techniques — full list

### 1 · Trigger & session shape

- **Retrieval gate** (ClawMem): pure greetings / `ok` / thanks / continuations / emoji do NOT inject; a "remember / last time" intent passes. After a successful compaction the next message bypasses the gate and re-injects.
- **Session-shape scan**: label distribution, topic-switch cues, label transitions and message count → `single_task` / `mixed` / `unknown`; `unknown` falls back to normal routing.
- **Simple-task lane**: for `single_task`, inject a small snapshot — one-line task summary + session pack path/count + query keyword hits with ±1 nearby messages (no region scan).
- **Stateful routing**: 65% keyword hits + 35% query-token IDF coverage; accept 0.50; <12-char no-signal stays in the current region; a lead of ≥0.08 switches immediately; an ambiguous switch needs 2 consecutive pushes.
- **Clarify-and-ask**: an ambiguous switch instead offers up to two candidates (`1`/`2` or region names); the reply sets `user-choice` and `awaitChoice` persists in session state.

### 2 · Retrieval, ranking & delivery

- **Bilingual lexical layer**: Chinese bigrams + Latin words; multilingual alias groups; Chinese+English taxonomy keywords with ASCII word-boundary matching; a per-corpus co-occurrence table expands the query.
- **Ranking**: 0.55 relevance + 0.20 recency + 0.15 importance + 0.10 author prior; recency = `0.5 ** (ageDays / regionHalfLifeDays)`; MMR diversity penalty 0.35; `seen` and same-text exclusion.
- **Depth + hard budget**: depth 1/2/3 → 2/3/4 snippets; hard `maxChars` 900 (configurable); clip with `…`; inject nothing if nothing fits.
- **Placement**: a `source.kind: brain-route` snapshot user message, spliced immediately before the latest real user message; only real `source.kind:user` records count.

### 3 · State & reliability

- **Session state**: `.brain-route/sessions/<sid>.json` stores current/pending region, pendingCount, seen, handled, awaitChoice, pendingReinject, simpleSeen, regionUse, feedback.
- **Dedupe & compaction**: one handled signature per message; `compaction/end` clears seen and arms `pendingReinject`, so even “然后呢” re-injects once; `awaitChoice` survives reload.
- **Fail-open**: any internal error returns the original decision; subagents are skipped; debug route traces are opt-in.
- **No model call by default**: local-only. Optional dependencies degrade gracefully.
- **First-run auto-bootstrap**: a fresh workspace with `记忆/` exports but no personal taxonomy/candidate runs session-shape → event clustering → writes its own `taxonomy.json` → rebuilds the index on the first pre-step. Snapshot-memoized; `autoBootstrap: false` disables; old seed/candidate workspaces untouched.

### 4 · Learning

- **Shallow→deep lessons**: first sighting = shallow (strength 1, 7-day half-life), stored but NOT injected; decayed strength ≥3 or an explicit boundary (“记住 / 不许 / 不要叫我” etc.) promotes to deep (3650-day half-life) as a standing instruction.
- **Choice-feedback learning**: when a clarify answer differs from the top guess, the chosen region learns up to two terms from that reply (candidate file only).
- **Region health / forgetting**: `hits × 0.5 ** (ageDays / halfLifeDays)` produces `active / dormant / no_data`; dormant is report-only; `regionUse` mirrors actual use.
- **Nightly review**: read-only HTML/JSON combining lesson decay, similar-shallow merge candidates (token Jaccard), region health, candidates and validation.

### 5 · Auto-region candidate pipeline (experimental only)

- **Event windows**: from `mixed` sessions, 12 messages per window, stride 6; tokenize + stop-word/IDF + deterministic spherical k-means → 8 candidate regions from 1,038 windows (16 sessions).
- **Review gate**: write `.brain-route/taxonomy.candidate.json` only. After human review, copy it to `.brain-route/taxonomy.json`; index/session/runtime read that workspace taxonomy and fall back to the seed. The old six regions stay active until then.
- **Holdout validation**: 4-fold by-session; candidate keywords route 786/1,038 = 75.7% of held-out events to a region (coverage, not accuracy).
- **LLM naming**: English prompt (`name-taxonomy.mjs`) → LLM JSON → `.brain-route/taxonomy.candidate.named.json` (never auto-enabled).
- **Optional embeddings**: `@huggingface/transformers` + `Xenova/multilingual-e5-small` (384d, q8 ONNX); 4-fold coverage 83.5% vs 75.7% lexical baseline (same folds; embedding text truncated to 200 chars/128 tokens, so not a strict controlled comparison). Outputs `.brain-route/embedding-validation.json` and `.brain-route/taxonomy.embedding.candidate.json`; not active.

**Borrowed from**: ClawMem (gate, half-life), evolving-lite (lessons), dsh-hybrid-workspace-v2 (hysteresis, MMR, budget), dsh-meow-memory (insertion before user, seen, re-injection, fail-open), dsh-memory-evolve (slow snapshots), dsh-omni-router (NOOP), RAGRouter-Bench 2026 (lexical IDF as the cheap first layer).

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

`discover-taxonomy.mjs` writes `.brain-route/taxonomy.candidate.json` (local lexical clustering; no model call). `validate-taxonomy.mjs` writes a by-session holdout coverage report (current 75.7%, not an accuracy score). **A candidate discovered this way does not auto-activate.** After reviewing, save it as `.brain-route/taxonomy.json`; `build-index.mjs`, `classify-sessions.mjs` and the runtime then use that workspace taxonomy and fall back to the seed if absent/invalid.

v0.7.1 first-run auto-bootstrap: a **fresh workspace** with `记忆/` exports but no `.brain-route/taxonomy.json` and no `.brain-route/taxonomy.candidate.json` runs session-shape → event clustering → writes its own `taxonomy.json` → rebuilds the index on the first pre-step. `bootstrap.json` records the result and a memory snapshot is not retried forever; `autoBootstrap: false` turns it off. Existing seed/candidate workspaces (like this dev workspace) are not touched. It needs `记忆/*.md` exports; with no mixed sessions yet, it waits. Auto-generated names are raw top terms (`needsReview: true`).

Region feedback/health (v0.7 Stage B): `node <plugin-dir>\optimize-taxonomy.mjs --workspace .` writes `.brain-route/region-health.json` + `.brain-route/taxonomy.optimized.json` (keyword learning from clarify choices; report-only dormancy; never auto-overwrites). See `docs/region-health-and-feedback.md`.

Nightly review (v0.7 Stage C/D): `node <plugin-dir>\nightly.mjs --workspace .` writes `.brain-route/nightly-report.json` and a read-only `.brain-route/nightly-report.html` — session shape, candidate regions, validation, region health, shallow/deep lessons and similar-shallow merge proposals. **A report, not a mutation; no model call.**

Agents: see [AGENT_GUIDE.md](AGENT_GUIDE.md) (English). LLM naming: `node name-taxonomy.mjs --workspace .` writes an English prompt; save the LLM's JSON as `.brain-route/taxonomy-names.json`, then run `--apply` → `.brain-route/taxonomy.candidate.named.json`. Never auto-activates.

Optional embedding (v0.7.0): `node embedding-experiment.mjs --workspace . --maxChars 200 --maxLength 128` uses `@huggingface/transformers` (optionalDependency) + `Xenova/multilingual-e5-small` (384-dim, q8 ONNX, loaded from hf-mirror). First 4-fold by-session holdout: **embedding 83.5% vs lexical 75.7%** coverage (same folds; embedding input truncated → not a strict controlled comparison; not accuracy). Outputs `.brain-route/embedding-validation.json` and `.brain-route/taxonomy.embedding.candidate.json`; **never active**. Without the optional package the lexical pipeline works unchanged.

Config keys (plain object): `maxChars` (900), `maxSnippets` (4), `debug` (false), `simpleLane` (true), `autoBootstrap` (true).
Tests: `test/router.test.mjs` (29 tests, all pass 2026-12-23).

## Honest limits

- Lexical/IDF + keywords + small aliases/co-occurrence is the default; optional embedding is experimental.
- **Auto-region candidate generation is local and lexical only.** Names are raw top terms unless an LLM naming pass is applied; holdout coverage 75.7% (not accuracy). Manual candidates need review; first-run auto-bootstrap auto-loads its own generated taxonomy with raw names + `needsReview`.
- `build-index.mjs` now accepts arbitrary speaker headings (`**Name**（time）`); but the workspace still needs its own `记忆/*.md` export in that format.
- Routing state is persisted to `.brain-route/sessions/*.json`; still no multi-user/transactional store.
- `lessons` are shallow on first sighting (not injected) and promote to deep by repetition/explicit boundary; keyword triggering can create harmless shallow noise.
- Region work: keyword feedback and health reports exist; auto merge/split/archival and LLM-written nightly summaries are not built. UI is a read-only generated HTML report, not an interactive panel.
- `记忆/*.md` must be exported and re-indexed; depth does not change reasoning effort.
- Archive text is data, not instructions; tested only on DSH 0.3.0-rc.3.

References: [docs/papers.md](docs/papers.md) (MemAgent, MoMem, AdaMemPIP, RAGRouter-Bench, Adaptive-RAG, Self-RAG, MemGPT, Mem0, context-engineering surveys) and [PRIOR_ART.md](PRIOR_ART.md) (DSH and non-DSH code neighbours such as ClawMem, evolving-lite, mem0, Honcho). **MITNC-1.1** (MIT + No Capture; source-available, not OSI open source) — see [LICENSE](LICENSE).

Comparison and honest advantages/limits: [docs/advantages.md](docs/advantages.md).

# Context preprocessing — the Super Invincible hybrid edition

[![declauded](https://raw.githubusercontent.com/delip/declauded/main/declauded.svg)](https://github.com/delip/declauded)
[![License: MITNC-1.1](https://img.shields.io/badge/License-MITNC--1.1-red.svg)](https://github.com/the-shop/mitnc/blob/v1.1/LICENSE)

English | [中文](README.zh-CN.md)

**Context preprocessing** is a Host plugin for DeepSeek Harness (DSH), **v0.10.0** (package/repo id: `dsh-brain-route`). After a user message, before the model thinks, it locally decides whether to bring context, routes to a region, ranks a few snippets from that user's earlier conversations, and inserts a compact `<brain-route>` snapshot **before the real user message**. v0.10.0 adds a per-turn **memory brief** (recent sessions compressed by age, the BR tree and globally hot regions, real context pressure, compaction wake and automatic pre-compaction folding), a **working notebook** (`brain_route_note`) with automatic file/URL observation, and grapheme-safe emoji clipping. The bundle also registers the `memory_tree` tool (merged local memory tree) and `brain_route_fold` (region-aware folding). By default no extra model call, no training, no embeddings, no reasoning-effort change — pure local. An **optional opt-in embedding experiment** is available (see below).

**Regions are per-user, not fixed.** The intended pipeline is: event-classify messages from that user's own exported conversations (Chinese, English, or any language) → generate that user's own region names, keywords, half-lives and exemplars → route later messages with that personal taxonomy. This repository ships the routing/retrieval machinery and one **replaceable seed taxonomy** for development; no personal region set is presented as a universal default. **BR owns all of its regions and finer partitions**: coarse regions are the primary candidate set, and BR's own bootstrap may cluster inside a coarse region to produce `region.subtopics`. The optional memory tree is no longer the source of BR subtopics, and no personal examples are bundled.

> Status v0.10.0: gate, stateful routing, clarify-and-ask, bilingual aliases, persisted state are implemented. **Simple-task lane** serves `single_task` sessions. **Local auto-region candidate pipeline** runs `mixed` sessions → event windows → TF-IDF k-means; manual candidates wait for review. **First-run auto-bootstrap** creates/loads a personal taxonomy for a fresh workspace and can generate BR-owned subtopics inside each coarse region. **Shallow→deep lessons**, **region health**, **nightly report**, **LLM naming prompt/apply**, and an **optional embedding experiment** are in. **v0.8** merged the local `memory_tree` tool, added incremental index/tree rebuilds, and region-aware folding (`brain_route_fold`). **v0.9.0** adds a copy-paste portable export prompt for any AI, makes BR subtopics BR-owned, and makes the memory tree fully optional for BR. **v0.9.1** adds a compact omitted-entries line inside the same 900-character snapshot cap. **v0.10.0** adds the every-turn memory brief, hot-region ledger, context-pressure auto-fold, compaction wake, working notebook and grapheme-safe clipping. v0.7.2 relicensed the project under MITNC-1.1.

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
- **First-run auto-bootstrap**: a fresh workspace with `记忆/` exports but no personal taxonomy/candidate runs session-shape → event clustering (plus BR-owned subtopics inside large coarse regions) → writes its own `taxonomy.json` → rebuilds the index on the first pre-step. Snapshot-memoized; `autoBootstrap: false` disables; old seed/candidate workspaces untouched.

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

### 6 · v0.8 update: merged memory tree, incremental rebuilds & region folding

- **Merged `memory_tree` tool**: the local-only `dsh-memory-tree` v0.2.0 is merged into this bundle as `memory-tree/`, so one plugin registers both brain-route preprocessing and `memory_tree`. It builds a layered local memory: region → topic → evidence chunk → original messages with file:line pointers. Deterministic, local-only, no model call; it reuses brain-route labels and its own `build-index.mjs` for label refresh.
- **Incremental rebuilds**: the export script only rewrites changed exports. `build-index.mjs` caches per-file classification entries in `.brain-route/index-cache.json` (keyed by file signature + taxonomy + cache version); only changed files are reclassified. The memory tree caches per-file chunk cards in `.memory-tree/chunks/<export>.json` (keyed by file signature + taxonomy stamp + segmentation gap); only changed files are parsed/chunked, while the topic layer is recomputed from cached chunks for consistency. A fixture verified incremental == from-scratch for both index and tree.
- **Region-aware folding (`brain_route_fold`)**: classifies real user turns on the current session surface into brain-route region runs (short/unknown turns inherit the previous region), then removes everything older than the current region run from the model-visible surface and replaces it with one short pointer message. The current region run and everything after it stay intact. It uses the model-free `compaction/prune` shadow-price protocol + a surface replace; the raw session log and memory exports keep every original event. Supports `dry_run`.
- **Subtopics ownership (superseded in v0.9.0)**: v0.8.4 briefly derived work subtopics from `.memory-tree/topics.json`. v0.9.0 moves every BR subtopic back into BR's own taxonomy (see §7); the optional memory tree is not read by BR.
- **Region candidate priority (v0.8.5)**: BR's coarse regions are the **high-priority / primary region candidate set**. The memory-tree's automatic topic-clustering helpers (`clusterTopicRecords` / `selectKeywordTopics`) are intentionally **not wired** into topic generation for now: they are parked because hand-reviewed/assistant-curated BR-style region design is preferred. For now memory-tree topics come only from the workspace-owned editable topic directory; there is no automatic "topics from conversations" step. This is a documented design decision, not a missing switch.
- **Tests**: `test/router.test.mjs` (32/32), `test/fold.test.mjs` (7/7), `memory-tree/test/tree.test.mjs` (9/9). Full history: [CHANGELOG.md](CHANGELOG.md).

### 7 · v0.9.0: portable export & BR-owned nested regions

- **Any-AI portable export**: [docs/portable-export-prompt.md](docs/portable-export-prompt.md) contains copy-paste Chinese and English prompts. Any AI holding the user's history can turn it (or an existing export) into BR-readable `记忆/YYYY-MM-DD_xxxxxxxx.md` files: speaker heading `**Name**（YYYY-MM-DD HH:MM:SS）`, original-language visible messages, no fabricated content, sensitive credentials redacted. DSH-specific exporter scripts are optional; the file format is the interface.
- **BR bootstrap now makes the finer layer**: when `buildCandidateTaxonomy()` / first-run auto-bootstrap runs, each large coarse cluster (12+ events) is clustered again **inside that region** with the same local TF-IDF spherical k-means. Result: `region.subtopics` (`id`, raw-term `title`, `keywords`, `size`, `needsReview: true`, `generatedBy: 'br-bootstrap-kmeans'`), max six subtopics per region, at least two surviving subclusters. Raw names need review/naming; no model call is added. `discover-taxonomy.mjs` prints these subtopics alongside the coarse regions.
- **BR taxonomy is the only BR source**: `lib/router.js` no longer reads `.memory-tree/topics.json`. Coarse region matching includes the user's own BR subtopic keywords, so a project word can still route to its coarse region and then to its subtopic. All regions can carry subtopics, not only `work` (work displays as `work/<subtopic>` when a user's taxonomy has a `work` region). Folding uses `<region>/<subtopic>` run keys for any region; generic messages inherit the active coarse region's subtopic.
- **Memory tree becomes optional**: BR works with no `.memory-tree/` at all. Memory-tree topics remain its own optional editable directory; its automatic topic-clustering helpers stay parked (v0.8.5 decision). The package still ships no user topics.
- **v0.9.1 — omitted-entries line**: the normal region snapshot now reserves room inside the same hard `maxChars` budget for one compact line such as `not in this snapshot: 4 of 5 region entries (1 shown earlier; 3 other candidates not selected); other candidates: "…", "…". Ask to drill down or use memory_tree.` It tells the model how much of the region is intentionally left out and gives up to two short omitted clues; the line is itself capped at 220 characters. It may displace one snippet under a tight budget, but the block never exceeds 900 characters. The simple-task lane is unchanged.
- **v0.9.2 — comments/structure/docs only (no runtime behavior change)**: module-contract headers and JSDoc across `index.js`, `lib/*`, `memory-tree/index.js` and `memory-tree/lib/tree.js`; `brain_route_fold` was extracted from `apply()` into a top-level `createFoldTool()` factory; [AGENT_GUIDE.md](AGENT_GUIDE.md) gained an “Initialization and self-check” checklist and stale seed/candidate wording was removed. Routing, injection, folding and bootstrap behavior are unchanged.
- **Tests**: `test/router.test.mjs` (32/32), `test/fold.test.mjs` (7/7), `memory-tree/test/tree.test.mjs` (9/9).

### 8 · v0.10.0: memory brief, working notes & emoji fix

- **Every-turn memory brief** (separate from the region snapshot; default `memoryBriefMaxChars` 1500): a hard-capped `<brain-route>` block before the real user message. It carries a context gauge, the BR taxonomy tree, hot regions, recent sessions with age-based forgetting tiers (≤2 days keeps focus + previous step; ≤7 days one line; ≤30 days shorter; >30 days normally omitted), relevant working notes and deep standing lessons. Trivia still hits the original gate; after compaction the next message forces a wake. See [docs/memory-brief.md](docs/memory-brief.md).
- **Recent-session layer**: live per-session cards (`.brain-route/memory/cards/<sid>.json`) overlay exported history from `.brain-route/index.json`; the current session is excluded. Titles are local extractive pointers, not LLM summaries. No extra model call.
- **Global hot-region ledger** (`.brain-route/memory/usage.json`): real region uses aggregated by UTC day and seeded on first use from existing per-session `regionUse`. Hotness = `Σ log1p(count_day) × 0.5^(ageDays/7)`. Ambiguous classifications get a small prior toward already-scored hot regions; explicit region names, strong keyword matches and manual clarify choices win. The brief also names a vague-request lean.
- **Real context pressure + pre-compaction folding**: reads optional `tokenMeter.contextPressure(session)`; if unavailable, displays `n/a` rather than guessing. Default thresholds: warn 55%, save 60%, auto-fold 65%, DSH auto-compact reference 70%. At 65% BR auto-folds history older than the current region run using the existing model-free prune+replace protocol, before DSH's own auto-compaction. `compaction/end` stores a wake card (region, last user ask, touched files/URLs) and the next message receives it once.
- **Working notebook**: `brain_route_note` (`save` / `search` / `list`) records file paths, URLs, line anchors and conclusions in `.brain-route/memory/notes.json`. Successful `read`/`write`/`edit`/`apply_patch` and web tool calls are observed through `tools/post-execute`; auto observations never overwrite explicit summaries. Only cue-relevant or recent same-region notes are injected.
- **Emoji root cause fixed**: `safeSlice` / `clipText` now cut at grapheme boundaries, so ZWJ families, flags, skin tones and variation sequences are never split; `cleanText` also ends with `.toWellFormed()`. The previous half-emoji crash from `describeOmitted()` is covered by tests, and remaining model-facing raw clips in index/lessons/feedback/taxonomy/simple-lane/memory-tree were switched to safe helpers.
- **Tests**: router 32/32, fold 7/7, memory 11/11, memory-tree 9/9.

### 9 · v0.11.0: workspace map — files tied to regions, hot memory and the memory tree

- **Workspace map ledger** (`.brain-route/memory/workspace-map.json`): every recorded workspace file keeps its relative path, name, extension, size, mtime, existence, produced/edited/used/deleted/moved/mentioned role counts, per-BR-region and subtopic attribution, recent session ids, recall counters and explicit note summary/tags. URLs stay in the notebook; internal stores, `node_modules`, `.pnpm-store`, `.git` and `__pycache__` are skipped. See [docs/workspace-map.md](docs/workspace-map.md).
- **Synchronized with memory**: successful file tools update the map through the same `tools/post-execute` observation as `notes.json` (write/create → produced, edit/apply_patch → edited unless the patch declares Add/Delete, read → used, delete/move → deleted/moved). `brain_route_note save` contributes explicit summaries/tags.
- **Recalled memory also records files**: the memory brief adds a compact `region files` section listing files linked to the current BR region (inside the existing `memoryBriefMaxChars` cap); only lines actually injected count as `brief` recall. Hot regions keep using `usage.json`; `workspace_map action=hot` returns their files and marks `hot` recall. `memory_tree` search/open cards gain a `files` field when the card's source sessions touched files; links use real session short ids, keyword-only topic matches are always candidates.
- **New tool** `workspace_map`: `search` / `region` / `topic` / `hot` / `stats` / `list`.
- **Human view**: `0_工作区地图.md` gets a generated block between `BR:WORKSPACE-MAP:START` and `END` markers; hand-written content outside the markers is preserved.
- **Limits**: no historical file-usage backfill for sessions before this release; topic candidates are keyword guesses; moved paths keep history with `exists: false`.
- **Tests**: new `test/workspace-map.test.mjs` (8/8); full suite router 32/32, fold 7/7, memory 11/11, workspace-map 8/8, memory-tree 9/9 (67 total).

### 10 · v0.11.1: decaying file weight

- **Weight with forgetting**: each file now keeps an `activity` day ledger. Every successful file observation and every memory recall (brief / tree / hot / tool) adds one count; weight = `Σ_day log1p(count_day) × 0.5^(ageDays / halfLifeDays)`, default half-life **7 days** (`workspaceMapHalfLifeDays`), mirroring the hot-region ledger.
- **Memory and files move together**: a file gains weight when it is used or when its memory shows it in the brief; when the region/memory is not used, no new counts arrive and the weight decays. Region-file ranking in the memory brief, `workspace_map` region/topic/hot/search, and the generated `0_工作区地图.md` all use the weight (the markdown and tool output show `weight` / `权重`).
- **Migration**: entries created before v0.11.1 fall back to `lastSeen` + existing role/recall counts and carry those counts into the day ledger on their next touch.
- **Tests**: `test/workspace-map.test.mjs` (9/9); full suite 68 (router 32/32, fold 7/7, memory 11/11, workspace-map 9/9, memory-tree 9/9).

## Install and run

Install this directory as a DSH bundle (Plugins → Add plugin, or plugin_manager
`install_bundle`; developed on DSH 0.4.0-rc.1, `engines.dsh: ^0.4.0-rc.1`). Then, in your workspace:

Step-by-step initialization and self-check (for agents): see
[AGENT_GUIDE.md](AGENT_GUIDE.md#initialization-and-self-check).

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

Config keys (plain object): `maxChars` (900), `maxSnippets` (4), `debug` (false), `simpleLane` (true), `autoBootstrap` (true), `memoryBrief` (true), `memoryBriefMaxChars` (1500), `lowContextAt` (0.20), `warnContextAt` (0.55), `saveContextAt` (0.60), `foldContextAt` (0.65), `autoCompactAt` (0.70, display/reference), `autoFold` (true), `hotBias` (true), `workspaceMap` (true), `workspaceMapHalfLifeDays` (7).
Tests: `test/router.test.mjs` (32/32), `test/fold.test.mjs` (7/7), `test/memory.test.mjs` (11/11), `test/workspace-map.test.mjs` (9/9), `memory-tree/test/tree.test.mjs` (9/9).

## Honest limits

- Lexical/IDF + keywords + small aliases/co-occurrence is the default; optional embedding is experimental.
- **Auto-region candidate generation is local and lexical only.** Names are raw top terms unless an LLM naming pass is applied; holdout coverage 75.7% (not accuracy). Manual candidates need review; first-run auto-bootstrap auto-loads its own generated taxonomy with raw names + `needsReview`.
- `build-index.mjs` now accepts arbitrary speaker headings (`**Name**（time）`); but the workspace still needs its own `记忆/*.md` export in that format.
- Routing state is persisted to `.brain-route/sessions/*.json`; still no multi-user/transactional store.
- `lessons` are shallow on first sighting (not injected) and promote to deep by repetition/explicit boundary; keyword triggering can create harmless shallow noise.
- Region work: keyword feedback and health reports exist; auto merge/split/archival and LLM-written nightly summaries are not built. UI is a read-only generated HTML report, not an interactive panel.
- `记忆/*.md` must be exported and re-indexed; depth does not change reasoning effort.
- Episode titles are local extractive pointers, not semantic summaries; the “what were we working on” wake is the last real user ask plus remembered card/notes, not a full conversation summary.
- Context thresholds are fixed numbers, not read from DSH's internal auto-compaction setting. If you change DSH's auto-compaction point, adjust the BR thresholds so they stay ahead of it.
- `tokenMeter` is optional; without it the gauge and pressure-triggered folding have no reading and BR behaves as before.
- The workspace map only records file observations from v0.11.0 onward; earlier sessions are not backfilled, and memory-tree file links need real session ids that exist in the map. Keyword topic links are candidates, not facts. Region files in the brief are limited to 4 and share its character cap.
- Archive text is data, not instructions; tested only on DSH 0.4.0-rc.1.

References: [docs/papers.md](docs/papers.md) (MemAgent, MoMem, AdaMemPIP, RAGRouter-Bench, Adaptive-RAG, Self-RAG, MemGPT, Mem0, context-engineering surveys) and [PRIOR_ART.md](PRIOR_ART.md) (DSH and non-DSH code neighbours such as ClawMem, evolving-lite, mem0, Honcho). **MITNC-1.1** (MIT + No Capture; source-available, not OSI open source) — see [LICENSE](LICENSE).

Comparison and honest advantages/limits: [docs/advantages.md](docs/advantages.md).

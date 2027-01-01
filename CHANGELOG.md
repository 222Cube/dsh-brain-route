# Changelog

## 0.11.1 — 2027-01-01 (decaying file weight, ranked like memory hotness)

- **File weight with forgetting** (`lib/workspace-map.js`): each file keeps an `activity` day ledger (`YYYY-MM-DD` → count). Every file observation and every memory recall (brief / tree / hot / tool) adds one count; weight = `Σ_day log1p(count_day) × 0.5^(ageDays / halfLifeDays)`. Default half-life is **7 days**, the same shape as the global hot-region ledger, configurable with `workspaceMapHalfLifeDays`.
- **Where it matters**: `filesForRegion()` ranks by weight (then recent), so the memory brief's `region files` section prefers frequently used files and lets unused ones sink; `workspace_map` region/topic/hot/search already return and use the weight; `0_工作区地图.md` shows `权重 N.NN` and sorts each region by weight. Files tied to a memory region gain weight when that region's memory shows them and decay when it is not used — memory and file weight move together.
- **Migration**: pre-0.11.1 entries have no day ledger; the weight falls back to `lastSeen` + existing role/recall counts, and on the next observation/recall those old counts are carried into the day ledger once before new activity is added.
- **Tests**: `test/workspace-map.test.mjs` now 9/9 (new weight/decay/recall/brief-order test). Full suite 68: router 32/32, fold 7/7, memory 11/11, workspace-map 9/9, memory-tree 9/9.
- **Docs/config**: READMEs, AGENT_GUIDE, docs/workspace-map.md, package metadata; new config key `workspaceMapHalfLifeDays` (default 7).

## 0.11.0 — 2027-01-01 (workspace map: files tied to regions, hot memory and the memory tree)

- **Workspace map store** (`lib/workspace-map.js`, `.brain-route/memory/workspace-map.json`): per-file path/name/dir/ext, size/mtime/exists, roles (produced / edited / used / deleted / moved / mentioned), region and subtopic attribution, session history, recall counters (brief / tree / hot / tool), explicit summary/tags, and keyword topic candidates. Only workspace-local files; internal `.brain-route/memory`, `node_modules`, `.pnpm-store`, `.git` and `__pycache__` observations are skipped; URLs stay in `notes.json`.
- **Automatic sync**: the existing `tools/post-execute` hook that feeds the notebook now also updates the map for successful file tools (write/create → produced, edit/apply_patch → edited unless the patch declares Add/Delete, read/read_image → used, delete/move → deleted/moved), with the session's current BR region/subtopic and real session id. `brain_route_note save` adds explicit summaries/tags (role mentioned) without auto observations overwriting them.
- **Long-term and hot memory**: the memory brief gains a compact `region files (<region>; produced/used by that memory):` section inside the same hard cap; only lines actually injected are marked as recalled (`brief`). Hot regions use the same `usage.json`; `workspace_map action=hot` returns each hot region's files and marks `hot` recall. A new `workspace_map` tool supports search / region / topic / hot / stats / list.
- **Memory tree linkage**: `memory_tree` search/open results carry a `files` field for cards whose source chunks come from sessions that touched files in the map. Links use real session short ids (`记忆/YYYY-MM-DD_<shortid>.md`); keyword topic matches are always labelled candidates. Attached files are marked `tree` recall. No empty guesses when no session history exists.
- **Human view**: `0_工作区地图.md` gets a generated block between `<!-- BR:WORKSPACE-MAP:START -->` and `END`; hand-written content outside the markers is preserved. Includes per-region file lines (role, size, mtime, subtopic, topic candidates, recall count, summary) and a topic-candidate list. Created/appended when markers are missing.
- **Config and docs**: `workspaceMap: true` by default (`false` disables the map, tool and brief section). New `docs/workspace-map.md`; both READMEs, AGENT_GUIDE, locale metadata and package metadata updated.
- **Limits stated plainly**: no automatic historical backfill of file usage from before this release; topic links are keyword candidates unless verified by session ids through `memory_tree`; moved paths keep history but mark `exists: false`.
- **Tests**: new `test/workspace-map.test.mjs` (8/8). Full suite: router 32/32, fold 7/7, memory 11/11, workspace-map 8/8, memory-tree 9/9 (67 tests total, run directly in-process).

## 0.10.0 — 2026-12-31 (memory brief, working notes, grapheme-safe emoji clipping)

- **Every-turn memory brief** (`lib/memory-brief.js`): a second, hard-capped `<brain-route>` block (default `memoryBriefMaxChars` 1500) inserted before the existing region snapshot. It carries context pressure, hot regions, the BR tree, recent sessions with progressive compression by age, relevant working notes and standing (deep) lessons. Trivia still hits the original gate; after compaction the first message forces a wake.
- **Recent-session / forgetting layer** (`lib/memory-store.js`): live per-session cards (`.brain-route/memory/cards/<sid>.json`) overlay exported history from `.brain-route/index.json`; recent episodes are one-line local pointers, older tiers get shorter titles, >30-day episodes are normally omitted. Cards are updated by real user turns and survive DSH auto-compaction. No model call is added.
- **Global hot-region ledger** (`usage.json`): real region uses are aggregated by UTC day (first creation seeds from existing `sessions/*.json` `regionUse`). Hotness is `Σ log1p(count_day) × 0.5^(ageDays/7)`. Ambiguous classifications get a small prior toward regions that already scored; explicit region names, strong keyword matches and manual clarify choices are never overridden. The brief also names a vague-request lean.
- **Real context-pressure gauge**: reads the optional `tokenMeter.contextPressure(session)` (`pressureTokens / contextWindow`); unavailable fields display `n/a` instead of guessing. Default thresholds: warn 55%, save 60%, auto-fold 65%, DSH auto-compact reference 70% (configurable). At 65% BR auto-folds history older than the current region run through the existing model-free prune+replace protocol, ahead of DSH's own auto-compaction.
- **Compaction wake**: `compaction/end` now stores a wake card (current region, last real user ask, recent user messages, files/URLs touched by the session) on the session card, clears `memoryHandled`, and arms the existing `pendingReinject`. The next message gets a `wake — context before the last compaction` section once; low pressure can re-show a stored wake.
- **Working notebook**: new `brain_route_note` tool (`save` / `search` / `list`) for file paths, URLs, line anchors and conclusions. Successful file tool calls and web fetches/searches are also observed through `tools/post-execute` and recorded automatically (`.brain-route/memory/notes.json`, capped, auto entries never overwrite explicit summaries). The brief only injects notes relevant to the user's cue or recent same-region work.
- **Root-cause emoji fix carried into this release**: `safeSlice` / `clipText` now cut at grapheme boundaries (`lib/text-utils.js`), so a family/ZWJ emoji, flag, skin tone or variation sequence is never split; `cleanText` also ends with `.toWellFormed()`. The previous `describeOmitted()` crash (half an emoji → malformed JSON escape) is covered by regression tests. The remaining raw model-facing clips in `build-index.mjs`, lessons, feedback candidates, taxonomy discovery, simple-lane and memory-tree were switched to the safe helpers.
- **Docs/tests**: new `docs/memory-brief.md`; READMEs/AGENT_GUIDE/locale/package metadata updated; adds `test/memory.test.mjs` (11 tests). Full suite: router 32/32, fold 7/7, memory 11/11, memory-tree 9/9.
- Config additions: `memoryBrief`, `memoryBriefMaxChars`, `lowContextAt`, `warnContextAt`, `saveContextAt`, `foldContextAt`, `autoCompactAt`, `autoFold`, `hotBias`. All memory stores are workspace-local and fail-open.

## 0.9.2 — 2026-12-30 (comments, structure and docs only; no runtime behavior change)

- **Agent-readable comments**: `index.js` and `lib/router.js` now start with a short module contract (responsibilities, config keys, data shapes, ownership rules); helper/export functions that lacked docs got one-line JSDoc. `lib/fold.js` and `memory-tree/index.js` got explicit API/contract headers.
- **Structure**: the `brain_route_fold` tool definition was extracted out of `apply()` into a top-level `createFoldTool()` factory (same tool name, parameters, behavior and registration).
- **Initialization documents**: `AGENT_GUIDE.md` now has an “Initialization and self-check” checklist (install/load, exports, active taxonomy, index, session shape, first-run bootstrap, session state, optional memory tree) and its stale “six regions / 8-region candidate” wording was removed. Both READMEs link to the checklist.
- Tests: router 32/32, fold 7/7, memory-tree 9/9.

## 0.9.1 — 2026-12-29

- **Injected block now describes what it left out**: `pickRelevant()` can fill a metadata object with the region total, seen count, selected count, other unselected candidates and up to two short omitted clues. `composeInjection()` adds one compact line, by default like `not in this snapshot: 4 of 5 region entries (1 shown earlier; 3 other candidates not selected); other candidates: "…", "…". Ask to drill down or use memory_tree.`
- The omitted line is part of the same hard `maxChars` budget (default 900 for the whole block), is itself capped at 220 characters, and can displace a snippet when the budget is tight. The simple-task lane is unchanged. No extra model call.
- Tests: router 32/32, fold 7/7, memory-tree 9/9.

## 0.9.0 — 2026-12-29

- **Any-AI portable memory export**: added `docs/portable-export-prompt.md` with copy-paste Chinese and English prompts. Any AI can turn its accessible conversation history (or an existing export) into BR-readable `记忆/YYYY-MM-DD_xxxxxxxx.md` files with the required speaker/timestamp heading, original-language visible messages, redaction of credentials, and no fabrication. No DSH-specific exporter is required. The prompt explicitly tells the other AI not to create BR taxonomy or memory-tree topics as a side effect.
- **BR bootstrap now owns the finer layer**: `buildCandidateTaxonomy()` clusters each large coarse region's own events (12+ events) again with the existing local TF-IDF spherical k-means. Subtopics are written as that region's `subtopics` (`id`, raw-term `title`, `keywords`, `size`, `needsReview: true`, `generatedBy: 'br-bootstrap-kmeans'`), limit six per region, minimum two surviving subclusters. `discover-taxonomy.mjs` prints them; no LLM call is added. First-run auto-bootstrap writes them into the new personal taxonomy.
- **BR subtopics decoupled from the optional memory tree**: `lib/router.js` no longer reads `.memory-tree/topics.json` (the v0.8.4 derivation is removed). Coarse region matching now includes that region's own BR subtopic keywords, so project words can route to the coarse region and then its subtopic. All regions may carry subtopics, not only `work`; injection and folding show `<region>/<subtopic>`.
- **Folding generalized**: `lib/fold.js` splits runs by BR-owned subtopics for any coarse region and generic messages inherit that region's active subtopic.
- **Memory tree remains optional**: BR works with no `.memory-tree/` directory. Memory-tree topics remain its own editable directory; its automatic topic clustering stays parked (v0.8.5 decision). The package ships no user topics.
- Tests: router 31/31, fold 7/7, memory-tree 9/9.

## 0.8.5 — 2026-12-29

- **Documented design decision (no runtime behavior change)**: BR coarse regions are the high-priority / primary region candidate set. The merged memory-tree's automatic topic-clustering helpers (`clusterTopicRecords` / `selectKeywordTopics`) are intentionally not wired into generation for now and are parked; hand-reviewed / assistant-curated BR-style division is preferred.
- Memory-tree topics therefore remain workspace-owned (`<workspace>/.memory-tree/topics.json`), and work subtopics continue to derive from that user's own `work` topic entries. Added the decision to README (EN + zh-CN), AGENT_GUIDE and package metadata so future maintainers do not mistake the unused clustering code for a missing switch.
- No code paths changed; tests remain router 30/30, fold 6/6, memory-tree 9/9.

## 0.8.4 — 2026-12-29

- **Privacy fix**: the bundled taxonomy no longer carries work subtopics, and `taxonomy.json` is back to the v0.7.2 development seed. Work subtopics are now derived at runtime from the **workspace's own** `.memory-tree/topics.json` (`work` entries → `id` / `title` / `keywords`), and those personal topic terms are also added to work's own keywords so project words route to `work` without shipping them in the package; explicit personal `subtopics` in `.brain-route/taxonomy.json` still win. `lib/router.js` caches the derived taxonomy per workspace file signature. With no personal topics file, `work` has no subtopics.
- The bundled `memory-tree/topics.seed.json` is now intentionally empty (`regions: {}`). Personal topics stay in the workspace, never in the package. Tests use neutral synthetic topics only.
- `classify()` returns `subtopic` / `subtopicTitle` / `subtopicHits`; injection shows the user's own subtopic title, and region folding uses `<region>/<subtopic>` run keys (generic work turns inherit the active work subtopic).
- v0.8.3 was withdrawn: it incorrectly included workspace-specific example data in the published package/history. v0.8.4 supersedes it.
- Tests: router 30/30, fold 6/6, memory-tree 9/9.

## 0.8.2 — 2026-12-29

- Region-aware folding (`brain_route_fold` tool): classifies real user turns on the current session surface into brain-route region runs (unknown/short turns inherit the previous region), then removes everything older than the current region run from the model-visible surface, replacing it with one short pointer message (model-free, no summarization call). Uses the compaction/prune shadow-price protocol + a surface replace; the raw session log and memory exports keep every original event. Supports `dry_run`.
- Unit tests for the range selection live in `test/fold.test.mjs` (4 tests).

## 0.8.1 — 2026-12-29

- Incremental rebuilds: `build-index.mjs` reuses per-file classification entries from `.brain-route/index-cache.json` (invalidated by file signature, taxonomy, or cache version); only changed exports are parsed and classified; co-occurrence is still rebuilt from the merged entries.
- The merged `memory-tree` caches per-file chunk cards in `.memory-tree/chunks/<export>.json`, keyed by file signature, taxonomy stamp and segmentation gap; only changed exports are parsed/chunked. The topic layer is still recomputed from cached chunks for consistency.
- `记忆/导出.mjs` (workspace script) now only rewrites exports whose rendered content changed, so untouched files keep their mtime/signature.
- Verified: merged memory-tree tests 8/8; a temp fixture showed incremental index and tree results byte-identical to a from-scratch rebuild; on the real workspace `build-index` second run reused 45/45 files and `build-tree` reused 44/44 chunk caches.

## 0.8.0 — 2026-12-29

- Merge the local-only `dsh-memory-tree` v0.2.0 into this bundle as `memory-tree/`, so one plugin registers both brain-route preprocessing and the `memory_tree` tool; remove the separate memory-tree bundle from the profile.
- `memory-tree/lib/tree.js` now resolves its own package's `build-index.mjs` first when refreshing labels.
- No behaviour change to routing or the memory tree itself; later work on selective compression and incremental rebuilds goes into this bundle.

## 0.7.3 — 2026-12-29

- Keep the 0.7.2 code unchanged and widen `engines.dsh` to `^0.4.0-rc.1` for the current DSH runtime.

## 0.7.2 — 2026-12-26

- Relicensed from MIT to **MITNC-1.1** (MIT + No Capture, `LicenseRef-MITNC-1.1`).
  Source-available, not OSI open source. Third-party works listed in `PRIOR_ART.md`
  keep their own licenses.
- License-only release: code is unchanged from 0.7.1. Copies already published under
  MIT (including the v0.7.1 release) remain MIT.

## 0.7.1 — 2026-12-23

- **First-run auto-bootstrap**: if a workspace has no personal `.brain-route/taxonomy.json`
  and no review candidate, the first pre-step runs session-shape → event clustering →
  `.brain-route/taxonomy.json` → index rebuild. Existing seed/candidate workspaces (ours) are
  untouched. `bootstrap.json` records the result; calls are memoized by memory snapshot.
  Requires `记忆` exports; if no mixed sessions yet, it waits (does not overwrite the seed).
- `build-index.mjs` speaker heading is now generic (`**Name**（time）`), not only 小悠/小汐.
- `bootstrap.mjs` manual CLI; `autoBootstrap: false` config to turn it off.
- Tests: 29.

## 0.7.0 — 2026-12-23

- English `AGENT_GUIDE.md` for AI agents: two-track rule (old six regions active, candidate
  testbed only), commands, optional embedding, LLM naming flow.
- `name-taxonomy.mjs`: composes an English prompt, applies an LLM JSON reply to a **copy**
  (`.brain-route/taxonomy.candidate.named.json`). No activation.
- Optional embedding experiment: `embedding-experiment.mjs` + `@huggingface/transformers`
  optionalDependencies + `Xenova/multilingual-e5-small` (q8 ONNX, 384-dim). Downloads via
  hf-mirror; falls back to lexical when not installed.
- First 4-fold by-session experiment: **embedding coverage 83.5% vs lexical 75.7%**
  (same folds; embedding input truncated to 200 chars/128 tokens, so not a strict controlled
  comparison). Writes `.brain-route/embedding-validation.json` and `.brain-route/taxonomy.embedding.candidate.json`;
  **neither is active**.
- Tests: 27.

## 0.6.3 — 2026-12-23

- v0.7 Stage C: `nightly.mjs` — local nightly review (no model call) writes
  `.brain-route/nightly-report.json` + read-only `.brain-route/nightly-report.html`:
  session types, candidate regions, validation, region health, deep/shallow lessons with decayed
  strength, and merge proposals for similar shallow lessons (proposals only).
- `shallowClusters()` groups similar shallow lessons by token Jaccard and suggests a deep candidate
  when the group's total decayed strength reaches 3.
- Stage D: the HTML is the read-only status page (no server; no mutation). Tests: 26.

## 0.6.2 — 2026-12-23

- v0.7 Stage B: `regionUse` and choice `feedback` recorded in session state; `lib/region-health.js`.
- `optimize-taxonomy.mjs`: rule-based keyword learning from clarify-choice feedback + region health
  report. Reads all session states, writes `.brain-route/taxonomy.optimized.json` and
  `.brain-route/region-health.json`; never overwrites active taxonomy.
- Health: `vitality = hits × 0.5^(ageDays/halfLifeDays)`, status `no_data|active|dormant` (report only).
- Tests: 25.

## 0.6.1 — 2026-12-23

- v0.7 Stage A: shallow → deep lessons via `lib/lessons.js`.
  - First sighting = **shallow** (strength 1, 7-day half-life), stored but **not injected** as a
    standing instruction. Repeats within the decay window add strength; at ≥3 it promotes to **deep**
    (3650-day half-life, importance 1) and is injected.
  - Explicit boundaries (`记住 / 记一下 / 不许 / 不要叫我 …`) promote immediately.
  - Existing manual general lessons (scope=general) normalize to deep. Lesson block is now generic
    "Standing lessons from the user" (no personal name).
- Tests: 24.

## 0.6.0 — 2026-12-23

- **v0.6 main line complete**: local candidate taxonomy discovery from mixed sessions + validation +
  reviewed per-workspace taxonomy override.
- `lib/taxonomy-discovery.js`: 12-message event windows, stopword/IDF filtering, deterministic
  spherical k-means → 8 candidate regions from 16 mixed sessions / 1,038 events (1,037 clustered).
- `discover-taxonomy.mjs` writes `.brain-route/taxonomy.candidate.json` (not auto-activated);
  `validate-taxonomy.mjs` does 4-fold by-session holdout: 786/1,038 = 75.7% coverage (not accuracy).
- `loadWorkspaceTaxonomy()`: a reviewed `.brain-route/taxonomy.json` overrides the seed and is used by
  build-index / classify-sessions / runtime; invalid or missing → fallback to seed.
- Candidate titles are raw top terms (rough); no embedding clustering or LLM naming yet.
- Tests: 22. Candidate and validation reports are local (`.brain-route/`).

## 0.5.5 — 2026-12-23

- Bilingual (Chinese + English) synonym aliases + English taxonomy keywords; English queries now
  route. Keyword matching respects ASCII word boundaries.
- v0.6 simple-task lane: when a session is `single_task`, the pre-step injects a compact snapshot
  (`task` summary + session pack path/count + keyword hits with ±1 messages) instead of the
  region router. `simpleLane: false` disables it.
- New `lib/simple-lane.js` + `simple-lane.mjs` preview CLI; `simpleSeen` dedupe state.
- After the bilingual taxonomy: 43 sessions → single_task 2, mixed 16, unknown 25; index 2,308
  primary-labeled entries; co-occurrence 3,836 terms.
- Tests: 20.

## 0.5.4 — 2026-12-23

- v0.6 Phase 0: `classifySessionShape()` + `classify-sessions.mjs` — decide locally whether a
  session is `single_task`, `mixed`, or `unknown`, and write `.brain-route/session-types.json`.
  No model call and not wired into runtime yet.
- On the then-current 43 exported sessions: single_task 3, mixed 15, unknown 25.
- Tests: 19.

## 0.5.3 — 2026-12-22

- De-personalise the READMEs, locale descriptions and pitch: regions are **per-user**, to be
  generated from that user's own conversations (any language) via event classification.
- The shipped `taxonomy.json` is now described as a replaceable development seed, not a
  universal default; automatic per-user taxonomy generation is explicitly marked as next.

## 0.5.2 — 2026-12-22

- Name correction: 超低无敌 → **超级无敌** (小悠 said it was a typo).
- GitHub's primary README is now English (`README.md`); Chinese is `README.zh-CN.md`.

## 0.5.1 — 2026-12-22

- Rename the displayed plugin name from 「脑区路由 / Brain route」 to 「上下文预处理 / Context preprocessing」.
- Package id / repository stay `dsh-brain-route` so links and installs keep working.

## 0.5.0 — 2026-12-22

- Clarify-and-ask: ambiguous `pending-switch` injects a short `route: unclear` snapshot with
  candidates 1/2; the next reply (`1`/`2`, a region id, or its title) becomes `user-choice`
  for the following injection. Stores `awaitChoice` in persisted session state.
- Alias table + local co-occurrence: `ALIAS_GROUPS` expands common synonyms; `build-index`
  now builds a `cooccur` neighbor table (3,454 terms) used only to expand retrieval tokens.
- Rebuilt index: 2,043 primary-labeled entries (cute 244, work 1,086, memory 145, budget 107,
  daily 252, lessons 209; other 5,308). Tests: 18.
- Still not done: live summarisation, UI, embeddings.

## 0.4.0 — 2026-12-22

- Per-session state persistence: `.brain-route/sessions/<sid>.json` (currentRegion, pending,
  seen, handled, pendingReinject); loaded after reload, written after each pre-step.
- Live `lessons`: a user correction classified as `lessons` is recorded immediately to
  `.brain-route/lessons.json`; merged into retrieval; lesson blocks are labelled as standing
  instructions (not background); new lesson importance = 1.
- Tests: 15 (added persistence + live lesson test).
- Not yet: clarify-and-ask branch, synonyms/co-occurrence, live summarisation.

## 0.3.0 — 2026-12-22

- Retrieval gate: pure greetings / acknowledgements / continuations / pure emoji do not inject
  (cute keywords and memory-intent phrases pass; compaction bypasses the gate).
- Per-region half-life recency: cute 30d, work 30d, memory 180d, budget 7d, daily 14d,
  lessons 3650d; `recency = 0.5 ** (ageDays / halfLifeDays)`.
- New `lessons` region (教训区) for correction phrases; lessons importance = 0.95.
- `compaction/end` now also sets `pendingReinject`; the next message re-injects even if gated.
- Index rebuilt: 1,890 primary-labeled entries (lessons 219), 7,351 messages.
- Tests: 14 (gate, half-life, lessons classification, plus all v0.2 tests).

## 0.2.0 — 2026-12-22

- Stateful router: keyword + IDF-token scoring, accept threshold, short-message stickiness,
  switch margin, two-consecutive-push confirmation, per-session pending state.
- Ranked retrieval: relevance + recency + importance + who-prior, Jaccard MMR diversity,
  per-session `seen` exclusion (in-memory only), no repeat of the same message id.
- Hard character cap (`maxChars`, default 900) with priority truncation.
- Snapshot now inserted **before** the last real user message (any step with new user text),
  not appended after it; any step, not only step 1.
- try/catch fail-open around injection; successful `compaction/end` clears seen for re-injection.
- Index entries now carry `id`, `at`, `importance`; rebuilt local index (43 files, 7,351 messages,
  1,914 primary-labeled entries).
- Tests: 11 (routing, pending switch, retrieval, budget, build-index, pre-step integration,
  compaction reinjection, fail-open).

## 0.1.0 — 2026-12-22

- First beggar edition: local keyword brain-region router for DSH.
- `build-index.mjs` tags exported `记忆/*.md` messages into `.brain-route/index.json`
  (`cute` / `work` / `memory` / `budget` / `daily` / `other`).
- `agent/pre-step` listener: on the first step of a new turn, append one
  `<brain-route>` user snapshot with 2–4 newest primary-labeled snippets.
- Pure local, no model call, no settings change, no reasoning-effort change.
- Tests for classification, cleanText, picking, rendering, and index building.

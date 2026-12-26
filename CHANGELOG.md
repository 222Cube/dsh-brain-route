# Changelog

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

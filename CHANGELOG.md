# Changelog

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

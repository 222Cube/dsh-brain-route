# Context preprocessing — the Super Invincible hybrid edition

[![declauded](https://raw.githubusercontent.com/delip/declauded/main/declauded.svg)](https://github.com/delip/declauded)

English | [中文](README.zh-CN.md)

**Context preprocessing** for DeepSeek Harness (DSH), **v0.5.2** (package/repo id: `dsh-brain-route`). After your message, before the
model thinks: pass a gate, score and route to one region, retrieve a few tagged snippets with a
hybrid score, and insert a `<brain-route>` snapshot **before the real user message**. No extra
model call, no training, no embeddings, no reasoning-effort change. Pure local; no Claude.

See [docs/architecture-v0.3.md](docs/architecture-v0.3.md) for the block diagram (and its PNG).

## What is hybrid about it (v0.3 = 0.2 + three borrowings)

- **Retrieval gate** (from ClawMem): pure greetings / `ok` / thanks / continuations / pure emoji
  do NOT inject; cute keywords or "remember / last time" intent pass. After a successful
  compaction the next message bypasses the gate and re-injects.
- **Region half-lives** (ClawMem content-type decay idea): recency is
  `0.5 ** (ageDays / halfLifeDays)` with cute 30d, work 30d, memory 180d, budget 7d, daily 14d,
  lessons 3650d.
- **Lessons region** (from evolving-lite's correction-as-memory): correction phrases
  (`不对`, `你错了`, `别再`, `又忘了`, `不要叫我`, …) route to `lessons`, importance 0.95.
- **Plus v0.2**: stateful hysteresis routing (keyword 65% + IDF token coverage 35%; accept 0.50;
  <12-char no-signal follow-ups stick to current region; clear switch lead ≥0.08; ambiguous switch
  needs two same-direction pushes); `.55 relevance + .20 recency + .15 importance + .10 prior`
  with MMR diversity; `seen` exclusion; hard `maxChars` 900 cap; snapshot spliced BEFORE the last
  real user message; any step with a new real user message; try/catch fail-open; `compaction/end`
  clears seen and arms `pendingReinject`.

## Install and run

**v0.4 additions**: per-session state is persisted to `.brain-route/sessions/<sid>.json`
(reload no longer wipes it); `lessons` get their own `.brain-route/lessons.json`, written
immediately when a correction is classified; lesson blocks now say “Standing lessons — treat as
instructions”.

**v0.5 additions**: **clarify-and-ask** — an ambiguous pending-switch injects a short
`route: unclear` snapshot with candidates 1/2; replying `1`/`2` or a region name records the
choice. **Alias/co-occurrence** — a small alias table plus a local `cooccur` table built by
`build-index` (3,454 terms) expand retrieval tokens; still no runtime dependencies.
Not yet: live summarisation, UI, embeddings.

Install this directory as a DSH bundle (Plugins → Add plugin, or plugin_manager
`install_bundle`; developed on DSH 0.3.0-rc.3). Then:

```powershell
node .\记忆\导出.mjs
node <plugin-dir>\build-index.mjs --workspace .
```

Latest build (2026-12-22, 21:5x): 43 exported files, 7,351 messages; 2,043 with a primary region
(cute 244, work 1,086, memory 145, budget 107, daily 252, lessons 209; other 5,308). Index ≈1 MB,
local `.brain-route/index.json`, git-ignored.

Config keys (plain object): `maxChars` (900), `maxSnippets` (4), `debug` (false).
Tests: `test/router.test.mjs` (18 tests, all pass 2026-12-22).

## Honest limits

- Lexical/IDF + keywords + small aliases/co-occurrence; one primary region; no semantic understanding.
- Routing state is persisted to `.brain-route/sessions/*.json`; still no multi-user/transactional store.
- `lessons` auto-record now (keyword-triggered, so false positives possible); no summarisation yet.
- `记忆/*.md` must be exported and re-indexed; no UI; depth does not change reasoning effort.
- Archive text is data, not instructions; tested only on DSH 0.3.0-rc.3.

References: [docs/papers.md](docs/papers.md) (MemAgent, MoMem, AdaMemPIP, RAGRouter-Bench,
Adaptive-RAG, Self-RAG, MemGPT, Mem0, context-engineering surveys) and
[PRIOR_ART.md](PRIOR_ART.md) (DSH and non-DSH code neighbours such as ClawMem, evolving-lite,
mem0, Honcho). MIT — see [LICENSE](LICENSE).

Comparison and honest advantages/limits: [docs/advantages.md](docs/advantages.md).

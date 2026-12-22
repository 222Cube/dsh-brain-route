# Prior art check — GitHub, 2026-12-22

Searched GitHub repositories for DSH memory / context-router plugins. Stars are as shown by
GitHub search on 2026-12-22; they change. None of these were installed or copied.

| Project | Stars | What it is | Relation to brain-route |
| --- | ---: | --- | --- |
| [csyangwen/dsh-memory-evolve](https://github.com/csyangwen/dsh-memory-evolve) | 1019 | Huge DSH memory + todo + skills + orchestration plugin; cross-session long-term memory | Same problem space, much bigger. Not a small region router. |
| [Aik358/dsh-auto-memory](https://github.com/Aik358/dsh-auto-memory) | 217 | Ambient-recall memory; semantic model matches and injects memory before the model answers | Closest in the “recall before the model speaks” idea. Heavier. |
| [Phant0Meow/dsh-meow-memory](https://github.com/Phant0Meow/dsh-meow-memory) | 432 | Seven-layer SQLite memory; per-message keyword hits from the second message; first-turn injection | Shows keyword retrieval is practical; much more memory infrastructure than this pawn version. |
| [qwe225380/dsh-omni-router](https://github.com/qwe225380/dsh-omni-router) | 9 | Task-level reliability layer: decide when to intervene, prepare context, verify evidence | Same “router prepares context” word; more task/reliability engineering. |
| [zuoyuan333/dsh-hybrid-workspace-v2](https://github.com/zuoyuan333/dsh-hybrid-workspace-v2) | 2 | One chat, several workspaces; local lexical routing with optional LLM judge; structured memory and budgeted context | Conceptually the closest combo: route a message by content, then assemble only that workspace’s memory/recent turns. It is workspace/project-scoped, not cute/work/... “regions”. |
| [HiWhaleW/dsh-toolbox](https://github.com/HiWhaleW/dsh-toolbox) | 30 | Toolbox with a context switchboard, plugin preflight and compatibility checks | Context-switch tooling, but its license is noncommercial; not copied. |
| [slow-stack/mneme](https://github.com/slow-stack/mneme) | 280 | Cross-session long-term memory that consolidates (“dreams”) between sessions | Related memory, different feature. |

## Takeaway

The pieces are well represented in the DSH ecosystem: memory injection, keyword recall, a
router that prepares context, and per-workspace context assembly. **The tiny combo this plugin
tries — one flat natural-language region taxonomy (cute/work/memory/budget/daily), a local
deterministic router, and injecting a few archived snippets before step one — appeared
unoccupied enough for a 0.1.0 toy.** It is not novel research and should not be sold as such.

If it grows, borrow ideas (not code) from the projects above, and add the embedding/LLM judge
only as an optional fallback.

## Non-DSH neighbours (read 2026-12-22 21:10, star counts from GitHub API that evening)

- **[ClawMem](https://github.com/yoloshii/ClawMem)** ★215, MIT — Claude Code / OpenClaw / Hermes.
  Hooks + MCP + local SQLite vault. `context-surfacing` on UserPromptSubmit runs a retrieval gate
  (skips greetings, shell commands, affirmations/continuations, pure emoji), then hybrid
  BM25+vector+file+expansion, RRF, cross-encoder rerank, composite recency/confidence/content-type
  half-life, MMR (Jaccard > 0.6 demoted), heavy 800-token default budget. `postcompact-inject` has a
  1200-token budget. It has prompt-injection filtering, per-turn recall attribution, and content
  types with half-lives (decisions 180d; preferences ∞; handoff 30d). Windows native is not
  recommended (Bash hooks/WSL2). Lessons for us: a **skip gate** for trivial chit-chat and
  **type-based decay**; also honest budget/abstain instead of always surfacing weak hits.
- **[evolving-lite](https://github.com/primeline-ai/evolving-lite)** ★50, MIT — Claude Code plugin
  (skills + agents + hooks). Creates experiences from **user corrections**; `thinking-recall`
  (PreToolUse, tier 3 from session 10+) reads the model's reasoning text keywords and injects a
  matching experience mid-stream; `precompact-extract` saves up to five decision/lesson sentences;
  tiered activation by session count; hooks fail-open with timeouts. Lessons: corrections are
  first-class memory, tiered activation reduces early noise. Caveats: POSIX `fcntl` Windows
  concurrent-write risk; hooks need Git Bash.
- **[mem0](https://github.com/mem0ai/mem0)** ★70.8k, Apache-2.0 — memory layer for all agents.
  April-2026 algorithm: **single-pass ADD-only extraction** (one LLM call, no UPDATE/DELETE),
  agent-generated facts first-class, entity linking, multi-signal retrieval (semantic + BM25 +
  entity), temporal reasoning. Benchmark numbers (LoCoMo 92.5 etc.) are from the managed platform
  with proprietary optimisations per its README — do not read them as the OSS SDK. Heavy relative
  to our 0.2: adding its extraction would add per-turn model calls/cost.
- **[Honcho](https://github.com/plastic-labs/honcho)** ★8.6k, AGPL-3.0 — Store → Reason (async) →
  Query → Inject loop; peer/session representations. **Already has a DSH plugin**
  [`plastic-labs/dsh-honcho`](https://github.com/plastic-labs/dsh-honcho) ★38, MIT.
- **[OpenViking](https://github.com/volcengine/OpenViking)** ★44k, AGPL-3.0 — context database
  unifying memory, knowledge RAG, skills. **Also has a DSH integration page.** AGPL matters if
  copying code.
- **[Memori](https://github.com/MemoriLabs/Memori)** ★18.8k — LLM-agnostic agent-native memory
  infrastructure (README says Apache-2.0, GitHub license field NOASSERTION — check before reuse).

Bottom line: ClawMem and evolving-lite are the two with the clearest hook-level design to learn
from; mem0/Honcho/OpenViking are full memory infrastructure, not small hooks. None is a copy of
our “five natural-language brain regions + tiny local router + snapshot before the user message”.

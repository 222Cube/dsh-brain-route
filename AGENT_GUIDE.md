# Agent guide — how an AI should operate this plugin

This file is for agents (not humans). It is deliberately in English. The plugin's
own docs are Chinese/English, but the operating instructions are for the model.

## Two tracks — never mix them up

1. **Active track (what we use)** — the existing six-region seed (`taxonomy.json`)
   or a reviewed `.brain-route/taxonomy.json`. **Keep this active unless the user
   explicitly approves a replacement.**
2. **Experimental track (an agent's testbed)** — `.brain-route/taxonomy.candidate.json`
   and its derivatives. The current candidate has 8 regions from local clustering.
   **Do not promote a candidate automatically.** Never overwrite the seed with it.

If the user says “keep using the old regions”, that means the active track stays as is.

## First-run auto-bootstrap (v0.7.1)

In a **fresh workspace** that has `记忆/` exports but no `.brain-route/taxonomy.json` and no
candidate, the first pre-step automatically runs session-shape → event clustering → writes that
workspace's own `.brain-route/taxonomy.json` → rebuilds the index and uses it. `bootstrap.json`
records the attempt per memory snapshot. `autoBootstrap: false` turns this off. A workspace with an
existing seed/candidate (including this development workspace) is left alone. If there are no
mixed sessions yet, it waits. Auto-generated names are raw top terms (`needsReview: true`); an LLM
naming pass can improve them later.

## Region and topic generation priority (v0.8.5)

- **BR coarse regions are the primary, high-priority region candidates.** Use the active BR taxonomy
  (the reviewed workspace taxonomy, or the user's bootstrap-generated taxonomy) as the high-level
  region set when choosing or extending regions.
- **Memory-tree automatic topic clustering is intentionally parked.** Do not wire
  `clusterTopicRecords` / `selectKeywordTopics` into topic generation, and do not present automatic
  clustering as the default topic path for now. Hand-reviewed / assistant-curated topic design is
  preferred.
- Memory-tree topics come only from the workspace-owned editable topic directory
  (`.memory-tree/topics.json`). Work subtopics derive from that user's own `work` topic entries.
  Never put a user's topics in the package.

## Commands (run from the workspace root)

```powershell
node .\记忆\导出.mjs
node <plugin-dir>\build-index.mjs --workspace .
node <plugin-dir>\classify-sessions.mjs --workspace .
node <plugin-dir>\simple-lane.mjs --workspace . --session <id> --query "<question>"
node <plugin-dir>\discover-taxonomy.mjs --workspace .
node <plugin-dir>\validate-taxonomy.mjs --workspace .
node <plugin-dir>\optimize-taxonomy.mjs --workspace .
node <plugin-dir>\nightly.mjs --workspace .
```

Candidate files live under `.brain-route/` (local only): `taxonomy.candidate.json`,
`taxonomy-validation.json`, `taxonomy.optimized.json`, `region-health.json`,
`nightly-report.json`, `nightly-report.html`.

## Optional semantic field (embedding)

The default candidate pipeline is lexical only (TF-IDF spherical k-means), no
model call. An embedding backend is **optional** and must not be a hard dependency.
If installed, compute vectors for the mixed-session event windows, cluster them,
and compare the by-session holdout coverage against the lexical 75.7% baseline.
Do **not** replace the active taxonomy without the user's explicit approval.

## LLM naming (cheap, explicit, optional)

1. Build the candidate: `node discover-taxonomy.mjs --workspace .`
2. Compose the English prompt: `node name-taxonomy.mjs --workspace .`
   → writes `.brain-route/taxonomy-naming-prompt.md`.
3. Give that prompt to an LLM; ask for JSON only. Save the reply as
   `.brain-route/taxonomy-names.json`.
4. Apply names to a **copy**: `node name-taxonomy.mjs --workspace . --apply`
   → `.brain-route/taxonomy.candidate.named.json`. Nothing is activated.
5. Validate again if keywords were changed: `node validate-taxonomy.mjs --workspace .`

The prompt is in English for portability. The returned `name`/`description` should
use the dominant language of that cluster's examples; `name_en` is always English.

## Golden rules

- **The user decides** before a candidate replaces an active taxonomy.
- Never say a candidate is active/enabled when it is not.
- No extra model call unless the user has agreed; say what will be spent.
- Keep the old six regions working. Candidate work is a testbed only.

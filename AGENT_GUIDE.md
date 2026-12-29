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
mixed sessions yet, it waits. Auto-generated region names and subtopic titles are raw top terms
(`needsReview: true`); an LLM naming pass can improve them later. Large coarse regions also get
an automatic finer BR-owned layer (`region.subtopics`), still local and deterministic.

## Region and subtopic ownership (v0.9.0)

- **BR coarse regions are the primary, high-priority region candidates.** Use the active BR taxonomy
  (the reviewed workspace taxonomy, or the user's bootstrap-generated taxonomy) as the high-level
  region set when choosing or extending regions.
- **BR owns its finer layer.** During first-run auto-bootstrap / `buildCandidateTaxonomy()`, each
  coarse cluster with 12+ events is clustered again inside that region. The result is stored in
  that region's `subtopics` (`id`, raw-term `title`, `keywords`, `size`, `needsReview: true`,
  `generatedBy: 'br-bootstrap-kmeans'`). An existing personal taxonomy may also carry reviewed
  `subtopics` explicitly.
- **BR must not read memory-tree topics.** `.memory-tree/topics.json` is for the optional memory
  tree only; BR classification and folding use BR's own `taxonomy.json`. Memory-tree automatic
  topic clustering stays intentionally parked (do not wire `clusterTopicRecords` /
  `selectKeywordTopics`).
- **The memory tree is optional.** BR works with no `.memory-tree/` directory. Its topics remain
  workspace-owned and editable; never put a user's topics in the package.

## Portable memory export for any AI

Users whose history lives in another AI can paste the prompt in
[docs/portable-export-prompt.md](docs/portable-export-prompt.md) into that AI. It asks that AI to
write BR-readable `记忆/YYYY-MM-DD_xxxxxxxx.md` files (speaker heading
`**Name**（YYYY-MM-DD HH:MM:SS）`, visible messages only, no fabrication, secrets redacted). No
DSH-specific exporter is required. After the files exist, the normal first-run auto-bootstrap can
create the user's BR regions and subtopics; the user's optional memory tree can be built later.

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

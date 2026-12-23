#!/usr/bin/env node
// v0.7 Stage B: nightly-style region health + choice-feedback keyword learning.
// Writes candidate files only; never overwrites the active taxonomy.
// Usage: node optimize-taxonomy.mjs --workspace .

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadWorkspaceTaxonomy } from './lib/router.js';
import { loadSessionStates, aggregateRegionUse, regionHealth, applyChoiceFeedback } from './lib/region-health.js';

function main() {
  const arg = (name) => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : undefined; };
  const workspace = path.resolve(arg('--workspace') || process.cwd());
  const now = Date.now();
  const states = loadSessionStates(workspace);
  const base = loadWorkspaceTaxonomy(workspace);
  const { feedback } = aggregateRegionUse(states);
  const { taxonomy, changes } = applyChoiceFeedback(base, feedback);
  const health = regionHealth(base, states, now);
  const outDir = path.join(workspace, '.brain-route');
  const optFile = path.join(outDir, 'taxonomy.optimized.json');
  const healthFile = path.join(outDir, 'region-health.json');
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(optFile, JSON.stringify(taxonomy, null, 1), 'utf8');
  fs.writeFileSync(healthFile, JSON.stringify(health, null, 1), 'utf8');
  console.log(`health: ${healthFile}`);
  console.log(`optimized candidate: ${optFile}`);
  console.log(`feedback ${feedback.length} | keyword changes ${changes.length}`);
  for (const r of health.regions) console.log(`${r.id.padEnd(10)} hits ${String(r.hits).padStart(3)} vitality ${String(r.vitality).padEnd(6)} ${r.status}`);
  for (const c of changes) console.log(`learned "${c.added}" → ${c.region}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();

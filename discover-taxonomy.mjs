#!/usr/bin/env node
// v0.6 candidate-taxonomy builder (local, no model call).
// Reads mixed sessions named by .brain-route/session-types.json and writes
// .brain-route/taxonomy.candidate.json for review. Never replaces taxonomy.json.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { discoverTaxonomy } from './lib/taxonomy-discovery.js';

function main() {
  const arg = (name) => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : undefined; };
  const workspace = path.resolve(arg('--workspace') || process.cwd());
  const k = Number(arg('--k') || 0);
  const out = arg('--out');
  const cand = discoverTaxonomy(workspace, { ...(k ? { k } : {}), ...(out ? { outFile: path.resolve(out) } : {}) });
  console.log(`candidate: ${out || path.join(workspace, '.brain-route', 'taxonomy.candidate.json')}`);
  console.log(`events ${cand.stats.events} | clustered ${cand.stats.clustered} | k ${cand.stats.requestedK} | vocab ${cand.stats.vocabulary} | sessions ${cand.stats.sessions}`);
  for (const r of cand.regions) {
    const subs = (r.subtopics || []).map((s) => s.title).join(' | ');
    console.log(`${r.id} (${r.exemplars.length ? r.exemplars[0].when : ''}) — ${r.title}  [${r.keywords.slice(0, 6).join(', ')}]${subs ? `  › ${subs}` : ''}`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();

#!/usr/bin/env node
// v0.6 Phase 3 sanity check: by-session holdout coverage of candidate taxonomies.
// Usage: node validate-taxonomy.mjs --workspace . [--folds 4]

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCandidateTaxonomy, extractEventCandidates } from './lib/taxonomy-discovery.js';
import { classify } from './lib/router.js';

function arg(name) { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : undefined; }

export function validateBySession(workspace, { folds = 4, outFile = path.join(workspace, '.brain-route', 'taxonomy-validation.json') } = {}) {
  const { events } = extractEventCandidates(workspace);
  const files = [...new Set(events.map((e) => e.file))].sort();
  const foldInfo = [];
  let labeledAll = 0, totalAll = 0;
  for (let fold = 0; fold < folds; fold += 1) {
    const hold = new Set(files.filter((_, i) => i % folds === fold));
    const train = events.filter((e) => !hold.has(e.file));
    const test = events.filter((e) => hold.has(e.file));
    if (!train.length || !test.length) continue;
    const cand = buildCandidateTaxonomy(train, {});
    const cnt = {};
    let labeled = 0;
    for (const ev of test) {
      const c = classify(ev.text, { regions: cand.regions });
      cnt[c.label] = (cnt[c.label] || 0) + 1;
      if (c.label !== 'other') labeled += 1;
    }
    labeledAll += labeled; totalAll += test.length;
    foldInfo.push({ fold, train: train.length, test: test.length, candidateRegions: cand.regions.length, labeled, coverage: Number((labeled / test.length).toFixed(3)), labelCounts: cnt });
  }
  const report = {
    version: 1, kind: 'validation', builtAt: new Date().toISOString(), method: 'by-session-holdout-coverage',
    note: 'coverage means a held-out event maps to any candidate keyword region; it is not human accuracy',
    folds: foldInfo, overall: { labeled: labeledAll, total: totalAll, coverage: totalAll ? Number((labeledAll / totalAll).toFixed(3)) : 0 },
  };
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, JSON.stringify(report, null, 1), 'utf8');
  return report;
}

function main() {
  const workspace = path.resolve(arg('--workspace') || process.cwd());
  const folds = Number(arg('--folds') || 4);
  const report = validateBySession(workspace, { folds });
  console.log(`validation: ${path.join(workspace, '.brain-route', 'taxonomy-validation.json')}`);
  for (const f of report.folds) console.log(`fold ${f.fold}: k ${f.candidateRegions} holdout ${f.test} labeled ${f.labeled} (${(f.coverage * 100).toFixed(1)}%)`);
  console.log(`overall ${(report.overall.coverage * 100).toFixed(1)}% (${report.overall.labeled}/${report.overall.total})`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();

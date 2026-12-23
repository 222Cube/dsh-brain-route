#!/usr/bin/env node
// v0.7.1 optional embedding experiment — does NOT replace active taxonomy.
// Uses @huggingface/transformers (optionalDependency) + Xenova/multilingual-e5-small.
// Same 4-fold by-session split as validate-taxonomy.mjs; compares held-out coverage
// of keyword regions derived from embedding clusters vs the lexical 75.7% baseline.
//
// Usage (from plugin dir):
//   node embedding-experiment.mjs --workspace <workspace>
// If optional deps are missing it exits with a friendly message instead of breaking.

import fs from 'node:fs';
import path from 'node:path';
import dns from 'node:dns';
import { fileURLToPath } from 'node:url';
import { extractEventCandidates } from './lib/taxonomy-discovery.js';
import { classify, tokenize } from './lib/router.js';
import { DISCOVERY_STOP } from './lib/taxonomy-discovery.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
try { dns.setDefaultResultOrder('ipv4first'); } catch { /* older node */ }
const arg = (name) => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : undefined; };

function rngFrom(seed) { let s = seed >>> 0; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; }; }

export function denseKmeans(vecs, k, { maxIter = 25, seed = 0x9e3779b9 } = {}) {
  const n = vecs.length; const d = vecs[0]?.length || 0;
  if (!n || !d) return { labels: [], centroids: [] };
  const kk = Math.max(2, Math.min(n, k));
  const rand = rngFrom(seed);
  const dot = (a, b) => { let s = 0; for (let i = 0; i < d; i += 1) s += a[i] * b[i]; return s; };
  const normalized = vecs.map((v) => { const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0)); return v.map((x) => (norm ? x / norm : 0)); });
  const centers = [normalized[Math.floor(rand() * n)]];
  while (centers.length < kk) {
    const d2 = normalized.map((v) => { const best = Math.max(...centers.map((c) => dot(v, c))); return Math.max(0, 1 - best) ** 2; });
    const total = d2.reduce((a, b) => a + b, 0); if (total <= 0) break;
    let r = rand() * total, pick = 0;
    for (let i = 0; i < n; i += 1) { r -= d2[i]; if (r <= 0) { pick = i; break; } }
    centers.push(normalized[pick]);
  }
  const K = centers.length; const labels = new Int32Array(n).fill(-1);
  for (let it = 0; it < maxIter; it += 1) {
    let changed = 0;
    for (let i = 0; i < n; i += 1) {
      let best = 0, bv = -Infinity;
      for (let c = 0; c < K; c += 1) { const v = dot(normalized[i], centers[c]); if (v > bv) { bv = v; best = c; } }
      if (labels[i] !== best) { labels[i] = best; changed += 1; }
    }
    const sums = Array.from({ length: K }, () => new Float64Array(d));
    for (let i = 0; i < n; i += 1) for (let j = 0; j < d; j += 1) sums[labels[i]][j] += normalized[i][j];
    for (let c = 0; c < K; c += 1) { const norm = Math.sqrt(sums[c].reduce((s, x) => s + x * x, 0)); if (norm) for (let j = 0; j < d; j += 1) centers[c][j] = sums[c][j] / norm; }
    if (!changed) break;
  }
  return { labels: [...labels], centroids: centers, k: K };
}

function keywordRegions(events, labels, k) {
  const counts = Array.from({ length: k }, () => new Map());
  const global = new Map();
  for (let i = 0; i < events.length; i += 1) {
    const c = labels[i]; if (c < 0) continue;
    for (const t of new Set(events[i].tokens || [])) {
      if (t.length < 2 || /^\d+$/.test(t) || DISCOVERY_STOP.has(t)) continue;
      counts[c].set(t, (counts[c].get(t) || 0) + 1);
      global.set(t, (global.get(t) || 0) + 1);
    }
  }
  return Array.from({ length: k }, (_, c) => {
    const terms = [...counts[c].entries()].sort((a, b) => b[1] - a[1]).filter(([t]) => (global.get(t) || 0) < events.length * 0.6).slice(0, 10).map(([t]) => t);
    return { id: `emb-${c + 1}`, title: terms.slice(0, 3).join(' · ') || `emb-${c + 1}`, halfLifeDays: 30, keywords: terms };
  });
}

async function main() {
  process.env.NODE_OPTIONS = process.env.NODE_OPTIONS || '--dns-result-order=ipv4first';
  // Give the mirror a normal browser UA (HF mirror returns 403 for the default Python UA).
  const origFetch = globalThis.fetch;
  globalThis.fetch = (u, o = {}) => origFetch(u, { ...o, headers: { ...(o.headers || {}), 'User-Agent': 'Mozilla/5.0' } });
  let T;
  try { T = await import('@huggingface/transformers'); } catch (e) {
    console.error('optional embedding dependency missing:', e.message);
    console.error('run: pnpm add @huggingface/transformers (optional)');
    process.exit(2);
  }
  T.env.remoteHost = process.env.HF_EMBED_HOST || 'https://hf-mirror.com/';
  const workspace = path.resolve(arg('--workspace') || process.cwd());
  let { events } = extractEventCandidates(workspace);
  const limit = Number(arg('--limit') || 0);
  if (limit > 0 && limit < events.length) {
    const step = Math.ceil(events.length / limit);
    events = events.filter((_, i) => i % step === 0).slice(0, limit);
  }
  const maxChars = Number(arg('--maxChars') || 400);
  const maxLength = Number(arg('--maxLength') || 512);
  console.log(`events: ${events.length}; embedding model loading…`);
  const extractor = await T.pipeline('feature-extraction', 'Xenova/multilingual-e5-small', { dtype: 'q8' });
  const t0 = Date.now();
  console.log(`embedding start: ${new Date(t0).toISOString()} (texts cut at ${maxChars} chars, max_length ${maxLength})`);
  const out = await extractor(events.map((e) => e.text.slice(0, maxChars)), { pooling: 'mean', normalize: true, batch_size: 16, max_length: maxLength });
  console.log(`embedding done: ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  const dim = out.dims[1]; const vecs = [];
  for (let i = 0; i < out.dims[0]; i += 1) vecs.push(Float32Array.from(out.data.slice(i * dim, (i + 1) * dim)));
  console.log(`embedded ${vecs.length} x ${dim}`);
  if (limit > 0) { console.log('smoke run only — no validation/candidate written'); return; }

  const files = [...new Set(events.map((e) => e.file))].sort();
  const valFile = path.join(workspace, '.brain-route', 'taxonomy-validation.json');
  let validation = null;
  try { validation = JSON.parse(fs.readFileSync(valFile, 'utf8')); } catch { /* optional */ }

  const folds = [];
  let labeled = 0, total = 0;
  for (let fold = 0; fold < 4; fold += 1) {
    const hold = new Set(files.filter((_, i) => i % 4 === fold));
    const trainI = events.map((e, i) => (hold.has(e.file) ? -1 : i)).filter((i) => i >= 0);
    const testI = events.map((e, i) => (hold.has(e.file) ? i : -1)).filter((i) => i >= 0);
    if (!trainI.length || !testI.length) continue;
    const k = validation?.folds?.[fold]?.candidateRegions || Math.max(3, Math.min(12, Math.round(Math.sqrt(trainI.length / 16))));
    const km = denseKmeans(trainI.map((i) => vecs[i]), k);
    const regions = keywordRegions(trainI.map((i) => events[i]), km.labels, km.k);
    let l = 0; const cnt = {};
    for (const i of testI) { const c = classify(events[i].text, { regions }); cnt[c.label] = (cnt[c.label] || 0) + 1; if (c.label !== 'other') l += 1; }
    labeled += l; total += testI.length;
    folds.push({ fold, train: trainI.length, test: testI.length, k: km.k, labeled: l, coverage: Number((l / testI.length).toFixed(3)), labelCounts: cnt });
    console.log(`fold ${fold}: k ${km.k} holdout ${testI.length} labeled ${l} (${(l / testI.length * 100).toFixed(1)}%)`);
  }
  const report = {
    version: 1, kind: 'embedding-experiment', builtAt: new Date().toISOString(),
    model: 'Xenova/multilingual-e5-small (q8 ONNX)', dim,
    method: 'embedding spherical k-means on training folds → top terms per cluster → same keyword classify on held-out sessions',
    baselineLexical: validation?.overall || null,
    folds, overall: { labeled, total, coverage: total ? Number((labeled / total).toFixed(3)) : 0 },
  };
  const outFile = path.join(workspace, '.brain-route', 'embedding-validation.json');
  fs.writeFileSync(outFile, JSON.stringify(report, null, 1), 'utf8');
  console.log(`embedding validation: ${outFile}`);
  console.log(`embedding coverage ${(report.overall.coverage * 100).toFixed(1)}% vs lexical ${validation ? (validation.overall.coverage * 100).toFixed(1) + '%' : 'n/a'}`);

  // Full-data embedding candidate (experimental only; never auto-installed).
  const kFull = Math.max(3, Math.min(12, Math.round(Math.sqrt(events.length / 16))));
  const km = denseKmeans(vecs, kFull);
  const regions = keywordRegions(events, km.labels, km.k).map((r) => ({ ...r, size: km.labels.filter((x) => x === Number(r.id.split('-')[1]) - 1).length }));
  const candFile = path.join(workspace, '.brain-route', 'taxonomy.embedding.candidate.json');
  fs.writeFileSync(candFile, JSON.stringify({ version: 1, kind: 'candidate', source: 'embedding-experiment', model: report.model, stats: { events: events.length, k: km.k }, regions }, null, 1), 'utf8');
  console.log(`embedding candidate: ${candFile}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch((e) => { console.error(e.stack || e); process.exit(1); });

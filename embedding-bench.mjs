#!/usr/bin/env node
// v0.7.2 speed benchmark for the optional embedding backend — tiny sample only.
// Usage: node embedding-bench.mjs --workspace ..\.. --limit 32 --threads 4 --batch 8 [--maxChars 200 --maxLength 128]

import fs from 'node:fs';
import path from 'node:path';
import dns from 'node:dns';
import { parseSessionFile } from './lib/simple-lane.js';

const arg = (n) => { const i = process.argv.indexOf(n); return i >= 0 ? process.argv[i + 1] : undefined; };
try { dns.setDefaultResultOrder('ipv4first'); } catch { /* older node */ }
const origFetch = globalThis.fetch;
globalThis.fetch = (u, o = {}) => origFetch(u, { ...o, headers: { ...(o.headers || {}), 'User-Agent': 'Mozilla/5.0' } });
const T = await import('@huggingface/transformers');
T.env.remoteHost = process.env.HF_EMBED_HOST || 'https://hf-mirror.com/';

const workspace = path.resolve(arg('--workspace') || process.cwd());
const limit = Number(arg('--limit') || 32);
const threads = Number(arg('--threads') || 0);
const batch = Number(arg('--batch') || 16);
const maxChars = Number(arg('--maxChars') || 200);
const maxLength = Number(arg('--maxLength') || 128);
const texts = new Set();
for (const f of fs.readdirSync(path.join(workspace, '记忆')).filter((x) => x.endsWith('.md') && x !== 'README.md').sort()) {
  for (const m of parseSessionFile(fs.readFileSync(path.join(workspace, '记忆', f), 'utf8')).messages) {
    if (m.text.length >= 4) texts.add(m.text.trim());
  }
}
const all = [...texts];
const step = Math.max(1, Math.ceil(all.length / limit));
const sample = all.filter((_, i) => i % step === 0).slice(0, limit).map((t) => t.slice(0, maxChars));
console.log(`sample ${sample.length} | maxChars ${maxChars} | maxLength ${maxLength} | threads ${threads || 'default'} | batch ${batch}`);
const opts = { dtype: 'q8' };
if (threads > 0) opts.session_options = { intraOpNumThreads: threads };
const extractor = await T.pipeline('feature-extraction', 'Xenova/multilingual-e5-small', opts);
const cpu0 = process.cpuUsage(); const t0 = Date.now();
const out = await extractor(sample, { pooling: 'mean', normalize: true, batch_size: batch, max_length: maxLength });
const wall = (Date.now() - t0) / 1000; const cpu = process.cpuUsage(cpu0);
console.log(`embedded ${out.dims[0]} x ${out.dims[1]} in ${wall.toFixed(1)}s wall / ${(cpu.user / 1e6).toFixed(1)}s user CPU (${(cpu.user / 1e6 / wall).toFixed(2)} core avg)`);

#!/usr/bin/env node
// v0.7.2 — embed ALL exported messages (deduped by text) in resumable time slices.
// Optional: needs @huggingface/transformers + Xenova/multilingual-e5-small.
// Usage: node embedding-all.mjs --workspace <ws> --threads 1 --sliceMs 60000 --chunk 32
//        [--maxChars 200] [--maxLength 128] [--reset]
// Files: .brain-route/embedding-all.f32 (row-major float32), embedding-all-index.json,
//        embedding-all-state.json (nextIndex checkpoint; written atomically after each chunk).

import fs from 'node:fs';
import path from 'node:path';
import dns from 'node:dns';
import { createHash } from 'node:crypto';
import { parseSessionFile } from './lib/simple-lane.js';

const arg = (n) => { const i = process.argv.indexOf(n); return i >= 0 ? process.argv[i + 1] : undefined; };
const has = (n) => process.argv.includes(n);
try { dns.setDefaultResultOrder('ipv4first'); } catch { /* older node */ }
const origFetch = globalThis.fetch;
globalThis.fetch = (u, o = {}) => origFetch(u, { ...o, headers: { ...(o.headers || {}), 'User-Agent': 'Mozilla/5.0' } });

function saveState(file, state) {
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 1), 'utf8');
  fs.renameSync(tmp, file);
}

async function main() {
  const workspace = path.resolve(arg('--workspace') || process.cwd());
  const maxChars = Number(arg('--maxChars') || 200);
  const maxLength = Number(arg('--maxLength') || 128);
  const threads = Number(arg('--threads') || 1);
  const sliceMs = Number(arg('--sliceMs') || 60000);
  const chunk = Number(arg('--chunk') || 32);
  const batch = Number(arg('--batch') || 16);
  const memoryDir = path.join(workspace, '记忆');
  const files = fs.readdirSync(memoryDir).filter((f) => f.endsWith('.md') && f !== 'README.md').sort();
  const byText = new Map();
  let total = 0;
  for (const file of files) {
    const parsed = parseSessionFile(fs.readFileSync(path.join(memoryDir, file), 'utf8'));
    for (const m of parsed.messages) {
      if (m.text.length < 4) continue;
      total += 1;
      const key = m.text.trim();
      if (!byText.has(key)) byText.set(key, { text: key, count: 0, file, who: m.who, when: m.when });
      byText.get(key).count += 1;
    }
  }
  const entries = [...byText.values()];
  const hash = createHash('sha1').update(entries.map((e) => e.text).join('\u0000')).digest('hex').slice(0, 16);
  const br = path.join(workspace, '.brain-route');
  fs.mkdirSync(br, { recursive: true });
  const binFile = path.join(br, 'embedding-all.f32');
  const idxFile = path.join(br, 'embedding-all-index.json');
  const stateFile = path.join(br, 'embedding-all-state.json');
  let state = null;
  try { state = JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch { /* first run */ }
  if (has('--reset') || !state || state.hash !== hash || state.total !== entries.length || state.dim !== 384) {
    state = { version: 1, hash, totalMessages: total, total: entries.length, dim: 384, model: 'Xenova/multilingual-e5-small (q8 ONNX)', maxChars, maxLength, nextIndex: 0, complete: false, startedAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
    fs.writeFileSync(binFile, Buffer.alloc(0));
    fs.writeFileSync(idxFile, JSON.stringify({ version: 1, builtAt: new Date().toISOString(), model: state.model, dim: 384, totalMessages: total, uniqueTexts: entries.length, maxChars, maxLength, entries: entries.map((e) => ({ text: e.text.slice(0, 600), count: e.count, file: e.file, who: e.who, when: e.when })) }), 'utf8');
    saveState(stateFile, state);
  }
  console.log(`all messages ${total} | unique ${entries.length} | start at ${state.nextIndex} | slice ${sliceMs}ms | threads ${threads} | chunk ${chunk}`);
  if (state.complete) { console.log('already complete'); return; }
  let T;
  try { T = await import('@huggingface/transformers'); } catch (e) { console.error('optional embedding dependency missing:', e.message); process.exit(2); }
  T.env.remoteHost = process.env.HF_EMBED_HOST || 'https://hf-mirror.com/';
  const extractor = await T.pipeline('feature-extraction', 'Xenova/multilingual-e5-small', { dtype: 'q8', session_options: { intraOpNumThreads: threads } });
  const sliceStart = Date.now(); let chunksDone = 0;
  while (state.nextIndex < entries.length && Date.now() - sliceStart < sliceMs) {
    const end = Math.min(entries.length, state.nextIndex + chunk);
    const out = await extractor(entries.slice(state.nextIndex, end).map((e) => e.text.slice(0, maxChars)), { pooling: 'mean', normalize: true, batch_size: batch, max_length: maxLength });
    if (out.dims[1] !== 384) throw new Error(`unexpected embedding dim ${out.dims[1]}`);
    const buf = Buffer.from(out.data.buffer, out.data.byteOffset, out.data.byteLength);
    const fd = fs.openSync(binFile, 'r+');
    fs.writeSync(fd, buf, 0, buf.length, state.nextIndex * 384 * 4);
    fs.closeSync(fd);
    state.nextIndex = end; state.updatedAt = new Date().toISOString();
    state.complete = end >= entries.length;
    saveState(stateFile, state);
    chunksDone += 1;
    console.log(`[slice ${((Date.now() - sliceStart) / 1000).toFixed(1)}s] ${end}/${entries.length} (${(end / entries.length * 100).toFixed(1)}%)`);
  }
  console.log(`slice finished: nextIndex ${state.nextIndex}/${entries.length} | chunks ${chunksDone} | complete ${state.complete}`);
}

main().catch((e) => { console.error(e.stack || e); process.exit(1); });

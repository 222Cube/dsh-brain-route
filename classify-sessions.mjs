#!/usr/bin/env node
// v0.6 Phase 0 — offline local session-shape scan (no model call).
// Usage: node classify-sessions.mjs [--workspace <dir>] [--out <file>]

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanText, classifySessionShape, loadWorkspaceTaxonomy } from './lib/router.js';

function textsFrom(raw) {
  const heading = /^\*\*(.+?)\*\*（([^）]+)）\s*$/gm;
  const matches = [...raw.matchAll(heading)];
  const out = [];
  for (let i = 0; i < matches.length; i += 1) {
    const m = matches[i];
    const end = i + 1 < matches.length ? matches[i + 1].index : raw.length;
    let body = raw.slice(m.index + m[0].length, end).trim().replace(/[\r\n]+---\s*$/, '').trim();
    if (!body) continue;
    if (/<system-reminder>|<compacted-summary>|automatically generated checkpoint/i.test(body)) continue;
    const text = cleanText(body);
    if (text.length >= 2) out.push(text);
  }
  return out;
}

export function classifySessions(workspace, outFile = path.join(workspace, '.brain-route', 'session-types.json')) {
  workspace = path.resolve(workspace);
  const memoryDir = path.join(workspace, '记忆');
  if (!fs.existsSync(memoryDir)) throw new Error(`classify-sessions: no 记忆 directory at ${memoryDir}`);
  const files = fs.readdirSync(memoryDir).filter((f) => f.endsWith('.md') && f !== 'README.md').sort();
  const taxonomy = loadWorkspaceTaxonomy(workspace);
  const sessions = [];
  const counts = { single_task: 0, mixed: 0, unknown: 0 };
  for (const file of files) {
    const raw = fs.readFileSync(path.join(memoryDir, file), 'utf8');
    const result = classifySessionShape(textsFrom(raw), taxonomy);
    counts[result.type] = (counts[result.type] || 0) + 1;
    sessions.push({ file, ...result });
  }
  const report = { version: 1, builtAt: new Date().toISOString(), method: 'rules-v0.6-phase0', source: '记忆/*.md', counts, sessions };
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, JSON.stringify(report), 'utf8');
  return report;
}

function main() {
  const arg = (name) => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : undefined; };
  const workspace = path.resolve(arg('--workspace') || process.cwd());
  const outFile = path.resolve(arg('--out') || path.join(workspace, '.brain-route', 'session-types.json'));
  const report = classifySessions(workspace, outFile);
  console.log(`session types: ${outFile}`);
  console.log(JSON.stringify(report.counts));
  for (const s of report.sessions.filter((x) => x.type !== 'unknown')) {
    console.log(`${s.type.padEnd(11)} conf ${s.confidence.toFixed(2)}  ${s.file}  (${s.stats.messages} msgs, ${s.reasons.join('; ')})`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();

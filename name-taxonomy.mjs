#!/usr/bin/env node
// v0.7.1 — English prompt/apply helper for LLM naming of candidate regions.
// Step 1: node name-taxonomy.mjs --workspace .
//          -> writes .brain-route/taxonomy-naming-prompt.md (English)
// Step 2: give the prompt to an LLM; save its JSON to .brain-route/taxonomy-names.json
// Step 3: node name-taxonomy.mjs --workspace . --apply
//          -> writes .brain-route/taxonomy.candidate.named.json (never activates it)

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const arg = (name) => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : undefined; };
const has = (name) => process.argv.includes(name);

function buildPrompt(candidate) {
  const regions = (candidate.regions || []).map((r) => ({
    id: r.id, working_title: r.title, keywords: (r.keywords || []).slice(0, 12),
    examples: (r.exemplars || []).slice(0, 2).map((e) => ({ when: e.when, who: e.who, text: e.text })),
  }));
  return [
    'You are helping name topic clusters discovered from one user\'s own conversations.',
    'Read the cluster candidates below. For every id, infer what the cluster is about and return a better human-readable region name, a short description, and keywords.',
    '',
    'RULES',
    '- Return ONLY valid JSON (no markdown fences, no commentary).',
    '- Use the dominant language of that cluster\'s examples for name and description (Chinese for Chinese examples).',
    '- name_en must always be English.',
    '- description: one sentence, concrete; do not claim more than the examples support.',
    '- keywords: 5-8 short terms taken from or clearly supported by the cluster.',
    '- half_life_days: a number suggestion (days) between 7 and 180 for ordinary topics; use 3650 only for durable rules/lessons.',
    '- Do not invent unrelated topics. If a cluster is mixed/noisy, use a broad honest name and say so in description.',
    '- Keep the same ids. Do not add or drop regions.',
    '',
    'OUTPUT SCHEMA',
    '{"regions":[{"id":"auto-1","name":"中文名","name_en":"English name","description":"...","keywords":["..."],"half_life_days":30}]}',
    '',
    'CLUSTER CANDIDATES',
    JSON.stringify({ regions }, null, 2),
  ].join('\n');
}

function main() {
  const workspace = path.resolve(arg('--workspace') || process.cwd());
  const br = path.join(workspace, '.brain-route');
  const candFile = path.join(br, 'taxonomy.candidate.json');
  const promptFile = path.join(br, 'taxonomy-naming-prompt.md');
  const namesFile = path.join(br, 'taxonomy-names.json');
  const namedFile = path.join(br, 'taxonomy.candidate.named.json');

  if (!has('--apply')) {
    const candidate = JSON.parse(fs.readFileSync(candFile, 'utf8'));
    const prompt = buildPrompt(candidate);
    fs.writeFileSync(promptFile, prompt, 'utf8');
    console.log(`prompt: ${promptFile}`);
    console.log('Give this file to an LLM. Save its JSON reply to .brain-route/taxonomy-names.json,');
    console.log('then run: node name-taxonomy.mjs --workspace . --apply');
    return;
  }

  const candidate = JSON.parse(fs.readFileSync(candFile, 'utf8'));
  const raw = fs.readFileSync(namesFile, 'utf8').replace(/^\uFEFF/, '').replace(/^```(?:json)?\s*|\s*```$/g, '').trim();
  const parsed = JSON.parse(raw);
  const names = Array.isArray(parsed) ? parsed : parsed.regions;
  if (!Array.isArray(names)) throw new Error('taxonomy-names.json has no regions[]');
  const byId = new Map(names.map((n) => [n.id, n]));
  const out = {
    ...candidate,
    nameSource: 'llm-naming-v1', namedAt: new Date().toISOString(),
    regions: candidate.regions.map((r) => {
      const n = byId.get(r.id);
      if (!n) return r;
      return {
        ...r,
        title: String(n.name || r.title),
        title_en: String(n.name_en || n.name || r.title_en || r.title),
        description: String(n.description || ''),
        keywords: Array.isArray(n.keywords) && n.keywords.length ? n.keywords : r.keywords,
        halfLifeDays: Number(n.half_life_days) > 0 ? Number(n.half_life_days) : r.halfLifeDays,
      };
    }),
  };
  fs.writeFileSync(namedFile, JSON.stringify(out, null, 1), 'utf8');
  console.log(`named candidate: ${namedFile}`);
  for (const r of out.regions) console.log(`${r.id} — ${r.title} / ${r.title_en}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();

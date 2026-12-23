#!/usr/bin/env node
// Tag every message in the readable transcript exports (记忆/*.md) with local
// keyword regions and write .brain-route/index.json for the runtime router.
// Usage: node build-index.mjs [--workspace <dir>] [--out <file>]

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { classify, cleanText, ROUTER_TUNING, buildCooccur, loadWorkspaceTaxonomy } from './lib/router.js';

function importanceOf(text) {
  if (/(决定|约定|定稿|结论|记住|别忘了|以后|下次|一定|必须|不要|最重要)/.test(text)) return 0.9;
  if (/(爱你|贴贴|卖萌|抱抱|亲亲|狐娘|尾巴)/.test(text)) return 0.75;
  return 0.5;
}

export function buildIndex(workspace, outFile = path.join(workspace, '.brain-route', 'index.json')) {
  workspace = path.resolve(workspace);
  const memoryDir = path.join(workspace, '记忆');
  if (!fs.existsSync(memoryDir)) throw new Error(`brain-route: no 记忆 directory at ${memoryDir}`);

  const files = fs.readdirSync(memoryDir)
    .filter((f) => f.endsWith('.md') && f !== 'README.md')
    .sort();

  const entries = [];
  const taxonomy = loadWorkspaceTaxonomy(workspace);
  let total = 0;
  let skipped = 0;
  const labelCounts = {};

  for (const file of files) {
    const raw = fs.readFileSync(path.join(memoryDir, file), 'utf8');
    const heading = /^\*\*(小悠|小汐)\*\*（([^）]+)）\s*$/gm;
    const matches = [...raw.matchAll(heading)];
    for (let i = 0; i < matches.length; i += 1) {
      const m = matches[i];
      const start = m.index + m[0].length;
      const end = i + 1 < matches.length ? matches[i + 1].index : raw.length;
      let body = raw.slice(start, end).trim();
      body = body.replace(/[\r\n]+---\s*$/, '').trim();
      if (!body) { skipped += 1; continue; }
      if (/<system-reminder>|<compacted-summary>|automatically generated checkpoint/i.test(body)) {
        skipped += 1; continue;
      }
      const text = cleanText(body);
      if (text.length < 2) { skipped += 1; continue; }
      total += 1;

      const c = classify(text, taxonomy);
      const counts = c.ranked.filter((r) => r.score >= ROUTER_TUNING.accept).map((r) => r.id);
      const label = c.label;
      labelCounts[label] = (labelCounts[label] || 0) + 1;
      if (label === 'other') continue;

      entries.push({
        id: createHash('sha1').update(`${file}\0${m[2]}\0${m[1]}\0${text}`).digest('hex').slice(0, 16),
        who: m[1],
        when: m[2].trim(),
        at: Date.parse(m[2].trim().replace(/\//g, '-')) || null,
        file,
        text: text.length > 300 ? text.slice(0, 300) + '…' : text,
        regions: counts,
        label,
        importance: label === 'lessons' ? 0.95 : importanceOf(text),
      });
    }
  }

  const index = {
    version: 1,
    builtAt: new Date().toISOString(),
    source: '记忆/*.md',
    totalMessages: total,
    taggedMessages: entries.length,
    labelCounts,
    entries,
  };
  index.cooccur = buildCooccur(entries);
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, JSON.stringify(index), 'utf8');
  return { index, files: files.length, skipped };
}

function main() {
  const arg = (name) => {
    const i = process.argv.indexOf(name);
    return i >= 0 ? process.argv[i + 1] : undefined;
  };
  const workspace = path.resolve(arg('--workspace') || process.cwd());
  const outFile = path.resolve(arg('--out') || path.join(workspace, '.brain-route', 'index.json'));
  const { index, files, skipped } = buildIndex(workspace, outFile);
  console.log(`brain-route index: ${outFile}`);
  console.log(`files ${files} | messages ${index.totalMessages} | tagged ${index.taggedMessages} | skipped ${skipped}`);
  console.log('labels', JSON.stringify(index.labelCounts));
  console.log('cooccur terms', Object.keys(index.cooccur || {}).length);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();

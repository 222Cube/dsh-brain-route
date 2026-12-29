#!/usr/bin/env node
// Rebuild .memory-tree/tree.json. Local, deterministic, no model calls.
// Usage: node build-tree.mjs [--workspace .] [--no-refresh-labels]

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildMemoryTree } from './lib/tree.js';

function arg(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const workspace = path.resolve(arg('--workspace') || process.cwd());
  const refreshLabels = !process.argv.includes('--no-refresh-labels');
  const { tree, path: outFile } = await buildMemoryTree(workspace, { refreshLabels });
  console.log(`memory-tree: ${outFile}`);
  console.log(JSON.stringify({
    files: tree.stats.files,
    messages: tree.stats.messages,
    labeledMessages: tree.stats.labeledMessages,
    topics: tree.stats.topics,
    chunks: tree.stats.chunks,
    regions: tree.stats.regions,
    skipped: tree.stats.skipped,
    labelsBuiltAt: tree.labels.builtAt,
    labelRefresh: tree.labels.refresh,
    taxonomySource: tree.taxonomySource,
  }, null, 2));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error?.stack || error);
    process.exitCode = 1;
  });
}

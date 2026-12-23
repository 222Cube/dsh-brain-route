#!/usr/bin/env node
// v0.6 simple-task lane CLI: render the small pack that the plugin would inject.
// Usage: node simple-lane.mjs --workspace . --session <sid-or-short-id> --query "…" [--maxChars 900]

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSimpleLane } from './lib/simple-lane.js';

function arg(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function main() {
  const workspace = path.resolve(arg('--workspace') || process.cwd());
  const sid = arg('--session') || arg('--sid') || '';
  const query = arg('--query') || '';
  const maxChars = Number(arg('--maxChars') || 900);
  const pack = buildSimpleLane(workspace, sid, query, { maxChars });
  if (!pack) {
    console.error('simple-lane: no single_task session found for that sid');
    process.exitCode = 1;
    return;
  }
  console.log(pack.text);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();

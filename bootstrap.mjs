#!/usr/bin/env node
// v0.7.1 — manual first-run bootstrap CLI (same path the plugin tries on the first pre-step).
// Usage: node bootstrap.mjs --workspace .

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { autoBootstrapTaxonomy } from './lib/auto-bootstrap.js';

function main() {
  const i = process.argv.indexOf('--workspace');
  const workspace = path.resolve(i >= 0 ? process.argv[i + 1] : process.cwd());
  const res = autoBootstrapTaxonomy(workspace);
  console.log(JSON.stringify(res));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();

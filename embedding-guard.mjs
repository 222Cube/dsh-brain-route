#!/usr/bin/env node
// v0.7.2 — watchdog wrapper around embedding-all.mjs.
// Runs one time slice; hard-kills the child after --hardMs even if it stops responding.
// Usage: node embedding-guard.mjs --workspace ..\.. --threads 2 --sliceMs 60000 --hardMs 180000

import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const i = args.indexOf('--hardMs');
const hardMs = i >= 0 ? Number(args[i + 1]) : 180000;
if (i >= 0) args.splice(i, 2);
const t0 = Date.now();
const r = spawnSync(process.execPath, [path.join(ROOT, 'embedding-all.mjs'), ...args], {
  stdio: 'inherit', timeout: hardMs, killSignal: 'SIGKILL', windowsHide: true,
});
if (r.error && r.error.code === 'ETIMEDOUT') console.log(`WATCHDOG: hard timeout ${hardMs}ms — child killed; checkpoint kept`);
console.log(`guard: exit ${r.status} signal ${r.signal || '-'} wall ${((Date.now() - t0) / 1000).toFixed(1)}s`);

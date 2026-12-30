// First-run auto-bootstrap for a new user's own regions.
// If this workspace has no personal taxonomy and no candidate yet, derive one from
// the user's own 记忆 exports and load it. Existing seed/candidate setups are untouched.
//
// Initialization order:
//   1. skip if .brain-route/taxonomy.json OR taxonomy.candidate.json exists;
//   2. require 记忆/*.md and a memory-snapshot signature not attempted before;
//   3. classifySessions -> need at least one mixed session;
//   4. discoverTaxonomy (local TF-IDF k-means; includes BR-owned subtopics);
//   5. write .brain-route/taxonomy.json (kind: personal-auto), rebuild the index
//      (classifySessions runs again for the shape report), write bootstrap.json.
// Marker statuses: activated | waiting | error. Never overwrites an active taxonomy.
// bootstrap.json schema: { version:1, status, lastAttemptSig, attemptedAt,
//   activatedAt?, regions?, mixedSessions?, events?, note?, error?, reason? }.

import fs from 'node:fs';
import path from 'node:path';
import { classifySessions } from '../classify-sessions.mjs';
import { discoverTaxonomy } from './taxonomy-discovery.js';
import { buildIndex } from '../build-index.mjs';

export const BOOTSTRAP_FILE = path.join('.brain-route', 'bootstrap.json');

/** Cheap snapshot key of 记忆/*.md: "<count>:<totalBytes>:<maxMtimeMs>" (or null). */
function memorySignature(workspace) {
  const dir = path.join(workspace, '记忆');
  try {
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.md') && f !== 'README.md').sort();
    let size = 0; let mtime = 0;
    for (const f of files) { const st = fs.statSync(path.join(dir, f)); size += st.size; mtime = Math.max(mtime, st.mtimeMs); }
    return `${files.length}:${size}:${Math.round(mtime)}`;
  } catch { return null; }
}

/** Persist .brain-route/bootstrap.json best-effort (a write failure is ignored). */
function writeBootstrap(workspace, obj) {
  try {
    const file = path.join(workspace, BOOTSTRAP_FILE);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ version: 1, ...obj }, null, 1), 'utf8');
  } catch { /* best effort */ }
}

/**
 * First-run: own session exports -> session shape -> candidate regions -> personal taxonomy
 * -> rebuild index. Returns {changed, reason?, ...}. Never touches an existing personal
 * taxonomy or an existing candidate (review/experiment path).
 */
export function autoBootstrapTaxonomy(workspace, { now = Date.now() } = {}) {
  const br = path.join(workspace, '.brain-route');
  const taxFile = path.join(br, 'taxonomy.json');
  const candFile = path.join(br, 'taxonomy.candidate.json');
  if (fs.existsSync(taxFile)) return { changed: false, reason: 'personal taxonomy already exists' };
  if (fs.existsSync(candFile)) return { changed: false, reason: 'candidate exists — leave review/experiment track alone' };
  const sig = memorySignature(workspace);
  if (!sig) return { changed: false, reason: 'no 记忆 exports yet' };
  let marker = null;
  try { marker = JSON.parse(fs.readFileSync(path.join(workspace, BOOTSTRAP_FILE), 'utf8')); } catch { /* first run */ }
  if (marker?.lastAttemptSig === sig) return { changed: false, reason: 'same memory snapshot already attempted' };

  try {
    const shapes = classifySessions(workspace);
    const mixed = (shapes.sessions || []).filter((s) => s.type === 'mixed').length;
    if (!mixed) {
      writeBootstrap(workspace, { status: 'waiting', lastAttemptSig: sig, attemptedAt: now, reason: 'no mixed sessions yet' });
      return { changed: false, reason: 'no mixed sessions yet' };
    }
    const candidate = discoverTaxonomy(workspace);
    if (!candidate.regions || candidate.regions.length < 2) {
      writeBootstrap(workspace, { status: 'waiting', lastAttemptSig: sig, attemptedAt: now, reason: 'not enough candidate regions' });
      return { changed: false, reason: 'not enough candidate regions' };
    }
    const personal = {
      ...candidate, kind: 'personal-auto', bootstrap: { at: new Date(now).toISOString(), mixedSessions: mixed, needsReview: true },
    };
    fs.mkdirSync(br, { recursive: true });
    fs.writeFileSync(taxFile, JSON.stringify(personal, null, 1), 'utf8');
    // Use the new personal taxonomy for the session scan and the routing index.
    try { classifySessions(workspace); } catch { /* shape report is auxiliary */ }
    buildIndex(workspace);
    writeBootstrap(workspace, {
      status: 'activated', lastAttemptSig: sig, attemptedAt: now, activatedAt: Date.now(),
      regions: personal.regions.length, mixedSessions: mixed, events: personal.stats?.events || null,
      note: 'auto-generated personal taxonomy loaded for this workspace; region names and optional BR subtopics are raw top terms until an LLM naming pass',
    });
    return { changed: true, reason: 'activated', regions: personal.regions.length, mixedSessions: mixed };
  } catch (error) {
    writeBootstrap(workspace, { status: 'error', lastAttemptSig: sig, attemptedAt: now, error: String(error?.message || error) });
    return { changed: false, reason: 'error', error: String(error?.message || error) };
  }
}

// Region usage health, decayed vitality, and choice-feedback keyword learning.
// Pure local helpers; nothing here overwrites the active taxonomy by itself
// (optimize-taxonomy.mjs only writes taxonomy.optimized.json; --apply is explicit).
// Input state shape: the per-session files under .brain-route/sessions/*.json
// (regionUse: { [regionId]: { hits, chosen, lastUsedAt } }, feedback: [...]).

import fs from 'node:fs';
import path from 'node:path';
import { safeSlice, tokenize } from './router.js';
import { DISCOVERY_STOP } from './taxonomy-discovery.js';

const DAY = 86400000;

/** Read every readable .brain-route/sessions/*.json; corrupt files are skipped. */
export function loadSessionStates(workspace) {
  const dir = path.join(workspace, '.brain-route', 'sessions');
  try {
    return fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => {
      try { return JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch { return null; }
    }).filter(Boolean);
  } catch { return []; }
}

/** Sum regionUse across sessions and concatenate their feedback arrays. */
export function aggregateRegionUse(states) {
  const out = {};
  let feedback = [];
  for (const s of states || []) {
    for (const [id, u] of Object.entries(s?.regionUse || {})) {
      const a = out[id] || { hits: 0, lastUsedAt: 0, chosen: 0 };
      a.hits += Number(u?.hits) || 0;
      a.chosen += Number(u?.chosen) || 0;
      a.lastUsedAt = Math.max(a.lastUsedAt, Number(u?.lastUsedAt) || 0);
      out[id] = a;
    }
    if (Array.isArray(s?.feedback)) feedback = feedback.concat(s.feedback);
  }
  return { usage: out, feedback };
}

/** vitality = hits × 0.5^(ageDays / region.halfLifeDays). */
export function regionHealth(taxonomy, states, now = Date.now()) {
  const { usage, feedback } = aggregateRegionUse(states);
  const regions = (taxonomy?.regions || []).map((r) => {
    const u = usage[r.id] || { hits: 0, lastUsedAt: 0, chosen: 0 };
    const hl = Number(r.halfLifeDays) > 0 ? Number(r.halfLifeDays) : 30;
    const ageDays = u.lastUsedAt ? Math.max(0, now - u.lastUsedAt) / DAY : null;
    const vitality = u.hits ? u.hits * Math.pow(0.5, (ageDays || 0) / hl) : 0;
    const status = u.hits === 0 ? 'no_data' : (ageDays > hl * 2 && vitality < 0.5 ? 'dormant' : 'active');
    return { id: r.id, title: r.title, halfLifeDays: hl, hits: u.hits, chosen: u.chosen || 0, lastUsedAt: u.lastUsedAt || null, ageDays, vitality: Math.round(vitality * 1000) / 1000, status };
  });
  return { generatedAt: new Date(now).toISOString(), regions, feedbackCount: feedback.length };
}

/** Add up to 2 query terms to the chosen region when a clarify reply corrected the top guess. */
/**
 * Return a deep copy of `taxonomy` with up to two new keywords per corrected
 * clarify choice (only when chosen !== predicted). Also returns the change log.
 */
export function applyChoiceFeedback(taxonomy, feedback = []) {
  const out = JSON.parse(JSON.stringify(taxonomy));
  const changes = [];
  for (const f of feedback) {
    if (!f || !f.chosen || f.chosen === f.predicted || typeof f.text !== 'string') continue;
    const r = (out.regions || []).find((x) => x.id === f.chosen);
    if (!r) continue;
    r.keywords = Array.isArray(r.keywords) ? r.keywords : [];
    const terms = [...new Set(tokenize(f.text))].filter((t) => t.length >= 2 && !/^\d+$/.test(t) && !DISCOVERY_STOP.has(t)).slice(0, 2);
    for (const t of terms) {
      if (!r.keywords.includes(t)) { r.keywords.push(t); changes.push({ region: r.id, added: t, from: safeSlice(f.text, 60) }); }
    }
  }
  return { taxonomy: out, changes };
}

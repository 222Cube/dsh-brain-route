// Shallow -> deep lessons (conditioned-reflex idea; no model call).
// Shallow: seen once, cheap, fast-decaying, NOT injected as a standing rule.
// Deep: repeated within the decay window (or an explicit "记牢" boundary) and then
// retrieved as an instruction. Strength follows a half-life decay, like a reflex.
//
// Storage: <workspace>/.brain-route/lessons.json — { lessons: Lesson[] } (legacy: bare array).
// Lesson: { id, who, when, at, text, label:'lessons', regions, importance,
//           kind:'lesson', tier:'shallow'|'deep', strength, occurrences,
//           createdAt, lastSeenAt, promotedAt?, promoted? }
// All functions here are local pure-ish helpers over that file; rememberLesson is
// the only writer used by index.js (at correction/recall time).

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { cleanText, safeSlice, tokenize } from './router.js';

export const SHALLOW_HALF_LIFE_DAYS = 7;
export const DEEP_HALF_LIFE_DAYS = 3650;
export const PROMOTE_THRESHOLD = 3;
const DAY = 86400000;

// Explicit boundaries deserve to become standing immediately (e.g. 不要叫我…).
const EXPLICIT_DEEP_RE = /记住|记一下|记牢|以后都|以后不要|下次不要|不许|不准|不要叫我|永远/;

/** Path of the per-workspace lessons store. */
export function lessonsFile(workspace) {
  return path.join(workspace, '.brain-route', 'lessons.json');
}

function stamp(now) {
  const d = new Date(now);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/** Normalize one stored lesson (fills tier/strength/timestamps/occurrences). */
export function normalizeLesson(raw, now = Date.now()) {
  if (!raw || typeof raw.text !== 'string' || !raw.text.trim()) return null;
  const oldTier = raw.tier === 'deep' || raw.tier === 'shallow' ? raw.tier : null;
  const tier = oldTier || (raw.scope === 'general' ? 'deep' : 'shallow');
  const createdAt = Number(raw.createdAt || raw.at || now) || now;
  const lastSeenAt = Number(raw.lastSeenAt || raw.at || createdAt) || createdAt;
  const rawStrength = Number(raw.strength);
  const strength = Number.isFinite(rawStrength) && rawStrength > 0 ? rawStrength : (tier === 'deep' ? PROMOTE_THRESHOLD : 1);
  const occurrences = Number(raw.occurrences) > 0 ? Number(raw.occurrences) : 1;
  return { ...raw, tier, strength, createdAt, lastSeenAt, occurrences, kind: raw.kind || 'lesson' };
}

/** Decayed strength at `now`: strength × 0.5^(ageDays/halfLife); deep lives 3650 days. */
export function strengthAt(raw, now = Date.now()) {
  const l = normalizeLesson(raw, now);
  if (!l) return 0;
  const days = Math.max(0, now - l.lastSeenAt) / DAY;
  const h = l.tier === 'deep' ? DEEP_HALF_LIFE_DAYS : SHALLOW_HALF_LIFE_DAYS;
  return l.strength * Math.pow(0.5, days / h);
}

/** Load and normalize the workspace lessons; missing/corrupt file -> []. */
export function loadLessons(workspace) {
  try {
    const raw = JSON.parse(fs.readFileSync(lessonsFile(workspace), 'utf8'));
    const arr = Array.isArray(raw) ? raw : (Array.isArray(raw?.lessons) ? raw.lessons : []);
    return arr.map((x) => normalizeLesson(x)).filter(Boolean);
  } catch { return []; }
}

/** Persist the lessons array under .brain-route/lessons.json. */
export function saveLessons(workspace, list) {
  fs.mkdirSync(path.dirname(lessonsFile(workspace)), { recursive: true });
  fs.writeFileSync(lessonsFile(workspace), JSON.stringify(list, null, 1), 'utf8');
}

/** Record one correction sighting. Returns the normalized lesson (or null). */
export function rememberLesson(workspace, text, now = Date.now()) {
  try {
    const norm = safeSlice(cleanText(text), 300).trim();
    if (!norm) return null;
    const list = loadLessons(workspace);
    const existing = list.find((x) => cleanText(x.text) === norm);
    const explicit = EXPLICIT_DEEP_RE.test(norm);
    let lesson;
    if (existing) {
      const days = Math.max(0, now - existing.lastSeenAt) / DAY;
      const h = existing.tier === 'deep' ? DEEP_HALF_LIFE_DAYS : SHALLOW_HALF_LIFE_DAYS;
      const decayed = existing.strength * Math.pow(0.5, days / h);
      existing.strength = Math.round((decayed + 1) * 1000) / 1000;
      existing.occurrences += 1;
      existing.lastSeenAt = now;
      existing.at = now;
      existing.when = stamp(now);
      if (existing.tier !== 'deep' && (explicit || existing.strength >= PROMOTE_THRESHOLD)) {
        existing.tier = 'deep';
        existing.promotedAt = now;
      }
      existing.importance = existing.tier === 'deep' ? 1 : 0.5;
      lesson = existing;
    } else {
      const tier = explicit ? 'deep' : 'shallow';
      lesson = {
        id: 'lesson-' + createHash('sha1').update(norm).digest('hex').slice(0, 16),
        who: 'user', when: stamp(now), at: now, text: norm, label: 'lessons', regions: ['lessons'],
        importance: tier === 'deep' ? 1 : 0.5, kind: 'lesson', tier,
        strength: tier === 'deep' ? PROMOTE_THRESHOLD : 1, occurrences: 1,
        createdAt: now, lastSeenAt: now, ...(tier === 'deep' ? { promotedAt: now } : {}),
      };
      list.push(lesson);
    }
    saveLessons(workspace, list);
    return lesson;
  } catch { return null; }
}

/** True only for normalized lessons whose tier is deep (eligible for injection). */
export function isDeepLesson(raw) {
  return normalizeLesson(raw)?.tier === 'deep';
}

/** Filter a lessons list to deep/tier instructions only. */
export function deepLessons(list) {
  return (list || []).filter(isDeepLesson);
}

/**
 * Nightly review helper: group similar shallow lessons and propose a cluster as
 * a deep candidate when its total decayed strength reaches the threshold.
 * It only returns proposals — no mutation.
 */
export function shallowClusters(list, now = Date.now(), { threshold = 0.2, minTotal = PROMOTE_THRESHOLD } = {}) {
  const shallow = (list || []).map((x) => normalizeLesson(x, now)).filter((x) => x && x.tier === 'shallow');
  const sets = shallow.map((x) => tokenize(x.text));
  const parent = shallow.map((_, i) => i);
  const find = (i) => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
  const union = (a, b) => { a = find(a); b = find(b); if (a !== b) parent[b] = a; };
  for (let i = 0; i < shallow.length; i += 1) {
    for (let j = i + 1; j < shallow.length; j += 1) {
      let inter = 0;
      for (const t of sets[i]) if (sets[j].has(t)) inter += 1;
      const uni = sets[i].size + sets[j].size - inter;
      if (uni && inter / uni >= threshold) union(i, j);
    }
  }
  const groups = new Map();
  shallow.forEach((l, i) => { const r = find(i); if (!groups.has(r)) groups.set(r, []); groups.get(r).push({ lesson: l, strength: strengthAt(l, now) }); });
  const out = [];
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    const total = Math.round(g.reduce((s, x) => s + x.strength, 0) * 1000) / 1000;
    if (total < minTotal) continue;
    out.push({
      count: g.length, totalStrength: total,
      texts: g.map((x) => x.lesson.text),
      ids: g.map((x) => x.lesson.id),
      theme: [...new Set(g.flatMap((x) => [...tokenize(x.lesson.text)]))].slice(0, 5),
    });
  }
  return out.sort((a, b) => b.totalStrength - a.totalStrength);
}

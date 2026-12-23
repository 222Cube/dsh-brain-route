// v0.7 shallow -> deep lessons (conditioned-reflex idea; no model call).
// Shallow: seen once, cheap, fast-decaying, NOT injected as a standing rule.
// Deep: repeated within the decay window (or an explicit "记牢" boundary) and then
// retrieved as an instruction. Strength follows a half-life decay, like a reflex.

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { cleanText } from './router.js';

export const SHALLOW_HALF_LIFE_DAYS = 7;
export const DEEP_HALF_LIFE_DAYS = 3650;
export const PROMOTE_THRESHOLD = 3;
const DAY = 86400000;

// Explicit boundaries deserve to become standing immediately (e.g. 不要叫我…).
const EXPLICIT_DEEP_RE = /记住|记一下|记牢|以后都|以后不要|下次不要|不许|不准|不要叫我|永远/;

export function lessonsFile(workspace) {
  return path.join(workspace, '.brain-route', 'lessons.json');
}

function stamp(now) {
  const d = new Date(now);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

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

export function strengthAt(raw, now = Date.now()) {
  const l = normalizeLesson(raw, now);
  if (!l) return 0;
  const days = Math.max(0, now - l.lastSeenAt) / DAY;
  const h = l.tier === 'deep' ? DEEP_HALF_LIFE_DAYS : SHALLOW_HALF_LIFE_DAYS;
  return l.strength * Math.pow(0.5, days / h);
}

export function loadLessons(workspace) {
  try {
    const raw = JSON.parse(fs.readFileSync(lessonsFile(workspace), 'utf8'));
    const arr = Array.isArray(raw) ? raw : (Array.isArray(raw?.lessons) ? raw.lessons : []);
    return arr.map((x) => normalizeLesson(x)).filter(Boolean);
  } catch { return []; }
}

export function saveLessons(workspace, list) {
  fs.mkdirSync(path.dirname(lessonsFile(workspace)), { recursive: true });
  fs.writeFileSync(lessonsFile(workspace), JSON.stringify(list, null, 1), 'utf8');
}

/** Record one correction sighting. Returns the normalized lesson (or null). */
export function rememberLesson(workspace, text, now = Date.now()) {
  try {
    const norm = cleanText(text).slice(0, 300);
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

export function isDeepLesson(raw) {
  return normalizeLesson(raw)?.tier === 'deep';
}

export function deepLessons(list) {
  return (list || []).filter(isDeepLesson);
}

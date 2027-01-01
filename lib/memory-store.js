// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Local working-memory stores for BR: recent-session cards, an incremental
// region-usage ledger (hot regions), episodes derived from the memory index, and
// a working notebook of file paths, URLs and task conclusions.
//
// Everything here is local, deterministic and model-free. Reads fail soft to
// empty defaults; writes are best-effort and never allowed to break a turn.
// Layout (all under <workspace>/.brain-route/memory/):
//   cards/<sid>.json   one live card per session (latest user asks + region)
//   usage.json         aggregate usage by region and UTC day
//   notes.json         { version: 1, notes: Note[] }
// Nothing here is a source of truth for history: 记忆/*.md and the session
// logs remain canonical. These stores only make recall cheap.

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { cleanText, clipText, tokenize } from './router.js';

const DAY = 86400000;
export const MEMORY_REL = path.join('.brain-route', 'memory');
export const MAX_NOTES = 1000;

/** Absolute path of this workspace's BR memory directory. */
export function memoryDir(workspace) {
  return path.join(workspace || '.', MEMORY_REL);
}

/** Turn a session id into a safe single path segment. */
export function safeSid(sid) {
  return String(sid || 'unknown').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120) || 'unknown';
}

function readJson(file, fallback = null) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

function writeJson(file, value) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(value), 'utf8');
    return true;
  } catch { return false; }
}

function clip(value, max) {
  return clipText(cleanText(value), max);
}

/** First 8 hex chars of a session id, used to match export filenames. */
export function shortSid(sid) {
  return String(sid || '')
    .replace(/^session-/i, '')
    .replace(/[^0-9a-f]/gi, '')
    .slice(0, 8)
    .toLowerCase();
}

function exportShortSid(file) {
  const m = /_([0-9a-f]{8})\.md$/i.exec(String(file || ''));
  return m ? m[1].toLowerCase() : '';
}

function safeDayKey(ts) {
  const n = Number(ts);
  if (!Number.isFinite(n) || n <= 0) return null;
  return new Date(n).toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------
// Live session cards
// ---------------------------------------------------------------------------

/** Path of one session's live card. */
export function cardFile(workspace, sid) {
  return path.join(memoryDir(workspace), 'cards', `${safeSid(sid)}.json`);
}

function freshCard(sid, now) {
  return {
    version: 1, sid: String(sid || 'unknown'), createdAt: now, updatedAt: now,
    title: null, focus: null, recentUser: [], currentRegion: null, currentSubtopic: null, wake: null,
  };
}

/** Normalize a stored card into the current schema. */
export function normalizeCard(raw, sid, now = Date.now()) {
  const base = freshCard(sid, now);
  if (!raw || typeof raw !== 'object') return base;
  const recent = Array.isArray(raw.recentUser)
    ? raw.recentUser.map((x) => clip(x, 200)).filter(Boolean).slice(-3)
    : [];
  return {
    ...base,
    sid: typeof raw.sid === 'string' && raw.sid ? raw.sid : base.sid,
    createdAt: Number(raw.createdAt) || now,
    updatedAt: Number(raw.updatedAt) || now,
    title: clip(raw.title, 140) || null,
    focus: clip(raw.focus, 200) || recent[recent.length - 1] || null,
    recentUser: recent,
    currentRegion: typeof raw.currentRegion === 'string' ? raw.currentRegion : null,
    currentSubtopic: typeof raw.currentSubtopic === 'string' ? raw.currentSubtopic : null,
    wake: raw.wake && typeof raw.wake === 'object' ? raw.wake : null,
  };
}

/** Load one session card, or null when absent/corrupt. */
export function loadCard(workspace, sid) {
  const raw = readJson(cardFile(workspace, sid));
  return raw ? normalizeCard(raw, sid) : null;
}

/** Persist one session card. */
export function saveCard(workspace, card) {
  if (!card || typeof card !== 'object') return false;
  return writeJson(cardFile(workspace, card.sid), card);
}

/** Load every readable session card, newest first. */
export function loadCards(workspace) {
  const dir = path.join(memoryDir(workspace), 'cards');
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')); } catch { return []; }
  const cards = [];
  for (const f of files) {
    const raw = readJson(path.join(dir, f));
    if (!raw) continue;
    const card = normalizeCard(raw, String(raw.sid || f.replace(/\.json$/i, '')));
    if (card.title || card.focus || card.recentUser.length) cards.push(card);
  }
  return cards.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 200);
}

/**
 * Record a real user turn on the session card. Only the last three user asks
 * are kept; the title is the first one. The first line is deliberately short:
 * this card is a pointer, not a transcript summary.
 */
export function touchCard(workspace, sid, { text, at = Date.now(), region, subtopic } = {}) {
  const now = Number(at) || Date.now();
  const card = loadCard(workspace, sid) || freshCard(sid, now);
  const userText = clip(text, 200);
  if (userText) {
    if (card.recentUser[card.recentUser.length - 1] !== userText) {
      card.recentUser.push(userText);
      card.recentUser = card.recentUser.slice(-3);
    }
    if (!card.title) card.title = clip(userText, 140);
    card.focus = userText;
  }
  if (typeof region === 'string' && region) card.currentRegion = region;
  if (typeof subtopic === 'string') card.currentSubtopic = subtopic || null;
  card.updatedAt = now;
  saveCard(workspace, card);
  return card;
}

/** Set the current region/subtopic on a session card after routing decides it. */
export function setCardRegion(workspace, sid, region, subtopic = undefined, at = Date.now()) {
  if (!region) return null;
  const card = loadCard(workspace, sid) || freshCard(sid, at);
  card.currentRegion = region;
  if (subtopic !== undefined) card.currentSubtopic = subtopic || null;
  card.updatedAt = Number(at) || Date.now();
  saveCard(workspace, card);
  return card;
}

// ---------------------------------------------------------------------------
// Global region usage / hotness
// ---------------------------------------------------------------------------

/** Path of the global region usage ledger. */
export function usageFile(workspace) {
  return path.join(memoryDir(workspace), 'usage.json');
}

function freshUsage(now) {
  return { version: 1, updatedAt: now, regions: {} };
}

function normalizeUsage(raw, now) {
  const out = freshUsage(now);
  if (!raw || typeof raw !== 'object' || !raw.regions || typeof raw.regions !== 'object') return out;
  for (const [id, r] of Object.entries(raw.regions)) {
    if (!r || typeof r !== 'object') continue;
    const days = {};
    for (const [day, count] of Object.entries(r.days || {})) {
      const n = Number(count) || 0;
      if (/^\d{4}-\d{2}-\d{2}$/.test(day) && n > 0) days[day] = n;
    }
    out.regions[id] = {
      total: Number(r.total) || Object.values(days).reduce((s, n) => s + n, 0),
      lastUsedAt: Number(r.lastUsedAt) || 0,
      days,
    };
  }
  return out;
}

/**
 * One-time seed from existing per-session state files, so "hot regions" has
 * day-one data without a separate migration command. Existing session states
 * only carry lastUsedAt, so all historical hits are attributed to that day.
 */
export function seedUsageFromSessions(workspace, now = Date.now()) {
  const out = freshUsage(now);
  const dir = path.join(workspace || '.', '.brain-route', 'sessions');
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')); } catch { /* none */ }
  for (const f of files) {
    const state = readJson(path.join(dir, f));
    if (!state || typeof state !== 'object') continue;
    for (const [id, use] of Object.entries(state.regionUse || {})) {
      const hits = Number(use?.hits) || 0;
      const last = Number(use?.lastUsedAt) || now;
      if (!hits || !id) continue;
      const day = safeDayKey(last) || safeDayKey(now);
      const row = out.regions[id] || { total: 0, lastUsedAt: 0, days: {} };
      row.total += hits;
      row.lastUsedAt = Math.max(row.lastUsedAt, last);
      row.days[day] = (row.days[day] || 0) + hits;
      out.regions[id] = row;
    }
  }
  out.seededFromSessionsAt = now;
  return out;
}

export function saveUsage(workspace, usage) {
  return writeJson(usageFile(workspace), usage);
}

/** Load the usage ledger, seeding from session states only when it does not exist. */
export function ensureUsage(workspace, now = Date.now()) {
  const file = usageFile(workspace);
  if (fs.existsSync(file)) {
    const raw = readJson(file);
    if (raw && raw.regions) return normalizeUsage(raw, now);
    return freshUsage(now);
  }
  const seeded = seedUsageFromSessions(workspace, now);
  saveUsage(workspace, seeded);
  return seeded;
}

/** Record one real region use in the global ledger. */
export function recordUsage(workspace, region, now = Date.now(), count = 1) {
  if (!region) return null;
  const usage = ensureUsage(workspace, now);
  const day = safeDayKey(now);
  const row = usage.regions[region] || { total: 0, lastUsedAt: 0, days: {} };
  const n = Math.max(1, Number(count) || 1);
  row.total += n;
  row.lastUsedAt = Math.max(row.lastUsedAt || 0, now);
  if (day) row.days[day] = (row.days[day] || 0) + n;
  // Keep the ledger bounded: at most the last 120 days per region.
  const keep = Object.keys(row.days).sort().slice(-120);
  row.days = Object.fromEntries(keep.map((d) => [d, row.days[d]]));
  usage.regions[region] = row;
  usage.updatedAt = now;
  saveUsage(workspace, usage);
  return usage;
}

/**
 * Hot regions: sum over days of log1p(count) × 0.5^(ageDays / halfLifeDays).
 * Log1p keeps one bursty day from drowning every other region. The caller may
 * use this as a mild routing prior; explicit user region mentions still win.
 */
export function hotRegions(workspace, { now = Date.now(), halfLifeDays = 7, limit = 3 } = {}) {
  const usage = ensureUsage(workspace, now);
  const hl = Number(halfLifeDays) > 0 ? Number(halfLifeDays) : 7;
  const rows = [];
  for (const [id, row] of Object.entries(usage.regions)) {
    let score = 0;
    let recentTotal = 0;
    for (const [day, count] of Object.entries(row.days || {})) {
      const n = Number(count) || 0;
      if (n <= 0) continue;
      const t = Date.parse(`${day}T00:00:00Z`);
      const ageDays = Number.isFinite(t) ? Math.max(0, (now - t) / DAY) : 0;
      if (ageDays > 120) continue;
      score += Math.log1p(n) * Math.pow(0.5, ageDays / hl);
      if (ageDays <= 14) recentTotal += n;
    }
    if (score > 0) rows.push({ id, score: Math.round(score * 1000) / 1000, total: row.total, recentTotal, lastUsedAt: row.lastUsedAt });
  }
  rows.sort((a, b) => b.score - a.score || b.lastUsedAt - a.lastUsedAt || a.id.localeCompare(b.id));
  return rows.slice(0, Math.max(1, Number(limit) || 3));
}

// ---------------------------------------------------------------------------
// Episodes: recent sessions, with progressive compression by age
// ---------------------------------------------------------------------------

const indexCache = new Map();

/** Load the routing index, cached by file signature (size + mtime). */
export function loadIndexCached(workspace) {
  const file = path.join(workspace || '.', '.brain-route', 'index.json');
  let sig = 'missing';
  try { const st = fs.statSync(file); sig = `${st.size}:${st.mtimeMs}`; } catch { indexCache.delete(file); return null; }
  const hit = indexCache.get(file);
  if (hit && hit.sig === sig) return hit.index;
  const index = readJson(file);
  if (!index || index.version !== 1 || !Array.isArray(index.entries)) return null;
  indexCache.set(file, { sig, index });
  return index;
}

function parseEntryAt(entry) {
  const at = Number(entry?.at);
  if (Number.isFinite(at) && at > 0) return at;
  const s = String(entry?.when || '').trim();
  if (!s) return 0;
  const m = s.match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (!m) return Date.parse(s) || 0;
  return Date.parse(`${m[1]}-${String(m[2]).padStart(2, '0')}-${String(m[3]).padStart(2, '0')}T${String(m[4]).padStart(2, '0')}:${m[5]}:${m[6] || '00'}`) || 0;
}

function episodeStrength(ageDays, importance, halfLifeDays = 7) {
  const imp = Math.max(0.1, Math.min(1, Number(importance) || 0.5));
  const hl = Number(halfLifeDays) > 0 ? Number(halfLifeDays) : 7;
  return Math.round(imp * Math.pow(0.5, Math.max(0, ageDays) / hl) * 1000) / 1000;
}

function regionCounts(entries) {
  const counts = new Map();
  for (const e of entries) {
    const label = typeof e.label === 'string' && e.label ? e.label : 'other';
    counts.set(label, (counts.get(label) || 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([id]) => id);
}

/** Rough filter for quoted bullet lists / imported boilerplate that make poor episode titles. */
function noisyEpisodeText(text) {
  const t = cleanText(text);
  return !t
    || /^[-*•]\s/.test(t)
    || /^Agent lead sent\b/i.test(t)
    || /^You are (?:the|a)\b/i.test(t)
    || /^你是一个/.test(t)
    || /^\[(?:SCHEDULE|SYSTEM|记忆|群聊)/i.test(t)
    || /^\d+[.、)]\s/.test(t)
    || (t.length > 160 && (t.match(/https?:\/\//g) || []).length > 1);
}

const ASK_HINT_RE = /[?？]|帮我|请你|能不能|可不可以|怎么|为什么|给我|我想|我要|看看|检查|修一下|写一个|做一下|查一下|记一下|继续/;

/**
 * Pick the latest clean ask-like message as a pointer. Export headings may
 * contain imported speakers/documents, so this deliberately does not assume the
 * first speaker is the user; it selects across all messages by their content.
 */
function episodeTitleEntry(sorted) {
  const clean = sorted.filter((e) => !noisyEpisodeText(e.text));
  const usable = clean.length ? clean : sorted;
  const asks = usable.filter((e) => ASK_HINT_RE.test(cleanText(e.text)));
  const pool = asks.length ? asks : usable;
  return pool[pool.length - 1] || sorted[sorted.length - 1];
}

/**
 * Build base episodes from the routing index: one per exported session file.
 * The latest ask from the first speaker is the title; the previous distinct
 * line is kept only for the very recent (≤2 day) detail tier.
 */
export function buildEpisodesFromIndex(index, { now = Date.now(), currentSid = null } = {}) {
  if (!index || !Array.isArray(index.entries)) return [];
  const curShort = shortSid(currentSid);
  const groups = new Map();
  for (const e of index.entries) {
    if (!e || typeof e.file !== 'string' || !e.file) continue;
    if (!groups.has(e.file)) groups.set(e.file, []);
    groups.get(e.file).push(e);
  }
  const out = [];
  for (const [file, entries] of groups) {
    const short = exportShortSid(file);
    if (curShort && short && short === curShort) continue;
    const sorted = entries.slice().sort((a, b) => parseEntryAt(a) - parseEntryAt(b));
    const titleEntry = episodeTitleEntry(sorted) || sorted[sorted.length - 1];
    const title = clip(titleEntry?.text, 180);
    if (!title) continue;
    let prevEntry = null;
    for (const e of sorted) {
      if (e === titleEntry || noisyEpisodeText(e.text)) continue;
      if (!prevEntry || parseEntryAt(e) >= parseEntryAt(prevEntry)) prevEntry = e;
    }
    if (!prevEntry) {
      for (const e of sorted) {
        if (e === titleEntry) continue;
        if (!prevEntry || parseEntryAt(e) >= parseEntryAt(prevEntry)) prevEntry = e;
      }
    }
    const at = Math.max(0, ...sorted.map(parseEntryAt));
    const fallback = Date.parse(`${String(file).slice(0, 10)}T12:00:00Z`) || 0;
    const lastAt = at || fallback || now;
    const regions = regionCounts(sorted);
    const region = regions[0] || 'other';
    const importance = Math.max(0.5, ...sorted.map((e) => Number(e.importance) || 0.5));
    out.push({
      sid: null, shortSid: short, file, at: lastAt,
      region, regions, title, prev: clip(prevEntry?.text, 140),
      importance, strength: episodeStrength(Math.max(0, now - lastAt) / DAY, importance),
    });
  }
  return out.sort((a, b) => b.at - a.at || b.strength - a.strength);
}

/**
 * Merge live cards over index episodes. Cards know about sessions that have
 * not been exported yet; when a card is newer than the export grouping, its
 * latest user ask wins. Index-only sessions remain as the historical base.
 */
export function mergeCardsIntoEpisodes(episodes = [], cards = [], { now = Date.now(), currentSid = null } = {}) {
  const curShort = shortSid(currentSid);
  const byShort = new Map();
  for (const e of episodes) if (e && e.shortSid) byShort.set(e.shortSid, { ...e });
  for (const raw of cards) {
    if (!raw || typeof raw !== 'object') continue;
    const short = shortSid(raw.sid);
    if (!short || (curShort && short === curShort)) continue;
    const existing = byShort.get(short);
    const user = Array.isArray(raw.recentUser) ? raw.recentUser.map((x) => clip(x, 200)).filter(Boolean) : [];
    const focus = clip(raw.focus || user[user.length - 1] || '', 180);
    const prev = clip(raw.title || user[user.length - 2] || raw.focus || '', 140);
    const at = Number(raw.updatedAt) || existing?.at || 0;
    if (!focus && !prev && !existing) continue;
    if (existing && at < existing.at) {
      existing.sid = raw.sid;
      byShort.set(short, existing);
      continue;
    }
    const region = raw.currentRegion || existing?.region || 'other';
    const importance = Math.max(existing?.importance || 0.5, focus ? 0.8 : 0.5);
    const merged = {
      ...(existing || {}),
      sid: raw.sid, shortSid: short, file: existing?.file || null,
      at: Math.max(at, existing?.at || 0),
      region, regions: existing?.regions || [region],
      title: focus || existing?.title || prev,
      prev: prev || existing?.prev || '',
      importance, strength: episodeStrength(Math.max(0, now - Math.max(at, existing?.at || 0)) / DAY, importance),
    };
    if (merged.title) byShort.set(short, merged);
  }
  return [...byShort.values()].sort((a, b) => b.at - a.at || b.strength - a.strength);
}

/** Load recent sessions: exported history + live cards, current session excluded. */
export function loadEpisodes(workspace, { now = Date.now(), currentSid = null, limit = 12 } = {}) {
  const index = loadIndexCached(workspace);
  const base = index ? buildEpisodesFromIndex(index, { now, currentSid }) : [];
  const merged = mergeCardsIntoEpisodes(base, loadCards(workspace), { now, currentSid });
  return merged.slice(0, Math.max(1, Number(limit) || 12));
}

// ---------------------------------------------------------------------------
// Working notebook: files, URLs and conclusions
// ---------------------------------------------------------------------------

/** Path of the notebook store. */
export function notesFile(workspace) {
  return path.join(memoryDir(workspace), 'notes.json');
}

function normalizeUrl(value) {
  const s = String(value || '').trim();
  if (!s) return '';
  try {
    const u = new URL(s);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    u.hash = '';
    return u.href;
  } catch { return ''; }
}

function hostOf(url) {
  try { return new URL(url).host; } catch { return ''; }
}

function noteKind(raw) {
  if (raw.kind === 'file' || raw.kind === 'url' || raw.kind === 'note') return raw.kind;
  if (raw.url) return 'url';
  if (raw.path) return 'file';
  return 'note';
}

function noteKey(note) {
  if (note.kind === 'url') return `url\0${note.url}`;
  if (note.kind === 'file') return `file\0${note.path}`;
  return `note\0${note.title}\0${note.summary}`;
}

/** Normalize one note record; null when it has no stable key/content. */
export function normalizeNote(raw, now = Date.now()) {
  if (!raw || typeof raw !== 'object') return null;
  const kind = noteKind(raw);
  const url = kind === 'url' ? normalizeUrl(raw.url) : '';
  const filePath = kind === 'file' ? String(raw.path || '').trim() : '';
  if (kind === 'url' && !url) return null;
  if (kind === 'file' && !filePath) return null;
  const title = clip(raw.title || (kind === 'file' ? path.basename(filePath) : kind === 'url' ? hostOf(url) : ''), 160);
  const summary = clip(raw.summary, 600);
  if (kind === 'note' && !title && !summary) return null;
  const tags = Array.isArray(raw.tags)
    ? [...new Set(raw.tags.map((x) => cleanText(x).toLowerCase()).filter(Boolean))].slice(0, 12)
    : [];
  const createdAt = Number(raw.createdAt) || now;
  const updatedAt = Number(raw.updatedAt) || createdAt;
  const key = noteKey({ kind, url, path: filePath, title, summary });
  const id = typeof raw.id === 'string' && /^[\w.-]{1,80}$/.test(raw.id)
    ? raw.id
    : `note-${createHash('sha1').update(key).digest('hex').slice(0, 16)}`;
  return {
    id, kind, ...(url ? { url } : {}), ...(filePath ? { path: filePath } : {}),
    title, summary, tags,
    ...(raw.lines != null ? { lines: clip(raw.lines, 80) } : {}),
    auto: raw.auto === true, source: raw.source ? String(raw.source).slice(0, 60) : null,
    region: raw.region ? String(raw.region) : null,
    createdAt, updatedAt,
    lastSeenAt: Number(raw.lastSeenAt) || updatedAt,
    hits: Number(raw.hits) || 0,
    lastSid: raw.lastSid ? String(raw.lastSid) : null,
    lastTool: raw.lastTool ? String(raw.lastTool).slice(0, 60) : null,
  };
}

/** Load all notebook entries (corrupt entries are skipped). */
export function loadNotes(workspace) {
  const raw = readJson(notesFile(workspace));
  const arr = Array.isArray(raw?.notes) ? raw.notes : [];
  const out = [];
  for (const n of arr) {
    const note = normalizeNote(n);
    if (note) out.push(note);
  }
  return out;
}

/** Persist the notebook, capped to the newest MAX_NOTES entries. */
export function saveNotes(workspace, notes) {
  const arr = (Array.isArray(notes) ? notes : [])
    .map((n) => normalizeNote(n))
    .filter(Boolean)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, MAX_NOTES);
  return writeJson(notesFile(workspace), { version: 1, updatedAt: Date.now(), notes: arr });
}

/**
 * Insert or update a note. Auto-observed metadata (paths/URLs from tool calls)
 * never overwrites an explicit title/summary the model wrote earlier.
 */
export function upsertNote(workspace, input, { now = Date.now() } = {}) {
  if (!input || typeof input !== 'object') return null;
  const raw = { ...input };
  const kind = noteKind(raw);
  if (kind === 'file' && raw.path) {
    raw.path = path.isAbsolute(String(raw.path)) ? String(raw.path) : path.resolve(workspace || '.', String(raw.path));
  }
  if (kind === 'url') raw.url = normalizeUrl(raw.url);
  if (kind === 'file' && raw.path) raw.title = raw.title || path.basename(raw.path);
  if (kind === 'url' && raw.url) raw.title = raw.title || hostOf(raw.url);
  const notes = loadNotes(workspace);
  const incoming = normalizeNote({ ...raw, createdAt: undefined, updatedAt: undefined }, now);
  if (!incoming) return null;
  const key = noteKey(incoming);
  let existing = notes.find((n) => n.id === raw.id || noteKey(n) === key);
  if (existing) {
    const wasAuto = existing.auto === true;
    const explicit = raw.auto !== true;
    if (explicit) {
      if (raw.title) existing.title = incoming.title || existing.title;
      if (raw.summary !== undefined) existing.summary = incoming.summary;
      if (Array.isArray(raw.tags)) existing.tags = [...new Set([...(existing.tags || []), ...incoming.tags])];
      if (raw.lines !== undefined) existing.lines = incoming.lines;
      existing.auto = false;
    } else {
      if (!existing.title) existing.title = incoming.title;
      if (!existing.summary && incoming.summary) existing.summary = incoming.summary;
      existing.tags = [...new Set([...(existing.tags || []), ...incoming.tags])];
      existing.auto = wasAuto;
    }
    existing.updatedAt = now;
    existing.lastSeenAt = now;
    existing.hits += 1;
    if (raw.region) existing.region = String(raw.region);
    if (raw.lastSid) existing.lastSid = String(raw.lastSid);
    if (raw.lastTool) existing.lastTool = String(raw.lastTool).slice(0, 60);
    if (raw.source) existing.source = String(raw.source).slice(0, 60);
  } else {
    existing = normalizeNote({
      ...raw, createdAt: Number(raw.createdAt) || now, updatedAt: now, lastSeenAt: now,
      hits: Math.max(1, Number(raw.hits) || 1),
    }, now);
    if (!existing) return null;
    notes.push(existing);
  }
  saveNotes(workspace, notes);
  return existing;
}

function queryTokens(query) {
  return new Set([...tokenize(query)].filter((t) => t.length >= 2));
}

function noteText(note) {
  return [note.title, note.summary, ...(note.tags || []), note.path || '', note.url || ''].filter(Boolean).join(' ');
}

/**
 * Pick notes relevant to the current ask. If no token overlaps, fall back to
 * recent notes from the same region so the brief still surfaces the workbench
 * the user is already in. Returned order is best-first.
 */
export function selectRelevantNotes(notes = [], query = '', { now = Date.now(), region = null, limit = 3 } = {}) {
  const q = queryTokens(query);
  const qLower = cleanText(query).toLowerCase();
  const rows = [];
  for (const raw of notes) {
    const note = normalizeNote(raw);
    if (!note) continue;
    const toks = queryTokens(noteText(note));
    let matched = 0;
    for (const t of q) if (toks.has(t)) matched += 1;
    const ageDays = Math.max(0, now - note.updatedAt) / DAY;
    const recency = Math.pow(0.5, ageDays / 30);
    let score = q.size ? matched / q.size : 0;
    if (note.kind === 'file' && note.path) {
      const base = path.basename(note.path).replace(/\.[a-z0-9]+$/i, '').toLowerCase();
      if (base.length >= 3 && qLower.includes(base)) { score += 1.2; matched += 1; }
    }
    if (note.kind === 'url' && note.url && qLower.includes(hostOf(note.url))) { score += 1; matched += 1; }
    if (region && note.region === region) score += 0.25;
    if (matched > 0 || (region && note.region === region)) score += 0.15 * recency;
    if (score <= 0) continue;
    rows.push({ note, score, matched, ageDays });
  }
  rows.sort((a, b) => b.score - a.score || b.note.updatedAt - a.note.updatedAt);
  return rows.slice(0, Math.max(1, Number(limit) || 3)).map((r) => r.note);
}

/** Notes touched by a specific session, for the compaction wake card. */
export function notesForSession(notes, sid, limit = 4) {
  if (!sid) return [];
  return (Array.isArray(notes) ? notes : [])
    .filter((n) => n && n.lastSid === sid)
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    .slice(0, Math.max(1, Number(limit) || 4));
}

// ---------------------------------------------------------------------------
// Automatic observations from tool calls (no model call)
// ---------------------------------------------------------------------------

const FILE_TOOLS = new Set([
  'read', 'read_file', 'write', 'write_file', 'edit', 'edit_file', 'apply_patch', 'applyPatch',
  'create_file', 'delete_file', 'move_file', 'rename_file', 'read_image', 'view_image',
]);
const PATH_KEYS = new Set(['file_path', 'filePath', 'path', 'target_file', 'targetFile', 'filename', 'file', 'files', 'paths']);

function collectPatchPaths(text, out) {
  if (typeof text !== 'string') return;
  for (const m of text.matchAll(/^\*\*\*\s+(?:Add|Update|Delete)\s+File:\s+(.+)$/gmi)) {
    if (m[1]) out.add(m[1].trim());
  }
}

/** Collect file paths from tool arguments (read/write/edit/apply_patch etc.). */
export function collectFilePaths(args) {
  const out = new Set();
  const stack = [{ v: args, depth: 0 }];
  while (stack.length) {
    const { v, depth } = stack.pop();
    if (v == null || depth > 4) continue;
    if (typeof v === 'string') {
      collectPatchPaths(v, out);
      continue;
    }
    if (Array.isArray(v)) {
      for (const x of v) stack.push({ v: x, depth: depth + 1 });
      continue;
    }
    if (typeof v !== 'object') continue;
    for (const [k, x] of Object.entries(v)) {
      if (PATH_KEYS.has(k)) {
        if (typeof x === 'string' && x.trim()) out.add(x.trim());
        else if (Array.isArray(x)) for (const y of x) if (typeof y === 'string' && y.trim()) out.add(y.trim());
      }
      if (typeof x === 'string') collectPatchPaths(x, out);
      else if (x && typeof x === 'object') stack.push({ v: x, depth: depth + 1 });
    }
  }
  return [...out];
}

function collectUrlEntries(value, limit = 5) {
  const out = [];
  const seen = new Set();
  const stack = [{ v: value, depth: 0 }];
  while (stack.length && out.length < limit) {
    const { v, depth } = stack.pop();
    if (v == null || depth > 6) continue;
    if (typeof v === 'string') {
      const t = v.trim();
      if ((t.startsWith('{') || t.startsWith('[')) && t.length < 2_000_000) {
        try { stack.push({ v: JSON.parse(t), depth: depth + 1 }); } catch { /* plain text */ }
      }
      continue;
    }
    if (Array.isArray(v)) {
      for (const x of v) stack.push({ v: x, depth: depth + 1 });
      continue;
    }
    if (typeof v !== 'object') continue;
    const rawUrl = typeof v.url === 'string' ? v.url : typeof v.href === 'string' ? v.href : '';
    const url = normalizeUrl(rawUrl);
    if (url && !seen.has(url)) {
      seen.add(url);
      out.push({ url, title: clip(v.title || v.name || v.text || '', 120) });
      if (out.length >= limit) break;
    }
    for (const x of Object.values(v)) {
      if (typeof x === 'string') {
        if ((x.startsWith('{') || x.startsWith('[')) && x.length < 2_000_000) {
          try { stack.push({ v: JSON.parse(x), depth: depth + 1 }); } catch { /* not JSON */ }
        }
      } else if (x && typeof x === 'object') stack.push({ v: x, depth: depth + 1 });
    }
  }
  return out;
}

/**
 * Observe a successful tool result and fold its file path / URL into the
 * notebook. Returns the touched notes. Never throws.
 */
export function recordToolObservation(workspace, observation = {}) {
  try {
    if (!workspace || observation.isError) return [];
    const toolName = String(observation.toolName || '');
    if (!toolName || toolName === 'brain_route_note' || toolName === 'memory_tree' || toolName === 'brain_route_fold') return [];
    const now = Number(observation.now) || Date.now();
    const common = {
      auto: true, source: toolName, region: observation.region || null,
      lastSid: observation.sid || null, lastTool: toolName,
    };
    const touched = [];
    const isFileTool = FILE_TOOLS.has(toolName) || /(?:^|_)(?:read|write|edit|patch|create|delete|move)(?:_|$)/i.test(toolName);
    if (isFileTool) {
      for (const rawPath of collectFilePaths(observation.args)) {
        if (!rawPath || /^https?:\/\//i.test(rawPath)) continue;
        const abs = path.isAbsolute(rawPath) ? rawPath : path.resolve(workspace, rawPath);
        const memRoot = path.resolve(memoryDir(workspace));
        if (abs === memRoot || abs.startsWith(memRoot + path.sep)) continue;
        const note = upsertNote(workspace, {
          ...common, kind: 'file', path: abs, title: path.basename(abs), tags: [path.extname(abs).replace(/^\./, '')],
        }, { now });
        if (note) touched.push(note);
      }
    }
    const resultValue = observation.resultValue ?? observation.result;
    if (toolName === 'web_fetch' || toolName === 'webFetch') {
      const url = normalizeUrl(observation.args?.url || observation.args?.href || '');
      if (url) {
        const hit = collectUrlEntries(resultValue, 25).find((x) => x.url === url);
        const note = upsertNote(workspace, {
          ...common, kind: 'url', url, title: hit?.title || '',
        }, { now });
        if (note) touched.push(note);
      }
    } else if (toolName === 'web_search' || toolName === 'webSearch') {
      for (const entry of collectUrlEntries(resultValue, 5)) {
        const note = upsertNote(workspace, {
          ...common, kind: 'url', url: entry.url, title: entry.title,
        }, { now });
        if (note) touched.push(note);
      }
    }
    return touched;
  } catch { return []; }
}

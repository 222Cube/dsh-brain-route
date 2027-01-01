// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Workspace map: a local, deterministic ledger that links BR regions (and
// memory-tree topics, where the link is verifiable) to the files that were
// produced or used by those memories.
//
// Store: <workspace>/.brain-route/memory/workspace-map.json
// View:  <workspace>/0_工作区地图.md, one generated block between MAP_START and
//        MAP_END. Everything outside the markers is left untouched.
//
// Everything here is best-effort and model-free. It never records web URLs
// (those stay in notes.json), never stores file contents, and only records
// workspace-local files. Memory-tree file links use real session short ids;
// keyword topic matches are always marked as candidates.
//
// Config key (through index.js): workspaceMap (default true).

import fs from 'node:fs';
import path from 'node:path';
import { cleanText, clipText, tokenize } from './router.js';
import {
  memoryDir, loadNotes, loadCard, hotRegions, shortSid, collectFilePaths,
} from './memory-store.js';

const MAX_SESSIONS = 24;
const MAX_MD_ROWS = 400;
const DEFAULT_MAX_FILES = 2000;
const MAX_TOPICS_PER_FILE = 3;
const DAY = 86400000;
export const DEFAULT_HALF_LIFE_DAYS = 7;

export const MAP_REL = path.join('.brain-route', 'memory', 'workspace-map.json');
export const MAP_MD_REL = '0_工作区地图.md';
export const MAP_START = '<!-- BR:WORKSPACE-MAP:START -->';
export const MAP_END = '<!-- BR:WORKSPACE-MAP:END -->';

const REGION_ORDER = ['work', 'memory', 'budget', 'daily', 'cute', 'lessons', 'other'];
const REGION_TITLES = {
  work: '工程区', memory: '记忆区', budget: '账本区', daily: '日常区',
  cute: '卖萌区', lessons: '教训区', other: '其他',
};
const ROLES = ['produced', 'edited', 'used', 'deleted', 'moved', 'mentioned'];
const ROLE_LABEL = {
  produced: '产出', edited: '修改', used: '使用', deleted: '删除', moved: '移动/改名', mentioned: '提及',
};
const SKIP_SEGMENTS = new Set(['node_modules', '.pnpm-store', '.git', '__pycache__']);
const READ_TOOLS = new Set(['read', 'read_file', 'read_image', 'view_image']);
const CREATE_TOOLS = new Set(['write', 'write_file', 'create_file', 'create']);
const EDIT_TOOLS = new Set(['edit', 'edit_file']);
const DELETE_TOOLS = new Set(['delete_file', 'delete', 'remove_file']);
const MOVE_TOOLS = new Set(['move_file', 'rename_file', 'move', 'rename']);
const FILE_TOOL_RE = /(?:^|_)(?:read|write|edit|patch|create|delete|move|rename)(?:_|$)/i;

/** Absolute path of the workspace-map store. */
export function workspaceMapFile(workspace) {
  return path.join(workspace || '.', MAP_REL);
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

function freshEntry(relPath, now) {
  return {
    path: relPath,
    name: path.posix.basename(relPath),
    dir: path.posix.dirname(relPath) === '.' ? '' : path.posix.dirname(relPath),
    ext: path.posix.extname(relPath).replace(/^\./, '').toLowerCase(),
    size: 0,
    mtime: 0,
    exists: false,
    kind: 'missing',
    firstSeen: now,
    lastSeen: now,
    lastRole: null,
    lastRegion: null,
    lastSubtopic: null,
    roles: {},
    regions: {},
    topics: [],
    sessions: [],
    recall: { count: 0, lastAt: 0, lastKind: null, kinds: {} },
    activity: {},
    summary: '',
    tags: [],
    noteId: null,
  };
}

function normalizeEntry(raw, relPath, now = Date.now()) {
  const e = freshEntry(relPath, Number(raw?.firstSeen) || now);
  if (!raw || typeof raw !== 'object') return e;
  e.name = path.posix.basename(relPath);
  e.dir = path.posix.dirname(relPath) === '.' ? '' : path.posix.dirname(relPath);
  e.ext = path.posix.extname(relPath).replace(/^\./, '').toLowerCase();
  e.size = Number(raw.size) || 0;
  e.mtime = Number(raw.mtime) || 0;
  e.exists = raw.exists === true;
  e.kind = typeof raw.kind === 'string' ? raw.kind : (e.exists ? 'file' : 'missing');
  e.firstSeen = Number(raw.firstSeen) || e.firstSeen;
  e.lastSeen = Number(raw.lastSeen) || e.firstSeen;
  e.lastRole = ROLES.includes(raw.lastRole) ? raw.lastRole : null;
  e.lastRegion = typeof raw.lastRegion === 'string' ? raw.lastRegion : null;
  e.lastSubtopic = raw.lastSubtopic ? clip(raw.lastSubtopic, 80) : null;
  e.roles = raw.roles && typeof raw.roles === 'object' ? { ...raw.roles } : {};
  e.regions = raw.regions && typeof raw.regions === 'object' ? { ...raw.regions } : {};
  e.topics = Array.isArray(raw.topics) ? raw.topics.slice(0, MAX_TOPICS_PER_FILE) : [];
  e.sessions = Array.isArray(raw.sessions) ? raw.sessions.slice(0, MAX_SESSIONS) : [];
  const recall = raw.recall && typeof raw.recall === 'object' ? raw.recall : {};
  e.recall = {
    count: Number(recall.count) || 0,
    lastAt: Number(recall.lastAt) || 0,
    lastKind: recall.lastKind ? String(recall.lastKind) : null,
    kinds: recall.kinds && typeof recall.kinds === 'object' ? { ...recall.kinds } : {},
  };
  e.activity = {};
  if (raw.activity && typeof raw.activity === 'object' && !Array.isArray(raw.activity)) {
    for (const [day, n] of Object.entries(raw.activity)) {
      const v = Number(n);
      if (/^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(v) && v > 0) e.activity[day] = v;
    }
  }
  e.summary = typeof raw.summary === 'string' ? raw.summary : '';
  e.tags = Array.isArray(raw.tags) ? [...new Set(raw.tags.map((x) => cleanText(x).toLowerCase()).filter(Boolean))].slice(0, 20) : [];
  e.noteId = raw.noteId ? String(raw.noteId) : null;
  return e;
}

function freshMap(now = Date.now()) {
  return { version: 1, updatedAt: now, files: {} };
}

/** Load the workspace map; corrupt or missing data reads as an empty map. */
export function loadWorkspaceMap(workspace) {
  const raw = readJson(workspaceMapFile(workspace));
  const map = freshMap(Number(raw?.updatedAt) || Date.now());
  if (raw && raw.files && typeof raw.files === 'object' && !Array.isArray(raw.files)) {
    for (const [rel, entry] of Object.entries(raw.files)) {
      if (!rel || !entry || typeof entry !== 'object') continue;
      map.files[rel] = normalizeEntry(entry, rel);
    }
  }
  return map;
}

/** Persist the workspace map, capped to the most recently seen files. */
export function saveWorkspaceMap(workspace, map, { maxFiles = DEFAULT_MAX_FILES } = {}) {
  const cap = Math.max(50, Number(maxFiles) || DEFAULT_MAX_FILES);
  const rows = Object.values(map?.files || {})
    .map((e) => normalizeEntry(e, e.path))
    .sort((a, b) => b.lastSeen - a.lastSeen)
    .slice(0, cap);
  const out = freshMap(Number(map?.updatedAt) || Date.now());
  for (const e of rows) out.files[e.path] = e;
  return writeJson(workspaceMapFile(workspace), out);
}

function toPosix(rel) {
  return rel.split(path.sep).join('/');
}

/** Workspace-relative POSIX path, or null when outside/skipped/internal. */
export function toWorkspaceRel(workspace, filePath) {
  try {
    if (!workspace || !filePath) return null;
    const ws = path.resolve(workspace);
    const abs = path.isAbsolute(String(filePath)) ? path.resolve(String(filePath)) : path.resolve(ws, String(filePath));
    const rel = path.relative(ws, abs);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
    const posix = toPosix(rel);
    const parts = posix.split('/');
    if (parts.some((seg) => SKIP_SEGMENTS.has(seg))) return null;
    const memRoot = path.resolve(memoryDir(ws));
    if (abs === memRoot || abs.startsWith(memRoot + path.sep)) return null;
    return posix;
  } catch { return null; }
}

function statAttrs(workspace, rel) {
  try {
    const abs = path.join(workspace, ...rel.split('/'));
    const st = fs.statSync(abs);
    return {
      exists: true,
      kind: st.isDirectory() ? 'dir' : st.isFile() ? 'file' : 'other',
      size: st.isFile() ? st.size : 0,
      mtime: Math.round(st.mtimeMs) || 0,
    };
  } catch {
    return { exists: false, kind: 'missing', size: 0, mtime: 0 };
  }
}

function bytesText(n) {
  const v = Number(n) || 0;
  if (v >= 1024 ** 3) return `${(v / 1024 ** 3).toFixed(2)} GB`;
  if (v >= 1024 ** 2) return `${(v / 1024 ** 2).toFixed(1)} MB`;
  if (v >= 1024) return `${(v / 1024).toFixed(1)} KB`;
  return `${v} B`;
}

function dateText(ms) {
  const d = new Date(Number(ms) || 0);
  if (!Number.isFinite(d.getTime()) || !ms) return '—';
  return d.toISOString().slice(0, 10);
}

function dayKeyOf(ts) {
  const n = Number(ts);
  if (!Number.isFinite(n) || n <= 0) return null;
  return new Date(n).toISOString().slice(0, 10);
}

function addActivity(entry, at, count = 1) {
  const day = dayKeyOf(at);
  if (!day) return;
  entry.activity = entry.activity && typeof entry.activity === 'object' ? entry.activity : {};
  entry.activity[day] = (Number(entry.activity[day]) || 0) + Math.max(0, Number(count) || 0);
}

/** One-time carry-over of pre-0.11.1 role/recall counts into the day ledger. */
function ensureLegacyActivity(entry) {
  if (entry.activity && Object.keys(entry.activity).length) return;
  const count = Object.values(entry.roles || {}).reduce((a, b) => a + (Number(b) || 0), 0)
    + (Number(entry.recall?.count) || 0);
  if (count > 0 && entry.lastSeen) addActivity(entry, entry.lastSeen, count);
}

/**
 * File weight with forgetting, mirroring the hot-region ledger:
 *   weight = Σ_day log1p(count_day) × 0.5^(ageDays / halfLifeDays)
 * Usage observations and memory recalls both add a day count. Files not used
 * for a while decay; a file that is used often rises. Legacy entries without
 * day buckets fall back to one bucket at lastSeen using their observed counts.
 */
export function fileWeight(entry, { now = Date.now(), halfLifeDays = DEFAULT_HALF_LIFE_DAYS } = {}) {
  try {
    if (!entry) return 0;
    const hl = Number(halfLifeDays) > 0 ? Number(halfLifeDays) : DEFAULT_HALF_LIFE_DAYS;
    const days = entry.activity && typeof entry.activity === 'object' ? Object.entries(entry.activity) : [];
    let total = 0;
    if (days.length) {
      for (const [day, n] of days) {
        const ts = Date.parse(`${day}T00:00:00Z`);
        if (!Number.isFinite(ts)) continue;
        const ageDays = Math.max(0, (now - ts) / DAY);
        total += Math.log1p(Math.max(0, Number(n) || 0)) * Math.pow(0.5, ageDays / hl);
      }
    } else {
      const count = Object.values(entry.roles || {}).reduce((a, b) => a + (Number(b) || 0), 0)
        + (Number(entry.recall?.count) || 0);
      if (count > 0) {
        const ageDays = Math.max(0, (now - (Number(entry.lastSeen) || now)) / DAY);
        total = Math.log1p(count) * Math.pow(0.5, ageDays / hl);
      }
    }
    return Math.round(total * 1000) / 1000;
  } catch { return 0; }
}

// ---------------------------------------------------------------------------
// Topic candidates (memory-tree topics are the workspace's editable taxonomy)
// ---------------------------------------------------------------------------

let topicCache = { file: '', stamp: '', catalog: null };

function loadTopicCatalog(workspace) {
  const file = path.join(workspace, '.memory-tree', 'topics.json');
  try {
    const st = fs.statSync(file);
    const stamp = `${st.size}:${st.mtimeMs}`;
    if (topicCache.file === file && topicCache.stamp === stamp) return topicCache.catalog;
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    const catalog = {};
    if (raw && raw.regions && typeof raw.regions === 'object') {
      for (const [region, topics] of Object.entries(raw.regions)) {
        if (!Array.isArray(topics)) continue;
        catalog[region] = topics
          .filter((t) => t && t.id)
          .map((t) => ({ id: String(t.id), title: String(t.title || t.id), terms: Array.isArray(t.terms) ? t.terms.map(String).filter(Boolean) : [] }));
      }
    }
    topicCache = { file, stamp, catalog };
    return catalog;
  } catch { return null; }
}

function termMatches(hay, term) {
  const t = cleanText(term).toLowerCase();
  if (!t) return false;
  if (/^[a-z0-9][a-z0-9 ._+/-]*$/i.test(t)) {
    const esc = t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
    return new RegExp(`(?:^|[^a-z0-9])${esc}(?:$|[^a-z0-9])`, 'i').test(hay);
  }
  return t.length >= 2 && hay.includes(t);
}

function inferTopics(workspace, entry) {
  const catalog = loadTopicCatalog(workspace);
  if (!catalog) return entry.topics || [];
  const regions = Object.keys(entry.regions || {});
  if (entry.lastRegion && !regions.includes(entry.lastRegion)) regions.push(entry.lastRegion);
  if (!regions.length) return entry.topics || [];
  const hay = cleanText([entry.path, entry.summary || '', ...(entry.tags || [])].join(' ')).toLowerCase();
  const out = [];
  for (const region of regions) {
    for (const topic of catalog[region] || []) {
      const matched = topic.terms.filter((t) => termMatches(hay, t));
      if (matched.length) out.push({
        id: `${region}/${topic.id}`, title: topic.title, candidate: true, matched: matched.slice(0, 4),
      });
    }
  }
  out.sort((a, b) => b.matched.length - a.matched.length || a.id.localeCompare(b.id));
  return out.slice(0, MAX_TOPICS_PER_FILE);
}

// ---------------------------------------------------------------------------
// Recording
// ---------------------------------------------------------------------------

/**
 * Record one file observation. Role is one of produced/edited/used/deleted/
 * moved/mentioned. Returns the updated entry, or null for skipped paths.
 */
export function recordWorkspaceFile(workspace, input = {}) {
  try {
    if (!workspace || !input || !input.path) return null;
    const rel = toWorkspaceRel(workspace, input.path);
    if (!rel) return null;
    const at = Number(input.at) || Date.now();
    const role = ROLES.includes(input.role) ? input.role : 'used';
    const map = loadWorkspaceMap(workspace);
    const entry = map.files[rel] ? normalizeEntry(map.files[rel], rel) : freshEntry(rel, at);
    const attrs = statAttrs(workspace, rel);
    entry.exists = attrs.exists;
    entry.kind = attrs.kind;
    if (attrs.exists) { entry.size = attrs.size; entry.mtime = attrs.mtime; }
    entry.firstSeen = Math.min(Number(entry.firstSeen) || at, at);
    entry.lastSeen = at;
    entry.roles[role] = (Number(entry.roles[role]) || 0) + 1;
    entry.lastRole = role;
    ensureLegacyActivity(entry);
    addActivity(entry, at, 1);
    if (input.region) {
      const region = String(input.region);
      const agg = entry.regions[region] && typeof entry.regions[region] === 'object' ? entry.regions[region] : {};
      agg.count = (Number(agg.count) || 0) + 1;
      agg[role] = (Number(agg[role]) || 0) + 1;
      agg.firstSeen = Math.min(Number(agg.firstSeen) || at, at);
      agg.lastSeen = at;
      agg.lastRole = role;
      entry.regions[region] = agg;
      entry.lastRegion = region;
    }
    if (input.subtopic) entry.lastSubtopic = clip(input.subtopic, 80);
    if (input.sid) {
      const sid = String(input.sid);
      const prev = entry.sessions.find((s) => s.sid === sid && s.role === role);
      const session = {
        sid, role, tool: input.tool ? String(input.tool).slice(0, 60) : null, at,
        region: input.region ? String(input.region) : prev?.region || null,
        subtopic: input.subtopic ? clip(input.subtopic, 80) : prev?.subtopic || null,
      };
      entry.sessions = [session, ...entry.sessions.filter((s) => !(s.sid === sid && s.role === role))]
        .sort((a, b) => (Number(b.at) || 0) - (Number(a.at) || 0))
        .slice(0, MAX_SESSIONS);
    }
    if (input.summary !== undefined) {
      const summary = clip(input.summary, 600);
      if (summary) entry.summary = summary;
    }
    if (Array.isArray(input.tags)) {
      entry.tags = [...new Set([...(entry.tags || []), ...input.tags.map((x) => cleanText(x).toLowerCase()).filter(Boolean)])].slice(0, 20);
    }
    if (input.noteId) entry.noteId = String(input.noteId);
    entry.topics = inferTopics(workspace, entry);
    map.files[rel] = entry;
    // Newest file wins when storage is capped.
    const cap = Math.max(50, Number(input.maxFiles) || Number(input.configMaxFiles) || DEFAULT_MAX_FILES);
    if (Object.keys(map.files).length > cap) {
      const keep = Object.values(map.files).sort((a, b) => b.lastSeen - a.lastSeen).slice(0, cap);
      map.files = Object.fromEntries(keep.map((e) => [e.path, e]));
    }
    map.updatedAt = at;
    saveWorkspaceMap(workspace, map, { maxFiles: cap });
    if (input.syncMarkdown !== false) syncWorkspaceMapMarkdown(workspace, loadWorkspaceMap(workspace));
    return entry;
  } catch { return null; }
}

function collectPatchRoleMap(args) {
  const out = new Map();
  const stack = [{ v: args, depth: 0 }];
  while (stack.length) {
    const { v, depth } = stack.pop();
    if (v == null || depth > 4) continue;
    if (typeof v === 'string') {
      for (const m of v.matchAll(/^\*\*\*\s+(Add|Update|Delete)\s+File:\s+(.+)$/gmi)) {
        const role = m[1].toLowerCase() === 'add' ? 'produced' : m[1].toLowerCase() === 'delete' ? 'deleted' : 'edited';
        const p = m[2].trim();
        out.set(p, role);
        out.set(p.replace(/\\/g, '/').toLowerCase(), role);
      }
      continue;
    }
    if (Array.isArray(v)) {
      for (const x of v) stack.push({ v: x, depth: depth + 1 });
      continue;
    }
    if (typeof v !== 'object') continue;
    for (const x of Object.values(v)) {
      if (typeof x === 'string' || (x && typeof x === 'object')) stack.push({ v: x, depth: depth + 1 });
    }
  }
  return out;
}

function roleForTool(toolName, rawPath, patchRoles, existed, workspace) {
  if (READ_TOOLS.has(toolName)) return 'used';
  if (CREATE_TOOLS.has(toolName)) return 'produced';
  if (EDIT_TOOLS.has(toolName)) return 'edited';
  if (DELETE_TOOLS.has(toolName)) return 'deleted';
  if (MOVE_TOOLS.has(toolName)) return 'moved';
  if (/patch/i.test(toolName)) {
    let role = patchRoles.get(rawPath) || patchRoles.get(String(rawPath).replace(/\\/g, '/').toLowerCase());
    if (!role) {
      try {
        const abs = path.isAbsolute(rawPath) ? rawPath : path.resolve(workspace, rawPath);
        const slashAbs = abs.replace(/\\/g, '/');
        for (const [p, r] of patchRoles) if (p.endsWith(slashAbs) || abs.endsWith(p)) { role = r; break; }
      } catch { /* fall through */ }
    }
    if (role) return role;
    return existed ? 'edited' : 'produced';
  }
  if (/write|create/i.test(toolName)) return 'produced';
  if (/edit/i.test(toolName)) return 'edited';
  if (/read|view/i.test(toolName)) return 'used';
  return existed ? 'edited' : 'used';
}

/**
 * Observe one successful tool call (same trigger as notes.json) and update the
 * workspace map. Web URLs are intentionally ignored here.
 */
export function observeWorkspaceTool(workspace, observation = {}) {
  try {
    const toolName = String(observation.toolName || '');
    if (!workspace || observation.isError || !toolName) return [];
    if (toolName === 'brain_route_note' || toolName === 'memory_tree' || toolName === 'brain_route_fold' || toolName === 'workspace_map') return [];
    const isFileTool = READ_TOOLS.has(toolName) || CREATE_TOOLS.has(toolName) || EDIT_TOOLS.has(toolName)
      || DELETE_TOOLS.has(toolName) || MOVE_TOOLS.has(toolName) || /patch/i.test(toolName) || FILE_TOOL_RE.test(toolName);
    if (!isFileTool) return [];
    const now = Number(observation.now) || Date.now();
    const card = observation.sid ? loadCard(workspace, observation.sid) : null;
    const region = observation.region || card?.currentRegion || null;
    const subtopic = observation.subtopic || card?.currentSubtopic || null;
    const patchRoles = collectPatchRoleMap(observation.args);
    const map = loadWorkspaceMap(workspace);
    const touched = [];
    for (const rawPath of collectFilePaths(observation.args)) {
      if (!rawPath || /^https?:\/\//i.test(rawPath)) continue;
      const abs = path.isAbsolute(rawPath) ? rawPath : path.resolve(workspace, rawPath);
      const rel = toWorkspaceRel(workspace, abs);
      if (!rel) continue;
      const existed = !!map.files[rel];
      const role = roleForTool(toolName, rawPath, patchRoles, existed, workspace);
      const entry = recordWorkspaceFile(workspace, {
        path: abs, role, at: now, sid: observation.sid || null, region, subtopic,
        tool: toolName, syncMarkdown: false,
      });
      if (entry) touched.push(entry);
    }
    if (touched.length) syncWorkspaceMapMarkdown(workspace);
    return touched;
  } catch { return []; }
}

/** Fold an explicit brain_route_note save into the map (role: mentioned). */
export function recordWorkspaceNote(workspace, note, { sid = null, region = null, subtopic = null, now = Date.now() } = {}) {
  try {
    if (!note || note.kind !== 'file' || !note.path) return null;
    return recordWorkspaceFile(workspace, {
      path: note.path, role: 'mentioned', at: now, sid: sid || note.lastSid || null,
      region, subtopic, tool: 'brain_route_note',
      summary: note.summary || undefined, tags: note.tags, noteId: note.id,
      syncMarkdown: false,
    });
  } catch { return null; }
}

/**
 * Import current notes.json file entries into the map once. Useful after
 * upgrading; auto observations never overwrite existing explicit summaries.
 */
export function seedWorkspaceMapFromNotes(workspace, { now = Date.now() } = {}) {
  let count = 0;
  for (const note of loadNotes(workspace)) {
    if (!note || note.kind !== 'file' || !note.path) continue;
    const role = roleForTool(String(note.lastTool || 'read'), note.path, new Map(), false, workspace);
    const entry = recordWorkspaceFile(workspace, {
      path: note.path, role: ROLES.includes(role) ? role : 'used', at: Number(note.lastSeenAt) || now,
      sid: note.lastSid, region: note.region, tool: note.lastTool,
      summary: note.summary || undefined, tags: note.tags, noteId: note.id, syncMarkdown: false,
    });
    if (entry) count += 1;
  }
  if (count) syncWorkspaceMapMarkdown(workspace, loadWorkspaceMap(workspace));
  return count;
}

// ---------------------------------------------------------------------------
// Recall / aggregation
// ---------------------------------------------------------------------------

/** Mark files as recalled by a memory surface (brief, tree, hot, tool). */
export function markFilesRecalled(workspace, paths = [], { kind = 'brief', at = Date.now() } = {}) {
  try {
    if (!workspace || !Array.isArray(paths) || !paths.length) return 0;
    const map = loadWorkspaceMap(workspace);
    let changed = 0;
    for (const p of paths) {
      const rel = toWorkspaceRel(workspace, p);
      if (!rel) continue;
      const e = map.files[rel];
      if (!e) continue;
      e.recall.count = (Number(e.recall.count) || 0) + 1;
      e.recall.lastAt = at;
      e.recall.lastKind = kind;
      e.recall.kinds[kind] = (Number(e.recall.kinds[kind]) || 0) + 1;
      ensureLegacyActivity(e);
      addActivity(e, at, 1);
      changed += 1;
    }
    if (changed) {
      map.updatedAt = at;
      saveWorkspaceMap(workspace, map);
      syncWorkspaceMapMarkdown(workspace, map);
    }
    return changed;
  } catch { return 0; }
}

function latestRoleForRegion(entry, region) {
  if (region && entry.regions?.[region]?.lastRole) return entry.regions[region].lastRole;
  return entry.lastRole || 'used';
}

/** Compact public record used by tools and the memory brief. */
export function publicFileRecord(entry, region = null, { now = Date.now(), halfLifeDays = DEFAULT_HALF_LIFE_DAYS } = {}) {
  return {
    path: entry.path,
    name: entry.name,
    role: latestRoleForRegion(entry, region),
    size: entry.size,
    mtime: entry.mtime,
    exists: entry.exists,
    lastSeen: entry.lastSeen,
    summary: entry.summary || '',
    topics: (entry.topics || []).map((t) => ({ id: t.id, title: t.title, candidate: true })),
    recall: entry.recall?.count || 0,
    sessions: Array.isArray(entry.sessions) ? entry.sessions.length : 0,
    weight: fileWeight(entry, { now, halfLifeDays }),
  };
}

/** Files linked to one BR region, highest weight first (then most recent). */
export function filesForRegion(workspace, region, { limit = 4, now = Date.now(), halfLifeDays = DEFAULT_HALF_LIFE_DAYS } = {}) {
  try {
    if (!workspace || !region) return [];
    const map = loadWorkspaceMap(workspace);
    const rows = [];
    for (const entry of Object.values(map.files)) {
      const agg = entry.regions?.[region];
      if (!agg) continue;
      rows.push({
        entry, agg,
        weight: fileWeight(entry, { now, halfLifeDays }),
      });
    }
    rows.sort((a, b) => b.weight - a.weight || (Number(b.entry.lastSeen) || 0) - (Number(a.entry.lastSeen) || 0));
    return rows.slice(0, Math.max(1, Number(limit) || 4))
      .map(({ entry, weight }) => ({ ...publicFileRecord(entry, region, { now, halfLifeDays }), weight }));
  } catch { return []; }
}

function entryRole(entry, region = null) {
  return ROLE_LABEL[latestRoleForRegion(entry, region)] || '使用';
}

/** Files whose keyword topic candidates include the requested topic id/title. */
export function filesForTopic(workspace, topic, { limit = 12, now = Date.now(), halfLifeDays = DEFAULT_HALF_LIFE_DAYS } = {}) {
  try {
    const q = cleanText(topic).toLowerCase();
    if (!workspace || !q) return [];
    const map = loadWorkspaceMap(workspace);
    const rows = [];
    for (const entry of Object.values(map.files)) {
      const hit = (entry.topics || []).find((t) => t.id.toLowerCase() === q || t.id.toLowerCase().endsWith('/' + q) || cleanText(t.title).toLowerCase() === q);
      if (hit) rows.push({ entry, hit, weight: fileWeight(entry, { now, halfLifeDays }) });
    }
    rows.sort((a, b) => b.weight - a.weight || (Number(b.entry.lastSeen) || 0) - (Number(a.entry.lastSeen) || 0));
    return rows.slice(0, Math.max(1, Number(limit) || 12)).map(({ entry, hit }) => ({
      ...publicFileRecord(entry, entry.lastRegion, { now, halfLifeDays }), topic: hit.id,
    }));
  } catch { return []; }
}

/** Keyword search over paths, names, summaries and tags. */
export function searchWorkspaceFiles(workspace, query, { limit = 8, now = Date.now(), halfLifeDays = DEFAULT_HALF_LIFE_DAYS } = {}) {
  try {
    const map = loadWorkspaceMap(workspace);
    const q = cleanText(query).toLowerCase();
    const qTokens = new Set([...tokenize(q)].filter((t) => t.length >= 2));
    const rows = [];
    for (const entry of Object.values(map.files)) {
      const hay = cleanText([entry.path, entry.name, entry.summary, ...(entry.tags || []), ...(entry.topics || []).map((t) => t.id + ' ' + t.title)].join(' ')).toLowerCase();
      let score = 0;
      if (q && hay.includes(q)) score += 2;
      if (q && entry.path.toLowerCase().includes(q)) score += 1;
      for (const t of qTokens) if (hay.includes(t)) score += 1;
      if (!q) score = 0.1;
      if (score <= 0) continue;
      score += fileWeight(entry, { now, halfLifeDays }) * 0.1;
      rows.push({ entry, score });
    }
    rows.sort((a, b) => b.score - a.score || (Number(b.entry.lastSeen) || 0) - (Number(a.entry.lastSeen) || 0));
    return rows.slice(0, Math.max(1, Number(limit) || 8)).map(({ entry }) => publicFileRecord(entry, entry.lastRegion, { now, halfLifeDays }));
  } catch { return []; }
}

/** Hot regions + their files, using the same usage ledger as the memory brief. */
export function hotRegionFiles(workspace, { now = Date.now(), limitPerRegion = 4, limitRegions = 3, mark = false, halfLifeDays = DEFAULT_HALF_LIFE_DAYS } = {}) {
  try {
    const hot = hotRegions(workspace, { now });
    const out = hot.slice(0, Math.max(1, limitRegions)).map((h) => ({
      id: h.id, title: REGION_TITLES[h.id] || h.id, score: h.score,
      files: filesForRegion(workspace, h.id, { limit: limitPerRegion, now, halfLifeDays }),
    }));
    if (mark) {
      const paths = [...new Set(out.flatMap((r) => r.files.map((f) => f.path)))];
      markFilesRecalled(workspace, paths, { kind: 'hot', at: now });
    }
    return out;
  } catch { return []; }
}

/** Overall map stats. */
export function workspaceMapStats(workspace) {
  const map = loadWorkspaceMap(workspace);
  const files = Object.values(map.files);
  const byRegion = {};
  for (const region of REGION_ORDER) byRegion[region] = 0;
  let recalled = 0;
  for (const e of files) {
    for (const region of Object.keys(e.regions || {})) byRegion[region] = (byRegion[region] || 0) + 1;
    if (e.recall?.count > 0) recalled += 1;
  }
  return {
    totalFiles: files.length, recalledFiles: recalled, updatedAt: map.updatedAt || 0,
    byRegion, store: MAP_REL.split(path.sep).join('/'), markdown: MAP_MD_REL,
  };
}

// ---------------------------------------------------------------------------
// Memory-tree linkage: export session short ids -> files (real session ids)
// ---------------------------------------------------------------------------

function extractShortId(file) {
  const m = /_([0-9a-f]{8})\.md$/i.exec(String(file || ''));
  return m ? m[1].toLowerCase() : '';
}

function collectNodeShorts(tree, node, out, seen, cap = 120) {
  if (!node || out.size >= cap) return;
  if (seen.has(node.id)) return;
  seen.add(node.id);
  if (node.source?.file) {
    const s = extractShortId(node.source.file);
    if (s) out.add(s);
  }
  if (node.level === 'chunk' && Array.isArray(node.raw)) {
    for (const raw of node.raw) {
      const s = extractShortId(raw?.file);
      if (s) out.add(s);
      if (out.size >= cap) return;
    }
  }
  if (Array.isArray(node.children)) {
    for (const childId of node.children) collectNodeShorts(tree, tree.nodes?.[childId], out, seen, cap);
  }
}

function filesForSessionShorts(map, shorts, { limit = 4, now = Date.now() } = {}) {
  if (!shorts.size) return [];
  const rows = [];
  for (const entry of Object.values(map.files)) {
    let best = null;
    for (const s of entry.sessions || []) {
      if (!s.sid) continue;
      const sid = shortSid(s.sid);
      if (!sid || !shorts.has(sid)) continue;
      if (!best || (Number(s.at) || 0) > (Number(best.at) || 0)) best = s;
    }
    if (!best) continue;
    rows.push({
      entry, role: best.role || entry.lastRole, at: Number(best.at) || Number(entry.lastSeen) || 0,
      score: (Number(best.at) || 0) + Math.pow(0.5, Math.max(0, now - (Number(best.at) || 0)) / (30 * DAY)) * DAY,
    });
  }
  rows.sort((a, b) => b.score - a.score || (Number(b.entry.lastSeen) || 0) - (Number(a.entry.lastSeen) || 0));
  return rows.slice(0, Math.max(1, Number(limit) || 4)).map(({ entry, role }) => ({
    path: entry.path, name: entry.name, role, size: entry.size, mtime: entry.mtime,
    region: entry.lastRegion, summary: entry.summary || '',
  }));
}

/**
 * Attach files to memory_tree results using real session ids from chunk
 * sources. Returns the same result object (mutated additively) and marks the
 * attached files as recalled by the tree. Fail-open when the map is empty.
 */
export function enrichMemoryTreeResult(workspace, tree, result, { now = Date.now(), limit = 4 } = {}) {
  try {
    if (!workspace || !tree || !result) return result;
    const map = loadWorkspaceMap(workspace);
    if (!Object.keys(map.files).length) return result;
    const marked = [];
    const decorate = (card) => {
      if (!card || !card.id) return;
      const node = tree.nodes?.[card.id];
      if (!node) return;
      const shorts = new Set();
      collectNodeShorts(tree, node, shorts, new Set());
      const files = filesForSessionShorts(map, shorts, { limit, now });
      if (files.length) {
        card.files = files;
        for (const f of files) marked.push(f.path);
      }
    };
    if (Array.isArray(result.regions)) result.regions.forEach(decorate);
    if (Array.isArray(result.hits)) result.hits.forEach(decorate);
    if (Array.isArray(result.children)) result.children.forEach(decorate);
    if (result.id) decorate(result);
    if (marked.length) markFilesRecalled(workspace, [...new Set(marked)], { kind: 'tree', at: now });
    return result;
  } catch { return result; }
}

// ---------------------------------------------------------------------------
// Human-readable view (0_工作区地图.md managed block)
// ---------------------------------------------------------------------------

function mdLine(entry, region, now = Date.now()) {
  const agg = region ? entry.regions?.[region] : null;
  const role = ROLE_LABEL[latestRoleForRegion(entry, region)] || '使用';
  const bits = [role, `权重 ${fileWeight(entry, { now }).toFixed(2)}`, bytesText(entry.size), dateText(entry.mtime), entry.exists ? null : '已不在原地'];
  if (agg?.lastRole) bits[0] = ROLE_LABEL[agg.lastRole] || bits[0];
  if (entry.lastSubtopic) bits.push(`子区 ${entry.lastSubtopic}`);
  if (entry.topics?.length) bits.push(`主题(候选) ${entry.topics.map((t) => t.id).join('、')}`);
  if (entry.recall?.count) bits.push(`召回 ${entry.recall.count}`);
  if (entry.summary) bits.push(clip(entry.summary, 80));
  return `- \`${entry.path}\` — ${bits.filter(Boolean).join(' · ')}`;
}

/** Render the generated markdown block (markers included). */
export function renderWorkspaceMapMarkdown(workspace, map = loadWorkspaceMap(workspace)) {
  const now = Date.now();
  const files = Object.values(map.files).sort((a, b) => (Number(b.lastSeen) || 0) - (Number(a.lastSeen) || 0));
  const out = [
    MAP_START,
    '> 这一节由 BR 自动维护（工作区地图）。文件工具成功调用、`brain_route_note` 以及记忆召回会更新这里；完整字段在 `.brain-route/memory/workspace-map.json`。标记外的手写内容不会被改写。',
    '',
  ];
  if (!files.length) {
    out.push('（还没有自动记录。文件工具或 `brain_route_note save` 成功后会出现在这里。）');
  } else {
    const regionsSeen = [...new Set(files.flatMap((e) => Object.keys(e.regions || {})))];
    const ordered = [...REGION_ORDER.filter((r) => regionsSeen.includes(r)), ...regionsSeen.filter((r) => !REGION_ORDER.includes(r))];
    let shown = 0;
    for (const region of ordered) {
      const rows = files.filter((e) => e.regions?.[region])
        .map((entry) => ({ entry, weight: fileWeight(entry, { now }) }))
        .sort((a, b) => b.weight - a.weight
          || (Number(b.entry.lastSeen) || 0) - (Number(a.entry.lastSeen) || 0));
      if (!rows.length) continue;
      out.push(`### ${REGION_TITLES[region] || region} \`${region}\` · ${rows.length} 个文件`, '');
      for (const row of rows) {
        if (shown >= MAX_MD_ROWS) break;
        out.push(mdLine(row.entry, region, now));
        shown += 1;
      }
      out.push('');
    }
    const topicRows = new Map();
    for (const entry of files) {
      for (const t of entry.topics || []) {
        if (!topicRows.has(t.id)) topicRows.set(t.id, { title: t.title, files: [] });
        topicRows.get(t.id).files.push(entry);
      }
    }
    if (topicRows.size) {
      out.push('### 记忆树主题（关键词候选；真实关联在 memory_tree 返回时按会话号核对）', '');
      for (const [id, row] of [...topicRows.entries()].sort((a, b) => b[1].files.length - a[1].files.length).slice(0, 40)) {
        out.push(`- **${id}**（${row.title}）：${row.files.slice(0, 12).map((e) => `\`${e.path}\``).join('、')}${row.files.length > 12 ? ` 等 ${row.files.length} 个` : ''}`);
      }
      out.push('');
    }
    if (files.length > MAX_MD_ROWS) out.push(`（只列最近看到的 ${MAX_MD_ROWS} 个；共 ${files.length} 个，完整名单在 workspace-map.json。）`, '');
  }
  out.push(MAP_END);
  return out.join('\n');
}

/**
 * Replace the managed block in 0_工作区地图.md (or create the file / append
 * the block when it is missing). Hand-written sections are preserved.
 */
export function syncWorkspaceMapMarkdown(workspace, map = loadWorkspaceMap(workspace)) {
  try {
    const file = path.join(workspace, MAP_MD_REL);
    const block = renderWorkspaceMapMarkdown(workspace, map);
    let text = '';
    try { text = fs.readFileSync(file, 'utf8'); } catch { /* new file */ }
    if (!text.trim()) {
      text = `# 0 · 工作区地图\n\n> 由 BR 工作区地图自动创建的视图。手写说明可以加在标记块之外。\n\n## 文件台账（BR 自动维护）\n\n${block}\n`;
    } else if (text.includes(MAP_START) && text.includes(MAP_END) && text.indexOf(MAP_START) < text.indexOf(MAP_END)) {
      const start = text.indexOf(MAP_START);
      const end = text.indexOf(MAP_END) + MAP_END.length;
      text = text.slice(0, start) + block + text.slice(end);
    } else {
      const appendix = text.search(/^##\s*附录/m);
      const addition = `\n\n## 文件台账（BR 自动维护）\n\n${block}\n`;
      text = appendix >= 0 ? text.slice(0, appendix) + addition.trimStart() + '\n\n' + text.slice(appendix) : `${text.trimEnd()}${addition}`;
    }
    fs.writeFileSync(file, text, 'utf8');
    return true;
  } catch { return false; }
}

export { ROLE_LABEL, REGION_TITLES, bytesText, dateText };

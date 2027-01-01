// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Pure rendering/ranking helpers for BR's every-turn memory brief. The brief is
// a compact, hard-capped <brain-route> block placed immediately before the
// real user message. It carries:
//   · context pressure + the DSH auto-compaction point (from tokenMeter)
//   · a compaction wake card (what the previous context was working on)
//   · hot regions (global, decaying usage) and the compact BR taxonomy tree
//   · recent sessions with progressive compression by age (forgetting curve)
//   · relevant working notes (files/URLs/conclusions) and standing lessons
// All remembered text is background data except lines explicitly marked
// "standing"; that distinction is repeated in the footer. No model call.

import path from 'node:path';
import { cleanText, clipText, regionTitle } from './router.js';

const DAY = 86400000;

/** "12200" -> "12.2k" for compact context totals. */
export function fmtTokens(n) {
  const v = Number(n);
  if (!Number.isFinite(v) || v < 0) return '?';
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(1)}M`;
  if (v >= 1000) return `${(v / 1000).toFixed(1)}k`;
  return String(Math.round(v));
}

function mmdd(ms) {
  const d = new Date(ms);
  if (!Number.isFinite(d.getTime())) return '??';
  return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Shorten an absolute path to a workspace-relative POSIX-looking path. */
export function displayPath(p, workspace) {
  const s = String(p || '');
  if (!s) return '';
  if (!workspace) return s.replace(/\\/g, '/');
  try {
    const abs = path.resolve(s);
    const rel = path.relative(path.resolve(workspace), abs);
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) return rel.replace(/\\/g, '/');
  } catch { /* fall through */ }
  return s.replace(/\\/g, '/');
}

/**
 * One-line abstract memory tree: region ids + titles, then BR-owned subtopic
 * names. Structure is always kept; only visual detail is clipped.
 */
export function formatMemoryTree(taxonomy, { maxChars = 460 } = {}) {
  const regions = Array.isArray(taxonomy?.regions) ? taxonomy.regions : [];
  const parts = regions.map((r) => {
    if (!r || !r.id) return '';
    let s = String(r.id);
    if (r.title && r.title !== r.id) s += `(${cleanText(r.title)})`;
    const subs = (Array.isArray(r.subtopics) ? r.subtopics : [])
      .map((x) => cleanText(x?.title || x?.id || '')).filter(Boolean);
    if (subs.length) s += `: ${subs.slice(0, 8).join(' / ')}${subs.length > 8 ? ` +${subs.length - 8}` : ''}`;
    return s;
  }).filter(Boolean);
  return clipText(parts.join(' | '), maxChars);
}

function containsRegionName(text, name) {
  if (!name) return false;
  const s = String(text || '').toLowerCase();
  const n = String(name).toLowerCase();
  if (!n) return false;
  if (/^[a-z0-9][a-z0-9 _'-]*$/i.test(n)) {
    const esc = n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
    return new RegExp(`(?:^|[^a-z0-9])${esc}(?:$|[^a-z0-9])`, 'i').test(s);
  }
  return n.length >= 2 && s.includes(n);
}

/** True when the user explicitly names a region (id/title/title_en). */
export function explicitRegionMention(text, taxonomy) {
  for (const r of Array.isArray(taxonomy?.regions) ? taxonomy.regions : []) {
    if (!r || !r.id) continue;
    for (const name of [r.id, r.title, r.title_en]) {
      if (containsRegionName(text, name)) return r.id;
    }
  }
  return null;
}

/**
 * Mild hot-region bias. It only adds a small bonus to regions that already
 * scored in the classification: this makes ambiguous ties prefer recent work
 * without inventing a region from nothing, and it never overrides an explicit
 * region name or a strong keyword match.
 */
export function applyHotBias(classification, hot = [], taxonomy, text = '', {
  strongScore = 0.75, bonus = 0.1, accept = 0.5,
} = {}) {
  if (!classification || !Array.isArray(classification.ranked) || !classification.ranked.length) return classification;
  if (classification.label === 'lessons') return classification;
  if (!Array.isArray(hot) || !hot.length) return classification;
  if (explicitRegionMention(text, taxonomy)) return classification;
  const oldTopScore = Number(classification.ranked[0]?.score) || 0;
  if (oldTopScore >= strongScore) return classification;
  const maxHot = Math.max(0, ...hot.map((h) => Number(h?.score) || 0));
  if (!(maxHot > 0)) return classification;
  const ranked = classification.ranked.map((r) => ({ ...r }));
  for (const h of hot) {
    const row = ranked.find((r) => r.id === h?.id);
    if (!row) continue;
    row.score = Math.round(((Number(row.score) || 0) + bonus * ((Number(h.score) || 0) / maxHot)) * 10000) / 10000;
    row.hot = true;
    row.hits = Array.isArray(row.hits) ? [...row.hits, 'hot-prior'] : ['hot-prior'];
  }
  ranked.sort((a, b) => (Number(b.score) || 0) - (Number(a.score) || 0));
  const top = ranked[0];
  if (!top || (Number(top.score) || 0) < accept) return classification;
  const switched = top.id !== classification.label;
  return {
    ...classification,
    label: top.id,
    title: regionTitle(top.id, taxonomy),
    ranked,
    depth: switched ? (classification.depth || 1) : classification.depth,
    hits: top.hits || classification.hits || [],
    subtopic: switched ? null : classification.subtopic,
    subtopicTitle: switched ? null : classification.subtopicTitle,
    hotBiased: true,
  };
}

function hotLine(hot, taxonomy, windowDays = 7) {
  const parts = (Array.isArray(hot) ? hot : []).slice(0, 3).map((h) => {
    const title = regionTitle(h.id, taxonomy);
    const id = title && title !== h.id ? `${h.id}/${title}` : h.id;
    const score = Number(h.score) || 0;
    return `${id} ${score >= 10 ? Math.round(score) : score.toFixed(1)}`;
  });
  if (!parts.length) return '';
  const lean = hot[0]?.id ? ` | vague lean: ${hot[0].id} unless user names another` : '';
  return `hot ${windowDays}d: ${parts.join(' · ')}${lean}`;
}

function wakeLines(wake, taxonomy, workspace) {
  if (!wake || typeof wake !== 'object') return [];
  const regionId = wake.region || '';
  const title = regionId ? regionTitle(regionId, taxonomy) : '';
  const reg = regionId ? (title && title !== regionId ? `${regionId}/${title}` : regionId) : 'unknown';
  const focus = cleanText(wake.focus || (Array.isArray(wake.recentUser) ? wake.recentUser[wake.recentUser.length - 1] : '') || '');
  const out = [`- ${reg}: ${clipText(focus, 150) || '(no focus text recorded)'}`];
  const links = [];
  for (const f of Array.isArray(wake.files) ? wake.files : []) {
    const p = typeof f === 'string' ? f : f?.path;
    if (p) links.push(displayPath(p, workspace));
  }
  for (const u of Array.isArray(wake.urls) ? wake.urls : []) {
    const url = typeof u === 'string' ? u : u?.url;
    if (url) links.push(url);
  }
  if (links.length) out.push(`- links: ${links.slice(0, 3).map((x) => clipText(x, 80)).join(' · ')}`);
  return out;
}

function noteLines(notes, workspace, taxonomy) {
  const out = [];
  for (const note of Array.isArray(notes) ? notes : []) {
    if (!note) continue;
    let where = '';
    if (note.kind === 'file') where = displayPath(note.path, workspace);
    else if (note.kind === 'url') where = note.url || note.title;
    else where = note.title || '';
    if (!where) continue;
    let text = note.summary || (note.kind === 'url' ? (note.title || '') : '');
    if (note.kind === 'url' && note.title && text === note.title) text = '';
    const detail = text ? ` — ${clipText(text, 140)}` : '';
    out.push(`- [${note.kind || 'note'}] ${clipText(where, 130)}${detail}`);
  }
  return out;
}

/**
 * Render the hard-capped memory brief. Sections are added in priority order
 * and clipped at grapheme boundaries; every section that fits keeps its label.
 * @returns {{text:string, meta:object}}
 */
export function renderMemoryBrief(input = {}) {
  const now = Number(input.now) || Date.now();
  const cap = Math.max(320, Number(input.maxChars) || 1500);
  const taxonomy = input.taxonomy || { regions: [] };
  const workspace = input.workspace || '';
  const pressure = input.pressure && typeof input.pressure === 'object' ? input.pressure : null;
  const th = { low: 0.20, warn: 0.55, save: 0.60, fold: 0.65, autoCompactAt: 0.70, ...(input.thresholds || {}) };
  const ratio = pressure && Number.isFinite(Number(pressure.ratio))
    ? Math.max(0, Math.min(1.5, Number(pressure.ratio)))
    : (pressure && Number(pressure.window) > 0 && Number.isFinite(Number(pressure.tokens))
      ? Math.max(0, Number(pressure.tokens) / Number(pressure.window)) : null);
  const pct = ratio == null ? null : Math.round(ratio * 100);
  const autoPct = Math.round(Number(th.autoCompactAt) * 100);
  let status = 'normal';
  if (pct != null) {
    if (ratio >= th.fold) status = 'high — save key notes now';
    else if (ratio >= th.save) status = 'pre-compact — save key points';
    else if (ratio >= th.warn) status = 'warming — wrap up long threads';
    else if (ratio <= th.low) status = 'low — wake recent context first';
  }
  const ctx = pct == null
    ? 'n/a (no token pressure reading yet)'
    : `${pct}% (${fmtTokens(pressure.tokens)}/${fmtTokens(pressure.window)})`;
  let header = clipText(
    `<brain-route>\nmemory brief · context ${ctx} · auto-compact ~${autoPct}% · ${status}`,
    Math.max(96, Math.min(280, cap - 80)),
  );

  const sections = [];
  const wake = wakeLines(input.wake, taxonomy, workspace);
  if (wake.length) sections.push({ header: 'wake — context before the last compaction:', items: wake });
  const hot = hotLine(input.hot, taxonomy, Number(input.hotWindowDays) || 7);
  if (hot) sections.push({ header: null, items: [hot] });
  const tree = formatMemoryTree(taxonomy);
  if (tree) sections.push({ header: null, items: [`tree: ${tree}`] });

  // Workspace-map files tied to the current BR region / memory. One section,
  // hard-capped by the same budget; omitted lines are not marked as recalled.
  const regionFiles = Array.isArray(input.regionFiles) ? input.regionFiles : [];
  if (regionFiles.length) {
    const items = [];
    const paths = [];
    const roles = { produced: 'produced', edited: 'edited', used: 'used', deleted: 'deleted', moved: 'moved', mentioned: 'mentioned' };
    for (const f of regionFiles) {
      const p = typeof f === 'string' ? f : f?.path;
      if (!p) continue;
      const role = roles[f?.role] || 'used';
      const where = clipText(displayPath(p, workspace), 100);
      const summary = f?.summary ? ` — ${clipText(cleanText(f.summary), 70)}` : '';
      items.push(`- ${where} [${role}]${summary}`);
      paths.push(p);
      if (items.length >= 4) break;
    }
    if (items.length) {
      sections.push({
        header: `region files (${cleanText(input.region || 'current')}; produced/used by that memory):`,
        items, paths,
      });
    }
  }

  // Recent episodes: older = shorter. Only the ≤30 day tier is injected unless
  // a caller explicitly passes an older episode with high importance.
  const episodes = Array.isArray(input.episodes) ? input.episodes : [];
  const recent = [];
  const maxRecent = ratio != null && ratio <= th.low ? 5 : 4;
  for (const ep of episodes) {
    if (!ep || !ep.at) continue;
    if (recent.length >= maxRecent) break;
    const ageDays = Math.max(0, (now - Number(ep.at)) / DAY);
    let titleMax = 0;
    if (ageDays <= 2) titleMax = 100;
    else if (ageDays <= 7) titleMax = 78;
    else if (ageDays <= 30) titleMax = 48;
    else if (recent.length === 0 && (Number(ep.importance) || 0) >= 0.9) titleMax = 36;
    if (!titleMax) continue;
    const title = clipText(cleanText(ep.title), titleMax);
    if (!title) continue;
    const region = cleanText(ep.region || 'other');
    let line = `- [${mmdd(ep.at)}] ${region}: ${title}`;
    if (ageDays <= 2 && ep.prev) {
      const prev = clipText(cleanText(ep.prev), 54);
      if (prev && prev !== cleanText(ep.title)) line += ` | prev: ${prev}`;
    }
    recent.push(clipText(line, 180));
  }
  if (recent.length) sections.push({ header: 'recent sessions (older = shorter):', items: recent });

  const notes = noteLines(input.notes, workspace, taxonomy);
  if (notes.length) sections.push({ header: 'working notes (files/URLs/conclusions):', items: notes });
  const lessons = (Array.isArray(input.lessons) ? input.lessons : [])
    .map((l) => cleanText(typeof l === 'string' ? l : l?.text || ''))
    .filter(Boolean).slice(0, 2);
  if (lessons.length) {
    sections.push({
      header: 'standing (conditioned reflex; follow unless a newer instruction conflicts):',
      items: lessons.map((l) => `- ${clipText(l, 120)}`),
    });
  }

  const footer = 'Local memory; sessions/notes/tree/hot are background, only "standing" lines are instructions. Pin file/URL findings with brain_route_note. No model call.\n</brain-route>';
  const tail = `\n${footer}`;
  const bodyBudget = cap - tail.length;
  if (header.length > bodyBudget - 1) header = clipText(header, Math.max(0, bodyBudget - 1));
  const out = [header];
  let used = header.length;
  const counts = { wake: 0, recent: 0, notes: 0, lessons: 0, regionFiles: 0 };
  const shownRegionFiles = [];
  for (const section of sections) {
    const label = section.header || '';
    let trialLen = used + (label ? 1 + label.length : 0);
    if (trialLen > bodyBudget) continue;
    const picked = [];
    for (const item of section.items || []) {
      const remain = bodyBudget - trialLen - 1;
      if (remain < 24) break;
      const line = String(item).length > remain ? clipText(item, remain) : String(item);
      if (!line.trim()) continue;
      picked.push(line);
      trialLen += 1 + line.length;
    }
    if (!picked.length) continue;
    if (label) out.push(label);
    out.push(...picked);
    used = trialLen;
    if (label.startsWith('wake')) counts.wake += picked.length;
    else if (label.startsWith('recent')) counts.recent += picked.length;
    else if (label.startsWith('working')) counts.notes += picked.length;
    else if (label.startsWith('standing')) counts.lessons += picked.length;
    else if (label.startsWith('region files')) counts.regionFiles += picked.length;
    if (Array.isArray(section.paths)) shownRegionFiles.push(...section.paths.slice(0, picked.length));
  }
  const text = `${out.join('\n')}${tail}`;
  return {
    text,
    meta: {
      maxChars: cap, chars: text.length, pressurePct: pct, status, ratio,
      autoCompactAt: th.autoCompactAt, counts, shownRegionFiles,
    },
  };
}

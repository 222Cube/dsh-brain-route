// Simple-task lane: for a session already marked single_task (see
// classify-sessions.mjs), deliver a small task summary + session pack name +
// keyword hits with a ±window of messages. Pure local: no model call.
// Entry point: buildSimpleLane(workspace, sid, query, { maxChars, reportFile }).
// Reads .brain-route/session-types.json and one 记忆/<session>.md export; returns
// null when the session is not single_task or its export is missing.

import fs from 'node:fs';
import path from 'node:path';
import { cleanText, tokenize } from './router.js';

const SESSION_TYPES_REL = path.join('.brain-route', 'session-types.json');

export const STOP_WORDS = new Set([
  '什么', '怎么', '为什', '这个', '那个', '一个', '我们', '你们', '他们', '就是', '还是', '可以', '不是', '然后', '如果', '没有',
  '现在', '之前', '已经', '因为', '所以', '但是', '而且', '还有', '只是', '那么', '这么', '这样', '怎样', '如何', '为什么', '能不能',
  '是否', '请问', '帮我', '一下', '一点', '有点', '真的', '可能', '应该', '需要', '我想', '我要', '觉得', '知道', '告诉', '看看',
  '说说', '有没有', '是不', '对不', '好吧', '不过', '其实', '一下', '一样', '那个', '这里', '那里', '现在', '时候', '东西', '事情',
  '以及', '或者', '于是', '然后', '还有', '并且', '其实', '你说', '我说', '应该', '可能', '能帮', '麻烦', '你帮', '帮我', '我该',
]);

/** Split one exported memory markdown file into display messages. */
export function parseSessionFile(raw) {
  const rawText = String(raw || '');
  const title = (rawText.match(/^# 会话\s+(.+)$/m) || [])[1] || '';
  const heading = /^\*\*(.+?)\*\*（([^）]+)）\s*$/gm;
  const matches = [...rawText.matchAll(heading)];
  const messages = [];
  for (let i = 0; i < matches.length; i += 1) {
    const m = matches[i];
    const end = i + 1 < matches.length ? matches[i + 1].index : rawText.length;
    let body = rawText.slice(m.index + m[0].length, end).trim().replace(/[\r\n]+---\s*$/, '').trim();
    if (!body) continue;
    body = cleanText(body);
    if (/^Time sampled while preparing\b/i.test(body)) continue;
    if (body.length < 2) continue;
    messages.push({ who: m[1], when: m[2].trim(), text: body });
  }
  return { title, messages };
}

/** Meaningful lookup terms from a user question (ASCII words + CJK bigrams). */
export function lookupTerms(query, max = 8) {
  const out = [];
  const seen = new Set();
  for (const t of tokenize(query)) {
    if (seen.has(t) || STOP_WORDS.has(t)) continue;
    if (t.length < 2) continue;
    seen.add(t);
    out.push(t);
  }
  // Long terms first; ties keep the order from the question.
  out.sort((a, b) => b.length - a.length);
  return out.slice(0, max);
}

/** Return top matching messages, each with a ±window of neighbour messages. */
export function findKeywordHits(messages, terms, { window = 1, maxHits = 3 } = {}) {
  const lowerTerms = terms.map((t) => String(t).toLowerCase()).filter(Boolean);
  if (!lowerTerms.length) return [];
  const scored = [];
  messages.forEach((m, i) => {
    const hay = m.text.toLowerCase();
    const matched = lowerTerms.filter((t) => hay.includes(t));
    if (!matched.length) return;
    scored.push({ i, score: matched.reduce((s, t) => s + Math.max(1, t.length), 0), matched });
  });
  scored.sort((a, b) => b.score - a.score || b.i - a.i);
  const picked = [];
  const usedIndexes = new Set();
  for (const hit of scored) {
    if (picked.length >= maxHits) break;
    if (usedIndexes.has(hit.i)) continue;
    const block = [];
    for (let j = Math.max(0, hit.i - window); j <= Math.min(messages.length - 1, hit.i + window); j += 1) {
      if (usedIndexes.has(j)) continue;
      usedIndexes.add(j);
      block.push({ ...messages[j], i: j, match: j === hit.i });
    }
    picked.push({ ...hit, context: block });
  }
  return picked;
}

/** Find the single_task report entry for a session id (tolerates prefixes/dates). */
export function loadSingleTaskMeta(workspace, sid, reportFile = path.join(workspace, SESSION_TYPES_REL)) {
  try {
    const report = JSON.parse(fs.readFileSync(reportFile, 'utf8'));
    const raw = String(sid || '').replace(/^session-/, '').replace(/\.md$/i, '').toLowerCase();
    const base = raw.split('-')[0];
    if (raw.length < 4) return null;
    const all = report.sessions || [];
    let found = all.filter((s) => s.type === 'single_task' && String(s.file || '').toLowerCase().includes(raw));
    if (!found.length && base.length >= 4) {
      found = all.filter((s) => s.type === 'single_task' && String(s.file || '').toLowerCase().includes(base));
    }
    found.sort((a, b) => String(b.file).localeCompare(String(a.file)));
    return found[0] || null;
  } catch { return null; }
}

/** Clean + hard-clip a snippet, adding an ellipsis when truncated. */
function clip(s, n) {
  const t = cleanText(s);
  return t.length > n ? `${t.slice(0, Math.max(0, n - 1))}…` : t;
}
/** Keep only HH:MM from an exported timestamp for compact snapshot lines. */
function shortWhen(w) {
  const m = String(w || '').match(/(\d{1,2}:\d{2})/);
  return m ? m[1] : String(w || '');
}

/**
 * Render the capped <brain-route> simple-task block (mode/simple-task). Returns
 * { text, hits } where `hits` is how many hit blocks actually fit under maxChars.
 */
export function renderSimpleLane(parsed, meta, query, terms, hits, maxChars = 900) {
  const cap = Math.max(160, Number(maxChars) || 900);
  const first = parsed.messages[0]?.text || '';
  const head = [
    '<brain-route>',
    'mode: simple-task | single_task session',
    `task: ${clip(first, 140)}`,
    `pack: 记忆/${meta.file} · ${parsed.messages.length} messages · conf ${Number(meta.confidence) || 0}`,
    `lookup: ${terms.length ? terms.slice(0, 6).join(', ') : 'no terms'}`,
  ].join('\n');
  const foot = '\nUse only if relevant; otherwise ignore this block. Local deterministic lookup, no model call.\n</brain-route>';
  let out = head;
  let used = 0;
  for (const hit of hits) {
    const lines = ['- nearby messages:'];
    for (const m of hit.context) {
      const mark = m.match ? '▶ ' : '  ';
      lines.push(`${mark}[${shortWhen(m.when)} ${m.who}] ${clip(m.text, m.match ? 150 : 95)}`);
    }
    const block = lines.join('\n');
    if (out.length + block.length + foot.length > cap) break;
    out += `\n${block}`;
    used += 1;
  }
  out += foot;
  return { text: out, hits: used };
}

/** Convenience for tests / CLI: load one single-task session and render its pack. */
export function buildSimpleLane(workspace, sid, query, { maxChars = 900, reportFile } = {}) {
  const meta = loadSingleTaskMeta(workspace, sid, reportFile);
  if (!meta) return null;
  let raw;
  try { raw = fs.readFileSync(path.join(workspace, '记忆', meta.file), 'utf8'); } catch { return null; }
  const parsed = parseSessionFile(raw);
  const terms = lookupTerms(query);
  const hits = findKeywordHits(parsed.messages, terms, { window: 1, maxHits: 3 });
  return { meta, parsed, terms, hits, ...renderSimpleLane(parsed, meta, query, terms, hits, maxChars) };
}

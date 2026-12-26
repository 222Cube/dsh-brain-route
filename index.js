// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE
// dsh-brain-route — Host plugin, v0.5.
// v0.4 + clarify-and-ask routing + alias/co-occurrence query expansion.

import fs from 'node:fs';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import {
  classify, cleanText, decideRegion, loadIndex, pickRelevant, composeInjection,
  snippetBudget, regionTitle, shouldGate,
  clarifyCandidates, parseChoice, renderClarify, loadWorkspaceTaxonomy,
} from './lib/router.js';
import { buildSimpleLane } from './lib/simple-lane.js';
import { loadLessons, rememberLesson, deepLessons } from './lib/lessons.js';
import { autoBootstrapTaxonomy } from './lib/auto-bootstrap.js';

export const name = 'brain-route';

const SESSION_STATE_LIMIT = 80;
const HANDLED_LIMIT = 60;
const SEEN_LIMIT = 600;
const states = new Map();

function safeSid(sid) {
  return String(sid || 'unknown').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120) || 'unknown';
}
function stateFile(workspace, sid) {
  return path.join(workspace, '.brain-route', 'sessions', safeSid(sid) + '.json');
}
function freshState() {
  return { currentRegion: null, pendingRegion: null, pendingCount: 0, seen: [], handled: [], pendingReinject: false, awaitChoice: null, simpleSeen: [], regionUse: {}, feedback: [] };
}
function normalizeState(raw) {
  const s = freshState();
  if (!raw || typeof raw !== 'object') return s;
  s.currentRegion = typeof raw.currentRegion === 'string' ? raw.currentRegion : null;
  s.pendingRegion = typeof raw.pendingRegion === 'string' ? raw.pendingRegion : null;
  s.pendingCount = Number.isFinite(Number(raw.pendingCount)) ? Number(raw.pendingCount) : 0;
  s.seen = Array.isArray(raw.seen) ? raw.seen.filter((x) => typeof x === 'string').slice(-SEEN_LIMIT) : [];
  s.handled = Array.isArray(raw.handled) ? raw.handled.filter((x) => typeof x === 'string').slice(-HANDLED_LIMIT) : [];
  s.pendingReinject = raw.pendingReinject === true;
  s.simpleSeen = Array.isArray(raw.simpleSeen) ? raw.simpleSeen.filter((x) => typeof x === 'string').slice(-100) : [];
  s.regionUse = raw.regionUse && typeof raw.regionUse === 'object' && !Array.isArray(raw.regionUse) ? raw.regionUse : {};
  s.feedback = Array.isArray(raw.feedback) ? raw.feedback.slice(-20) : [];
  if (raw.awaitChoice && Array.isArray(raw.awaitChoice.options)) {
    s.awaitChoice = { options: raw.awaitChoice.options.filter((o) => o && typeof o.id === 'string').slice(0, 2).map((o) => ({ id: o.id, title: String(o.title || o.id), score: Number(o.score) || 0 })) };
  }
  return s;
}
function stateFor(sid, workspace) {
  let s = states.get(sid);
  if (s) return s;
  try { s = normalizeState(JSON.parse(fs.readFileSync(stateFile(workspace, sid), 'utf8'))); } catch { s = freshState(); }
  states.set(sid, s);
  while (states.size > SESSION_STATE_LIMIT) states.delete(states.keys().next().value);
  return s;
}
function persistState(workspace, sid, s) {
  try {
    const file = stateFile(workspace, sid);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ version: 1, ...s }), 'utf8');
  } catch { /* state persistence is best-effort, never breaks a turn */ }
}

function blockText(content) {
  if (!Array.isArray(content)) return '';
  return content
    .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('\n');
}

/** Real user-authored messages in this decision, in order. */
function userRecords(messages) {
  const out = [];
  (messages || []).forEach((m, index) => {
    if (!m || m.role !== 'user') return;
    if (!m.source || m.source.kind !== 'user') return;
    const text = blockText(m.content).trim();
    if (text) out.push({ index, id: m.id || '', text });
  });
  return out;
}

function brainRouteMessage(text) {
  return {
    id: randomUUID(), role: 'user', content: [{ type: 'text', text }],
    source: { kind: 'brain-route', form: 'snapshot', sections: [{ name: 'brain-route', text }] },
  };
}

function warn(ctx, message) {
  try { ctx?.logger?.warn?.(`[brain-route] ${message}`); } catch { /* logging must never break the turn */ }
}
function trace(debug, ctx, record) {
  try { if (debug) ctx.logger?.info?.(`[brain-route] ${JSON.stringify(record)}`); } catch { /* ignore */ }
}

export function apply(ctx, config = {}) {
  const maxSnippets = Number.isFinite(Number(config.maxSnippets)) ? Math.max(1, Math.min(8, Number(config.maxSnippets))) : 4;
  const maxChars = Math.max(160, Number.isFinite(Number(config.maxChars)) ? Number(config.maxChars) : 900);

  // Successful compaction: old snapshots are off the surface. Clear seen and
  // arm a forced re-injection on the next real user message. Persist it.
  ctx.on('session/event', (session, event) => {
    try {
      if (!event || event.type !== 'compaction/end') return;
      if (event.data && event.data.error) return;
      const sid = session?.id;
      if (!sid) return;
      const workspace = session?.header?.cwd || process.cwd();
      const s = stateFor(sid, workspace);
      s.seen = [];
      s.handled = [];
      s.simpleSeen = [];
      s.pendingReinject = true;
      persistState(workspace, sid, s);
    } catch (error) {
      warn(ctx, `compaction handler: ${error?.message || error}`);
    }
  });

  ctx.on('agent/pre-step', async (payload, next) => {
    const decision = await next();
    if (decision.kind !== 'enter' || !Array.isArray(decision.messages) || payload.signal?.aborted) return decision;
    let workspace = null, sid = null, st = null;
    try {
      const agent = payload.agent;
      if (agent?.session?.header?.origin === 'subagent') return decision;

      const records = userRecords(decision.messages);
      if (!records.length) return decision;
      workspace = agent?.session?.header?.cwd || process.cwd();
      sid = agent?.session?.id || 'unknown';
      st = stateFor(sid, workspace);
      if (config.autoBootstrap !== false) {
        const boot = autoBootstrapTaxonomy(workspace);
        if (boot.changed) trace(Boolean(config.debug), ctx, { event: 'auto-bootstrap', regions: boot.regions });
      }
      const taxonomy = loadWorkspaceTaxonomy(workspace);
      const sig = records.map((r) => r.id || r.text).join('|');
      if (st.handled.includes(sig)) return decision;
      st.handled.push(sig);
      if (st.handled.length > HANDLED_LIMIT) st.handled.splice(0, st.handled.length - HANDLED_LIMIT);

      const text = records.map((r) => r.text).join('\n');
      let classification = classify(text, taxonomy);
      if (classification.label === 'lessons') rememberLesson(workspace, text);

      // A reply to a previous clarify question overrides the normal scoring.
      let choice = null;
      if (st.awaitChoice && Array.isArray(st.awaitChoice.options) && st.awaitChoice.options.length) {
        choice = parseChoice(text, st.awaitChoice.options, taxonomy);
        st.awaitChoice = null;
      }
      if (choice) {
        const predicted = classification.label !== 'other' ? classification.label : (classification.ranked?.[0]?.id || null);
        if (predicted && predicted !== choice.id) {
          st.feedback.push({ kind: 'choice', predicted, chosen: choice.id, text: text.slice(0, 80), at: Date.now() });
          if (st.feedback.length > 20) st.feedback.splice(0, st.feedback.length - 20);
        }
        const ctitle = choice.title || regionTitle(choice.id, taxonomy);
        classification = { ...classification, label: choice.id, title: ctitle, depth: 2, hits: ['user-choice'], ranked: [{ id: choice.id, title: ctitle, score: 1, coverage: 1, hits: ['user-choice'] }] };
      }
      // v0.6 simple-task lane: a session already marked single_task skips the
      // heavy region router; deliver task summary + session pack + lookup hits.
      if (!choice && classification.label !== 'lessons' && config.simpleLane !== false) {
        const simple = buildSimpleLane(workspace, sid, text, { maxChars });
        if (simple && simple.text) {
          if (!st.pendingReinject && shouldGate(text)) return decision;
          const shash = createHash('sha1').update(simple.text).digest('hex').slice(0, 16);
          if (!st.simpleSeen.includes(shash)) {
            st.simpleSeen.push(shash);
            if (st.simpleSeen.length > 100) st.simpleSeen.splice(0, st.simpleSeen.length - 100);
            st.pendingRegion = null;
            st.pendingCount = 0;
            st.pendingReinject = false;
            const smessages = [...decision.messages];
            smessages.splice(records[records.length - 1].index, 0, brainRouteMessage(simple.text));
            trace(Boolean(config.debug), ctx, { event: 'simple-lane', chars: simple.text.length, hits: simple.hits });
            return { ...decision, messages: smessages };
          }
        }
      }
      let route = decideRegion(classification, st, text);
      if (choice) {
        route = { region: choice.id, how: 'user-choice', pending: null };
      } else if (st.pendingReinject && !route.region && st.currentRegion) {
        route = { region: st.currentRegion, how: 'reinject', pending: null };
      }
      st.pendingRegion = route.pending ? route.pending.region : null;
      st.pendingCount = route.pending ? route.pending.count : 0;

      // Compaction re-injection bypasses the gate even for "继续".
      if (!choice && !(st.pendingReinject && route.region) && shouldGate(text)) {
        trace(Boolean(config.debug), ctx, { event: 'gate', top: classification.ranked[0]?.id || null });
        return decision;
      }
      if (!route.region) {
        if (route.how === 'pending-switch') {
          const options = clarifyCandidates(classification, st, taxonomy);
          if (options.length >= 2) {
            st.awaitChoice = { options, at: Date.now() };
            const clarifyText = renderClarify(options);
            const clarifyMessages = [...decision.messages];
            clarifyMessages.splice(records[records.length - 1].index, 0, brainRouteMessage(clarifyText));
            trace(Boolean(config.debug), ctx, { event: 'clarify', options: options.map((o) => o.id) });
            return { ...decision, messages: clarifyMessages };
          }
        }
        trace(Boolean(config.debug), ctx, { event: 'no-route', how: route.how, top: classification.ranked[0]?.id || null });
        return decision;
      }
      st.currentRegion = route.region;
      if (!st.regionUse || typeof st.regionUse !== 'object' || Array.isArray(st.regionUse)) st.regionUse = {};
      const use = st.regionUse[route.region] || { hits: 0, lastUsedAt: 0, chosen: 0 };
      use.hits = (Number(use.hits) || 0) + 1;
      use.lastUsedAt = Date.now();
      if (route.how === 'user-choice') use.chosen = (Number(use.chosen) || 0) + 1;
      st.regionUse[route.region] = use;

      const depth = classification.label === route.region ? classification.depth : 1;
      const chosen = {
        label: route.region, title: regionTitle(route.region, taxonomy), depth,
        hits: classification.label === route.region ? classification.hits : [],
      };

      const index = loadIndex(workspace);
      if (!index) return decision;
      // Lessons live in their own store (written at correction time). Merge them
      // for retrieval, overriding same-text indexed copies (their ids differ).
      const lessons = deepLessons(loadLessons(workspace));
      let entries = index.entries;
      if (lessons.length) {
        const lessonTexts = new Set(lessons.map((l) => cleanText(l.text)));
        entries = [...index.entries.filter((e) => !(e.label === 'lessons' && lessonTexts.has(cleanText(e.text)))), ...lessons];
      }
      const usableIndex = entries === index.entries ? index : { ...index, entries };
      const candidates = pickRelevant(usableIndex, route.region, text, {
        maxItems: Math.min(maxSnippets, snippetBudget(depth)), seen: new Set(st.seen), now: Date.now(), taxonomy,
      });
      if (!candidates.length) return decision;
      const composed = composeInjection(chosen, candidates, maxChars);
      if (!composed.text) return decision;

      st.seen = [...st.seen, ...composed.used.map((e) => e.id)].filter(Boolean).slice(-SEEN_LIMIT);
      st.pendingReinject = false;
      const messages = [...decision.messages];
      messages.splice(records[records.length - 1].index, 0, brainRouteMessage(composed.text));
      trace(Boolean(config.debug), ctx, { event: 'inject', region: route.region, how: route.how, chars: composed.text.length, used: composed.used.length });
      return { ...decision, messages };
    } catch (error) {
      warn(ctx, `pre-step failed (${error?.message || error}); leaving the step untouched`);
      return decision;
    } finally {
      if (st && workspace && sid) persistState(workspace, sid, st);
    }
  });
}

// dsh-brain-route — Host plugin, v0.3 "超低无敌杂交版".
// Before a model step with a real user message: stateful local routing → rank
// tagged snippets for that region → hard-capped snapshot inserted BEFORE the
// user message. Fail-open. Listens for compaction/end and clears seen so the
// next turn re-injects. No extra model call.

import { randomUUID } from 'node:crypto';
import {
  classify, decideRegion, loadIndex, pickRelevant, composeInjection,
  snippetBudget, regionTitle, DEFAULT_TAXONOMY, shouldGate,
} from './lib/router.js';

export const name = 'brain-route';

const SESSION_STATE_LIMIT = 80;
const HANDLED_LIMIT = 60;
const SEEN_LIMIT = 600;

const states = new Map();

function stateFor(sid) {
  let s = states.get(sid);
  if (s) return s;
  s = { currentRegion: null, pendingRegion: null, pendingCount: 0, seen: [], handled: [], pendingReinject: false };
  states.set(sid, s);
  while (states.size > SESSION_STATE_LIMIT) states.delete(states.keys().next().value);
  return s;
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
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text }],
    source: {
      kind: 'brain-route',
      form: 'snapshot',
      sections: [{ name: 'brain-route', text }],
    },
  };
}

function warn(ctx, message) {
  try { ctx?.logger?.warn?.(`[brain-route] ${message}`); } catch { /* logging must never break the turn */ }
}

function trace(debug, ctx, record) {
  try {
    if (!debug) return;
    ctx.logger?.info?.(`[brain-route] ${JSON.stringify(record)}`);
  } catch { /* ignore */ }
}

export function apply(ctx, config = {}) {
  const maxSnippets = Number.isFinite(Number(config.maxSnippets)) ? Math.max(1, Math.min(8, Number(config.maxSnippets))) : 4;
  const maxChars = Math.max(160, Number.isFinite(Number(config.maxChars)) ? Number(config.maxChars) : 900);

  // After a successful compaction the old snapshots are gone from the surface.
  // Clear this session's seen set so the next matching message can re-inject.
  ctx.on('session/event', (session, event) => {
    try {
      if (!event || event.type !== 'compaction/end') return;
      if (event.data && event.data.error) return;
      const sid = session?.id;
      if (!sid) return;
      const s = stateFor(sid);
      s.seen = [];
      s.handled = [];
      s.pendingReinject = true;
    } catch (error) {
      warn(ctx, `compaction handler: ${error?.message || error}`);
    }
  });

  ctx.on('agent/pre-step', async (payload, next) => {
    const decision = await next();
    if (decision.kind !== 'enter' || !Array.isArray(decision.messages) || payload.signal?.aborted) return decision;
    try {
      const agent = payload.agent;
      if (agent?.session?.header?.origin === 'subagent') return decision;

      const records = userRecords(decision.messages);
      if (!records.length) return decision;
      const sid = agent?.session?.id || 'unknown';
      const st = stateFor(sid);
      const sig = records.map((r) => r.id || r.text).join('|');
      if (st.handled.includes(sig)) return decision;
      st.handled.push(sig);
      if (st.handled.length > HANDLED_LIMIT) st.handled.splice(0, st.handled.length - HANDLED_LIMIT);

      const text = records.map((r) => r.text).join('\n');
      const classification = classify(text, DEFAULT_TAXONOMY);
      let route = decideRegion(classification, st, text);
      if (st.pendingReinject && !route.region && st.currentRegion) {
        route = { region: st.currentRegion, how: 'reinject', pending: null };
      }

      st.pendingRegion = route.pending ? route.pending.region : null;
      st.pendingCount = route.pending ? route.pending.count : 0;
      // Compaction re-injection bypasses the gate even for "继续".
      if (!(st.pendingReinject && route.region) && shouldGate(text)) {
        trace(Boolean(config.debug), ctx, { event: 'gate', top: classification.ranked[0]?.id || null });
        return decision;
      }
      if (!route.region) {
        trace(Boolean(config.debug), ctx, { event: 'no-route', how: route.how, top: classification.ranked[0]?.id || null });
        return decision;
      }
      st.currentRegion = route.region;

      const depth = classification.label === route.region ? classification.depth : 1;
      const chosen = {
        label: route.region,
        title: regionTitle(route.region, DEFAULT_TAXONOMY),
        depth,
        hits: classification.label === route.region ? classification.hits : [],
      };

      const workspace = agent?.session?.header?.cwd || process.cwd();
      const index = loadIndex(workspace);
      if (!index) return decision;
      const seen = new Set(st.seen);
      const candidates = pickRelevant(index, route.region, text, {
        maxItems: Math.min(maxSnippets, snippetBudget(depth)),
        seen,
        now: Date.now(),
        taxonomy: DEFAULT_TAXONOMY,
      });
      if (!candidates.length) return decision;

      const composed = composeInjection(chosen, candidates, maxChars);
      if (!composed.text) return decision;

      st.seen = [...st.seen, ...composed.used.map((e) => e.id)].filter(Boolean).slice(-SEEN_LIMIT);
      st.pendingReinject = false;
      const msg = brainRouteMessage(composed.text);
      const messages = [...decision.messages];
      messages.splice(records[records.length - 1].index, 0, msg);
      trace(Boolean(config.debug), ctx, { event: 'inject', region: route.region, how: route.how, chars: composed.text.length, used: composed.used.length });
      return { ...decision, messages };
    } catch (error) {
      // Fail-open: an injection failure must leave the host turn exactly as it was.
      warn(ctx, `pre-step failed (${error?.message || error}); leaving the step untouched`);
      return decision;
    }
  });
}

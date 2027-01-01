// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE
// dsh-brain-route — Host plugin wiring (package version: package.json; see CHANGELOG).
//
// This file only wires DSH hooks and tools; routing, ranking, folding and
// bootstrap logic live in lib/ and are pure (no DSH imports, no model calls).
//   - memory_tree tool............ memory-tree/index.js (merged, optional data)
//   - brain_route_fold tool....... this file + lib/fold.js
//   - brain_route_note tool....... lib/note-tool.js + lib/memory-store.js
//   - workspace_map tool.......... lib/workspace-map-tool.js + lib/workspace-map.js
//   - agent/pre-step (route)...... route, optional clarify, simple lane, inject snapshot
//   - agent/pre-step (memory)..... every-turn memory brief: pressure gauge,
//                                   recent sessions, tree/hot regions, notes,
//                                   compaction wake, auto-fold before DSH's limit
//   - tools/post-execute.......... fold successful file reads/writes + web URLs
//                                   into the working notebook and workspace map
//                                   (no model call)
//   - session/event............... compaction/end -> clear seen + wake card +
//                                   arm one re-injection
//   - state....................... <workspace>/.brain-route/sessions/<sid>.json (best effort)
// Every hook is fail-open: an internal error returns the original decision.
// Config keys: maxChars, maxSnippets, debug, simpleLane, autoBootstrap, memoryTree,
//   memoryBrief, memoryBriefMaxChars, lowContextAt, warnContextAt, saveContextAt,
//   foldContextAt, autoCompactAt, autoFold, hotBias, workspaceMap,
//   workspaceMapHalfLifeDays.

import fs from 'node:fs';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import {
  classify, cleanText, decideRegion, loadIndex, pickRelevant, composeInjection,
  snippetBudget, regionTitle, shouldGate,
  clarifyCandidates, parseChoice, renderClarify, loadWorkspaceTaxonomy,
} from './lib/router.js';
import { buildSimpleLane } from './lib/simple-lane.js';
import { loadLessons, rememberLesson, deepLessons, strengthAt } from './lib/lessons.js';
import { autoBootstrapTaxonomy } from './lib/auto-bootstrap.js';
import { apply as applyMemoryTree } from './memory-tree/index.js';
import { selectFoldRange } from './lib/fold.js';
import {
  loadCard, saveCard, touchCard, setCardRegion, recordUsage, hotRegions, loadEpisodes,
  loadNotes, selectRelevantNotes, notesForSession, recordToolObservation,
} from './lib/memory-store.js';
import { renderMemoryBrief, applyHotBias } from './lib/memory-brief.js';
import { createNoteTool } from './lib/note-tool.js';
import { createWorkspaceMapTool } from './lib/workspace-map-tool.js';
import { observeWorkspaceTool, filesForRegion, markFilesRecalled } from './lib/workspace-map.js';

export const name = 'brain-route';
export const inject = ['tools'];

const SESSION_STATE_LIMIT = 80;
const HANDLED_LIMIT = 60;
const SEEN_LIMIT = 600;
const states = new Map();

/** Turn a session id into a single safe path segment (never escapes sessions/). */
function safeSid(sid) {
  return String(sid || 'unknown').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120) || 'unknown';
}
/** Absolute path of the per-session state file for this workspace. */
function stateFile(workspace, sid) {
  return path.join(workspace, '.brain-route', 'sessions', safeSid(sid) + '.json');
}
/** Initial per-session state schema. Keep in sync with normalizeState(). */
function freshState() {
  return { currentRegion: null, pendingRegion: null, pendingCount: 0, seen: [], handled: [], memoryHandled: [], pendingReinject: false, awaitChoice: null, simpleSeen: [], regionUse: {}, feedback: [] };
}
/** Coerce persisted JSON into the current state schema; unknown fields are dropped. */
function normalizeState(raw) {
  const s = freshState();
  if (!raw || typeof raw !== 'object') return s;
  s.currentRegion = typeof raw.currentRegion === 'string' ? raw.currentRegion : null;
  s.pendingRegion = typeof raw.pendingRegion === 'string' ? raw.pendingRegion : null;
  s.pendingCount = Number.isFinite(Number(raw.pendingCount)) ? Number(raw.pendingCount) : 0;
  s.seen = Array.isArray(raw.seen) ? raw.seen.filter((x) => typeof x === 'string').slice(-SEEN_LIMIT) : [];
  s.handled = Array.isArray(raw.handled) ? raw.handled.filter((x) => typeof x === 'string').slice(-HANDLED_LIMIT) : [];
  s.memoryHandled = Array.isArray(raw.memoryHandled) ? raw.memoryHandled.filter((x) => typeof x === 'string').slice(-HANDLED_LIMIT) : [];
  s.pendingReinject = raw.pendingReinject === true;
  s.simpleSeen = Array.isArray(raw.simpleSeen) ? raw.simpleSeen.filter((x) => typeof x === 'string').slice(-100) : [];
  s.regionUse = raw.regionUse && typeof raw.regionUse === 'object' && !Array.isArray(raw.regionUse) ? raw.regionUse : {};
  s.feedback = Array.isArray(raw.feedback) ? raw.feedback.slice(-20) : [];
  if (raw.awaitChoice && Array.isArray(raw.awaitChoice.options)) {
    s.awaitChoice = { options: raw.awaitChoice.options.filter((o) => o && typeof o.id === 'string').slice(0, 2).map((o) => ({ id: o.id, title: String(o.title || o.id), score: Number(o.score) || 0 })) };
  }
  return s;
}
/** Load-or-create the in-memory state for one session (bounded cache). */
function stateFor(sid, workspace) {
  let s = states.get(sid);
  if (s) return s;
  try { s = normalizeState(JSON.parse(fs.readFileSync(stateFile(workspace, sid), 'utf8'))); } catch { s = freshState(); }
  states.set(sid, s);
  while (states.size > SESSION_STATE_LIMIT) states.delete(states.keys().next().value);
  return s;
}
/** Best-effort JSON persistence; a failed write must never break a turn. */
function persistState(workspace, sid, s) {
  try {
    const file = stateFile(workspace, sid);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ version: 1, ...s }), 'utf8');
  } catch { /* state persistence is best-effort, never breaks a turn */ }
}

/** Concatenate the text blocks of a DSH content array. */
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

/** Wrap an injected snapshot/pointer/brief as a user-role message tagged source.kind. */
function brainRouteMessage(text, form = 'snapshot') {
  return {
    id: randomUUID(), role: 'user', content: [{ type: 'text', text }],
    source: { kind: 'brain-route', form, sections: [{ name: 'brain-route', text }] },
  };
}

/** Read the live token-pressure gauge from the optional tokenMeter service. */
function readPressure(tokenMeter, session) {
  try {
    if (!tokenMeter || typeof tokenMeter.contextPressure !== 'function' || !session) return null;
    const p = tokenMeter.contextPressure(session) || {};
    const tokens = Number(p.pressureTokens);
    const window = Number(p.contextWindow);
    if (!Number.isFinite(tokens) || !Number.isFinite(window) || window <= 0) return null;
    return { tokens, window, ratio: tokens / window };
  } catch { return null; }
}

/** Log a plugin warning without ever throwing into the host. */
function warn(ctx, message) {
  try { ctx?.logger?.warn?.(`[brain-route] ${message}`); } catch { /* logging must never break the turn */ }
}
/** Opt-in structured debug trace (config.debug), still never throws. */
function trace(debug, ctx, record) {
  try { if (debug) ctx.logger?.info?.(`[brain-route] ${JSON.stringify(record)}`); } catch { /* ignore */ }
}

/**
 * Collapse all history older than the current BR region run. Shared by the
 * brain_route_fold tool and the high-pressure auto-fold path. Throws on an
 * invalid/unsafe range; callers decide whether to expose the error.
 */
function performFold(session, taxonomy, { dryRun = false } = {}) {
  const chosen = selectFoldRange(session, taxonomy);
  if (!chosen.ok) return { ok: true, compacted: false, ...chosen };
  if (!chosen.compacted) return { ok: true, ...chosen };
  if (dryRun) return { ok: true, dryRun: true, ...chosen };
  const surfaceNodes = session.surface?.nodes || [];
  const startIdx = surfaceNodes.indexOf(chosen.startSeq);
  const endIdx = surfaceNodes.indexOf(chosen.endSeq);
  if (startIdx < 0 || endIdx < startIdx) throw new Error('fold range no longer matches the current surface');
  const shadowedSeqs = surfaceNodes.slice(startIdx, endIdx + 1);
  let shadowedTokenCount = 0;
  for (const seq of shadowedSeqs) {
    const event = session.eventAt(seq);
    if (!event) continue;
    if (event.type === 'system/message') throw new Error('fold range contains a system message; refusing');
    let message = event.data;
    try { if (typeof session.deriveEventMessage === 'function') message = session.deriveEventMessage(event); } catch { /* fall back to raw data */ }
    shadowedTokenCount += Math.ceil(JSON.stringify(message || '').length / 4);
  }
  const pointer = `【分区折叠】此前约 ${shadowedSeqs.length} 条消息记录已收起（原始记录仍保存在会话日志与记忆导出里，需要时可用 memory_tree 检索）。当前话题分区：${chosen.currentRegion}。`;
  if (typeof session.append !== 'function') throw new Error('session append unavailable');
  session.append('compaction/prune', {
    shadowedRange: { start: chosen.startSeq, end: chosen.endSeq },
    shadowedSeqs,
    shadowedTokenCount,
  });
  const replacement = session.append('user/message', {
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text: pointer }],
    source: { kind: 'brain-route', form: 'fold', sections: [{ name: 'brain-route', text: pointer }] },
  }, {
    surfaceOp: { op: 'replace', startSeq: chosen.startSeq, endSeq: chosen.endSeq },
    sourceEventSeqs: shadowedSeqs,
  });
  return {
    ok: true,
    compacted: shadowedSeqs.length,
    startSeq: chosen.startSeq,
    endSeq: chosen.endSeq,
    currentRegion: chosen.currentRegion,
    shadowedTokenCount,
    replacementSeq: replacement && typeof replacement.seq === 'number' ? replacement.seq : null,
  };
}

/**
 * Build the brain_route_fold tool definition. Range selection is pure
 * (lib/fold.js); execute() only records compaction/prune and appends one
 * pointer message with a surface replace op. dry_run never mutates.
 * @returns {object} DSH tool definition
 */
function createFoldTool() {
  return {
    name: 'brain_route_fold',
    description: 'Fold (collapse) all conversation history older than the current brain-route region run into one short pointer message, keeping the current region run and everything after it. Use when the user asks to compress/fold old topics, or when earlier topics are no longer needed. No model call: the old range leaves the model-visible surface, while the raw session log and memory exports still keep the originals.',
    parameters: {
      type: 'object',
      properties: {
        dry_run: { type: 'boolean', description: 'If true, only report the range that would be folded; do not change the session.' },
      },
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object', properties: {}, additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    timeoutMs: 60000,
    async execute(args, exec) {
      try {
        const agent = exec?.agent;
        const session = agent?.session;
        if (!session) throw new Error('no active agent session');
        const workspace = session.header?.cwd || process.cwd();
        const taxonomy = loadWorkspaceTaxonomy(workspace);
        return performFold(session, taxonomy, { dryRun: !!(args && args.dry_run) });
      } catch (error) {
        return { ok: false, error: String(error?.message || error) };
      }
    },
  };
}

/**
 * Register tools and hooks on a DSH host context.
 * @param {object} ctx DSH context (effect/on/tools/logger)
 * @param {object} [config] maxChars=900, maxSnippets=4, debug=false, simpleLane=true,
 *   autoBootstrap=true, memoryTree={} — see README "Config keys".
 */
export function apply(ctx, config = {}) {
  const maxSnippets = Number.isFinite(Number(config.maxSnippets)) ? Math.max(1, Math.min(8, Number(config.maxSnippets))) : 4;
  const maxChars = Math.max(160, Number.isFinite(Number(config.maxChars)) ? Number(config.maxChars) : 900);
  const ratioCfg = (value, fallback) => (Number.isFinite(Number(value)) ? Math.max(0.01, Math.min(0.99, Number(value))) : fallback);
  const thresholds = {
    low: ratioCfg(config.lowContextAt, 0.20),
    warn: ratioCfg(config.warnContextAt, 0.55),
    save: ratioCfg(config.saveContextAt, 0.60),
    fold: ratioCfg(config.foldContextAt, 0.65),
    autoCompactAt: ratioCfg(config.autoCompactAt, 0.70),
  };
  const memoryBriefEnabled = config.memoryBrief !== false;
  const memoryBriefMaxChars = Math.max(320, Number.isFinite(Number(config.memoryBriefMaxChars)) ? Number(config.memoryBriefMaxChars) : 1500);
  const autoFold = config.autoFold !== false;
  const hotBiasEnabled = config.hotBias !== false;
  const workspaceMapEnabled = config.workspaceMap !== false;
  const workspaceMapHalfLifeDays = Number.isFinite(Number(config.workspaceMapHalfLifeDays)) && Number(config.workspaceMapHalfLifeDays) > 0
    ? Number(config.workspaceMapHalfLifeDays) : 7;
  let tokenMeter = null;
  try { tokenMeter = typeof ctx.get === 'function' ? ctx.get('tokenMeter') : null; } catch { tokenMeter = null; }

  // 1) Merged memory_tree tool. Registration failure is non-fatal for routing.
  try {
    applyMemoryTree(ctx, {
      ...(config.memoryTree && typeof config.memoryTree === 'object' ? config.memoryTree : {}),
      workspaceMap: workspaceMapEnabled && config.memoryTree?.workspaceMap !== false,
    });
  } catch (error) {
    warn(ctx, `memory-tree registration failed: ${error?.message || error}`);
  }

  // 2) brain_route_fold: replace everything older than the current region run
  // with one short pointer message. No model call: the model-free prune protocol
  // (compaction/prune + surface replace) lets the token meter price the
  // replacement. The raw session log keeps every event.
  try {
    ctx.effect(() => ctx.tools.register(createFoldTool()));
  } catch (error) {
    warn(ctx, `fold tool registration failed: ${error?.message || error}`);
  }

  // 2b) brain_route_note: the model's own working notebook (file paths, URLs,
  // conclusions). It shares storage with the automatic tool-call ledger.
  try {
    ctx.effect(() => ctx.tools.register(createNoteTool({
      maxChars: memoryBriefMaxChars,
      workspaceMap: workspaceMapEnabled,
    })));
  } catch (error) {
    warn(ctx, `note tool registration failed: ${error?.message || error}`);
  }

  // 2c) workspace_map: query the file<->memory ledger (regions, tree topic
  // candidates, hot memory, search, stats).
  if (workspaceMapEnabled) {
    try {
      ctx.effect(() => ctx.tools.register(createWorkspaceMapTool({ halfLifeDays: workspaceMapHalfLifeDays })));
    } catch (error) {
      warn(ctx, `workspace map tool registration failed: ${error?.message || error}`);
    }
  }

  // 3) Successful compaction: old snapshots are off the surface. Clear seen and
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
      s.memoryHandled = [];
      s.simpleSeen = [];
      s.pendingReinject = true;
      try {
        const card = loadCard(workspace, sid);
        if (card) {
          const notes = loadNotes(workspace);
          const linked = notesForSession(notes, sid, 4);
          card.wake = {
            at: Date.now(),
            region: card.currentRegion,
            focus: card.focus || card.recentUser[card.recentUser.length - 1] || null,
            recentUser: card.recentUser,
            files: linked.filter((n) => n.kind === 'file' && n.path).map((n) => n.path).slice(0, 3),
            urls: linked.filter((n) => n.kind === 'url' && n.url).map((n) => n.url).slice(0, 3),
            pressure: readPressure(tokenMeter, session)?.ratio ?? null,
          };
          saveCard(workspace, card);
        }
      } catch { /* wake capture is best-effort */ }
      persistState(workspace, sid, s);
    } catch (error) {
      warn(ctx, `compaction handler: ${error?.message || error}`);
    }
  });

  // 3b) Observe successful tool calls: record file paths / web URLs in the
  // notebook so a later turn can recall the exact place without a broad search.
  ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = await next();
    try {
      const agent = exec?.agent;
      if (!agent || agent?.session?.header?.origin === 'subagent') return decision;
      const workspace = agent?.session?.header?.cwd || process.cwd();
      const sid = agent?.session?.id || agent?.id || null;
      const s = sid ? stateFor(sid, workspace) : null;
      recordToolObservation(workspace, {
        toolName: exec?.name, args: exec?.arguments,
        resultValue: result?.value, isError: result?.isError === true,
        sid, region: s?.currentRegion || null, now: Date.now(),
      });
      if (workspaceMapEnabled) {
        observeWorkspaceTool(workspace, {
          toolName: exec?.name, args: exec?.arguments,
          resultValue: result?.value, isError: result?.isError === true,
          sid, region: s?.currentRegion || null,
          subtopic: (sid && loadCard(workspace, sid)?.currentSubtopic) || null,
          now: Date.now(),
        });
      }
    } catch { /* observation is best-effort */ }
    return decision;
  });

  // 4) agent/pre-step: the main route -> rank -> inject pipeline. Every branch
  // returns a decision object; errors fall back to the untouched decision.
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
      // First-run initialization is a no-op unless the workspace has no personal
      // taxonomy and no candidate (see lib/auto-bootstrap.js).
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
      // Mild recency prior: only ambiguous rankings are nudged toward regions
      // used in the last few days. Explicit region names / strong keyword hits
      // and manual clarify choices are never overridden.
      if (!choice && hotBiasEnabled && classification.label !== 'lessons') {
        try {
          const hot = hotRegions(workspace, { now: Date.now() });
          classification = applyHotBias(classification, hot, taxonomy, text);
        } catch { /* hotness is an optional prior */ }
      }
      // Simple-task lane: a session already marked single_task skips the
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
      // Stateful route (accept / sticky / margin / two-push confirm) then clarify.
      let route = decideRegion(classification, st, text);
      if (choice) {
        route = { region: choice.id, how: 'user-choice', pending: null };
      } else if (st.pendingReinject && !route.region && st.currentRegion) {
        route = { region: st.currentRegion, how: 'reinject', pending: null };
      }
      st.pendingRegion = route.pending ? route.pending.region : null;
      st.pendingCount = route.pending ? route.pending.count : 0;

      // Gate: trivia (hi/ok/thanks/emoji) is not injected. A post-compaction
      // re-injection bypasses the gate even for "继续".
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
      try {
        const nowRoute = Date.now();
        recordUsage(workspace, route.region, nowRoute);
        let cardSubtopic;
        if (classification.label === route.region) cardSubtopic = classification.subtopic || null;
        else if (route.how === 'sticky' || route.how === 'reinject' || route.how === 'stay') cardSubtopic = undefined;
        else cardSubtopic = null;
        setCardRegion(workspace, sid, route.region, cardSubtopic, nowRoute);
      } catch { /* global usage/card is best-effort */ }

      const depth = classification.label === route.region ? classification.depth : 1;
      const chosen = {
        label: route.region, title: regionTitle(route.region, taxonomy), depth,
        hits: classification.label === route.region ? classification.hits : [],
        subtopic: classification.label === route.region ? (classification.subtopic || null) : null,
        subtopicTitle: classification.label === route.region ? (classification.subtopicTitle || null) : null,
      };

      const index = loadIndex(workspace);
      if (!index) return decision;
      // Index + lessons: lessons live in their own store (written at correction
      // time). Merge them
      // for retrieval, overriding same-text indexed copies (their ids differ).
      const lessons = deepLessons(loadLessons(workspace));
      let entries = index.entries;
      if (lessons.length) {
        const lessonTexts = new Set(lessons.map((l) => cleanText(l.text)));
        entries = [...index.entries.filter((e) => !(e.label === 'lessons' && lessonTexts.has(cleanText(e.text)))), ...lessons];
      }
      const usableIndex = entries === index.entries ? index : { ...index, entries };
      const omittedMeta = {};
      const candidates = pickRelevant(usableIndex, route.region, text, {
        maxItems: Math.min(maxSnippets, snippetBudget(depth)), seen: new Set(st.seen), now: Date.now(), taxonomy,
        meta: omittedMeta,
      });
      if (!candidates.length) return decision;
      chosen.omitted = omittedMeta;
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

  // 5) agent/pre-step (inner memory layer): this listener is registered after
  // the route listener, so it runs inside the route listener's next() and its
  // brief is already present when the route layer inserts the region snapshot.
  // The result is one extra user-role BR message before the real user message.
  if (memoryBriefEnabled) {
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
        const sig = records.map((r) => r.id || r.text).join('|');
        if (st.memoryHandled.includes(sig)) return decision;
        const text = records.map((r) => r.text).join('\n');
        if (shouldGate(text) && !st.pendingReinject) return decision;
        const now = Date.now();
        const taxonomy = loadWorkspaceTaxonomy(workspace);
        const card = loadCard(workspace, sid);
        const pressure = readPressure(tokenMeter, agent.session);
        const wake = card?.wake && (st.pendingReinject || (pressure && pressure.ratio <= thresholds.low))
          ? card.wake : null;

        // Pre-empt DSH's automatic compaction: at the configured fold threshold,
        // collapse history older than the current region run. If there is no
        // older run, the saved wake card still carries the focus forward.
        if (autoFold && pressure && pressure.ratio >= thresholds.fold) {
          try {
            const folded = performFold(agent.session, taxonomy);
            if (folded?.ok && folded.compacted) {
              trace(Boolean(config.debug), ctx, {
                event: 'auto-fold', compacted: folded.compacted, currentRegion: folded.currentRegion,
                shadowedTokenCount: folded.shadowedTokenCount,
              });
            }
          } catch (error) {
            warn(ctx, `auto-fold skipped: ${error?.message || error}`);
          }
        }

        try { touchCard(workspace, sid, { text, at: now }); } catch { /* best-effort */ }
        const episodes = loadEpisodes(workspace, { now, currentSid: sid, limit: 12 });
        const hot = hotRegions(workspace, { now });
        const allNotes = loadNotes(workspace);
        const notes = selectRelevantNotes(allNotes, text, {
          now, region: st.currentRegion || card?.currentRegion || null, limit: 3,
        });
        const briefRegion = st.currentRegion || card?.currentRegion || null;
        const regionFiles = workspaceMapEnabled && briefRegion
          ? filesForRegion(workspace, briefRegion, { limit: 4, halfLifeDays: workspaceMapHalfLifeDays })
          : [];
        const lessons = deepLessons(loadLessons(workspace))
          .map((l) => ({ ...l, strength: strengthAt(l, now) }))
          .sort((a, b) => b.strength - a.strength)
          .slice(0, 2)
          .map((l) => l.text);
        const rendered = renderMemoryBrief({
          now, workspace, taxonomy, pressure, thresholds, episodes, hot, notes, lessons,
          wake, regionFiles, region: briefRegion,
          maxChars: memoryBriefMaxChars, hotWindowDays: 7,
        });
        if (!rendered?.text) return decision;

        st.memoryHandled.push(sig);
        if (st.memoryHandled.length > HANDLED_LIMIT) st.memoryHandled.splice(0, st.memoryHandled.length - HANDLED_LIMIT);
        if (rendered.meta?.shownRegionFiles?.length) {
          try {
            markFilesRecalled(workspace, rendered.meta.shownRegionFiles, { kind: 'brief', at: now });
          } catch { /* recall marking is best-effort */ }
        }
        if (wake && rendered.meta?.counts?.wake > 0 && card) {
          try { card.wake = null; saveCard(workspace, card); } catch { /* best-effort */ }
        }
        const messages = [...decision.messages];
        messages.splice(records[records.length - 1].index, 0, brainRouteMessage(rendered.text, 'memory-brief'));
        trace(Boolean(config.debug), ctx, {
          event: 'memory-brief', chars: rendered.text.length, ...rendered.meta,
        });
        return { ...decision, messages };
      } catch (error) {
        warn(ctx, `memory brief failed (${error?.message || error}); leaving the step untouched`);
        return decision;
      } finally {
        if (st && workspace && sid) persistState(workspace, sid, st);
      }
    });
  }
}

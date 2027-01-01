// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// The brain_route_note tool: a small, workspace-local working notebook for file
// paths, URLs and conclusions. BR injects relevant entries on later turns, so
// the model can ask "where did we leave that file / page?" without a broad
// keyword search. Uses the same stores as the automatic path/URL ledger.

import { cleanText, clipText } from './router.js';
import { loadCard, loadNotes, selectRelevantNotes, upsertNote } from './memory-store.js';
import { recordWorkspaceNote } from './workspace-map.js';

function workspaceFrom(exec) {
  return exec?.agent?.session?.header?.cwd
    || exec?.agent?.host?.cwd
    || exec?.cwd
    || process.cwd();
}

function sessionIdFrom(exec) {
  return exec?.agent?.session?.id || exec?.agent?.id || null;
}

function publicNote(note) {
  if (!note) return null;
  return {
    id: note.id, kind: note.kind,
    ...(note.path ? { path: note.path } : {}), ...(note.url ? { url: note.url } : {}),
    title: note.title, summary: note.summary, tags: note.tags,
    ...(note.lines ? { lines: note.lines } : {}),
    region: note.region, auto: note.auto, source: note.source,
    createdAt: note.createdAt, updatedAt: note.updatedAt, lastSeenAt: note.lastSeenAt, hits: note.hits,
  };
}

const PARAMETERS = {
  type: 'object',
  properties: {
    action: {
      type: 'string', enum: ['save', 'search', 'list'],
      description: 'save: add/update a note; search: find notes by terms; list: newest notes.',
    },
    kind: { type: 'string', enum: ['file', 'url', 'note'], description: 'Inferred from path/url when omitted.' },
    path: { type: 'string', description: 'File path (absolute or workspace-relative) for kind=file.' },
    url: { type: 'string', description: 'HTTP(S) URL for kind=url.' },
    title: { type: 'string', description: 'Short human title.' },
    summary: { type: 'string', description: 'One-line conclusion: why it matters / what is there.' },
    tags: { type: 'array', items: { type: 'string' }, description: 'Optional cue words.' },
    lines: { type: 'string', description: 'Line range(s), symbol, or anchor (e.g. "24-60", "class Foo").' },
    query: { type: 'string', description: 'Search terms for action=search.' },
    limit: { type: 'integer', minimum: 1, maximum: 20, description: 'Maximum results (default 5).' },
  },
  required: ['action'],
  additionalProperties: false,
};

const DESCRIPTION = 'Workspace-local working notebook for BR. Save a file path, URL, or task conclusion (kind + path/url/title + one-line summary, optionally lines/tags) so the memory brief can recall the exact file or page on later turns instead of a broad search. Search/list retrieves saved notes. Use after reading code or a web page: pin the path/URL and the takeaway. Deterministic/local; no model call; notes are not instructions.';

/** Build the brain_route_note tool definition (register it through ToolsService). */
export function createNoteTool(config = {}) {
  return {
    name: 'brain_route_note',
    description: DESCRIPTION,
    parameters: PARAMETERS,
    output: {
      schema: { type: 'object', properties: {}, additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }],
    },
    timeoutMs: 60000,
    async execute(args, exec) {
      const input = args && typeof args === 'object' ? args : {};
      const action = String(input.action || '');
      const workspace = workspaceFrom(exec);
      const sid = sessionIdFrom(exec);
      const now = Date.now();
      const limit = Math.max(1, Math.min(20, Number(input.limit) || 5));
      const region = (sid && loadCard(workspace, sid)?.currentRegion) || null;
      const notes = loadNotes(workspace);
      if (action === 'save') {
        let kind = input.kind;
        if (kind !== 'file' && kind !== 'url' && kind !== 'note') {
          kind = input.url ? 'url' : input.path ? 'file' : 'note';
        }
        if (kind === 'file' && !cleanText(input.path)) throw new Error('brain_route_note: kind=file requires path');
        if (kind === 'url' && !cleanText(input.url)) throw new Error('brain_route_note: kind=url requires url');
        const title = clipText(cleanText(input.title), 160);
        const summary = clipText(cleanText(input.summary), 600);
        if (kind === 'note' && !title && !summary) throw new Error('brain_route_note: a note needs a title or summary');
        const note = upsertNote(workspace, {
          kind,
          ...(input.path ? { path: cleanText(input.path) } : {}),
          ...(input.url ? { url: cleanText(input.url) } : {}),
          title, summary,
          tags: Array.isArray(input.tags) ? input.tags : [],
          ...(input.lines != null ? { lines: cleanText(input.lines) } : {}),
          auto: false, source: 'tool:brain_route_note', region, lastSid: sid, lastTool: 'brain_route_note',
        }, { now });
        if (!note) throw new Error('brain_route_note: could not save note (invalid path/url/title)');
        if (config.workspaceMap !== false && kind === 'file') {
          try {
            recordWorkspaceNote(workspace, note, {
              sid, region, subtopic: (sid && loadCard(workspace, sid)?.currentSubtopic) || null, now,
            });
          } catch { /* map is best-effort */ }
        }
        return { ok: true, action: 'save', note: publicNote(note), total: loadNotes(workspace).length };
      }
      if (action === 'search') {
        const query = cleanText(input.query);
        let found = [];
        if (query) found = selectRelevantNotes(notes, query, { now, region, limit });
        if (!found.length) {
          found = notes.slice().sort((a, b) => b.updatedAt - a.updatedAt).slice(0, limit);
        }
        return { ok: true, action: 'search', query, notes: found.map(publicNote), total: notes.length };
      }
      if (action === 'list') {
        const found = notes.slice().sort((a, b) => b.updatedAt - a.updatedAt).slice(0, limit);
        return { ok: true, action: 'list', notes: found.map(publicNote), total: notes.length };
      }
      throw new Error('brain_route_note: action must be save, search, or list');
    },
  };
}

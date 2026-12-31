import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { safeSlice, clipText } from '../lib/text-utils.js';
import { renderMemoryBrief, applyHotBias, explicitRegionMention } from '../lib/memory-brief.js';
import {
  recordUsage, hotRegions, touchCard, loadCard, loadEpisodes, upsertNote, loadNotes,
  selectRelevantNotes, recordToolObservation, setCardRegion,
} from '../lib/memory-store.js';
import { buildIndex } from '../build-index.mjs';
import { apply } from '../index.js';

const DAY = 86400000;

function tmpWs(prefix = 'br-mem-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeTranscript(ws, file, messages) {
  const dir = path.join(ws, '记忆');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, file), messages.join('\n'), 'utf8');
}

function makeFixture() {
  const ws = tmpWs('br-memory-it-');
  writeTranscript(ws, '2026-12-30_22222222.md', [
    '# 会话 session-22222222-2222-2222-2222-222222222222', '',
    '**小悠**（2026/12/30 10:00:00）', '',
    '帮我给 router.js 加个 emoji 截断测试', '',
    '---', '',
    '**小汐**（2026/12/30 10:01:00）', '',
    '好的，记下来了。', '',
  ]);
  writeTranscript(ws, '2026-12-31_11111111.md', [
    '# 会话 session-11111111-1111-1111-1111-111111111111', '',
    '**小悠**（2026/12/31 09:00:00）', '',
    '卖个萌先', '',
    '---', '',
    '**小汐**（2026/12/31 09:01:00）', '',
    '抱抱，贴贴。', '',
  ]);
  buildIndex(ws);
  return ws;
}

function makeCtx({ meter = null, ...opts } = {}) {
  const pre = [], events = [], post = [], tools = [];
  const ctx = {
    logger: { warn() {}, info() {} },
    on(name, fn) {
      if (name === 'agent/pre-step') pre.push(fn);
      else if (name === 'session/event') events.push(fn);
      else if (name === 'tools/post-execute') post.push(fn);
      return () => {};
    },
    effect(fn) { return fn(); },
    tools: { register(tool) { tools.push(tool); return () => {}; } },
    get(name) { return name === 'tokenMeter' ? meter : undefined; },
  };
  apply(ctx, {
    maxChars: 900, memoryBrief: true, hotBias: false, autoBootstrap: false, autoFold: false, ...opts,
  });
  const runPreStep = async (agent, messages, signal = new AbortController().signal) => {
    const payload = { agent, messages, step: 1, signal, modelSelection: {} };
    let next = async () => ({ kind: 'enter', messages });
    // Host waterfall: the first registered listener is outermost.
    for (let i = pre.length - 1; i >= 0; i -= 1) {
      const handler = pre[i];
      const inner = next;
      next = () => handler(payload, inner);
    }
    return next();
  };
  const runPost = async (exec, result) => {
    let next = async () => ({ kind: 'accept', content: [] });
    for (let i = post.length - 1; i >= 0; i -= 1) {
      const handler = post[i];
      const inner = next;
      next = () => handler(exec, result, inner);
    }
    return next();
  };
  return { ctx, pre, events, post, tools, runPreStep, runPost };
}

test('grapheme-safe slicing never returns a partial emoji/ZWJ cluster', () => {
  const family = '👨‍👩‍👧‍👦';
  const text = `${family}🇨🇳👍🏽😄x`;
  const segments = [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)];
  const prefixes = new Set(['']);
  let acc = '';
  for (const part of segments) {
    acc += part.segment;
    prefixes.add(acc);
  }
  for (let n = 0; n <= text.length; n += 1) {
    const got = safeSlice(text, n);
    assert.equal(got.toWellFormed(), got, `well-formed at ${n}`);
    assert.ok(prefixes.has(got), `grapheme boundary at ${n}: ${JSON.stringify(got)}`);
  }
  assert.equal(safeSlice(family, 1), '');
  assert.equal(safeSlice(family, 5), '');
  assert.equal(safeSlice(family, family.length), family);
  assert.equal(clipText('😄😄😄', 3), '😄…');
  assert.equal(clipText('abc', 3), 'abc');
});

test('build-index clips long text without producing an unpaired emoji surrogate', () => {
  const ws = tmpWs();
  const family = '👨‍👩‍👧‍👦';
  const body = `${family.repeat(5)} 测试 emoji 截断 ${'😄'.repeat(180)}`;
  writeTranscript(ws, '2026-12-31_abcdef12.md', [
    '# 会话 test', '', '**小悠**（2026/12/31 10:00:00）', '', body, '',
  ]);
  buildIndex(ws);
  const entry = JSON.parse(fs.readFileSync(path.join(ws, '.brain-route', 'index.json'), 'utf8')).entries[0];
  assert.equal(entry.text.toWellFormed(), entry.text);
  assert.ok(entry.text.endsWith('…'));
  assert.ok(entry.text.length <= 301);
});

test('memory tree, explicit region mentions, and the mild hot-region prior', () => {
  const taxonomy = {
    regions: [
      { id: 'work', title: '工程区', title_en: 'Workbench', keywords: ['code'], subtopics: [{ title: 'DSH / BR 插件' }] },
      { id: 'cute', title: '卖萌区', keywords: ['卖萌'] },
    ],
  };
  assert.equal(explicitRegionMention('今天去工程区看看', taxonomy), 'work');
  assert.equal(explicitRegionMention('look at the workbench please', taxonomy), 'work');
  assert.equal(explicitRegionMention('framework and workout', taxonomy), null);
  assert.match(renderMemoryBrief({
    now: Date.now(), workspace: tmpWs(), taxonomy, pressure: null, maxChars: 600,
  }).text, /tree: work\(工程区\): DSH \/ BR 插件 \| cute\(卖萌区\)/);

  const cls = {
    label: 'cute', title: '卖萌区', depth: 1, hits: ['卖萌'],
    ranked: [{ id: 'cute', score: 0.6, hits: ['卖萌'] }, { id: 'work', score: 0.54, hits: ['代码'] }],
  };
  const biased = applyHotBias(cls, [{ id: 'work', score: 3 }], taxonomy, '帮我看看这个');
  assert.equal(biased.label, 'work');
  assert.equal(biased.hotBiased, true);
  assert.equal(applyHotBias(cls, [{ id: 'work', score: 3 }], taxonomy, '去工程区看').label, 'cute');
  const strong = { ...cls, ranked: [{ id: 'cute', score: 0.8 }, { id: 'work', score: 0.2 }] };
  assert.equal(applyHotBias(strong, [{ id: 'work', score: 3 }], taxonomy, '帮我看看').label, 'cute');
  assert.equal(applyHotBias(cls, [{ id: 'memory', score: 3 }], taxonomy, '帮我看看').label, 'cute');
});

test('recent episodes compress by age and older sessions drop out', () => {
  const ws = tmpWs();
  const now = Date.now();
  const long = '关于把插件记忆注入从单区快照改成每轮记忆简报并修复截断问题的详细讨论'.repeat(3);
  const mk = (ageDays, importance = 0.8) => ({
    at: now - ageDays * DAY, region: 'work', title: long, prev: '更早的一段议题', importance,
  });
  const out = renderMemoryBrief({
    now, workspace: ws, taxonomy: { regions: [{ id: 'work', title: '工程区' }] },
    pressure: null, maxChars: 1400,
    episodes: [mk(1), mk(5), mk(20), mk(60, 0.99)],
  });
  assert.match(out.text, /prev: 更早的一段议题/);
  assert.match(out.text, /\[.*\] work: 关于把插件/);
  const lines = out.text.split('\n').filter((line) => line.startsWith('- ['));
  assert.equal(lines.length, 3);
  assert.match(lines[0], /\| prev: 更早的一段议题$/);
  assert.ok(lines.slice(1).every((line) => !line.includes('| prev:')));
  assert.ok(lines[1].length > lines[2].length, 'older tier keeps a shorter title');
  assert.ok(out.text.length <= 1400);
  assert.ok(out.text.startsWith('<brain-route>'));
  assert.ok(out.text.trimEnd().endsWith('</brain-route>'));
});

test('context gauge, auto-compact point and a low-pressure wake are rendered under the cap', () => {
  const ws = tmpWs();
  const now = Date.now();
  const base = {
    now, workspace: ws, taxonomy: { regions: [{ id: 'memory', title: '记忆区' }] },
    pressure: { tokens: 1600, window: 8000, ratio: 0.2 }, thresholds: {},
    episodes: [{ at: now - DAY, region: 'memory', title: '上次压缩前的焦点', importance: 1 }],
    hot: [{ id: 'memory', score: 2 }],
    notes: [{ kind: 'file', path: path.join(ws, 'a.md'), title: 'a.md', summary: '一个文件笔记' }],
    lessons: ['不要叫我傻子狐娘'],
    wake: { region: 'memory', focus: '压缩前我们在修 emoji 截断', files: [path.join(ws, 'a.md')], urls: ['https://example.com/x'] },
    maxChars: 1200,
  };
  const out = renderMemoryBrief(base);
  assert.match(out.text, /context 20% \(1\.6k\/8\.0k\) · auto-compact ~70% · low/);
  assert.match(out.text, /wake — context before the last compaction/);
  assert.match(out.text, /hot 7d: memory\/记忆区/);
  assert.match(out.text, /a\.md — 一个文件笔记/);
  assert.match(out.text, /standing \(conditioned reflex/);
  assert.ok(out.text.length <= 1200);
  const tiny = renderMemoryBrief({ ...base, maxChars: 320 });
  assert.ok(tiny.text.length <= 320);
  assert.ok(tiny.text.startsWith('<brain-route>'));
  assert.ok(tiny.text.trimEnd().endsWith('</brain-route>'));
});

test('usage ledger is day-weighted, seeded from session states, and hot regions decay', () => {
  const ws = tmpWs();
  const now = Date.now();
  for (let i = 0; i < 20; i += 1) recordUsage(ws, 'work', now - i * 1000);
  recordUsage(ws, 'cute', now - 2 * DAY);
  const hot = hotRegions(ws, { now });
  assert.equal(hot[0].id, 'work');
  assert.ok(hot[0].score > hot.find((x) => x.id === 'cute').score);
  const usage = JSON.parse(fs.readFileSync(path.join(ws, '.brain-route', 'memory', 'usage.json'), 'utf8'));
  assert.equal(usage.regions.work.total, 20);
  assert.equal(Object.keys(usage.regions.work.days).length <= 3, true);

  const seededWs = tmpWs();
  const states = path.join(seededWs, '.brain-route', 'sessions');
  fs.mkdirSync(states, { recursive: true });
  fs.writeFileSync(path.join(states, 's.json'), JSON.stringify({
    regionUse: { cute: { hits: 4, lastUsedAt: now - DAY } },
  }));
  assert.deepEqual(hotRegions(seededWs, { now }).map((x) => x.id), ['cute']);
});

test('live cards overlay exported episodes and the current session is excluded', () => {
  const ws = tmpWs();
  writeTranscript(ws, '2026-12-30_22222222.md', [
    '**小悠**（2026/12/30 10:00:00）', '', '旧会话在修 router.js', '',
  ]);
  writeTranscript(ws, '2026-12-31_11111111.md', [
    '**小悠**（2026/12/31 10:00:00）', '', '当前会话', '',
  ]);
  buildIndex(ws);
  touchCard(ws, 'session-22222222-2222-2222-2222-222222222222', {
    text: '最新一次在补 emoji 的 grapheme 截断测试', at: Date.now(), region: 'work',
  });
  setCardRegion(ws, 'session-22222222-2222-2222-2222-222222222222', 'work', null, Date.now());
  const eps = loadEpisodes(ws, { now: Date.now(), currentSid: 'session-11111111-1111-1111-1111-111111111111' });
  assert.equal(eps.length, 1);
  assert.match(eps[0].title, /最新一次在补 emoji/);
  assert.equal(eps[0].region, 'work');
  assert.equal(eps[0].sid, 'session-22222222-2222-2222-2222-222222222222');
});

test('working notes upsert, preserve explicit conclusions, and are recalled by cue', () => {
  const ws = tmpWs();
  const fileNote = upsertNote(ws, {
    kind: 'file', path: 'publish/dsh-brain-route/lib/router.js', summary: 'emoji 截断在 safeSlice', tags: ['emoji'], auto: false,
  });
  assert.ok(fileNote);
  upsertNote(ws, { kind: 'file', path: 'publish/dsh-brain-route/lib/router.js', auto: true, lastTool: 'read' });
  assert.match(loadNotes(ws)[0].summary, /emoji 截断/);
  const urlNote = upsertNote(ws, {
    kind: 'url', url: 'https://example.com/a#x', title: 'Example', summary: '可回看的网页', region: 'work', auto: false,
  });
  assert.equal(urlNote.url, 'https://example.com/a');
  const found = selectRelevantNotes(loadNotes(ws), 'router.js 的 emoji 问题', { region: 'work' });
  assert.equal(found[0].kind, 'file');
  assert.ok(found.some((n) => n.kind === 'url'));
  assert.equal(loadNotes(ws).length, 2);
});

test('tool observations record file paths and fetched/search URLs without a model call', () => {
  const ws = tmpWs();
  const touched = recordToolObservation(ws, {
    toolName: 'read',
    args: { file_path: 'publish/dsh-brain-route/index.js' },
    resultValue: {}, sid: 's1', region: 'work',
  });
  assert.equal(touched.length, 1);
  assert.equal(touched[0].kind, 'file');
  recordToolObservation(ws, {
    toolName: 'web_fetch', args: { url: 'https://example.com/page' },
    resultValue: { title: 'Example page', url: 'https://example.com/page' }, sid: 's1', region: 'work',
  });
  recordToolObservation(ws, {
    toolName: 'web_search', args: { queries: ['x'] },
    resultValue: { results: [{ url: 'https://example.org/result', title: 'A result' }] }, sid: 's1', region: 'work',
  });
  const notes = loadNotes(ws);
  assert.ok(notes.some((n) => n.kind === 'url' && n.url === 'https://example.com/page' && n.title === 'Example page'));
  assert.ok(notes.some((n) => n.kind === 'url' && n.url === 'https://example.org/result'));
});

test('pre-step injects one memory brief before the route snapshot; post-compaction it wakes', async () => {
  const ws = makeFixture();
  const meter = { contextPressure: () => ({ pressureTokens: 5000, contextWindow: 20000 }) };
  const { tools, events, runPreStep } = makeCtx({ meter });
  const sid = 'session-11111111-1111-1111-1111-111111111111';
  const agent = { session: { id: sid, header: { cwd: ws } } };
  const signal = new AbortController().signal;
  const u1 = { id: 'u1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '卖个萌先' }] };
  const hit = await runPreStep(agent, [u1], signal);
  assert.equal(hit.messages.length, 3);
  assert.equal(hit.messages[0].source.form, 'memory-brief');
  assert.equal(hit.messages[1].source.form, 'snapshot');
  assert.equal(hit.messages[2], u1);
  const brief = hit.messages[0].content[0].text;
  assert.match(brief, /^<brain-route>\nmemory brief · context 25% \(5\.0k\/20\.0k\) · auto-compact ~70%/);
  assert.match(brief, /tree: cute\(卖萌区\)/);
  assert.ok(brief.length <= 1500);
  assert.ok(hit.messages[1].content[0].text.startsWith('<brain-route>\nregion: cute'));

  const again = await runPreStep(agent, [u1], signal);
  assert.equal(again.messages.length, 1, 'same user message is not injected twice');

  // A successful compaction stores the pre-compaction focus and arms a wake.
  events[0]({ id: sid, header: { cwd: ws } }, { type: 'compaction/end', data: {} });
  assert.match(loadCard(ws, sid).wake.focus, /卖个萌先/);
  const u2 = { id: 'u2', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '然后呢' }] };
  const after = await runPreStep(agent, [u2], signal);
  const wakeMsg = after.messages.find((m) => m.source?.form === 'memory-brief');
  assert.ok(wakeMsg, 'wake brief is injected after compaction');
  assert.match(wakeMsg.content[0].text, /wake — context before the last compaction/);
  assert.equal(loadCard(ws, sid).wake, null, 'wake is consumed once');

  // The new note tool is registered and can save/search a path.
  const noteTool = tools.find((tool) => tool.name === 'brain_route_note');
  assert.ok(noteTool);
  const exec = { agent: { session: { id: sid, header: { cwd: ws } } } };
  const saved = await noteTool.execute({
    action: 'save', kind: 'file', path: 'router.js', summary: 'emoji 截断在这里修', tags: ['emoji'],
  }, exec);
  assert.equal(saved.ok, true);
  assert.match(saved.note.path, /router\.js$/);
  const searched = await noteTool.execute({ action: 'search', query: 'router.js emoji' }, exec);
  assert.ok(searched.notes.some((n) => n.kind === 'file' && /router\.js$/.test(n.path || '')));
  const listed = await noteTool.execute({ action: 'list', limit: 5 }, exec);
  assert.equal(listed.ok, true);
});

test('high context pressure auto-folds older region runs before the DSH auto-compact point', async () => {
  const ws = makeFixture();
  const meter = { contextPressure: () => ({ pressureTokens: 14000, contextWindow: 20000 }) };
  const { runPreStep } = makeCtx({ meter, autoFold: true });
  const sid = 'session-11111111-1111-1111-1111-111111111111';
  const userEvent = (text) => ({
    type: 'user/message',
    data: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] },
  });
  const assistantEvent = () => ({
    type: 'assistant/message', data: { role: 'assistant', content: [{ type: 'text', text: 'ok' }] },
  });
  const events = new Map([
    [0, userEvent('卖个萌先')], [1, assistantEvent()],
    [2, userEvent('debug router.js 的 emoji 截断 bug')], [3, assistantEvent()],
  ]);
  const calls = [];
  const session = {
    id: sid, header: { cwd: ws },
    surface: { nodes: [0, 1, 2, 3] },
    eventAt: (seq) => events.get(seq),
    append(type, data, opts) { calls.push({ type, data, opts }); return { seq: 100 + calls.length }; },
  };
  const u = { id: 'auto-fold-u1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '继续 debug router.js 的 emoji 截断' }] };
  const out = await runPreStep({ session }, [u]);
  assert.ok(calls.some((c) => c.type === 'compaction/prune'), 'prune protocol is recorded');
  const replace = calls.find((c) => c.type === 'user/message' && c.opts?.surfaceOp?.op === 'replace');
  assert.ok(replace, 'older region run is replaced with a pointer');
  assert.deepEqual(replace.opts.surfaceOp, { op: 'replace', startSeq: 0, endSeq: 1 });
  assert.ok(out.messages.some((m) => m.source?.form === 'memory-brief'));
});

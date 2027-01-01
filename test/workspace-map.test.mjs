import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { apply } from '../index.js';
import { renderMemoryBrief } from '../lib/memory-brief.js';
import {
  setCardRegion, recordUsage, upsertNote, loadNotes,
} from '../lib/memory-store.js';
import {
  recordWorkspaceFile, observeWorkspaceTool, loadWorkspaceMap, filesForRegion,
  markFilesRecalled, enrichMemoryTreeResult, syncWorkspaceMapMarkdown,
  seedWorkspaceMapFromNotes, hotRegionFiles, fileWeight, MAP_START, MAP_END,
} from '../lib/workspace-map.js';
import { buildIndex } from '../build-index.mjs';

const DAY = 86400000;
const SID = 'session-11111111-1111-1111-1111-111111111111';

function tmpWs(prefix = 'br-map-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}
function writeFile(ws, rel, text = 'x') {
  const p = path.join(ws, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, text, 'utf8');
  return p;
}
function makeCtx(opts = {}) {
  const pre = [], post = [], tools = [], events = [];
  const ctx = {
    logger: { warn() {}, info() {} },
    on(name, fn) {
      if (name === 'agent/pre-step') pre.push(fn);
      else if (name === 'tools/post-execute') post.push(fn);
      else if (name === 'session/event') events.push(fn);
      return () => {};
    },
    effect(fn) { return fn(); },
    tools: { register(tool) { tools.push(tool); return () => {}; } },
    get() { return null; },
  };
  apply(ctx, {
    maxChars: 900, memoryBrief: true, hotBias: false, autoBootstrap: false, autoFold: false,
    workspaceMap: true, ...opts,
  });
  const runPost = async (exec, result = { value: {} }) => {
    let next = async () => ({ kind: 'accept', content: [] });
    for (let i = post.length - 1; i >= 0; i -= 1) {
      const handler = post[i];
      const inner = next;
      next = () => handler(exec, result, inner);
    }
    return next();
  };
  const runPreStep = async (agent, messages) => {
    const payload = { agent, messages, step: 1, signal: new AbortController().signal, modelSelection: {} };
    let next = async () => ({ kind: 'enter', messages });
    for (let i = pre.length - 1; i >= 0; i -= 1) {
      const handler = pre[i];
      const inner = next;
      next = () => handler(payload, inner);
    }
    return next();
  };
  return { tools, runPost, runPreStep };
}
function execFor(ws, name, args) {
  return { name, arguments: args, agent: { session: { id: SID, header: { cwd: ws } } } };
}

test('file tool calls record produced/used files, attributes, region and sessions', async () => {
  const ws = tmpWs();
  writeFile(ws, 'src/a.js', 'export const a = 1;\n');
  writeFile(ws, '文档/b.md', '# b\n');
  setCardRegion(ws, SID, 'work', 'DSH / BR 插件');
  const { runPost } = makeCtx();

  await runPost(execFor(ws, 'write', { file_path: 'src/a.js', content: 'export const a = 1;\n' }));
  await runPost(execFor(ws, 'read', { file_path: '文档/b.md' }));

  const map = loadWorkspaceMap(ws);
  const a = map.files['src/a.js'];
  assert.ok(a, 'write path recorded');
  assert.equal(a.roles.produced, 1);
  assert.equal(a.regions.work.lastRole, 'produced');
  assert.equal(a.lastSubtopic, 'DSH / BR 插件');
  assert.ok(a.size > 0 && a.mtime > 0 && a.exists);
  assert.equal(a.sessions[0].sid, SID);
  const b = map.files['文档/b.md'];
  assert.ok(b, 'read path recorded');
  assert.equal(b.roles.used, 1);
  assert.equal(b.regions.work.lastRole, 'used');

  const md = fs.readFileSync(path.join(ws, '0_工作区地图.md'), 'utf8');
  assert.match(md, /BR:WORKSPACE-MAP:START/);
  assert.match(md, /src\/a\.js/);
  assert.match(md, /文档\/b\.md/);
  assert.match(md, /产出/);
  assert.match(md, /使用/);
});

test('apply_patch declares add/update roles; excluded/cache paths and URLs are ignored', () => {
  const ws = tmpWs();
  writeFile(ws, 'new.js', 'x');
  writeFile(ws, 'old.js', 'y');
  const touched = observeWorkspaceTool(ws, {
    toolName: 'apply_patch', args: { input: '*** Begin Patch\n*** Add File: new.js\n+x\n*** Update File: old.js\n-y\n*** End Patch' },
    region: 'work', sid: SID, now: Date.now(),
  });
  assert.equal(touched.length, 2);
  const map = loadWorkspaceMap(ws);
  assert.equal(map.files['new.js'].roles.produced, 1);
  assert.equal(map.files['old.js'].roles.edited, 1);
  assert.equal(recordWorkspaceFile(ws, { path: '.brain-route/memory/notes.json', role: 'used' }), null);
  assert.equal(recordWorkspaceFile(ws, { path: 'node_modules/pkg/index.js', role: 'used' }), null);
  assert.equal(recordWorkspaceFile(ws, { path: '../outside.txt', role: 'used' }), null);
  assert.deepEqual(observeWorkspaceTool(ws, { toolName: 'web_fetch', args: { url: 'https://example.com' }, region: 'work' }), []);
});

test('explicit note saves provide summaries/tags and workspace_map queries files', async () => {
  const ws = tmpWs();
  writeFile(ws, 'docs/design.md', '# design\n');
  writeFile(ws, '群星/舰船.md', '# 舰船\n');
  fs.mkdirSync(path.join(ws, '.memory-tree'), { recursive: true });
  fs.writeFileSync(path.join(ws, '.memory-tree', 'topics.json'), JSON.stringify({
    version: 1,
    regions: { work: [{ id: 'stellaris', title: '群星 mod', terms: ['群星', '舰船'] }] },
  }), 'utf8');
  setCardRegion(ws, SID, 'work', '群星 mod');
  const { tools } = makeCtx();
  const noteTool = tools.find((t) => t.name === 'brain_route_note');
  const mapTool = tools.find((t) => t.name === 'workspace_map');
  assert.ok(noteTool && mapTool);
  const exec = { agent: { session: { id: SID, header: { cwd: ws } } } };

  const saved = await noteTool.execute({
    action: 'save', kind: 'file', path: 'docs/design.md', summary: '工作区地图的设计说明', tags: ['设计'],
  }, exec);
  assert.equal(saved.ok, true);
  let map = loadWorkspaceMap(ws);
  assert.equal(map.files['docs/design.md'].roles.mentioned, 1);
  assert.equal(map.files['docs/design.md'].summary, '工作区地图的设计说明');
  assert.ok(map.files['docs/design.md'].tags.includes('设计'));

  await noteTool.execute({ action: 'save', kind: 'file', path: '群星/舰船.md', summary: '群星舰船资料' }, exec);
  map = loadWorkspaceMap(ws);
  assert.ok(map.files['群星/舰船.md'].topics.some((t) => t.id === 'work/stellaris' && t.candidate === true));

  const region = await mapTool.execute({ action: 'region', region: 'work', limit: 10 }, exec);
  assert.ok(region.files.some((f) => f.path === 'docs/design.md' && f.role === 'mentioned'));
  assert.ok(region.files.some((f) => f.path === '群星/舰船.md'));

  const topic = await mapTool.execute({ action: 'topic', topic: 'work/stellaris' }, exec);
  assert.equal(topic.candidateOnly, true);
  assert.ok(topic.files.some((f) => f.path === '群星/舰船.md'));

  const search = await mapTool.execute({ action: 'search', query: 'design' }, exec);
  assert.ok(search.files.some((f) => f.path === 'docs/design.md'));
  const stats = await mapTool.execute({ action: 'stats' }, exec);
  assert.ok(stats.totalFiles >= 2);
  const listed = await mapTool.execute({ action: 'list', limit: 5 }, exec);
  assert.ok(listed.files.length >= 2);
});

test('memory brief surfaces region files and marks only shown files recalled', () => {
  const ws = tmpWs();
  writeFile(ws, 'a.js', 'a');
  writeFile(ws, 'b.js', 'b');
  recordWorkspaceFile(ws, { path: 'a.js', role: 'produced', region: 'work', at: Date.now() });
  recordWorkspaceFile(ws, { path: 'b.js', role: 'used', region: 'work', at: Date.now() });
  const files = filesForRegion(ws, 'work', { limit: 4 });
  assert.equal(files.length, 2);

  const rendered = renderMemoryBrief({
    now: Date.now(), workspace: ws, taxonomy: { regions: [{ id: 'work', title: '工程区' }] },
    maxChars: 2000, pressure: null, region: 'work', regionFiles: files,
  });
  assert.match(rendered.text, /region files \(work; produced\/used by that memory\):/);
  assert.match(rendered.text, /a\.js \[produced\]/);
  assert.equal(rendered.meta.counts.regionFiles, 2);
  assert.deepEqual(new Set(rendered.meta.shownRegionFiles), new Set(['a.js', 'b.js']));

  markFilesRecalled(ws, ['a.js'], { kind: 'brief', at: Date.now() });
  const map = loadWorkspaceMap(ws);
  assert.equal(map.files['a.js'].recall.count, 1);
  assert.equal(map.files['a.js'].recall.kinds.brief, 1);
  assert.equal(map.files['b.js'].recall.count, 0);

  const tiny = renderMemoryBrief({
    now: Date.now(), workspace: ws, taxonomy: { regions: [{ id: 'work', title: '工程区' }] },
    maxChars: 320, pressure: null, region: 'work', regionFiles: files,
  });
  assert.ok(tiny.text.length <= 320);
  for (const p of tiny.meta.shownRegionFiles) assert.ok(['a.js', 'b.js'].includes(p));
});

test('regions set by routing feed the brief and increment recall on screen', async () => {
  const ws = tmpWs();
  writeFile(ws, 'src/a.js', 'export const a = 1;\n');
  const dir = path.join(ws, '记忆');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '2026-12-30_22222222.md'), [
    '# 会话 session-22222222-2222-2222-2222-222222222222', '',
    '**小悠**（2026/12/30 10:00:00）', '', '帮我给 router.js 加个 emoji 截断测试', '',
    '---', '', '**小汐**（2026/12/30 10:01:00）', '', '好的，记下来了。', '',
  ].join('\n'), 'utf8');
  buildIndex(ws);
  setCardRegion(ws, SID, 'work', 'DSH / BR 插件');
  const { runPost, runPreStep } = makeCtx({ workspaceMapMaxFiles: 100 });
  await runPost(execFor(ws, 'write', { file_path: 'src/a.js', content: 'x' }));
  const agent = { session: { id: SID, header: { cwd: ws } } };
  const u = { id: 'u-map', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '工程区里 src/a.js 这个文件是干啥的' }] };
  const out = await runPreStep(agent, [u]);
  const brief = out.messages.find((m) => m.source?.form === 'memory-brief');
  assert.ok(brief, 'memory brief injected');
  assert.match(brief.content[0].text, /region files \(work/);
  assert.match(brief.content[0].text, /src\/a\.js \[produced\]/);
  const before = loadWorkspaceMap(ws).files['src/a.js'];
  assert.ok(before.recall.count >= 1, 'shown region file marked as recalled');
});

test('memory_tree results attach files through real session ids and mark tree recall', () => {
  const ws = tmpWs();
  writeFile(ws, 'src/tree-file.js', 'x');
  recordWorkspaceFile(ws, {
    path: 'src/tree-file.js', role: 'used', region: 'work', sid: SID, at: Date.now() - 1000,
  });
  const tree = {
    nodes: {
      't:work:demo': { id: 't:work:demo', level: 'topic', region: 'work', title: 'demo', children: ['c:abc'] },
      'c:abc': {
        id: 'c:abc', level: 'chunk', region: 'work', title: 'chunk', parentId: 't:work:demo',
        source: { file: '2026-12-31_11111111.md' },
        raw: [{ file: '2026-12-31_11111111.md' }],
      },
    },
  };
  const searchResult = { hits: [{ id: 't:work:demo', level: 'topic', title: 'demo' }] };
  enrichMemoryTreeResult(ws, tree, searchResult);
  assert.ok(Array.isArray(searchResult.hits[0].files));
  assert.ok(searchResult.hits[0].files.some((f) => f.path === 'src/tree-file.js'));
  assert.equal(loadWorkspaceMap(ws).files['src/tree-file.js'].recall.kinds.tree, 1);

  const openResult = { id: 't:work:demo', level: 'topic', title: 'demo', children: [{ id: 'c:abc', level: 'chunk', title: 'chunk' }] };
  enrichMemoryTreeResult(ws, tree, openResult);
  assert.ok(openResult.children[0].files.some((f) => f.path === 'src/tree-file.js'));
  assert.ok(openResult.files.some((f) => f.path === 'src/tree-file.js'));
});

test('hot memory returns its files; seed imports notes; manual map content is preserved', async () => {
  const ws = tmpWs();
  writeFile(ws, 'hot.js', 'h');
  const file = path.join(ws, '0_工作区地图.md');
  fs.writeFileSync(file, '# 地图\n\n## 手写说明\n\n这块不动。\n\n' + MAP_START + '\nold\n' + MAP_END + '\n\n## 附录\n\n附录也不动。\n', 'utf8');
  recordWorkspaceFile(ws, { path: 'hot.js', role: 'used', region: 'work', at: Date.now() });
  const md = fs.readFileSync(file, 'utf8');
  assert.match(md, /这块不动。/);
  assert.match(md, /附录也不动。/);
  assert.match(md, /hot\.js/);
  assert.ok(!/old\n<!-- BR:WORKSPACE-MAP:END/.test(md));

  recordUsage(ws, 'work', Date.now(), 5);
  const hot = hotRegionFiles(ws, { now: Date.now(), mark: true });
  assert.ok(hot.length >= 1);
  assert.equal(hot[0].id, 'work');
  assert.ok(hot[0].files.some((f) => f.path === 'hot.js'));
  assert.equal(loadWorkspaceMap(ws).files['hot.js'].recall.kinds.hot, 1);

  const ws2 = tmpWs();
  writeFile(ws2, 'imported.js', 'i');
  upsertNote(ws2, {
    kind: 'file', path: 'imported.js', summary: '旧笔记导入', tags: ['导入'], region: 'work',
    auto: true, source: 'read', lastSid: SID, lastTool: 'read', lastSeenAt: Date.now(),
  });
  assert.equal(loadNotes(ws2).length, 1);
  const count = seedWorkspaceMapFromNotes(ws2);
  assert.equal(count, 1);
  const imported = loadWorkspaceMap(ws2).files['imported.js'];
  assert.equal(imported.roles.used, 1);
  assert.equal(imported.summary, '旧笔记导入');
  syncWorkspaceMapMarkdown(ws2);
  assert.match(fs.readFileSync(path.join(ws2, '0_工作区地图.md'), 'utf8'), /imported\.js/);
});

test('workspace map can be disabled without breaking notes or routing', async () => {
  const ws = tmpWs();
  writeFile(ws, 'x.js', 'x');
  const { tools, runPost } = makeCtx({ workspaceMap: false });
  assert.equal(tools.some((t) => t.name === 'workspace_map'), false);
  await runPost(execFor(ws, 'write', { file_path: 'x.js', content: 'x' }));
  assert.equal(fs.existsSync(path.join(ws, '.brain-route', 'memory', 'workspace-map.json')), false);
  assert.equal(fs.existsSync(path.join(ws, '0_工作区地图.md')), false);
  assert.equal(loadNotes(ws).length, 1, 'working notebook still records files');
});

test('file weight rises with use, decays when unused, and orders the brief by weight', () => {
  const ws = tmpWs();
  for (const f of ['old.js', 'fresh.js', 'often.js']) writeFile(ws, f, f);
  const now = Date.now();
  recordWorkspaceFile(ws, { path: 'old.js', role: 'used', region: 'work', at: now - 10 * DAY });
  recordWorkspaceFile(ws, { path: 'fresh.js', role: 'used', region: 'work', at: now });
  for (let i = 0; i < 4; i += 1) {
    recordWorkspaceFile(ws, { path: 'often.js', role: 'used', region: 'work', at: now - i * 1000 });
  }
  const files = filesForRegion(ws, 'work', { limit: 10, now });
  const order = files.map((f) => f.path);
  assert.deepEqual(order, ['often.js', 'fresh.js', 'old.js']);
  const map = loadWorkspaceMap(ws);
  assert.ok(fileWeight(map.files['often.js'], { now }) > fileWeight(map.files['fresh.js'], { now }));
  assert.ok(fileWeight(map.files['fresh.js'], { now }) > fileWeight(map.files['old.js'], { now }));

  const freshNow = fileWeight(map.files['fresh.js'], { now });
  const freshLater = fileWeight(map.files['fresh.js'], { now: now + 7 * DAY });
  assert.ok(freshLater < freshNow);
  assert.ok(Math.abs(freshLater / freshNow - 0.5) < 0.01, '7-day default half-life halves the weight');

  const beforeRecall = fileWeight(loadWorkspaceMap(ws).files['fresh.js'], { now });
  markFilesRecalled(ws, ['fresh.js'], { kind: 'brief', at: now });
  const afterRecall = fileWeight(loadWorkspaceMap(ws).files['fresh.js'], { now });
  assert.ok(afterRecall > beforeRecall, 'memory recall adds file-use weight');

  const brief = renderMemoryBrief({
    now, workspace: ws, taxonomy: { regions: [{ id: 'work', title: '工程区' }] },
    maxChars: 2000, pressure: null, region: 'work',
    regionFiles: filesForRegion(ws, 'work', { limit: 4, now }),
  });
  assert.ok(brief.text.indexOf('often.js') < brief.text.indexOf('fresh.js'));
  assert.ok(brief.text.indexOf('fresh.js') < brief.text.indexOf('old.js'));
});

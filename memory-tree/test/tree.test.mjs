import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildMemoryTree, searchTree, openNode, sourceStampFor, cleanText, treePath, parseExportFile } from '../lib/tree.js';
import { apply } from '../index.js';

const FILE = '2026-01-01_abcd1234.md';

const FIXTURE = [
  { who: 'Alice', when: '2026-01-01 10:00:00', text: '我们来做缓存方案的对比。', label: null },
  { who: 'Bob', when: '2026-01-01 10:01:00', text: '结论：读多用本地缓存，批量写入用队列。', label: 'work' },
  { who: 'Alice', when: '2026-01-01 10:02:00', text: '那就先按这个方案做。', label: 'work' },
  { who: 'Bob', when: '2026-01-01 10:03:00', text: '缓存实现完成，后面按这套来。', label: 'work' },
  { who: 'Alice', when: '2026-01-01 10:04:00', text: '记住：压测结果只是估算，不代表线上数据。', label: 'lessons' },
  { who: 'Bob', when: '2026-01-01 10:05:00', text: '明白，之后评估先看延迟和成本。', label: 'budget' },
  { who: 'Alice', when: '2026-01-01 10:06:00', text: '现在去整理发布清单，别动生产数据库。', label: 'daily' },
  { who: 'Bob', when: '2026-01-01 10:07:00', text: '发布流程已暂停，等你确认。', label: 'daily' },
  { who: 'Alice', when: '2026-01-01 15:00:00', text: '晚上继续整理清单，跑完再汇报。', label: 'daily' },
  { who: 'Bob', when: '2026-01-01 15:01:00', text: '已经恢复，仍保持只读。', label: 'daily' },
];

function makeWorkspace(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-memory-tree-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, '记忆'), { recursive: true });
  fs.mkdirSync(path.join(dir, '.brain-route'), { recursive: true });
  fs.mkdirSync(path.join(dir, '.memory-tree'), { recursive: true });
  const parts = [];
  for (const m of FIXTURE) parts.push(`**${m.who}**（${m.when}）`, '', m.text, '', '---', '');
  parts.push('**Alice**（2026-01-01 15:02:00）', '', '<system-reminder>hidden</system-reminder>', '', '---', '');
  parts.push('**Alice**（2026-01-01 15:03:00）', '', 'Time sampled while preparing turn 8, step 1: 2026-01-01T15:03:00+08:00[Asia/Shanghai]', '', '---', '');
  fs.writeFileSync(path.join(dir, '记忆', FILE), parts.join('\n'), 'utf8');
  const entries = FIXTURE.filter((m) => m.label).map((m) => ({
    file: FILE,
    who: m.who,
    when: m.when,
    text: m.text,
    label: m.label,
    regions: [m.label],
    importance: m.label === 'lessons' ? 0.95 : 0.6,
  }));
  fs.writeFileSync(
    path.join(dir, '.brain-route', 'index.json'),
    JSON.stringify({ version: 1, builtAt: '2026-01-01T02:00:00.000Z', entries }),
    'utf8',
  );
  fs.writeFileSync(
    path.join(dir, '.memory-tree', 'topics.json'),
    JSON.stringify({
      version: 1,
      regions: {
        work: [
          { id: 'cache', title: '缓存方案', terms: ['缓存', '本地缓存', '队列'] },
          { id: 'deploy', title: '发布流程', terms: ['发布', '清单'] },
          { id: 'nothing', title: '不存在的主题', terms: ['完全不存在的词'] },
        ],
        daily: [{ id: 'maintenance', title: '清理与暂停', terms: ['整理', '暂停'] }],
        lessons: [{ id: 'measure', title: '测量与估算', terms: ['记住', '估算'] }],
        budget: [{ id: 'latency-cost', title: '延迟与成本', terms: ['延迟', '成本'] }],
      },
    }),
    'utf8',
  );
  return dir;
}

test('bundled topic seed ships no user topics', () => {
  const seed = JSON.parse(fs.readFileSync(new URL('../topics.seed.json', import.meta.url), 'utf8'));
  assert.deepEqual(seed.regions, {});
});

test('cleanText removes harness envelopes but keeps real user text', () => {
  assert.equal(cleanText('前文 <system-reminder>隐藏</system-reminder> 后文'), '前文 后文');
  assert.equal(cleanText('<brain-route>旧注入</brain-route>'), '');
});

test('parser only treats timestamped speaker lines as messages', (t) => {
  const workspace = makeWorkspace(t);
  const file = '2026-01-02_deadbeef.md';
  fs.writeFileSync(
    path.join(workspace, '记忆', file),
    '**Alice**（2026/01/02 09:00:00）\n\n第一句\n**Public**（不是时间）\n**Bob**（2026/01/02 09:00:01）\n\n第二句\n',
    'utf8',
  );
  const parsed = parseExportFile(path.join(workspace, '记忆', file), file);
  assert.equal(parsed.length, 2);
  assert.ok(parsed[0].text.includes('Public'));
  assert.equal(parsed[1].when, '2026/01/02 09:00:01');
});

test('builds region → topic → evidence cards with raw pointers and labels', async (t) => {
  const workspace = makeWorkspace(t);
  const { tree, path: out } = await buildMemoryTree(workspace, { refreshLabels: false });
  assert.equal(out, treePath(workspace));
  assert.equal(tree.version, 2);
  assert.equal(tree.stats.files, 1);
  assert.equal(tree.stats.messages, FIXTURE.length);
  assert.ok(tree.stats.topics >= 1);
  assert.equal(tree.stats.events, undefined);
  assert.ok(tree.stats.chunks >= 3);
  assert.ok(tree.regions.includes('r:work'));
  assert.ok(tree.regions.includes('r:daily'));
  assert.ok(tree.regions.includes('r:lessons'));
  assert.ok(tree.regions.includes('r:budget'));

  const work = tree.nodes['r:work'];
  assert.equal(work.level, 'region');
  assert.ok(work.children.length >= 1);

  assert.ok(work.children.every((id) => tree.nodes[id].level === 'topic'));
  const topic = Object.values(tree.nodes).find((n) => n.level === 'topic' && n.parentId === 'r:work');
  assert.ok(topic);
  assert.ok(topic.children.length >= 1);
  assert.ok(topic.weight >= 1);
  assert.ok(topic.title.length > 0 && topic.cue.length > 0);

  const chunk = tree.nodes[topic.children[0]];
  assert.equal(chunk.level, 'chunk');
  assert.match(chunk.source.path, /^记忆\/2026-01-01_abcd1234\.md$/);
  assert.ok(chunk.raw.length > 0);
  assert.ok(chunk.raw.every((r) => r.hash && r.ordinal >= 0 && r.line > 0));
});

test('open descends and returns original messages with file line pointers', async (t) => {
  const workspace = makeWorkspace(t);
  const { tree } = await buildMemoryTree(workspace, { refreshLabels: false });
  const region = openNode(tree, workspace, 'r:work');
  assert.equal(region.level, 'region');
  assert.ok(region.children.every((c) => c.level === 'topic'));

  const topicId = region.children[0].id;
  const topic = openNode(tree, workspace, topicId);
  assert.equal(topic.level, 'topic');
  assert.ok(topic.children.length > 0);
  assert.ok(topic.children.every((c) => c.level === 'chunk'));

  const chunkId = topic.children[0].id;
  const chunk = openNode(tree, workspace, chunkId);
  assert.equal(chunk.level, 'chunk');
  assert.ok(chunk.messages.length > 0);
  assert.ok(chunk.messages.every((m) => m.who && m.when && Number.isInteger(m.line) && m.text));
  assert.ok(chunk.messages.some((m) => m.text.includes('缓存') || m.text.includes('队列')));

  assert.throws(() => openNode(tree, workspace, 'c:missing'), /unknown card id/);
});

test('search returns ranked cards and empty query returns the region directory', async (t) => {
  const workspace = makeWorkspace(t);
  const { tree } = await buildMemoryTree(workspace, { refreshLabels: false });
  const directory = searchTree(tree, '');
  assert.equal(directory.mode, 'directory');
  assert.ok(directory.regions.some((r) => r.id === 'r:work'));

  const hits = searchTree(tree, '缓存 本地缓存');
  assert.equal(hits.mode, 'search');
  assert.ok(hits.hits.length > 0);
  assert.ok(hits.hits.some((h) => `${h.title} ${h.cue} ${h.matched || ''} ${(h.keywords || []).join(' ')}`.includes('缓存')));
  assert.ok(hits.hits.every((h) => ['topic', 'chunk'].includes(h.level) && h.id && typeof h.score === 'number'));

  const none = searchTree(tree, 'zzzzzzzznotfound');
  assert.deepEqual(none.hits, []);
});

test('tree ids and source stamp are stable for unchanged sources', async (t) => {
  const workspace = makeWorkspace(t);
  const first = await buildMemoryTree(workspace, { refreshLabels: false });
  const stamp = sourceStampFor(workspace);
  const second = await buildMemoryTree(workspace, { refreshLabels: false });
  assert.equal(first.tree.sourceStamp, stamp);
  assert.equal(second.tree.sourceStamp, stamp);
  assert.deepEqual(Object.keys(first.tree.nodes).sort(), Object.keys(second.tree.nodes).sort());
});

test('navigation cues prefer readable prose over raw markdown tables', async (t) => {
  const workspace = makeWorkspace(t);
  const file = '2026-02-01_feedbeef.md';
  fs.writeFileSync(
    path.join(workspace, '记忆', file),
    [
      '**Alice**（2026/02/01 10:00:00）',
      '',
      '| 项目 | 值 |',
      '| --- | --- |',
      '| 甲 | 乙 |',
      '| 丙 | 丁 |',
      '',
      '**Bob**（2026/02/01 10:01:00）',
      '',
      '结论：这张卡记住缓存方案，默认继续带本地缓存。',
      '',
    ].join('\n'),
    'utf8',
  );
  const { tree } = await buildMemoryTree(workspace, { refreshLabels: false });
  const chunk = Object.values(tree.nodes).find((n) => n.level === 'chunk' && n.cue.includes('本地缓存'));
  assert.ok(chunk);
  assert.ok(!chunk.title.startsWith('|'));
  assert.ok(!chunk.cue.startsWith('|'));
});

test('memory_tree tool searches and opens through the current host workspace', async (t) => {
  const workspace = makeWorkspace(t);
  const { tree } = await buildMemoryTree(workspace, { refreshLabels: false });
  const chunk = Object.values(tree.nodes).find((n) => n.level === 'chunk');
  let registered = null;
  apply({
    effect(fn) {
      fn();
    },
    tools: {
      register(tool) {
        registered = tool;
        return () => {};
      },
    },
  }, { autoRefresh: false });
  assert.ok(registered);
  assert.equal(registered.name, 'memory_tree');
  const result = await registered.execute(
    { action: 'search', query: '缓存' },
    { host: { cwd: workspace } },
  );
  assert.equal(result.mode, 'search');
  assert.ok(result.hits.length > 0);
  const raw = await registered.execute(
    { action: 'open', id: chunk.id },
    { host: { cwd: workspace } },
  );
  assert.equal(raw.level, 'chunk');
  assert.ok(raw.messages.length > 0);
});

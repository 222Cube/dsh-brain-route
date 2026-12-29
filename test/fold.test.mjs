import test from 'node:test';
import assert from 'node:assert/strict';
import { selectFoldRange, regionRuns } from '../lib/fold.js';

// Toy taxonomy only: neutral project names for exercising the fold mechanics.
const taxonomy = {
  version: 1,
  regions: [
    {
      id: 'work',
      title: 'Work',
      keywords: ['compile', 'compiler', 'parser', 'debug', 'code', 'database', 'query', 'deploy', 'design', 'test', 'migration'],
      subtopics: [
        { id: 'compiler', title: 'Compiler', keywords: ['compiler', 'parser'] },
        { id: 'database', title: 'Database', keywords: ['database', 'query'] },
      ],
    },
    { id: 'casual', title: 'Casual', keywords: ['coffee', 'weekend', 'music'] },
  ],
};

function makeSession(events) {
  const map = new Map(events.map((e, i) => [i, e]));
  return {
    surface: { nodes: events.map((_, i) => i) },
    eventAt: (seq) => map.get(seq),
  };
}
const sys = (text) => ({ type: 'system/message', data: { content: [{ type: 'text', text }] } });
const user = (text, kind = 'user') => ({
  type: 'user/message',
  data: { source: { kind }, content: [{ type: 'text', text }] },
});
const assistant = (text) => ({
  type: 'assistant/message',
  data: { message: { role: 'assistant', content: [{ type: 'text', text }] } },
});

test('selectFoldRange keeps the current region run and folds the older runs', () => {
  const session = makeSession([
    sys('system'),
    user('design a database query'), assistant('sure'),
    user('coffee and music this weekend'), assistant('nice'),
    user('deploy the database query'), assistant('started'),
  ]);
  const runs = regionRuns(session, taxonomy);
  assert.deepEqual(runs.map((r) => r.region), ['work/database', 'casual', 'work/database']);
  const picked = selectFoldRange(session, taxonomy);
  assert.equal(picked.ok, true);
  assert.equal(picked.compacted, 4);
  assert.equal(picked.startSeq, 1);
  assert.equal(picked.endSeq, 4);
  assert.equal(picked.keptFromSeq, 5);
  assert.equal(picked.currentRegion, 'work/database');
});

test('work is coarse and its subtopics split project runs', () => {
  const session = makeSession([
    user('debug the parser compiler'), assistant('ok'),
    user('test the database query'), assistant('running'),
  ]);
  const runs = regionRuns(session, taxonomy);
  assert.deepEqual(runs.map((r) => r.region), ['work/compiler', 'work/database']);
  const picked = selectFoldRange(session, taxonomy);
  assert.equal(picked.startSeq, 0);
  assert.equal(picked.endSeq, 1);
  assert.equal(picked.keptFromSeq, 2);
  assert.equal(picked.currentRegion, 'work/database');
});

test('injected snapshot before the real user message stays with the previous run', () => {
  const session = makeSession([
    sys('system'),
    user('debug the parser compiler'), assistant('ok'),
    user('<brain-route>work snapshot</brain-route>', 'brain-route'),
    user('coffee and music'), assistant('sure'),
  ]);
  const picked = selectFoldRange(session, taxonomy);
  assert.equal(picked.startSeq, 1);
  assert.equal(picked.endSeq, 3);
  assert.equal(picked.keptFromSeq, 4);
  assert.equal(picked.currentRegion, 'casual');
});

test('nothing to fold when the whole session is one region run', () => {
  const session = makeSession([
    sys('system'),
    user('debug the parser compiler'), assistant('ok'),
    user('continue compiler work'), assistant('continuing'),
  ]);
  const picked = selectFoldRange(session, taxonomy);
  assert.equal(picked.ok, true);
  assert.equal(picked.compacted, 0);
  assert.equal(picked.reason, 'nothing-before-current-region');
});

test('short unknown turns inherit the previous region', () => {
  const session = makeSession([
    user('coffee and music'), assistant('sure'),
    user('ok'), assistant('yes'),
  ]);
  const runs = regionRuns(session, taxonomy);
  assert.equal(runs.length, 1);
  assert.equal(runs[0].region, 'casual');
});

test('generic work messages inherit the active work subtopic', () => {
  const session = makeSession([
    user('debug the parser compiler'), assistant('ok'),
    user('deploy and test'), assistant('sure'),
  ]);
  const runs = regionRuns(session, taxonomy);
  assert.deepEqual(runs.map((r) => r.region), ['work/compiler']);
});

test('BR-owned subtopics split runs for any coarse region, not only work', () => {
  const mathTaxonomy = {
    version: 1,
    regions: [
      {
        id: 'math', title: 'Math', keywords: ['study'],
        subtopics: [
          { id: 'algebra', title: 'Algebra', keywords: ['algebra', 'equation'] },
          { id: 'geometry', title: 'Geometry', keywords: ['geometry', 'triangle'] },
        ],
      },
      { id: 'casual', title: 'Casual', keywords: ['coffee'] },
    ],
  };
  const session = makeSession([
    user('study algebra equation'), assistant('ok'),
    user('coffee'), assistant('sure'),
    user('study geometry triangle'), assistant('done'),
  ]);
  const runs = regionRuns(session, mathTaxonomy);
  assert.deepEqual(runs.map((r) => r.region), ['math/algebra', 'casual', 'math/geometry']);
  const picked = selectFoldRange(session, mathTaxonomy);
  assert.equal(picked.startSeq, 0);
  assert.equal(picked.endSeq, 3);
  assert.equal(picked.keptFromSeq, 4);
  assert.equal(picked.currentRegion, 'math/geometry');
});

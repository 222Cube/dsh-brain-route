// Event extraction + local clustering for personal region discovery
// (no model call, dependency-free, deterministic given a fixed event set).
// Input: mixed sessions from 记忆/*.md + .brain-route/session-types.json.
// Output: candidate taxonomy / BR-owned subtopics. Candidates are NEVER
// auto-installed; only first-run auto-bootstrap may write a personal taxonomy
// (lib/auto-bootstrap.js). A reviewed workspace .brain-route/taxonomy.json is
// the active source; the bundled taxonomy.json is only a seed.

import fs from 'node:fs';
import path from 'node:path';
import { safeSlice, tokenize } from './router.js';
import { parseSessionFile, STOP_WORDS } from './simple-lane.js';

export const DISCOVERY_STOP = new Set([
  ...STOP_WORDS,
  '一句', '句话', '出来', '的是', '直接', '自己', '时间', '两个', '下一', '一条', '一步', '这是', '结果', '结构',
  '只有', '不要', '不能', '同一', '结论', '三个', '了一', '你的', '它的', '这一', '这条', '我的', '说明', '一次', '为什',
  '来的', '有一', '是这', '起来', '的时', '下来', '里的', '的那', '第一', '的一', '分钟', '方向', '本身', '个数', '把这',
  '变成', '不用', '在这', '这些', '唯一', '是我', '只能', '我把', '有没', '一点', '还没', '形式', '位置', '确认', '给出',
  '标准', '真正', '是不', '都是', '那一', '上的', '内容', '要我', '好了', '部分', '清楚', '到的', '这次', '关系', '不会',
  '正好', '解释', '它是', '最后', '可以', '不是', '一个', '这个', '那个', '我们', '你们', '他们', '以及', '或者', '就是',
]);

const ACTION_RULES = [
  ['ask', /[?？]|怎么|为什么|如何|哪|能不能|是否/],
  ['decide', /决定|就定|选了|同意|就这样|用.+吧/],
  ['edit', /改|修|写|实现|加上|改成|删|做|跑|测试|执行|提交|commit|push|release|部署/],
  ['report', /完成|成功|通过|结果|好了|搞定/],
];

/** Coarse action cue for an event window: ask / decide / edit / report / note. */
export function actionOf(text) {
  for (const [name, re] of ACTION_RULES) if (re.test(text)) return name;
  return 'note';
}

/**
 * Extract event candidates from sessions marked mixed in session-types.json.
 * An event is a small window of conversation (default 12 messages, stride 6),
 * not a single message, so questions and answers stay together.
 */
export function extractEventCandidates(workspace, reportFile = path.join(workspace, '.brain-route', 'session-types.json'), { chunk = 12, stride = 6 } = {}) {
  let report;
  try { report = JSON.parse(fs.readFileSync(reportFile, 'utf8')); } catch { return { events: [], sessions: [] }; }
  const mixed = (report.sessions || []).filter((s) => s.type === 'mixed');
  const events = [];
  const sessions = [];
  for (const s of mixed) {
    let raw;
    try { raw = fs.readFileSync(path.join(workspace, '记忆', s.file), 'utf8'); } catch { continue; }
    const parsed = parseSessionFile(raw);
    const msgs = parsed.messages.filter((m) => m.text.length >= 4 && !/^\[SCHEDULE REMINDER BATCH\]/i.test(m.text));
    const speakers = new Set(msgs.map((x) => x.who));
    sessions.push(s.file);
    for (let start = 0; start < msgs.length; start += stride) {
      const group = msgs.slice(start, start + chunk);
      if (group.length < 2) break;
      const counts = new Map();
      for (const m of group) {
        for (const t of new Set(tokenize(m.text))) {
          if (t.length < 2 || /^\d+$/.test(t) || DISCOVERY_STOP.has(t) || speakers.has(t)) continue;
          counts.set(t, (counts.get(t) || 0) + 1);
        }
      }
      const tokens = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 40).map(([t]) => t);
      if (tokens.length < 3) continue;
      events.push({
        id: `ev-${events.length + 1}`, file: s.file, i: start, who: group[0].who, when: group[0].when,
        action: actionOf(group.map((m) => m.text).join(' ')), text: safeSlice(group.map((m) => m.text).join(' '), 400), tokens,
      });
    }
  }
  return { events, sessions };
}

/** Deterministic LCG for reproducible k-means seeding (no Math.random). */
function rngFrom(seed) {
  let s = seed >>> 0;
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
}

/** Build the shared TF-IDF vocabulary: drop hapax terms and overly common ones. */
function topIdfTerms(events, { minDf = 2, maxTerms = 300 } = {}) {
  const n = events.length;
  const df = new Map();
  for (const ev of events) for (const t of new Set(ev.tokens || [])) df.set(t, (df.get(t) || 0) + 1);
  const maxDf = Math.max(20, Math.floor(n * 0.25));
  const terms = [...df.entries()]
    .filter(([t, c]) => c >= minDf && c <= maxDf && t.length >= 2 && !/^\d+$/.test(t) && !DISCOVERY_STOP.has(t))
    .sort((a, b) => b[1] - a[1])
    .slice(0, maxTerms)
    .map(([t, c]) => ({ t, df: c, idf: Math.log(1 + (n - c + 0.5) / (c + 0.5)) }));
  return { terms, df, n };
}

/** Simple deterministic spherical k-means over sparse TF-IDF event vectors. */
export function clusterEvents(events, { k = 0, maxIter = 25 } = {}) {
  const n = events.length;
  if (n < 2) return { k: 0, clusters: [], vocabulary: [], stats: { events: n, clustered: 0 } };
  const { terms, df, n: docsN } = topIdfTerms(events);
  if (terms.length < 2) return { k: 0, clusters: [], vocabulary: [], stats: { events: n, clustered: 0 } };
  const ti = new Map(terms.map((x, i) => [x.t, i]));
  const docs = [];
  for (const ev of events) {
    const toks = [...new Set(ev.tokens || [])].filter((t) => ti.has(t));
    if (toks.length < 2) continue;
    const sparse = toks.map((t) => [ti.get(t), terms[ti.get(t)].idf]);
    const norm = Math.sqrt(sparse.reduce((s, [, w]) => s + w * w, 0));
    docs.push({ ev, sparse: sparse.map(([i, w]) => [i, w / norm]) });
  }
  if (docs.length < 2) return { k: 0, clusters: [], vocabulary: terms, stats: { events: n, clustered: docs.length } };
  const D = terms.length;
  const kk = Math.max(2, Math.min(docs.length, k || Math.max(3, Math.min(12, Math.round(Math.sqrt(docs.length / 16))))));
  const rand = rngFrom(0x51ed270b);
  const cos = (sparse, centroid) => { let s = 0; for (const [i, w] of sparse) s += w * centroid[i]; return s; };
  const centers = [];
  // k-means++ style seeding.
  const first = docs[Math.floor(rand() * docs.length)];
  centers.push(first.sparse);
  const c0 = new Float64Array(D); for (const [i, w] of centers[0]) c0[i] = w;
  centers[0] = c0;
  while (centers.length < kk) {
    const d2 = docs.map((d) => {
      let best = -1;
      for (const c of centers) best = Math.max(best, cos(d.sparse, c));
      return Math.max(0, 1 - best) ** 2;
    });
    const total = d2.reduce((a, b) => a + b, 0);
    if (total <= 0) break;
    let r = rand() * total; let pick = 0;
    for (let i = 0; i < d2.length; i += 1) { r -= d2[i]; if (r <= 0) { pick = i; break; } }
    const c = new Float64Array(D); for (const [i, w] of docs[pick].sparse) c[i] = w; centers.push(c);
  }
  const K = centers.length;
  const assign = new Int32Array(docs.length).fill(-1);
  for (let iter = 0; iter < maxIter; iter += 1) {
    let changed = 0;
    for (let d = 0; d < docs.length; d += 1) {
      let best = 0, bv = -Infinity;
      for (let c = 0; c < K; c += 1) { const v = cos(docs[d].sparse, centers[c]); if (v > bv) { bv = v; best = c; } }
      if (assign[d] !== best) { assign[d] = best; changed += 1; }
    }
    const sums = Array.from({ length: K }, () => new Float64Array(D));
    for (let d = 0; d < docs.length; d += 1) for (const [i, w] of docs[d].sparse) sums[assign[d]][i] += w;
    for (let c = 0; c < K; c += 1) {
      const norm = Math.sqrt(sums[c].reduce((s, x) => s + x * x, 0));
      if (norm > 0) for (let i = 0; i < D; i += 1) centers[c][i] = sums[c][i] / norm;
    }
    if (!changed) break;
  }
  const clusters = [];
  for (let c = 0; c < K; c += 1) {
    const members = docs.map((d, i) => ({ d, i })).filter(({ i }) => assign[i] === c);
    if (!members.length) continue;
    const termsScore = terms.map((x, i) => ({ t: x.t, w: centers[c][i] || 0 })).sort((a, b) => b.w - a.w).slice(0, 12);
    const membersSorted = [...members].sort((a, b) => cos(b.d.sparse, centers[c]) - cos(a.d.sparse, centers[c]));
    clusters.push({
      id: `auto-${c + 1}`, size: members.length,
      topTerms: termsScore.map((x) => x.t),
      keywords: termsScore.filter((x) => x.w > 0).map((x) => x.t).slice(0, 10),
      title: termsScore.slice(0, 3).map((x) => x.t).join(' · '),
      title_en: termsScore.slice(0, 3).map((x) => x.t).join(' · '),
      halfLifeDays: 30,
      exemplars: membersSorted.slice(0, 2).map(({ d }) => ({ when: d.ev.when, who: d.ev.who, text: safeSlice(d.ev.text, 160), file: d.ev.file })),
      members: members.map(({ d }) => d.ev.id),
    });
  }
  clusters.sort((a, b) => b.size - a.size);
  return {
    k: clusters.length, centers, clusters, vocabulary: terms.map((x) => x.t),
    stats: { events: n, clustered: docs.length, vocabulary: terms.length, requestedK: kk },
  };
}

export const SUBTOPIC_MIN_EVENTS = 12;
export const SUBTOPIC_MAX_PER_REGION = 6;

/**
 * One finer BR-owned layer inside a coarse region: cluster only that region's
 * events and keep reviewable, raw-term subtopics. Local, deterministic, no LLM.
 */
export function buildSubtopicsForEvents(events, { k = 0 } = {}) {
  const n = Array.isArray(events) ? events.length : 0;
  if (n < SUBTOPIC_MIN_EVENTS) return [];
  const requested = k || Math.max(2, Math.min(
    SUBTOPIC_MAX_PER_REGION,
    Math.round(Math.sqrt(n / 8)),
  ));
  const result = clusterEvents(events, { k: requested });
  if (result.k < 2) return [];
  const minSize = Math.max(2, Math.ceil(n * 0.06));
  const clusters = result.clusters.filter((c) => c.size >= minSize).slice(0, SUBTOPIC_MAX_PER_REGION);
  if (clusters.length < 2) return [];
  return clusters.map((c, i) => ({
    id: `sub-${i + 1}`,
    title: c.title || c.topTerms.slice(0, 3).join(' · ') || `sub-${i + 1}`,
    keywords: (c.keywords.length ? c.keywords : c.topTerms).slice(0, 10),
    size: c.size,
    needsReview: true,
    generatedBy: 'br-bootstrap-kmeans',
  }));
}

/**
 * Build a full candidate taxonomy from events: coarse k-means clusters, each with
 * optional reviewable subtopics (opts.subtopics=false disables; opts.subtopicK
 * overrides per-region k). Never writes files; see discoverTaxonomy().
 */
export function buildCandidateTaxonomy(events, opts = {}) {
  const res = clusterEvents(events, opts);
  const eventById = new Map((events || []).map((ev) => [ev.id, ev]));
  const regions = res.clusters.map((c) => {
    const memberEvents = (c.members || []).map((id) => eventById.get(id)).filter(Boolean);
    const subtopics = opts.subtopics === false
      ? []
      : buildSubtopicsForEvents(memberEvents, { k: opts.subtopicK || 0 });
    return {
      id: c.id, title: c.title || c.id, title_en: c.title_en || c.title || c.id,
      halfLifeDays: c.halfLifeDays, size: c.size, keywords: c.keywords.length ? c.keywords : c.topTerms, exemplars: c.exemplars,
      ...(subtopics.length ? { subtopics } : {}),
    };
  });
  return {
    version: 1, kind: 'candidate', generatedAt: new Date().toISOString(), method: 'local-event-kmeans-v0.6',
    source: 'mixed sessions from session-types.json',
    stats: {
      ...res.stats,
      clusterSizes: res.clusters.map((c) => c.size),
      subtopics: regions.reduce((sum, region) => sum + (region.subtopics?.length || 0), 0),
    },
    note: 'candidate only — review names/keywords before replacing taxonomy.json',
    regions,
  };
}

/** Run extraction + candidate build and write only taxonomy.candidate.json (never active). */
export function discoverTaxonomy(workspace, { outFile = path.join(workspace, '.brain-route', 'taxonomy.candidate.json'), k = 0 } = {}) {
  const { events, sessions } = extractEventCandidates(workspace);
  const candidate = buildCandidateTaxonomy(events, { k });
  candidate.stats.sessions = sessions.length;
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, JSON.stringify(candidate, null, 1), 'utf8');
  return candidate;
}

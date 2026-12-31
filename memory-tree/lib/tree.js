// SPDX-License-Identifier: MIT
// dsh-memory-tree — deterministic layered memory cards over 记忆/*.md.
//
// The tree is deliberately navigation-first:
//   region card -> topic card -> evidence chunk -> original exported messages
// Cards carry search cues plus stable child pointers. Raw exports remain the
// source of truth; the tree never replaces or edits them.

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { safeSlice } from '../../lib/text-utils.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const TREE_REL = path.join('.memory-tree', 'tree.json');
export const TREE_VERSION = 2;
const CHUNK_CACHE_VERSION = 1;
// One taxonomy for the whole bundle: BR's root taxonomy.json is the single
// source of truth; memory-tree no longer keeps its own copy.
const TAXONOMY_SEED = path.join(HERE, '..', '..', 'taxonomy.json');
const TOPIC_SEED = path.join(HERE, '..', 'topics.seed.json');
const DAY = 86400000;
const EXPORT_RE = /^\d{4}-\d{2}-\d{2}_[0-9a-f]{8}\.md$/i;
const DEFAULT_SEGMENT_GAP_MS = 3 * 60 * 60 * 1000;
const CHUNK_MAX_MESSAGES = 6;
const CHUNK_MAX_CHARS = 1300;
const TOPIC_MIN_SIMILARITY = 0.14;
const TOPIC_VECTOR_TERMS = 40;
const TOPIC_MAX_PER_REGION = 24;
const RAW_MAX_CHARS = 6000;
const RAW_MAX_MESSAGE_CHARS = 2200;

const SCAFFOLD_RE = [
  /<system-reminder>[\s\S]*?<\/system-reminder>/gi,
  /<brain-route>[\s\S]*?<\/brain-route>/gi,
  /<memory-tree>[\s\S]*?<\/memory-tree>/gi,
  /<available_skills>[\s\S]*?<\/available_skills>/gi,
  /<compacted-summary>[\s\S]*?<\/compacted-summary>/gi,
];

const STOP_WORDS = new Set([
  '我们', '你们', '他们', '她们', '这个', '那个', '这些', '那些', '什么', '怎么', '如何',
  '然后', '就是', '不是', '可以', '现在', '已经', '还是', '如果', '因为', '所以', '但是',
  '而且', '没有', '自己', '知道', '这样', '那样', '时候', '的话', '一点', '有点', '感觉',
  '应该', '需要', '可能', '或者', '真的', '还有', '之后', '之前', '今天', '昨天', '明天',
  '我先', '你先', '你的', '我的', '这是', '那是', '我是', '你是', '要在', '为了', '直接',
  '看看', '一下', '出来', '起来', '进去', '进来', '不过', '其实', '反正', '居然', '到底',
  '是不是', '有没有', '能不能', '要不要', '会不会', '可不可以', '就是说', '那个啥',
  '一个', '东西', '不会', '不到', '觉得', '不会', '没有', '可以', '现在', '这个', '那个',
  '时间', '文件', '工具', '状态', '结果', '参数', '结论', '问题', '方案', '内容', '部分',
  '用户', '模型', '助手', 'assistant', 'user',
  '记得', '不要', '我要', '我去', '我看', '比如', '相关', '任务', '中文', '启动', '输出',
  '好呀', '好的', '好吧', '行吧', '嘻嘻', '哈哈', '哈哈哈', '嗯嗯', '呜呜', '啊啊', '哦哦',
  '咕咕', '呜呼',
  '嘎嘎', '发现', '更新', '想要', '虽然', '假如', '各种', '好像', '其他', '类似', '是啥',
  '比较', '目前', '一些', '总结', '不错', '降低', '都是', '一般', '一次', '这里', '来说',
  '怎么说', '两天', '有些', '确定', '刚刚', '说话', '话说', '思考', '解决', '你要', '点子',
  '看一下', '我有', '打算', '最近', '看了', '推进', '继续', '几个', '以及', '思路', '注意',
  '下载', '主要是', '对不对', '算算', '编造', '简短', '描述', '哪些', '关系', '能否', '意思',
  'arxiv', 'ok',
  '其次', '智能', '多少', '一只', '做好', '模式', '别的', '里面', '哪里', '哪个', '对应',
  '结合', '角度', '诚实',
  'the', 'and', 'for', 'that', 'this', 'with', 'from', 'have', 'has', 'had', 'you', 'your',
  'are', 'was', 'were', 'will', 'would', 'can', 'could', 'should', 'not', 'but', 'all', 'any',
  'one', 'two', 'how', 'what', 'when', 'where', 'which', 'who', 'why', 'just', 'like', 'into',
  'out', 'about', 'more', 'less', 'also', 'then', 'than', 'there', 'their', 'them', 'they',
  'use', 'used', 'using', 'make', 'made', 'get', 'got', 'see', 'does', 'did', 'done', 'if',
  'is', 'it', 'its', 'of', 'on', 'or', 'to', 'in', 'as', 'at', 'by', 'be', 'am', 'an', 'a',
  'we', 'our', 'us', 'my', 'me', 'i', 'he', 'she', 'his', 'her', 'message', 'request', 'turn',
  'step', 'time', 'times', 'zone', 'sampled', 'preparing', 'while', 'visible', 'preceding',
  'elapsed', 'since', 'browser', 'interpret', 'otherwise', 'unqualified', 'dates', 'date',
  'background', 'finished', 'further', 'closing', 'unless', 'send', 'subagent', 'available',
  'skills', 'skill', 'catalog', 'changed', 'complete', 'replaces', 'every', 'earlier', 'list',
  'session', 'user', 'names', 'listed', 'task', 'matches', 'description', 'call', 'tool',
  'exact', 'name', 'before', 'acting', 'invoke', 'directly', 'content', 'block', 'appears',
  'conversation', 'follow', 'again', 'shanghai', 'asia', 'https', 'http', 'www', 'com',
  'output', 'job', 'status', 'exit', 'completed', 'code', 'pwsh', 'users', 'lead',
  'result', 'instead', 'same', 'still', 'objective', 'completion', 'brief', 'sent',
  'html', 'readme', 'md', 'json', 'jsonl', 'yaml', 'toml', 'txt', 'png', 'jpg', 'jpeg', 'svg',
  'pdf', 'xlsx', 'docx', 'csv', 'zip', 'mb', 'kb', 'gb', 'ms', 'sec', 'min', 'hour', 'pm',
  'am', 'utc', 'gmt', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday',
  'sunday', 'frac', 'sqrt', 'left', 'right', 'begin', 'end', 'text', 'mathrm', 'mathbf',
  'mathbb', 'mathcal', 'cdot', 'partial', 'nabla', 'vec', 'propto', 'approx', 'infty', 'sum',
  'prod', 'hat', 'bar', 'tilde', 'binom', 'quad', 'qquad', 'forall', 'exists', 'subset', 'supset',
  'cup', 'cap', 'leq', 'geq', 'neq', 'equiv', 'mapsto', 'sim', 'delta', 'theta', 'lambda',
  'operatorname', 'oplus', 'otimes', 'cong', 'simeq', 'subseteq', 'supseteq', 'ldots', 'cdots',
  'dots', 'dot', 'bm', 'boldsymbol', 'mathfrak', 'mathscr', 'mathsf', 'mathtt', 'mathrm',
  'alpha', 'beta', 'gamma', 'epsilon', 'zeta', 'eta', 'iota', 'kappa', 'mu', 'nu', 'xi',
  'omicron', 'rho', 'sigma', 'tau', 'upsilon', 'phi', 'chi', 'psi', 'omega', 'pi',
]);

const WORD_SEGMENTER = typeof Intl !== 'undefined' && Intl.Segmenter
  ? new Intl.Segmenter('zh', { granularity: 'word' })
  : null;
const STOP_CHARS = new Set([...'的了和与在是把被让给等也都还很更最不没我你他她它这那个些吗呢吧啊呀嘛里上下中内外到从向对为以而或及并但却则所其之于将已曾会能要可应需就还']);

const SIGNAL_RE = /(结论|决定|最终|定稿|默认|先不|改为|改成|注意|记住|不要|必须|方案|原因|问题|成功|失败|通过|已确认|说好|以后|下次|别忘|应该|规则|优先)/;
const FILLER_RE = /^(?:好|好的|好呀|嗯|嗯嗯|行|可以|收到|明白|了解|谢谢|谢谢你|哈哈+|嘿嘿+|噢|哦|没问题)[呀呢啊了吧嘛啦]*[。！!~～…\s]*$/;
const HARNESS_PREFIX_RE = /^(?:Time sampled while preparing turn\b|Browser time zone for this request:|Elapsed since the preceding model-visible message:|A user or automated program interacted with window\b|(?:A )?[Bb]ackground (?:job|subagent)\b|\[SCHEDULE REMINDER BATCH\]|The available skill catalog changed\b|Use only names in this replacement catalog\b|Current working directory:|Instructions from:|The user approved system input\b)/i;

const treeCache = new Map();
const fileCache = new Map();

function sha(input, length = 10) {
  return createHash('sha1').update(String(input)).digest('hex').slice(0, length);
}

function clamp(value, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, Math.trunc(n)));
}

/** Strip harness/BR/memory-tree envelopes and collapse whitespace (memory-tree-local variant). */
export function cleanText(input) {
  let s = String(input || '');
  for (const re of SCAFFOLD_RE) s = s.replace(re, ' ');
  return s.replace(/\s+/g, ' ').trim().toWellFormed();
}

function isHarnessMessage(text) {
  return HARNESS_PREFIX_RE.test(cleanText(text));
}

/**
 * Real-word tokens: Latin words plus Intl.Segmenter Chinese words. Consecutive
 * single-character segments are re-joined (分层, 插件) so compounds survive;
 * stop characters break runs. Falls back to CJK bigrams if Intl is absent.
 */
function countTokens(input) {
  const s = cleanText(input);
  const counts = new Map();
  const add = (term) => {
    if (term.length < 2 || STOP_WORDS.has(term) || /^\d+$/.test(term)) return;
    counts.set(term, (counts.get(term) || 0) + 1);
  };
  if (!WORD_SEGMENTER) {
    const lower = s.toLowerCase();
    for (const m of lower.matchAll(/[a-z0-9]+/g)) add(m[0]);
    for (const m of s.matchAll(/[\u4e00-\u9fff]+/g)) {
      const run = m[0];
      for (let i = 0; i < run.length - 1; i += 1) add(run.slice(i, i + 2));
    }
    return counts;
  }
  let singles = '';
  const flushSingles = () => {
    if (singles.length >= 2) add(singles);
    singles = '';
  };
  for (const part of WORD_SEGMENTER.segment(s)) {
    if (!part.isWordLike) {
      flushSingles();
      continue;
    }
    const word = part.segment;
    if (/^[a-z0-9]+$/i.test(word)) {
      flushSingles();
      add(word.toLowerCase());
      continue;
    }
    if (!/^[\u4e00-\u9fff]+$/.test(word)) {
      flushSingles();
      continue;
    }
    if (word.length >= 2) {
      flushSingles();
      add(word);
    } else {
      if (STOP_CHARS.has(word)) flushSingles();
      else {
        singles += word;
        if (singles.length >= 4) flushSingles();
      }
    }
  }
  flushSingles();
  return counts;
}

export function tokenize(input) {
  return new Set(countTokens(input).keys());
}

function topKeywords(text, limit = 6) {
  const counts = countTokens(text);
  return [...counts.entries()]
    .filter(([term]) => term.length >= 2 && !STOP_WORDS.has(term))
    .sort((a, b) => b[1] - a[1] || b[0].length - a[0].length || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([term]) => term);
}

function plain(input) {
  return cleanText(input)
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
}

function clip(input, max) {
  const s = String(input || '').trim();
  return s.length > max ? `${safeSlice(s, Math.max(0, max - 1)).trimEnd()}…` : s;
}

function splitSentences(text) {
  return plain(text)
    .split(/(?<=[。！？!?；;])/u)
    .flatMap((part) => part.split(/\s+[-*•]\s+/u))
    .map((s) => s.replace(/^[-*•#\d.、\s]+/, '').trim())
    .filter((s) => s.length >= 6);
}

function parseWhen(value) {
  const s = String(value || '').trim();
  const m = s.match(/^(\d{4})[/\-](\d{1,2})[/\-](\d{1,2})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (m) {
    const iso = `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}T${m[4].padStart(2, '0')}:${m[5]}:${m[6] || '00'}+08:00`;
    const t = Date.parse(iso);
    if (Number.isFinite(t)) return t;
  }
  const t = Date.parse(s.replace(/\//g, '-'));
  return Number.isFinite(t) ? t : null;
}

function shanghaiDay(at) {
  if (!Number.isFinite(at)) return 'unknown';
  return new Date(at + 8 * 3600000).toISOString().slice(0, 10);
}

function lineStartOffsets(raw) {
  const starts = [0];
  for (let i = 0; i < raw.length; i += 1) if (raw.charCodeAt(i) === 10) starts.push(i + 1);
  return starts;
}

function lineAt(starts, offset) {
  let lo = 0;
  let hi = starts.length;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (starts[mid] <= offset) lo = mid;
    else hi = mid;
  }
  return lo + 1;
}

function messageHash(file, who, when, text) {
  return sha(`${file}\0${who}\0${when}\0${text}`, 16);
}

/** Parse all speaker sections in one exported transcript. Ordinals are stable. */
export function parseExportFile(absPath, file = path.basename(absPath)) {
  const raw = fs.readFileSync(absPath, 'utf8');
  const starts = lineStartOffsets(raw);
  const heading = /^\*\*(.+?)\*\*（([^）]+)）\s*$/gm;
  const matches = [...raw.matchAll(heading)].filter((m) => parseWhen(m[2]) !== null);
  const out = [];
  for (let i = 0; i < matches.length; i += 1) {
    const m = matches[i];
    const start = m.index + m[0].length;
    const end = i + 1 < matches.length ? matches[i + 1].index : raw.length;
    let body = raw.slice(start, end).trim().replace(/[\r\n]+---\s*$/, '').trim();
    const who = m[1].trim();
    const when = m[2].trim();
    const text = cleanText(body);
    out.push({
      ordinal: i,
      who,
      when,
      at: parseWhen(when),
      line: lineAt(starts, m.index),
      body,
      text,
      hash: messageHash(file, who, when, text),
    });
  }
  return out;
}

/** List 记忆/YYYY-MM-DD_xxxxxxxx.md export filenames for this workspace, sorted. */
export function listExportFiles(workspace) {
  const memoryDir = path.join(path.resolve(workspace), '记忆');
  if (!fs.existsSync(memoryDir)) return [];
  return fs.readdirSync(memoryDir, { withFileTypes: true })
    .filter((d) => d.isFile() && EXPORT_RE.test(d.name))
    .map((d) => d.name)
    .sort();
}

function fileSig(file) {
  try {
    const st = fs.statSync(file);
    return `${st.size}:${Math.trunc(st.mtimeMs)}`;
  } catch {
    return 'missing';
  }
}

/** Stable 16-hex stamp of exports + active/seed taxonomy + optional topics (drives cache refresh). */
export function sourceStampFor(workspace) {
  workspace = path.resolve(workspace);
  const memoryDir = path.join(workspace, '记忆');
  const parts = listExportFiles(workspace).map((f) => `${f}:${fileSig(path.join(memoryDir, f))}`);
  parts.push(fileSig(path.join(workspace, '.brain-route', 'index.json')));
  parts.push(fileSig(path.join(workspace, '.brain-route', 'taxonomy.json')));
  parts.push(fileSig(TAXONOMY_SEED));
  parts.push(fileSig(path.join(workspace, '.memory-tree', 'topics.json')));
  parts.push(fileSig(TOPIC_SEED));
  return sha(parts.join('|'), 16);
}

function taxonomyStamp(workspace) {
  for (const file of [path.join(workspace, '.brain-route', 'taxonomy.json'), TAXONOMY_SEED]) {
    try {
      return sha(fs.readFileSync(file, 'utf8'), 16);
    } catch {
      /* try the bundled taxonomy */
    }
  }
  return 'none';
}

async function ensureBrainRouteIndex(workspace, files) {
  const memoryDir = path.join(workspace, '记忆');
  let newest = 0;
  for (const file of files) {
    try {
      newest = Math.max(newest, fs.statSync(path.join(memoryDir, file)).mtimeMs);
    } catch {
      /* a file can disappear while memory is being re-exported */
    }
  }
  const indexFile = path.join(workspace, '.brain-route', 'index.json');
  let indexMtime = 0;
  try {
    indexMtime = fs.statSync(indexFile).mtimeMs;
  } catch {
    /* absent */
  }
  if (indexMtime >= newest) return { ok: true, refreshed: false };

  const candidates = [
    path.join(HERE, '..', '..', 'build-index.mjs'),
    path.join(workspace, 'publish', 'dsh-brain-route', 'build-index.mjs'),
    path.join(workspace, 'node_modules', 'dsh-brain-route', 'build-index.mjs'),
    path.resolve(HERE, '..', '..', 'dsh-brain-route', 'build-index.mjs'),
  ];
  let lastError = 'dsh-brain-route builder not found';
  for (const candidate of candidates) {
    if (!fs.existsSync(candidate)) continue;
    try {
      const mod = await import(`${pathToFileURL(candidate).href}?memory-tree=${Date.now()}`);
      if (typeof mod.buildIndex !== 'function') continue;
      mod.buildIndex(workspace);
      return { ok: true, refreshed: true, builder: candidate };
    } catch (error) {
      lastError = String(error?.message || error);
    }
  }
  return { ok: false, refreshed: false, note: lastError };
}

function loadBrainRouteIndex(workspace) {
  try {
    const index = JSON.parse(fs.readFileSync(path.join(workspace, '.brain-route', 'index.json'), 'utf8'));
    return index && Array.isArray(index.entries) ? index : null;
  } catch {
    return null;
  }
}

function buildLabelMap(index) {
  const map = new Map();
  for (const entry of index?.entries || []) {
    const key = `${entry.file}\0${entry.when}\0${entry.who}`;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(entry);
  }
  return map;
}

function matchLabel(map, file, message) {
  const candidates = map.get(`${file}\0${message.when}\0${message.who}`);
  if (!candidates || !candidates.length) return null;
  for (const entry of candidates) {
    const indexed = cleanText(entry.text).replace(/…$/, '');
    if (!indexed) continue;
    const a = safeSlice(message.text, 160);
    const b = safeSlice(indexed, 160);
    if (a === b || a.startsWith(b) || b.startsWith(a)) return entry;
  }
  return candidates.length === 1 ? candidates[0] : null;
}

function regionMeta(workspace) {
  const candidates = [
    path.join(workspace, '.brain-route', 'taxonomy.json'),
    TAXONOMY_SEED,
  ];
  for (const file of candidates) {
    try {
      const tax = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (tax && Array.isArray(tax.regions)) {
        return {
          source: file === candidates[0] ? 'workspace-taxonomy' : 'bundled-taxonomy',
          regions: tax.regions,
        };
      }
    } catch {
      /* try the next source */
    }
  }
  return { source: 'fallback', regions: [] };
}

function loadTopicConfig(workspace) {
  const candidates = [
    { file: path.join(workspace, '.memory-tree', 'topics.json'), source: 'workspace' },
    { file: TOPIC_SEED, source: 'bundled-seed' },
  ];
  for (const candidate of candidates) {
    try {
      const raw = JSON.parse(fs.readFileSync(candidate.file, 'utf8'));
      if (!raw || typeof raw.regions !== 'object' || Array.isArray(raw.regions)) continue;
      const regions = {};
      for (const [regionId, entries] of Object.entries(raw.regions)) {
        if (!Array.isArray(entries)) continue;
        regions[regionId] = entries
          .filter((entry) => entry && typeof entry.title === 'string' && Array.isArray(entry.terms))
          .map((entry) => ({
            id: String(entry.id || sha(entry.title, 8)).replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 48) || sha(entry.title, 8),
            title: entry.title.trim(),
            terms: entry.terms.map((term) => String(term || '').trim().toLowerCase()).filter(Boolean).slice(0, 30),
            minMatches: Math.max(1, Math.min(5, Number(entry.minMatches) || (entry.terms.length > 1 ? 2 : 1))),
          }))
          .filter((entry) => entry.title && entry.terms.length);
      }
      return { regions, source: candidate.source, path: candidate.file };
    } catch {
      /* try the bundled seed */
    }
  }
  return { regions: {}, source: 'none', path: null };
}

function importanceOf(text) {
  if (/(决定|约定|定稿|结论|记住|别忘了|以后|下次|一定|必须|不要|最重要|最终|默认)/.test(text)) return 0.9;
  if (/(谢谢|感谢|开心|高兴)/.test(text)) return 0.75;
  return 0.5;
}

function primaryRegion(messages, order) {
  const counts = new Map();
  for (const m of messages) {
    if (!m.label || m.label === 'other') continue;
    counts.set(m.label, (counts.get(m.label) || 0) + 1);
  }
  let best = 'other';
  let bestCount = 0;
  for (const id of order) {
    const n = counts.get(id) || 0;
    if (n > bestCount) {
      best = id;
      bestCount = n;
    }
  }
  return best;
}

function scoreSentence(sentence, who) {
  let score = 0;
  if (SIGNAL_RE.test(sentence)) score += 3;
  if (/[0-9]|token|¥|\/compact|插件|索引|文件|代码|测试/.test(sentence)) score += 1.1;
  score += who ? 0.35 : 0;
  if (FILLER_RE.test(sentence)) score -= 5;
  if (sentence.length < 10) score -= 1;
  if (sentence.length > 320) score -= 0.5;
  if ((sentence.match(/\|/g) || []).length >= 3) score -= 2.5;
  if (/\$\$|\\frac|\\left|\\vec|\\mathcal/.test(sentence)) score -= 1.5;
  return score;
}

function makeCard(messages) {
  const combined = messages.map((m) => m.text).join('\n');
  const keywords = topKeywords(combined, 8);
  const candidates = [];
  for (const m of messages) {
    for (const sentence of splitSentences(m.text)) {
      candidates.push({ sentence, who: m.who, score: scoreSentence(sentence, m.who) });
    }
  }
  candidates.sort((a, b) => b.score - a.score || b.sentence.length - a.sentence.length);
  const best = candidates[0];
  const fallback = clip(combined, 180);
  const title = clip(plain(best?.sentence || keywords.join(' · ') || fallback), 38);
  const cues = [];
  const seen = new Set();
  for (const candidate of candidates) {
    const cue = cloneCue(candidate.sentence);
    const key = cue.slice(0, 24);
    if (!cue || seen.has(key)) continue;
    seen.add(key);
    cues.push(cue);
    if (cues.length >= 3) break;
  }
  if (!cues.length) cues.push(fallback);
  return {
    title,
    cue: cues[0],
    cues,
    keywords,
    summaryScore: best?.score ?? 0,
  };
}

function cloneCue(sentence) {
  return clip(plain(sentence), 160);
}

function chunkMessages(messages) {
  const chunks = [];
  let current = [];
  let chars = 0;
  for (const message of messages) {
    const len = Math.max(1, message.text.length);
    if (current.length && (current.length >= CHUNK_MAX_MESSAGES || chars + len > CHUNK_MAX_CHARS)) {
      chunks.push(current);
      current = [];
      chars = 0;
    }
    current.push(message);
    chars += len;
  }
  if (current.length) chunks.push(current);
  return chunks;
}

function normalizeVector(map) {
  let sum = 0;
  for (const value of map.values()) sum += value * value;
  const norm = Math.sqrt(sum) || 1;
  const out = new Map();
  for (const [term, value] of map) out.set(term, value / norm);
  return out;
}

function cosineMaps(a, b) {
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  let sum = 0;
  for (const [term, value] of small) {
    const other = large.get(term);
    if (other) sum += value * other;
  }
  return sum;
}

function topicTermOk(term) {
  return Boolean(term)
    && term.length >= 2
    && !STOP_WORDS.has(term)
    && !/^\d+$/.test(term);
}

/**
 * Topic-first clustering: leader clustering over TF-IDF vectors of evidence
 * chunks. Time is deliberately not an input; a topic can span days/months.
 */
function clusterTopicRecords(records) {
  if (!records.length) return [];
  const n = records.length;
  const df = new Map();
  for (const record of records) {
    for (const term of record.tokens.keys()) {
      if (topicTermOk(term)) df.set(term, (df.get(term) || 0) + 1);
    }
  }
  const idf = new Map();
  for (const [term, count] of df) {
    const value = Math.log((n + 1) / (count + 1)) + 1;
    if (value > 1.1) idf.set(term, value);
  }
  for (const record of records) {
    const vector = [];
    for (const [term, tf] of record.tokens) {
      if (!idf.has(term)) continue;
      vector.push({ term, weight: (1 + Math.log(tf)) * idf.get(term) });
    }
    vector.sort((a, b) => b.weight - a.weight || a.term.localeCompare(b.term));
    const top = vector.slice(0, TOPIC_VECTOR_TERMS);
    const norm = Math.sqrt(top.reduce((sum, item) => sum + item.weight * item.weight, 0)) || 1;
    record.vectorMap = new Map(top.map((item) => [item.term, item.weight / norm]));
    record.vectorSize = top.length;
  }

  // Rich chunks seed topics first; ties then keep chronological order only as
  // a deterministic tie-break, not as the organizing principle.
  const ordered = [...records].sort((a, b) => (
    b.vectorSize - a.vectorSize
    || (a.startAt ?? 0) - (b.startAt ?? 0)
    || a.node.id.localeCompare(b.node.id)
  ));
  const clusters = [];
  for (const record of ordered) {
    let best = -1;
    let bestSimilarity = 0;
    for (let i = 0; i < clusters.length; i += 1) {
      const similarity = cosineMaps(record.vectorMap, clusters[i].centroidMap);
      if (similarity > bestSimilarity) {
        bestSimilarity = similarity;
        best = i;
      }
    }
    if (best >= 0 && bestSimilarity >= TOPIC_MIN_SIMILARITY) {
      const cluster = clusters[best];
      cluster.records.push(record);
      for (const [term, weight] of record.vectorMap) {
        cluster.centroid.set(term, (cluster.centroid.get(term) || 0) + weight);
      }
      cluster.centroidMap = normalizeVector(cluster.centroid);
    } else {
      const centroid = new Map(record.vectorMap);
      clusters.push({ records: [record], centroid, centroidMap: normalizeVector(centroid) });
    }
  }

  while (clusters.length > TOPIC_MAX_PER_REGION) {
    clusters.sort((a, b) => (
      a.records.length - b.records.length
      || a.centroidMap.size - b.centroidMap.size
      || a.records[0].node.id.localeCompare(b.records[0].node.id)
    ));
    const small = clusters.shift();
    if (!clusters.length) {
      clusters.push(small);
      break;
    }
    let best = 0;
    let bestSimilarity = -1;
    for (let i = 0; i < clusters.length; i += 1) {
      const similarity = cosineMaps(small.centroidMap, clusters[i].centroidMap);
      if (similarity > bestSimilarity) {
        bestSimilarity = similarity;
        best = i;
      }
    }
    const target = clusters[best];
    target.records.push(...small.records);
    for (const [term, weight] of small.centroid) {
      target.centroid.set(term, (target.centroid.get(term) || 0) + weight);
    }
    target.centroidMap = normalizeVector(target.centroid);
  }

  for (const cluster of clusters) {
    cluster.centroidMap = normalizeVector(cluster.centroid);
    for (const record of cluster.records) {
      record.topicScore = cosineMaps(record.vectorMap, cluster.centroidMap);
    }
    cluster.topTerms = [...cluster.centroid.entries()]
      .sort((a, b) => b[1] - a[1] || b[0].length - a[0].length || a[0].localeCompare(b[0]))
      .map(([term]) => term);
  }
  clusters.sort((a, b) => (
    b.records.length - a.records.length
    || b.topTerms.length - a.topTerms.length
    || a.records[0].node.id.localeCompare(b.records[0].node.id)
  ));
  return clusters;
}

function topicTitle(terms, fallback) {
  const picked = [];
  for (const term of terms) {
    if (picked.some((prior) => (
      prior.includes(term)
      || term.includes(prior)
      || [...term].some((ch) => prior.includes(ch))
    ))) continue;
    picked.push(term);
    if (picked.length >= 3) break;
  }
  return picked.length ? picked.join(' · ') : fallback;
}

/**
 * Topic-tag cards: select terms that the USER actually used in this region,
 * weighted by user-message coverage and IDF. Evidence can be any message.
 */
function selectKeywordTopics(records) {
  const n = records.length;
  if (!n) return [];
  const stats = new Map();
  const bump = (term, field) => {
    if (!topicTermOk(term)) return;
    let stat = stats.get(term);
    if (!stat) {
      stat = { df: 0, userDf: 0 };
      stats.set(term, stat);
    }
    stat[field] += 1;
  };
  for (const record of records) {
    for (const term of record.tokens.keys()) bump(term, 'df');
    for (const term of record.userTokens.keys()) bump(term, 'userDf');
  }
  const minEvidence = n >= 6 ? 2 : 1;
  const candidates = [];
  for (const [term, stat] of stats) {
    if (stat.df < minEvidence || stat.userDf < 1) continue;
    const idf = Math.log((n + 1) / (stat.df + 1)) + 1;
    candidates.push({
      term,
      df: stat.df,
      userDf: stat.userDf,
      score: Math.log(1 + stat.userDf) * idf * 2 + Math.log(1 + stat.df) * idf * 0.8,
    });
  }
  candidates.sort((a, b) => (
    b.score - a.score
    || b.userDf - a.userDf
    || b.df - a.df
    || a.term.localeCompare(b.term)
  ));
  return candidates.slice(0, TOPIC_MAX_PER_REGION);
}

function cuesForTopic(terms, evidence) {
  const picks = [];
  const seen = new Set();
  for (const item of evidence.slice(0, 10)) {
    for (const sentence of splitSentences(item.record.displayText || item.record.searchText || '')) {
      const lower = sentence.toLowerCase();
      let hits = 0;
      for (const term of terms) if (lower.includes(term)) hits += 1;
      if (!hits) continue;
      const clean = clip(plain(sentence), 160);
      if (!clean || seen.has(clean)) continue;
      seen.add(clean);
      picks.push({ text: clean, score: scoreSentence(clean, '') + hits * 2.2 });
    }
  }
  picks.sort((a, b) => b.score - a.score || b.text.length - a.text.length);
  return picks.slice(0, 3).map((item) => item.text);
}

function timesOf(messages) {
  const timed = messages.filter((m) => Number.isFinite(m.at));
  return {
    startAt: timed.length ? Math.min(...timed.map((m) => m.at)) : null,
    endAt: timed.length ? Math.max(...timed.map((m) => m.at)) : null,
    startWhen: messages[0]?.when || '',
    endWhen: messages[messages.length - 1]?.when || '',
  };
}

function whenText(startWhen, endWhen) {
  if (!startWhen) return '';
  if (!endWhen || startWhen === endWhen) return startWhen;
  return `${startWhen} → ${endWhen}`;
}

function sourceOf(messages) {
  const first = messages[0];
  const last = messages[messages.length - 1];
  return {
    file: first.file,
    path: `记忆/${first.file}`,
    fromLine: first.line,
    toLine: last.line,
  };
}

function readParsedFile(workspace, file) {
  const abs = path.join(workspace, '记忆', file);
  const st = fs.statSync(abs);
  const cached = fileCache.get(abs);
  if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) return cached.messages;
  const messages = parseExportFile(abs, file);
  fileCache.set(abs, { mtimeMs: st.mtimeMs, size: st.size, messages });
  return messages;
}

/** Absolute path of the cached memory tree (.memory-tree/tree.json). */
export function treePath(workspace) {
  return path.join(path.resolve(workspace), TREE_REL);
}

/** Build the layered tree, refreshing stale brain-route labels when possible. */
export async function buildMemoryTree(workspace, options = {}) {
  workspace = path.resolve(workspace);
  const memoryDir = path.join(workspace, '记忆');
  if (!fs.existsSync(memoryDir)) throw new Error(`memory-tree: no 记忆 directory at ${memoryDir}`);
  const files = listExportFiles(workspace);
  const labelRefresh = options.refreshLabels === false
    ? { ok: true, refreshed: false, skipped: true }
    : await ensureBrainRouteIndex(workspace, files);
  const brainIndex = loadBrainRouteIndex(workspace);
  const labelMap = buildLabelMap(brainIndex);
  const meta = regionMeta(workspace);
  const topicConfig = loadTopicConfig(workspace);
  const expectedOrder = [...meta.regions.map((r) => r.id)];
  if (!expectedOrder.includes('other')) expectedOrder.push('other');

  const nodes = {};
  const chunks = [];
  const chunkRecords = [];
  const topics = [];
  const gapMs = options.segmentGapMs ?? options.eventGapMs ?? DEFAULT_SEGMENT_GAP_MS;
  const cacheDir = path.join(workspace, '.memory-tree', 'chunks');
  const cacheMeta = { version: CHUNK_CACHE_VERSION, taxSig: taxonomyStamp(workspace), gapMs };
  let skipped = 0;
  let totalMessages = 0;
  let labeledMessages = 0;
  let cacheReused = 0;

  for (const file of files) {
    const abs = path.join(memoryDir, file);
    let sig;
    try {
      const st = fs.statSync(abs);
      sig = `${st.size}:${st.mtimeMs}`;
    } catch {
      continue;
    }
    const cacheFile = path.join(cacheDir, `${file.replace(/\.md$/i, '')}.json`);
    let cached = null;
    try {
      const raw = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
      if (raw && raw.version === cacheMeta.version && raw.file === file && raw.sig === sig
        && raw.taxSig === cacheMeta.taxSig && raw.gapMs === cacheMeta.gapMs
        && Array.isArray(raw.chunks)) {
        cached = raw;
      }
    } catch {
      /* no cache yet */
    }

    if (cached) {
      cacheReused += 1;
      skipped += Number(cached.skipped) || 0;
      totalMessages += Number(cached.messages) || 0;
      labeledMessages += Number(cached.labeled) || 0;
      for (const item of cached.chunks) {
        const node = item?.node;
        if (!node || !node.id) continue;
        nodes[node.id] = node;
        chunks.push(node);
        chunkRecords.push({
          node,
          tokens: new Map(),
          userTokens: new Map(),
          searchText: String(item.displayText || '').toLowerCase(),
          displayText: String(item.displayText || ''),
          labels: new Set(Array.isArray(item.labels) ? item.labels : []),
        });
      }
      continue;
    }

    let parsed;
    try {
      parsed = parseExportFile(abs, file);
    } catch {
      continue;
    }
    const fileMessages = [];
    let fileSkipped = 0;
    for (const message of parsed) {
      if (
        !message.text
        || message.text.length < 2
        || /automatically generated checkpoint/i.test(message.body)
        || isHarnessMessage(message.text)
      ) {
        fileSkipped += 1;
        continue;
      }
      const entry = matchLabel(labelMap, file, message);
      fileMessages.push({
        ...message,
        file,
        label: entry?.label && entry.label !== 'other' ? entry.label : 'other',
        regions: Array.isArray(entry?.regions) ? entry.regions : [],
        importance: Number.isFinite(Number(entry?.importance)) ? Number(entry.importance) : importanceOf(message.text),
      });
    }
    skipped += fileSkipped;
    totalMessages += fileMessages.length;

    const chunkItems = [];
    if (fileMessages.length) {
      const bursts = [];
      let current = null;
      for (const message of fileMessages) {
        const day = shanghaiDay(message.at);
        if (!current || (message.at && current.lastAt && message.at - current.lastAt > gapMs) || day !== current.day) {
          if (current) bursts.push(current);
          current = { day, messages: [], lastAt: null };
        }
        current.messages.push(message);
        if (message.at) current.lastAt = message.at;
      }
      if (current) bursts.push(current);

      for (const burst of bursts) {
        for (const chunk of chunkMessages(burst.messages)) {
          const first = chunk[0];
          const last = chunk[chunk.length - 1];
          const card = makeCard(chunk);
          const times = timesOf(chunk);
          const chunkId = `c:${sha(`${file}|${first.ordinal}|${last.ordinal}`, 10)}`;
          const region = primaryRegion(chunk, expectedOrder);
          const node = {
            id: chunkId,
            level: 'chunk',
            parentId: null,
            region,
            title: card.title,
            cue: card.cue,
            cues: card.cues,
            keywords: card.keywords,
            when: whenText(times.startWhen, times.endWhen),
            startWhen: times.startWhen,
            endWhen: times.endWhen,
            startAt: times.startAt,
            endAt: times.endAt,
            importance: chunk.reduce((sum, m) => sum + m.importance, 0) / chunk.length,
            summaryScore: card.summaryScore,
            source: sourceOf(chunk),
            raw: chunk.map((m) => ({
              who: m.who,
              when: m.when,
              file: m.file,
              ordinal: m.ordinal,
              line: m.line,
              hash: m.hash,
            })),
          };
          const tokens = new Map();
          for (const term of tokenize(chunk.map((m) => m.text).join(' '))) {
            tokens.set(term, (tokens.get(term) || 0) + 1);
          }
          const userTokens = new Map();
          // Exports carry speaker names but no reliable role flag; keep the
          // generic token set until a workspace-specific user mapping exists.
          for (const message of chunk) {
            for (const term of tokenize(message.text)) {
              userTokens.set(term, (userTokens.get(term) || 0) + 1);
            }
          }
          const displayText = chunk.map((message) => message.text).join('\n');
          const labels = new Set(chunk.map((m) => m.label).filter((label) => label && label !== 'other'));
          nodes[chunkId] = node;
          chunks.push(node);
          chunkRecords.push({
            node,
            tokens,
            userTokens,
            searchText: displayText.toLowerCase(),
            displayText,
            labels,
          });
          chunkItems.push({ node, displayText, labels: [...labels] });
        }
      }
    }

    const fileLabeled = fileMessages.filter((m) => m.label && m.label !== 'other').length;
    labeledMessages += fileLabeled;
    try {
      fs.mkdirSync(cacheDir, { recursive: true });
      fs.writeFileSync(cacheFile, JSON.stringify({
        ...cacheMeta,
        file,
        sig,
        skipped: fileSkipped,
        messages: fileMessages.length,
        labeled: fileLabeled,
        chunks: chunkItems,
      }), 'utf8');
    } catch {
      /* cache is best-effort */
    }
  }

  // Drop chunk caches whose export no longer exists.
  try {
    const current = new Set(files.map((f) => f.replace(/\.md$/i, '')));
    for (const name of fs.readdirSync(cacheDir)) {
      if (name.endsWith('.json') && !current.has(name.replace(/\.json$/i, ''))) {
        fs.unlinkSync(path.join(cacheDir, name));
      }
    }
  } catch {
    /* cache directory may not exist yet */
  }

  // Topic layer: subject cards come from the editable topic directory. Each
  // topic matches literal terms in evidence; a chunk may belong to several.
  // Time is metadata, never the grouping.
  for (const regionId of expectedOrder) {
    const regionRecords = chunkRecords.filter((record) => (
      regionId === 'other'
        ? record.node.region === 'other'
        : record.node.region === regionId || record.labels.has(regionId)
    ));
    if (!regionRecords.length) continue;
    for (const entry of topicConfig.regions[regionId] || []) {
      const evidence = regionRecords
        .map((record) => {
          let distinct = 0;
          let occurrences = 0;
          for (const term of entry.terms) {
            const count = record.searchText.split(term).length - 1;
            if (count > 0) {
              distinct += 1;
              occurrences += count;
            }
          }
          if (distinct < entry.minMatches) return null;
          return {
            record,
            distinct,
            occurrences,
            rank: distinct * 3 + occurrences + (record.node.importance || 0.5) * 0.2,
          };
        })
        .filter(Boolean)
        .sort((a, b) => (
          b.rank - a.rank
          || b.record.node.summaryScore - a.record.node.summaryScore
          || (b.record.node.endAt ?? 0) - (a.record.node.endAt ?? 0)
          || a.record.node.id.localeCompare(b.record.node.id)
        ));
      if (!evidence.length) continue;
      const cues = cuesForTopic(entry.terms, evidence);
      const memberNodes = evidence.map((item) => item.record.node);
      const startNode = memberNodes.reduce((a, b) => (
        (a.startAt ?? Number.POSITIVE_INFINITY) <= (b.startAt ?? Number.POSITIVE_INFINITY) ? a : b
      ));
      const endNode = memberNodes.reduce((a, b) => ((a.endAt ?? 0) >= (b.endAt ?? 0) ? a : b));
      const startAt = Number.isFinite(startNode.startAt)
        ? Math.min(...memberNodes.map((node) => node.startAt ?? Number.POSITIVE_INFINITY))
        : null;
      const endAt = Number.isFinite(endNode.endAt)
        ? Math.max(...memberNodes.map((node) => node.endAt ?? 0))
        : null;
      const topicId = `t:${regionId}:${entry.id}`;
      const node = {
        id: topicId,
        level: 'topic',
        parentId: `r:${regionId}`,
        region: regionId,
        title: entry.title,
        cue: cues[0] || evidence[0]?.record.node.cue || entry.title,
        cues,
        keywords: entry.terms.slice(0, 8),
        when: whenText(startNode.startWhen || startNode.when.split(' → ')[0], endNode.endWhen || endNode.when.split(' → ').at(-1)),
        startWhen: startNode.startWhen || startNode.when.split(' → ')[0],
        endWhen: endNode.endWhen || endNode.when.split(' → ').at(-1),
        startAt,
        endAt,
        importance: memberNodes.reduce((sum, item) => sum + item.importance, 0) / memberNodes.length,
        summaryScore: Math.max(...memberNodes.map((item) => item.summaryScore || 0)),
        weight: memberNodes.length,
        children: evidence.map((item) => item.record.node.id),
      };
      nodes[node.id] = node;
      topics.push(node);
    }
  }

  const metaById = new Map(meta.regions.map((r) => [r.id, r]));
  const regionIds = [];
  const halfLives = {};
  for (const id of expectedOrder) {
    const regionTopics = topics.filter((topic) => topic.region === id);
    if (!regionTopics.length) continue;
    const regionChunkCount = new Set(regionTopics.flatMap((topic) => topic.children)).size;
    const regionNodeId = `r:${id}`;
    const info = id === 'other'
      ? { id: 'other', title: '其他', keywords: [], halfLifeDays: 30 }
      : metaById.get(id) || { id, title: id, keywords: [], halfLifeDays: 30 };
    const startTopic = regionTopics.reduce((a, b) => (
      (a.startAt ?? Number.POSITIVE_INFINITY) <= (b.startAt ?? Number.POSITIVE_INFINITY) ? a : b
    ));
    const endTopic = regionTopics.reduce((a, b) => ((a.endAt ?? 0) >= (b.endAt ?? 0) ? a : b));
    const node = {
      id: regionNodeId,
      level: 'region',
      region: id,
      title: info.title || id,
      cue: `${regionTopics.length} 个主题 · ${regionChunkCount} 个证据块`,
      keywords: Array.isArray(info.keywords) ? info.keywords.slice(0, 8) : [],
      when: whenText(startTopic.startWhen, endTopic.endWhen),
      startAt: Number.isFinite(startTopic.startAt)
        ? Math.min(...regionTopics.map((topic) => topic.startAt ?? Number.POSITIVE_INFINITY))
        : null,
      endAt: Number.isFinite(endTopic.endAt)
        ? Math.max(...regionTopics.map((topic) => topic.endAt ?? 0))
        : null,
      importance: 0.5,
      children: regionTopics.map((topic) => topic.id),
    };
    nodes[regionNodeId] = node;
    regionIds.push(regionNodeId);
    halfLives[id] = Number(info.halfLifeDays) || 30;
  }

  const tree = {
    version: TREE_VERSION,
    builtAt: new Date().toISOString(),
    source: '记忆/*.md',
    sourceStamp: sourceStampFor(workspace),
    taxonomySource: meta.source,
    topicsSource: topicConfig.source,
    stats: {
      files: files.length,
      messages: totalMessages,
      labeledMessages,
      topics: topics.length,
      chunks: chunks.length,
      regions: regionIds.length,
      skipped,
    },
    labels: {
      source: brainIndex ? 'dsh-brain-route/index.json' : 'none',
      builtAt: brainIndex?.builtAt || null,
      entries: brainIndex?.entries?.length || 0,
      refresh: labelRefresh,
    },
    halfLives,
    regions: regionIds,
    nodes,
  };
  const outFile = options.outFile || treePath(workspace);
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  const temp = `${outFile}.tmp-${process.pid}`;
  fs.writeFileSync(temp, JSON.stringify(tree), 'utf8');
  fs.renameSync(temp, outFile);
  return { tree, path: outFile, files: files.length };
}

/** Return a fresh tree, reading .memory-tree/tree.json or rebuilding deterministically. */
export async function loadOrBuildTree(workspace, options = {}) {
  workspace = path.resolve(workspace);
  const autoRefresh = options.autoRefresh !== false;
  if (autoRefresh && options.refreshLabels !== false) {
    await ensureBrainRouteIndex(workspace, listExportFiles(workspace));
  }
  const stamp = sourceStampFor(workspace);
  const cached = treeCache.get(workspace);
  if (cached && cached.stamp === stamp) {
    return { tree: cached.tree, built: false, reused: true, stale: false, path: treePath(workspace) };
  }
  let diskTree = null;
  try {
    const candidate = JSON.parse(fs.readFileSync(treePath(workspace), 'utf8'));
    if (candidate?.version === TREE_VERSION && candidate.nodes) diskTree = candidate;
  } catch {
    /* absent or unreadable */
  }
  if (diskTree && diskTree.sourceStamp === stamp) {
    treeCache.set(workspace, { stamp, tree: diskTree });
    return { tree: diskTree, built: false, reused: true, stale: false, path: treePath(workspace) };
  }
  if (!autoRefresh) {
    if (diskTree) return { tree: diskTree, built: false, reused: true, stale: true, path: treePath(workspace) };
    throw new Error('memory-tree: index is missing; run node build-tree.mjs --workspace <workspace>');
  }
  const built = await buildMemoryTree(workspace, { ...options, refreshLabels: false });
  treeCache.set(workspace, { stamp: built.tree.sourceStamp, tree: built.tree });
  return { tree: built.tree, built: true, reused: false, stale: false, path: built.path };
}

function cardOf(node) {
  if (!node) return null;
  const card = {
    id: node.id,
    level: node.level,
    title: node.title,
    cue: node.cue,
    when: node.when,
    keywords: Array.isArray(node.keywords) ? node.keywords.slice(0, 6) : [],
  };
  if (node.region) card.region = node.region;
  if (node.parentId) card.parentId = node.parentId;
  if (node.level !== 'chunk') card.childrenCount = node.children?.length || 0;
  if (node.level === 'chunk') card.childrenCount = node.raw?.length || 0;
  if (node.source) card.source = node.source;
  return card;
}

function queryWeights(nodes, query) {
  const qTokens = [...tokenize(query)];
  const df = new Map();
  for (const node of nodes) {
    const tokens = tokenize(`${node.title} ${(node.cues || [node.cue]).join(' ')} ${(node.keywords || []).join(' ')}`);
    for (const token of qTokens) if (tokens.has(token)) df.set(token, (df.get(token) || 0) + 1);
  }
  const weights = new Map();
  let total = 0;
  for (const token of qTokens) {
    const w = Math.log((nodes.length + 1) / ((df.get(token) || 0) + 1)) + 1;
    weights.set(token, w);
    total += w;
  }
  return { qTokens, weights, total };
}

/** Search topic/chunk cards; an empty query lists the region directory. Returns ranked cards + stats. */
export function searchTree(tree, query, options = {}) {
  const q = String(query ?? '').trim();
  const limit = clamp(options.limit ?? 6, 1, 20);
  if (!q) {
    return {
      mode: 'directory',
      regions: (tree.regions || []).map((id) => cardOf(tree.nodes[id])).filter(Boolean),
      stats: tree.stats,
      builtAt: tree.builtAt,
      hint: 'open a region id to list its topic cards; use search with a query for ranked cards.',
    };
  }
  const candidates = Object.values(tree.nodes).filter((n) => n.level === 'topic' || n.level === 'chunk');
  const { qTokens, weights, total } = queryWeights(candidates, q);
  const now = Date.now();
  const qLower = plain(q).toLowerCase();
  const scored = [];
  for (const node of candidates) {
    const doc = plain(`${node.title} ${(node.cues || [node.cue]).join(' ')} ${(node.keywords || []).join(' ')}`);
    const tokens = tokenize(doc);
    let hit = 0;
    let matchedTokens = 0;
    for (const token of qTokens) {
      if (!tokens.has(token)) continue;
      matchedTokens += 1;
      hit += weights.get(token) || 0;
    }
    const relevance = total > 0 ? hit / total : 0;
    const exact = qLower.length >= 2 && doc.toLowerCase().includes(qLower);
    if (relevance <= 0 && !exact) continue;
    if (qTokens.length >= 3 && matchedTokens < 2 && !exact) continue;
    const halfLife = Number(tree.halfLives?.[node.region]) || 30;
    const at = node.endAt ?? node.startAt ?? now;
    const recency = Math.pow(0.5, Math.max(0, now - at) / (halfLife * DAY));
    const importance = Number.isFinite(node.importance) ? node.importance : 0.5;
    const topicBoost = node.level === 'topic' ? 0.12 : 0;
    const score = 0.7 * relevance + 0.18 * recency + 0.12 * importance + (exact ? 0.15 : 0) + topicBoost;
    scored.push({ node, score });
  }
  scored.sort((a, b) => b.score - a.score || (b.node.endAt ?? 0) - (a.node.endAt ?? 0) || a.node.id.localeCompare(b.node.id));

  const picked = [];
  const pool = [...scored];
  while (pool.length && picked.length < limit) {
    let bestI = 0;
    let bestV = -Infinity;
    for (let i = 0; i < pool.length; i += 1) {
      const candidate = pool[i];
      let penalty = 0;
      for (const prior of picked) {
        if (candidate.node.level === 'chunk' && prior.node.level === 'chunk' && candidate.node.parentId === prior.node.parentId) {
          penalty = 0.18;
        } else if (candidate.node.parentId === prior.node.id) {
          penalty = 0.1;
        } else if (prior.node.parentId === candidate.node.id) {
          penalty = 0.1;
        }
      }
      const value = candidate.score - penalty;
      if (value > bestV) {
        bestV = value;
        bestI = i;
      }
    }
    const item = pool.splice(bestI, 1)[0];
    picked.push(item);
  }

  return {
    mode: 'search',
    query: q,
    hits: picked.map(({ node, score }) => {
      const hit = { ...cardOf(node), score: Number(score.toFixed(3)) };
      const cues = [...new Set([node.cue, ...(node.cues || [])].filter(Boolean))];
      let matched = '';
      let matchedHits = 0;
      for (const cue of cues) {
        const tokens = tokenize(cue);
        let count = 0;
        for (const token of qTokens) if (tokens.has(token)) count += weights.get(token) || 0;
        if (count > matchedHits) {
          matchedHits = count;
          matched = cue;
        }
      }
      if (matched && matched !== node.cue) hit.matched = matched;
      return hit;
    }),
    stats: tree.stats,
    builtAt: tree.builtAt,
    hint: picked.length
      ? 'open a hit id to descend: region → topics, topic → evidence chunks, chunk → original messages.'
      : 'No matching cards. Try shorter keywords or open the directory with an empty query.',
  };
}

function clipRawMessage(text, budget) {
  const cap = Math.min(budget, RAW_MAX_MESSAGE_CHARS);
  if (cap <= 0) return { text: '', truncated: true };
  if (text.length <= cap) return { text, truncated: false };
  return { text: `${safeSlice(text, Math.max(0, cap - 1)).trimEnd()}…`, truncated: true };
}

/** Open one card: region/topic -> paged child cards; evidence chunk -> original messages with file:line. */
export function openNode(tree, workspace, id, options = {}) {
  const node = tree.nodes?.[id];
  if (!node) throw new Error(`memory-tree: unknown card id "${id}"`);
  const limit = clamp(options.limit ?? 8, 1, 20);
  const offset = clamp(options.offset ?? 0, 0, 100000);
  if (node.level === 'region' || node.level === 'topic') {
    const children = (node.children || [])
      .map((childId) => tree.nodes[childId])
      .filter(Boolean);
    const page = children.slice(offset, offset + limit);
    return {
      id: node.id,
      level: node.level,
      title: node.title,
      cue: node.cue,
      region: node.region,
      when: node.when,
      keywords: node.keywords,
      children: page.map(cardOf),
      childrenTotal: children.length,
      nextOffset: offset + page.length < children.length ? offset + page.length : null,
      hint: node.level === 'region'
        ? 'open a topic id to list its evidence chunks. order: topic weight.'
        : 'open an evidence chunk to read original messages. order: topic relevance.',
    };
  }

  if (node.level === 'chunk') {
    const budget = options.maxChars ? clamp(options.maxChars, 400, RAW_MAX_CHARS) : RAW_MAX_CHARS;
    let remaining = budget;
    let truncated = false;
    let missing = 0;
    const messages = [];
    for (const raw of node.raw || []) {
      let parsed;
      try {
        parsed = readParsedFile(workspace, raw.file);
      } catch {
        missing += 1;
        continue;
      }
      let found = parsed.find((m) => m.ordinal === raw.ordinal && m.hash === raw.hash);
      if (!found) found = parsed.find((m) => m.hash === raw.hash);
      if (!found) {
        missing += 1;
        continue;
      }
      const clipped = clipRawMessage(found.text, remaining);
      if (!clipped.text) {
        truncated = true;
        break;
      }
      messages.push({ who: found.who, when: found.when, line: found.line, text: clipped.text });
      remaining -= clipped.text.length + 1;
      if (clipped.truncated) truncated = true;
      if (remaining <= 0) break;
    }
    return {
      id: node.id,
      level: 'chunk',
      title: node.title,
      cue: node.cue,
      region: node.region,
      when: node.when,
      keywords: node.keywords,
      parentId: node.parentId,
      source: node.source,
      messages,
      missing,
      truncated,
      hint: 'These are cleaned original messages from the local transcript export. Use source.file and line numbers to inspect the exact file.',
    };
  }
  throw new Error(`memory-tree: unsupported card level "${node.level}"`);
}

/** Choose the workspace from the live tool execution, with explicit config first. */
export function resolveWorkspace(exec, config = {}) {
  const candidates = [
    config.workspace,
    exec?.host?.cwd,
    exec?.agent?.session?.header?.cwd,
    exec?.agent?.cwd,
    process.cwd(),
  ].filter((v) => typeof v === 'string' && v.trim());
  for (const candidate of candidates) {
    try {
      const resolved = path.resolve(candidate);
      if (fs.existsSync(path.join(resolved, '记忆'))) return resolved;
    } catch {
      /* try the next source */
    }
  }
  return path.resolve(candidates[0] || process.cwd());
}

// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Region-aware folding (range selection only; pure, no DSH imports, no model calls).
// The current run is the last contiguous region run on the model-visible surface;
// everything before its first node is foldable. index.js records compaction/prune
// and appends one pointer message — this module never mutates the session.
// API: regionRuns(session, taxonomy) -> [{ region, startSeq, endSeq }]
//      selectFoldRange(session, taxonomy) -> { ok, compacted, startSeq?, endSeq?,
//                                             currentRegion?, keptFromSeq?, reason? }

import { classify } from './router.js';

/** Extract text blocks from a DSH content array. */
function contentText(content) {
  if (!Array.isArray(content)) return '';
  return content
    .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('\n');
}

/**
 * Group the model-visible surface into contiguous region runs.
 * Real user turns set the region (short/unknown turns inherit the previous
 * region); every non-system node after a turn's user message belongs to it.
 */
export function regionRuns(session, taxonomy) {
  const nodes = session?.surface?.nodes || [];
  const runs = [];
  let current = null;
  let activeRegion = null; // coarse region or `<region>/<subtopic>` run key
  for (const seq of nodes) {
    const event = session.eventAt(seq);
    if (!event || event.type === 'system/message') continue;
    const data = event.data || {};
    const isRealUser = event.type === 'user/message' && data.source && data.source.kind === 'user';
    if (isRealUser) {
      const text = contentText(data.content).trim();
      const found = text ? classify(text, taxonomy) : { label: 'other' };
      let region;
      if (!found.label || found.label === 'other') {
        region = activeRegion || 'other';
      } else if (found.subtopic) {
        // Coarse region first, then the BR-owned finer partition.
        region = `${found.label}/${found.subtopic}`;
      } else if (activeRegion === found.label || activeRegion?.startsWith(`${found.label}/`)) {
        // A generic message in the active coarse region inherits its active
        // subtopic instead of starting a separate generic run.
        region = activeRegion;
      } else {
        region = found.label;
      }
      activeRegion = region;
      if (!current || current.region !== region) {
        current = { region, startSeq: seq, endSeq: seq };
        runs.push(current);
      } else {
        current.endSeq = seq;
      }
      continue;
    }
    if (!current) continue; // leading injected context before the first user turn
    current.endSeq = seq;
  }
  return runs;
}

/**
 * Pick the older range to fold. The current region run is the final run in the
 * surface; everything before its first node is eligible. System nodes are
 * excluded from the edges.
 */
export function selectFoldRange(session, taxonomy) {
  const nodes = session?.surface?.nodes || [];
  const runs = regionRuns(session, taxonomy);
  if (!runs.length) return { ok: false, reason: 'no-region-runs', compacted: 0 };
  const currentRun = runs[runs.length - 1];
  const before = [];
  for (const seq of nodes) {
    if (seq === currentRun.startSeq) break;
    const event = session.eventAt(seq);
    if (event && event.type !== 'system/message') before.push(seq);
  }
  if (!before.length) {
    return {
      ok: true, compacted: 0, reason: 'nothing-before-current-region',
      currentRegion: currentRun.region, keptFromSeq: currentRun.startSeq,
    };
  }
  return {
    ok: true, compacted: before.length,
    startSeq: before[0], endSeq: before[before.length - 1],
    currentRegion: currentRun.region, keptFromSeq: currentRun.startSeq,
  };
}

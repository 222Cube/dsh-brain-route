// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Shared text helpers for model-facing clipping. Kept dependency-free so both
// the BR router and the merged memory tree can import them.
//
// The important invariant: a clipped model-facing string must never end inside
// a surrogate pair, a combining sequence, a skin-tone modifier, a variation
// selector, or a ZWJ emoji (for example 👨‍👩‍👧‍👦). A half emoji is valid JS but
// becomes an unpaired surrogate / broken JSON escape after serialization.

const GRAPHEME_SEGMENTER = (() => {
  try {
    if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
      return new Intl.Segmenter(undefined, { granularity: 'grapheme' });
    }
  } catch { /* older runtimes fall back to the UTF-16 boundary checks below */ }
  return null;
})();

// Fallback-only code points that extend the preceding grapheme in common
// emoji/text sequences (ZWJ, variation selectors, combining marks, skin tones,
// tag characters, regional-indicator pairs are handled by the pair check below).
const EXTEND_RE = /^[\p{M}\u200d\ufe0e\ufe0f\u{1F3FB}-\u{1F3FF}\u{E0020}-\u{E007F}]$/u;

/**
 * Slice a string without cutting a grapheme cluster. The end index is in the
 * same UTF-16 code units as String#slice; the cut is pulled back to a grapheme
 * boundary at or before that index.
 */
export function safeSlice(s, end) {
  const text = String(s ?? '');
  let n = Math.max(0, Math.min(text.length, Number(end) || 0));
  if (n <= 0) return '';
  if (n >= text.length) return text;
  if (GRAPHEME_SEGMENTER) {
    let cut = 0;
    for (const part of GRAPHEME_SEGMENTER.segment(text)) {
      const next = part.index + part.segment.length;
      if (next > n) break;
      cut = next;
    }
    return text.slice(0, cut);
  }
  // Keep a lone high surrogate out of the result (the original BR crash).
  if (n > 0) {
    const c = text.charCodeAt(n - 1);
    if (c >= 0xD800 && c <= 0xDBFF) n -= 1;
  }
  // Pull back over trailing combining/emoji-extender sequences and a ZWJ that
  // would be left dangling at the boundary.
  while (n > 0 && n < text.length) {
    const before = text[n - 1];
    const after = String.fromCodePoint(text.codePointAt(n));
    if (after === '\u200d' || EXTEND_RE.test(after)) {
      n -= 1;
      if (n > 0) {
        const c = text.charCodeAt(n - 1);
        if (c >= 0xD800 && c <= 0xDBFF) n -= 1;
      }
      continue;
    }
    if (EXTEND_RE.test(before)) {
      n -= 1;
      continue;
    }
    break;
  }
  if (n > 0) {
    const c = text.charCodeAt(n - 1);
    if (c >= 0xD800 && c <= 0xDBFF) n -= 1;
  }
  return text.slice(0, n);
}

/**
 * Clip text to a code-unit budget, adding an ellipsis only when truncated.
 * Returns '' for non-positive budgets.
 */
export function clipText(s, max, ellipsis = '…') {
  const text = String(s ?? '');
  const cap = Math.max(0, Number(max) || 0);
  if (cap <= 0) return '';
  if (text.length <= cap) return text;
  const tail = String(ellipsis);
  return `${safeSlice(text, Math.max(0, cap - tail.length)).trimEnd()}${tail}`;
}

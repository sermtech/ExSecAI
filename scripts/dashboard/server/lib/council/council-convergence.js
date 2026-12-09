/**
 * council-convergence.js -- cheap word-set convergence detection.
 * Extracted from the retired council-orchestrator.js (the only part worth keeping).
 * Pure; no I/O. Used to auto-stop a deliberation when the panel starts repeating.
 */

/** Lowercased word set of a string. */
function wordSet(s) {
  return new Set(String(s).toLowerCase().match(/[a-z0-9]+/g) || []);
}

/**
 * Jaccard similarity of two strings' word sets. Empty vs empty = 1.
 * @param {string} a
 * @param {string} b
 * @returns {number} 0..1
 */
export function jaccard(a, b) {
  const A = wordSet(a);
  const B = wordSet(b);
  if (A.size === 0 && B.size === 0) return 1;
  let inter = 0;
  for (const w of A) if (B.has(w)) inter++;
  const union = A.size + B.size - inter;
  return union === 0 ? 1 : inter / union;
}

/**
 * True when every speaker that has a prior-round message repeats it above the
 * threshold, and enough speakers were comparable (>= panel.length - 1).
 * @param {Record<string,string>} prevBySpeaker  speaker id -> previous-round content
 * @param {Array<{speaker:string, content:string}>} roundMsgs  this round's messages
 * @param {number} [threshold=0.7]
 * @returns {boolean}
 */
export function hasConverged(prevBySpeaker, roundMsgs, threshold = 0.7) {
  let compared = 0;
  let allAbove = true;
  for (const m of roundMsgs) {
    const prev = prevBySpeaker[m.speaker];
    if (prev === undefined) continue;
    compared++;
    if (jaccard(prev, m.content) <= threshold) allAbove = false;
  }
  const need = Math.max(1, roundMsgs.length - 1);
  return compared >= need && compared > 0 && allAbove;
}

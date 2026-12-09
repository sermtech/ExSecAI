/**
 * Reciprocal Rank Fusion (Cormack et al.) -- merge ranked result lists.
 * Extracted from MemoryIndex.search()'s inline fusion so graph search can
 * reuse it.
 * Each item's score is the sum of 1/(K+rank) across all lists that contain it; items appearing high in more lists rank higher.
 */
const RRF_K = 60; // smoothing constant, standard value from the RRF paper

/**
 * @param {Array<Array<object>>} lists - ranked result lists (best first)
 * @param {(r:object)=>string} keyFn - identity key for deduping across lists
 * @param {number} maxResults
 * @param {number[]} [weights] - per-list multiplier, parallel to `lists`.
 *   Omitted (or a missing entry) means 1, so every existing caller keeps
 *   byte-identical behaviour. A weighted list contributes w/(K+rank), which
 *   lets a deliberately privileged arm -- see MemoryIndex#_curatedArm -- compete
 *   with documents that place in two ordinary arms, without letting it displace
 *   a document that places at the very top of both.
 * @returns {Array<{record:object, score:number}>} fused, best first
 */
export function rrfFuse(lists, keyFn, maxResults, weights = null) {
  const scores = new Map();
  const records = new Map();
  for (let l = 0; l < lists.length; l++) {
    const list = lists[l];
    const weight = weights && weights[l] !== undefined ? weights[l] : 1;
    for (let i = 0; i < list.length; i++) {
      const key = keyFn(list[i]);
      scores.set(key, (scores.get(key) || 0) + weight / (RRF_K + i + 1));
      if (!records.has(key)) records.set(key, list[i]);
    }
  }
  return [...scores.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, maxResults)
    .map(([key, score]) => ({ record: records.get(key), score }));
}

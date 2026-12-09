/**
 * memory-temporal.js -- pure time-awareness helpers for the entity graph.
 * Sentinel: empty string '' means "not set" for last_seen / valid_until /
 * superseded_by (LanceDB string columns).
 */

/** Default half-life in days for recency decay. Mirrors the
 *  memory_recency_halflife_days key in advanced-settings. */
export const DEFAULT_HALFLIFE_DAYS = 90;

/** Multiplicative score boost in (0.5, 1.0]: fresh entities keep their score,
 *  stale ones lose at most half. Unknown last_seen is NOT penalized. */
export function recencyBoost(lastSeenIso, halflifeDays = DEFAULT_HALFLIFE_DAYS, now = new Date()) {
  if (!lastSeenIso) return 1.0;
  const t = new Date(lastSeenIso).getTime();
  if (Number.isNaN(t)) return 1.0;
  const ageDays = Math.max(0, (now.getTime() - t) / 86_400_000);
  return 0.5 + 0.5 * Math.exp(-ageDays / halflifeDays);
}

/** True when an entity has been explicitly superseded or its validity window
 *  has closed. The empty-string sentinel means "not set" (still active). */
export function isSuperseded(entity, now = new Date()) {
  if (entity.superseded_by) return true;
  if (entity.valid_until && new Date(entity.valid_until).getTime() <= now.getTime()) return true;
  return false;
}

/** Drop superseded entities unless includeSuperseded is set. Pure filter. */
export function filterActive(entities, { includeSuperseded = false, now = new Date() } = {}) {
  if (includeSuperseded) return entities;
  return entities.filter((e) => !isSuperseded(e, now));
}

// --- Edge (relationship) time-awareness --------------------------------------
// Edges carry valid_from / valid_to / superseded_by ('' = unset). Unlike the
// entity helpers, edge validity is WINDOW-based so it time-travels: an edge
// superseded now (supersede sets valid_to) is still active at an `asOf` inside
// its old window. This is what powers "who is X's manager now vs then".

/**
 * True when an edge's valid-time window does NOT cover `asOf` (default now):
 * valid_to is set and <= asOf (already ended), or valid_from is set and > asOf
 * (not yet begun). '' sentinels are open-ended. An unparseable asOf never expires.
 */
export function isEdgeExpired(edge, asOf = new Date()) {
  const at = asOf instanceof Date ? asOf.getTime() : new Date(asOf).getTime();
  if (Number.isNaN(at)) return false;
  if (edge.valid_to && new Date(edge.valid_to).getTime() <= at) return true;
  if (edge.valid_from && new Date(edge.valid_from).getTime() > at) return true;
  return false;
}

/** Drop edges whose window doesn't cover `asOf`, unless includeSuperseded. Pure. */
export function filterActiveEdges(edges, { asOf, includeSuperseded = false } = {}) {
  if (includeSuperseded) return edges;
  const at = asOf === undefined || asOf === null ? new Date() : asOf;
  return edges.filter((e) => !isEdgeExpired(e, at));
}

/** Recency boost on an edge's `valid_from` (freshly-asserted edges score
 *  higher). Same 0.5..1.0 curve as recencyBoost; unknown valid_from = 1.0. */
export function edgeRecencyBoost(edge, halflifeDays = DEFAULT_HALFLIFE_DAYS, now = new Date()) {
  return recencyBoost(edge.valid_from, halflifeDays, now);
}

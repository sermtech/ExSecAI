/**
 * Phase 1 of docs/plans/2026-07-31-page-agent-adoption.md (section 4): a stabilized-render
 * predicate and the normalization it shares with `ui-snapshot-gate.mjs` -- built together on
 * purpose, per the plan's own framing ("Two read-only consumers of dehydratePage, built
 * together because they share normalization").
 *
 * `waitForStableElements(page, opts)` polls the ONE in-app dehydrator
 * (`window.__exsecaiDehydrate`, installed by Phase 0's `installDehydrateGlobal()`) until N
 * consecutive polls report an IDENTICAL normalized element set and the element count has
 * reached `minCount`. On timeout it REJECTS WITH THE LAST DIFF -- a gate that fails must say
 * what was still changing; a bare "timed out" message is not acceptable (this is the same
 * standard `page-dehydrate-measure.mjs`'s positive control and `connection-budget-gate.mjs`'s
 * C3 marker-string comment hold everything else in this repo to).
 *
 * `normalizeElement`/`normalizeElements` are exported so `ui-snapshot-gate.mjs` uses the exact
 * same identity rule for its golden fixtures -- two call sites computing "is this the same
 * control" two different ways is exactly the kind of drift this repo's CLAUDE.md names
 * repeatedly as a defect class.
 */

/**
 * Normalize one DehydratedElement (from `src/lib/dehydrate.ts`) down to its STABLE identity:
 * tag + accessible label. This mirrors the plan's "tag + role + label" spec, narrowed to the
 * fields `DehydratedElement` actually carries -- Phase 0 shipped `{ index, tag, id?, label?,
 * text?, selector? }` with no `role` field, so `role` is not available to key on.
 *
 * Deliberately DROPPED, and why each one would break the gate if kept:
 *   - `index`   -- assigned by render order; reordering unrelated DOM without removing
 *                  anything would look like every control changed identity.
 *   - `id`      -- React/Radix can mint volatile ids across renders for the SAME control.
 *   - `selector`-- an nth-of-type CSS path. It shifts when an unrelated SIBLING is added or
 *                  removed, not when the control itself changes, so using it for EQUALITY
 *                  would report phantom removals/additions across the whole rest of a list.
 *                  `ui-snapshot-gate.mjs` still records it per fixture line as a DIAGNOSTIC
 *                  ONLY (never compared), so a genuine failure can still point at a place.
 *
 * TEXT IS KEPT, and the first version of this file dropped it. That was written to stop a
 * heading rename ("Agent Roster" -> "Agents", the 2026-07-28 marker-string incident) from
 * failing a gate meant to catch a MISSING CONTROL. It guarded a failure that CANNOT HAPPEN:
 * the dehydrator returns only INTERACTIVE elements, and a heading is not interactive, so no
 * h1-h6 ever reaches this function. Verified against all ten generated fixtures -- the
 * entire tag set is a, button, div, input, label, nav, select, span, textarea, th.
 *
 * The cost of dropping it was severe, because most controls here are labelled by their TEXT
 * rather than by aria-label: every sidebar NavLink normalized to the identical anonymous key
 * `a|`. Measured on the first fixture set, 231 controls on `/settings` collapsed to 21
 * distinct identities and 55 on `/` to 13. A gate that coarse detects a removal only as a
 * COUNT drop, cannot name what vanished, and is BLIND TO A SWAP -- remove one control and
 * add any other with the same tag, and the totals match and it passes.
 *
 * DIGITS ARE MASKED to `#` so the volatile part of a text label does not churn the fixture:
 * "12 tasks" and "13 tasks" are the same control, and so are two dates.
 */
export function normalizeElement(el) {
  const name = el.label || el.text || '';
  return `${el.tag}|${name.replace(/\d+/g, '#')}`;
}

/** Sorted (not deduped -- legitimate duplicate controls, e.g. several unlabeled icon
 *  buttons, must stay counted) so two renders in a different DOM order still compare equal. */
export function normalizeElements(elements) {
  return elements.map(normalizeElement).sort();
}

/** Multiset diff between two normalized key arrays. Used both by the timeout error message
 *  here and by ui-snapshot-gate.mjs's fixture comparison -- same shape, same meaning. */
export function multisetDiff(prevKeys, currKeys) {
  const prevCount = new Map();
  for (const k of prevKeys) prevCount.set(k, (prevCount.get(k) || 0) + 1);
  const currCount = new Map();
  for (const k of currKeys) currCount.set(k, (currCount.get(k) || 0) + 1);
  const removed = [];
  const added = [];
  const keys = new Set([...prevCount.keys(), ...currCount.keys()]);
  for (const k of keys) {
    const p = prevCount.get(k) || 0;
    const c = currCount.get(k) || 0;
    if (c < p) removed.push(`${k} (x${p - c})`);
    if (c > p) added.push(`${k} (x${c - p})`);
  }
  removed.sort();
  added.sort();
  return { added, removed };
}

/**
 * Poll `window.__exsecaiDehydrate` on `page` until `polls` consecutive polls yield an
 * identical normalized element set AND `result.count >= minCount`, or reject on timeout.
 *
 * @param page Playwright Page (or anything duck-typing `.evaluate` and `.waitForTimeout`).
 * @param opts.minCount   floor on `result.count` before a stable poll can resolve (default 1;
 *                        callers on real routes should pass something well below the route's
 *                        known element count so a still-loading skeleton cannot look "stable").
 * @param opts.polls      consecutive identical polls required (default 3).
 * @param opts.intervalMs delay between polls (default 250ms -- dehydrate itself measured at
 *                        11-62ms across every route in Phase 0, so this is cheap to spend).
 * @param opts.timeoutMs  overall budget before rejecting (default 15000ms).
 * @param opts.dehydrateOpts forwarded verbatim to `window.__exsecaiDehydrate(opts)` on every
 *                        poll (e.g. `{ maxElements: 1000 }` to snapshot uncapped).
 * @returns { result, elements } -- the LAST raw dehydrate result and its normalized keys.
 */
export async function waitForStableElements(page, opts = {}) {
  const {
    minCount = 1,
    polls = 3,
    intervalMs = 250,
    timeoutMs = 15000,
    dehydrateOpts = {},
  } = opts;

  const start = Date.now();
  let prevKeyString = null;
  let prevNormalized = [];
  let consecutive = 0;
  let lastResult = null;
  let lastNormalized = [];

  for (;;) {
    lastResult = await page.evaluate((o) => window.__exsecaiDehydrate(o), dehydrateOpts);
    lastNormalized = normalizeElements(lastResult.elements);
    const keyString = JSON.stringify(lastNormalized);

    consecutive = keyString === prevKeyString ? consecutive + 1 : 1;

    if (consecutive >= polls && lastResult.count >= minCount) {
      return { result: lastResult, elements: lastNormalized };
    }

    if (Date.now() - start >= timeoutMs) {
      const diff = multisetDiff(prevNormalized, lastNormalized);
      const countNote = lastResult.count < minCount
        ? ` count=${lastResult.count} never reached minCount=${minCount}.` : '';
      throw new Error(
        `waitForStableElements timed out after ${timeoutMs}ms `
        + `(consecutive identical polls=${consecutive}/${polls}, count=${lastResult.count}).${countNote} `
        + `Last diff vs the previous poll -- added: [${diff.added.join(', ') || 'none'}], `
        + `removed: [${diff.removed.join(', ') || 'none'}]`,
      );
    }

    prevKeyString = keyString;
    prevNormalized = lastNormalized;
    await page.waitForTimeout(intervalMs);
  }
}

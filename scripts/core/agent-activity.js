/**
 * ActivityRecorder -- turns the normalized `AgentBackendEvent` stream
 * (`scripts/core/agent-backend.js`) for ONE run into the `ActivityRecord` the
 * chat UI shows live and the record persisted on disk, per the Save setting.
 *
 * Pure, no I/O. Contract and the measured harness facts:
 * docs/plans/2026-09-28-agent-activity.md section 10 ("the frozen contract").
 * The client mirrors this module's structural rule byte for byte in
 * `scripts/dashboard/client/src/lib/agent-activity.ts` -- `reduceActivity`
 * here and there are asserted against the SAME fixtures
 * (`test/fixtures/agent-activity/normalized/*.json`) so the two cannot drift.
 *
 * @typedef {import('./agent-backend.js').AgentBackendEvent} AgentBackendEvent
 *
 * An activity event as it travels AFTER `capActivityEvent`: the normalized event
 * plus what the cap dropped, so a capped value says so live, not only on reload.
 * Mirrored by the client's `ActivityEvent` (lib/agent-activity-types.ts).
 * @typedef {AgentBackendEvent & { truncated?: number | { input?: number, output?: number } }} ActivityWireEvent
 * @typedef {import('./agent-backend.js').ActivityCapabilities} ActivityCapabilities
 *
 * @typedef {Object} ThinkingItem
 * @property {'thinking'} kind
 * @property {string} text
 * @property {true} [open]        still streaming (no thinking_end yet)
 * @property {true} [redacted]    the harness signalled a thinking block without text
 * @property {number} [tokens]    the harness's own token estimate, if it gave one
 * @property {number} [truncated] characters dropped by the per-run thinking cap
 *
 * @typedef {Object} ToolItem
 * @property {'tool'} kind
 * @property {string} stepId
 * @property {string} tool
 * @property {*} input
 * @property {'running'|'done'|'error'} status
 * @property {number} startedAt
 * @property {number} [endedAt]
 * @property {string} [output]
 * @property {true} [outputOmitted]  had output that was not saved (Save setting, or the record cap)
 * @property {{input?: number, output?: number}} [truncated] characters dropped by the input/output caps
 *
 * @typedef {ThinkingItem|ToolItem} ActivityItem
 *
 * @typedef {Object} ActivityRecord
 * @property {1} v
 * @property {string} harness
 * @property {ActivityCapabilities} reported
 * @property {ActivityItem[]} items
 * @property {number} [truncated]  characters dropped by the whole-record cap
 * @property {Array<{v:1,id:string,capability:string,kind:string,title:string}>} [cards]  capability cards
 * @property {Array<{v:1,id:string,title:string,source:string}>} [ui]  show_ui blocks (OpenUI Lang)
 *
 * @typedef {Object} ReduceContext
 * @property {string} harness
 * @property {ActivityCapabilities} reported
 * @property {number} now
 */

/** Cap values, measured in string length (UTF-16 units) -- named "chars", not bytes. */
export const ACTIVITY_CAPS = Object.freeze({
  inputChars: 8192,
  outputChars: 16384,
  thinkingChars: 32768,
  recordChars: 131072,
});

export const SAVE_LEVELS = Object.freeze(['none', 'steps', 'full']);
export const DEFAULT_SAVE_LEVEL = 'steps';

/**
 * What a backend that declares no `capabilities.activity` reports: nothing. The
 * UI then says so instead of rendering an empty section as if nothing happened.
 * @type {Readonly<import('./agent-backend.js').ActivityCapabilities>}
 */
export const NO_ACTIVITY_REPORTED = Object.freeze({ thinking: 'none', toolInput: false, toolOutput: false, toolProgress: false });

const ACTIVITY_EVENT_TYPES = new Set([
  'thinking_start', 'thinking_delta', 'thinking_end',
  'tool_start', 'tool_update', 'tool_end',
]);

/**
 * @param {AgentBackendEvent} event
 * @returns {boolean}
 */
export function isActivityEvent(event) {
  return !!event && ACTIVITY_EVENT_TYPES.has(event.type);
}

function findOpenThinkingIndex(items) {
  for (let i = items.length - 1; i >= 0; i--) {
    if (items[i].kind === 'thinking' && items[i].open) return i;
  }
  return -1;
}

function findToolIndex(items, stepId) {
  for (let i = items.length - 1; i >= 0; i--) {
    if (items[i].kind === 'tool' && items[i].stepId === stepId) return i;
  }
  return -1;
}

/** Append `item` to `record` (creating it from `ctx` if null). Never mutates `record`. */
function appendItem(record, ctx, item) {
  const base = record || { v: 1, harness: ctx.harness, reported: ctx.reported, items: [] };
  return { ...base, items: [...base.items, item] };
}

/** Replace the item at `idx` in `record.items`. Never mutates `record` or its items array. */
function replaceItem(record, idx, item) {
  const items = record.items.slice();
  items[idx] = item;
  return { ...record, items };
}

/**
 * Fold one normalized event into an ActivityRecord. PURE -- applies no caps
 * (that is `capActivityEvent`'s job, run BEFORE this by the recorder) and
 * never mutates `record` or anything inside it; always returns a fresh
 * object where something changed, and the SAME reference otherwise.
 *
 * Structural rule:
 * - `thinking_start` opens a thinking item (`open: true`).
 * - `thinking_delta` appends to the open item, opening one if none is open.
 * - `thinking_end` closes the open item (drops `open`) and sets
 *   `redacted`/`tokens`. No open item -> event ignored.
 * - `tool_start` appends a running tool item.
 * - `tool_update` replaces its output. Unknown `stepId` -> ignored.
 * - `tool_end` sets status (`ok` -> `done`, `error` -> `error`), `endedAt`
 *   and `output` if given. Unknown `stepId` -> ignored.
 * - Any non-activity event, and any of the above with nothing to act on,
 *   returns `record` UNCHANGED (same reference).
 * - A `truncated` annotation `capActivityEvent` left on the event (a number
 *   on `thinking_delta`, `{input?, output?}` on a tool event) is copied onto
 *   the item it touches -- this function does not decide any cap value, it
 *   only carries forward what the event already says.
 *
 * @param {ActivityRecord|null} record
 * @param {ActivityWireEvent} event
 * @param {ReduceContext} ctx
 * @returns {ActivityRecord|null}
 */
export function reduceActivity(record, event, ctx) {
  if (!isActivityEvent(event)) return record;

  switch (event.type) {
    case 'thinking_start':
      return appendItem(record, ctx, { kind: 'thinking', text: '', open: true });

    case 'thinking_delta': {
      let base = record;
      let idx = base ? findOpenThinkingIndex(base.items) : -1;
      if (idx === -1) {
        base = appendItem(base, ctx, { kind: 'thinking', text: '', open: true });
        idx = base.items.length - 1;
      }
      const current = base.items[idx];
      const updated = { ...current, text: current.text + event.delta };
      if (event.truncated) updated.truncated = (current.truncated || 0) + event.truncated;
      return replaceItem(base, idx, updated);
    }

    case 'thinking_end': {
      if (!record) return record;
      const idx = findOpenThinkingIndex(record.items);
      if (idx === -1) return record;
      const current = record.items[idx];
      const updated = { kind: 'thinking', text: current.text };
      if (current.truncated !== undefined) updated.truncated = current.truncated;
      if (event.redacted) updated.redacted = true;
      if (event.tokens !== undefined) updated.tokens = event.tokens;
      return replaceItem(record, idx, updated);
    }

    case 'tool_start': {
      const item = {
        kind: 'tool',
        stepId: event.stepId,
        tool: event.tool,
        input: event.input,
        status: 'running',
        startedAt: ctx.now,
      };
      if (event.truncated && event.truncated.input !== undefined) {
        item.truncated = { input: event.truncated.input };
      }
      return appendItem(record, ctx, item);
    }

    case 'tool_update': {
      if (!record) return record;
      const idx = findToolIndex(record.items, event.stepId);
      if (idx === -1) return record;
      const current = record.items[idx];
      const updated = { ...current, output: event.output };
      if (event.truncated && event.truncated.output !== undefined) {
        updated.truncated = { ...current.truncated, output: event.truncated.output };
      }
      return replaceItem(record, idx, updated);
    }

    case 'tool_end': {
      if (!record) return record;
      const idx = findToolIndex(record.items, event.stepId);
      if (idx === -1) return record;
      const current = record.items[idx];
      const updated = {
        ...current,
        status: event.outcome === 'error' ? 'error' : 'done',
        endedAt: ctx.now,
      };
      if (event.output !== undefined) updated.output = event.output;
      if (event.truncated && event.truncated.output !== undefined) {
        updated.truncated = { ...current.truncated, output: event.truncated.output };
      }
      return withUiBlocks(withCards(replaceItem(record, idx, updated), event.output), event.output);
    }

    default:
      return record;
  }
}

/**
 * CAPABILITY CARDS (docs/plans/2026-09-28-chat-capabilities.md 6.4-6.5). A capability
 * tool's result text carries `<exsecai-card>{json}</exsecai-card>` envelopes -- text is
 * the one thing every harness keeps. Each well-formed one becomes a CardRef on
 * `record.cards`, deduped by id; a malformed one is ignored (it is model-visible text).
 */
const CARD_ENVELOPE = /<exsecai-card>(.*?)<\/exsecai-card>/g;
export const CARD_KINDS = Object.freeze(['confirm', 'client_action', 'job']);

/** @param {unknown} output @returns {Array<{v:1,id:string,capability:string,kind:string,title:string}>} */
export function extractCards(output) {
  if (typeof output !== 'string' || !output.includes('<exsecai-card>')) return [];
  const cards = [];
  for (const m of output.matchAll(CARD_ENVELOPE)) {
    let c;
    try { c = JSON.parse(m[1]); } catch { continue; }
    if (!c || c.v !== 1 || typeof c.id !== 'string' || !c.id || typeof c.capability !== 'string'
      || !CARD_KINDS.includes(c.kind) || typeof c.title !== 'string') continue;
    cards.push({ v: 1, id: c.id, capability: c.capability, kind: c.kind, title: c.title });
  }
  return cards;
}

function withCards(record, output) {
  const found = extractCards(output);
  if (found.length === 0) return record;
  const cards = record.cards ? record.cards.slice() : [];
  for (const c of found) if (!cards.some((x) => x.id === c.id)) cards.push(c);
  return { ...record, cards };
}

/**
 * UI BLOCKS (docs/plans/2026-10-08-generative-ui.md 4.1). `show_ui` returns
 * `<exsecai-ui>{v,id,title,source}</exsecai-ui>`; each well-formed one becomes a block on
 * `record.ui`, deduped by id. Unlike a card, a block CARRIES its content (OpenUI Lang
 * source): it is the answer, with no server state behind it. Writer and parser live
 * together here so the two cannot disagree.
 */
const UI_ENVELOPE = /<exsecai-ui>(.*?)<\/exsecai-ui>/g;

/** Every `<` inside the JSON is escaped, so a source cannot close the tag. */
export function uiEnvelope({ id, title, source }) {
  return `<exsecai-ui>${JSON.stringify({ v: 1, id, title, source }).replace(/</g, '\\u003c')}</exsecai-ui>`;
}

/** @param {unknown} output @returns {Array<{v:1,id:string,title:string,source:string}>} */
export function extractUiBlocks(output) {
  if (typeof output !== 'string' || !output.includes('<exsecai-ui>')) return [];
  const blocks = [];
  for (const m of output.matchAll(UI_ENVELOPE)) {
    let b;
    try { b = JSON.parse(m[1]); } catch { continue; }
    if (!b || b.v !== 1 || typeof b.id !== 'string' || !b.id || typeof b.title !== 'string'
      || typeof b.source !== 'string') continue;
    blocks.push({ v: /** @type {1} */ (1), id: b.id, title: b.title, source: b.source });
  }
  return blocks;
}

function withUiBlocks(record, output) {
  const found = extractUiBlocks(output);
  if (found.length === 0) return record;
  const ui = record.ui ? record.ui.slice() : [];
  for (const b of found) if (!ui.some((x) => x.id === b.id)) ui.push(b);
  return { ...record, ui };
}

/** Serialize `value` (JSON.stringify) unless it already is a string, and cap it to `maxChars`,
 *  keeping the head. Returns the original value untouched when it fits. */
function capField(value, maxChars, serialize) {
  const str = serialize ? JSON.stringify(value) : value;
  if (str.length <= maxChars) return { value, droppedChars: 0 };
  const head = str.slice(0, maxChars);
  return { value: head, droppedChars: str.length - maxChars };
}

/**
 * Cap one event's size BEFORE it reaches `reduceActivity`. `runState` is a
 * small mutable object the recorder owns for the life of ONE run --
 * `{ thinkingCharsUsed: number }` -- because the thinking cap applies to the
 * WHOLE run across every thinking block, not per event.
 *
 * - `tool_start.input`: missing -> null (the contract's "unknown"); serialized
 *   with JSON.stringify; beyond `inputChars`
 *   it becomes the serialized head string, with `truncated.input` set to the
 *   dropped char count.
 * - `tool_update.output` / `tool_end.output`: capped to `outputChars`,
 *   keeping the head, with `truncated.output` set to the dropped count.
 * - `thinking_delta.delta`: capped so the RUN TOTAL never exceeds
 *   `thinkingChars`; once the run total is reached, further deltas are
 *   emptied and their full length counted as `truncated`.
 * - Every other event type passes through unchanged.
 *
 * @param {AgentBackendEvent} event
 * @param {{thinkingCharsUsed: number}} runState
 * @returns {ActivityWireEvent}
 */
export function capActivityEvent(event, runState) {
  switch (event.type) {
    case 'thinking_delta': {
      const remaining = ACTIVITY_CAPS.thinkingChars - runState.thinkingCharsUsed;
      if (remaining <= 0) {
        if (event.delta.length === 0) return event;
        return { ...event, delta: '', truncated: event.delta.length };
      }
      if (event.delta.length <= remaining) {
        runState.thinkingCharsUsed += event.delta.length;
        return event;
      }
      const kept = event.delta.slice(0, remaining);
      const dropped = event.delta.length - remaining;
      runState.thinkingCharsUsed += remaining;
      return { ...event, delta: kept, truncated: dropped };
    }

    case 'tool_start': {
      // Unknown input is null by contract; a backend that omits the field (older
      // fakes, a future harness) is normalized here rather than crashing the stream.
      const input = event.input === undefined ? null : event.input;
      const capped = capField(input, ACTIVITY_CAPS.inputChars, true);
      if (capped.droppedChars === 0) return input === event.input ? event : { ...event, input };
      return { ...event, input: capped.value, truncated: { input: capped.droppedChars } };
    }

    case 'tool_update': {
      const capped = capField(event.output, ACTIVITY_CAPS.outputChars, false);
      if (capped.droppedChars === 0) return event;
      return { ...event, output: capped.value, truncated: { output: capped.droppedChars } };
    }

    case 'tool_end': {
      if (event.output === undefined) return event;
      const capped = capField(event.output, ACTIVITY_CAPS.outputChars, false);
      if (capped.droppedChars === 0) return event;
      return { ...event, output: capped.value, truncated: { output: capped.droppedChars } };
    }

    default:
      return event;
  }
}

/** Every tool item's `output` removed, `outputOmitted: true` where there was one. Thinking is untouched. */
function stripOutputs(record) {
  const items = record.items.map((item) => {
    if (item.kind !== 'tool' || item.output === undefined) return item;
    const { output: _output, ...rest } = item;
    return { ...rest, outputOmitted: true };
  });
  return { ...record, items };
}

function serializedLength(record) {
  return JSON.stringify(record).length;
}

/** Drop tool outputs oldest-first until the serialized record fits `recordChars`. */
function capRecordSize(record) {
  if (serializedLength(record) <= ACTIVITY_CAPS.recordChars) return record;

  let current = record;
  let totalDropped = record.truncated || 0;
  const items = current.items.slice();
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (item.kind !== 'tool' || item.output === undefined) continue;
    const { output, ...rest } = item;
    items[i] = { ...rest, outputOmitted: true, truncated: { ...item.truncated, output: output.length } };
    totalDropped += output.length;
    current = { ...record, items: items.slice(), truncated: totalDropped };
    if (serializedLength(current) <= ACTIVITY_CAPS.recordChars) break;
  }
  return current;
}

/**
 * Build a recorder for one run. Holds the in-flight record and the per-run
 * cap/throttle state; nothing here does I/O.
 *
 * @param {Object} options
 * @param {string} options.harness
 * @param {ActivityCapabilities} options.reported
 * @param {() => number} [options.now]
 * @param {number} [options.updateIntervalMs]
 * @returns {{
 *   apply: (event: AgentBackendEvent) => (ActivityWireEvent|null),
 *   snapshot: () => (ActivityRecord|null),
 *   finish: (level: string) => (ActivityRecord|null),
 * }}
 */
export function createActivityRecorder({ harness, reported, now = Date.now, updateIntervalMs = 250 }) {
  let record = null;
  const runState = { thinkingCharsUsed: 0 };
  const lastToolUpdateAt = new Map();

  function apply(event) {
    if (!isActivityEvent(event)) return null;
    const nowMs = now();
    const capped = capActivityEvent(event, runState);
    record = reduceActivity(record, capped, { harness, reported, now: nowMs });

    if (event.type === 'tool_update') {
      const last = lastToolUpdateAt.get(event.stepId);
      if (last !== undefined && nowMs - last < updateIntervalMs) return null;
      lastToolUpdateAt.set(event.stepId, nowMs);
    } else if (event.type === 'tool_end') {
      lastToolUpdateAt.delete(event.stepId);
    }
    return capped;
  }

  function snapshot() {
    return record;
  }

  function finish(level) {
    if (!SAVE_LEVELS.includes(level)) {
      throw new Error(`agent-activity: unknown save level "${level}"`);
    }
    // Cards (ids + a title, never output) and UI blocks (the answer itself) survive EVERY
    // level: both must still be there after a reload even when activity is not kept.
    if (level === 'none') {
      const cards = record?.cards?.length ? record.cards : null;
      const ui = record?.ui?.length ? record.ui : null;
      if (!cards && !ui) return null;
      return {
        v: record.v, harness: record.harness, reported: record.reported, items: [],
        ...(cards ? { cards } : {}), ...(ui ? { ui } : {}),
      };
    }
    if (!record || record.items.length === 0) return null;
    if (level === 'steps') return stripOutputs(record);
    return capRecordSize(record);
  }

  return { apply, snapshot, finish };
}

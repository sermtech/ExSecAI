/**
 * Agent activity reducer -- the TypeScript mirror of
 * `scripts/core/agent-activity.js#reduceActivity`, held to the SAME rule by
 * shared fixtures (`test/fixtures/agent-activity/normalized/*.json`, asserted
 * by both `test/agent-activity.test.js` and `agent-activity.test.ts` here --
 * the drift test). No caps here: the server caps an event's size (input,
 * output, the per-run thinking budget) BEFORE it reaches the wire and marks
 * what it dropped in `truncated`, which this module carries onto the item.
 *
 * Contract: docs/plans/2026-09-28-agent-activity.md section 10.
 */
import type {
  ActivityEvent, ActivityItem, ActivityRecord, CardKind, CardRef, ReduceContext, ThinkingItem, ToolItem, UiBlock,
} from './agent-activity-types';

const ACTIVITY_EVENT_TYPES = new Set([
  'thinking_start', 'thinking_delta', 'thinking_end',
  'tool_start', 'tool_update', 'tool_end',
]);

export function isActivityEvent(x: unknown): x is ActivityEvent {
  if (!x || typeof x !== 'object') return false;
  const type = (x as { type?: unknown }).type;
  return typeof type === 'string' && ACTIVITY_EVENT_TYPES.has(type);
}

function findOpenThinkingIndex(items: ActivityItem[]): number {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (item.kind === 'thinking' && item.open) return i;
  }
  return -1;
}

function findToolIndex(items: ActivityItem[], stepId: string): number {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (item.kind === 'tool' && item.stepId === stepId) return i;
  }
  return -1;
}

/** Append `item` to `record` (creating it from `ctx` if null). Never mutates `record`. */
function appendItem(record: ActivityRecord | null, ctx: ReduceContext, item: ActivityItem): ActivityRecord {
  const base: ActivityRecord = record || { v: 1, harness: ctx.harness, reported: ctx.reported, items: [] };
  return { ...base, items: [...base.items, item] };
}

/** Replace the item at `idx` in `record.items`. Never mutates `record` or its items array. */
function replaceItem(record: ActivityRecord, idx: number, item: ActivityItem): ActivityRecord {
  const items = record.items.slice();
  items[idx] = item;
  return { ...record, items };
}

/**
 * Fold one activity event into an ActivityRecord. PURE, never mutates
 * `record` or anything inside it -- see `scripts/core/agent-activity.js#reduceActivity`
 * for the full structural rule this mirrors exactly (thinking open/append/close,
 * tool start/update/end, unknown stepId or non-activity events ignored).
 */
export function reduceActivity(
  record: ActivityRecord | null,
  event: ActivityEvent,
  ctx: ReduceContext,
): ActivityRecord | null {
  if (!isActivityEvent(event)) return record;

  switch (event.type) {
    case 'thinking_start':
      return appendItem(record, ctx, { kind: 'thinking', text: '', open: true });

    case 'thinking_delta': {
      const openIdx = record ? findOpenThinkingIndex(record.items) : -1;
      const base: ActivityRecord = openIdx === -1
        ? appendItem(record, ctx, { kind: 'thinking', text: '', open: true })
        : record!;
      const idx = openIdx === -1 ? base.items.length - 1 : openIdx;
      const current = base.items[idx] as ThinkingItem;
      const updated: ThinkingItem = { ...current, text: current.text + event.delta };
      if (event.truncated) updated.truncated = (current.truncated || 0) + event.truncated;
      return replaceItem(base, idx, updated);
    }

    case 'thinking_end': {
      if (!record) return record;
      const idx = findOpenThinkingIndex(record.items);
      if (idx === -1) return record;
      const current = record.items[idx] as ThinkingItem;
      const updated: ThinkingItem = { kind: 'thinking', text: current.text };
      if (current.truncated !== undefined) updated.truncated = current.truncated;
      if (event.redacted) updated.redacted = true;
      if (event.tokens !== undefined) updated.tokens = event.tokens;
      return replaceItem(record, idx, updated);
    }

    case 'tool_start': {
      const item: ToolItem = {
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
      const current = record.items[idx] as ToolItem;
      const updated: ToolItem = { ...current, output: event.output };
      if (event.truncated && event.truncated.output !== undefined) {
        updated.truncated = { ...current.truncated, output: event.truncated.output };
      }
      return replaceItem(record, idx, updated);
    }

    case 'tool_end': {
      if (!record) return record;
      const idx = findToolIndex(record.items, event.stepId);
      if (idx === -1) return record;
      const current = record.items[idx] as ToolItem;
      const updated: ToolItem = {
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
 * CAPABILITY CARDS -- the SAME rule as `scripts/core/agent-activity.js#extractCards`
 * (held by the shared normalized fixtures): each well-formed
 * `<exsecai-card>{json}</exsecai-card>` in a tool_end output becomes a CardRef, deduped
 * by id; a malformed one is ignored.
 */
const CARD_ENVELOPE = /<exsecai-card>(.*?)<\/exsecai-card>/g;
const CARD_KINDS: readonly CardKind[] = ['confirm', 'client_action', 'job'];

export function extractCards(output: unknown): CardRef[] {
  if (typeof output !== 'string' || !output.includes('<exsecai-card>')) return [];
  const cards: CardRef[] = [];
  for (const m of output.matchAll(CARD_ENVELOPE)) {
    let c: Record<string, unknown>;
    try { c = JSON.parse(m[1]) as Record<string, unknown>; } catch { continue; }
    if (!c || c.v !== 1 || typeof c.id !== 'string' || !c.id || typeof c.capability !== 'string'
      || !CARD_KINDS.includes(c.kind as CardKind) || typeof c.title !== 'string') continue;
    cards.push({ v: 1, id: c.id, capability: c.capability, kind: c.kind as CardKind, title: c.title });
  }
  return cards;
}

function withCards(record: ActivityRecord, output: unknown): ActivityRecord {
  const found = extractCards(output);
  if (found.length === 0) return record;
  const cards = record.cards ? record.cards.slice() : [];
  for (const c of found) if (!cards.some((x) => x.id === c.id)) cards.push(c);
  return { ...record, cards };
}

/**
 * UI BLOCKS -- the SAME rule as `scripts/core/agent-activity.js#extractUiBlocks` (held by
 * the shared normalized fixtures): each well-formed `<exsecai-ui>{json}</exsecai-ui>` in a
 * tool_end output becomes a UiBlock, deduped by id; a malformed one is ignored.
 */
const UI_ENVELOPE = /<exsecai-ui>(.*?)<\/exsecai-ui>/g;

export function extractUiBlocks(output: unknown): UiBlock[] {
  if (typeof output !== 'string' || !output.includes('<exsecai-ui>')) return [];
  const blocks: UiBlock[] = [];
  for (const m of output.matchAll(UI_ENVELOPE)) {
    let b: Record<string, unknown>;
    try { b = JSON.parse(m[1]) as Record<string, unknown>; } catch { continue; }
    if (!b || b.v !== 1 || typeof b.id !== 'string' || !b.id || typeof b.title !== 'string'
      || typeof b.source !== 'string') continue;
    blocks.push({ v: 1, id: b.id, title: b.title, source: b.source });
  }
  return blocks;
}

function withUiBlocks(record: ActivityRecord, output: unknown): ActivityRecord {
  const found = extractUiBlocks(output);
  if (found.length === 0) return record;
  const ui = record.ui ? record.ui.slice() : [];
  for (const b of found) if (!ui.some((x) => x.id === b.id)) ui.push(b);
  return { ...record, ui };
}

/**
 * CLIENT-ONLY (not part of the drift-tested rule above): put a finished run's
 * live record on the run's LAST assistant message -- the last assistant message
 * after the last user message. Returns `messages` itself when there is nothing
 * to attach or no assistant message in the run, so a no-op sets no state.
 * Contract: docs/plans/2026-09-28-agent-activity.md section 10 "Wire".
 */
export function attachActivityToRun<M extends { role: string; activity?: ActivityRecord }>(
  messages: M[],
  record: ActivityRecord | null,
): M[] {
  if (!record || record.items.length === 0) return messages;
  for (let i = messages.length - 1; i >= 0; i--) {
    const role = messages[i].role;
    if (role === 'user') return messages;
    if (role === 'assistant') {
      const next = messages.slice();
      next[i] = { ...messages[i], activity: record };
      return next;
    }
  }
  return messages;
}

/** A seed off the wire (`chat_history.runActivity` / `agent_history.runActivity`): a record or null. */
export function activitySeed(value: unknown): ActivityRecord | null {
  if (!value || typeof value !== 'object') return null;
  return Array.isArray((value as { items?: unknown }).items) ? (value as ActivityRecord) : null;
}

/** Tool items from index `from` on -- the tools of the current step, for the phase. */
export function toolItemsFrom(record: ActivityRecord | null, from: number): ToolItem[] {
  if (!record) return [];
  return record.items.slice(from).filter((item): item is ToolItem => item.kind === 'tool');
}

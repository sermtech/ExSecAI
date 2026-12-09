/**
 * Agent activity -- the TypeScript mirror of the server contract.
 *
 * Normalized events come from each harness's translator (server:
 * `scripts/core/agent-backend.js` typedef); the record is built by
 * `scripts/core/agent-activity.js#reduceActivity` on the server and by
 * `./agent-activity.ts#reduceActivity` here, under ONE rule. Contract and the
 * measured harness facts: docs/plans/2026-09-28-agent-activity.md section 10.
 */

export type ThinkingReport = 'text' | 'redacted' | 'none';

export interface ActivityCapabilities {
  thinking: ThinkingReport;
  toolInput: boolean;
  toolOutput: boolean;
  toolProgress: boolean;
}

/**
 * `truncated` is set by the SERVER's cap (`capActivityEvent`) on the event it
 * sends, so a capped value says so live and not only after a reload: the
 * characters dropped from this delta, or from this tool's input / output.
 */
export type ActivityEvent =
  | { type: 'thinking_start' }
  | { type: 'thinking_delta'; delta: string; truncated?: number }
  | { type: 'thinking_end'; redacted?: true; tokens?: number }
  | { type: 'tool_start'; stepId: string; tool: string; input: unknown; truncated?: { input?: number } }
  | { type: 'tool_update'; stepId: string; output: string; truncated?: { output?: number } }
  | { type: 'tool_end'; stepId: string; outcome: 'ok' | 'error'; output?: string; truncated?: { output?: number } };

export interface ThinkingItem {
  kind: 'thinking';
  text: string;
  open?: true;
  redacted?: true;
  tokens?: number;
  /** Characters dropped by the per-run thinking cap. */
  truncated?: number;
}

export interface ToolItem {
  kind: 'tool';
  stepId: string;
  tool: string;
  input: unknown;
  status: 'running' | 'done' | 'error';
  startedAt: number;
  endedAt?: number;
  output?: string;
  /** The tool had output that was NOT saved (the save setting, or the record cap). */
  outputOmitted?: true;
  /** Characters dropped by the input / output caps. */
  truncated?: { input?: number; output?: number };
}

export type ActivityItem = ThinkingItem | ToolItem;

/**
 * A capability card referenced from a tool result (docs/plans/2026-09-28-chat-capabilities.md
 * 6.4-6.5): ids and a title only, never output -- so it is kept at every save level.
 * Its live state is fetched from the server (`GET /api/capabilities/cards/:id`).
 */
export type CardKind = 'confirm' | 'client_action' | 'job';
export interface CardRef {
  v: 1;
  id: string;
  capability: string;
  kind: CardKind;
  title: string;
}

/**
 * A `show_ui` block (docs/plans/2026-10-08-generative-ui.md 4.1): unlike a card it
 * CARRIES its content -- OpenUI Lang source -- and is kept at every save level.
 */
export interface UiBlock {
  v: 1;
  id: string;
  title: string;
  source: string;
}

export interface ActivityRecord {
  v: 1;
  harness: string;
  reported: ActivityCapabilities;
  items: ActivityItem[];
  /** Capability cards the run's tools returned, in order, deduped by id. */
  cards?: CardRef[];
  /** show_ui blocks the run's tools returned, in order, deduped by id. */
  ui?: UiBlock[];
  /** Characters dropped by the whole-record cap. */
  truncated?: number;
}

export interface ReduceContext {
  harness: string;
  reported: ActivityCapabilities;
  now: number;
}

/**
 * What is SAVED with a reply -- the `chat_activity_save` setting. Mirror of
 * `scripts/core/agent-activity.js` SAVE_LEVELS / DEFAULT_SAVE_LEVEL, held to it
 * by a drift test (agent-activity.test.ts). Owner ruling 2026-09-28: the default
 * does NOT save tool output.
 */
export const CHAT_ACTIVITY_SAVE_LEVELS = ['none', 'steps', 'full'] as const;
export type ChatActivitySaveLevel = typeof CHAT_ACTIVITY_SAVE_LEVELS[number];
export const DEFAULT_CHAT_ACTIVITY_SAVE: ChatActivitySaveLevel = 'steps';

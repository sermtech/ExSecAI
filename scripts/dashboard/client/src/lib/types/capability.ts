import type { ClientActionType } from '../capability-client-actions';
/**
 * Chat capabilities -- the client mirror of the FROZEN contract in
 * docs/plans/2026-09-28-chat-capabilities.md sections 6.2-6.6 (server:
 * scripts/dashboard/server/lib/capabilities/ and routes/system/capabilities.js).
 * `CardRef` (the envelope a tool result carries) lives beside the activity
 * record in lib/agent-activity-types.ts; this file holds what the server
 * answers about a card and a job.
 */
import type { CardKind, CardRef } from '../agent-activity-types';

export type CapabilityRisk = 'read' | 'write' | 'spend' | 'irreversible';

export interface CapabilityActionDescription {
  name: string;
  risk: CapabilityRisk;
  summary: string;
  /** JSON schema of the action's params. */
  params: Record<string, unknown>;
}

export interface CapabilityDescription {
  id: string;
  title: string;
  description: string;
  actions: CapabilityActionDescription[];
}

export type CardState = 'pending' | 'running' | 'done' | 'canceled' | 'expired' | 'failed';

/** `GET /api/capabilities/cards/:cardId` -- the card record, current state (6.3). */
export interface CardRecord {
  v: 1;
  id: string;
  capability: string;
  action: string;
  kind: CardKind;
  state: CardState;
  title: string;
  /** The one line a confirm card shows: what will run. */
  describe?: string;
  params: Record<string, unknown>;
  /** Set once the card runs (confirm) or its client action started (client_action). */
  jobId?: string;
  error?: string;
  /** client_action cards: WHICH action the browser performs (from the capability). */
  clientAction?: { type: ClientActionType; label: string };
  /** Milliseconds since the epoch (the server's card store). */
  createdAt: number;
  updatedAt: number;
  expiresAt?: number;
}

/**
 * `POST /api/capabilities/invoke` answer. `card` is typed as the envelope's
 * shape (id, capability, kind, title) because that is all the client reads from
 * it: the live state is always re-read through `GET /cards/:id`.
 */
export interface InvokeCapabilityResult {
  text: string;
  card?: CardRef;
}

export interface InvokeCapabilityInput {
  capability: string;
  action: string;
  params: Record<string, unknown>;
  origin?: string;
}

/** A2A-style task status (6.6). */
export type JobStatus = 'submitted' | 'working' | 'input_required' | 'completed' | 'failed' | 'canceled';

export interface JobFeedEntry {
  ts?: string;
  who?: string;
  text: string;
}

export interface JobControl {
  action: string;
  label: string;
  risk: CapabilityRisk;
}

/** The snapshot the hub topic `capability-job:<capability>/<id>` carries (6.6). */
export interface JobSnapshot {
  capability: string;
  id: string;
  title: string;
  status: JobStatus;
  startedAt?: string;
  endedAt?: string;
  progress?: { done: number; total?: number; label?: string };
  /** Last 50 entries, oldest first. */
  feed: JobFeedEntry[];
  result?: { text: string };
  /** The feature's own page. */
  page: string;
  controls: JobControl[];
}

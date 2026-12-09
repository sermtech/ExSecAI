// Council feature types (rebuilt). A council = a question + a panel of personas
// that deliberate live; the server streams events over SSE and ends with a verdict.

// A seat may run on Pi or on Claude Code ('claude' and 'claude-code' are the two
// spellings the server accepts for the same harness).
export type CouncilBackend = 'pi' | 'claude' | 'claude-code';
// The council-level tier is written by the deliberation header and only ever
// carries the two canonical spellings.
export type CouncilLevelBackend = 'pi' | 'claude-code';
export type CouncilTools = 'none' | 'read-only' | 'full';
export type CouncilContext = 'none' | 'standard' | 'full';
export type CouncilWorkflow = 'full' | 'quick' | 'debate-to-consensus' | 'fanout';
export type CouncilStatus = 'idle' | 'running' | 'complete' | 'stopped' | 'failed';
export type CouncilMode =
  | 'transcript' | 'stage' | 'columns' | 'focus'
  | 'split' | 'threaded' | 'timeline' | 'briefing';

export interface CouncilSeat {
  id: string;
  label: string;
  persona: string;
  instructions: string;
  // null = INHERIT the council-level harness. An ABSENT backend still means
  // 'pi' server-side (the historical seat default), which is why every council
  // already on disk pins 'pi' on every seat.
  backend: CouncilBackend | null;
  // null = inherit the council model, then the Settings default_model.
  model: string | null;
  tools: CouncilTools;
  context: CouncilContext;
  skills: string[];
  canEnd: boolean;
  temperature: number;
}

export interface CouncilMessage {
  id: string;
  speaker: string;   // seat id, or 'user'
  label: string;
  round: number;
  content: string;
  ts: string;
}

export interface CouncilVerdict {
  markdown: string;
}

// Accumulated per-run usage/cost (usage-accumulator shape). Mirrors the server's
// CostSummary; Claude seats contribute real cost (total_cost_usd + token counts).
export interface CouncilUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  totalTokens: number;
  totalUsd: number;
  turns: number;
}

export interface CouncilCost {
  total: CouncilUsage;
  perSeat: Record<string, CouncilUsage>;
}

export interface CouncilSummary {
  id: string;
  folder: string;
  name: string;
  question: string;
  status: CouncilStatus;
  currentRound: number;
  rounds: number;
  workflow: CouncilWorkflow;
  defaultMode: CouncilMode;
  panelCount: number;
  messageCount: number;
  createdAt: string | null;
  schedule?: string | null;
  /** Attached workspace directory, or null (the normal case). */
  workspaceDir?: string | null;
}

export interface Council {
  id: string;
  folder: string;
  name: string;
  question: string;
  brief: string | null;
  panel: CouncilSeat[];
  // Council-level tier of the harness/model cascade. Both default to null =
  // inherit: a seat that pins its own value always wins, a seat with null
  // follows these, and these falling through land on 'pi' / the Settings
  // default_model / the harness default.
  backend: CouncilLevelBackend | null;
  model: string | null;
  workflow: CouncilWorkflow;
  rounds: number;
  defaultMode: CouncilMode;
  status: CouncilStatus;
  currentRound: number;
  createdAt: string;
  verdict: CouncilVerdict | null;
  messages: CouncilMessage[];
  running?: boolean;
  schedule?: string | null;
  cost?: CouncilCost | null;
  /**
   * OPTIONAL workspace attachment. null = unattached, which is what most
   * councils are (a personal decision has no directory). When set, every seat's
   * file tools root there instead of the data root, and the workspace
   * context.md rides in front of the brief.
   */
  workspaceDir?: string | null;
}

export type CouncilSeatDraft = Partial<CouncilSeat> & { label: string; persona: string };

export interface CouncilTemplate {
  id: string;
  name: string;
  kind?: string;
  description?: string;
  workflow: CouncilWorkflow;
  rounds: number;
  panel: CouncilSeatDraft[];
}

export interface CreateCouncilInput {
  name?: string;
  question?: string;
  brief?: string | null;
  template?: string;
  panel?: CouncilSeatDraft[];
  workflow?: CouncilWorkflow;
  rounds?: number;
  /** Optional workspace attachment; omit or null to leave the council unattached. */
  workspaceDir?: string | null;
}

// Edit an existing council (PUT). Whitelisted fields only; merged server-side.
export interface UpdateCouncilInput {
  name?: string;
  question?: string;
  brief?: string | null;
  panel?: CouncilSeat[];
  // The council-level cascade tier. Sent alone (never alongside panel) by the
  // deliberation header, and refused with 409 while the council is running.
  backend?: CouncilLevelBackend | null;
  model?: string | null;
  workflow?: CouncilWorkflow;
  rounds?: number;
  defaultMode?: CouncilMode;
  /** Set to attach a workspace, null to detach. */
  workspaceDir?: string | null;
}

// --- live event stream (GET /api/councils/:id/stream-events) ---

export type CouncilStreamEvent =
  | { type: 'replay'; data: { messages: CouncilMessage[]; running: boolean } }
  | { type: 'council_start'; data: { id: string; workflow: string; rounds: number } }
  | { type: 'round_start'; data: { round: number } }
  | { type: 'speaker_start'; data: { speaker: string; label: string; round: number } }
  | { type: 'token'; data: { speaker: string; delta: string } }
  | { type: 'message'; data: { message: CouncilMessage } }
  | { type: 'round_end'; data: { round: number } }
  | { type: 'converged'; data: { round: number } }
  | { type: 'concluded'; data: { round: number; speaker: string; label: string } }
  | { type: 'speaker_error'; data: { speaker: string; error: string; round: number } }
  | { type: 'verdict'; data: { verdict: CouncilVerdict } }
  | { type: 'verdict_error'; data: { error: string } }
  | { type: 'council_end'; data: { status: CouncilStatus } }
  | { type: 'stream_end'; data: Record<string, never> };

// Derived live view of a running council (folded from the event stream).
export type LiveStatus = 'idle' | 'deliberating' | 'consensus' | 'stuck' | 'complete' | 'failed';

export interface CouncilLiveState {
  messages: CouncilMessage[];          // finalized, in order
  streaming: Record<string, string>;   // seat id -> partial text of the in-flight turn
  speakingId: string | null;           // seat currently speaking
  currentRound: number;
  status: LiveStatus;
  converged: boolean;
  concludedBy: string | null;          // label of the seat that ended the rounds, if any
  verdict: CouncilVerdict | null;
  verdictError: string | null;
  done: boolean;                        // stream_end seen
}

// Agent Management

/** One validator finding for an agent pack (`core/agent-pack-validate.js`). */
export interface AgentFinding {
  level: 'error' | 'warning';
  file: string;
  where: string;
  message: string;
}

/** The parsed pack: `frontmatter` is the raw key/value map of agent.md. */
export interface ExpertProfile {
  name: string;
  body: string;
  frontmatter: Record<string, string>;
  skills: string[];
}

/**
 * A pack that does not parse answers 200 with `profile: null` and this, so the
 * page can say why instead of going blank.
 */
export interface ExpertProfileError {
  field: null;
  message: string;
}

/** `GET /api/agents/:name`. `content` is the raw agent.md text. */
export interface Agent {
  name: string;
  content: string;
  source: string;
  editable: boolean;
  external: boolean;
  findings: AgentFinding[];
  profile: ExpertProfile | null;
  profileError: ExpertProfileError | null;
}

/** One entry of `MEMORY/evolution/insights.md`, parsed by `self-evolution.js`. */
export interface ExpertInsight {
  id: string;
  date: string;
  context: string;
  /** null for every insight written before attribution existed. */
  agent: string | null;
  score: number;
  uses: number;
  type: string;
  title: string;
}

/**
 * `GET /api/agents/:name/insights`. `insights` is ALREADY filtered to this
 * expert server-side; `unattributedCount` is what keeps an empty list honest
 * instead of reading as "this expert has learned nothing".
 */
export interface AgentInsights {
  agent: string;
  insights: ExpertInsight[];
  unattributedCount: number;
  totalCount: number;
}

/**
 * One own skill of an agent (`GET /api/agents/:name/skills`): AGENTS/<slug>/skills/<name>/SKILL.md.
 * Only the owner approves or rejects a `proposed` one; `problems` is non-empty for a broken SKILL.md.
 */
export interface AgentSkill {
  name: string;
  description: string;
  status: 'proposed' | 'approved' | '';
  proposed: string;
  approved: string;
  problems: string[];
}

/** One row of `GET /api/agents`. `findings` is empty when clean (and for external agents). */
export interface AgentSummary {
  name: string;
  id: string;
  /** The one-line description. */
  role: string;
  fileName: string;
  source: string;
  editable: boolean;
  external: boolean;
  findings: AgentFinding[];
}

/** One agent's wake-ups, from `GET /api/agents/wake-state`: 'mixed' means some of its wake tasks are paused and some are not. */
export type WakeStateKind = 'paused' | 'running' | 'mixed';
export interface WakeAgentState {
  slug: string;
  state: WakeStateKind;
  tasks: { name: string; status: string | null }[];
  /** The agent's last run, from its runs/INDEX.md; null when it never ran. Not a task's `Last Run` field. */
  lastRun?: { at: string; kind: string; status: string } | null;
}
/** One agent's "Run now" task, from `GET /api/agents/run-now-state`: `active` = queued or running. */
export interface RunNowState {
  slug: string;
  status: string | null;
  active: boolean;
}
/** `GET /api/agents/:name/memory`: the agent's MEMORY.md and the files under its MEMORY/ folder (read only). */
export interface AgentMemory {
  agent: string;
  private: boolean;
  memory: string;
  topics: string[];
}
/** The answer of a pause or play: the wake tasks changed and the ones left alone (a task running now is never touched). */
export interface WakeChangeResult {
  ok: boolean;
  changed: string[];
  skipped: { name: string; reason: string }[];
}

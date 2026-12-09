import type { TtsBackend } from '../ttsEngines';

export interface Event {
  type: 'audit' | 'stats' | 'commitment';
  task?: string;
  ts: string;
  _lineIndex?: number;
  action?: string;
  input?: unknown;
  subagent?: boolean;
  completed?: string;
  status?: string;
  tokens?: { input: number; output: number; cacheRead?: number; cacheWrite?: number };
  cost?: number;
  messageCount?: number;
  toolCallCount?: number;
  direction?: 'inbound' | 'outbound';
  to?: string;
  from?: string;
  commitment?: string;
  due?: string;
  commitmentStatus?: string;
  details?: Record<string, unknown>;
}

export interface DailyCost {
  date: string;
  total_usd: number;
  session_count: number;
}

export interface CostSummary {
  today: number;
  budget: number;
  budgetEnabled: boolean;
  remaining: number;
  sessionCount: number;
}

export interface Project {
  name: string;
  enabled: boolean;
  order: number;
  isDefault: boolean;
  taskCount: number;
  statusCounts: Record<string, number>;
}

export interface AnalyticsRecentRun {
  task: string;
  date: string;
  cost: number;
  inputTokens: number;
  outputTokens: number;
  toolCalls: number;
  status: string;
  model: string | null;
}

/**
 * `GET /api/analytics` (`scripts/core/parse-events.js`). A chat turn has no
 * status, so since LIBA-05 the server counts chat turns apart from runs:
 * successRate, costPerTask, recentRuns and every per-run figure are RUNS ONLY,
 * while totalCost and the token totals are all spend (runs + chat turns).
 */
export interface Analytics {
  successRate: { completed: number; failed: number; total: number };
  tokensByDate: Array<{ date: string; input: number; output: number }>;
  costPerTask: Array<{ name: string; totalCost: number; runs: number; avgCost: number }>;
  summaryStats: {
    /** Runs plus chat turns. */
    totalCost: number;
    totalRuns: number;
    /** Runs only; totalCost minus chatTurns.cost. */
    runCost: number;
    avgCostPerRun: number;
    avgTokensPerRun: number;
    /** Runs plus chat turns. */
    totalInputTokens: number;
    totalOutputTokens: number;
  };
  chatTurns: { count: number; cost: number; inputTokens: number; outputTokens: number };
  recentRuns: AnalyticsRecentRun[];
}

// TTS types
export interface TtsVoice {
  id: string;
  name: string;
  language: string;
}

export interface TtsSettings {
  enabled: boolean;
  /**
   * Who speaks: 'browser' = this device's speechSynthesis, or a server engine
   * ('kokoro', 'pocket') that synthesizes and streams PCM. The server picks the
   * voice and speed of a server engine from voice.json.
   */
  backend: TtsBackend;
  autoPlay: boolean;
  /** With autoPlay on: 'live' reads notes and reply as written, 'final' only the finished reply. */
  autoplayMode: 'live' | 'final';
  voice: string;
  speed: number;
  volume: number;
}

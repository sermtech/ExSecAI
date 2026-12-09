import {
  Circle, CircleAlert, CircleCheck, CircleX, CircleDot, CirclePause, CircleDashed, CircleSlash,
  CircleMinus, OctagonX, type LucideIcon,
} from 'lucide-react';

/**
 * The ONE status vocabulary of the build area (calm redesign, 2026-10-27): Ralph
 * loops, workflows, automation runs and canvas cards. A status is a small icon
 * plus a sentence-case word in a status colour -- never colour alone, never an
 * UPPERCASE badge. Kept out of StatusWord.tsx (react-refresh/only-export-components).
 *
 * A COUNT beside a status is one format everywhere: the word, a space, the
 * number in muted mono, no parentheses ("Failed 9") -- `StatusCount` renders it.
 */
export type StatusTone = 'ok' | 'err' | 'warn' | 'run' | 'muted';

export const TONE_CLASS: Record<StatusTone, string> = {
  ok: 'text-ok',
  err: 'text-err',
  warn: 'text-warn',
  run: 'text-accent',
  muted: 'text-fg-muted',
};

export interface StatusMeta { icon: LucideIcon; tone: StatusTone; word: string }

// One entry for every synonym, so they cannot drift apart.
const COMPLETE: StatusMeta = { icon: CircleCheck, tone: 'ok', word: 'Complete' };

/**
 * Engine state -> icon, tone, word. Every success state reads "Complete" and
 * every not-yet-begun step "Not started" (BUILD-07: the area said one state five
 * ways). `idle` stays "Idle": a loop or workflow at rest may have run before.
 */
const STATUS: Record<string, StatusMeta> = {
  idle: { icon: Circle, tone: 'muted', word: 'Idle' },
  pending: { icon: CircleDashed, tone: 'muted', word: 'Not started' },
  running: { icon: CircleDot, tone: 'run', word: 'Running' },
  gate_evaluating: { icon: CircleDot, tone: 'run', word: 'Checking gate' },
  evaluating: { icon: CircleDot, tone: 'run', word: 'Checking' },
  complete: COMPLETE,
  completed: COMPLETE,
  ok: COMPLETE,
  done: COMPLETE,
  success: COMPLETE,
  passed: { icon: CircleCheck, tone: 'ok', word: 'Passed' },
  failed: { icon: CircleX, tone: 'err', word: 'Failed' },
  error: { icon: CircleX, tone: 'err', word: 'Error' },
  halted: { icon: OctagonX, tone: 'warn', word: 'Halted' },
  paused: { icon: CirclePause, tone: 'warn', word: 'Paused' },
  stuck: { icon: CircleAlert, tone: 'warn', word: 'Stuck' },
  blocked: { icon: CircleSlash, tone: 'muted', word: 'Blocked' },
  skipped: { icon: CircleMinus, tone: 'muted', word: 'Skipped' },
  stopped: { icon: CircleMinus, tone: 'muted', word: 'Stopped' },
};

/** Sentence case for a status the map does not know: "needs_review" -> "Needs review". */
function sentence(status: string): string {
  const s = status.replace(/[_-]+/g, ' ').trim();
  return s ? s[0].toUpperCase() + s.slice(1).toLowerCase() : s;
}

export function statusMeta(status: string): StatusMeta {
  return STATUS[status] ?? { icon: Circle, tone: 'muted', word: sentence(status) };
}

export function statusWord(status: string): string {
  return statusMeta(status).word;
}

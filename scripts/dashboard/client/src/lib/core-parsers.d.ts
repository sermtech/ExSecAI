/**
 * Types for the server-side modules the schedule and arming tests import as
 * their ORACLE (the real grammar, not a mirror). They are untyped JS under
 * `scripts/core/`; the other modules the client imports from there ship a
 * `.d.ts` beside them, but that directory is the server's, so the two shapes the
 * tests use are declared here instead.
 */
declare module '*/core/schedule-parser.js' {
  export function parseScheduleString(schedule: string): { type: string } | null;
  export function scheduleToCron(schedule: string): string | null;
  export function computeNextRun(schedule: string, lastRun?: string): string | undefined;
}

declare module '*/core/trigger-parser.js' {
  export function parseTriggerConfig(content: string): null | { type: 'email'; account: string; query: string; pollMs: number } | { type: 'webhook'; token: string };
  export function parsePollMs(value: string | null | undefined): number;
}

declare module '*/core/rrule-adapter.js' {
  export function rruleToHumanLabel(rruleString: string): string;
}

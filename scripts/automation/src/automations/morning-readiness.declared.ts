/**
 * "Morning readiness" -- the FIRST automation that does what this engine is for.
 *
 * Everything the fold has proved so far is EQUIVALENCE: the graph engine running
 * the host's own Ralph workflows and producing the same trace. Equivalence proves
 * SAMENESS by construction, so none of it could ever show the engine doing
 * something the old one could not. Measured before this file existed:
 * `compile-workflow.ts` emits 3 of the schema's 9 node kinds and 1 of its 3 edge
 * kinds -- no `branch`, no `merge`, and not one `error` edge in production.
 *
 * This automation uses all three of the things that justified building a graph
 * at all, and `INTEGRATION-PLAN.md` section 9 names each of them:
 *
 *   BRANCH        structural control flow, not a paragraph of prose asking a
 *                 model to decide. `account-usable` picks a port; the untaken
 *                 side is `blocked` by the executor rather than by good manners.
 *   ERROR EDGE    "a single failing account must never abort" is `onError`, so a
 *                 dead Calendar API degrades the report instead of killing it.
 *   Ctx.key       "notify AT MOST ONCE" is an idempotency key derived from the
 *                 TRIGGER identity, never from the run -- so a retry cannot
 *                 write the summary twice.
 *
 * And its steps call a REAL non-Ralph capability: `google-all`, spawned the way
 * `trigger-daemon.js:110-118` already spawns it. Every previous body drove a
 * Ralph loop.
 *
 * READ-ONLY, DELIBERATELY. `auth-status` and `calendar-list` only read. The
 * owner lifted `AUTOMATION/AGENTS.md`'s live-account restriction for this work;
 * that is authorisation to USE the account, not licence to send mail or modify a
 * calendar, and nothing here writes to Google.
 *
 * Bodies are ordinary TypeScript the graph never reads; the wiring above each
 * one is the graph. That is the code-first decision, reached twice
 * independently.
 *
 * CAPABILITIES ARRIVE AS ARGUMENTS, per run. This file used module-level `let`s
 * and `bindGoogle`/`bindAccount`/`bindSink` until 2026-09-09; `define.ts` records
 * the two defects that shape cost, the worse one being that an unbound capability
 * throws inside a step body, rides the `error` edge, and reports a degraded but
 * SUCCESSFUL run.
 */

import { branch, ctxOf, merge, requireInput, rowsOf, step, trigger, workflow } from '../graph/authoring.ts';
import { defineAutomation } from '../graph/define.ts';

/** Rewritten by `scripts/new-automation.js` when you copy this under a new name. */
const ID = 'morning-readiness';

interface AuthResult {
  readonly email: string;
  readonly status: string;
  readonly scopeCount: number;
}

/** Today, as the two ISO instants `calendar-list` wants. */
function todayRange(now: Date): { min: string; max: string } {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
  return { min: start.toISOString(), max: end.toISOString() };
}

export default defineAutomation({
  id: ID,
  label: 'Morning readiness',

  /**
   * Everything this automation may ask Google for, and nothing more.
   *
   * ENFORCED, not descriptive: the host's capability wrapper refuses any command
   * outside this list, so `scripts/plan-automation.js` can state what this will
   * do outside the app without parsing the source and without being able to lie.
   * Both entries are reads -- see the READ-ONLY note above.
   */
  uses: ['google:auth-status', 'google:calendar-list'],

  /**
   * ONE CLOSURE PER RUN. `google`, `sink` and `account` are arguments, so two
   * concurrent runs cannot overwrite each other's -- and an unwired capability is
   * a `TypeError` here, before any node runs, rather than a throw inside a step
   * body that the `error` edge would dutifully turn into "calendar UNAVAILABLE".
   */
  build({ google, sink, account }) {
    // REFUSED AT BUILD TIME, not at the first Google call. This automation
    // reports on one account and cannot invent it; failing here stops the run
    // instead of degrading it down the error edge.
    if (!account) {
      throw new Error(
        `${ID} needs an account: add an "Automation Account: <email>" ` +
          'field to the task that runs it.',
      );
    }

    return workflow(ID, 'Morning readiness', [
      trigger('wake'),

      // 1. IS THE ACCOUNT ALIVE? `gw auth-status` is a purpose-built detector for
      //    silent OAuth revocation that the root rail names as its own example of a
      //    fully-built capability with ZERO callers in `scripts/`. This is its first
      //    caller.
      step('auth', { after: ['wake'] }, async (): Promise<AuthResult> => {
        const out = await google('auth-status', ['--email', account]) as
          { data?: { email?: string; status?: string; scopes?: unknown[] } };
        const data = out?.data;
        if (!data?.status) throw new Error('auth-status returned no status field');
        return {
          email: data.email ?? account,
          status: data.status,
          scopeCount: Array.isArray(data.scopes) ? data.scopes.length : 0,
        };
      }),

      // 2. THE BRANCH. Port 0 = usable, port 1 = needs re-auth. The executor blocks
      //    whichever side is not taken; nothing downstream has to check a flag.
      branch('account-usable', { after: ['auth'], outputs: ['ok', 'needs-reauth'] },
        async (ctx) => {
          const auth = ctxOf(ctx).inputs['auth'] as AuthResult;
          return auth.status === 'valid' ? 0 : 1;
        }),

      // 3. THE HAPPY PATH, with an ERROR EDGE. A Calendar outage must degrade the
      //    report, never abort the run -- which on the prose version of this is a
      //    sentence asking a model to please carry on.
      step('agenda', {
        after: [{ from: 'account-usable', port: 0 }],
        onError: 'agenda-unavailable',
      }, async (ctx) => {
        // `account-usable` is this step's DIRECT predecessor and a branch forwards
        // its own input, so this is the `auth` result -- reached by the edge that
        // exists rather than by naming a node two hops away.
        const auth = requireInput(ctx, 'account-usable') as AuthResult;
        const { min, max } = todayRange(new Date());
        const out = await google('calendar-list', [
          '--account', account, '--time-min', min, '--time-max', max, '--max-results', '10',
        ]);
        return { kind: 'agenda' as const, count: rowsOf(out, 'events').length, auth };
      }),

      // 4. WHERE THE ERROR EDGE GOES. It runs only when `agenda` throws, and the
      //    executor routes the failure here instead of failing the run.
      step('agenda-unavailable', {}, async (ctx) => {
        const cause = ctxOf(ctx).inputs['agenda'];
        const message = cause instanceof Error ? cause.message : String(cause);
        return { kind: 'degraded' as const, reason: message.slice(0, 200) };
      }),

      // 5. THE OTHER BRANCH PORT.
      step('reauth-needed', { after: [{ from: 'account-usable', port: 1 }] }, async (ctx) => {
        const auth = requireInput(ctx, 'account-usable') as AuthResult;
        return { kind: 'reauth' as const, status: auth.status, auth };
      }),

      // 6. FAN-IN. Exactly one of the three upstream paths fires; the executor runs a
      //    node when ANY input fired (`execute.ts#runNode`), so this collects
      //    whichever arrived rather than waiting for all three.
      // `auth` IS IN THIS LIST BECAUSE THIS NODE READS IT. `Ctx.inputs` carries only
      // DIRECT predecessors, so a node two hops away is simply not visible -- which
      // is the graph being honest about data flow. The first version of this file
      // reached for `inputs['auth']` here without an edge, got `undefined`, and a
      // `?? 'unknown'` fallback printed a plausible summary that was silently wrong.
      // Declaring the edge costs one word; the fallback cost correctness.
      //
      // Adding it does NOT make this run early: `drain` schedules a node only when
      // EVERY inbound edge is decided, so this still waits for all three paths.
      merge('summary', { after: ['auth', 'agenda', 'agenda-unavailable', 'reauth-needed'] },
        async (ctx) => {
          const c = ctxOf(ctx);
          const auth = requireInput(ctx, 'auth') as AuthResult;
          const parts: string[] = [`account ${auth.email}: ${auth.status}`];

          const agenda = c.inputs['agenda'] as { kind?: string; count?: number } | undefined;
          const degraded = c.inputs['agenda-unavailable'] as { kind?: string; reason?: string } | undefined;
          const reauth = c.inputs['reauth-needed'] as { kind?: string; status?: string } | undefined;

          if (agenda?.kind === 'agenda') parts.push(`${agenda.count} event(s) on the calendar today`);
          else if (degraded?.kind === 'degraded') parts.push(`calendar UNAVAILABLE: ${degraded.reason}`);
          else if (reauth?.kind === 'reauth') parts.push('calendar not read -- the account needs re-authorising');

          // AT MOST ONCE, keyed on the TRIGGER, not the run. A re-run of the same
          // trigger writes the same key, so the sink can refuse the second one.
          // Deriving it from `runId` instead is the exact drift this project
          // rejected in `Automation1/`.
          const summary = parts.join('; ');
          await sink(c.key('summary'), summary);
          return summary;
        }),
    ]);
  },
});

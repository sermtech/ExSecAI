/**
 * CREDENTIAL CANARY -- does the Google account this machine depends on still work?
 *
 * ---------------------------------------------------------------------------
 * NOT A TEMPLATE ANY MORE. THIS IS THE FROZEN TWIN.
 * ---------------------------------------------------------------------------
 *
 * The shipped template is the SPLIT form next door:
 * `credential-canary/graph.json` + `credential-canary/bodies.ts`. This file is
 * the MODULE form it was converted from, kept verbatim so the conversion can be
 * PROVED rather than asserted -- `test/automation-split-form.test.js` runs both
 * through the real loader against the same injected capabilities and compares
 * the canonical graph, the outcomes and every capability call.
 *
 * It is named `.legacy.ts` rather than `.declared.ts` on purpose: `listTemplates`
 * keys on that suffix, and two templates called `credential-canary` would be a
 * name the copier had to choose between. It still typechecks in place, and it is
 * still what `scripts/automation/test/example-automations.test.ts` drives -- the
 * split form's five behaviour tests reach it transitively through the
 * equivalence proof.
 *
 * DELETE IT at the Stage 5 closeout, when every template has moved and there is
 * nothing left to compare against. Until then it is evidence, not duplication.
 *
 * ---------------------------------------------------------------------------
 * WHAT IT IS DECOMPOSED FROM
 * ---------------------------------------------------------------------------
 *
 * Not a task -- a FINDING. The root `AGENTS.md` names
 * `google-all/lib/auth.py#check_auth` as its own example of the codebase's
 * most-repeated defect: a purpose-built detector for silent OAuth revocation,
 * exposed as `gw auth-status`, with ZERO callers in `scripts/`. Silent is the
 * whole problem: when the grant lapses, every automation that touches Google
 * starts failing for a reason none of them reports, and nobody finds out until a
 * briefing quietly stops arriving.
 *
 * ---------------------------------------------------------------------------
 * WHAT IT TEACHES
 * ---------------------------------------------------------------------------
 *
 *   branch        healthy or broken, structurally -- the untaken side is
 *                 `blocked` by the executor, not by an `if` inside a body.
 *   error edge    a probe that cannot run at all is BROKEN, not a crash. The
 *                 canary must survive the thing it is watching being unreachable.
 *   notify        keyed, so one occurrence can produce at most one message.
 *   state         a failure counter across runs. It is what turns "tell me it is
 *                 broken" into "tell me WHEN IT BREAKS", which is the difference
 *                 between a useful canary and a daily nag.
 *
 * DEFAULT TO SILENCE. A healthy run sends nothing. Only the TRANSITIONS speak:
 * the first failure, and the recovery. A canary that messages you every morning
 * to say it is fine is a canary you stop reading.
 */

import { branch, ctxOf, merge, requireInput, step, trigger, workflow } from '../graph/authoring.ts';
import { defineAutomation } from '../graph/define.ts';

/** Rewritten by `scripts/new-automation.js` when you copy this under a new name. */
const ID = 'credential-canary';

/** The one `auth-status` field that means "this grant still works". */
const HEALTHY_STATUS = 'valid';

interface Probe {
  readonly ok: boolean;
  readonly status: string;
  readonly detail: string;
}

interface Cursor {
  readonly consecutiveFailures: number;
  readonly lastOkAt: string | null;
  readonly lastStatus: string | null;
}

/** The cursor, with every field defaulted -- the first run has no file at all. */
function asCursor(raw: Record<string, unknown>): Cursor {
  return {
    consecutiveFailures: typeof raw['consecutiveFailures'] === 'number' ? raw['consecutiveFailures'] : 0,
    lastOkAt: typeof raw['lastOkAt'] === 'string' ? raw['lastOkAt'] : null,
    lastStatus: typeof raw['lastStatus'] === 'string' ? raw['lastStatus'] : null,
  };
}

export default defineAutomation({
  id: ID,
  label: 'Credential canary',

  uses: ['google:auth-status', 'notify', 'state'],

  build({ google, notify, sink, state, account }) {
    // REFUSED AT BUILD TIME. A canary with no account to watch is not a quiet
    // canary, it is a broken one -- and a broken one reports "all clear".
    if (!account) {
      throw new Error(
        `${ID} needs an account to watch: add an "Automation Account: <email>" field ` +
        'to the task that runs it.',
      );
    }

    return workflow(ID, 'Credential canary', [
      trigger('wake'),

      // 1. THE PROBE. `auth-status` answers the one question that matters and
      //    costs nothing.
      step('probe', { after: ['wake'], onError: 'probe-unreachable' }, async (): Promise<Probe> => {
        const out = await google('auth-status', ['--email', account]) as
          { data?: { status?: string; scopes?: unknown[] } };
        const status = out?.data?.status;
        if (typeof status !== 'string') throw new Error('auth-status returned no status field');
        const scopes = Array.isArray(out?.data?.scopes) ? out.data.scopes.length : 0;
        return {
          ok: status === HEALTHY_STATUS,
          status,
          detail: `status ${status}, ${scopes} scope(s)`,
        };
      }),

      // 2. THE ERROR EDGE. "The probe would not run" is a FAILURE OF THE THING
      //    BEING WATCHED, not a failure of the canary -- so it routes here and is
      //    treated as broken, rather than aborting the run and reporting nothing.
      step('probe-unreachable', {}, async (ctx): Promise<Probe> => {
        const cause = ctxOf(ctx).inputs['probe'];
        const message = cause instanceof Error ? cause.message : String(cause);
        return { ok: false, status: 'unreachable', detail: message.slice(0, 200) };
      }),

      // 3. HEALTHY OR BROKEN, structurally.
      branch('verdict', {
        after: ['probe', 'probe-unreachable'],
        outputs: ['healthy', 'broken'],
      }, async (ctx) => {
        const c = ctxOf(ctx);
        const probe = (c.inputs['probe'] ?? c.inputs['probe-unreachable']) as Probe;
        return probe.ok ? 0 : 1;
      }),

      // 4. HEALTHY. Silent unless this is a RECOVERY -- which the owner does want
      //    to hear, because it closes the alert he already got.
      step('healthy', { after: [{ from: 'verdict', port: 0 }] }, async (ctx) => {
        const c = ctxOf(ctx);
        const probe = requireInput(ctx, 'verdict') as Probe;
        const before = asCursor(await state.read());

        let told = false;
        if (before.consecutiveFailures > 0) {
          const result = await notify(
            c.key('recovered'),
            `[canary] ${account} is working again after ${before.consecutiveFailures} failed check(s).`,
          );
          told = result.sent;
        }

        await state.write({ consecutiveFailures: 0, lastOkAt: c.event.at, lastStatus: probe.status });
        return { spoke: told, was: before.consecutiveFailures, summary: `${account} healthy (${probe.detail})` };
      }),

      // 5. BROKEN. THE FIRST failure speaks; the rest only count. A daily alert
      //    for a grant that has been dead a week teaches the owner to ignore it.
      step('broken', { after: [{ from: 'verdict', port: 1 }] }, async (ctx) => {
        const c = ctxOf(ctx);
        const probe = requireInput(ctx, 'verdict') as Probe;
        const before = asCursor(await state.read());
        const failures = before.consecutiveFailures + 1;

        // WRITE THE COUNTER FIRST. If the send fails the count is still right, and
        // notify's own key is what stops a duplicate message -- two guards, and the
        // cheaper one runs first.
        await state.write({
          consecutiveFailures: failures,
          lastOkAt: before.lastOkAt,
          lastStatus: probe.status,
        });

        let told = false;
        if (failures === 1) {
          const since = before.lastOkAt ? ` Last good check: ${before.lastOkAt}.` : '';
          const result = await notify(
            c.key('broken'),
            `[canary] ${account} FAILED its credential check -- ${probe.detail}.` + since +
            ' Re-authorise with: gw authorize --email ' + account,
          );
          told = result.sent;
        }

        return {
          spoke: told,
          failures,
          summary: `${account} BROKEN (${probe.detail}), failure #${failures}`,
        };
      }),

      // 6. ONE DURABLE RECORD per occurrence, whether or not anything was sent.
      //    A run that stayed silent must still be distinguishable from a run that
      //    never happened.
      merge('record', { after: ['healthy', 'broken'] }, async (ctx) => {
        const c = ctxOf(ctx);
        const outcome = (c.inputs['healthy'] ?? c.inputs['broken']) as { summary: string; spoke: boolean };
        const line = `${outcome.summary}${outcome.spoke ? ' -- told you' : ' -- stayed quiet'}`;
        await sink(c.key('record'), line);
        return line;
      }),
    ]);
  },
});

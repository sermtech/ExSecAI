/**
 * agent-harnesses.js -- which harnesses exist, and what each access tier
 * actually means on each of them. Mounted at /api/agent-harnesses.
 *
 * ---------------------------------------------------------------------------
 * WHY THE WORDING COMES FROM THE SERVER AND NOT FROM THE CLIENT
 * ---------------------------------------------------------------------------
 *
 * This is the first UI to expose the access tier, and `core/agent-access.js`
 * owns its prose for a recorded reason. Owner ruling, 2026-09-10: read-only
 * means whatever the HARNESS means by it, so a description must name the
 * MECHANISM and say whose guarantee it is -- "read-only via claude-code's
 * --permission-mode plan (the guarantee is claude-code's, not this host's)".
 *
 * A picker that wrote its own label would either shorten that into a promise
 * this host cannot keep ("cannot write files") or drift from the flag actually
 * passed. `describeAccess` is a pure string function over two enums, so serving
 * it costs one request and removes the second copy entirely.
 *
 * The list can widen on an SDK upgrade. `test/automation-agent.test.js` pins
 * each descriptor so that is a red test rather than a silent one -- and because
 * this route derives from the same table, the UI cannot say the old thing after
 * the table has moved.
 */
import { Router } from 'express';

import { AGENT_HARNESSES } from '../../../../core/agent-harness.js';
import { AGENT_ACCESS, describeAccess } from '../../../../core/agent-access.js';

export default function agentHarnessesRouter() {
  const router = Router();

  router.get('/', (req, res) => {
    res.json({
      harnesses: AGENT_HARNESSES.map((harness) => ({
        harness,
        tiers: AGENT_ACCESS.map((access) => ({ access, description: describeAccess(harness, access) })),
      })),
      // NO DEFAULT TIER, and saying so is part of the contract: the safe tier
      // and the useful one differ, so absence means the author has not decided.
      // A client that filled one in would be making that decision silently.
      defaultAccess: null,
    });
  });

  return router;
}

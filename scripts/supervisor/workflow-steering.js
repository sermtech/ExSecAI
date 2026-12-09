/**
 * `steering.md` -- the operator's out-of-band directive file, and its parser.
 *
 * WHY THIS IS ITS OWN MODULE. It used to live inside `workflow-orchestrator.js`,
 * which `AUTOMATION/INTEGRATION-PLAN.md` stage 6 deletes. But steering is a FILE
 * FORMAT, not legacy execution: BOTH engines read it, and the graph engine
 * (`workflow-graph-runner.js#applySteering`) imported it straight out of the file
 * scheduled for demolition. Deleting the old engine would have taken the parser
 * the new one stands on with it. Moved out 2026-09-09 so the delete can be a
 * delete.
 *
 * The two engines apply the directives differently and that is deliberate --
 * `SKIP_PHASE` means "do not run it but CARRY ON" in both, which the graph
 * engine expresses as `controller.skip(id, {propagate: true})`. What they share
 * is what a line MEANS, which is this file.
 */

import fs from 'fs';
import path from 'path';
import { appendLog } from './workflow-utils.js';

/**
 * Check steering.md for directives.
 * Supports: HALT, SKIP_PHASE <id>
 * Deprecated (logs warning): RESTART_BRANCH, SWAP_PERSONA, PAUSE
 *
 * `test/workflow-steering-file.test.js` DERIVES the honoured and dead sets from
 * this function's source, so that the steering.md the generator writes cannot
 * advertise a directive nothing implements. Renaming the locals below, or
 * changing how a line is compared, will fail that test by design -- it says
 * "update this test" rather than failing obscurely.
 */
export function checkSteering(dir) {
  const steeringPath = path.join(dir, 'steering.md');
  if (!fs.existsSync(steeringPath)) return [];

  const content = fs.readFileSync(steeringPath, 'utf8');
  const logPath = path.join(dir, 'workflow.log');
  const directives = [];
  const knownDead = ['RESTART_BRANCH', 'SWAP_PERSONA', 'PAUSE'];

  for (const line of content.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//')) continue;

    if (trimmed === 'HALT') {
      directives.push({ type: 'halt' });
    } else if (trimmed.startsWith('SKIP_PHASE ')) {
      directives.push({ type: 'skip_phase', phaseId: trimmed.slice(11).trim() });
    } else if (knownDead.some(d => trimmed.startsWith(d))) {
      appendLog(logPath, `[WARN] Steering directive "${trimmed.split(' ')[0]}" is not implemented`);
    }
  }

  return directives;
}

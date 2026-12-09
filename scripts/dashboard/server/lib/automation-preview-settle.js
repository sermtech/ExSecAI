/**
 * automation-preview-settle.js -- close out the run record of a preview that was
 * stopped, so the DISK says what happened.
 *
 * WHY. Stop kills the preview child, and the child is the only writer of its
 * `run-record.json`; nothing is left to settle it, so the record stays `running`
 * with a `running` node. The run stream used to paper over that from the dashboard's
 * in-memory job, which a page reload or a server restart forgets -- and the canvas
 * then re-followed a dead run with a spinner. Settling at the source fixes every
 * reader at once.
 *
 * ONLY THE ENGINE'S OWN FUNCTIONS MOVE STATE (`run-record.ts#transitionRun` /
 * `transitionNode`, `node-outputs.ts#recordNodeOutput`), never a hand edit of the
 * JSON, so the transition tables stay the single authority. TypeScript is imported
 * lazily, like the rest of the service.
 */
import fs from 'fs';

/** The reason a stopped node carries (node-outputs.json message, read back by the run stream). */
export const STOPPED_BY_OWNER = 'stopped by the owner';

/**
 * Halt a stopped preview's record: run `running` -> `halted`, every `running` node
 * -> `failed` with the reason, and one `preview-stopped` event. A record that is
 * already terminal (the child finished before the kill landed) is left exactly as
 * it is. Nodes that finished keep their state and outputs; nodes that never
 * started stay `pending`.
 *
 * @param {string} dir the preview's run folder (holds run-record.json)
 * @returns {Promise<'settled'|'already-terminal'|'no-record'>}
 */
export async function settleStoppedPreview(dir) {
  const [recordModule, outputsModule] = await Promise.all([
    import('../../../automation/src/run/run-record.ts'),
    import('../../../automation/src/run/node-outputs.ts'),
  ]);
  const file = recordModule.runRecordPath(dir);
  if (!fs.existsSync(file)) return 'no-record';
  const record = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (record.status !== 'running') return 'already-terminal';

  const outputs = outputsModule.loadOrCreateNodeOutputs(dir, record.runId);
  for (const [key, node] of Object.entries(record.nodes)) {
    if (node.status !== 'running') continue;
    recordModule.transitionNode(record, key, 'failed');
    outputsModule.recordNodeOutput(dir, outputs, key, 'failed', { output: new Error(STOPPED_BY_OWNER) });
  }
  recordModule.transitionRun(record, 'halted');
  recordModule.recordEvent(record, 'preview-stopped', { reason: STOPPED_BY_OWNER });
  recordModule.saveRunRecord(dir, record);
  return 'settled';
}

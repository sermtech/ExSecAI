/**
 * The one definition of how long a Stop waits for a harness to confirm it.
 * Shared by both chat managers (workspace-agent-manager.js#abort,
 * agent-chat.js#stopTurn): a harness whose abort() never settles -- a tool that
 * ignores the abort signal -- would otherwise keep running behind a UI that
 * already reads "stopped", so an unconfirmed stop escalates to a dispose.
 */
import { withDeadline } from './agent-bootstrap.js';

export const STOP_GRACE_MS = 5000;

/**
 * True when the harness's abort promise fulfils within `ms`; false on timeout
 * or rejection (either way the caller escalates).
 * @param {Promise<unknown>} abortPromise
 * @param {number} ms
 */
export async function stopConfirmed(abortPromise, ms) {
  try {
    await withDeadline(abortPromise, ms, 'stop not confirmed');
    return true;
  } catch {
    return false;
  }
}

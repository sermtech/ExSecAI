/**
 * turn-watchdog.js -- decides when a chat turn is stuck and must be aborted.
 *
 * Two clocks, never both at once:
 * - INACTIVITY (no tool running): re-armed by every agent event, because any
 *   event proves the turn is alive. `queue_update` does not count -- it means a
 *   user queued a message, which says nothing about the agent.
 * - TOOL (one or more tools running): armed ONCE when the tool phase starts and
 *   left alone until every tool has ended. Progress ticks, queue updates and a
 *   second parallel tool do not move it. The old inline version in
 *   channel-router.js re-armed it on every event, so a hung `grep -r` that kept
 *   emitting nothing but a user's queued message pushed the abort out forever
 *   (2026-10-02, 18+ minutes).
 *
 * @param {{ inactivityMs: number, toolTimeoutMs: number, onTimeout: (reason: 'inactivity'|'tool_timeout') => void }} opts
 */
export function createTurnWatchdog({ inactivityMs, toolTimeoutMs, onTimeout }) {
  let timer = null;
  let activeTools = 0;
  let stopped = false;

  const arm = (ms, reason) => {
    clearTimeout(timer);
    timer = setTimeout(() => { if (!stopped) onTimeout(reason); }, ms);
  };

  return {
    start() {
      arm(inactivityMs, 'inactivity');
    },
    onEvent(event) {
      if (stopped) return;
      if (event.type === 'tool_execution_start') {
        activeTools++;
        if (activeTools === 1) arm(toolTimeoutMs, 'tool_timeout');
        return;
      }
      if (event.type === 'tool_execution_end') {
        activeTools = Math.max(0, activeTools - 1);
        if (activeTools === 0) arm(inactivityMs, 'inactivity');
        return;
      }
      if (activeTools > 0 || event.type === 'queue_update') return;
      arm(inactivityMs, 'inactivity');
    },
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
  };
}

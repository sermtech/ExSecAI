/**
 * A hang deadline that charges the work only for time this process was RUNNING.
 * The timer lives on the caller's event loop, and the dashboard's loop has frozen
 * for 17-301 s at a time (`[Stall]` in dashboard-health.log). A plain setTimeout
 * counts the freeze against the work, and when the loop resumes the expired timer
 * runs BEFORE the IPC read that would have delivered the answer.
 *
 * A sampler ticks every `stepMs`; any tick that arrives more than 2*stepMs after
 * the previous one means the process stalled, and the excess is added back when
 * the deadline fires, at most one budget per extension, so a hung worker still
 * fails soon after a long freeze. Mock-clock tests (setTimeout mocked, Date real)
 * see no stall, so the deadline fires exactly at the budget there.
 *
 * @param {number} budgetMs
 * @param {() => void} onExpire
 * @returns {() => void} disarm
 */
export function armLiveDeadline(budgetMs, onExpire) {
  const stepMs = Math.min(1000, Math.max(10, Math.floor(budgetMs / 10)));
  let last = Date.now();
  let stalledMs = 0;
  /** @type {ReturnType<typeof setTimeout>} */
  let sampler;
  /** @type {ReturnType<typeof setTimeout>} */
  let deadline;
  const measure = () => {
    const now = Date.now();
    stalledMs += Math.max(0, now - last - 2 * stepMs);
    last = now;
  };
  const sample = () => {
    measure();
    sampler = setTimeout(sample, stepMs);
  };
  const expire = () => {
    measure();
    if (stalledMs > 0) {
      const extendMs = Math.min(stalledMs, budgetMs);
      stalledMs = 0;
      deadline = setTimeout(expire, extendMs);
      return;
    }
    clearTimeout(sampler);
    onExpire();
  };
  sampler = setTimeout(sample, stepMs);
  deadline = setTimeout(expire, budgetMs);
  return () => {
    clearTimeout(sampler);
    clearTimeout(deadline);
  };
}

/**
 * council-scheduler.js -- fires scheduled councils via croner. In-memory jobs,
 * rebuilt by refresh() (boot + after any council mutation). Before a scheduled
 * restart, the previous verdict (if any) is exported to MEMORY so recurring
 * councils accumulate a decision log instead of overwriting themselves.
 */
import { Cron } from 'croner';
import { scheduleToCron } from '../../../../core/schedule-parser.js';

export function createCouncilScheduler(svc, { cronFactory, log = console } = {}) {
  const makeCron = cronFactory || ((expr, fn) => new Cron(expr, fn));
  let jobs = [];

  function refresh() {
    for (const j of jobs) { try { j.stop(); } catch { /* already stopped */ } }
    jobs = [];
    for (const c of svc.list()) {
      if (!c.schedule) continue;
      const expr = scheduleToCron(c.schedule);
      if (!expr) {
        log.warn?.(`[CouncilScheduler] Unparseable schedule on ${c.id}: "${c.schedule}" -- skipped`);
        continue;
      }
      const id = c.id;
      jobs.push(makeCron(expr, async () => {
        try {
          if (svc.isRunning(id)) {
            log.log?.(`[CouncilScheduler] ${id} still running -- skipped this fire`);
            return;
          }
          const current = svc.get(id);
          if (current?.verdict?.markdown) svc.exportVerdict(id);
          await svc.start(id);
          log.log?.(`[CouncilScheduler] fired ${id}`);
        } catch (err) {
          log.error?.(`[CouncilScheduler] fire failed for ${id}: ${err.message}`);
        }
      }));
    }
  }

  function stop() { for (const j of jobs) { try { j.stop(); } catch { /* noop */ } } jobs = []; }

  return { refresh, stop, jobCount: () => jobs.length };
}

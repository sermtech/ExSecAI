import { Router } from 'express';
import fs from 'fs';
import path from 'path';
import { readJsonFile } from '../../../../core/file-ops.js';
import { DEFAULT_SETTINGS } from '../../../../core/default-settings.js';
import { withErrorHandler } from '../../lib/route-helpers.js';

/**
 * @param {string} memoryDir
 * @param {string} configDir
 * @param {string} tasksDir
 * @param {ReturnType<typeof import('../../../../core/ledger-projection.js').createLedgerProjection>} ledger
 *   the shared read model over MEMORY/events.jsonl. The three ledger routes
 *   below re-read and re-parsed the whole 49 MB file per poll until 2026-10-07.
 */
export default function eventsRouter(memoryDir, configDir, tasksDir, ledger) {
  if (!ledger) throw new Error('eventsRouter requires the ledger projection (core/ledger-projection.js)');
  const router = Router();
  const dailyCostPath = path.join(memoryDir, 'daily_cost.json');
  const settingsPath = path.join(configDir, 'advanced-settings.json');

  // GET /api/events?type=&from=&to=&task=&limit=100
  router.get('/', withErrorHandler('read events', async (req, res) => {
    res.json(await ledger.events({
      type: req.query.type,
      from: req.query.from,
      to: req.query.to,
      task: req.query.task,
      limit: req.query.limit || 100,
    }));
  }));

  // GET /api/events/costs/daily?days=30
  router.get('/costs/daily', withErrorHandler('read daily costs', async (req, res) => {
    res.json(await ledger.dailyCosts(parseInt(req.query.days || '30', 10)));
  }));

  // GET /api/events/analytics?days=30
  router.get('/analytics', withErrorHandler('read analytics', async (req, res) => {
    res.json(await ledger.analytics(parseInt(req.query.days || '30', 10)));
  }));

  // GET /api/events/costs/summary
  router.get('/costs/summary', (req, res) => {
    const settings = { ...DEFAULT_SETTINGS, ...readJsonFile(settingsPath, {}) };
    let budget = settings.daily_cost_budget_usd;
    let budgetEnabled = settings.daily_cost_budget_enabled;

    let today = 0;
    let sessionCount = 0;
    try {
      const data = JSON.parse(fs.readFileSync(dailyCostPath, 'utf8'));
      const todayStr = new Date().toISOString().slice(0, 10);
      if (data.date === todayStr) {
        today = data.total_usd;
        sessionCount = data.session_count;
      }
    } catch {}

    res.json({
      today,
      budget,
      budgetEnabled,
      remaining: budgetEnabled ? Math.max(0, budget - today) : -1,
      sessionCount,
    });
  });

  // GET /api/events/activities - Recent task activities (moved from activities.js)
  //
  // ASYNC since 2026-10-07: the walk made ~600 readdirSync/existsSync/
  // readFileSync calls per poll (every 10 s per client), which froze the event
  // loop for seconds under disk contention. The data is tiny (175 KB across
  // 281 files live), so async I/O is the whole fix -- no cache. Rules, pinned by
  // test/events-activities-route.test.js: every `*_output` dir's own
  // result.json plus each non-dot subdir's; dot dirs never walked; a broken
  // file is logged and skipped.
  router.get('/activities', withErrorHandler('get activities', async (req, res) => {
    const limit = parseInt(req.query.limit || '20', 10);

    // Each step RETURNS its activities, concatenated in directory order, so
    // ties (and rows with no timestamp, which compare as NaN) come out of the
    // stable sort below in the same order the sequential walk produced.
    async function readResult(resultPath) {
      let raw;
      try {
        raw = await fs.promises.readFile(resultPath, 'utf8');
      } catch (err) {
        if (err.code === 'ENOENT') return [];
        console.error(`[activities] Failed to read ${resultPath}:`, err.message);
        return [];
      }
      try {
        const result = JSON.parse(raw);
        // NOTE (existing behaviour, flagged 2026-10-07): a DATED result.json
        // with no `task` is named after its date folder, not its task.
        const taskName = result.task || path.basename(path.dirname(resultPath)).replace('_output', '.md');
        return [{
          taskName,
          timestamp: result.completedAt,
          status: result.status,
          durationMs: result.durationMs,
          summary: result.summary ? result.summary.slice(0, 2) : [],
          metrics: result.metrics,
          role: result.metadata?.role,
        }];
      } catch (err) {
        console.error(`[activities] Failed to parse ${resultPath}:`, err.message);
        return [];
      }
    }

    async function walkOutput(outputDir) {
      const own = await readResult(path.join(outputDir, 'result.json'));
      let subEntries;
      try {
        subEntries = await fs.promises.readdir(outputDir, { withFileTypes: true });
      } catch (err) {
        console.error(`[activities] Failed to scan ${outputDir}:`, err.message);
        return own;
      }
      const dated = await Promise.all(subEntries
        .filter((sub) => sub.isDirectory() && !sub.name.startsWith('.'))
        .map((sub) => readResult(path.join(outputDir, sub.name, 'result.json'))));
      return own.concat(...dated);
    }

    async function walkTasks(dir) {
      let entries;
      try {
        entries = await fs.promises.readdir(dir, { withFileTypes: true });
      } catch (err) {
        if (err.code === 'ENOENT') return [];
        throw err;
      }
      const nested = await Promise.all(entries.filter((e) => e.isDirectory()).map((entry) => {
        const fullPath = path.join(dir, entry.name);
        if (entry.name.endsWith('_output')) return walkOutput(fullPath);
        if (!entry.name.startsWith('.')) return walkTasks(fullPath);
        return [];
      }));
      return [].concat(...nested);
    }

    const activities = await walkTasks(tasksDir);
    activities.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
    res.json(activities.slice(0, limit));
  }));

  return router;
}

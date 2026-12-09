import { Router } from 'express';
import { withErrorHandler } from '../../lib/route-helpers.js';
import {
  listThreads, listThreadsAsync, readThread, readThreadEvents, deleteThread, updateThread, listTriage,
  MAX_PLAN_TASKS, TERMINAL_STATUSES, THREAD_STATUSES,
} from '../../lib/thread-store.js';
import { getThreadDiff } from '../../lib/thread-diff-service.js';

/**
 * GET /api/threads?status=a,b -- threads across EVERY workspace in one read
 * (CROSS-16: Home made one per-workspace request per workspace on load). Each
 * row is the record GET /api/workspaces/:id/threads serves, plus `workspaceId`;
 * newest first. `status` is optional, comma-separated, and an unknown status is
 * a 400 naming it. A workspace whose directory is missing contributes nothing.
 * Mounted at top level in index.js.
 */
export function allThreadsRouter(wsManager) {
  const router = Router();
  router.get('/', withErrorHandler('list threads across workspaces', async (req, res) => {
    const raw = typeof req.query.status === 'string' ? req.query.status : '';
    const wanted = raw ? raw.split(',').map(s => s.trim()).filter(Boolean) : [];
    const unknown = wanted.filter(s => !THREAD_STATUSES.includes(s));
    if (unknown.length > 0) {
      return res.status(400).json({ error: `Unknown thread status: ${unknown.join(', ')} (known: ${THREAD_STATUSES.join(', ')})` });
    }
    const keep = wanted.length > 0 ? new Set(wanted) : null;
    const perWorkspace = await Promise.all(wsManager.list().map(async (ws) =>
      (await listThreadsAsync(ws.directory))
        .filter(t => !keep || keep.has(t.status))
        .map(t => ({ ...t, workspaceId: ws.id }))));
    const threads = perWorkspace.flat();
    threads.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
    res.json(threads);
  }));
  return router;
}

export default function workspaceThreadsRouter(wsManager, threadManager) {
  const router = Router({ mergeParams: true });
  function requireWorkspace(req, res) {
    const ws = wsManager.get(req.params.id);
    if (!ws) { res.status(404).json({ error: 'Workspace not found' }); return null; }
    return ws;
  }

  router.get('/', withErrorHandler('list threads', (req, res) => {
    const ws = requireWorkspace(req, res); if (!ws) return;
    res.json(listThreads(ws.directory));
  }));

  router.post('/', withErrorHandler('delegate thread', async (req, res) => {
    const ws = requireWorkspace(req, res); if (!ws) return;
    const { prompt, title, mode, model, planFirst, parentId, planStyle, attempts } = req.body || {};
    if (!prompt || !prompt.trim()) return res.status(400).json({ error: 'prompt is required' });
    // Delegation throws user-actionable validation errors (e.g. worktree mode on
    // a non-git workspace, or a bad attempts count). Surface the real reason as a
    // 400 instead of letting withErrorHandler bury it under a generic 500.
    try {
      // Optional best-of-N: when attempts >= 2, delegate N worktree siblings sharing
      // an attemptGroup. Default (attempts absent or 1) uses the single-thread path.
      if (Number.isInteger(attempts) && attempts >= 2) {
        const group = await threadManager.delegateAttempts(req.params.id, {
          prompt, title, mode, model, attempts, parentId: parentId ?? null,
        });
        return res.status(201).json(group);
      }
      const thread = await threadManager.delegate(req.params.id, {
        prompt, title, mode, model, planFirst, parentId: parentId ?? null, planStyle: planStyle ?? 'text',
      });
      res.status(201).json(thread);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  }));

  // GET /api/workspaces/:id/threads/triage
  // Must be defined BEFORE /:threadId so Express matches the literal 'triage'
  // before attempting the THREAD_ID_RE check in readThread (which would throw).
  router.get('/triage', withErrorHandler('list triage threads', (req, res) => {
    const ws = requireWorkspace(req, res); if (!ws) return;
    const sorted = listTriage(ws.directory);
    res.json(sorted);
  }));

  router.get('/:threadId', withErrorHandler('read thread', (req, res) => {
    const ws = requireWorkspace(req, res); if (!ws) return;
    const thread = readThread(ws.directory, req.params.threadId);
    if (!thread) return res.status(404).json({ error: 'Thread not found' });
    res.json({ ...thread, events: readThreadEvents(ws.directory, req.params.threadId) });
  }));

  router.get('/:threadId/diff', withErrorHandler('thread diff', async (req, res) => {
    const ws = requireWorkspace(req, res); if (!ws) return;
    const thread = readThread(ws.directory, req.params.threadId);
    if (!thread) return res.status(404).json({ error: 'Thread not found' });
    if (TERMINAL_STATUSES.has(thread.status)) {
      // Worktree is gone; return the pre-merge snapshot if available.
      return res.json(thread.mergedDiff || { base: null, files: [] });
    }
    res.json(await getThreadDiff(ws.directory, thread));
  }));

  const command = (name, fn) => withErrorHandler(name, async (req, res) => {
    const ws = requireWorkspace(req, res); if (!ws) return;
    await fn(req);
    const thread = readThread(ws.directory, req.params.threadId);
    if (!thread) return res.status(404).json({ error: 'Thread not found' });
    res.json(thread);
  });
  router.post('/:threadId/approve', command('approve plan', (req) =>
    threadManager.approve(req.params.id, req.params.threadId)));
  router.post('/:threadId/refine', command('refine plan', (req) =>
    threadManager.refinePlan(req.params.id, req.params.threadId, (req.body || {}).feedback)));
  router.post('/:threadId/steer', command('steer thread', (req) =>
    threadManager.steer(req.params.id, req.params.threadId, (req.body || {}).text)));
  router.post('/:threadId/stop', command('stop thread', (req) =>
    threadManager.stop(req.params.id, req.params.threadId)));
  router.post('/:threadId/merge', command('merge thread', (req) =>
    threadManager.merge(req.params.id, req.params.threadId)));
  router.post('/:threadId/request-changes', command('request changes', (req) =>
    threadManager.requestChanges(req.params.id, req.params.threadId, (req.body || {}).feedback)));
  router.post('/:threadId/mark-done', command('mark thread done', (req) =>
    threadManager.markDone(req.params.id, req.params.threadId)));
  router.post('/:threadId/continue', command('continue thread', (req) =>
    threadManager.continueThread(req.params.id, req.params.threadId, (req.body || {}).text)));
  router.post('/:threadId/comments', command('diff comment', (req) => {
    const { path: filePath, line, body, side } = req.body || {};
    if (!body || !body.trim()) throw new Error('comment body is required');
    // `side` names which file `line` counts in (CODE-02). A removed line exists
    // only in the OLD file, so its number would point the agent at the wrong
    // line of the file it has; say so. Absent reads as before (a file line).
    if (side !== undefined && side !== 'old' && side !== 'new') {
      throw new Error(`comment side must be "old" or "new", got ${JSON.stringify(side)}`);
    }
    const anchor = side === 'old'
      ? `${filePath}, line ${line} of the OLD file (a removed line)`
      : `${filePath}:${line}`;
    return threadManager.steer(req.params.id, req.params.threadId,
      `[Inline diff comment on ${anchor}]\n${body}`);
  }));
  router.post('/:threadId/read', withErrorHandler('mark read', (req, res) => {
    const ws = requireWorkspace(req, res); if (!ws) return;
    res.json(updateThread(ws.directory, req.params.threadId, { readAt: new Date().toISOString() }));
  }));

  // Edit the proposed task breakdown (only while awaiting approval). Tasks are
  // re-id-ed pt-1..n server-side so the client never controls ids.
  router.patch('/:threadId/plan-tasks', withErrorHandler('edit plan tasks', (req, res) => {
    const ws = requireWorkspace(req, res); if (!ws) return;
    const thread = readThread(ws.directory, req.params.threadId);
    if (!thread) return res.status(404).json({ error: 'Thread not found' });
    if (thread.status !== 'awaiting_approval') {
      throw new Error('Plan tasks can only be edited while awaiting approval');
    }
    const { tasks } = req.body || {};
    if (!Array.isArray(tasks)) throw new Error('tasks must be an array');
    if (tasks.length === 0) throw new Error('tasks must be a non-empty array');
    // Cap at MAX_PLAN_TASKS to prevent runaway fan-out (mirrors parseFencedTasks).
    const capped = tasks.slice(0, MAX_PLAN_TASKS);
    const normalized = capped.map((t, i) => {
      if (!t || typeof t.title !== 'string' || typeof t.prompt !== 'string' || !t.prompt.trim()) {
        throw new Error('each task needs a string title and a non-empty string prompt');
      }
      return { id: `pt-${i + 1}`, title: t.title.slice(0, 80), prompt: t.prompt.trim() };
    });
    res.json(updateThread(ws.directory, req.params.threadId, { planTasks: normalized }));
  }));

  router.post('/:threadId/approve-tasks', withErrorHandler('approve plan tasks', async (req, res) => {
    const ws = requireWorkspace(req, res); if (!ws) return;
    if (!readThread(ws.directory, req.params.threadId)) {
      return res.status(404).json({ error: 'Thread not found' });
    }
    const children = await threadManager.approveTasks(req.params.id, req.params.threadId);
    res.json({ parent: readThread(ws.directory, req.params.threadId), children });
  }));

  router.delete('/:threadId', withErrorHandler('delete thread', (req, res) => {
    const ws = requireWorkspace(req, res); if (!ws) return;
    res.json({ deleted: deleteThread(ws.directory, req.params.threadId) });
  }));

  return router;
}

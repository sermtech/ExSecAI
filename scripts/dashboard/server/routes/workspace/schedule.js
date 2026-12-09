import { Router } from 'express';
import fs from 'fs';
import path from 'path';
import { withErrorHandler } from '../../lib/route-helpers.js';
import { ensureDir, atomicWrite, readJsonFile } from '../../../../core/file-ops.js';
import { scheduleToCron } from '../../../../core/schedule-parser.js';

const ENTRY_ID_RE = /^[a-z0-9][a-z0-9-]{3,63}$/;
const VALID_MODES = new Set(['local', 'worktree']);

function schedulePath(workspaceDir) {
  return path.join(workspaceDir, '.exsecai', 'schedule.json');
}

function loadSchedule(workspaceDir) {
  const data = readJsonFile(schedulePath(workspaceDir), { entries: [] });
  return Array.isArray(data?.entries) ? { entries: data.entries } : { entries: [] };
}

function saveSchedule(workspaceDir, data) {
  ensureDir(path.join(workspaceDir, '.exsecai'));
  atomicWrite(schedulePath(workspaceDir), JSON.stringify(data, null, 2) + '\n');
}

function generateEntryId() {
  const ts = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 8);
  return `sch-${ts}-${rand}`;
}

/**
 * Workspace schedule REST API.
 * Schedule firings delegate to threadManager (source='automation', planFirst=false).
 *
 * @param {import('../../lib/workspace-manager.js').WorkspaceManager} wsManager
 * @param {ReturnType<import('../../lib/scheduler.js').createScheduler>} scheduler
 * @param {import('../../lib/thread-manager.js').ThreadManager} threadManager
 * @returns {import('express').Router}
 */
/**
 * Register an entry with the scheduler, converting human-readable schedules
 * to cron via scheduleToCron (falling back to raw cron if parsing fails).
 * When fired, the entry delegates to threadManager (source='automation', planFirst=false).
 * Logs and swallows registration errors -- one bad entry must not take down
 * the whole router mount or boot-time loader.
 */
function registerEntry(scheduler, ws, entry, threadManager) {
  const cronExpr = scheduleToCron(entry.cron) || entry.cron;
  try {
    scheduler.registerWorkspaceJob({
      workspaceId: ws.id,
      entryId: entry.id,
      cron: cronExpr,
      title: entry.title,
      prompt: entry.prompt,
      mode: entry.mode || 'local',
      threadManager,
    });
  } catch (err) {
    console.warn(`[WorkspaceSchedule] Failed to register ${ws.id}/${entry.id}:`, err.message);
  }
}

export default function workspaceScheduleRouter(wsManager, scheduler, threadManager) {
  const router = Router({ mergeParams: true });

  function requireWorkspace(req, res) {
    const ws = wsManager.get(req.params.id);
    if (!ws) {
      res.status(404).json({ error: 'Workspace not found' });
      return null;
    }
    return ws;
  }

  // GET /api/workspaces/:id/schedule
  router.get('/', withErrorHandler('list workspace schedule', (req, res) => {
    const ws = requireWorkspace(req, res);
    if (!ws) return;
    const data = loadSchedule(ws.directory);
    const jobsByEntry = new Map(scheduler.listWorkspaceJobs(ws.id).map(j => [j.entryId, j]));
    const entries = data.entries.map(e => {
      const job = jobsByEntry.get(e.id);
      return {
        ...e,
        nextRun: job?.nextRun || null,
        lastFired: job?.lastFired || null,
      };
    });
    res.json({ entries });
  }));

  // POST /api/workspaces/:id/schedule
  router.post('/', withErrorHandler('create workspace schedule entry', (req, res) => {
    const ws = requireWorkspace(req, res);
    if (!ws) return;
    const { cron, prompt, title, mode } = req.body || {};
    if (!cron || !cron.trim()) return res.status(400).json({ error: 'cron is required' });
    if (!prompt || !prompt.trim()) return res.status(400).json({ error: 'prompt is required' });
    const resolvedMode = mode || 'local';
    if (!VALID_MODES.has(resolvedMode)) return res.status(400).json({ error: 'mode must be local or worktree' });
    const data = loadSchedule(ws.directory);
    const entry = {
      id: generateEntryId(),
      cron: cron.trim(),
      title: (title && title.trim()) || prompt.split(/\r?\n/)[0].slice(0, 80),
      prompt: prompt.trim(),
      mode: resolvedMode,
      createdAt: new Date().toISOString(),
    };
    data.entries.push(entry);
    saveSchedule(ws.directory, data);
    registerEntry(scheduler, ws, entry, threadManager);
    res.status(201).json(entry);
  }));

  // DELETE /api/workspaces/:id/schedule/:entryId
  router.delete('/:entryId', withErrorHandler('delete workspace schedule entry', (req, res) => {
    const ws = requireWorkspace(req, res);
    if (!ws) return;
    const { entryId } = req.params;
    if (!ENTRY_ID_RE.test(entryId)) return res.status(400).json({ error: 'Invalid entry id' });
    const data = loadSchedule(ws.directory);
    const next = data.entries.filter(e => e.id !== entryId);
    if (next.length === data.entries.length) return res.status(404).json({ error: 'Entry not found' });
    saveSchedule(ws.directory, { entries: next });
    scheduler.unregisterWorkspaceJob(ws.id, entryId);
    res.json({ ok: true });
  }));

  return router;
}

/**
 * Load all workspace schedules from disk on server startup and register them
 * with the shared scheduler instance. Idempotent -- safe to call on reload.
 *
 * @param {import('../../lib/workspace-manager.js').WorkspaceManager} wsManager
 * @param {ReturnType<import('../../lib/scheduler.js').createScheduler>} scheduler
 */
/**
 * Load all workspace schedules from disk on server startup and register them
 * with the shared scheduler instance. Idempotent -- safe to call on reload.
 *
 * @param {import('../../lib/workspace-manager.js').WorkspaceManager} wsManager
 * @param {ReturnType<import('../../lib/scheduler.js').createScheduler>} scheduler
 * @param {import('../../lib/thread-manager.js').ThreadManager} threadManager
 */
export function loadAllWorkspaceSchedules(wsManager, scheduler, threadManager) {
  for (const ws of wsManager.list()) {
    if (!fs.existsSync(schedulePath(ws.directory))) continue;
    for (const entry of loadSchedule(ws.directory).entries) {
      registerEntry(scheduler, ws, entry, threadManager);
    }
  }
}

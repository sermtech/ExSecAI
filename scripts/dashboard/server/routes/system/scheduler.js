import { Router } from 'express';
import { spawn } from 'child_process';
import fs from 'fs';
import { updateFieldInContent } from '../../../../core/parse-task.js';
import { resolveTaskPath } from '../../../../core/task-scanner.js';
import { atomicWrite } from '../../../../core/file-ops.js';
import { parseScheduleString } from '../../../../core/schedule-parser.js';
import { supervisorArgv } from '../../../../supervisor/roots.js';
import { isRRuleSchedule } from '../../../../core/rrule-adapter.js';
import { setupSnapshotSSE } from '../../lib/snapshot-sse.js';
import { descriptorOptions } from '../../lib/stream-hub.js';

export default function schedulerRouter(scheduler, projectRoot, tasksDir, { hub } = {}) {
  const router = Router();

  // ONE definition of the scheduler-status snapshot stream (single-topic route
  // below + the multiplexed GET /api/stream).
  const statusStreamDescriptor = {
    name: 'scheduler-status',
    compute: () => scheduler.getStatus(),
    watch: scheduler.events,
    event: 'change',
  };
  if (hub) hub.register(statusStreamDescriptor);

  // GET /api/scheduler/status
  router.get('/status', (req, res) => {
    res.json(scheduler.getStatus());
  });

  // GET /api/scheduler/status/stream - SSE snapshot of scheduler status
  // Emits on scheduler state change (start/stop/fire/reload). Replaces 3s poll.
  router.get('/status/stream', (req, res) => {
    setupSnapshotSSE(req, res, descriptorOptions(statusStreamDescriptor, undefined));
  });

  // POST /api/scheduler/start
  router.post('/start', (req, res) => {
    try {
      scheduler.saveConfig({ enabled: true });
      scheduler.start();
      res.json({ ok: true, enabled: true });
    } catch (err) {
      console.error('[Scheduler] Failed to start/save:', err.message);
      res.status(500).json({ ok: false, enabled: scheduler.enabled, error: err.message });
    }
  });

  // POST /api/scheduler/stop
  router.post('/stop', (req, res) => {
    try {
      scheduler.saveConfig({ enabled: false });
      scheduler.stop();
      res.json({ ok: true, enabled: false });
    } catch (err) {
      console.error('[Scheduler] Failed to stop/save:', err.message);
      res.status(500).json({ ok: false, enabled: scheduler.enabled, error: err.message });
    }
  });

  // POST /api/scheduler/reload
  router.post('/reload', (req, res) => {
    scheduler.reloadAll();
    res.json({ ok: true });
  });

  // POST /api/scheduler/reschedule - update a task's schedule
  router.post('/reschedule', (req, res) => {
    const { taskName, newSchedule } = req.body;
    if (!taskName || !newSchedule) {
      return res.status(400).json({ error: 'taskName and newSchedule are required' });
    }
    // Validate schedule format: must be a recognized legacy format or valid RRULE
    if (typeof newSchedule !== 'string' || newSchedule.includes('\n') || newSchedule.includes('\r')) {
      return res.status(400).json({ error: 'Invalid schedule format' });
    }
    if (!isRRuleSchedule(newSchedule) && !parseScheduleString(newSchedule)) {
      return res.status(400).json({ error: `Unrecognized schedule format: "${newSchedule}"` });
    }
    try {
      const taskPath = resolveTaskPath(tasksDir, taskName);
      if (!fs.existsSync(taskPath)) {
        return res.status(404).json({ error: `Task not found: ${taskName}` });
      }
      let content = fs.readFileSync(taskPath, 'utf8');
      content = updateFieldInContent(content, 'Schedule', newSchedule);
      atomicWrite(taskPath, content);
      scheduler.reloadTask(taskName);
      res.json({ ok: true, taskName, schedule: newSchedule });
    } catch (err) {
      console.error(`[Scheduler] Reschedule error for ${taskName}:`, err.message);
      res.status(500).json({ error: err.message });
    }
  });

  // POST /api/scheduler/run-now - trigger supervisor run (moved from run.js)
  router.post('/run-now', (req, res) => {
    const child = spawn('node', supervisorArgv(), {
      cwd: projectRoot,
      stdio: 'pipe',
      windowsHide: true,
      env: { ...process.env, EXSECAI_DATA_DIR: projectRoot },
    });

    let output = '';
    child.stdout.on('data', d => { output += d.toString(); });
    child.stderr.on('data', d => { output += d.toString(); });
    child.on('error', (err) => {
      console.error('[Scheduler] Failed to spawn supervisor:', err.message);
    });
    child.on('close', (code) => {
      console.log(`Supervisor exited with code ${code}`);
    });

    res.json({ ok: true, message: 'Supervisor triggered.' });
  });

  return router;
}

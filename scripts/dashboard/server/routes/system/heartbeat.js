import { Router } from 'express';
import fs from 'fs';
import path from 'path';
import { parseTaskField, updateFieldInContent } from '../../../../core/parse-task.js';
import { scheduleToInterval } from '../../../../core/schedule-parser.js';

/**
 * When the heartbeat is next due. A PAUSED task has no next run: computing
 * lastRun + interval regardless of Status put it in the past by however long
 * the task had been paused (a task paused 202 days ago read "Next Run -290925m").
 */
export function heartbeatTiming({ status, lastRun, schedule, now = Date.now() }) {
  if (status === 'Paused') return { nextRun: null, minutesUntilNext: null, status: 'paused' };
  const intervalMs = schedule ? scheduleToInterval(schedule) : null;
  const lastRunTime = lastRun ? new Date(lastRun).getTime() : 0;
  const nextRun = (intervalMs && lastRunTime) ? new Date(lastRunTime + intervalMs) : null;
  return {
    nextRun,
    minutesUntilNext: nextRun ? Math.round((nextRun.getTime() - now) / 1000 / 60) : null,
    status: nextRun && nextRun.getTime() <= now ? 'overdue' : 'active',
  };
}

/**
 * REST API for heartbeat status and config.
 * Reads from TASKS/SELF/heartbeat.md (self-contained task file). A config save
 * reloads that task in the scheduler, or the old cadence runs until a restart.
 */
export default function heartbeatRouter(tasksDir, configDir, scheduler) {
  const router = Router();

  function getHeartbeatPath() {
    return path.join(tasksDir, 'SELF', 'heartbeat.md');
  }

  function readHeartbeatFile() {
    const hbPath = getHeartbeatPath();
    if (!fs.existsSync(hbPath)) return null;
    return fs.readFileSync(hbPath, 'utf8');
  }

  function buildConfigResponse(content) {
    const status = parseTaskField(content, 'Status');
    const schedule = parseTaskField(content, 'Schedule') || 'every 30 minutes';
    const activeHours = parseTaskField(content, 'Active Hours') || '07:00-20:00';
    const activeDays = parseTaskField(content, 'Active Days') || 'Mon, Tue, Wed, Thu, Fri, Sat, Sun';
    const lastRun = parseTaskField(content, 'Last Run');
    const scheduleMatch = schedule.match(/every\s+(\d+)\s+minutes/i);
    const intervalMinutes = scheduleMatch ? parseInt(scheduleMatch[1], 10) : 30;
    const [startStr, endStr] = activeHours.split('-').map(s => s.trim());
    return {
      enabled: status !== 'Paused',
      interval_minutes: intervalMinutes,
      active_hours_start: startStr || '07:00',
      active_hours_end: endStr || '20:00',
      active_days: activeDays.split(',').map(d => d.trim()),
      status: status || 'Completed',
      lastRun: lastRun || null,
    };
  }

  // GET /api/heartbeat/status
  router.get('/status', (req, res) => {
    try {
      const content = readHeartbeatFile();
      if (!content) {
        return res.json({
          configured: false,
          message: 'No heartbeat task found (TASKS/SELF/heartbeat.md)',
        });
      }

      const status = parseTaskField(content, 'Status');
      const lastRun = parseTaskField(content, 'Last Run');
      const schedule = parseTaskField(content, 'Schedule');
      const activeHours = parseTaskField(content, 'Active Hours');
      const activeDays = parseTaskField(content, 'Active Days');
      const agent = parseTaskField(content, 'Agent') || 'SELF';

      const enabled = status !== 'Paused';
      const { nextRun, minutesUntilNext, status: timingStatus } = heartbeatTiming({ status, lastRun, schedule });

      // Load latest result from heartbeat_output/<latest-date>/result.json
      let resultData = null;
      const outputBase = path.join(tasksDir, 'SELF', 'heartbeat_output');
      if (fs.existsSync(outputBase)) {
        const dateDirs = fs.readdirSync(outputBase)
          .filter(d => fs.statSync(path.join(outputBase, d)).isDirectory())
          .sort()
          .reverse();
        for (const dateDir of dateDirs) {
          const resultPath = path.join(outputBase, dateDir, 'result.json');
          if (fs.existsSync(resultPath)) {
            try { resultData = JSON.parse(fs.readFileSync(resultPath, 'utf8')); } catch { /* skip */ }
            break;
          }
        }
      }

      res.json({
        configured: true,
        enabled,
        agent,
        schedule: schedule || 'every 30 minutes',
        activeHours: activeHours || null,
        activeDays: activeDays || null,
        lastRun: lastRun || null,
        nextRun: nextRun ? nextRun.toISOString() : null,
        minutesUntilNext,
        status: timingStatus,
        taskName: 'heartbeat.md',
        summary: resultData?.summary || [],
        metrics: resultData?.metrics || null,
        message: resultData?.metadata?.heartbeatOk ? 'HEARTBEAT_OK' : null,
        deliverables: resultData?.deliverables || [],
        resultStatus: resultData?.status || null,
        durationMs: resultData?.durationMs || null,
        cost: resultData?.cost || null,
        error: resultData?.error ? { type: resultData.error.type, message: resultData.error.message } : null,
        multiAgent: resultData?.multiAgent ? {
          pattern: resultData.multiAgent.pattern,
          agents: resultData.multiAgent.agents?.length || 0,
        } : null,
      });
    } catch (err) {
      res.status(500).json({ error: `Failed to get heartbeat status: ${err.message}` });
    }
  });

  // GET /api/heartbeat/config
  router.get('/config', (req, res) => {
    try {
      const content = readHeartbeatFile();
      if (!content) return res.json({ enabled: false });
      res.json(buildConfigResponse(content));
    } catch (err) {
      res.status(500).json({ error: `Failed to get heartbeat config: ${err.message}` });
    }
  });

  // PUT /api/heartbeat/config
  router.put('/config', (req, res) => {
    try {
      const hbPath = getHeartbeatPath();
      if (!fs.existsSync(hbPath)) {
        return res.status(404).json({ error: 'Heartbeat task file not found (TASKS/SELF/heartbeat.md)' });
      }

      let content = fs.readFileSync(hbPath, 'utf8');
      const body = req.body;

      if (body.interval_minutes !== undefined) {
        const mins = Math.max(5, parseInt(body.interval_minutes, 10) || 30);
        content = updateFieldInContent(content, 'Schedule', `every ${mins} minutes`);
      }

      if (body.active_hours_start !== undefined || body.active_hours_end !== undefined) {
        const currentHours = parseTaskField(content, 'Active Hours') || '07:00-20:00';
        const [curStart, curEnd] = currentHours.split('-').map(s => s.trim());
        const start = body.active_hours_start || curStart;
        const end = body.active_hours_end || curEnd;
        content = updateFieldInContent(content, 'Active Hours', `${start}-${end}`);
      }

      if (body.active_days !== undefined) {
        const days = Array.isArray(body.active_days) ? body.active_days.join(', ') : body.active_days;
        content = updateFieldInContent(content, 'Active Days', days);
      }

      if (body.enabled !== undefined) {
        if (body.enabled === false) {
          content = updateFieldInContent(content, 'Status', 'Paused');
        } else {
          const currentStatus = parseTaskField(content, 'Status');
          if (currentStatus === 'Paused') {
            content = updateFieldInContent(content, 'Status', 'Completed');
          }
        }
      }

      fs.writeFileSync(hbPath, content, 'utf8');
      scheduler.reloadTask('SELF/heartbeat.md');
      res.json(buildConfigResponse(content));
    } catch (err) {
      res.status(500).json({ error: `Failed to update heartbeat config: ${err.message}` });
    }
  });

  return router;
}

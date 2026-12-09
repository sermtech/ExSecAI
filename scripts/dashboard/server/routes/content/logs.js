import { Router } from 'express';
import fs from 'fs';
import path from 'path';
import { withErrorHandler } from '../../lib/route-helpers.js';
import { findNewestJsonlFile, findRunSessionFile, finishedRunStart, getDatedSubdirs } from '../../../../core/jsonl.js'; // scripts/core/jsonl.js

/**
 * Watch a file for changes using fs.watch with 100ms debounce.
 * Falls back to 1s polling if the file does not exist yet.
 * Returns a cleanup function that tears down all timers/watchers.
 */
function watchFileChanges(filePath, onChange) {
  let watcher = null;
  let debounceTimer = null;
  let pollTimer = null;

  function startWatcher() {
    try {
      watcher = fs.watch(filePath, (eventType) => {
        if (eventType === 'change') {
          if (debounceTimer) clearTimeout(debounceTimer);
          debounceTimer = setTimeout(onChange, 100);
        }
      });
      watcher.on('error', () => {
        watcher = null;
        // Re-enter poll loop to recover after rotation/deletion
        pollTimer = setInterval(() => {
          if (fs.existsSync(filePath)) {
            clearInterval(pollTimer);
            pollTimer = null;
            onChange();
            startWatcher();
          }
        }, 1000);
      });
    } catch {
      pollTimer = setInterval(() => {
        if (fs.existsSync(filePath)) {
          clearInterval(pollTimer);
          pollTimer = null;
          onChange();
          startWatcher();
        }
      }, 1000);
    }
  }

  startWatcher();

  return function cleanup() {
    if (debounceTimer) clearTimeout(debounceTimer);
    if (pollTimer) clearInterval(pollTimer);
    if (watcher) watcher.close();
  };
}

/**
 * Resolve a task name to its output directory path.
 */
function resolveTaskOutputDir(tasksDir, name) {
  const slashIdx = name.indexOf('/');
  let dir, baseName;
  if (slashIdx !== -1) {
    const project = name.substring(0, slashIdx);
    const fileName = name.substring(slashIdx + 1);
    baseName = fileName.replace('.md', '');
    dir = path.join(tasksDir, project);
  } else {
    baseName = name.replace('.md', '');
    dir = tasksDir;
  }
  return path.join(dir, `${baseName}_output`);
}

/**
 * The task event stream is opened only while the task runs. A run that had
 * already finished when it opened is the PREVIOUS one; decided once, at open.
 */
function liveRunSessionFinder(outputDir) {
  const startedAfter = finishedRunStart(outputDir);
  return (dir) => findRunSessionFile(dir, { startedAfter });
}

/**
 * Resolve a task log path with date-subdir fallback (for SSE streaming).
 * Returns the best available log path (may not exist).
 */
function resolveLogPathWithFallback(outputDir) {
  const logPath = path.join(outputDir, 'task.log');
  if (!fs.existsSync(logPath) && fs.existsSync(outputDir)) {
    const entries = getDatedSubdirs(outputDir);
    if (entries.length > 0) {
      const latestLog = path.join(outputDir, entries[0].name, 'task.log');
      if (fs.existsSync(latestLog)) return latestLog;
    }
  }
  return logPath;
}

/**
 * Read the last N lines of a task log, with date-subdir fallback.
 */
function readTaskLog(outputDir, maxLines) {
  const logPath = resolveLogPathWithFallback(outputDir);
  if (!fs.existsSync(logPath)) return [];
  const content = fs.readFileSync(logPath, 'utf8');
  return content.split('\n').slice(-maxLines);
}

/**
 * SSE file tailer -- streams new lines from a plain-text log file.
 * Reusable across routes (Ralph loops, workflows, etc.).
 */
export function setupSSE(req, res, logPath) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive',
  });
  res.write('data: connected\n\n');

  if (!fs.existsSync(logPath)) {
    const dir = path.dirname(logPath);
    if (!fs.existsSync(dir)) {
      res.write('data: [waiting for log file]\n\n');
    }
  }

  let fileSize = 0;
  try { fileSize = fs.statSync(logPath).size; } catch {}

  function readNew() {
    try {
      if (!fs.existsSync(logPath)) return;
      const stat = fs.statSync(logPath);
      if (stat.size > fileSize) {
        let fd;
        try {
          fd = fs.openSync(logPath, 'r');
          const buf = Buffer.alloc(stat.size - fileSize);
          fs.readSync(fd, buf, 0, buf.length, fileSize);
          const newContent = buf.toString('utf8');
          const lines = newContent.split('\n').filter(Boolean);
          for (const line of lines) {
            res.write(`data: ${line}\n\n`);
          }
          fileSize = stat.size;
        } finally {
          if (fd !== undefined) fs.closeSync(fd);
        }
      }
    } catch {}
  }

  const cleanup = watchFileChanges(logPath, readNew);
  req.on('close', cleanup);
}

/**
 * SSE handler that streams structured JSONL session events.
 * Tails the .jsonl file using byte-offset tracking.
 * On connect, sends all existing events; then polls for new ones.
 * Exported so other route modules (workflows, ralph-loops) can reuse it.
 * `findJsonlFile(outputDir)` picks the file: the newest .jsonl by name for Ralph
 * and workflow dirs; the task routes pass `findRunSessionFile`, because a task dir
 * also holds trace.jsonl and agent-written jsonl, and its session file is empty
 * until the run's first reply.
 */
export function setupJsonlSSE(req, res, outputDir, findJsonlFile = findNewestJsonlFile) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive',
  });
  res.write('data: {"_type":"connected"}\n\n');

  let jsonlPath = findJsonlFile(outputDir);
  let fileSize = 0;
  let lineIndex = 0;
  let partialLine = '';

  // Send existing events on connect
  if (jsonlPath && fs.existsSync(jsonlPath)) {
    try {
      const stat = fs.statSync(jsonlPath);
      const content = fs.readFileSync(jsonlPath, 'utf8');
      const lines = content.split('\n');
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const evt = JSON.parse(trimmed);
          evt._index = lineIndex++;
          res.write(`data: ${JSON.stringify(evt)}\n\n`);
        } catch {}
      }
      fileSize = stat.size;
    } catch {}
  }

  let fileCleanup = null;
  let discoveryTimer = null;

  function readNew() {
    try {
      // Look for jsonl file if not found yet
      if (!jsonlPath) {
        jsonlPath = findJsonlFile(outputDir);
        if (!jsonlPath) return;
        fileSize = 0;
        lineIndex = 0;
        partialLine = '';
      }

      if (!fs.existsSync(jsonlPath)) {
        jsonlPath = null;
        return;
      }

      const stat = fs.statSync(jsonlPath);
      if (stat.size <= fileSize) return;

      // Read only new bytes
      let fd;
      let newContent;
      try {
        fd = fs.openSync(jsonlPath, 'r');
        const buf = Buffer.alloc(stat.size - fileSize);
        fs.readSync(fd, buf, 0, buf.length, fileSize);
        fileSize = stat.size;
        newContent = partialLine + buf.toString('utf8');
      } finally {
        if (fd !== undefined) fs.closeSync(fd);
      }
      const lines = newContent.split('\n');

      // Last element might be incomplete line - buffer it
      partialLine = lines.pop() || '';

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const evt = JSON.parse(trimmed);
          evt._index = lineIndex++;
          res.write(`data: ${JSON.stringify(evt)}\n\n`);
        } catch { lineIndex++; }
      }
    } catch {}
  }

  if (jsonlPath) {
    fileCleanup = watchFileChanges(jsonlPath, readNew);
  } else {
    // Poll until a jsonl file appears, then switch to fs.watch
    discoveryTimer = setInterval(() => {
      const found = findJsonlFile(outputDir);
      if (found) {
        jsonlPath = found;
        clearInterval(discoveryTimer);
        discoveryTimer = null;
        readNew();
        fileCleanup = watchFileChanges(jsonlPath, readNew);
      }
    }, 1000);
  }

  req.on('close', () => {
    if (discoveryTimer) clearInterval(discoveryTimer);
    if (fileCleanup) fileCleanup();
  });
}

export default function logsRouter(projectRoot, tasksDir) {
  const router = Router();
  const supervisorLogPath = path.join(projectRoot, 'supervisor.log');

  // GET /api/logs/supervisor?lines=500
  router.get('/supervisor', withErrorHandler('get supervisor log', (req, res) => {
    const maxLines = parseInt(req.query.lines || '500', 10);
    if (!fs.existsSync(supervisorLogPath)) return res.json({ lines: [] });
    const content = fs.readFileSync(supervisorLogPath, 'utf8');
    const allLines = content.split('\n');
    const lines = allLines.slice(-maxLines);
    res.json({ lines });
  }));

  // GET /api/logs/task/by-name/* - project-scoped task logs (e.g. WORK/email-triage.md)
  router.get('/task/by-name/*', withErrorHandler('get task log', (req, res) => {
    const maxLines = parseInt(req.query.lines || '500', 10);
    const name = req.params[0];
    const outputDir = resolveTaskOutputDir(tasksDir, name);
    const lines = readTaskLog(outputDir, maxLines);
    res.json({ lines });
  }));

  // GET /api/logs/task/:name?lines=500 (bare name, no slash)
  router.get('/task/:name', withErrorHandler('get task log', (req, res) => {
    const maxLines = parseInt(req.query.lines || '500', 10);
    const baseName = req.params.name.replace('.md', '');
    const outputDir = path.join(tasksDir, `${baseName}_output`);
    const lines = readTaskLog(outputDir, maxLines);
    res.json({ lines });
  }));

  // GET /api/logs/stream/supervisor - SSE
  router.get('/stream/supervisor', withErrorHandler('stream supervisor log', (req, res) => {
    setupSSE(req, res, supervisorLogPath);
  }));

  // GET /api/logs/stream/task/by-name/* - SSE for project-scoped tasks
  // Also handles /events suffix for JSONL event streaming
  router.get('/stream/task/by-name/*', withErrorHandler('stream task log', (req, res) => {
    const rawPath = req.params[0];

    // JSONL event streaming: /stream/task/by-name/{name}/events
    if (rawPath.endsWith('/events')) {
      const name = rawPath.slice(0, -'/events'.length);
      const outputDir = resolveTaskOutputDir(tasksDir, name);
      return setupJsonlSSE(req, res, outputDir, liveRunSessionFinder(outputDir));
    }

    const name = rawPath;
    const outputDir = resolveTaskOutputDir(tasksDir, name);
    setupSSE(req, res, resolveLogPathWithFallback(outputDir));
  }));

  // GET /api/logs/stream/task/:name/events - SSE for JSONL events (bare name)
  router.get('/stream/task/:name/events', withErrorHandler('stream task events', (req, res) => {
    const baseName = req.params.name.replace('.md', '');
    const outputDir = path.join(tasksDir, `${baseName}_output`);
    setupJsonlSSE(req, res, outputDir, liveRunSessionFinder(outputDir));
  }));

  // GET /api/logs/stream/task/:name - SSE (bare name, no slash)
  router.get('/stream/task/:name', withErrorHandler('stream task log', (req, res) => {
    const baseName = req.params.name.replace('.md', '');
    const outputDir = path.join(tasksDir, `${baseName}_output`);
    setupSSE(req, res, resolveLogPathWithFallback(outputDir));
  }));

  return router;
}

import { Router } from 'express';
import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';
import { updateFieldInContent, parseHeaderField } from '../../../../core/parse-task.js';
import { atomicWrite, ensureDir } from '../../../../core/file-ops.js';
import { registerProcess, killProcess, hasProcess } from '../../lib/process-registry.js';
import { taskToBrowserSession, cleanupBrowserDaemon } from '../../../../core/browser-cleanup.js';
import { resolveTaskPath, getTaskOutputDir, discoverProjects } from '../../../../core/task-scanner.js';
import { withErrorHandler, handleServiceError } from '../../lib/route-helpers.js';
import { sendFileContent, sendDownload } from '../../lib/file-content-route.js';
import { writeTextFileAt } from '../../lib/file-service.js';
import { resolveWithin, PathEscapeError } from '../../../../core/safe-path.js';
import { TaskService, TaskError } from '../../lib/task-service.js';
import { spawnSupervisorForTask } from '../../lib/task-trigger.js';
import { isRunNowTask, abortedWakeContent } from '../../../../core/agent-wake.js';
import { setupSnapshotSSE } from '../../lib/snapshot-sse.js';
import { descriptorOptions } from '../../lib/stream-hub.js';

/**
 * @param {string} tasksDir
 * @param {string} configDir
 * @param {any} scheduler
 * @param {{ hub?: any, taskChanges?: import('node:events').EventEmitter }} [deps] `taskChanges` (required) emits
 *   `change` whenever the task list may have changed -- the task catalog's `events`
 *   (lib/task-catalog.js), fed by the ONE TASKS/ watcher. The topic recomputes on it
 *   instead of running a chokidar watcher of its own.
 */
export default function tasksRouter(tasksDir, configDir, scheduler, { hub, taskChanges, spawnForTask = spawnSupervisorForTask } = {}) {
  if (!taskChanges) throw new Error('tasksRouter requires { taskChanges } (the events of lib/task-catalog.js)');
  const router = Router();

  /**
   * An agent's "Run now" task (core/agent-run-now.js) is run ONLY by the agent's Run now, which
   * checks the budget, a run already going and the agent's scheduled wake-ups. Run and resume
   * here would skip all of that, so they answer 409. (The supervisor refuses one too: core/task-claim.js.)
   */
  const refuseRunNow = (content, res) => {
    if (!isRunNowTask(content)) return false;
    res.status(409).json({ error: 'This is an agent\'s Run now task: start it with Run now in the agent\'s menu, not from here' });
    return true;
  };
  /**
   * Any agent wake task (`Agent Wake:` header, core/agent-wake.js) is armed ONLY by its own
   * schedule, mail or deadline, and by the agent's Pause / Play / Run now. Run and resume here
   * write `Pending`, which every supervisor sweep runs at once (and resume would drop the pause
   * record Play needs), so they answer 409.
   */
  const refuseAgentWake = (content, res) => {
    if (refuseRunNow(content, res)) return true;
    if (!parseHeaderField(content, 'Agent Wake')) return false;
    res.status(409).json({ error: 'This is an agent\'s wake-up task: use Pause / Play on the agent to stop or resume its wake-ups, and Run now in the agent\'s menu to run it once; not from here' });
    return true;
  };
  /** What an aborted task becomes: a wake-up goes back to idle (never Cancelled or Pending), any other task as before. */
  const abortedContent = (content, fallbackStatus) => (parseHeaderField(content, 'Agent Wake')
    ? abortedWakeContent(content, new Date().toISOString())
    : updateFieldInContent(content, 'Status', fallbackStatus));
  const taskService = new TaskService(tasksDir, configDir);

  // ONE definition of the task-list snapshot stream, feeding both the
  // single-topic route below and the multiplexed GET /api/stream.
  // The topic parameter is the optional project filter ("tasks:Work").
  const taskStreamDescriptor = {
    name: 'tasks',
    compute: (project) => taskService.listTasksAsync(project || undefined),
    watch: taskChanges,
  };
  if (hub) hub.register(taskStreamDescriptor);

  // --- Shared handler helpers (used by both /by-name/* and /:name routes) ---

  function handleGetTask(name, res) {
    const task = taskService.getTask(name);
    if (!task) return res.status(404).json({ error: 'Task not found' });
    res.json(task);
  }

  function handleUpdateTask(name, body, res, scheduler) {
    try {
      const task = taskService.updateTask(name, body);
      if (scheduler) scheduler.reloadTask(name);
      res.json(task);
    } catch (err) {
      if (err instanceof TaskError) return res.status(err.status).json({ error: err.message });
      throw err;
    }
  }

  function handleArchiveTask(name, res, scheduler) {
    try {
      const result = taskService.archiveTask(name);
      if (scheduler) scheduler.reloadTask(name);
      res.json(result);
    } catch (err) {
      if (err instanceof TaskError) return res.status(err.status).json({ error: err.message });
      throw err;
    }
  }

  function handleDeletePermanently(name, res, scheduler) {
    try {
      const result = taskService.deleteTaskPermanently(name);
      if (scheduler) scheduler.reloadTask(name);
      res.json(result);
    } catch (err) {
      if (err instanceof TaskError) return res.status(err.status).json({ error: err.message });
      throw err;
    }
  }

  function handleGetResult(name, res) {
    try {
      const result = taskService.getResult(name);
      res.json(result);
    } catch (err) {
      return res.status(500).json({ error: 'Failed to parse result.json' });
    }
  }

  function handleGetSessionEvents(name, res) {
    try {
      const result = taskService.getSessionEvents(name);
      res.json(result);
    } catch (err) {
      return res.status(500).json({ error: 'Failed to parse session file' });
    }
  }

  function handleGetTrace(name, res) {
    try {
      const result = taskService.getTrace(name);
      res.json(result);
    } catch (err) {
      return res.status(500).json({ error: 'Failed to parse trace file' });
    }
  }

  function handleListOutputFiles(name, res) {
    const result = taskService.listOutputFiles(name);
    res.json(result.files || []);
  }

  // GET /api/tasks - list all tasks across all projects
  router.get('/', withErrorHandler('list tasks', async (req, res) => {
    const tasks = await taskService.listTasksAsync(req.query.project, {
      status: req.query.status,
      // `?includePrompts=false` opts into the same prompt-template exclusion
      // /api/status and /api/projects apply. Default unchanged.
      includePrompts: req.query.includePrompts !== 'false',
    });
    res.json(tasks);
  }));

  // GET /api/tasks/stream - SSE snapshot stream of the task list
  // Watches TASKS/**/*.md and re-emits a fresh list whenever a task file changes.
  // Replaces the 5s useTasks poll.
  router.get('/stream', withErrorHandler('stream tasks', (req, res) => {
    setupSnapshotSSE(req, res, descriptorOptions(taskStreamDescriptor, req.query.project || undefined));
  }));

  // GET /api/tasks/by-name/* - single task (name may be "task.md" or "PROJECT/task.md")
  router.get('/by-name/*', withErrorHandler('get task', (req, res, next) => {
    const name = req.params[0];
    // Skip if this looks like a suffixed route
    if (name.includes('/outputs') || name.endsWith('/result') ||
        name.endsWith('/run') || name.endsWith('/abort') || name.endsWith('/move') ||
        name.endsWith('/resume') || name.endsWith('/session-events') ||
        name.includes('/output-content/') || name.endsWith('/trace')) {
      return next();
    }
    handleGetTask(name, res);
  }));

  // POST /api/tasks - create task
  router.post('/', withErrorHandler('create task', (req, res) => {
    const { name, content, project } = req.body;
    try {
      const task = taskService.createTask(name, content, project);
      const fullName = task.name;
      if (scheduler) scheduler.reloadTask(fullName);
      res.status(201).json(task);
    } catch (err) {
      if (err instanceof TaskError) return res.status(err.status).json({ error: err.message });
      throw err;
    }
  }));

  // PUT /api/tasks/by-name/* - update task
  router.put('/by-name/*', withErrorHandler('update task', (req, res, next) => {
    const name = req.params[0];
    // Skip if this looks like a suffixed route
    // `/output-content/` belongs to the save-output-file handler below; without
    // it here every output save was taken for a task update and 404'd.
    if (name.endsWith('/run') || name.endsWith('/abort') || name.endsWith('/move') || name.endsWith('/resume') ||
        name.includes('/output-content/')) {
      return next();
    }
    handleUpdateTask(name, req.body, res, scheduler);
  }));

  // DELETE /api/tasks/by-name/* - archive task
  router.delete('/by-name/*', withErrorHandler('archive task', (req, res, next) => {
    const rawName = req.params[0];
    // Skip if this looks like a suffixed route
    if (rawName.endsWith('/run') || rawName.endsWith('/abort') || rawName.endsWith('/move') || rawName.endsWith('/resume') || rawName.endsWith('/permanent') || rawName.includes('/outputs/') || rawName.includes('/outputs-folder/')) {
      return next();
    }
    handleArchiveTask(rawName, res, scheduler);
  }));

  // DELETE /api/tasks/by-name/*/permanent - permanently delete task
  router.delete('/by-name/*', withErrorHandler('delete task permanently', (req, res, next) => {
    const rawName = req.params[0];
    if (!rawName.endsWith('/permanent')) return next();
    const name = rawName.replace(/\/permanent$/, '');
    handleDeletePermanently(name, res, scheduler);
  }));

  // PUT /api/tasks/by-name/*/output-content/* - save edited output file
  router.put('/by-name/*', withErrorHandler('save output file', (req, res, next) => {
    const rawPath = req.params[0];
    const contentIdx = rawPath.indexOf('/output-content/');
    if (contentIdx === -1) return next();

    const filename = rawPath.slice(contentIdx + 16);
    const filePath = containTaskOutput(rawPath.slice(0, contentIdx), filename, res);
    if (!filePath) return;

    const { content, expectedModified } = req.body;
    if (content === undefined) return res.status(400).json({ error: 'content required' });

    // The one write guard (file-service.js#writeTextFileAt): 415 over a
    // non-text file, expectedModified -> 409.
    try {
      const result = writeTextFileAt(filePath, filename, content, { expectedModified });
      return res.json({ ...result, size: fs.statSync(filePath).size });
    } catch (err) {
      return handleServiceError(res, err);
    }
  }));

  // DELETE /api/tasks/by-name/*/outputs/* - archive output file to .trash
  router.delete('/by-name/*', withErrorHandler('archive output file', (req, res, next) => {
    const rawPath = req.params[0];

    // Handle /outputs-folder/* (archive entire folder)
    const folderIdx = rawPath.indexOf('/outputs-folder/');
    if (folderIdx !== -1) {
      const name = rawPath.slice(0, folderIdx);
      const folderName = rawPath.slice(folderIdx + 16);
      const outputDir = taskService.getTaskOutputDir(name);
      const folderPath = containTaskOutput(name, folderName, res);
      if (!folderPath) return;
      if (!fs.existsSync(folderPath)) return res.status(404).json({ error: 'Folder not found' });

      // Create .trash directory
      const trashDir = path.join(outputDir, '.trash');
      ensureDir(trashDir);

      // Move folder to trash with timestamp
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
      const trashPath = path.join(trashDir, `${folderName}_${timestamp}`);
      fs.renameSync(folderPath, trashPath);

      return res.json({ ok: true, archived: trashPath });
    }

    // Handle /outputs/* (archive single file)
    const outputsIdx = rawPath.indexOf('/outputs/');
    if (outputsIdx !== -1) {
      const name = rawPath.slice(0, outputsIdx);
      const filename = rawPath.slice(outputsIdx + 9);
      const outputDir = taskService.getTaskOutputDir(name);
      const filePath = resolveTaskOutputFile(name, filename, res);
      if (!filePath) return;

      // Create .trash directory (preserve folder structure)
      const relDir = path.dirname(filename);
      const trashDir = path.join(outputDir, '.trash', relDir);
      ensureDir(trashDir);

      // Move file to trash with timestamp
      const baseName = path.basename(filename);
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
      const trashPath = path.join(trashDir, `${baseName}_${timestamp}`);
      fs.renameSync(filePath, trashPath);

      return res.json({ ok: true, archived: trashPath });
    }

    // Not an output file delete, continue to next handler
    next();
  }));

  // POST /api/tasks/by-name/*/run - trigger immediate processing
  router.post('/by-name/*', withErrorHandler('run task', (req, res, next) => {
    const rawPath = req.params[0];
    if (!rawPath.endsWith('/run')) return next();
    const name = rawPath.slice(0, -4); // Remove '/run'
    const taskPath = resolveTaskPath(tasksDir, name);
    if (!fs.existsSync(taskPath)) {
      return res.status(404).json({
        error: `Task file not found: ${name}. Check that the file exists in the TASKS directory.`
      });
    }

    // Set to Pending so supervisor picks it up
    let content = fs.readFileSync(taskPath, 'utf8');
    if (refuseAgentWake(content, res)) return;
    const currentStatus = content.match(/^Status:\s*(.+)$/mi)?.[1]?.trim();
    if (currentStatus === 'In Progress') {
      return res.status(409).json({
        error: 'This task is already running. Please wait for it to complete or stop it first.'
      });
    }

    // Add try-catch around critical operations
    try {
      content = updateFieldInContent(content, 'Status', 'Pending');
      atomicWrite(taskPath, content);
    } catch (err) {
      return res.status(500).json({
        error: `Failed to update task status: ${err.message}`
      });
    }

    // Spawn supervisor via shared helper
    const projectRoot = path.join(tasksDir, '..');

    try {
      spawnForTask(name, projectRoot);
      res.json({ ok: true, message: `Task ${name} set to Pending. Supervisor triggered.` });
    } catch (err) {
      console.error(`[Tasks API] Failed to spawn supervisor for ${name}:`, err);
      return res.status(500).json({
        error: `Failed to start task execution: ${err.message}`
      });
    }
  }));

  // POST /api/tasks/by-name/*/abort - kill running task
  router.post('/by-name/*', withErrorHandler('abort task', (req, res, next) => {
    const rawPath = req.params[0];
    if (!rawPath.endsWith('/abort')) return next();
    const name = rawPath.slice(0, -6); // Remove '/abort'
    const taskPath = resolveTaskPath(tasksDir, name);
    if (!fs.existsSync(taskPath)) return res.status(404).json({ error: 'Task not found' });

    const content = fs.readFileSync(taskPath, 'utf8');
    const status = content.match(/^Status:\s*(.+)$/mi)?.[1]?.trim();
    if (status !== 'In Progress') {
      return res.status(409).json({ error: 'Task is not running' });
    }

    // Clean up browser daemon before killing supervisor (supervisor cleanup won't run if force-killed)
    const browserSession = taskToBrowserSession(name);
    cleanupBrowserDaemon(browserSession, console.log).catch(() => { /* non-critical */ });

    // Kill the supervisor process tree
    const killed = killProcess(name);

    // If a process was killed, set to Cancelled (user-initiated abort).
    // If no process was found (orphaned/stuck task), reset to Pending so it can be retried.
    // An agent wake-up is neither: Cancelled would switch it off for good, Pending would run it
    // on the next sweep. It goes back to its idle state (core/agent-wake.js#abortedWakeContent).
    const updated = abortedContent(content, killed ? 'Cancelled' : 'Pending');
    const newStatus = updated.match(/^Status:\s*(.+)$/mi)?.[1]?.trim();
    atomicWrite(taskPath, updated);

    // Clean up stale lock file (supervisor cannot clean up after being killed)
    const lockPath = path.join(tasksDir, '..', 'MEMORY', 'locks', path.basename(taskPath) + '.lock');
    try { fs.unlinkSync(lockPath); } catch { /* ignore */ }

    if (scheduler) scheduler.reloadTask(name);

    res.json({ ok: true, killed, newStatus });
  }));

  // POST /api/tasks/by-name/*/resume - resume a paused task
  router.post('/by-name/*', withErrorHandler('resume task', (req, res, next) => {
    const rawPath = req.params[0];
    if (!rawPath.endsWith('/resume')) return next();
    const name = rawPath.slice(0, -7); // Remove '/resume'
    const taskPath = resolveTaskPath(tasksDir, name);
    if (!fs.existsSync(taskPath)) return res.status(404).json({ error: 'Task not found' });

    const content = fs.readFileSync(taskPath, 'utf8');
    if (refuseAgentWake(content, res)) return;
    const status = content.match(/^Status:\s*(.+)$/mi)?.[1]?.trim();
    if (status !== 'Paused') {
      return res.status(409).json({ error: 'Task is not paused' });
    }

    // Set task back to Pending so supervisor picks it up
    const updated = updateFieldInContent(content, 'Status', 'Pending');
    atomicWrite(taskPath, updated);

    // Spawn supervisor to process the task
    spawnForTask(name, path.join(tasksDir, '..'), {
      onError: (err) => console.error(`[Tasks API] Resume spawn error for ${name}:`, err.message),
    });

    res.json({ ok: true, message: `Task ${name} resumed` });
  }));

  // POST /api/tasks/by-name/*/move - move task to different project
  router.post('/by-name/*', withErrorHandler('move task', (req, res, next) => {
    const rawPath = req.params[0];
    if (!rawPath.endsWith('/move')) return next();
    const name = rawPath.slice(0, -5); // Remove '/move'
    const { targetProject } = req.body;
    if (!targetProject) return res.status(400).json({ error: 'targetProject required' });

    // Validate source task
    const taskPath = resolveTaskPath(tasksDir, name);
    if (!fs.existsSync(taskPath)) return res.status(404).json({ error: 'Task not found' });

    const content = fs.readFileSync(taskPath, 'utf8');
    const status = content.match(/^Status:\s*(.+)$/mi)?.[1]?.trim();
    if (status === 'In Progress') {
      return res.status(409).json({ error: 'Cannot move task while In Progress' });
    }

    // Validate target project exists (or is General)
    if (targetProject !== 'General') {
      const projects = discoverProjects(tasksDir, configDir);
      if (!projects.find(p => p.name === targetProject)) {
        return res.status(404).json({ error: 'Target project not found' });
      }
    }

    // Compute new task name and path
    const fileName = path.basename(taskPath);
    const newName = targetProject === 'General' ? fileName : `${targetProject}/${fileName}`;

    // Prevent no-op moves
    if (newName === name) return res.json({ ok: true, task: null, oldName: name, newName: name });

    // Check for conflicts at destination
    const newTaskPath = resolveTaskPath(tasksDir, newName);
    if (fs.existsSync(newTaskPath)) {
      return res.status(409).json({ error: 'Task already exists in target project' });
    }

    // Ensure target directory exists
    ensureDir(path.dirname(newTaskPath));

    // Move .md file
    fs.renameSync(taskPath, newTaskPath);

    // Move output directory if exists
    const oldOutputDir = getTaskOutputDir(tasksDir, name);
    if (fs.existsSync(oldOutputDir)) {
      const newOutputDir = getTaskOutputDir(tasksDir, newName);
      ensureDir(path.dirname(newOutputDir));
      fs.renameSync(oldOutputDir, newOutputDir);
    }

    // Reload scheduler for both old and new names
    if (scheduler) {
      scheduler.reloadTask(name);
      scheduler.reloadTask(newName);
    }

    const task = taskService.getTask(newName);
    res.json({ ok: true, task: task ? { ...task, project: targetProject } : null, oldName: name, newName });
  }));

  /**
   * A path inside a task's output dir, or null after answering 403. Every
   * task-output route goes through here. Containment is
   * `core/safe-path.js#resolveWithin`: the bare `startsWith` it replaces had no
   * separator, so a sibling directory sharing the output dir's name as a
   * prefix (`foo_output-evil`) passed.
   * @returns {string | null}
   */
  function containTaskOutput(name, rel, res) {
    try {
      return resolveWithin(taskService.getTaskOutputDir(name), rel);
    } catch (err) {
      if (err instanceof PathEscapeError) {
        res.status(403).json({ error: 'Forbidden' });
        return null;
      }
      throw err;
    }
  }

  /** `containTaskOutput` for a file that must exist: null after a 403 or 404. */
  function resolveTaskOutputFile(name, filename, res) {
    const filePath = containTaskOutput(name, filename, res);
    if (!filePath) return null;
    if (!fs.existsSync(filePath)) {
      res.status(404).json({ error: 'File not found' });
      return null;
    }
    return filePath;
  }

  // Unified GET handler for /by-name/* with suffix detection
  // Handles: /outputs, /outputs/*, /result, /session-events, /output-content/*, /trace
  router.get('/by-name/*', withErrorHandler('get task data', (req, res, next) => {
    const rawPath = req.params[0];

    // Handle /session-events
    if (rawPath.endsWith('/session-events')) {
      const name = rawPath.slice(0, -15);
      return handleGetSessionEvents(name, res);
    }

    // Handle /trace
    if (rawPath.endsWith('/trace')) {
      const name = rawPath.slice(0, -6);
      return handleGetTrace(name, res);
    }

    // Handle /output-content/* (get file content for preview/edit)
    const contentIdx = rawPath.indexOf('/output-content/');
    if (contentIdx !== -1) {
      const name = rawPath.slice(0, contentIdx);
      const filename = rawPath.slice(contentIdx + 16);
      const filePath = resolveTaskOutputFile(name, filename, res);
      if (!filePath) return;
      // The shared content contract (lib/file-content-route.js): JSON per kind,
      // ?raw=1 streams the bytes, ?lines=N is a partial text read.
      try {
        return sendFileContent(req, res, filePath, filename);
      } catch (err) {
        return handleServiceError(res, err);
      }
    }

    // Handle /outputs (list output files)
    if (rawPath.endsWith('/outputs')) {
      const name = rawPath.slice(0, -8);
      return handleListOutputFiles(name, res);
    }

    // Handle /outputs/* (download specific file)
    const outputsIdx = rawPath.indexOf('/outputs/');
    if (outputsIdx !== -1) {
      const name = rawPath.slice(0, outputsIdx);
      const filePath = resolveTaskOutputFile(name, rawPath.slice(outputsIdx + 9), res);
      if (!filePath) return;
      return sendDownload(res, filePath);
    }

    // Handle /result (get result.json)
    if (rawPath.endsWith('/result')) {
      const name = rawPath.slice(0, -7);
      return handleGetResult(name, res);
    }

    // Not a suffixed route, continue to next handler
    next();
  }));

  // POST /api/subagents/:runId/kill - send kill signal to a running subagent
  router.post('/subagents/:runId/kill', withErrorHandler('kill subagent', (req, res) => {
    const { runId } = req.params;
    const locksDir = path.join(tasksDir, '..', 'MEMORY', 'locks');
    const killPath = path.join(locksDir, `${runId}.kill`);

    // Security: validate runId format (subagent-{timestamp}-{random})
    if (!/^subagent-\d+-[a-z0-9]+$/.test(runId)) {
      return res.status(400).json({ error: 'Invalid subagent runId format' });
    }

    try {
      ensureDir(locksDir);
      fs.writeFileSync(killPath, '');
      res.json({ ok: true });
    } catch (err) {
      return res.status(500).json({ error: `Failed to create kill signal: ${err.message}` });
    }
  }));

  // POST /api/tasks/by-name/*/steer - send steering guidance to a running task
  router.post('/by-name/*/steer', withErrorHandler('steer task', (req, res, next) => {
    const name = req.params[0];
    const task = taskService.getTask(name);
    if (!task) return res.status(404).json({ error: 'Task not found' });

    const status = task.content.match(/^Status:\s*(.+)$/m)?.[1]?.trim();
    if (status !== 'In Progress') {
      return res.status(400).json({ error: 'Task is not currently running (status: ' + status + ')' });
    }

    const { guidance } = req.body || {};
    if (!guidance || typeof guidance !== 'string') {
      return res.status(400).json({ error: 'guidance field is required (string)' });
    }

    const outputDir = getTaskOutputDir(tasksDir, name);
    // Security: verify output dir stays within tasks directory
    const resolvedOutput = path.resolve(outputDir);
    const resolvedTasks = path.resolve(tasksDir);
    if (!resolvedOutput.startsWith(resolvedTasks)) {
      return res.status(400).json({ error: 'Invalid task name' });
    }

    const steeringPath = path.join(outputDir, 'steering.md');
    ensureDir(outputDir);
    fs.writeFileSync(steeringPath, guidance);
    res.json({ ok: true });
  }));

  // --- Backward-compatible routes (bare task names without project prefix) ---
  // These handle the old URL format: /api/tasks/:name where name has no slash

  // GET /api/tasks/:name (bare name, no slash)
  router.get('/:name', withErrorHandler('get task', (req, res, next) => {
    const name = req.params.name;
    if (name === 'by-name') return next();
    handleGetTask(name, res);
  }));

  // PUT /api/tasks/:name (bare name)
  router.put('/:name', withErrorHandler('update task', (req, res, next) => {
    const name = req.params.name;
    if (name === 'by-name') return next();
    handleUpdateTask(name, req.body, res, scheduler);
  }));

  // DELETE /api/tasks/:name (bare name)
  router.delete('/:name', withErrorHandler('archive task', (req, res, next) => {
    const name = req.params.name;
    if (name === 'by-name') return next();
    handleArchiveTask(name, res, scheduler);
  }));

  // DELETE /api/tasks/:name/permanent (bare name)
  router.delete('/:name/permanent', withErrorHandler('delete task permanently', (req, res) => {
    const name = req.params.name;
    handleDeletePermanently(name, res, scheduler);
  }));

  // POST /api/tasks/:name/run (bare name)
  router.post('/:name/run', withErrorHandler('run task', (req, res) => {
    const name = req.params.name;
    const taskPath = resolveTaskPath(tasksDir, name);
    if (!fs.existsSync(taskPath)) return res.status(404).json({ error: 'Task not found' });

    let content = fs.readFileSync(taskPath, 'utf8');
    if (refuseAgentWake(content, res)) return;
    const currentStatus = content.match(/^Status:\s*(.+)$/mi)?.[1]?.trim();
    if (currentStatus === 'In Progress') {
      return res.status(409).json({ error: 'Task is already running' });
    }
    content = updateFieldInContent(content, 'Status', 'Pending');
    atomicWrite(taskPath, content);

    const projectRoot = path.join(tasksDir, '..');
    spawnSupervisorForTask(name, projectRoot, {
      onError: (err) => console.error(`[Tasks API] Legacy spawn error for ${name}:`, err.message),
    });

    res.json({ ok: true, message: `Task ${name} set to Pending. Supervisor triggered.` });
  }));

  // POST /api/tasks/:name/abort (bare name)
  router.post('/:name/abort', withErrorHandler('abort task', (req, res) => {
    const name = req.params.name;
    const taskPath = resolveTaskPath(tasksDir, name);
    if (!fs.existsSync(taskPath)) return res.status(404).json({ error: 'Task not found' });

    const content = fs.readFileSync(taskPath, 'utf8');
    const status = content.match(/^Status:\s*(.+)$/mi)?.[1]?.trim();
    if (status !== 'In Progress') {
      return res.status(409).json({ error: 'Task is not running' });
    }

    const killed = killProcess(name);
    const updated = abortedContent(content, 'Cancelled');
    atomicWrite(taskPath, updated);

    const lockPath = path.join(tasksDir, '..', 'supervisor.lock');
    try { fs.unlinkSync(lockPath); } catch { /* ignore */ }

    if (scheduler) scheduler.reloadTask(name);
    res.json({ ok: true, killed });
  }));

  // GET /api/tasks/:name/outputs (bare name)
  router.get('/:name/outputs', withErrorHandler('list task outputs', (req, res) => {
    const name = req.params.name;
    const result = taskService.listOutputFiles(name);
    // Legacy route returns just the files array for backward compat
    res.json(result.files || []);
  }));

  // GET /api/tasks/:name/outputs/* (bare name)
  router.get('/:name/outputs/*', withErrorHandler('download task output', (req, res) => {
    const filePath = resolveTaskOutputFile(req.params.name, req.params[0], res);
    if (!filePath) return;
    sendDownload(res, filePath);
  }));

  // GET /api/tasks/:name/session-events (bare name)
  router.get('/:name/session-events', withErrorHandler('get session events', (req, res, next) => {
    const name = req.params.name;
    if (name === 'by-name') return next();
    handleGetSessionEvents(name, res);
  }));

  // GET /api/tasks/:name/result - get structured result.json (bare name)
  router.get('/:name/result', withErrorHandler('get task result', (req, res, next) => {
    const name = req.params.name;
    if (name === 'by-name') return next();
    handleGetResult(name, res);
  }));

  return router;
}

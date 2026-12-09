import fs from 'fs';
import path from 'path';
import { parseFullTask, parseHeaderField, updateFieldInContent } from '../../../core/parse-task.js';
import { assertSchedule } from '../../../core/schedule-parser.js';
import { atomicWrite } from '../../../core/file-ops.js';
import { hasProcess } from './process-registry.js';
import { scanTasks, scanTasksAsync, resolveTaskPath, getTaskOutputDir } from '../../../core/task-scanner.js';
import { ServiceError } from '../../../core/service-error.js';
import { getDatedSubdirs, findRunSessionFile, finishedRunStart } from '../../../core/jsonl.js';

export class TaskError extends ServiceError {}

/** Refuse a non-empty schedule the scheduler cannot parse (empty = no schedule, allowed). */
function checkSchedule(schedule) {
  if (typeof schedule !== 'string' || !schedule.trim()) return;
  try {
    assertSchedule(schedule);
  } catch (err) {
    throw new TaskError(err.message, 400);
  }
}

/**
 * TaskService encapsulates filesystem/business logic for task CRUD operations.
 * It is decoupled from Express req/res -- returns data or throws TaskError.
 */
export class TaskService {
  /**
   * @param {string} tasksDir - Absolute path to the TASKS directory
   * @param {string} configDir - Absolute path to the CONFIG directory
   */
  constructor(tasksDir, configDir) {
    if (!tasksDir) throw new Error('tasksDir is required');
    if (!configDir) throw new Error('configDir is required');
    this.tasksDir = tasksDir;
    this.configDir = configDir;
  }

  /**
   * Return date-stamped subdirectories (YYYY-MM-DD) sorted most-recent-first.
   * @param {string} dir - Parent directory to scan
   * @returns {import('fs').Dirent[]}
   */
  _getDatedSubdirs(dir) {
    return getDatedSubdirs(dir);
  }

  /**
   * Find a specific file inside date-stamped subdirectories, most-recent-first.
   * Falls back to the root outputDir if not found in subdirs.
   * @param {string} outputDir - The output directory
   * @param {string} fileName - File name to search for
   * @returns {string|null} Full path to the file, or null
   */
  _findFileInDatedSubdirs(outputDir, fileName) {
    if (!fs.existsSync(outputDir)) return null;
    // Check root first
    const rootPath = path.join(outputDir, fileName);
    if (fs.existsSync(rootPath)) return rootPath;
    // Check dated subdirs
    for (const entry of this._getDatedSubdirs(outputDir)) {
      const candidate = path.join(outputDir, entry.name, fileName);
      if (fs.existsSync(candidate)) return candidate;
    }
    return null;
  }

  /**
   * List all tasks, optionally filtered by project.
   * @param {string} [project] - Project name to filter by
   * @returns {Array} Array of task summary objects
   */
  listTasks(project) {
    const tasks = scanTasks(this.tasksDir, this.configDir);
    if (project) {
      return tasks.filter(t => t.project === project);
    }
    return tasks;
  }

  /**
   * Async version of listTasks for hot-path routes: `scanTasksAsync`, so the
   * scan never blocks the event loop (it is NOT cached -- the dashboard's polled
   * readers share `lib/task-catalog.js` instead).
   *
   * `status` USED TO BE ACCEPTED AND IGNORED. `?status=Pending` returned the
   * whole list with a 200 and no hint that the filter had not been applied,
   * which is how a caller ends up confidently reporting 57 pending tasks when
   * 14 is the number every other endpoint agrees on. An unrecognised status
   * now matches nothing rather than falling back to everything: a typo must
   * not silently widen the result set.
   *
   * `includePrompts: false` applies the same rule `/api/status` and
   * `/api/projects` already apply -- `type: 'prompt'` files are saved prompts,
   * not work. It is OPT-IN so the default response shape is unchanged for the
   * prompt library, which needs them.
   *
   * @param {string} [project] - Project name to filter by
   * @param {{status?: string, includePrompts?: boolean}} [opts]
   * @returns {Promise<Array>} Array of task summary objects
   */
  async listTasksAsync(project, opts = {}) {
    let tasks = await scanTasksAsync(this.tasksDir, this.configDir);
    if (project) {
      tasks = tasks.filter(t => t.project === project);
    }
    if (opts.includePrompts === false) {
      tasks = tasks.filter(t => t.type !== 'prompt');
    }
    if (opts.status) {
      // Case-insensitive: this arrives off a URL, where "pending" is at least
      // as likely as "Pending".
      const want = String(opts.status).toLowerCase();
      tasks = tasks.filter(t => String(t.status || '').toLowerCase() === want);
    }
    return tasks;
  }

  /**
   * Get a single task by its project-scoped name.
   * @param {string} name - Task name (e.g. "Work/my-task.md" or "my-task.md")
   * @returns {object|null} Parsed task object with name and project, or null if not found
   */
  getTask(name) {
    const taskPath = resolveTaskPath(this.tasksDir, name);
    if (!fs.existsSync(taskPath)) return null;

    const content = fs.readFileSync(taskPath, 'utf8');
    const baseName = path.basename(name);
    const task = parseFullTask(baseName, content, path.dirname(taskPath));

    const slashIdx = name.indexOf('/');
    const project = slashIdx !== -1 ? name.substring(0, slashIdx) : 'General';
    return { ...task, name, project };
  }

  /**
   * Create a new task file.
   * @param {string} name - Task file name (with or without .md extension)
   * @param {string} content - Markdown content for the task
   * @param {string} [project] - Target project (defaults to "General")
   * @returns {object} Created task object with name and project
   * @throws {TaskError} 400 if name or content missing, 409 if task already exists
   */
  createTask(name, content, project) {
    if (!name || !content) {
      throw new TaskError('name and content required', 400);
    }
    checkSchedule(parseHeaderField(content, 'Schedule'));

    const fileName = name.endsWith('.md') ? name : name + '.md';
    let taskPath;
    let fullName;

    if (project && project !== 'General') {
      const projectDir = path.join(this.tasksDir, project);
      fs.mkdirSync(projectDir, { recursive: true });
      taskPath = path.join(projectDir, fileName);
      fullName = `${project}/${fileName}`;
    } else {
      taskPath = path.join(this.tasksDir, fileName);
      fullName = fileName;
    }

    if (fs.existsSync(taskPath)) {
      throw new TaskError('Task already exists', 409);
    }

    atomicWrite(taskPath, content);
    const task = parseFullTask(fileName, content, path.dirname(taskPath));
    return { ...task, name: fullName, project: project || 'General' };
  }

  /**
   * Update a task's fields or full content.
   * @param {string} name - Task name
   * @param {object} data - Fields to update: { content, status, priority, schedule, agent }
   * @returns {object} Updated task object
   * @throws {TaskError} 404 if not found, 409 if in progress with active process
   */
  updateTask(name, data) {
    const taskPath = resolveTaskPath(this.tasksDir, name);
    if (!fs.existsSync(taskPath)) {
      throw new TaskError('Task not found', 404);
    }

    let content = fs.readFileSync(taskPath, 'utf8');
    const currentStatus = content.match(/^Status:\s*(.+)$/mi)?.[1]?.trim();

    // Block editing tasks that are actively running (have a registered process).
    // Allow editing orphaned "In Progress" tasks (no active process) so users can unstick them.
    if (currentStatus === 'In Progress' && hasProcess(name)) {
      throw new TaskError('Cannot edit task while In Progress', 409);
    }

    const { content: newContent, status, priority, schedule, agent } = data;
    checkSchedule(newContent !== undefined ? parseHeaderField(newContent, 'Schedule') : schedule);

    if (newContent !== undefined) {
      content = newContent;
    } else {
      if (status) content = updateFieldInContent(content, 'Status', status);
      if (priority) content = updateFieldInContent(content, 'Priority', priority);
      if (schedule !== undefined) content = updateFieldInContent(content, 'Schedule', schedule);
      if (agent) content = updateFieldInContent(content, 'Agent', agent);
    }

    atomicWrite(taskPath, content);

    const baseName = path.basename(name);
    const task = parseFullTask(baseName, content, path.dirname(taskPath));
    const slashIdx = name.indexOf('/');
    const project = slashIdx !== -1 ? name.substring(0, slashIdx) : 'General';
    return { ...task, name, project };
  }

  /**
   * Archive a task by renaming its file and output directory to .archived.
   * @param {string} name - Task name
   * @returns {{ ok: true }}
   * @throws {TaskError} 404 if not found
   */
  archiveTask(name) {
    const taskPath = resolveTaskPath(this.tasksDir, name);
    if (!fs.existsSync(taskPath)) {
      throw new TaskError('Task not found', 404);
    }

    const archivedPath = taskPath + '.archived';
    fs.renameSync(taskPath, archivedPath);

    // Archive output directory if it exists
    const outputDir = getTaskOutputDir(this.tasksDir, name);
    if (fs.existsSync(outputDir)) {
      fs.renameSync(outputDir, outputDir + '.archived');
    }

    return { ok: true };
  }

  /**
   * Permanently delete a task file and its output directory.
   * Logs the deletion to events.jsonl.
   * @param {string} name - Task name
   * @returns {{ ok: true, deleted: true }}
   * @throws {TaskError} 404 if not found, 409 if running
   */
  deleteTaskPermanently(name) {
    const taskPath = resolveTaskPath(this.tasksDir, name);
    if (!fs.existsSync(taskPath)) {
      throw new TaskError('Task not found', 404);
    }

    // Safety: cannot delete running tasks
    const content = fs.readFileSync(taskPath, 'utf8');
    const status = (content.match(/^Status:\s*(.+)$/mi) || [])[1]?.trim();
    if (status === 'In Progress' && hasProcess(name)) {
      throw new TaskError('Cannot delete task while In Progress', 409);
    }

    // Delete task file
    fs.unlinkSync(taskPath);

    // Delete output directory if it exists
    const outputDir = getTaskOutputDir(this.tasksDir, name);
    if (fs.existsSync(outputDir)) {
      fs.rmSync(outputDir, { recursive: true, force: true });
    }

    // Log to events.jsonl
    const eventsPath = path.join(this.tasksDir, '..', 'MEMORY', 'events.jsonl');
    const logEntry = JSON.stringify({
      timestamp: new Date().toISOString(),
      type: 'task_deleted',
      task: name,
      status: 'success',
    }) + '\n';
    try {
      fs.appendFileSync(eventsPath, logEntry);
    } catch (err) {
      console.error('[TaskService] Failed to log deletion:', err);
    }

    return { ok: true, deleted: true };
  }

  /**
   * Get the output directory path for a task.
   * @param {string} name - Task name
   * @returns {string} Absolute path to output directory
   */
  getTaskOutputDir(name) {
    return getTaskOutputDir(this.tasksDir, name);
  }

  /**
   * Read result.json from the task's output directory.
   * Checks date-stamped subdirectories for recurring tasks.
   * @param {string} name - Task name
   * @returns {object|null} Parsed result data or null if not found
   */
  getResult(name) {
    const outputDir = getTaskOutputDir(this.tasksDir, name);
    const resultPath = this._findFileInDatedSubdirs(outputDir, 'result.json');
    if (!resultPath) return null;
    const data = fs.readFileSync(resultPath, 'utf8');
    return JSON.parse(data);
  }

  /**
   * The events of the task's LATEST run's Pi session file
   * (`core/jsonl.js#findRunSessionFile`), or none while that run has not written
   * one -- never an earlier run's, a trace, or a jsonl the agent wrote.
   * Pass `live` for a task that is running (see findRunSessionFile).
   * @param {string} name - Task name
   * @param {{ live?: boolean }} [opts]
   * @returns {{ events: Array, sessionFile: string|null }}
   */
  getSessionEvents(name, { live = false } = {}) {
    const outputDir = getTaskOutputDir(this.tasksDir, name);
    const jsonlPath = findRunSessionFile(outputDir, { startedAfter: live ? finishedRunStart(outputDir) : null });
    if (!jsonlPath) return { events: [], sessionFile: null };

    const content = fs.readFileSync(jsonlPath, 'utf8');
    const lines = content.split('\n').filter(Boolean);
    const events = [];
    for (let i = 0; i < lines.length; i++) {
      try {
        const evt = JSON.parse(lines[i]);
        evt._index = i;
        events.push(evt);
      } catch { /* skip malformed */ }
    }

    return {
      events,
      sessionFile: path.relative(outputDir, jsonlPath).replace(/\\/g, '/'),
    };
  }

  /**
   * Find trace.jsonl in the task's output directory.
   * @param {string} name - Task name
   * @returns {{ events: Array, tracePath: string|null }}
   */
  getTrace(name) {
    const outputDir = getTaskOutputDir(this.tasksDir, name);
    const tracePath = this._findFileInDatedSubdirs(outputDir, 'trace.jsonl');
    if (!tracePath) return { events: [], tracePath: null };

    const content = fs.readFileSync(tracePath, 'utf8');
    const events = content.split('\n').filter(Boolean).map((line, i) => {
      try {
        const evt = JSON.parse(line);
        evt._index = i;
        return evt;
      } catch { return null; }
    }).filter(Boolean);

    return {
      events,
      tracePath: path.relative(outputDir, tracePath).replace(/\\/g, '/'),
    };
  }

  /**
   * List all files in a task's output directory recursively.
   * @param {string} name - Task name
   * @returns {{ files: Array, folders: Array }}
   */
  listOutputFiles(name) {
    const outputDir = getTaskOutputDir(this.tasksDir, name);
    if (!fs.existsSync(outputDir)) return { files: [], folders: [] };

    const files = [];
    const folders = new Set();

    function walk(dir, depth) {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        // Skip .trash folder
        if (entry.name === '.trash') continue;

        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (depth === 0) {
            folders.add(entry.name);
          }
          walk(full, depth + 1);
        } else {
          const stat = fs.statSync(full);
          const relative = path.relative(outputDir, full).replace(/\\/g, '/');
          files.push({
            name: relative,
            size: stat.size,
            modified: stat.mtime.toISOString(),
          });
        }
      }
    }

    walk(outputDir, 0);

    return {
      files,
      folders: Array.from(folders).sort((a, b) => b.localeCompare(a)),
    };
  }
}

import fs from 'fs';
import path from 'path';
import { parseTaskSummary, parseFullTask } from './parse-task.js';
import { atomicWrite, safeReadFile } from './file-ops.js';

const DEFAULT_PROJECT = 'General';

/**
 * Load projects config from MEMORY/projects-config.json.
 * Returns a map of project name -> { enabled, order }.
 * If the file doesn't exist, returns a default config with "General" enabled.
 */
/** The projects config's path: the ONE definition (the task catalog stats it). */
export function projectsConfigPath(configDir) {
  return path.join(configDir, 'projects-config.json');
}

export function loadProjectsConfig(configDir) {
  const configPath = projectsConfigPath(configDir);
  try {
    const raw = safeReadFile(configPath);
    if (raw) return JSON.parse(raw);
  } catch { /* ignore */ }
  return { [DEFAULT_PROJECT]: { enabled: true, order: 0 } };
}

/**
 * Save projects config to MEMORY/projects-config.json.
 */
export function saveProjectsConfig(configDir, config) {
  const configPath = projectsConfigPath(configDir);
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  atomicWrite(configPath, JSON.stringify(config, null, 2));
}

/**
 * Discover all projects from the TASKS directory.
 * Projects are subdirectories of TASKS_DIR.
 * Top-level .md files belong to the "General" project.
 * Returns an array of project objects with their tasks.
 */
export function discoverProjects(tasksDir, configDir) {
  if (!fs.existsSync(tasksDir)) return [];
  const config = configDir ? loadProjectsConfig(configDir) : {};

  const projects = [];
  const entries = fs.readdirSync(tasksDir, { withFileTypes: true });

  // Check for top-level .md files -> "General" project
  const topLevelTasks = entries.filter(e => e.isFile() && e.name.endsWith('.md'));
  if (topLevelTasks.length > 0) {
    projects.push({ name: DEFAULT_PROJECT, dirPath: tasksDir, isDefault: true });
  }

  // Check for subdirectories -> named projects (only if registered in config)
  for (const entry of entries) {
    if (entry.isDirectory()
        && !entry.name.match(/_output(_\d+)?$/)
        && !entry.name.startsWith('.')
        && config[entry.name]) {
      const subDir = path.join(tasksDir, entry.name);
      projects.push({ name: entry.name, dirPath: subDir, isDefault: false });
    }
  }

  return projects;
}

const isOutputDir = (name) => /_output(_\d+)?$/.test(name);

/**
 * THE rules for which TASKS/ entries are tasks, shared by `scanTasks` and
 * `scanTasksAsync` so the two cannot disagree -- only their I/O differs:
 * top-level `.md` files belong to "General"; a subdirectory is a project only
 * if it is registered in the projects config and is neither an `_output` dir
 * nor a dot-dir; a project's tasks are its top-level `.md` files.
 */
function generalTaskFiles(entries, tasksDir, config) {
  const projectEnabled = (config[DEFAULT_PROJECT] || { enabled: true }).enabled !== false;
  return entries
    .filter((e) => e.isFile() && e.name.endsWith('.md'))
    .map((e) => ({ fileName: e.name, name: e.name, project: DEFAULT_PROJECT, projectEnabled, filePath: path.join(tasksDir, e.name) }));
}

function projectDirs(entries, tasksDir, config) {
  return entries
    .filter((e) => e.isDirectory() && !isOutputDir(e.name) && !e.name.startsWith('.') && config[e.name])
    .map((e) => ({ project: e.name, dir: path.join(tasksDir, e.name), projectEnabled: config[e.name].enabled !== false }));
}

function projectTaskFiles(dir, fileNames) {
  return fileNames
    .filter((f) => f.endsWith('.md'))
    .map((f) => ({ fileName: f, name: `${dir.project}/${f}`, project: dir.project, projectEnabled: dir.projectEnabled, filePath: path.join(dir.dir, f) }));
}

function taskEntry(file, content, stat) {
  return {
    ...parseTaskSummary(file.fileName, content),
    name: file.name,
    project: file.project,
    projectEnabled: file.projectEnabled,
    filePath: file.filePath,
    createdAt: stat.birthtime.toISOString(),
    updatedAt: stat.mtime.toISOString(),
  };
}

/**
 * Scan all tasks across all projects.
 * Returns an array of task objects with project metadata.
 * Each task has: { name, project, filePath, content, ...parsedFields }
 *
 * The `name` field is project-scoped: "WORK/email-triage.md" or "General/email-triage.md"
 * The `filePath` is the absolute path to the .md file on disk.
 *
 * SYNCHRONOUS: for one-shot callers (boot recovery, the supervisor, write
 * paths). A long-lived server's request paths use `scanTasksAsync`, which
 * returns the identical list without blocking the event loop.
 */
export function scanTasks(tasksDir, configDir) {
  const config = loadProjectsConfig(configDir);
  if (!fs.existsSync(tasksDir)) return [];
  const entries = fs.readdirSync(tasksDir, { withFileTypes: true });
  const files = generalTaskFiles(entries, tasksDir, config);
  for (const dir of projectDirs(entries, tasksDir, config)) {
    let fileNames;
    try {
      fileNames = fs.readdirSync(dir.dir);
    } catch {
      continue;
    }
    files.push(...projectTaskFiles(dir, fileNames));
  }
  return files.map((file) => taskEntry(file, fs.readFileSync(file.filePath, 'utf8'), fs.statSync(file.filePath)));
}

/**
 * `scanTasks`, without one synchronous filesystem call: the identical list,
 * order included (pinned by test/task-scanner-async.test.js). Under disk
 * contention the sync scan's readdirSync/readFileSync/statSync froze the
 * dashboard's event loop for seconds (2026-10-07). The small projects config
 * is still read synchronously -- one file, through the one `loadProjectsConfig`.
 * @param {string} tasksDir
 * @param {string} configDir
 * @returns {Promise<object[]>}
 */
export async function scanTasksAsync(tasksDir, configDir) {
  const config = loadProjectsConfig(configDir);
  let entries;
  try {
    entries = await fs.promises.readdir(tasksDir, { withFileTypes: true });
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  const files = generalTaskFiles(entries, tasksDir, config);
  const perProject = await Promise.all(projectDirs(entries, tasksDir, config).map(async (dir) => {
    try {
      return projectTaskFiles(dir, await fs.promises.readdir(dir.dir));
    } catch {
      return [];
    }
  }));
  for (const list of perProject) files.push(...list);
  return Promise.all(files.map(async (file) => {
    const [content, stat] = await Promise.all([
      fs.promises.readFile(file.filePath, 'utf8'),
      fs.promises.stat(file.filePath),
    ]);
    return taskEntry(file, content, stat);
  }));
}

/**
 * Scan tasks for supervisor/scheduler use.
 * Only returns tasks from enabled projects.
 * Returns: [{ name, path, content, project }]
 */
export function scanEnabledTasks(tasksDir, configDir) {
  const allTasks = scanTasks(tasksDir, configDir);
  return allTasks
    .filter(t => t.projectEnabled)
    .map(t => ({
      name: t.name,
      path: t.filePath,
      content: fs.readFileSync(t.filePath, 'utf8'),
      project: t.project,
    }));
}

/**
 * `scanEnabledTasks` without one synchronous filesystem call: the same list,
 * built on `scanTasksAsync` (pinned by test/task-scanner-async.test.js).
 * @returns {Promise<{name: string, path: string, content: string, project: string}[]>}
 */
export async function scanEnabledTasksAsync(tasksDir, configDir) {
  const allTasks = await scanTasksAsync(tasksDir, configDir);
  return Promise.all(allTasks
    .filter(t => t.projectEnabled)
    .map(async t => ({
      name: t.name,
      path: t.filePath,
      content: await fs.promises.readFile(t.filePath, 'utf8'),
      project: t.project,
    })));
}

/**
 * Resolve a project-scoped task name to an absolute file path.
 * Handles both "General/task.md" (top-level) and "WORK/task.md" (subdirectory).
 * Also handles bare "task.md" for backward compatibility.
 * Throws if the resolved path escapes the tasks directory (path traversal prevention).
 */
export function resolveTaskPath(tasksDir, taskName) {
  let result;
  // If name contains a slash, it's project-scoped
  const slashIdx = taskName.indexOf('/');
  if (slashIdx !== -1) {
    const project = taskName.substring(0, slashIdx);
    const fileName = taskName.substring(slashIdx + 1);
    if (project === DEFAULT_PROJECT) {
      // "General/task.md" -> TASKS/task.md
      result = path.join(tasksDir, fileName);
    } else {
      // "WORK/task.md" -> TASKS/WORK/task.md
      result = path.join(tasksDir, project, fileName);
    }
  } else {
    // Bare "task.md" -> try TASKS/task.md first (backward compat)
    result = path.join(tasksDir, taskName);
  }

  // Security: prevent path traversal
  const resolved = path.resolve(result);
  const allowedBase = path.resolve(tasksDir);
  if (!resolved.startsWith(allowedBase + path.sep) && resolved !== allowedBase) {
    throw new Error('Invalid task path: escapes tasks directory');
  }
  return resolved;
}

/**
 * Get the output directory for a task.
 * For "General/task.md" -> TASKS/task_output/
 * For "WORK/task.md" -> TASKS/WORK/task_output/
 */
export function getTaskOutputDir(tasksDir, taskName) {
  const filePath = resolveTaskPath(tasksDir, taskName);
  const dir = path.dirname(filePath);
  const baseName = path.basename(taskName.includes('/') ? taskName.split('/').pop() : taskName, '.md');
  return path.join(dir, `${baseName}_output`);
}

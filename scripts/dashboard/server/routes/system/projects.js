import { Router } from 'express';
import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import { loadProjectsConfig, saveProjectsConfig, discoverProjects, scanTasks, resolveTaskPath } from '../../../../core/task-scanner.js';
import { atomicWrite } from '../../../../core/file-ops.js';
import { updateFieldInContent, parseHeaderField } from '../../../../core/parse-task.js';
import { withErrorHandler } from '../../lib/route-helpers.js';

/**
 * @param {ReturnType<typeof import('../../lib/task-catalog.js').createTaskCatalog>} taskCatalog
 *   the dashboard's shared task list; `GET /` polls every 5 s per client.
 */
export default function projectsRouter(tasksDir, configDir, scheduler, taskCatalog) {
  if (!taskCatalog) throw new Error('projectsRouter requires the task catalog (lib/task-catalog.js)');
  const router = Router();

  // GET /api/projects - list all projects with task counts
  router.get('/', withErrorHandler('list projects', async (req, res) => {
    const config = loadProjectsConfig(configDir);
    const discovered = discoverProjects(tasksDir, configDir);
    const allTasks = await taskCatalog.list();

    // Merge discovered projects with config
    const projects = [];
    const seen = new Set();

    for (const disc of discovered) {
      seen.add(disc.name);
      const conf = config[disc.name] || { enabled: true, order: 999 };
      const projectTasks = allTasks.filter(t => t.project === disc.name && t.type !== 'prompt');
      const statusCounts = {};
      for (const t of projectTasks) {
        statusCounts[t.status] = (statusCounts[t.status] || 0) + 1;
      }
      projects.push({
        name: disc.name,
        enabled: conf.enabled !== false,
        order: conf.order ?? 999,
        isDefault: disc.isDefault || false,
        taskCount: projectTasks.length,
        statusCounts,
      });
    }

    // Include config entries for projects that may have been emptied but still configured
    for (const [name, conf] of Object.entries(config)) {
      if (!seen.has(name)) {
        projects.push({
          name,
          enabled: conf.enabled !== false,
          order: conf.order ?? 999,
          isDefault: name === 'General',
          taskCount: 0,
          statusCounts: {},
        });
      }
    }

    projects.sort((a, b) => (a.order ?? 999) - (b.order ?? 999));
    res.json(projects);
  }));

  // POST /api/projects - create a new project
  router.post('/', withErrorHandler('create project', (req, res) => {
    const { name } = req.body;
    if (!name) return res.status(400).json({ error: 'name required' });

    // Validate: only allow alphanumeric, hyphens, underscores, spaces
    if (!/^[a-zA-Z0-9_-]+$/.test(name)) {
      return res.status(400).json({ error: 'Project name can only contain letters, numbers, hyphens, and underscores' });
    }
    if (name === 'General') {
      return res.status(400).json({ error: 'Cannot create a project named "General" (reserved)' });
    }
    const sanitized = name;

    const projectDir = path.join(tasksDir, sanitized);
    if (fs.existsSync(projectDir)) {
      return res.status(409).json({ error: 'Project already exists' });
    }

    fs.mkdirSync(projectDir, { recursive: true });

    // Add to config
    const config = loadProjectsConfig(configDir);
    const maxOrder = Math.max(0, ...Object.values(config).map(c => c.order ?? 0));
    config[sanitized] = { enabled: true, order: maxOrder + 1 };
    saveProjectsConfig(configDir, config);
    // projectEnabled and project membership come from this file: drop the cached list and push now.
    taskCatalog.invalidate();

    if (scheduler) scheduler.reloadAll();

    res.status(201).json({
      name: sanitized,
      enabled: true,
      order: maxOrder + 1,
      isDefault: false,
      taskCount: 0,
      statusCounts: {},
    });
  }));

  // PUT /api/projects/:name - update project config (enable/disable, order)
  router.put('/:name', withErrorHandler('update project', (req, res) => {
    const { name } = req.params;
    const { enabled, order } = req.body;

    const config = loadProjectsConfig(configDir);
    if (!config[name]) {
      config[name] = { enabled: true, order: 999 };
    }

    if (enabled !== undefined) config[name].enabled = enabled;
    if (order !== undefined) config[name].order = order;

    saveProjectsConfig(configDir, config);
    // projectEnabled and project membership come from this file: drop the cached list and push now.
    taskCatalog.invalidate();

    if (scheduler) scheduler.reloadAll();

    res.json({ ok: true, project: { name, ...config[name] } });
  }));

  /**
   * A project that holds agent wake tasks (`Agent Wake:` header; TASKS/AGENTS) is not paused,
   * resumed or run as a whole: `Pending` on a wake task makes the next supervisor sweep run
   * that agent at once (resume and run did that for EVERY agent), and a project pause writes no
   * `Paused From`, which the agent's Play needs. Sends the 409 and returns true when refused.
   */
  async function refuseWakeProject(projectName, res) {
    const wakes = [];
    for (const t of scanTasks(tasksDir, configDir)) {
      if (t.project === projectName && parseHeaderField(await fsp.readFile(t.filePath, 'utf8'), 'Agent Wake')) wakes.push(t);
    }
    if (!wakes.length) return false;
    res.status(409).json({
      error: `Project "${projectName}" holds ${wakes.length} agent wake-up task(s): pause or resume them with Pause / Play on the agent (or Settings > Agent wake-ups), and run an agent once with Run now in its menu; nothing was changed`,
    });
    return true;
  }

  function updateProjectTasks(projectName, shouldUpdate, newStatus) {
    const allTasks = scanTasks(tasksDir, configDir);
    const projectTasks = allTasks.filter(t => t.project === projectName);
    if (projectTasks.length === 0) return null;

    let count = 0;
    for (const task of projectTasks) {
      if (task.type === 'prompt') continue;
      if (!shouldUpdate(task)) continue;
      const content = fs.readFileSync(task.filePath, 'utf8');
      const updated = updateFieldInContent(content, 'Status', newStatus);
      atomicWrite(task.filePath, updated);
      count++;
    }
    return count;
  }

  // POST /api/projects/:name/pause - pause all tasks in project
  router.post('/:name/pause', withErrorHandler('pause project tasks', async (req, res) => {
    if (await refuseWakeProject(req.params.name, res)) return;
    const count = updateProjectTasks(req.params.name, t => t.status !== 'Paused' && t.status !== 'In Progress', 'Paused');
    if (count === null) return res.status(404).json({ error: 'No tasks found in project' });
    if (scheduler) scheduler.reloadAll();
    res.json({ ok: true, paused: count });
  }));

  // POST /api/projects/:name/resume - resume all paused tasks in project
  router.post('/:name/resume', withErrorHandler('resume project tasks', async (req, res) => {
    if (await refuseWakeProject(req.params.name, res)) return;
    const count = updateProjectTasks(req.params.name, t => t.status === 'Paused', 'Pending');
    if (count === null) return res.status(404).json({ error: 'No tasks found in project' });
    if (scheduler) scheduler.reloadAll();
    res.json({ ok: true, resumed: count });
  }));

  // POST /api/projects/:name/run - run all pending tasks in project
  router.post('/:name/run', withErrorHandler('run project tasks', async (req, res) => {
    if (await refuseWakeProject(req.params.name, res)) return;
    const count = updateProjectTasks(req.params.name, t => t.status !== 'In Progress', 'Pending');
    if (count === null) return res.status(404).json({ error: 'No tasks found in project' });
    if (scheduler) scheduler.reloadAll();
    res.json({ ok: true, set: count });
  }));

  // DELETE /api/projects/:name - delete project (only if empty or force)
  router.delete('/:name', withErrorHandler('delete project', (req, res) => {
    const { name } = req.params;
    if (name === 'General') {
      return res.status(400).json({ error: 'Cannot delete the default project' });
    }

    const projectDir = path.join(tasksDir, name);
    if (!fs.existsSync(projectDir)) {
      return res.status(404).json({ error: 'Project directory not found' });
    }

    const tasks = fs.readdirSync(projectDir).filter(f => f.endsWith('.md'));
    if (tasks.length > 0) {
      return res.status(409).json({ error: `Project has ${tasks.length} tasks. Move or delete them first.` });
    }

    // Remove directory (should be empty or only have _output dirs)
    fs.rmSync(projectDir, { recursive: true, force: true });

    // Remove from config
    const config = loadProjectsConfig(configDir);
    delete config[name];
    saveProjectsConfig(configDir, config);
    // projectEnabled and project membership come from this file: drop the cached list and push now.
    taskCatalog.invalidate();

    // Log to events.jsonl
    const eventsPath = path.join(tasksDir, '..', 'MEMORY', 'events.jsonl');
    const logEntry = JSON.stringify({
      timestamp: new Date().toISOString(),
      type: 'project_deleted',
      project: name,
      status: 'success',
    }) + '\n';
    try {
      fs.appendFileSync(eventsPath, logEntry);
    } catch (err) {
      console.error('[Projects API] Failed to log deletion:', err);
    }

    if (scheduler) scheduler.reloadAll();
    res.json({ ok: true });
  }));

  return router;
}

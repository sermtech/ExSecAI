import { Router } from 'express';
import path from 'path';
import { withErrorHandler, handleServiceError } from '../../lib/route-helpers.js';
import { FileService } from '../../lib/file-service.js';
import { getTaskOutputDir } from '../../../../core/task-scanner.js';
import { getPromptOutputDir } from '../../../../core/prompt-catalog.js';

/**
 * Reveal a task's or prompt's output folder in Explorer BY IDENTIFIER.
 *
 * This exists alongside the generic `POST <scope>/files/reveal` routes because
 * these two callers genuinely have no path: the prompt drawer holds a Prompt ID
 * and the task view holds a task name. Resolving that here keeps path
 * construction out of the client instead of leaking a server rule into it.
 *
 * It owns NO containment logic of its own. It resolves an identifier to a
 * directory, makes it relative to TASKS/, and hands it to the same
 * `FileService.revealPath` every other scope uses -- so there is one definition
 * of "is this inside the root", one spawn, and one 404.
 *
 * @param {string} tasksDir - absolute TASKS/ directory
 * @param {{ spawnReveal?: (args: string[]) => void }} [options] - injected by tests
 */
export default function revealRouter(tasksDir, options = {}) {
  const fileSvc = new FileService(tasksDir, options);
  const router = Router();

  // POST / - body { kind: 'task' | 'prompt', name }
  router.post('/', withErrorHandler('reveal outputs', (req, res) => {
    const { kind, name } = req.body || {};
    if (kind !== 'task' && kind !== 'prompt') {
      return res.status(400).json({ error: "kind must be 'task' or 'prompt'" });
    }
    if (!name || typeof name !== 'string') {
      return res.status(400).json({ error: 'name is required' });
    }

    let dir;
    try {
      dir = kind === 'task'
        ? getTaskOutputDir(tasksDir, name)
        : getPromptOutputDir(tasksDir, name);
    } catch {
      // resolveTaskPath throws when a task name escapes TASKS/.
      return res.status(400).json({ error: 'path is outside the tasks directory' });
    }
    if (!dir) return res.status(404).json({ error: `${kind} not found` });

    try {
      // Relative, so FileService re-checks containment against TASKS/ itself.
      res.json(fileSvc.revealPath(path.relative(tasksDir, dir)));
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  return router;
}

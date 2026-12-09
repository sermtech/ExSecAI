import { Router } from 'express';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { atomicWrite } from '../../../../core/file-ops.js';
import { notFound, withErrorHandler } from '../../lib/route-helpers.js';
import { parseHeaderField, updateFieldInContent, removeFieldFromContent, slugify, buildPromptContent } from '../../../../core/parse-task.js';
import { assertSchedule } from '../../../../core/schedule-parser.js';
import { extractVariables, parsePromptFromFile, readPromptFilesAsync, findPromptFile, listPromptRuns } from '../../../../core/prompt-catalog.js';
import { validateFilePath } from '../../lib/path-security.js';
import { resolveWorkspaceDir } from '../../../../core/workspace-registry.js';
import { AGENT_ACCESS } from '../../../../core/agent-access.js';

function reloadPrompt(filePath, fileName) {
  const content = fs.readFileSync(filePath, 'utf8');
  return parsePromptFromFile(filePath, fileName, content);
}

/**
 * Set a header field, or drop its line when the value is empty. Applied to the HEADER
 * text only: updateFieldInContent matches the first such line in whatever it is given,
 * and a body line that reads `Folder: x` must never be taken for the field.
 */
function patchHeader(header, key, value) {
  return value ? updateFieldInContent(header, key, value) : removeFieldFromContent(header, key);
}

/**
 * Patch a saved prompt in place: only the fields the update carries change. Every other
 * header line (Agent, Priority, Active Hours, Catch Up, Gate, anything unknown) is kept
 * byte for byte, which a rebuild through buildPromptContent cannot do. The header is the
 * run of lines before the first blank line; the title line and body follow it.
 */
function patchPromptContent(content, updates, checked) {
  const lines = content.split('\n');
  const blank = lines.findIndex((l) => !l.trim());
  if (blank === -1) throw new Error('prompt file has no blank line between its header and body');
  let header = lines.slice(0, blank).join('\n');
  let rest = lines.slice(blank);

  if (updates.folder !== undefined) header = patchHeader(header, 'Folder', updates.folder);
  if (updates.tags !== undefined) header = patchHeader(header, 'Tags', updates.tags.join(', '));
  if (updates.description !== undefined) header = patchHeader(header, 'Description', updates.description);
  if (updates.schedule !== undefined) header = patchHeader(header, 'Schedule', updates.schedule);
  if (updates.status !== undefined) header = patchHeader(header, 'Status', updates.status);
  if ('workspace' in updates || updates.access !== undefined) {
    header = patchHeader(header, 'Workspace', checked.workspace);
    header = patchHeader(header, 'Access', checked.access);
  }

  if (updates.title !== undefined || updates.text !== undefined) {
    const t = rest.findIndex((l) => /^# /.test(l));
    if (t === -1) throw new Error('prompt file has no title line');
    if (updates.title !== undefined) rest[t] = `# ${updates.title}`;
    if (updates.text !== undefined) rest = [...rest.slice(0, t + 1), '', updates.text, ''];
  }
  return [header.replace(/\n+$/, ''), ...rest].join('\n');
}

const MAX_RUN_FILE_BYTES = 5 * 1024 * 1024; // matches file-service.js MAX_TEXT_SIZE

/**
 * Validate the effective `workspace` and `access` at the boundary. Returns
 * `{workspace, access}` to store (both undefined when no workspace), or sends
 * the 400 itself and returns false. Same resolver and the same rule the
 * supervisor applies at fire time (supervisor/task-roots.js), so what saves is
 * what runs.
 */
/** @returns {Promise<{workspace?: string, access?: string} | false>} */
async function checkWorkspace(configDir, workspace, access, res) {
  /** @returns {false} */
  const fail = (message) => { res.status(400).json({ error: message }); return false; };
  if (workspace === undefined || workspace === null || workspace === '') return {};
  try {
    await resolveWorkspaceDir(configDir, workspace);
  } catch (err) {
    return fail(err.message);
  }
  if (!access) return fail(`access is required with a workspace: ${AGENT_ACCESS.join(' or ')}`);
  if (!AGENT_ACCESS.includes(access)) return fail(`access "${access}" is not valid: use ${AGENT_ACCESS.join(' or ')}`);
  return { workspace: workspace.trim(), access };
}

export default function promptsRouter(tasksDir, configDir) {
  const router = Router();

  // GET / - list all prompts
  router.get('/', withErrorHandler('list prompts', async (req, res) => {
    res.json(await readPromptFilesAsync(tasksDir));
  }));

  // POST / - create prompt
  router.post('/', withErrorHandler('create prompt', async (req, res) => {
    const { title, text, folder, tags, description } = req.body;
    if (!title || !text) {
      return res.status(400).json({ error: 'title and text are required' });
    }
    const checked = await checkWorkspace(configDir, req.body.workspace, req.body.access, res);
    if (checked === false) return;
    const { workspace, access } = checked;

    const promptsDir = path.join(tasksDir, 'PROMPTS');
    if (!fs.existsSync(promptsDir)) fs.mkdirSync(promptsDir, { recursive: true });

    const id = crypto.randomUUID();
    const slug = slugify(title);
    const resolvedFolder = folder || 'General';
    const resolvedTags = tags || [];
    let fileName = `prompt-${slug}.md`;
    let counter = 2;
    while (fs.existsSync(path.join(promptsDir, fileName))) {
      fileName = `prompt-${slug}-${counter}.md`;
      counter++;
    }

    const content = buildPromptContent(
      { id, folder: resolvedFolder, tags: resolvedTags, description: description || undefined, workspace, access },
      title,
      text,
    );

    const filePath = path.join(promptsDir, fileName);
    atomicWrite(filePath, content);

    const now = new Date().toISOString();
    res.status(201).json({
      id,
      title,
      text,
      folder: resolvedFolder,
      tags: resolvedTags,
      description: description || undefined,
      workspace,
      access,
      variables: extractVariables(text),
      createdAt: now,
      updatedAt: now,
      fileName,
    });
  }));

  // PUT /:id - update prompt
  router.put('/:id', withErrorHandler('update prompt', async (req, res) => {
    const found = findPromptFile(tasksDir, req.params.id);
    if (!found) return notFound(res, 'Prompt');

    const updates = req.body;
    // Key absent = keep; '' or null = clear the workspace (and its access).
    const nextWorkspace = 'workspace' in updates ? updates.workspace : parseHeaderField(found.content, 'Workspace');
    if (!nextWorkspace && updates.access) {
      return res.status(400).json({ error: 'access needs a workspace' });
    }
    const checked = await checkWorkspace(
      configDir,
      nextWorkspace,
      updates.access ?? parseHeaderField(found.content, 'Access') ?? undefined,
      res,
    );
    if (checked === false) return;
    const { workspace, access } = checked;
    const { filePath, content: oldContent } = found;
    if (updates.schedule) {
      try {
        updates.schedule = assertSchedule(updates.schedule);
      } catch (err) {
        return res.status(400).json({ error: err.message });
      }
    }

    const newContent = patchPromptContent(oldContent, updates, checked);

    atomicWrite(filePath, newContent);

    const prompt = reloadPrompt(filePath, found.fileName);
    res.json(prompt || { id: req.params.id });
  }));

  // DELETE /:id - delete prompt
  router.delete('/:id', withErrorHandler('delete prompt', (req, res) => {
    const found = findPromptFile(tasksDir, req.params.id);
    if (!found) return notFound(res, 'Prompt');

    fs.unlinkSync(found.filePath);
    res.json({ ok: true });
  }));

  // POST /:id/use - mark prompt as recently used
  router.post('/:id/use', withErrorHandler('mark prompt used', (req, res) => {
    const found = findPromptFile(tasksDir, req.params.id);
    if (!found) return notFound(res, 'Prompt');

    const updated = updateFieldInContent(found.content, 'Last Used', new Date().toISOString());
    atomicWrite(found.filePath, updated);

    const prompt = reloadPrompt(found.filePath, found.fileName);
    res.json(prompt || { id: req.params.id, ok: true });
  }));

  // POST /:id/schedule - set schedule on prompt
  router.post('/:id/schedule', withErrorHandler('schedule prompt', (req, res) => {
    const { schedule } = req.body;
    if (!schedule) return res.status(400).json({ error: 'schedule is required' });
    try {
      assertSchedule(schedule);
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }

    const found = findPromptFile(tasksDir, req.params.id);
    if (!found) return notFound(res, 'Prompt');

    let updated = updateFieldInContent(found.content, 'Schedule', schedule);
    updated = updateFieldInContent(updated, 'Status', 'Pending');
    atomicWrite(found.filePath, updated);

    const prompt = reloadPrompt(found.filePath, found.fileName);
    res.json(prompt || { id: req.params.id, schedule });
  }));

  // GET /:id/runs - list past runs (date-stamped output folders, newest first)
  router.get('/:id/runs', withErrorHandler('list prompt runs', (req, res) => {
    try {
      res.json(listPromptRuns(tasksDir, req.params.id));
    } catch (err) {
      res.status(/not found/i.test(err.message) ? 404 : 500).json({ error: err.message });
    }
  }));

  // GET /:id/runs/:date/file - serve one run file (path-guarded)
  router.get('/:id/runs/:date/file', withErrorHandler('read prompt run file', (req, res) => {
    const { id, date } = req.params;
    const name = String(req.query.name || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return res.status(400).json({ error: 'bad date' });
    if (!name || name.includes('/') || name.includes('\\') || name.includes('..')) {
      return res.status(400).json({ error: 'bad file name' });
    }
    const found = findPromptFile(tasksDir, id);
    if (!found) return res.status(404).json({ error: 'prompt not found' });
    const base = found.fileName.replace(/\.md$/, '');
    const outRoot = path.join(tasksDir, 'PROMPTS', `${base}_output`);
    // Belt and braces: resolve name against the date dir and verify no escape.
    let absolute;
    try {
      ({ absolute } = validateFilePath(path.join(outRoot, date), name));
    } catch {
      return res.status(400).json({ error: 'path escape rejected' });
    }
    let st;
    try {
      st = fs.statSync(absolute);
    } catch {
      return res.status(404).json({ error: 'file not found' });
    }
    // Same ceiling as file-service.js MAX_TEXT_SIZE: session trace logs grow
    // multi-MB; never materialize an unbounded file into one response.
    if (st.size > MAX_RUN_FILE_BYTES) {
      return res.status(413).json({ error: `file too large to preview (${st.size} bytes, limit ${MAX_RUN_FILE_BYTES})` });
    }
    res.type(name.endsWith('.jsonl') || name.endsWith('.json') ? 'application/json' : 'text/plain');
    res.send(fs.readFileSync(absolute, 'utf8'));
  }));

  // DELETE /:id/schedule - remove schedule from prompt
  router.delete('/:id/schedule', withErrorHandler('unschedule prompt', (req, res) => {
    const found = findPromptFile(tasksDir, req.params.id);
    if (!found) return notFound(res, 'Prompt');

    const updated = removeFieldFromContent(found.content, 'Schedule');
    atomicWrite(found.filePath, updated);

    const prompt = reloadPrompt(found.filePath, found.fileName);
    res.json(prompt || { id: req.params.id });
  }));

  return router;
}

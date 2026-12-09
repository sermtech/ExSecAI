import { Router } from 'express';
import fs from 'fs';
import path from 'path';
import { execFile } from 'child_process';
import { FileService, FileError } from '../../lib/file-service.js';
import { withErrorHandler, handleServiceError } from '../../lib/route-helpers.js';
import { readAdvancedSettings } from '../../../../core/file-ops.js';
import { revertFile, getWorkspaceChanges } from '../../lib/thread-diff-service.js';
import { makeUploadMiddleware, FILE_UPLOAD_LIMITS } from '../../lib/upload-middleware.js';
import { sendDirectoryZip } from '../../lib/zip-download.js';
import { fileContentHandler, fileServiceTarget, sendFileServiceDownload } from '../../lib/file-content-route.js';

/**
 * Shell metacharacters that must never appear in paths passed to the editor
 * spawner OR in editor_command stored in settings. On Windows the default
 * spawner uses `cmd /c` (required to resolve .cmd shims like code.cmd). Even
 * with execFile, cmd.exe parses the argument list and interprets these
 * characters as shell operators, enabling RCE.
 *
 * Primary guards (applied BEFORE spawning):
 *   1. METACHAR_RE - rejects relPath at the route boundary (400 response).
 *   2. Existence check - requires the resolved path to be a real file on disk.
 *      A real on-disk filename cannot contain Windows-illegal chars, which
 *      closes the practical remaining surface.
 *   3. isSafeEditorCommand - rejects editor_command at the PUT /api/settings
 *      write path AND at the spawn sink (defense-in-depth).
 *
 * The spawner retains `cmd /c` because VS Code ships only as a .cmd shim on
 * Windows; execFile without a shell cannot resolve it. The guards above are
 * what make this safe. Metachar-reject blocks shell-chaining injection while
 * still allowing bare commands and plain executable paths; a user with a
 * metachar-containing editor path is not supported via this route.
 */
const METACHAR_RE = /["<>|&^%]|[\x00-\x1f]/;

/**
 * Returns true when `cmd` is safe to pass as the editor command to cmd /c.
 * Rejects non-strings and any value containing a shell metacharacter.
 * Used by both the settings write path (network guard) and the spawner
 * (sink-side defense-in-depth).
 */
export function isSafeEditorCommand(cmd) {
  if (typeof cmd !== 'string') return false;
  return !METACHAR_RE.test(cmd);
}

/**
 * Default editor spawner: uses cmd /c on Windows so .cmd shims (like code.cmd)
 * are resolved correctly by the shell. On non-Windows, execFile directly.
 *
 * SAFETY: callers must validate relPath with METACHAR_RE and verify the
 * resolved abs path exists on disk BEFORE invoking this function.
 * Defense-in-depth: editor_command is re-validated here even though the
 * settings write path already rejects unsafe values.
 */
function _defaultSpawnEditor(projectRoot, args) {
  const settings = readAdvancedSettings(projectRoot);
  const cmd = settings.editor_command || 'code';
  // Sink-side defense: refuse to spawn if editor_command contains metachars.
  // This guards against config files modified out-of-band or migrated from
  // an older version that lacked the network-path validator.
  if (!isSafeEditorCommand(cmd)) {
    console.error('[open-in-editor] refusing unsafe editor_command (contains shell metacharacters)');
    return;
  }
  // Windows: 'code' is a .cmd shim - execFile needs cmd /c to resolve it.
  // The metachar rejection + existence check in the route are the primary RCE guard.
  if (process.platform === 'win32') {
    execFile('cmd', ['/c', cmd, ...args], { windowsHide: true }, (err) => {
      if (err) console.error('[open-in-editor] failed:', err.message);
    });
  } else {
    execFile(cmd, args, {}, (err) => {
      if (err) console.error('[open-in-editor] failed:', err.message);
    });
  }
}

/** Pattern for valid threadId values used in the worktree base resolution. */
const THREAD_ID_RE = /^th-[a-z0-9-]{4,64}$/;

/**
 * Workspaces REST API.
 * @param {import('../../lib/workspace-manager.js').WorkspaceManager} wsManager
 * @param {string} projectRoot
 * @param {{ spawnEditorImpl?: Function }} [opts]
 * @returns {import('express').Router}
 */
export default function workspacesRouter(wsManager, projectRoot, { spawnEditorImpl } = {}) {
  const spawnEditor = spawnEditorImpl || _defaultSpawnEditor;
  const router = Router();

  // Uploads are buffered in memory so nothing touches disk before the
  // workspace FileService path guard has run.
  const uploadMiddleware = makeUploadMiddleware(FILE_UPLOAD_LIMITS);

  // --- Directory browser (must be before /:id routes) ---

  // GET /api/workspaces/browse?path=...
  router.get('/browse', withErrorHandler('browse directories', (req, res) => {
    const browsePath = (req.query.path || '').toString();

    // Security: reject path traversal
    if (browsePath.includes('\0') || /\.\.[\\/]/.test(browsePath)) {
      return res.status(400).json({ error: 'Invalid path' });
    }

    const resolved = browsePath ? path.resolve(browsePath) : projectRoot;

    if (!fs.existsSync(resolved)) {
      return res.status(404).json({ error: 'Directory not found' });
    }

    const stat = fs.statSync(resolved);
    if (!stat.isDirectory()) {
      return res.status(400).json({ error: 'Path is not a directory' });
    }

    const entries = fs.readdirSync(resolved, { withFileTypes: true });
    const dirs = entries
      .filter(e => e.isDirectory() && !e.name.startsWith('.'))
      .sort((a, b) => a.name.localeCompare(b.name))
      .map(e => ({
        name: e.name,
        path: path.join(resolved, e.name).replace(/\\/g, '/'),
      }));

    const parentDir = path.dirname(resolved);
    res.json({
      current: resolved.replace(/\\/g, '/'),
      parent: parentDir !== resolved ? parentDir.replace(/\\/g, '/') : null,
      dirs,
    });
  }));

  // Cache of FileService instances per workspace directory
  const fileServices = new Map();

  function getFileService(ws) {
    if (!fileServices.has(ws.id)) {
      fileServices.set(ws.id, new FileService(ws.directory));
    }
    return fileServices.get(ws.id);
  }

  function requireWorkspace(id, res) {
    const ws = wsManager.get(id);
    if (!ws) {
      res.status(404).json({ error: 'Workspace not found' });
      return null;
    }
    return ws;
  }

  // --- CRUD ---

  // GET /api/workspaces
  // Every row carries `ownerError` (null, or why its owner is not a real pack).
  router.get('/', withErrorHandler('list workspaces', async (req, res) => {
    res.json(await wsManager.listWithOwnerError());
  }));

  // POST /api/workspaces
  // Refuses (400, nothing created): a drive root, a folder that is already a workspace,
  // and -- only when the body says `mustExist: true`, as the chat capability does -- a
  // folder that is missing or not a directory. Without mustExist a missing folder is still
  // created, because the create dialog promises it.
  router.post('/', withErrorHandler('create workspace', async (req, res) => {
    const { name, directory, model, agent, color, mustExist } = req.body;
    if (typeof directory === 'string' && directory.trim()) {
      const resolved = path.resolve(directory);
      // `E:` (no slash) is "the cwd on drive E", which resolve turns into a folder: test the spelling too.
      if (/^[a-zA-Z]:[\\/]*$/.test(directory.trim()) || path.parse(resolved).root === resolved) {
        return res.status(400).json({ error: `Refusing a drive root as a workspace: ${directory}` });
      }
      // A relative path resolves against the SERVER's cwd (CODE_ROOT), so the caller that must
      // name an existing folder is held to an absolute one; the dialog may still send relative.
      if (mustExist === true && !path.isAbsolute(directory)) {
        return res.status(400).json({ error: `Give an absolute folder path: ${directory}` });
      }
      const existing = wsManager.findByDirectory(resolved);
      if (existing) {
        return res.status(400).json({ error: `Folder is already workspace "${existing.name}" (${existing.id})` });
      }
      if (mustExist === true) {
        const stat = await fs.promises.stat(resolved).catch((err) => {
          if (err.code === 'ENOENT') return null;
          throw err;
        });
        if (!stat) return res.status(400).json({ error: `Folder does not exist: ${directory}` });
        if (!stat.isDirectory()) return res.status(400).json({ error: `Path is not a directory: ${directory}` });
      }
    }
    try {
      const ws = wsManager.create({ name, directory, model, agent, color });
      res.status(201).json(ws);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  }));

  // GET /api/workspaces/:id
  router.get('/:id', withErrorHandler('get workspace', async (req, res) => {
    const ws = requireWorkspace(req.params.id, res);
    if (!ws) return;
    // Touch lastOpenedAt
    wsManager.touch(req.params.id);
    res.json(await wsManager.getWithOwnerError(req.params.id));
  }));

  // PUT /api/workspaces/:id  -- also sets `owner` (pack slug or null), `private`, `visitors`;
  // an unknown pack or a bad slug is a 400 naming it and nothing is written.
  router.put('/:id', withErrorHandler('update workspace', async (req, res) => {
    const ws = requireWorkspace(req.params.id, res);
    if (!ws) return;
    try {
      const updated = await wsManager.update(req.params.id, req.body);
      res.json(updated);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  }));

  // DELETE /api/workspaces/:id
  router.delete('/:id', withErrorHandler('delete workspace', (req, res) => {
    const ws = requireWorkspace(req.params.id, res);
    if (!ws) return;
    wsManager.remove(req.params.id);
    fileServices.delete(req.params.id);
    res.json({ ok: true });
  }));

  // --- File tree/content (scoped to workspace directory) ---

  // GET /api/workspaces/:id/files/tree?path=...
  router.get('/:id/files/tree', withErrorHandler('list workspace files', (req, res) => {
    const ws = requireWorkspace(req.params.id, res);
    if (!ws) return;
    const fileSvc = getFileService(ws);
    const reqPath = req.query.path || '';
    const showHidden = req.query.showHidden === 'true';
    try {
      res.json(fileSvc.readDir(reqPath, { showHidden }));
    } catch (err) {
      if (err instanceof FileError) return res.status(err.status).json({ error: err.message });
      throw err;
    }
  }));

  // GET /api/workspaces/:id/files/content?path=...
  // POST /:id/files/reveal - open this path in Explorer on the host. A
  // workspace directory is a real repo anywhere on disk; getFileService pins
  // the root, so containment is the same guard the tree/download routes use.
  router.post('/:id/files/reveal', withErrorHandler('reveal workspace path', (req, res) => {
    const ws = requireWorkspace(req.params.id, res);
    if (!ws) return;
    try {
      res.json(getFileService(ws).revealPath(req.body?.path || ''));
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  router.get('/:id/files/content', fileContentHandler('read workspace file', (req, res) => {
    const ws = requireWorkspace(req.params.id, res);
    if (!ws) return null;
    return fileServiceTarget(getFileService(ws), req.query.path);
  }));

  // PUT /api/workspaces/:id/files/content
  router.put('/:id/files/content', withErrorHandler('save workspace file', (req, res) => {
    const ws = requireWorkspace(req.params.id, res);
    if (!ws) return;
    const { path: filePath, content, expectedModified } = req.body;
    if (!filePath) return res.status(400).json({ error: 'path is required' });
    if (content === undefined) return res.status(400).json({ error: 'content is required' });
    const fileSvc = getFileService(ws);
    try {
      // Same conditional write as the project-root route. The IDE and the
      // workspace file browser share FileViewerPanel, which auto-saves two
      // seconds after you stop typing, so without this a workspace file an
      // agent wrote to while it was open is overwritten with nothing shown.
      const result = fileSvc.writeFile(filePath, content, { expectedModified });
      res.json(result);
    } catch (err) {
      if (err instanceof FileError) {
        const body = { error: err.message };
        // A 409 carries the file's current state so the client can offer it.
        if (err.current) body.current = err.current;
        return res.status(err.status).json(body);
      }
      throw err;
    }
  }));

  // POST /api/workspaces/:id/files/create  { path, type, content? }
  router.post('/:id/files/create', withErrorHandler('create workspace file', (req, res) => {
    const ws = requireWorkspace(req.params.id, res);
    if (!ws) return;
    const { path: filePath, type, content } = req.body;
    if (!filePath) return res.status(400).json({ error: 'path is required' });
    try {
      res.status(201).json(getFileService(ws).createEntry(filePath, type, content));
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  // PUT /api/workspaces/:id/files/rename  { oldPath, newPath }
  router.put('/:id/files/rename', withErrorHandler('rename workspace file', (req, res) => {
    const ws = requireWorkspace(req.params.id, res);
    if (!ws) return;
    const { oldPath, newPath } = req.body;
    if (!oldPath || !newPath) return res.status(400).json({ error: 'oldPath and newPath are required' });
    try {
      res.json(getFileService(ws).rename(oldPath, newPath));
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  // DELETE /api/workspaces/:id/files?path=...
  router.delete('/:id/files', withErrorHandler('delete workspace file', (req, res) => {
    const ws = requireWorkspace(req.params.id, res);
    if (!ws) return;
    const reqPath = req.query.path;
    if (!reqPath) return res.status(400).json({ error: 'path query parameter required' });
    try {
      res.json(getFileService(ws).remove(reqPath));
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  // GET /api/workspaces/:id/files/download?path=...
  router.get('/:id/files/download', withErrorHandler('download workspace file', (req, res) => {
    const ws = requireWorkspace(req.params.id, res);
    if (!ws) return;
    const reqPath = req.query.path;
    if (!reqPath) return res.status(400).json({ error: 'path query parameter required' });
    const fileSvc = getFileService(ws);
    try {
      return sendFileServiceDownload(res, fileSvc, reqPath);
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  // POST /api/workspaces/:id/files/upload - multipart `files` into the directory
  // named by the `path` form field (mirrors POST /api/files/upload). The name is
  // sanitized, traversal refused, and collisions renamed by FileService.writeUpload.
  router.post('/:id/files/upload', uploadMiddleware, withErrorHandler('upload workspace files', (req, res) => {
    const ws = requireWorkspace(req.params.id, res);
    if (!ws) return;
    const dir = req.body?.path || '';
    const files = req.files || [];
    if (files.length === 0) return res.status(400).json({ error: 'no files uploaded' });
    try {
      const saved = files.map(f => getFileService(ws).writeUpload(dir, f.originalname, f.buffer));
      res.status(201).json({ ok: true, saved });
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  // GET /api/workspaces/:id/files/download-zip?path=... - stream a directory as a
  // .zip attachment, excluding .git/ and node_modules/.
  router.get('/:id/files/download-zip', withErrorHandler('download workspace folder zip', (req, res) => {
    const ws = requireWorkspace(req.params.id, res);
    if (!ws) return;
    const reqPath = req.query.path || '';
    try {
      return sendDirectoryZip(res, getFileService(ws), reqPath);
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  // --- Context (.exsecai/context.md) ---

  // GET /api/workspaces/:id/context
  router.get('/:id/context', withErrorHandler('read workspace context', (req, res) => {
    const ws = requireWorkspace(req.params.id, res);
    if (!ws) return;
    const content = wsManager.readContext(req.params.id);
    res.json({ content });
  }));

  // PUT /api/workspaces/:id/context
  router.put('/:id/context', withErrorHandler('update workspace context', (req, res) => {
    const ws = requireWorkspace(req.params.id, res);
    if (!ws) return;
    const { content } = req.body;
    if (content === undefined) return res.status(400).json({ error: 'content is required' });
    wsManager.writeContext(req.params.id, content);
    res.json({ ok: true });
  }));

  // POST /api/workspaces/:id/open-in-editor
  // Opens a file in the configured editor (default: VS Code) at an optional line.
  // Path is guarded to stay inside the workspace directory (or its worktree subdir).
  router.post('/:id/open-in-editor', withErrorHandler('open in editor', (req, res) => {
    const ws = requireWorkspace(req.params.id, res);
    if (!ws) return;

    const { path: relPath, line, base, threadId } = req.body || {};
    if (!relPath) return res.status(400).json({ error: 'path is required' });

    // Guard 1: reject shell metacharacters and control chars before any resolution.
    // This is the primary RCE defence - see METACHAR_RE comment above.
    if (METACHAR_RE.test(relPath)) {
      return res.status(400).json({ error: 'path contains illegal characters' });
    }

    const wsRoot = path.resolve(ws.directory);

    let rootForResolve = wsRoot;
    if (base === 'worktree') {
      if (!threadId || !THREAD_ID_RE.test(threadId)) {
        return res.status(400).json({ error: 'invalid threadId - must match th-[a-z0-9-]{4,64}' });
      }
      // Worktree directory must stay inside the workspace root.
      const worktreeDir = path.resolve(wsRoot, '.worktrees', threadId);
      if (worktreeDir !== wsRoot && !worktreeDir.startsWith(wsRoot + path.sep)) {
        return res.status(400).json({ error: 'path is outside the workspace' });
      }
      rootForResolve = worktreeDir;
    }

    const abs = path.resolve(rootForResolve, relPath);
    // Guard: abs must be inside wsRoot (not just rootForResolve - worktrees live under wsRoot)
    if (abs !== wsRoot && !abs.startsWith(wsRoot + path.sep)) {
      return res.status(400).json({ error: 'path is outside the workspace' });
    }

    // Guard 2: the resolved path must exist on disk and be a regular file.
    // A real on-disk filename cannot contain Windows-illegal chars, closing the
    // remaining metachar surface. Opening a nonexistent path is also pointless.
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
      return res.status(400).json({ error: 'file not found' });
    }

    const lineNum = Number.isInteger(line) && line > 0 ? line : null;
    const target = lineNum !== null ? `${abs}:${lineNum}` : abs;

    spawnEditor(projectRoot, ['-g', target]);
    res.json({ opened: target });
  }));

  // GET /api/workspaces/:id/changes
  // The Agent Changes panel payload ({kind, base, files, truncated?,
  // untrackedTotal?}). Used for the initial panel load and to refresh after a
  // revert (the WS `changes` event only fires when a response ends). A
  // 'documents' workspace runs no git and answers no files here: its list is
  // the files touched in a response, which only the live event carries.
  router.get('/:id/changes', withErrorHandler('workspace live changes', async (req, res) => {
    const ws = requireWorkspace(req.params.id, res);
    if (!ws) return;
    res.json(await getWorkspaceChanges(ws));
  }));

  // POST /api/workspaces/:id/revert
  // Revert a single file in the workspace working tree back to HEAD (live Agent
  // Changes panel). Path is containment-guarded + tool-private paths refused in
  // revertFile; user-actionable failures surface as 400.
  router.post('/:id/revert', withErrorHandler('revert workspace file', (req, res) => {
    const ws = requireWorkspace(req.params.id, res);
    if (!ws) return;
    const relPath = (req.body || {}).path;
    if (!relPath || typeof relPath !== 'string') {
      return res.status(400).json({ error: 'path is required' });
    }
    try {
      res.json(revertFile(ws.directory, relPath));
    } catch (err) {
      // Client-input rejections (traversal, tool-private) are 400; git/infra
      // failures (non-git, locked index) propagate to withErrorHandler as 500.
      if (err.status === 400) return res.status(400).json({ error: err.message });
      throw err;
    }
  }));

  // --- Chat history ---

  // GET /api/workspaces/:id/chat-history
  router.get('/:id/chat-history', withErrorHandler('list workspace chat history', (req, res) => {
    const ws = requireWorkspace(req.params.id, res);
    if (!ws) return;
    res.json(wsManager.listChatHistory(req.params.id));
  }));

  // POST /api/workspaces/:id/chat/reset
  router.post('/:id/chat/reset', withErrorHandler('reset workspace chat', (req, res) => {
    // Chat reset is handled via WebSocket; this endpoint signals intent
    // The actual registry cleanup happens in the WS handler
    const ws = requireWorkspace(req.params.id, res);
    if (!ws) return;
    res.json({ ok: true });
  }));

  return router;
}

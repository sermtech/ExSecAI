import { Router } from 'express';
import fs from 'fs';
import path from 'path';
import { withErrorHandler } from '../../lib/route-helpers.js';
import { setupSnapshotSSE } from '../../lib/snapshot-sse.js';
import { descriptorOptions } from '../../lib/stream-hub.js';
import { atomicWrite } from '../../../../core/file-ops.js';
import { CommandRunner, validateCommandDef } from '../../lib/command-runner.js';

/**
 * Router for managed CLI commands (Windows .bat launchers). Commands are
 * defined in CONFIG/commands.json; the CommandRunner launches them detached so
 * they survive dashboard restarts and reports live running status from pidfiles.
 *
 * The runner is injectable so tests can assert routing/validation/CRUD without
 * ever spawning a real process.
 */
export default function commandsRouter(configDir, { runner, hub } = {}) {
  const rn = runner || new CommandRunner(configDir);
  const router = Router();
  const commandsPath = path.join(configDir, 'commands.json');

  function loadCommands() {
    try {
      const parsed = JSON.parse(fs.readFileSync(commandsPath, 'utf8'));
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function saveCommands(list) {
    atomicWrite(commandsPath, JSON.stringify(list, null, 2));
  }

  // Slugify a name into a stable id: lowercase, non-alphanumerics -> '-',
  // collapse repeats, trim edges.
  function deriveId(name) {
    return String(name || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
  }

  // Build the status list. Shared by GET / and GET /stream so the two views
  // cannot drift. Async because status includes an adopt-by-port probe.
  function computeList() {
    return Promise.all(loadCommands().map(async (c) => {
      const s = await rn.computeStatus(c);
      return { ...c, running: s.running, pid: s.pid, adopted: s.adopted };
    }));
  }

  // Shape + filesystem validation for create/update. Returns an error string
  // or null. Existence of bat/cwd is checked here (needs fs, so not in the
  // pure validateCommandDef).
  function validateWithFs(def) {
    const shapeErr = validateCommandDef(def);
    if (shapeErr) return shapeErr;
    if (def.bat && !fs.existsSync(def.bat)) return `bat file not found: ${def.bat}`;
    if (def.cwd && !fs.existsSync(def.cwd)) return `cwd directory not found: ${def.cwd}`;
    return null;
  }

  // Pick only the persisted fields off a request body (drops running/pid/etc).
  function pickDef(body, id) {
    const def = { id, name: typeof body.name === 'string' ? body.name.trim() : body.name };
    // bat/command/cwd: keep only non-empty values, coerced to string.
    for (const key of ['bat', 'command', 'cwd']) {
      const v = body[key];
      if (v !== undefined && v !== null && v !== '') def[key] = String(v);
    }
    if (body.args !== undefined) def.args = body.args;
    if (body.env !== undefined && body.env !== null) def.env = body.env;
    // autoStart: launch this service when the dashboard boots. Passed through
    // raw so validateCommandDef can reject a non-boolean (fail-fast).
    if (body.autoStart !== undefined && body.autoStart !== null) def.autoStart = body.autoStart;
    if (body.port !== undefined && body.port !== null && body.port !== '') def.port = Number(body.port);
    return def;
  }

  function findCommand(id) {
    return loadCommands().find((c) => c.id === id) || null;
  }

  // GET / - list all commands with live running status
  router.get('/', withErrorHandler('list commands', async (_req, res) => {
    res.json(await computeList());
  }));

  // ONE definition of the command-list snapshot stream; watches the pidfile dir
  // (start/stop) and commands.json (edits) so status dots update live. Feeds
  // both the single-topic route below and the multiplexed GET /api/stream.
  const commandsPidDir = rn.pidDir || path.join(configDir, '.command-pids');
  const commandStreamDescriptor = {
    name: 'commands',
    compute: () => computeList(),
    watch: () => {
      // mkdir on RESOLVE, not at mount time: the pidfile dir may be deleted
      // between requests and chokidar needs a real target.
      fs.mkdirSync(commandsPidDir, { recursive: true });
      return [commandsPidDir, commandsPath];
    },
  };
  if (hub) hub.register(commandStreamDescriptor);

  // GET /stream - SSE snapshot of the command list
  router.get('/stream', withErrorHandler('stream commands', (req, res) => {
    setupSnapshotSSE(req, res, descriptorOptions(commandStreamDescriptor, undefined));
  }));

  // POST / - create a new command
  router.post('/', withErrorHandler('create command', (req, res) => {
    const body = req.body || {};
    const id = (typeof body.id === 'string' && body.id.trim()) || deriveId(body.name);
    const def = pickDef(body, id);

    const err = validateWithFs(def);
    if (err) return res.status(400).json({ error: err });

    const list = loadCommands();
    if (list.some((c) => c.id === id)) {
      return res.status(409).json({ error: `A command with id '${id}' already exists` });
    }
    list.push(def);
    saveCommands(list);
    res.status(201).json(def);
  }));

  // PUT /:id - update an existing command (full replace of mutable fields)
  router.put('/:id', withErrorHandler('update command', (req, res) => {
    const { id } = req.params;
    const list = loadCommands();
    const idx = list.findIndex((c) => c.id === id);
    if (idx === -1) return res.status(404).json({ error: 'Command not found' });

    const def = pickDef(req.body || {}, id);
    const err = validateWithFs(def);
    if (err) return res.status(400).json({ error: err });

    list[idx] = def;
    saveCommands(list);
    res.json(def);
  }));

  // DELETE /:id - remove a command (blocked while running -- stop it first)
  router.delete('/:id', withErrorHandler('delete command', (req, res) => {
    const { id } = req.params;
    const list = loadCommands();
    if (!list.some((c) => c.id === id)) return res.status(404).json({ error: 'Command not found' });
    if (rn.isRunning(id)) {
      return res.status(409).json({ error: 'Cannot delete a running command. Stop it first.' });
    }
    saveCommands(list.filter((c) => c.id !== id));
    res.json({ ok: true });
  }));

  // POST /:id/start - launch detached
  router.post('/:id/start', withErrorHandler('start command', async (req, res) => {
    const cmd = findCommand(req.params.id);
    if (!cmd) return res.status(404).json({ error: 'Command not found' });
    const pid = await rn.start(cmd);
    res.json({ ok: true, pid });
  }));

  // POST /:id/stop - kill the process tree (ours, or the port owner if adopted)
  router.post('/:id/stop', withErrorHandler('stop command', (req, res) => {
    const cmd = findCommand(req.params.id);
    if (!cmd) return res.status(404).json({ error: 'Command not found' });
    rn.stop(cmd);
    res.json({ ok: true });
  }));

  // POST /:id/restart - stop (ours or the port owner), confirm down, start fresh
  router.post('/:id/restart', withErrorHandler('restart command', async (req, res) => {
    const cmd = findCommand(req.params.id);
    if (!cmd) return res.status(404).json({ error: 'Command not found' });
    const pid = await rn.restart(cmd);
    res.json({ ok: true, pid });
  }));

  return router;
}

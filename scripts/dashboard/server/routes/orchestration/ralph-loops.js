import { Router } from 'express';
import fs from 'fs';
import path from 'path';
import { RalphLoopService } from '../../lib/ralph-loop-service.js';
import { parsePrd } from '../../lib/prd-parser.js';
import { withErrorHandler, handleServiceError } from '../../lib/route-helpers.js';
import { sendDirectoryZip } from '../../lib/zip-download.js';
import { fileContentHandler, fileServiceTarget, sendFileServiceDownload } from '../../lib/file-content-route.js';
import { setupSSE, setupJsonlSSE } from '../content/logs.js';
import { setupSnapshotSSE } from '../../lib/snapshot-sse.js';
import { descriptorOptions } from '../../lib/stream-hub.js';

/**
 * What the `ralph-loops-grouped` topic's WORKFLOWS/ watcher skips (2026-10-07).
 * It watched everything -- 6,903 files live, many inside per-branch .git repos
 * -- so every git operation and every log line a running loop wrote recomputed
 * the whole listing. The listing reads ralph-loop.json, the PRD, the mode's
 * state files and workflow.json/-state.json; none of those is skipped here.
 * `currentIteration` comes from ralph-loop.log, so it now refreshes on the next
 * state-file change (progress.md is written every iteration), not per log line.
 * chokidar 4 takes regexes, not globs.
 */
export const WORKFLOWS_WATCH_IGNORED = [
  /(^|[/\\])(\.git|node_modules)([/\\]|$)/,
  /\.(log|jsonl)$/,
];

export default function ralphLoopsRouter(configDir, projectRoot, { hub } = {}) {
  const router = Router();
  const svc = new RalphLoopService(configDir, projectRoot);

  // Migrate old-style full configs to self-contained layout on startup
  svc.migrateToSelfContained();

  // Reconcile loops that survived a server restart
  svc.reconcileRunningLoops();

  const examplesDir = path.join(projectRoot, 'scripts', 'ralph', 'examples');
  const loopsDir = path.join(configDir, 'ralph-loops');
  const workflowsDir = path.join(projectRoot, 'WORKFLOWS');

  // Build the grouped-by-workflow payload. Shared by GET /grouped and
  // GET /grouped/stream so they cannot drift. ASYNC since 2026-10-07: the
  // listing and the two workflow files per workflow are read without one
  // synchronous call (both topics recomputed it on every watched change).
  async function computeGroupedLoops() {
    const loops = await svc.listLoopsAsync();

    // workflow-state.json and workflow.json per workflow folder, read once:
    // path -> text, or null when absent (the sync code's existsSync check).
    const workflowFiles = new Map();
    const folders = [...new Set(loops.map(l => l.workflowFolder).filter(Boolean))];
    await Promise.all(folders.flatMap(folder => ['workflow-state.json', 'workflow.json'].map(async (name) => {
      const p = path.join(workflowsDir, folder, name);
      try {
        workflowFiles.set(p, await fs.promises.readFile(p, 'utf8'));
      } catch (err) {
        if (err.code !== 'ENOENT') throw err;
        workflowFiles.set(p, null);
      }
    })));
    const readWorkflowFile = (p) => workflowFiles.get(p) ?? null;

    const workflowMap = new Map(); // folder -> { name, status, phases: Map<phaseId, ...> }
    const standalone = [];

    for (const loop of loops) {
      if (!loop.workflowFolder) {
        standalone.push(loop);
        continue;
      }

      if (!workflowMap.has(loop.workflowFolder)) {
        let wfStatus = 'idle';
        try {
          const raw = readWorkflowFile(path.join(workflowsDir, loop.workflowFolder, 'workflow-state.json'));
          if (raw !== null) {
            const state = JSON.parse(raw);
            wfStatus = state.status || 'idle';
          }
        } catch { /* ignore */ }

        let phaseOrder = [];
        try {
          const raw = readWorkflowFile(path.join(workflowsDir, loop.workflowFolder, 'workflow.json'));
          if (raw !== null) {
            const wf = JSON.parse(raw);
            phaseOrder = (wf.phases || []).map(p => p.id);
          }
        } catch { /* ignore */ }

        workflowMap.set(loop.workflowFolder, {
          folder: loop.workflowFolder,
          name: loop.workflowName || loop.workflowFolder,
          status: wfStatus,
          phaseOrder,
          phases: new Map(),
        });
      }

      const wfEntry = workflowMap.get(loop.workflowFolder);
      const phaseId = loop.phaseId || 'unknown';

      if (!wfEntry.phases.has(phaseId)) {
        let phaseStatus = 'pending';
        try {
          const raw = readWorkflowFile(path.join(workflowsDir, loop.workflowFolder, 'workflow-state.json'));
          if (raw !== null) {
            const state = JSON.parse(raw);
            if (state.phases && state.phases[phaseId]) {
              phaseStatus = state.phases[phaseId].status || 'pending';
            }
          }
        } catch { /* ignore */ }

        wfEntry.phases.set(phaseId, {
          id: phaseId,
          name: loop.phaseName || phaseId,
          status: phaseStatus,
          branches: [],
        });
      }

      wfEntry.phases.get(phaseId).branches.push({
        ...loop,
        branchId: loop.branchId || 'unknown',
        branchName: loop.branchName || loop.branchId || loop.name,
      });
    }

    // Deduplicate branches by directory within each phase
    for (const wfEntry of workflowMap.values()) {
      for (const phase of wfEntry.phases.values()) {
        const seen = new Map();
        for (const branch of phase.branches) {
          const key = branch.directory.replace(/\\/g, '/').toLowerCase();
          const existing = seen.get(key);
          if (!existing || new Date(branch.createdAt) > new Date(existing.createdAt)) {
            seen.set(key, branch);
          }
        }
        phase.branches = [...seen.values()];
      }
    }

    const workflows = [...workflowMap.values()].map(wf => {
      const phasesArray = [...wf.phases.values()];
      if (wf.phaseOrder.length > 0) {
        phasesArray.sort((a, b) => {
          const ai = wf.phaseOrder.indexOf(a.id);
          const bi = wf.phaseOrder.indexOf(b.id);
          return (ai === -1 ? 999 : ai) - (bi === -1 ? 999 : bi);
        });
      }
      return {
        folder: wf.folder,
        name: wf.name,
        status: wf.status,
        phases: phasesArray,
      };
    });

    return { workflows, standalone };
  }

  // GET / - List all loops
  router.get('/', withErrorHandler('list ralph loops', async (req, res) => {
    try {
      const loops = await svc.listLoopsAsync();
      res.json(loops);
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  // ONE definition per snapshot stream, feeding both the single-topic routes
  // below and the multiplexed GET /api/stream.
  const loopsStreamDescriptor = {
    name: 'ralph-loops',
    compute: () => svc.listLoopsAsync(),
    watch: [loopsDir],
  };
  const groupedStreamDescriptor = {
    name: 'ralph-loops-grouped',
    compute: () => computeGroupedLoops(),
    watch: () => {
      // mkdir -p WORKFLOWS/ so the watcher has a real target even if no
      // workflow directory has been created yet -- otherwise workflow-state.json
      // edits under a later-created WORKFLOWS/ would not trigger snapshots.
      fs.mkdirSync(workflowsDir, { recursive: true });
      return [loopsDir, workflowsDir];
    },
    ignored: WORKFLOWS_WATCH_IGNORED,
  };
  // Per-loop live state. The topic parameter is the loop id
  // ("ralph-loop-state:<id>"); an unknown id throws out of `watch`, which the
  // hub reports as that topic's snapshot_error without disturbing the others.
  const loopStateStreamDescriptor = {
    name: 'ralph-loop-state',
    compute: (id) => {
      const snap = { loop: null, evolve: null, goal: null, progress: null };
      try { snap.loop = svc.getLoop(id); } catch { /* loop may have been deleted */ }
      try { snap.evolve = svc.getEvolveState(id); } catch { /* not an evolve loop */ }
      try { snap.goal = svc.getGoalState(id); } catch { /* not a goal loop */ }
      try { snap.progress = svc.getProgress(id); } catch { /* no progress file */ }
      return snap;
    },
    watch: (id) => {
      const dir = svc.getLoop(id).directory;
      return [
        path.join(dir, 'evolve-state.json'),
        path.join(dir, 'goal-state.json'),
        path.join(dir, 'progress.md'),
      ];
    },
  };
  if (hub) {
    hub.register(loopsStreamDescriptor);
    hub.register(groupedStreamDescriptor);
    hub.register(loopStateStreamDescriptor);
  }

  // GET /stream - SSE snapshot stream of the flat loop list.
  router.get('/stream', withErrorHandler('stream ralph loops', (req, res) => {
    setupSnapshotSSE(req, res, descriptorOptions(loopsStreamDescriptor, undefined));
  }));

  // GET /grouped/stream - SSE snapshot stream of the grouped loop tree.
  router.get('/grouped/stream', withErrorHandler('stream grouped ralph loops', (req, res) => {
    setupSnapshotSSE(req, res, descriptorOptions(groupedStreamDescriptor, undefined));
  }));

  // GET /templates - Return list of example PRD templates
  // (stays in route -- reads from a static examples dir, not loop-specific)
  router.get('/templates', withErrorHandler('list ralph templates', (req, res) => {
    const templates = [];

    if (fs.existsSync(examplesDir)) {
      const files = fs.readdirSync(examplesDir).filter(f => f.endsWith('-prd.md'));

      for (const file of files) {
        const content = fs.readFileSync(path.join(examplesDir, file), 'utf8');
        const titleMatch = content.match(/^#\s+(?:PRD:\s*)?(.+)/m);
        const overviewMatch = content.match(/## Overview\s*\n([\s\S]*?)(?=\n##\s)/);
        const stories = parsePrd(content);

        templates.push({
          name: titleMatch ? titleMatch[1].trim() : path.basename(file, '.md'),
          filename: file,
          description: overviewMatch ? overviewMatch[1].trim().split('\n')[0] : '',
          storyCount: stories.length,
          content,
        });
      }
    }

    res.json(templates);
  }));

  // GET /grouped - List loops grouped by workflow
  router.get('/grouped', withErrorHandler('list grouped ralph loops', async (req, res) => {
    try {
      res.json(await computeGroupedLoops());
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  // POST / - Create loop
  router.post('/', withErrorHandler('create ralph loop', (req, res) => {
    try {
      const config = svc.createLoop(req.body);
      res.status(201).json(config);
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  // GET /:id - Get loop detail
  router.get('/:id', withErrorHandler('get ralph loop', (req, res) => {
    try {
      const loop = svc.getLoop(req.params.id);
      res.json(loop);
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  // PUT /:id - Update loop config
  router.put('/:id', withErrorHandler('update ralph loop', (req, res) => {
    try {
      const config = svc.updateLoop(req.params.id, req.body);
      res.json(config);
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  // DELETE /:id - Delete loop
  router.delete('/:id', withErrorHandler('delete ralph loop', (req, res) => {
    try {
      const result = svc.deleteLoop(req.params.id);
      res.json(result);
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  // POST /:id/start - Start the loop
  router.post('/:id/start', withErrorHandler('start ralph loop', (req, res) => {
    try {
      const broadcast = req.app.locals.broadcastStateChange;
      if (broadcast) svc.setBroadcast(broadcast);
      const result = svc.startLoop(req.params.id);
      res.json(result);
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  // POST /:id/stop - Stop the loop
  router.post('/:id/stop', withErrorHandler('stop ralph loop', (req, res) => {
    try {
      const broadcast = req.app.locals.broadcastStateChange;
      if (broadcast) svc.setBroadcast(broadcast);
      const result = svc.stopLoop(req.params.id);
      res.json(result);
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  // POST /:id/reset - Reset loop to idle, clear state and log
  router.post('/:id/reset', withErrorHandler('reset ralph loop', (req, res) => {
    try {
      const broadcast = req.app.locals.broadcastStateChange;
      if (broadcast) svc.setBroadcast(broadcast);
      const result = svc.resetLoop(req.params.id);
      res.json(result);
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  // POST /:id/duplicate - Duplicate a loop to a new directory
  router.post('/:id/duplicate', withErrorHandler('duplicate ralph loop', (req, res) => {
    try {
      const { name, directory, copyMode } = req.body;
      const result = svc.duplicateLoop(req.params.id, { name, directory, copyMode });
      res.status(201).json(result);
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  // GET /:id/output - Return last 200 lines of log
  router.get('/:id/output', withErrorHandler('get ralph loop output', (req, res) => {
    try {
      const result = svc.getOutput(req.params.id);
      res.json(result);
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  // GET /:id/output/stream - SSE live stream of ralph-loop.log
  router.get('/:id/output/stream', withErrorHandler('stream ralph loop output', (req, res) => {
    try {
      const loop = svc.getLoop(req.params.id);
      const logPath = path.join(loop.directory, 'ralph-loop.log');
      setupSSE(req, res, logPath);
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  // GET /:id/trace/stream - SSE JSONL event stream for ralph loop trace
  router.get('/:id/trace/stream', withErrorHandler('stream ralph loop trace', (req, res) => {
    try {
      const loop = svc.getLoop(req.params.id);
      setupJsonlSSE(req, res, loop.directory);
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  // GET /:id/prd - Read + parse PRD file
  router.get('/:id/prd', withErrorHandler('get ralph loop prd', (req, res) => {
    try {
      const result = svc.getPrd(req.params.id);
      res.json(result);
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  // PUT /:id/prd - Update PRD file content
  router.put('/:id/prd', withErrorHandler('update ralph loop prd', (req, res) => {
    try {
      const result = svc.updatePrd(req.params.id, req.body.content);
      res.json(result);
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  // GET /:id/evolve-state - Read evolve-state.json
  router.get('/:id/evolve-state', withErrorHandler('get ralph loop evolve state', (req, res) => {
    try {
      const result = svc.getEvolveState(req.params.id);
      res.json(result);
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  // GET /:id/evolve - Read + parse evolve.md
  router.get('/:id/evolve', withErrorHandler('get ralph loop evolve', (req, res) => {
    try {
      const result = svc.getEvolve(req.params.id);
      res.json(result);
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  // PUT /:id/evolve - Update evolve.md
  router.put('/:id/evolve', withErrorHandler('update ralph loop evolve', (req, res) => {
    try {
      const result = svc.updateEvolve(req.params.id, req.body.content);
      res.json(result);
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  // GET /:id/steering - Read steering.md
  router.get('/:id/steering', withErrorHandler('get ralph loop steering', (req, res) => {
    try {
      const result = svc.getSteering(req.params.id);
      res.json(result);
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  // PUT /:id/steering - Update steering.md
  router.put('/:id/steering', withErrorHandler('update ralph loop steering', (req, res) => {
    try {
      const result = svc.updateSteering(req.params.id, req.body.content);
      res.json(result);
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  // GET /:id/progress - Read progress.md content
  router.get('/:id/progress', withErrorHandler('get ralph loop progress', (req, res) => {
    try {
      const result = svc.getProgress(req.params.id);
      res.json(result);
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  // GET /:id/state/stream - SSE snapshot stream of all live per-loop state
  // (evolve-state.json, progress.md) combined into one payload.
  // Replaces 3-4 parallel polls with a single file-watched connection.
  router.get('/:id/state/stream', withErrorHandler('stream ralph loop state', (req, res) => {
    let options;
    try {
      // Resolves the loop directory, so an unknown id is a proper 404 here
      // rather than a stream that emits nothing.
      options = descriptorOptions(loopStateStreamDescriptor, req.params.id);
    } catch (err) {
      return handleServiceError(res, err);
    }
    setupSnapshotSSE(req, res, options);
  }));

  // ---------------------------------------------------------------------------
  // File browser endpoints - delegate to FileService scoped to loop directory
  // ---------------------------------------------------------------------------

  // GET /:id/files/tree?path=&showHidden=
  router.get('/:id/files/tree', withErrorHandler('list ralph loop files', (req, res) => {
    try {
      const fileSvc = svc.getLoopFileService(req.params.id);
      const reqPath = req.query.path || '';
      const showHidden = req.query.showHidden === 'true';
      const result = fileSvc.readDir(reqPath, { showHidden });
      res.json(result);
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  // POST /:id/files/reveal - open this path in Explorer on the host.
  // A loop's `directory` is user-configured and may sit anywhere on disk (and
  // several are stale, predating the drive move) -- getLoopFileService is what
  // pins the root, and a stale one 404s here rather than opening anything.
  router.post('/:id/files/reveal', withErrorHandler('reveal ralph loop path', (req, res) => {
    try {
      res.json(svc.getLoopFileService(req.params.id).revealPath(req.body?.path || ''));
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  // GET /:id/files/content?path=
  router.get('/:id/files/content', fileContentHandler('get ralph loop file content',
    (req) => fileServiceTarget(svc.getLoopFileService(req.params.id), req.query.path)));

  // GET /:id/files/download?path= - stream a single file as a raw attachment.
  // Unlike /content (which JSON-wraps text files), this always sends the real
  // bytes with a Content-Disposition filename so the browser saves it correctly.
  router.get('/:id/files/download', withErrorHandler('download ralph loop file', (req, res) => {
    const reqPath = req.query.path;
    if (!reqPath) return res.status(400).json({ error: 'path is required' });

    try {
      return sendFileServiceDownload(res, svc.getLoopFileService(req.params.id), reqPath);
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  // GET /:id/files/download-zip?path= - stream a directory as a .zip attachment.
  // Bundles a whole folder (e.g. an HTML page plus its images) into one archive.
  router.get('/:id/files/download-zip', withErrorHandler('download ralph loop folder zip', (req, res) => {
    const reqPath = req.query.path || '';

    try {
      const fileSvc = svc.getLoopFileService(req.params.id);
      return sendDirectoryZip(res, fileSvc, reqPath);
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  // POST /:id/files/content - save file content
  router.post('/:id/files/content', withErrorHandler('save ralph loop file', (req, res) => {
    const { path: filePath, content, expectedModified } = req.body;
    if (!filePath) return res.status(400).json({ error: 'path is required' });
    if (content === undefined) return res.status(400).json({ error: 'content is required' });

    try {
      const fileSvc = svc.getLoopFileService(req.params.id);
      const result = fileSvc.writeFile(filePath, content, { expectedModified });
      res.json(result);
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  // DELETE /:id/files?path=
  router.delete('/:id/files', withErrorHandler('delete ralph loop file', (req, res) => {
    const reqPath = req.query.path;
    if (!reqPath) return res.status(400).json({ error: 'path is required' });

    try {
      const fileSvc = svc.getLoopFileService(req.params.id);
      const result = fileSvc.remove(reqPath);
      res.json(result);
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  // POST /:id/files/create - create file or directory
  router.post('/:id/files/create', withErrorHandler('create ralph loop file', (req, res) => {
    const { path: filePath, type, content } = req.body;
    if (!filePath) return res.status(400).json({ error: 'path is required' });

    try {
      const fileSvc = svc.getLoopFileService(req.params.id);
      const result = fileSvc.createEntry(filePath, type, content);
      res.status(201).json(result);
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  // PUT /:id/files/rename - rename file or directory
  router.put('/:id/files/rename', withErrorHandler('rename ralph loop file', (req, res) => {
    const { oldPath, newPath } = req.body;
    if (!oldPath || !newPath) return res.status(400).json({ error: 'oldPath and newPath are required' });

    try {
      const fileSvc = svc.getLoopFileService(req.params.id);
      const result = fileSvc.rename(oldPath, newPath);
      res.json(result);
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  // POST /:id/skip-critic - Write .gan-skip-critic file to skip critic for next iteration
  router.post('/:id/skip-critic', withErrorHandler('skip critic next iter', (req, res) => {
    try {
      const loop = svc.getLoop(req.params.id);
      if (!loop) return res.status(404).json({ error: 'Loop not found' });
      fs.writeFileSync(path.join(loop.directory, '.gan-skip-critic'), '', 'utf8');
      res.json({ ok: true });
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  // DELETE /:id/stuck-critic - Delete STUCK-CRITIC.md to resume after critic stuck
  router.delete('/:id/stuck-critic', withErrorHandler('clear stuck critic', (req, res) => {
    try {
      const loop = svc.getLoop(req.params.id);
      if (!loop) return res.status(404).json({ error: 'Loop not found' });
      const stuckPath = path.join(loop.directory, 'STUCK-CRITIC.md');
      if (fs.existsSync(stuckPath)) fs.unlinkSync(stuckPath);
      // Also reset critic-state.json uncertain counters
      const criticStatePath = path.join(loop.directory, 'critic-state.json');
      if (fs.existsSync(criticStatePath)) fs.writeFileSync(criticStatePath, '{}', 'utf8');
      res.json({ ok: true });
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  return router;
}

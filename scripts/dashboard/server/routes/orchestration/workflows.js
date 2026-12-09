import { Router } from 'express';
import fs from 'fs';
import path from 'path';
import { WorkflowService } from '../../lib/workflow-service.js';
import { withErrorHandler, handleServiceError } from '../../lib/route-helpers.js';
import { makeUploadMiddleware, FILE_UPLOAD_LIMITS } from '../../lib/upload-middleware.js';
import { fileContentHandler, sendFileServiceDownload } from '../../lib/file-content-route.js';
import { setupSSE, setupJsonlSSE } from '../content/logs.js';

export default function workflowsRouter(configDir, projectRoot) {
  const router = Router();
  const svc = new WorkflowService(projectRoot, configDir);

  // Context documents are buffered in memory and written through the context
  // FileService, so the path guard runs before anything touches disk.
  const uploadMiddleware = makeUploadMiddleware(FILE_UPLOAD_LIMITS);

  // GET / - List all workflows
  router.get('/', withErrorHandler('list workflows', (req, res) => {
    try {
      const workflows = svc.listWorkflows();
      res.json(workflows);
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  // GET /templates - List available templates
  router.get('/templates', withErrorHandler('list workflow templates', (req, res) => {
    try {
      const templates = svc.listTemplates();
      res.json(templates);
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  // POST / - Create workflow
  router.post('/', withErrorHandler('create workflow', (req, res) => {
    try {
      const result = svc.createWorkflow(req.body);
      res.status(201).json(result);
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  // GET /:id - Get workflow detail
  router.get('/:id', withErrorHandler('get workflow', (req, res) => {
    try {
      const wf = svc.getWorkflow(req.params.id);
      res.json(wf);
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  // PUT /:id - Update workflow.json
  router.put('/:id', withErrorHandler('update workflow', (req, res) => {
    try {
      const result = svc.updateWorkflow(req.params.id, req.body);
      res.json(result);
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  /**
   * GET /:id/graph -- the workflow as a `Graph`, the SAME shape an automation
   * hands the client.
   *
   * ONE CANVAS OVER TWO DATA FORMATS. `compileWorkflow` is what the graph engine
   * already runs a workflow through, so this is not a second translation written
   * for the UI -- it is the same one, answered over HTTP. The alternative was a
   * client-side compiler, which would be a second copy of the rule that decides
   * what a phase, a branch and a gate become.
   *
   * Lazily imported for the reason `loadGraphRunner` documents: a server started
   * without `--import tsx/esm` must still boot and serve everything else.
   */
  router.get('/:id/graph', withErrorHandler('compile a workflow graph', async (req, res) => {
    try {
      const wf = svc.getWorkflow(req.params.id);
      let compileWorkflow;
      try {
        ({ compileWorkflow } = await import('../../../../automation/src/host/compile-workflow.ts'));
      } catch (err) {
        return res.status(503).json({
          error: 'Rendering a workflow graph needs the automation engine (TypeScript). Start the ' +
            'server with `node --import tsx/esm scripts/dashboard/server/index.js`, as ' +
            `run_dashboard.bat does. Underlying error: ${err.message}`,
        });
      }
      res.json({
        name: wf.id,
        // A workflow is not editable through the flow canvas: its file format is
        // phases/branches/gates and this graph is DERIVED from it, so a write
        // here would have to be translated back. Stage 5 moves workflows onto
        // `graph.json`; until then the canvas shows one and does not change one.
        form: 'workflow',
        editable: false,
        file: path.join(wf.directory, 'workflow.json'),
        bodiesFile: null,
        mtimeMs: fs.statSync(path.join(wf.directory, 'workflow.json')).mtimeMs,
        label: wf.name,
        // NULL, NOT `[]`. A workflow has no `uses` concept: its branches drive
        // Ralph loops, which do whatever the agent inside them does, and this
        // host bounds none of it. An empty ARRAY is a real and strong claim --
        // "declares no outward action, and the host refuses anything else" --
        // and making it about a workflow would be a safety the runtime does not
        // provide. null means the question does not apply here.
        uses: null,
        effectiveUses: null,
        graph: compileWorkflow(wf),
        problem: null,
      });
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  // DELETE /:id - Delete workflow
  router.delete('/:id', withErrorHandler('delete workflow', (req, res) => {
    try {
      const result = svc.deleteWorkflow(req.params.id);
      res.json(result);
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  // POST /:id/duplicate - Duplicate a workflow
  router.post('/:id/duplicate', withErrorHandler('duplicate workflow', (req, res) => {
    try {
      const { name } = req.body;
      const result = svc.duplicateWorkflow(req.params.id, { name });
      res.status(201).json(result);
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  // POST /:id/generate - Run generator on existing brief
  router.post('/:id/generate', withErrorHandler('generate workflow', (req, res) => {
    try {
      const { force } = req.body || {};
      const result = svc.generateFromBrief(req.params.id, { force: !!force });
      res.json(result);
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  // POST /:id/start - Start execution
  router.post('/:id/start', withErrorHandler('start workflow', (req, res) => {
    try {
      const ns = req.app.locals.notificationService;
      if (ns) svc.setNotificationService(ns);
      const broadcast = req.app.locals.broadcastStateChange;
      if (broadcast) svc.setBroadcast(broadcast);
      const result = svc.startWorkflow(req.params.id);
      res.json(result);
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  // POST /:id/stop - Stop execution
  router.post('/:id/stop', withErrorHandler('stop workflow', (req, res) => {
    try {
      const broadcast = req.app.locals.broadcastStateChange;
      if (broadcast) svc.setBroadcast(broadcast);
      const result = svc.stopWorkflow(req.params.id);
      res.json(result);
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  // POST /:id/reset - Reset a complete/halted/failed workflow back to idle
  // Body: { scope?: 'failed' | 'all' }  (default: 'failed')
  router.post('/:id/reset', withErrorHandler('reset workflow', (req, res) => {
    try {
      const broadcast = req.app.locals.broadcastStateChange;
      if (broadcast) svc.setBroadcast(broadcast);
      const { scope } = req.body || {};
      const result = svc.resetWorkflow(req.params.id, { scope });
      res.json(result);
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  // POST /:id/rebuild - Rebuild workflow from brief (destructive: cleans all artifacts)
  // Body: { preserveGuardrails?: boolean }  (default: true)
  router.post('/:id/rebuild', withErrorHandler('rebuild workflow', (req, res) => {
    try {
      const broadcast = req.app.locals.broadcastStateChange;
      if (broadcast) svc.setBroadcast(broadcast);
      const { preserveGuardrails } = req.body || {};
      const result = svc.rebuildWorkflow(req.params.id, { preserveGuardrails });
      res.json(result);
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  // PUT /:id/steering - Update steering.md
  router.put('/:id/steering', withErrorHandler('update steering', (req, res) => {
    try {
      const result = svc.updateSteering(req.params.id, req.body.content);
      res.json(result);
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  // PUT /:id/guardrails - Update workflow-level guardrails.md
  router.put('/:id/guardrails', withErrorHandler('update guardrails', (req, res) => {
    try {
      const result = svc.updateGuardrails(req.params.id, req.body.content);
      res.json(result);
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  // GET /:id/log - Workflow execution log
  router.get('/:id/log', withErrorHandler('get workflow log', (req, res) => {
    try {
      const log = svc.getLog(req.params.id);
      res.json(log);
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  // GET /:id/branches/:branchId/log - Branch-specific execution log
  router.get('/:id/branches/:branchId/log', withErrorHandler('get branch log', (req, res) => {
    try {
      const log = svc.getBranchLog(req.params.id, req.params.branchId);
      res.json(log);
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  // GET /:id/log/stream - SSE live stream of workflow.log
  router.get('/:id/log/stream', withErrorHandler('stream workflow log', (req, res) => {
    try {
      const dir = svc._resolveDir(req.params.id);
      if (!dir) return res.status(404).json({ error: 'Workflow not found' });
      const logPath = path.join(dir, 'workflow.log');
      setupSSE(req, res, logPath);
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  // GET /:id/branches/:branchId/log/stream - SSE live stream of branch ralph-loop.log
  router.get('/:id/branches/:branchId/log/stream', withErrorHandler('stream branch log', (req, res) => {
    try {
      const dir = svc._resolveDir(req.params.id);
      if (!dir) return res.status(404).json({ error: 'Workflow not found' });
      const logPath = path.join(dir, 'branches', req.params.branchId, 'ralph-loop.log');
      setupSSE(req, res, logPath);
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  // GET /:id/branches/:branchId/trace/stream - SSE JSONL event stream for branch trace
  router.get('/:id/branches/:branchId/trace/stream', withErrorHandler('stream branch trace', (req, res) => {
    try {
      const dir = svc._resolveDir(req.params.id);
      if (!dir) return res.status(404).json({ error: 'Workflow not found' });
      const branchDir = path.join(dir, 'branches', req.params.branchId);
      setupJsonlSSE(req, res, branchDir);
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  // GET /:id/output - List output and synthesis files
  router.get('/:id/output', withErrorHandler('list workflow output', (req, res) => {
    try {
      const files = svc.listOutput(req.params.id);
      res.json(files);
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  // PUT /:id/brief - Update project brief
  router.put('/:id/brief', withErrorHandler('update brief', (req, res) => {
    try {
      const result = svc.updateBrief(req.params.id, req.body.content);
      res.json(result);
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  // GET /:id/branches - List branches with Ralph loop detail
  router.get('/:id/branches', withErrorHandler('list branches', (req, res) => {
    try {
      const branches = svc.listBranches(req.params.id);
      res.json(branches);
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  // GET /:id/agents - List personas
  router.get('/:id/agents', withErrorHandler('list agents', (req, res) => {
    try {
      const agents = svc.listAgents(req.params.id);
      res.json(agents);
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  // PUT /:id/agents/:name - Update agent persona
  router.put('/:id/agents/:name', withErrorHandler('update agent', (req, res) => {
    try {
      const result = svc.updateAgent(req.params.id, req.params.name, req.body.content);
      res.json(result);
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  // GET /:id/context?branch= - List context files.
  // Listing and writing share one FileService so they can never diverge.
  router.get('/:id/context', withErrorHandler('list context', (req, res) => {
    try {
      res.json(svc.listContext(req.params.id, req.query.branch));
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  // POST /:id/context/reveal?branch= - open the context folder in Explorer.
  // Same root the listing and download routes already use, via the service.
  router.post('/:id/context/reveal', withErrorHandler('reveal workflow context', (req, res) => {
    try {
      const svcForBranch = svc.getContextFileService(req.params.id, req.query.branch);
      res.json(svcForBranch.revealPath(req.body?.path || ''));
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  // POST /:id/context/upload?branch= - Upload context documents
  router.post('/:id/context/upload', uploadMiddleware, withErrorHandler('upload context', (req, res) => {
    const files = req.files || [];
    if (files.length === 0) return res.status(400).json({ error: 'no files uploaded' });

    try {
      const fileSvc = svc.getContextFileService(req.params.id, req.query.branch);
      const uploaded = files.map(f => fileSvc.writeUpload('', f.originalname, f.buffer));
      res.status(201).json({ ok: true, uploaded });
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  // GET /:id/context/download?path=&branch= - Download a single context file
  router.get('/:id/context/download', withErrorHandler('download context file', (req, res) => {
    const filePath = req.query.path;
    if (!filePath) return res.status(400).json({ error: 'path query parameter required' });

    try {
      return sendFileServiceDownload(res, svc.getContextFileService(req.params.id, req.query.branch), filePath);
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  // DELETE /:id/context?path=&branch= - Delete one context file
  router.delete('/:id/context', withErrorHandler('delete context file', (req, res) => {
    const filePath = req.query.path;
    if (!filePath) return res.status(400).json({ error: 'path query parameter required' });

    try {
      const fileSvc = svc.getContextFileService(req.params.id, req.query.branch);
      res.json(fileSvc.remove(filePath));
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  // GET /:id/layout - Get saved node positions
  router.get('/:id/layout', withErrorHandler('get workflow layout', (req, res) => {
    try {
      const layout = svc.getLayout(req.params.id);
      res.json(layout);
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  // PUT /:id/layout - Save node positions
  router.put('/:id/layout', withErrorHandler('update workflow layout', (req, res) => {
    try {
      const result = svc.updateLayout(req.params.id, req.body);
      res.json(result);
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  // POST /:id/branches/:branchId/pause
  router.post('/:id/branches/:branchId/pause', withErrorHandler('pause branch', (req, res) => {
    try {
      const result = svc.pauseBranch(req.params.id, req.params.branchId);
      res.json(result);
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  // POST /:id/branches/:branchId/stop
  router.post('/:id/branches/:branchId/stop', withErrorHandler('stop branch', (req, res) => {
    try {
      const result = svc.stopBranch(req.params.id, req.params.branchId);
      res.json(result);
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  // POST /:id/branches/:branchId/play
  router.post('/:id/branches/:branchId/play', withErrorHandler('play branch', (req, res) => {
    try {
      const result = svc.playBranch(req.params.id, req.params.branchId);
      res.json(result);
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  // POST /:id/branches/:branchId/skip
  router.post('/:id/branches/:branchId/skip', withErrorHandler('skip branch', (req, res) => {
    try {
      const result = svc.skipBranch(req.params.id, req.params.branchId);
      res.json(result);
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  // POST /:id/branches/:branchId/reset - Reset branch to pending
  router.post('/:id/branches/:branchId/reset', withErrorHandler('reset branch', (req, res) => {
    try {
      const { clearLog } = req.body || {};
      const result = svc.resetBranch(req.params.id, req.params.branchId, { clearLog });
      res.json(result);
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  // GET /:id/output-content/* - the shared content contract
  // (lib/file-content-route.js): JSON per kind, ?raw=1 streams the bytes.
  // ?meta=1, which older callers send, is the default now and a no-op.
  router.get('/:id/output-content/*', fileContentHandler('read output file', (req) => ({
    absolute: svc.resolveOutputFile(req.params.id, req.params[0]),
    displayPath: req.params[0],
  })));

  // PUT /:id/output-content/* - Save workflow output file content (415 over a
  // non-text file, optional expectedModified -> 409, like every content write)
  router.put('/:id/output-content/*', withErrorHandler('save output file', (req, res) => {
    try {
      if (typeof req.body?.content !== 'string') {
        return res.status(400).json({ error: 'content (string) is required' });
      }
      const { expectedModified } = req.body;
      res.json(svc.writeOutputFile(req.params.id, req.params[0], req.body.content, { expectedModified }));
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  return router;
}

/**
 * automations.js -- REST + SSE for the automations in a data root. Mounted at
 * /api/automations.
 *
 * Modelled on `councils.js`, including its stream descriptor: the descriptor is
 * the ONE definition of a stream and is registered with the hub AND fed to this
 * router's own `/stream` route, so the multiplexed `/api/stream?topics=` and the
 * single-topic route cannot drift.
 *
 * TWO TOPICS, and the second is parameterised:
 *
 *   automations              the list. Watches AUTOMATIONS/.
 *   automation-graph:<name>  one automation's graph. Watches its own file, so
 *                            editing `graph.json` in an editor moves the canvas.
 *
 * `debounceMs: 250` on both, because a save is several filesystem events and a
 * canvas that re-laid itself four times per keystroke would be unusable.
 *
 * TWO WRITE ROUTES, each refused for a module automation by the SERVICE, not
 * merely disabled in the client: `PUT /:name/graph` takes the WHOLE document,
 * and `PUT /:name/bodies` saves `bodies.ts` only after a child process has
 * typechecked and loaded it against a throwaway copy.
 *
 * PHASE 3 (docs/plans/2026-09-28-visual-automation-builder-phase3-spec.md, A.3) adds
 * what the canvas needs to build an automation without opening a file:
 *
 *   GET  /node-catalog            the node palette as data (a generated JSON file)
 *   GET  /templates               the shipped templates a new automation may start from
 *   POST /                        create, blank or from a template
 *   GET|PUT /:name/arming         the TASKS/ files that arm it
 *   GET  /:name/plan              what it will do, and its hash
 *   POST /:name/approve           write that hash into an arming task
 *   POST /:name/draft             agent co-builder: description -> DRAFT graph (never written)
 *   GET  /:name/files, /file      authored text files (rules/, templates/, data/)
 *   PUT  /:name/file
 *   GET  /:name/runs/:id/files    every file in a run's folder (work/, run.json, ...)
 *   GET  /:name/runs/:id/file     one of those files, raw and sandboxed, ?path=work/x.html
 *   GET  /:name/runs/:id/work/*   the same for work/, by URL path so relative links resolve
 *
 * No route here widens exposure: they are mounted where the rest of this router is,
 * behind whatever the server already puts in front of `/api`.
 */
import path from 'path';
import { Router } from 'express';

import { AutomationError, AutomationService } from '../../lib/automation-service.js';
import { withErrorHandler, handleServiceError } from '../../lib/route-helpers.js';
import { setupSnapshotSSE } from '../../lib/snapshot-sse.js';
import { descriptorOptions } from '../../lib/stream-hub.js';
import { runStreamDescriptor } from '../../lib/automation-run-stream.js';
// From CORE, not from `supervisor/automation-module.js`, which statically
// imports TypeScript: a route is loaded at boot, and putting the automation
// subtree there is the `ERR_UNKNOWN_FILE_EXTENSION ".ts"` regression
// `workflow-service.js#loadGraphRunner` exists to undo. The paths moved to core
// precisely so this import is free.
import { resolveAutomationForms, resolveAutomationRunsDir } from '../../../../core/automation-paths.js';

/**
 * @param {string} dataRoot
 * @param {string} codeRoot
 */
export default function automationsRouter(dataRoot, codeRoot, { hub, scheduler, draftScript } = {}) {
  const router = Router();
  const svc = new AutomationService(dataRoot, codeRoot, {
    // A new or edited arming task must reach the scheduler now; the trigger daemon
    // already reloads on any change under TASKS/ (index.js's task watcher).
    onTaskWritten: (task) => { if (scheduler) scheduler.reloadTask(task); },
    // Test seam only (see AutomationService): production passes nothing.
    ...(draftScript ? { draftScript } : {}),
  });

  const listDescriptor = {
    name: 'automations',
    compute: () => svc.list(),
    watch: () => [svc.dir()],
    debounceMs: 250,
  };

  const graphDescriptor = {
    name: 'automation-graph',
    // `compute` always takes the topic parameter; here it is the automation's
    // name. A missing name is a topic nobody could have subscribed to on
    // purpose, so it fails rather than answering about some default.
    compute: (name) => svc.graph(String(name ?? '')),
    /**
     * WATCH THE AUTOMATION'S OWN FILE, not the whole directory.
     *
     * A module is one file; a split automation is a directory, and watching the
     * directory is what makes an edit to `bodies.ts` refresh the page too --
     * which is right, because the canvas shows which nodes have bodies.
     *
     * A name that resolves to nothing watches the AUTOMATIONS directory instead,
     * so an automation created after the subscription still arrives. Returning
     * nothing would leave the client subscribed to a stream that could never fire.
     */
    watch: (name) => {
      try {
        const forms = resolveAutomationForms(dataRoot, String(name ?? ''));
        if (forms.hasSplit) return [forms.splitDir];
        if (forms.hasModule) return [forms.modulePath];
      } catch { /* an unusable name falls through to the directory */ }
      return [svc.dir()];
    },
    // A run writes its record into `runs/` on every node; those are not the graph,
    // and recomputing + pushing it to every open canvas per node settle would
    // repaint the canvas mid-run (measured, test/automation-run-stream.test.js).
    // `automation-run:<name>` is the topic that carries them.
    ignored: (name) => {
      let runsDir;
      try { runsDir = resolveAutomationRunsDir(dataRoot, String(name ?? '')); } catch { return undefined; }
      return (p) => {
        const rel = path.relative(runsDir, p);
        return !rel.startsWith('..') && !path.isAbsolute(rel);
      };
    },
    debounceMs: 250,
  };

  if (hub) {
    hub.register(listDescriptor);
    hub.register(graphDescriptor);
    hub.register(runStreamDescriptor(svc, dataRoot));
  }

  const handle = (action, fn) => withErrorHandler(action, async (req, res) => {
    try {
      await fn(req, res);
    } catch (err) {
      // A 409 from a conditional write carries the graph's current state, so the
      // canvas can offer "discard mine, reload" without a second round trip.
      // Same arrangement as `files.js#handleFileError`.
      if (err instanceof AutomationError && err.current) {
        return res.status(err.status).json({ error: err.message, current: err.current });
      }
      // A refused `bodies.ts` save carries WHAT the check found, line by line, so
      // the editor can list them and jump to each.
      if (err instanceof AutomationError && err.problems) {
        return res.status(err.status).json({ error: err.message, problems: err.problems });
      }
      return handleServiceError(res, err);
    }
  });

  // --- static paths first (before /:name) ---

  router.get('/stream', withErrorHandler('stream automations', (req, res) => {
    setupSnapshotSSE(req, res, descriptorOptions(listDescriptor, undefined));
  }));

  // The node palette. A generated file, served as is (see `gen-node-catalog.js`).
  router.get('/node-catalog', handle('read the node catalog', (req, res) => {
    res.json(svc.nodeCatalog());
  }));

  /** The templates `POST /` may copy from: `{templates: [{name, label, form}]}`. */
  router.get('/templates', handle('list automation templates', async (req, res) => {
    res.json(await svc.templates());
  }));

  /**
   * Create an automation: `{name, label, from?}` -> 201 `{name}`. Blank (one trigger
   * node, `uses: []`) or a copy of template `from`. 409 the name exists in either
   * form, 422 a bad name or unknown template.
   */
  router.post('/', handle('create an automation', async (req, res) => {
    res.status(201).json(await svc.create(req.body));
  }));

  // AWAITED. `list()` is async because reading a split automation's label needs
  // the TypeScript parser, which is imported on demand. Without the await this
  // answered `{}` -- a JSON-serialised Promise -- which is a 200 that looks like
  // an empty data root. Found by the first live probe, not by a unit test.
  router.get('/', handle('list automations', async (req, res) => {
    res.json(await svc.list());
  }));

  // --- per-automation ---

  router.get('/:name/graph', handle('get an automation graph', async (req, res) => {
    res.json(await svc.graph(req.params.name));
  }));

  /**
   * Write one automation's `graph.json`.
   *
   * The body is the on-disk document MINUS `$schema` and `id`, plus
   * `expectedMtimeMs` -- the number the client read the graph with. `id` comes
   * from the URL, so there is only one place for it to be wrong.
   *
   * Every refusal is the SERVICE's, at the status it chose: 400 for a malformed
   * request, 404 for a name that resolves to nothing, 409 for a module, a
   * name-in-both-forms, a stale token or a changed `uses`, 422 for a graph that
   * would not parse or would strand a node, 503 when the TypeScript loader is
   * unavailable.
   */
  router.put('/:name/graph', handle('write an automation graph', async (req, res) => {
    res.json(await svc.writeGraph(req.params.name, req.body));
  }));

  /**
   * Recorded runs, live and preview, newest first -- and one run's record plus
   * what each node emitted. These feed the node view's input and output panes.
   * 400 for a malformed run id, 404 for one that is not a run of THIS automation.
   */
  /**
   * Save canvas node positions to `layout.json` (never `graph.json`). Body
   * `{positions: {<nodeId>: {x, y}}}`; answers the graph document, with them.
   */
  router.put('/:name/layout', handle('write an automation layout', async (req, res) => {
    res.json(await svc.writeLayout(req.params.name, req.body));
  }));

  /**
   * Start a background PREVIEW -- the node view's "Run up to here". Body:
   * `{until?, account?, payloadRunId?, llm?, agents?, pins?}` (`pins: false` ignores stored pins). Reads are real and every write is
   * captured; `llm: true` spends money, and so does `agents: true`, which RUNS agent
   * steps for real (a `full`-access one can change real files). 202 `{runId}`; 409 one already running;
   * 422 an unknown target or a run with no recorded event to reuse.
   */
  router.post('/:name/preview', handle('start an automation preview', async (req, res) => {
    const body = req.body ?? {};
    res.status(202).json(await svc.startPreview(req.params.name, {
      ...(typeof body.until === 'string' ? { until: body.until } : {}),
      ...(body.account !== undefined ? { account: body.account } : {}),
      ...(typeof body.payloadRunId === 'string' ? { payloadRunId: body.payloadRunId } : {}),
      llm: body.llm === true,
      agents: body.agents === true,
      // Stored pins apply unless the caller says otherwise.
      pins: body.pins !== false,
    }));
  }));

  /**
   * PINNED node outputs, used by PREVIEWS only (never saved in graph.json, never seen by a
   * live run). GET -> `{pins: {<nodeId>: {value, source, pinnedAt}}}`. PUT `/pins/:nodeId`
   * with exactly one of `{value}` (any JSON) or `{runId}` (that recorded run's output for
   * the node) -> the stored entry; 422 unknown node / branch-loop-subgraph / node not ok in
   * that run / output cut when recorded. DELETE `/pins/:nodeId` -> 200, 404 when not pinned.
   */
  router.get('/:name/pins', handle('read automation pins', async (req, res) => {
    res.json(await svc.pins(req.params.name));
  }));
  router.put('/:name/pins/:nodeId', handle('pin an automation node', async (req, res) => {
    res.json(await svc.setPin(req.params.name, req.params.nodeId, req.body ?? {}));
  }));
  router.delete('/:name/pins/:nodeId', handle('unpin an automation node', async (req, res) => {
    res.json(await svc.removePin(req.params.name, req.params.nodeId));
  }));

  /**
   * The current or last preview started from the dashboard: `{runId, state, exitCode, logTail}`,
   * or JSON `null` (200) when none has been started since the server started. "No job" is a
   * normal state the canvas polls for, so it is an answer and not a 404, which every browser
   * logs as a console error on each poll.
   */
  router.get('/:name/preview-job', handle('read an automation preview job', (req, res) => {
    res.json(svc.previewJob(req.params.name));
  }));

  /**
   * Stop the running preview (kills its process): 200 `{runId, state: 'stopped'}`, 404 when
   * none is running.
   */
  router.delete('/:name/preview-job', handle('stop an automation preview', async (req, res) => {
    res.json(await svc.stopPreview(req.params.name));
  }));

  /**
   * The TASKS/ files that arm this automation, and the current plan hash:
   * `{planHash, tasks: [{task, fields, approved, scanned}]}`. `approved` is whether the
   * task's `Approved Plan` equals the hash; `scanned` whether the scheduler and trigger
   * daemon can see the task (its project is registered and enabled).
   */
  router.get('/:name/arming', handle('read automation arming', async (req, res) => {
    res.json(await svc.arming(req.params.name));
  }));

  /**
   * `{task | slug, fields}`: edit that task's fields, or create
   * `TASKS/Automations/<name>__<slug>.md` (Paused). Never writes `Approved Plan`;
   * 409 a task that names another automation. 201 when created, else 200.
   */
  router.put('/:name/arming', handle('write automation arming', async (req, res) => {
    const out = await svc.putArming(req.params.name, req.body);
    res.status(out.created ? 201 : 200).json(out);
  }));

  /**
   * `{description, model?}` -> `{graph, problems, costUsd, valid}`. The agent co-builder
   * (Phase 6): one model call in a child process, validated like a canvas save, NEVER
   * written -- the client loads `graph` as an unsaved draft. 409 a draft for this
   * automation is already running, 422 an empty description or a module automation,
   * 502 the model could not be reached.
   */
  router.post('/:name/draft', handle('draft an automation', async (req, res) => {
    res.json(await svc.draft(req.params.name, req.body));
  }));

  /**
   * `{runId, nodeId, text, graph?}` -> what `text` resolves to for that node against the
   * run's recorded data: `{ok: true, value, rendered, approximate, cut?, refs, source, runId}`
   * or `{ok: false, error: {kind, message, node?, status?}, refs, source, runId}`, both 200 --
   * an unresolvable template is an answer. 400 malformed body, 404 unknown run or node,
   * 422 a run recorded before outputs were captured. Reads only.
   */
  router.post('/:name/resolve', handle('resolve an automation template', async (req, res) => {
    res.json(await svc.resolve(req.params.name, req.body));
  }));

  /**
   * `{graph?}` (omitted = the saved graph; sent = the unsaved draft) -> `{references:
   * [{from, to, setting, expr, root, upstream, problem}], problems, partial}`. 422 with
   * the same body when a template has a syntax error (`partial: true`). Reads only.
   */
  router.post('/:name/references', handle('read automation references', async (req, res) => {
    const out = await svc.references(req.params.name, req.body);
    res.status(out.partial ? 422 : 200).json(out.partial ? { error: 'a template has a syntax error', ...out } : out);
  }));

  /** `{text, hash, uses}` -- what the automation WILL do (a child process; runs no body). */
  router.get('/:name/plan', handle('plan an automation', async (req, res) => {
    res.json(await svc.plan(req.params.name));
  }));

  /**
   * `{task, hash?}`: write `Approved Plan` into that arming task. `hash` is the one the
   * owner was shown; a plan that changed since is 409. A task that does not name this
   * automation is 409 (404 when it does not exist).
   */
  router.post('/:name/approve', handle('approve an automation plan', async (req, res) => {
    res.json(await svc.approve(req.params.name, req.body));
  }));

  /** Authored text files under `?dir=` (default: the folder), recursive: `{files: [{path, size, mtimeMs}]}`. */
  router.get('/:name/files', handle('list automation files', (req, res) => {
    res.json(svc.files(req.params.name, typeof req.query.dir === 'string' ? req.query.dir : undefined));
  }));

  router.get('/:name/file', handle('read an automation file', (req, res) => {
    res.json(svc.file(req.params.name, req.query.path));
  }));

  /**
   * `{path, content, expectedMtimeMs?, createOnly?}` -> the file as saved (`{path, content, size,
   * mtimeMs, created}`): 201 when it was created, 200 when replaced, 409 carrying
   * `current` when `expectedMtimeMs` no longer matches, 409 when `createOnly` and the file exists. Refuses graph.json,
   * layout.json, *.ts, runs/ and state/.
   */
  router.put('/:name/file', handle('write an automation file', (req, res) => {
    const saved = svc.writeFile(req.params.name, req.body);
    res.status(saved.created ? 201 : 200).json(saved);
  }));

  router.get('/:name/runs', handle('list automation runs', async (req, res) => {
    res.json(await svc.runs(req.params.name));
  }));

  router.get('/:name/runs/:runId', handle('read an automation run', async (req, res) => {
    res.json(await svc.run(req.params.name, req.params.runId));
  }));

  /** Every file in the run's folder, paths relative to it: `{files: [{path, size, mtimeMs}]}`. */
  router.get('/:name/runs/:runId/files', handle('list automation run files', (req, res) => {
    res.json(svc.runFiles(req.params.name, req.params.runId));
  }));

  /**
   * One file of the run, RAW: `?path=work/index.html`, relative to the run folder. Sent
   * with `Content-Security-Policy: sandbox allow-scripts` -- an opaque origin -- because
   * an agent-written page is untrusted and this server also answers the dashboard's API;
   * `.html` is the only type sent as a page, everything else as text or a typed asset,
   * never sniffed. See `automation-files.js`.
   */
  const sendRunFile = (req, res, rel) => {
    const file = svc.runFile(req.params.name, req.params.runId, rel);
    res.set({
      'Content-Type': file.contentType,
      'Content-Security-Policy': 'sandbox allow-scripts',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
    });
    res.sendFile(file.abs, { dotfiles: 'deny' });
  };
  router.get('/:name/runs/:runId/file', handle('read an automation run file', (req, res) => {
    sendRunFile(req, res, req.query.path);
  }));

  /**
   * The same, for `work/`, addressed by URL path: a page opened here resolves its
   * relative links (a game's script and images) against the same folder, which a
   * `?path=` URL cannot do.
   */
  router.get('/:name/runs/:runId/work/*', handle('read an automation run work file', (req, res) => {
    sendRunFile(req, res, `work/${req.params[0]}`);
  }));

  /**
   * The author's own file, as text.
   *
   * Deliberately NOT imported: this is what opens in Monaco so a body can be
   * read beside the node that runs it. The canvas shows a node with a body as an
   * opaque box -- that is the two-tier model, and this route is how the second
   * tier is reachable at all rather than only in a text editor.
   *
   * `outline` is the file PARSED (never executed) into each body's id and line
   * span, by `automation-bodies.js`. It is what the canvas's body chip and the
   * node view's source pane read; a shape it cannot read statically comes back
   * as `outline.problem` rather than a guess.
   */
  router.get('/:name/bodies', handle('read an automation bodies file', (req, res) => {
    res.json(svc.bodies(req.params.name));
  }));

  /**
   * Save `bodies.ts` from the node view. `{content, expectedMtimeMs}`. Written
   * ONLY after a child process typechecks it and loads it against a throwaway
   * copy (`AutomationService#writeBodies`); a 422 carries `problems`, a 409 on a
   * stale mtime carries `current`. Answers the same shape GET does.
   */
  router.put('/:name/bodies', handle('write an automation bodies file', async (req, res) => {
    res.json(await svc.writeBodies(req.params.name, req.body));
  }));

  return router;
}

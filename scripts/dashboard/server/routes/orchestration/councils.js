/**
 * councils.js -- REST + SSE for the (rebuilt) council feature. Mounted at
 * /api/councils. Small surface: CRUD, lifecycle (start/stop/inject), live event
 * stream, templates, suggest-panel, save-as-template. No WebSocket, no fork.
 */
import { Router } from 'express';
import path from 'path';
import fs from 'fs';
import { CouncilService } from '../../lib/council-service.js';
import { createCouncilScheduler } from '../../lib/council/council-scheduler.js';
import { CouncilError } from '../../lib/council/council-errors.js';
import { withErrorHandler, handleServiceError } from '../../lib/route-helpers.js';
import { setupSnapshotSSE } from '../../lib/snapshot-sse.js';
import { descriptorOptions } from '../../lib/stream-hub.js';

/**
 * What the `councils` topic's COUNCILS/ watcher skips (2026-10-07): the run log
 * and the event stream, which a running council appends to constantly and the
 * list does not read. council.json and messages.jsonl (the message count) stay
 * watched. chokidar 4 takes regexes, not globs.
 */
export const COUNCILS_WATCH_IGNORED = [
  /[/\\]council\.log$/,
  /[/\\]council-events\.jsonl$/,
];

export default function councilsRouter(projectRoot, { hub } = {}) {
  const router = Router();
  const svc = new CouncilService(projectRoot);
  const scheduler = createCouncilScheduler(svc);
  scheduler.refresh();
  const councilsRoot = path.join(projectRoot, 'COUNCILS');

  // ONE definition of the council-list snapshot stream, feeding both the
  // single-topic route below and the multiplexed GET /api/stream.
  const councilsStreamDescriptor = {
    name: 'councils',
    compute: () => svc.listAsync(),
    watch: () => {
      fs.mkdirSync(councilsRoot, { recursive: true });
      return [councilsRoot];
    },
    ignored: COUNCILS_WATCH_IGNORED,
  };
  if (hub) hub.register(councilsStreamDescriptor);

  // Run a handler, translating ServiceError -> proper HTTP status.
  const handle = (action, fn) => withErrorHandler(action, async (req, res) => {
    try { await fn(req, res); } catch (err) { return handleServiceError(res, err); }
  });

  // --- static paths first (before /:id) ---

  // SSE snapshot of the council list (drives the list view).
  router.get('/stream', withErrorHandler('stream councils', (req, res) => {
    setupSnapshotSSE(req, res, descriptorOptions(councilsStreamDescriptor, undefined));
  }));

  router.get('/templates', handle('list council templates', (req, res) => {
    res.json(svc.templates());
  }));

  router.post('/suggest-panel', handle('suggest a council panel', async (req, res) => {
    const panel = await svc.suggestPanel((req.body || {}).question);
    res.json({ panel });
  }));

  router.post('/from-config', handle('create a council from config', (req, res) => {
    const created = svc.createFromConfig(req.body || {});
    scheduler.refresh();
    res.status(201).json(created);
  }));

  router.get('/', handle('list councils', async (req, res) => {
    res.json(await svc.listAsync());
  }));

  router.post('/', handle('create a council', (req, res) => {
    const created = svc.create(req.body || {});
    scheduler.refresh();
    res.status(201).json(created);
  }));

  // --- per-council ---

  router.get('/:id', handle('get a council', (req, res) => {
    res.json(svc.get(req.params.id));
  }));

  router.put('/:id', handle('update a council', (req, res) => {
    const updated = svc.update(req.params.id, req.body || {});
    scheduler.refresh();
    res.json(updated);
  }));

  router.delete('/:id', handle('delete a council', (req, res) => {
    const result = svc.delete(req.params.id);
    scheduler.refresh();
    res.json(result);
  }));

  router.post('/:id/start', handle('start a council', (req, res) => {
    res.json(svc.start(req.params.id));
  }));

  router.post('/:id/stop', handle('stop a council', (req, res) => {
    res.json(svc.stop(req.params.id));
  }));

  router.post('/:id/continue', handle('continue a council', (req, res) => {
    const { message, rounds } = req.body || {};
    res.json(svc.continueRun(req.params.id, { message, rounds }));
  }));

  router.post('/:id/inject', handle('inject into a council', (req, res) => {
    const { content, sender } = req.body || {};
    res.json(svc.inject(req.params.id, content, sender));
  }));

  router.post('/:id/save-as-template', handle('save a council as template', (req, res) => {
    res.status(201).json(svc.saveAsTemplate(req.params.id, (req.body || {}).name));
  }));

  router.post('/:id/verdict/export', handle('export council verdict', (req, res) => {
    res.json(svc.exportVerdict(req.params.id));
  }));

  router.post('/:id/schedule', handle('schedule council', (req, res) => {
    const schedule = (req.body || {}).schedule;
    if (!schedule || typeof schedule !== 'string') throw new CouncilError('schedule (string) is required', 400);
    const updated = svc.update(req.params.id, { schedule });
    scheduler.refresh();
    res.json(updated);
  }));

  router.delete('/:id/schedule', handle('unschedule council', (req, res) => {
    const updated = svc.update(req.params.id, { schedule: null });
    scheduler.refresh();
    res.json(updated);
  }));

  // Live event stream for one running council (SSE). Replays the finalized
  // transcript on connect, then forwards live events.
  router.get('/:id/stream-events', (req, res) => {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write('\n');
    const ping = setInterval(() => res.write(': ping\n\n'), 25000);
    let unsub = () => {};
    try {
      unsub = svc.subscribe(req.params.id, (evt) => {
        res.write(`data: ${JSON.stringify(evt)}\n\n`);
        // The service emits stream_end when the run finishes -- close the SSE
        // connection server-side so the ping timer + socket don't leak.
        if (evt.type === 'stream_end') { clearInterval(ping); unsub(); res.end(); }
      });
    } catch (err) {
      clearInterval(ping);
      res.write(`data: ${JSON.stringify({ type: 'error', data: { error: err.message } })}\n\n`);
      res.end();
      return;
    }
    req.on('close', () => { clearInterval(ping); unsub(); });
  });

  return router;
}

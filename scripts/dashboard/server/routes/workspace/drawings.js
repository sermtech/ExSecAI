import { Router } from 'express';
import { withErrorHandler } from '../../lib/route-helpers.js';
import { listDrawings, readDrawing, writeDrawing, deleteDrawing } from '../../lib/drawings-store.js';

/**
 * Workspace Drawings REST API: list / read / write / delete Excalidraw scenes
 * stored under <ws>/.exsecai/drawings/<name>.excalidraw. These are first-class,
 * independent artifacts (a sibling of the Lessons document model). The in-app
 * Excalidraw editor and any agent (via the excalidraw skill CLI) both read/write
 * them; a lesson 'drawing' block references one by name. Names are validated to a
 * safe basename by the store (no path traversal).
 */
export default function workspaceDrawingsRouter(wsManager) {
  const router = Router({ mergeParams: true });

  function requireWorkspace(req, res) {
    const ws = wsManager.get(req.params.id);
    if (!ws) { res.status(404).json({ error: 'Workspace not found' }); return null; }
    return ws;
  }
  // Map an expected store error to a status (bad name -> 400, bad scene -> 422,
  // missing -> 404). A corrupt on-disk file is unexpected -> rethrow -> 500.
  function storeError(res, e) {
    if (/^Invalid drawing name/.test(e.message)) return res.status(400).json({ error: e.message });
    if (/^scene\b|elements|exceeds/.test(e.message)) return res.status(422).json({ error: e.message });
    if (/not found/i.test(e.message)) return res.status(404).json({ error: e.message });
    throw e;
  }

  router.get('/', withErrorHandler('list drawings', async (req, res) => {
    const ws = requireWorkspace(req, res); if (!ws) return;
    res.json({ drawings: await listDrawings(ws.directory) });
  }));

  router.get('/:name', withErrorHandler('read drawing', (req, res) => {
    const ws = requireWorkspace(req, res); if (!ws) return;
    try {
      const scene = readDrawing(ws.directory, req.params.name);
      if (scene === null) return res.status(404).json({ error: 'Drawing not found' });
      res.json({ name: req.params.name, scene });
    } catch (e) { return storeError(res, e); }
  }));

  router.put('/:name', withErrorHandler('write drawing', (req, res) => {
    const ws = requireWorkspace(req, res); if (!ws) return;
    const { scene, overwrite } = req.body || {};
    try {
      res.json(writeDrawing(ws.directory, req.params.name, scene, { overwrite: !!overwrite }));
    } catch (e) { return storeError(res, e); }
  }));

  router.delete('/:name', withErrorHandler('delete drawing', (req, res) => {
    const ws = requireWorkspace(req, res); if (!ws) return;
    try {
      res.json(deleteDrawing(ws.directory, req.params.name));
    } catch (e) { return storeError(res, e); }
  }));

  return router;
}

import { Router } from 'express';
import { withErrorHandler, notFound } from '../../lib/route-helpers.js';
import {
  listSessions, loadSession, deleteSession,
  updateSessionLabel, deleteRun,
  updateChunk, deleteChunk, updateCard, deleteCard,
} from '../../lib/live-assist-session.js';
import { isSTTAvailable } from '../../lib/stt-service.js';

/**
 * REST API for Live Assist session history and management.
 * @param {string} projectRoot
 */
export default function liveAssistRouter(projectRoot) {
  const router = Router();

  // GET /api/live-assist/sessions -- list all saved sessions (metadata only)
  router.get('/sessions', withErrorHandler('list live-assist sessions', (req, res) => {
    const sessions = listSessions(projectRoot);
    res.json({ sessions });
  }));

  // GET /api/live-assist/sessions/:id -- full session data for replay
  router.get('/sessions/:id', withErrorHandler('get live-assist session', (req, res) => {
    const session = loadSession(projectRoot, req.params.id);
    if (!session) return notFound(res, 'Session');
    res.json(session);
  }));

  // DELETE /api/live-assist/sessions/:id -- delete a session
  router.delete('/sessions/:id', withErrorHandler('delete live-assist session', (req, res) => {
    const deleted = deleteSession(projectRoot, req.params.id);
    if (!deleted) return notFound(res, 'Session');
    res.json({ ok: true });
  }));

  // PATCH /api/live-assist/sessions/:id/label -- update session label
  router.patch('/sessions/:id/label', withErrorHandler('update session label', (req, res) => {
    const { label } = req.body;
    if (!label || typeof label !== 'string') {
      return res.status(400).json({ error: 'Label is required' });
    }
    const updated = updateSessionLabel(projectRoot, req.params.id, label.trim().slice(0, 100));
    if (!updated) return notFound(res, 'Session');
    res.json({ ok: true });
  }));

  // DELETE /api/live-assist/sessions/:sessionId/runs/:runId -- delete a specific run
  router.delete('/sessions/:sessionId/runs/:runId', withErrorHandler('delete run', (req, res) => {
    const updated = deleteRun(projectRoot, req.params.sessionId, req.params.runId);
    if (!updated) return notFound(res, 'Session or Run');
    res.json({ ok: true });
  }));

  // PATCH /api/live-assist/sessions/:sessionId/runs/:runId/chunks/:chunkId -- update chunk text
  router.patch('/sessions/:sessionId/runs/:runId/chunks/:chunkId', withErrorHandler('update chunk', (req, res) => {
    const { text } = req.body;
    if (!text || typeof text !== 'string') {
      return res.status(400).json({ error: 'Text is required' });
    }
    const updated = updateChunk(projectRoot, req.params.sessionId, req.params.runId, req.params.chunkId, text);
    if (!updated) return notFound(res, 'Session, Run, or Chunk');
    res.json({ ok: true });
  }));

  // DELETE /api/live-assist/sessions/:sessionId/runs/:runId/chunks/:chunkId -- delete chunk
  router.delete('/sessions/:sessionId/runs/:runId/chunks/:chunkId', withErrorHandler('delete chunk', (req, res) => {
    const updated = deleteChunk(projectRoot, req.params.sessionId, req.params.runId, req.params.chunkId);
    if (!updated) return notFound(res, 'Session, Run, or Chunk');
    res.json({ ok: true });
  }));

  // PATCH /api/live-assist/sessions/:sessionId/runs/:runId/cards/:cardId -- update card
  router.patch('/sessions/:sessionId/runs/:runId/cards/:cardId', withErrorHandler('update card', (req, res) => {
    const { title, summary, fullContent } = req.body;
    if (!title && !summary && !fullContent) {
      return res.status(400).json({ error: 'At least one of title, summary, or fullContent is required' });
    }
    const updated = updateCard(projectRoot, req.params.sessionId, req.params.runId, req.params.cardId, { title, summary, fullContent });
    if (!updated) return notFound(res, 'Session, Run, or Card');
    res.json({ ok: true });
  }));

  // DELETE /api/live-assist/sessions/:sessionId/runs/:runId/cards/:cardId -- delete card
  router.delete('/sessions/:sessionId/runs/:runId/cards/:cardId', withErrorHandler('delete card', (req, res) => {
    const updated = deleteCard(projectRoot, req.params.sessionId, req.params.runId, req.params.cardId);
    if (!updated) return notFound(res, 'Session, Run, or Card');
    res.json({ ok: true });
  }));

  // GET /api/live-assist/stt-status -- check if server-side STT is available
  router.get('/stt-status', withErrorHandler('check STT availability', async (req, res) => {
    const available = await isSTTAvailable();
    res.json({ available });
  }));

  return router;
}

import { Router } from 'express';
import { withErrorHandler } from '../../lib/route-helpers.js';
import { validateBlock, blockContextTable } from '../../lib/lesson-blocks.js';
import { createRuntimeHost } from '../../lib/sandbox-runtime.js';
import {
  createCourse, readCourse, listCourses, updateCourse, deleteCourse, renameCourse,
  addModule,
  createLesson, readLesson, listLessonsForCourse, updateLesson, deleteLesson, setLessonProgress,
  addBlock, updateBlock, moveBlock, removeBlock,
  restoreLesson,
} from '../../lib/lesson-store.js';

/**
 * Workspace Lessons REST API: courses, modules, lessons, blocks, and lesson
 * progression. The new lesson document model (Course > modules > lessons >
 * blocks[]) that replaces the retired Learn courses/boards/cards.
 * blockGenerator (injected) powers the /generate route. resolveAgent (injected)
 * returns the workspace's current agent backend + model (the Agent-tab
 * selection) so generation always follows the workspace agent, never a
 * per-lesson choice. The sandboxed runtime bridge lands in a later phase.
 */
export default function workspaceLessonRouter(wsManager, { blockGenerator, resolveAgent } = {}) {
  const router = Router({ mergeParams: true });

  function requireWorkspace(req, res) {
    const ws = wsManager.get(req.params.id);
    if (!ws) { res.status(404).json({ error: 'Workspace not found' }); return null; }
    return ws;
  }
  function requireCourse(ws, req, res) {
    const course = readCourse(ws.directory, req.params.courseId);
    if (!course) { res.status(404).json({ error: 'Course not found' }); return null; }
    return course;
  }
  function requireLesson(ws, req, res) {
    const lesson = readLesson(ws.directory, req.params.lessonId);
    if (!lesson) { res.status(404).json({ error: 'Lesson not found' }); return null; }
    return lesson;
  }
  // Map an expected store error to a status code (not-found -> 404, invalid -> 422/400).
  function storeError(res, e) {
    if (/^invalid block/.test(e.message)) return res.status(422).json({ error: 'invalid block', reason: e.message });
    if (/^invalid status/.test(e.message)) return res.status(400).json({ error: e.message });
    if (/locked/.test(e.message)) return res.status(409).json({ error: e.message });
    if (/not found|not in course/i.test(e.message)) return res.status(404).json({ error: e.message });
    throw e;
  }

  // --- Courses -----------------------------------------------------------

  router.get('/courses', withErrorHandler('list courses', async (req, res) => {
    const ws = requireWorkspace(req, res); if (!ws) return;
    res.json({ courses: await listCourses(ws.directory) });
  }));

  router.post('/courses', withErrorHandler('create course', (req, res) => {
    const ws = requireWorkspace(req, res); if (!ws) return;
    const { title, description } = req.body || {};
    if (!title || !title.trim()) return res.status(400).json({ error: 'title is required' });
    res.status(201).json(createCourse(ws.directory, { title, description }));
  }));

  router.get('/courses/:courseId', withErrorHandler('get course', (req, res) => {
    const ws = requireWorkspace(req, res); if (!ws) return;
    const course = requireCourse(ws, req, res); if (!course) return;
    res.json(course);
  }));

  // Per-lesson summaries (id/title/status/eyebrow) for the course rail.
  router.get('/courses/:courseId/lessons', withErrorHandler('list course lessons', async (req, res) => {
    const ws = requireWorkspace(req, res); if (!ws) return;
    if (!requireCourse(ws, req, res)) return;
    res.json({ lessons: await listLessonsForCourse(ws.directory, req.params.courseId) });
  }));

  router.patch('/courses/:courseId', withErrorHandler('update course', (req, res) => {
    const ws = requireWorkspace(req, res); if (!ws) return;
    if (!requireCourse(ws, req, res)) return;
    const { title, description } = req.body || {};
    if (title !== undefined && (!title || !title.trim())) return res.status(400).json({ error: 'title is required' });
    if (title !== undefined) return res.json(renameCourse(ws.directory, req.params.courseId, title));
    res.json(updateCourse(ws.directory, req.params.courseId, { description }));
  }));

  router.delete('/courses/:courseId', withErrorHandler('delete course', (req, res) => {
    const ws = requireWorkspace(req, res); if (!ws) return;
    if (!requireCourse(ws, req, res)) return;
    res.json(deleteCourse(ws.directory, req.params.courseId));
  }));

  // --- Modules -----------------------------------------------------------

  router.post('/courses/:courseId/modules', withErrorHandler('add module', (req, res) => {
    const ws = requireWorkspace(req, res); if (!ws) return;
    if (!requireCourse(ws, req, res)) return;
    const { title } = req.body || {};
    if (!title || !title.trim()) return res.status(400).json({ error: 'title is required' });
    res.status(201).json(addModule(ws.directory, req.params.courseId, { title }));
  }));

  router.post('/courses/:courseId/modules/:moduleId/lessons', withErrorHandler('create lesson', (req, res) => {
    const ws = requireWorkspace(req, res); if (!ws) return;
    if (!requireCourse(ws, req, res)) return;
    const { title, eyebrow, meta } = req.body || {};
    if (!title || !title.trim()) return res.status(400).json({ error: 'title is required' });
    try {
      res.status(201).json(createLesson(ws.directory, req.params.courseId, req.params.moduleId, { title, eyebrow, meta }));
    } catch (e) { storeError(res, e); }
  }));

  // --- Lessons -----------------------------------------------------------

  router.get('/lessons/:lessonId', withErrorHandler('get lesson', (req, res) => {
    const ws = requireWorkspace(req, res); if (!ws) return;
    const lesson = requireLesson(ws, req, res); if (!lesson) return;
    res.json(lesson);
  }));

  router.patch('/lessons/:lessonId', withErrorHandler('update lesson', (req, res) => {
    const ws = requireWorkspace(req, res); if (!ws) return;
    if (!requireLesson(ws, req, res)) return;
    const { title, eyebrow, meta } = req.body || {};
    if (title !== undefined && (!title || !title.trim())) return res.status(400).json({ error: 'title is required' });
    const patch = {};
    if (title !== undefined) patch.title = title.trim();
    if (eyebrow !== undefined) patch.eyebrow = eyebrow;
    if (meta !== undefined) patch.meta = meta;
    res.json(updateLesson(ws.directory, req.params.lessonId, patch));
  }));

  // Corrupt-safe restore: rewrite a full known-good snapshot the client held
  // from before an agent edit. Does NOT require the lesson to exist, since the
  // on-disk file may be missing or corrupt (never read here).
  router.put('/lessons/:lessonId/restore', withErrorHandler('restore lesson', (req, res) => {
    const ws = requireWorkspace(req, res); if (!ws) return;
    const { lesson } = req.body || {};
    try {
      res.json(restoreLesson(ws.directory, req.params.lessonId, lesson));
    } catch (e) {
      if (/^invalid block/.test(e.message)) return res.status(422).json({ error: 'invalid block', reason: e.message });
      if (/mismatch|schemaVersion|lesson body/.test(e.message)) return res.status(400).json({ error: e.message });
      throw e;
    }
  }));

  router.delete('/courses/:courseId/lessons/:lessonId', withErrorHandler('delete lesson', (req, res) => {
    const ws = requireWorkspace(req, res); if (!ws) return;
    if (!requireCourse(ws, req, res)) return;
    try {
      res.json(deleteLesson(ws.directory, req.params.courseId, req.params.lessonId));
    } catch (e) { storeError(res, e); }
  }));

  router.post('/courses/:courseId/lessons/:lessonId/progress', withErrorHandler('set progress', (req, res) => {
    const ws = requireWorkspace(req, res); if (!ws) return;
    if (!requireCourse(ws, req, res)) return;
    const { status } = req.body || {};
    try {
      res.json(setLessonProgress(ws.directory, req.params.courseId, req.params.lessonId, status));
    } catch (e) { storeError(res, e); }
  }));

  // --- Blocks ------------------------------------------------------------

  router.post('/lessons/:lessonId/blocks', withErrorHandler('add block', (req, res) => {
    const ws = requireWorkspace(req, res); if (!ws) return;
    const { block, index } = req.body || {};
    const v = validateBlock(block);
    if (!v.ok) return res.status(422).json({ error: 'invalid block', reason: v.reason });
    if (!requireLesson(ws, req, res)) return;
    res.status(201).json(addBlock(ws.directory, req.params.lessonId, block, index ?? null));
  }));

  router.patch('/lessons/:lessonId/blocks/:blockId', withErrorHandler('update block', (req, res) => {
    const ws = requireWorkspace(req, res); if (!ws) return;
    if (!requireLesson(ws, req, res)) return;
    const { patch, index } = req.body || {};
    try {
      let result;
      if (index !== undefined) result = moveBlock(ws.directory, req.params.lessonId, req.params.blockId, index);
      if (patch !== undefined) result = updateBlock(ws.directory, req.params.lessonId, req.params.blockId, patch);
      res.json(result);
    } catch (e) { storeError(res, e); }
  }));

  router.delete('/lessons/:lessonId/blocks/:blockId', withErrorHandler('remove block', (req, res) => {
    const ws = requireWorkspace(req, res); if (!ws) return;
    if (!requireLesson(ws, req, res)) return;
    removeBlock(ws.directory, req.params.lessonId, req.params.blockId);
    res.json({ ok: true });
  }));

  // --- Generate ----------------------------------------------------------

  router.post('/lessons/:lessonId/generate', withErrorHandler('generate blocks', async (req, res) => {
    // Pre-flight JSON-error guards run BEFORE any streaming starts.
    const ws = requireWorkspace(req, res); if (!ws) return;
    if (!blockGenerator) return res.status(501).json({ error: 'block generation unavailable' });
    const lesson = requireLesson(ws, req, res); if (!lesson) return;
    const { prompt } = req.body || {};
    if (!prompt || !prompt.trim()) return res.status(400).json({ error: 'prompt is required' });

    // Per-block streaming (SUPERSEDES all-or-nothing): each valid block is
    // persisted and streamed as soon as it is generated, so the lesson fills
    // live instead of waiting for the whole batch.
    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    // Once headers are flushed nothing may re-enter withErrorHandler (it would
    // try a second response on an already-committed socket). `send` swallows
    // write failures and a client disconnect flips `closed` so we stop early.
    // Use res 'close' (not req 'close', which fires once Express finishes
    // reading the request body -- long before we finish streaming).
    let closed = false;
    res.on('close', () => { closed = true; });
    const send = (event, data) => {
      if (closed || res.writableEnded) return;
      try { res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); }
      catch { closed = true; }
    };

    const rejected = [];
    let added = 0;
    try {
      // Backend + model come from the WORKSPACE agent (the Agent-tab Pi|Claude
      // toggle), never from the request -- generation matches the workspace
      // agent. resolveAgent reads the live/persisted selection; without it,
      // fall back to the workspace config default.
      const resolved = resolveAgent
        ? resolveAgent(ws)
        : { agent: ws.agent || null, model: ws.model || null };
      const result = blockGenerator({
        workspaceDir: ws.directory, lesson, prompt,
        contextTable: blockContextTable(lesson),
        model: resolved.model || null,
        agent: resolved.agent || null,
      });
      const iterable = result && typeof result[Symbol.asyncIterator] === 'function' ? result : await result;
      for await (const b of iterable) {
        if (closed) break;
        const v = validateBlock(b);
        if (!v.ok) { rejected.push({ block: b, reason: v.reason }); continue; }
        const persisted = addBlock(ws.directory, req.params.lessonId, b, null);
        added += 1;
        send('block', persisted);
      }
      send('done', { added, rejected });
    } catch (err) {
      send('error', { error: String(err.message || err) });
    } finally {
      if (!res.writableEnded) { try { res.end(); } catch { /* socket already gone */ } }
    }
  }));

  // --- Sandboxed block runtime bridge ------------------------------------
  // A widget/embed block's iframe calls back through here (window.exsecai).
  // SECURITY-CRITICAL: trust is server-authoritative -- untrusted blocks get
  // zero host access (createRuntimeHost denies them); trusted blocks read the
  // workspace and persist their state via updateBlock. Mirrors the Space runtime.
  router.post('/lessons/:lessonId/blocks/:blockId/runtime', withErrorHandler('lesson block runtime', async (req, res) => {
    const ws = requireWorkspace(req, res); if (!ws) return;
    const lesson = requireLesson(ws, req, res); if (!lesson) return;
    const block = lesson.blocks.find((b) => b.id === req.params.blockId);
    if (!block) return res.status(404).json({ error: 'Block not found' });
    const { request } = req.body || {};
    const host = createRuntimeHost({
      workspaceDir: ws.directory,
      memoryQuery: null,
      readState: (b) => b.state,
      writeState: (b, state) => updateBlock(ws.directory, req.params.lessonId, b.id, { state }),
    });
    res.json(await host.handle(request, { trust: block.trust, widget: block }));
  }));

  return router;
}

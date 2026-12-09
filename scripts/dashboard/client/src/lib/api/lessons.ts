import { fetchJSON, JSON_HEADERS, idUrl } from './base';
import { parseSseEvents } from '../../hooks/sseParse';
import type { LessonCourse, Lesson, Block, BlockPatch, LessonStatus, LessonModule, LessonSummary, RuntimeRequest, RuntimeResponse } from '../types/lesson';

const lessonsUrl = (wsId: string, suffix = '') => idUrl('workspaces', wsId, `/lessons${suffix}`);
const body = (data: unknown, method = 'POST') => ({ method, headers: JSON_HEADERS, body: JSON.stringify(data) });

// --- Courses -------------------------------------------------------------

export const listCourses = (wsId: string) =>
  fetchJSON<{ courses: LessonCourse[] }>(lessonsUrl(wsId, '/courses'));

export const createCourse = (wsId: string, data: { title: string; description?: string }) =>
  fetchJSON<LessonCourse>(lessonsUrl(wsId, '/courses'), body(data));

export const getCourse = (wsId: string, courseId: string) =>
  fetchJSON<LessonCourse>(lessonsUrl(wsId, `/courses/${courseId}`));

export const listCourseLessons = (wsId: string, courseId: string) =>
  fetchJSON<{ lessons: Record<string, LessonSummary> }>(lessonsUrl(wsId, `/courses/${courseId}/lessons`));

export const updateCourse = (wsId: string, courseId: string, patch: { title?: string; description?: string }) =>
  fetchJSON<LessonCourse>(lessonsUrl(wsId, `/courses/${courseId}`), body(patch, 'PATCH'));

export const deleteCourse = (wsId: string, courseId: string) =>
  fetchJSON<{ ok: boolean }>(lessonsUrl(wsId, `/courses/${courseId}`), { method: 'DELETE' });

// --- Modules -------------------------------------------------------------

export const addModule = (wsId: string, courseId: string, data: { title: string }) =>
  fetchJSON<LessonModule>(lessonsUrl(wsId, `/courses/${courseId}/modules`), body(data));

// --- Lessons -------------------------------------------------------------

export const createLesson = (
  wsId: string, courseId: string, moduleId: string,
  data: { title: string; eyebrow?: string; meta?: string[] },
) => fetchJSON<Lesson>(lessonsUrl(wsId, `/courses/${courseId}/modules/${moduleId}/lessons`), body(data));

export const getLesson = (wsId: string, lessonId: string) =>
  fetchJSON<Lesson>(lessonsUrl(wsId, `/lessons/${lessonId}`));

export const updateLesson = (wsId: string, lessonId: string, patch: { title?: string; eyebrow?: string; meta?: string[] }) =>
  fetchJSON<Lesson>(lessonsUrl(wsId, `/lessons/${lessonId}`), body(patch, 'PATCH'));

// Corrupt-safe overwrite from a known-good full snapshot (the safety-net revert).
export const restoreLesson = (wsId: string, lessonId: string, lesson: Lesson) =>
  fetchJSON<Lesson>(lessonsUrl(wsId, `/lessons/${lessonId}/restore`), body({ lesson }, 'PUT'));

export const deleteLesson = (wsId: string, courseId: string, lessonId: string) =>
  fetchJSON<{ ok: boolean } | LessonCourse>(lessonsUrl(wsId, `/courses/${courseId}/lessons/${lessonId}`), { method: 'DELETE' });

export const setLessonProgress = (wsId: string, courseId: string, lessonId: string, status: LessonStatus) =>
  fetchJSON<{ lesson: Lesson; unlockedLessonId: string | null }>(
    lessonsUrl(wsId, `/courses/${courseId}/lessons/${lessonId}/progress`), body({ status }));

// --- Blocks --------------------------------------------------------------

export const addBlock = (wsId: string, lessonId: string, block: Partial<Block> & { kind: string }, index?: number | null) =>
  fetchJSON<Block>(lessonsUrl(wsId, `/lessons/${lessonId}/blocks`), body({ block, index }));

export const updateBlock = (wsId: string, lessonId: string, blockId: string, patch: BlockPatch) =>
  fetchJSON<Block>(lessonsUrl(wsId, `/lessons/${lessonId}/blocks/${blockId}`), body({ patch }, 'PATCH'));

export const moveBlock = (wsId: string, lessonId: string, blockId: string, index: number) =>
  fetchJSON<Block>(lessonsUrl(wsId, `/lessons/${lessonId}/blocks/${blockId}`), body({ index }, 'PATCH'));

export const deleteBlock = (wsId: string, lessonId: string, blockId: string) =>
  fetchJSON<{ ok: boolean }>(lessonsUrl(wsId, `/lessons/${lessonId}/blocks/${blockId}`), { method: 'DELETE' });

// Sandboxed-block runtime bridge: a widget/embed iframe's window.exsecai client
// posts here; the server runs it against the trust-gated host (sandbox-runtime).
export const runtimeCall = (wsId: string, lessonId: string, blockId: string, request: RuntimeRequest) =>
  fetchJSON<RuntimeResponse>(lessonsUrl(wsId, `/lessons/${lessonId}/blocks/${blockId}/runtime`), body({ request }));

// --- AI generation (SSE) -------------------------------------------------

// Streams generated blocks one-by-one over SSE (POST, so EventSource does not
// apply -- read response.body with a reader + TextDecoder). Mirrors
// streamGenerateWidgets: onBlock per persisted block as it arrives, onDone once
// with the final {added, rejected} tally, onError if the generator fails
// mid-stream. Resolves when the stream ends.
export async function streamGenerateBlocks(
  wsId: string,
  lessonId: string,
  body: { prompt: string },
  handlers: {
    onBlock: (block: Block) => void;
    onDone: (result: { added: number; rejected: unknown[] }) => void;
    onError: (message: string) => void;
  },
): Promise<void> {
  const res = await fetch(lessonsUrl(wsId, `/lessons/${lessonId}/generate`), {
    method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`${res.status}: ${text}`);
  }
  if (!res.body) throw new Error('generate: no response body to stream');

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const dispatch = (evt: { event: string; data: string }) => {
    if (evt.event === 'block') handlers.onBlock(JSON.parse(evt.data));
    else if (evt.event === 'done') handlers.onDone(JSON.parse(evt.data));
    else if (evt.event === 'error') handlers.onError(JSON.parse(evt.data).error);
  };
  let buffer = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const parsed = parseSseEvents(buffer);
      buffer = parsed.rest;
      for (const evt of parsed.events) dispatch(evt);
    }
    for (const evt of parseSseEvents(buffer).events) dispatch(evt);
  } finally {
    reader.releaseLock();
  }
}

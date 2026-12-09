// Course > modules > lessons > blocks persistence for the Lesson View.
// Document model (new; not the retired Learn courses/boards/cards):
//   .exsecai/lessons/courses/<courseId>.json  (lesson-course/v1)
//     { id, title, description, modules:[{ id, title, lessonIds:[] }], createdAt, updatedAt }
//   .exsecai/lessons/lessons/<lessonId>.json   (lesson/v1)
//     { id, courseId, title, eyebrow, meta:[], status, blocks:[], createdAt, updatedAt }
// A lesson's status is authoritative in its own file; the course only orders
// lessons via modules[].lessonIds. Progression walks that flat order.
import fs from 'fs';
import path from 'path';
import { ensureDir, atomicWrite } from '../../../core/file-ops.js';
import { validateBlock, placeBlock } from './lesson-blocks.js';

const COURSE_ID_RE = /^lc-[a-z0-9-]{4,64}$/;
const LESSON_ID_RE = /^ls-[a-z0-9-]{4,64}$/;
const PROGRESS = new Set(['locked', 'in_progress', 'done']);

const lessonsRoot = (ws) => path.join(ws, '.exsecai', 'lessons');
const coursesDir = (ws) => path.join(lessonsRoot(ws), 'courses');
const lessonsDir = (ws) => path.join(lessonsRoot(ws), 'lessons');
const coursePath = (ws, id) => {
  if (!COURSE_ID_RE.test(id)) throw new Error(`Invalid course id: ${id}`);
  return path.join(coursesDir(ws), id + '.json');
};
const lessonPath = (ws, id) => {
  if (!LESSON_ID_RE.test(id)) throw new Error(`Invalid lesson id: ${id}`);
  return path.join(lessonsDir(ws), id + '.json');
};
const genId = (pfx) => `${pfx}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
const now = () => new Date().toISOString();

// Fail fast: a present-but-corrupt file throws; a missing file is a clean null.
function readJsonOrNull(p, label) {
  if (!fs.existsSync(p)) return null;
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch (err) {
    throw new Error(`${label} file is corrupt (${path.basename(p)}): ${err.message}`);
  }
}

// Async twin of readJsonOrNull, used by the LIST paths (listCourses /
// listLessonsForCourse) so their N reads run concurrently via fs.promises
// instead of blocking Node's event loop with a serial readFileSync per file.
// Same fail-fast contract: missing file -> null, corrupt file -> throw.
async function readJsonOrNullAsync(p, label) {
  let raw;
  try {
    raw = await fs.promises.readFile(p, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
  try {
    return JSON.parse(raw);
  } catch (err) {
    throw new Error(`${label} file is corrupt (${path.basename(p)}): ${err.message}`);
  }
}

function writeCourse(ws, c) { ensureDir(coursesDir(ws)); atomicWrite(coursePath(ws, c.id), JSON.stringify(c, null, 2) + '\n'); }
function writeLesson(ws, l) { ensureDir(lessonsDir(ws)); atomicWrite(lessonPath(ws, l.id), JSON.stringify(l, null, 2) + '\n'); }

// Fail fast on the first invalid block in a list (throws the same message the
// routes map to a 422).
function assertBlocksValid(blocks) {
  for (const b of blocks) {
    const v = validateBlock(b);
    if (!v.ok) throw new Error(`invalid block: ${v.reason}`);
  }
}

// --- Courses -------------------------------------------------------------

export function createCourse(ws, { title, description = '' } = {}) {
  if (!title || !title.trim()) throw new Error('title is required');
  const c = {
    schemaVersion: 'lesson-course/v1',
    id: genId('lc'),
    title: title.trim(),
    description: description || '',
    modules: [],
    createdAt: now(),
    updatedAt: now(),
  };
  writeCourse(ws, c);
  return c;
}

export function readCourse(ws, id) { return readJsonOrNull(coursePath(ws, id), 'Course'); }

export async function listCourses(ws) {
  const dir = coursesDir(ws);
  let names;
  try {
    names = await fs.promises.readdir(dir);
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  const jsons = names.filter((name) => name.endsWith('.json'));
  const read = await Promise.all(jsons.map((name) => readJsonOrNullAsync(path.join(dir, name), 'Course')));
  const out = read.filter(Boolean); // a file vanished mid-read -> skip it
  out.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
  return out;
}

export function updateCourse(ws, id, patch) {
  const existing = readCourse(ws, id);
  if (!existing) throw new Error(`Course not found: ${id}`);
  const allowed = ['title', 'description', 'modules'];
  const next = { ...existing };
  for (const k of allowed) {
    if (Object.prototype.hasOwnProperty.call(patch, k)) next[k] = patch[k];
  }
  next.updatedAt = now();
  writeCourse(ws, next);
  return next;
}

export function renameCourse(ws, id, title) {
  if (!title || !title.trim()) throw new Error('title is required');
  return updateCourse(ws, id, { title: title.trim() });
}

export function deleteCourse(ws, courseId) {
  const course = readCourse(ws, courseId);
  if (!course) throw new Error(`Course not found: ${courseId}`);
  for (const m of course.modules) {
    for (const lid of m.lessonIds) fs.rmSync(lessonPath(ws, lid), { force: true });
  }
  fs.rmSync(coursePath(ws, courseId), { force: true });
  return { ok: true };
}

// --- Modules -------------------------------------------------------------

export function addModule(ws, courseId, { title } = {}) {
  if (!title || !title.trim()) throw new Error('title is required');
  const course = readCourse(ws, courseId);
  if (!course) throw new Error(`Course not found: ${courseId}`);
  const mod = { id: genId('mod'), title: title.trim(), lessonIds: [] };
  course.modules.push(mod);
  course.updatedAt = now();
  writeCourse(ws, course);
  return mod;
}

// --- Lessons -------------------------------------------------------------

// The flat, module-ordered sequence of lesson ids across the whole course.
function lessonOrder(course) { return course.modules.flatMap((m) => m.lessonIds); }

export function createLesson(ws, courseId, moduleId, { title, eyebrow = '', meta = [] } = {}) {
  if (!title || !title.trim()) throw new Error('title is required');
  const course = readCourse(ws, courseId);
  if (!course) throw new Error(`Course not found: ${courseId}`);
  const mod = course.modules.find((m) => m.id === moduleId);
  if (!mod) throw new Error(`Module not found: ${moduleId}`);
  const isFirst = lessonOrder(course).length === 0;
  const lesson = {
    schemaVersion: 'lesson/v1',
    id: genId('ls'),
    courseId,
    title: title.trim(),
    eyebrow: eyebrow || '',
    meta: Array.isArray(meta) ? meta : [],
    status: isFirst ? 'in_progress' : 'locked',
    blocks: [],
    createdAt: now(),
    updatedAt: now(),
  };
  writeLesson(ws, lesson);
  mod.lessonIds.push(lesson.id);
  course.updatedAt = now();
  writeCourse(ws, course);
  return lesson;
}

export function readLesson(ws, id) { return readJsonOrNull(lessonPath(ws, id), 'Lesson'); }

// Lightweight per-lesson summaries (id/title/status/eyebrow) for the course
// rail, keyed by id, so the client composes modules[].lessonIds -> summaries
// without fetching every full lesson.
export async function listLessonsForCourse(ws, courseId) {
  const course = readCourse(ws, courseId);
  if (!course) throw new Error(`Course not found: ${courseId}`);
  const ids = lessonOrder(course);
  // Read every lesson file concurrently (was a serial readFileSync-per-lesson
  // N+1 that blocked the event loop). Promise.all preserves input order, so
  // byId is built in the same rail order as before.
  const lessons = await Promise.all(ids.map((id) => readJsonOrNullAsync(lessonPath(ws, id), 'Lesson')));
  const byId = {};
  ids.forEach((id, i) => {
    const l = lessons[i];
    if (l) byId[id] = { id: l.id, title: l.title, status: l.status, eyebrow: l.eyebrow || '' };
  });
  return byId;
}

export function updateLesson(ws, id, patch) {
  const existing = readLesson(ws, id);
  if (!existing) throw new Error(`Lesson not found: ${id}`);
  const allowed = ['title', 'eyebrow', 'meta', 'blocks'];
  const next = { ...existing };
  for (const k of allowed) {
    if (!Object.prototype.hasOwnProperty.call(patch, k)) continue;
    if (k === 'blocks') assertBlocksValid(patch.blocks);
    next[k] = patch[k];
  }
  next.updatedAt = now();
  writeLesson(ws, next);
  return next;
}

// Corrupt-safe full-snapshot overwrite. Unlike updateLesson (read-then-merge),
// this NEVER reads the current file, so it can repair a lesson whose on-disk
// JSON is corrupt or whose blocks were deleted/reordered by a bad agent edit.
// The client holds a known-good snapshot from before the edit and rewrites it.
export function restoreLesson(ws, lessonId, lesson) {
  if (!lesson || typeof lesson !== 'object') throw new Error('lesson body required');
  if (lesson.id !== lessonId) throw new Error('lesson id mismatch');
  if (lesson.schemaVersion !== 'lesson/v1') throw new Error('bad schemaVersion');
  if (!Array.isArray(lesson.blocks)) throw new Error('invalid block: blocks must be an array');
  assertBlocksValid(lesson.blocks);
  lesson.updatedAt = now();
  writeLesson(ws, lesson);
  return lesson;
}

export function renameLesson(ws, id, title) {
  if (!title || !title.trim()) throw new Error('title is required');
  return updateLesson(ws, id, { title: title.trim() });
}

export function deleteLesson(ws, courseId, lessonId) {
  const course = readCourse(ws, courseId);
  if (!course) throw new Error(`Course not found: ${courseId}`);
  const mod = course.modules.find((m) => m.lessonIds.includes(lessonId));
  if (!mod) throw new Error(`Lesson not in course: ${lessonId}`);
  fs.rmSync(lessonPath(ws, lessonId), { force: true });
  mod.lessonIds = mod.lessonIds.filter((id) => id !== lessonId);
  // Never leave the course all-locked: if nothing remains active, unlock the first lesson.
  const order = lessonOrder(course);
  const hasActive = order.some((id) => {
    const l = readLesson(ws, id);
    return l && (l.status === 'in_progress' || l.status === 'done');
  });
  if (order.length > 0 && !hasActive) {
    const first = readLesson(ws, order[0]);
    if (first) { first.status = 'in_progress'; first.updatedAt = now(); writeLesson(ws, first); }
  }
  course.updatedAt = now();
  writeCourse(ws, course);
  return course;
}

export function setLessonProgress(ws, courseId, lessonId, status) {
  if (!PROGRESS.has(status)) throw new Error(`invalid status: ${status}`);
  const course = readCourse(ws, courseId);
  if (!course) throw new Error(`Course not found: ${courseId}`);
  const order = lessonOrder(course);
  const idx = order.indexOf(lessonId);
  if (idx === -1) throw new Error(`Lesson not in course: ${lessonId}`);
  const lesson = readLesson(ws, lessonId);
  if (!lesson) throw new Error(`Lesson not found: ${lessonId}`);
  // Lessons unlock in order: a still-locked lesson cannot be completed.
  if (status === 'done' && lesson.status === 'locked') throw new Error('cannot complete a locked lesson');
  lesson.status = status;
  lesson.updatedAt = now();
  writeLesson(ws, lesson);
  // Completing a lesson unlocks the next still-locked lesson.
  let unlockedLessonId = null;
  if (status === 'done') {
    const nextId = order[idx + 1];
    if (nextId) {
      const next = readLesson(ws, nextId);
      if (next && next.status === 'locked') {
        next.status = 'in_progress';
        next.updatedAt = now();
        writeLesson(ws, next);
        unlockedLessonId = nextId;
      }
    }
  }
  return { lesson, unlockedLessonId };
}

// --- Blocks --------------------------------------------------------------

export function addBlock(ws, lessonId, block, index = null) {
  const v = validateBlock(block);
  if (!v.ok) throw new Error(`invalid block: ${v.reason}`);
  const lesson = readLesson(ws, lessonId);
  if (!lesson) throw new Error(`Lesson not found: ${lessonId}`);
  const placed = placeBlock(lesson, block);
  if (index === null || index === undefined || index < 0 || index >= lesson.blocks.length) {
    lesson.blocks.push(placed);
  } else {
    lesson.blocks.splice(index, 0, placed);
  }
  lesson.updatedAt = now();
  writeLesson(ws, lesson);
  return placed;
}

// Deterministic server-side block-patch primitive (zero-collateral: only the
// target block's given fields change). Backs both UI direct-edits and agent edits.
export function updateBlock(ws, lessonId, blockId, patch) {
  const lesson = readLesson(ws, lessonId);
  if (!lesson) throw new Error(`Lesson not found: ${lessonId}`);
  const b = lesson.blocks.find((x) => x.id === blockId);
  if (!b) throw new Error(`Block not found: ${blockId}`);
  const merged = { ...b, ...patch };
  const v = validateBlock(merged);
  if (!v.ok) throw new Error(`invalid block: ${v.reason}`);
  Object.assign(b, patch);
  lesson.updatedAt = now();
  writeLesson(ws, lesson);
  return b;
}

export function moveBlock(ws, lessonId, blockId, index) {
  const lesson = readLesson(ws, lessonId);
  if (!lesson) throw new Error(`Lesson not found: ${lessonId}`);
  const from = lesson.blocks.findIndex((x) => x.id === blockId);
  if (from === -1) throw new Error(`Block not found: ${blockId}`);
  const [b] = lesson.blocks.splice(from, 1);
  const to = Math.max(0, Math.min(index, lesson.blocks.length));
  lesson.blocks.splice(to, 0, b);
  lesson.updatedAt = now();
  writeLesson(ws, lesson);
  return b;
}

export function removeBlock(ws, lessonId, blockId) {
  const lesson = readLesson(ws, lessonId);
  if (!lesson) throw new Error(`Lesson not found: ${lessonId}`);
  lesson.blocks = lesson.blocks.filter((b) => b.id !== blockId);
  lesson.updatedAt = now();
  writeLesson(ws, lesson);
  return true;
}

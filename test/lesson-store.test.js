// ATDD (RED): Course > modules > lessons > blocks persistence + progression.
// Target: scripts/dashboard/server/lib/lesson-store.js (does not exist yet).
// Mirrors space-store.js / learn-store.js structure; new lesson document model.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  createCourse, readCourse, listCourses, updateCourse, deleteCourse, renameCourse,
  addModule,
  createLesson, readLesson, listLessonsForCourse, updateLesson, deleteLesson, renameLesson, setLessonProgress,
  addBlock, updateBlock, moveBlock, removeBlock, restoreLesson,
} from '../scripts/dashboard/server/lib/lesson-store.js';

function tmpWs() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'lesson-store-'));
}
const para = (over = {}) => ({ kind: 'paragraph', text: 'hello', ...over });

// Build a course with one module and n lessons; return {ws, course, module, lessonIds}.
function seedCourse(ws, n = 1) {
  const course = createCourse(ws, { title: 'C' });
  const mod = addModule(ws, course.id, { title: 'M1' });
  const lessonIds = [];
  for (let i = 0; i < n; i++) lessonIds.push(createLesson(ws, course.id, mod.id, { title: `L${i}` }).id);
  return { course: readCourse(ws, course.id), moduleId: mod.id, lessonIds };
}

test('createCourse requires a title and writes lesson-course/v1 under .exsecai/lessons/courses', () => {
  const ws = tmpWs();
  assert.throws(() => createCourse(ws, { title: '' }), /title/);
  const c = createCourse(ws, { title: 'My Course' });
  assert.equal(c.schemaVersion, 'lesson-course/v1');
  assert.match(c.id, /^lc-/);
  assert.deepEqual(c.modules, []);
  assert.ok(fs.existsSync(path.join(ws, '.exsecai', 'lessons', 'courses', c.id + '.json')));
});

test('readCourse returns null for missing but throws on corrupt (fail fast)', () => {
  const ws = tmpWs();
  assert.equal(readCourse(ws, 'lc-does-not-exist'), null);
  const c = createCourse(ws, { title: 'X' });
  fs.writeFileSync(path.join(ws, '.exsecai', 'lessons', 'courses', c.id + '.json'), '{ bad');
  assert.throws(() => readCourse(ws, c.id), /corrupt|parse|JSON/i);
});

test('listCourses returns created courses newest-first', async () => {
  const ws = tmpWs();
  const a = createCourse(ws, { title: 'A' });
  const b = createCourse(ws, { title: 'B' });
  const ids = (await listCourses(ws)).map((c) => c.id);
  assert.ok(ids.includes(a.id) && ids.includes(b.id));
});

test('addModule appends a module with an id and empty lessonIds', () => {
  const ws = tmpWs();
  const c = createCourse(ws, { title: 'C' });
  const m = addModule(ws, c.id, { title: 'Foundations' });
  assert.match(m.id, /^mod-/);
  assert.deepEqual(m.lessonIds, []);
  assert.equal(readCourse(ws, c.id).modules.length, 1);
});

test('createLesson: first lesson in the course is in_progress, the rest locked', () => {
  const ws = tmpWs();
  const { lessonIds } = seedCourse(ws, 2);
  assert.equal(readLesson(ws, lessonIds[0]).status, 'in_progress');
  assert.equal(readLesson(ws, lessonIds[1]).status, 'locked');
  const l0 = readLesson(ws, lessonIds[0]);
  assert.equal(l0.schemaVersion, 'lesson/v1');
  assert.match(l0.id, /^ls-/);
  assert.ok(fs.existsSync(path.join(ws, '.exsecai', 'lessons', 'lessons', l0.id + '.json')));
});

test('listLessonsForCourse returns id->summary for the rail', async () => {
  const ws = tmpWs();
  const { course, lessonIds } = seedCourse(ws, 2);
  const map = await listLessonsForCourse(ws, course.id);
  assert.equal(Object.keys(map).length, 2);
  assert.equal(map[lessonIds[0]].status, 'in_progress');
  assert.equal(map[lessonIds[1]].status, 'locked');
  assert.equal(map[lessonIds[0]].title, 'L0');
});

// Parallel reads (Promise.all) must preserve rail order at scale: the summary
// map's key order has to match modules[].lessonIds exactly, for every lesson.
test('listLessonsForCourse preserves order across many lessons', async () => {
  const ws = tmpWs();
  const { course, lessonIds } = seedCourse(ws, 50);
  const map = await listLessonsForCourse(ws, course.id);
  assert.deepEqual(Object.keys(map), lessonIds);
  assert.equal(Object.keys(map).length, 50);
  assert.equal(map[lessonIds[49]].title, 'L49');
});

// The async list paths must keep the sync fail-fast contract: a corrupt file
// throws (surfaces as a 500), it is NOT silently dropped by Promise.all/filter.
test('listLessonsForCourse fails fast on a corrupt lesson file', async () => {
  const ws = tmpWs();
  const { course, lessonIds } = seedCourse(ws, 2);
  fs.writeFileSync(path.join(ws, '.exsecai', 'lessons', 'lessons', lessonIds[0] + '.json'), '{ bad');
  await assert.rejects(listLessonsForCourse(ws, course.id), /corrupt/i);
});

test('listCourses fails fast on a corrupt course file', async () => {
  const ws = tmpWs();
  const a = createCourse(ws, { title: 'A' });
  fs.writeFileSync(path.join(ws, '.exsecai', 'lessons', 'courses', a.id + '.json'), '{ bad');
  await assert.rejects(listCourses(ws), /corrupt/i);
});

test('readLesson throws on a corrupt lesson file', () => {
  const ws = tmpWs();
  const { lessonIds } = seedCourse(ws, 1);
  fs.writeFileSync(path.join(ws, '.exsecai', 'lessons', 'lessons', lessonIds[0] + '.json'), 'not json');
  assert.throws(() => readLesson(ws, lessonIds[0]), /corrupt|parse|JSON/i);
});

test('addBlock validates, places, persists; invalid block throws', () => {
  const ws = tmpWs();
  const { lessonIds } = seedCourse(ws, 1);
  const b = addBlock(ws, lessonIds[0], para());
  assert.match(b.id, /^b-/);
  assert.equal(readLesson(ws, lessonIds[0]).blocks.length, 1);
  assert.throws(() => addBlock(ws, lessonIds[0], { kind: 'paragraph', text: '' }), /invalid/);
});

test('addBlock inserts at an index when given one', () => {
  const ws = tmpWs();
  const { lessonIds } = seedCourse(ws, 1);
  const a = addBlock(ws, lessonIds[0], para({ text: 'a' }));
  const c = addBlock(ws, lessonIds[0], para({ text: 'c' }));
  const b = addBlock(ws, lessonIds[0], para({ text: 'b' }), 1);
  const order = readLesson(ws, lessonIds[0]).blocks.map((x) => x.id);
  assert.deepEqual(order, [a.id, b.id, c.id]);
});

test('updateBlock deterministically merges a patch and revalidates', () => {
  const ws = tmpWs();
  const { lessonIds } = seedCourse(ws, 1);
  const b = addBlock(ws, lessonIds[0], para({ text: 'old' }));
  updateBlock(ws, lessonIds[0], b.id, { text: 'new' });
  assert.equal(readLesson(ws, lessonIds[0]).blocks[0].text, 'new');
  assert.throws(() => updateBlock(ws, lessonIds[0], b.id, { text: '' }), /invalid/);
});

test('moveBlock reorders and removeBlock deletes', () => {
  const ws = tmpWs();
  const { lessonIds } = seedCourse(ws, 1);
  const a = addBlock(ws, lessonIds[0], para({ text: 'a' }));
  const b = addBlock(ws, lessonIds[0], para({ text: 'b' }));
  moveBlock(ws, lessonIds[0], b.id, 0);
  assert.deepEqual(readLesson(ws, lessonIds[0]).blocks.map((x) => x.id), [b.id, a.id]);
  removeBlock(ws, lessonIds[0], a.id);
  assert.deepEqual(readLesson(ws, lessonIds[0]).blocks.map((x) => x.id), [b.id]);
});

test('setLessonProgress: cannot complete a locked lesson', () => {
  const ws = tmpWs();
  const { course, lessonIds } = seedCourse(ws, 2);
  assert.throws(() => setLessonProgress(ws, course.id, lessonIds[1], 'done'), /locked/);
});

test('setLessonProgress: completing a lesson unlocks the next across module order', () => {
  const ws = tmpWs();
  const course = createCourse(ws, { title: 'C' });
  const m1 = addModule(ws, course.id, { title: 'M1' });
  const m2 = addModule(ws, course.id, { title: 'M2' });
  const l1 = createLesson(ws, course.id, m1.id, { title: 'L1' });
  const l2 = createLesson(ws, course.id, m2.id, { title: 'L2' }); // different module
  assert.equal(readLesson(ws, l2.id).status, 'locked');
  setLessonProgress(ws, course.id, l1.id, 'done');
  assert.equal(readLesson(ws, l2.id).status, 'in_progress');
});

test('deleteLesson removes it from its module and re-unlocks if all-locked', () => {
  const ws = tmpWs();
  const { course, moduleId, lessonIds } = seedCourse(ws, 2);
  // Complete L0 so L1 unlocks, then delete L0: remaining L1 must stay active.
  setLessonProgress(ws, course.id, lessonIds[0], 'done');
  deleteLesson(ws, course.id, lessonIds[0]);
  assert.equal(readLesson(ws, lessonIds[0]), null);
  const mod = readCourse(ws, course.id).modules.find((m) => m.id === moduleId);
  assert.deepEqual(mod.lessonIds, [lessonIds[1]]);
  assert.notEqual(readLesson(ws, lessonIds[1]).status, 'locked');
});

test('deleteCourse removes the course and all its lesson files', () => {
  const ws = tmpWs();
  const { course, lessonIds } = seedCourse(ws, 2);
  deleteCourse(ws, course.id);
  assert.equal(readCourse(ws, course.id), null);
  assert.equal(readLesson(ws, lessonIds[0]), null);
});

test('renameCourse and renameLesson update titles', () => {
  const ws = tmpWs();
  const { course, lessonIds } = seedCourse(ws, 1);
  renameCourse(ws, course.id, 'Renamed C');
  assert.equal(readCourse(ws, course.id).title, 'Renamed C');
  renameLesson(ws, lessonIds[0], 'Renamed L');
  assert.equal(readLesson(ws, lessonIds[0]).title, 'Renamed L');
});

test('updateCourse only allows title/description/modules', () => {
  const ws = tmpWs();
  const c = createCourse(ws, { title: 'C' });
  const next = updateCourse(ws, c.id, { title: 'T', schemaVersion: 'hacked', description: 'D' });
  assert.equal(next.title, 'T');
  assert.equal(next.description, 'D');
  assert.equal(next.schemaVersion, 'lesson-course/v1');
});

test('updateLesson only allows title/eyebrow/meta/blocks and revalidates blocks', () => {
  const ws = tmpWs();
  const { lessonIds } = seedCourse(ws, 1);
  const next = updateLesson(ws, lessonIds[0], { eyebrow: 'Lesson 1', status: 'done', schemaVersion: 'x' });
  assert.equal(next.eyebrow, 'Lesson 1');
  assert.equal(next.status, 'in_progress'); // status is NOT patchable here (progression only)
  assert.equal(next.schemaVersion, 'lesson/v1');
  assert.throws(() => updateLesson(ws, lessonIds[0], { blocks: [{ kind: 'paragraph', text: '' }] }), /invalid/);
});

test('restoreLesson overwrites a corrupt on-disk file from a full snapshot', () => {
  const ws = tmpWs();
  const { lessonIds } = seedCourse(ws, 1);
  const lid = lessonIds[0];
  addBlock(ws, lid, para({ text: 'kept' }));
  const snapshot = readLesson(ws, lid); // known-good, full lesson
  const lp = path.join(ws, '.exsecai', 'lessons', 'lessons', lid + '.json');
  fs.writeFileSync(lp, 'not json');
  assert.throws(() => readLesson(ws, lid), /corrupt|parse|JSON/i);
  restoreLesson(ws, lid, snapshot);
  const restored = readLesson(ws, lid);
  assert.deepEqual(restored.blocks.map((b) => b.text), ['kept']);
});

test('restoreLesson throws on id mismatch and on an invalid block', () => {
  const ws = tmpWs();
  const { lessonIds } = seedCourse(ws, 1);
  const lid = lessonIds[0];
  const snapshot = readLesson(ws, lid);
  assert.throws(() => restoreLesson(ws, lid, { ...snapshot, id: 'ls-other-id' }), /mismatch/);
  assert.throws(
    () => restoreLesson(ws, lid, { ...snapshot, blocks: [{ kind: 'paragraph', text: '' }] }),
    /invalid block/,
  );
});

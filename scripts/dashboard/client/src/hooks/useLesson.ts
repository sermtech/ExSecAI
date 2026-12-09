import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  listCourses, getCourse, listCourseLessons, createCourse, updateCourse, deleteCourse,
  addModule, createLesson, getLesson, updateLesson, deleteLesson, setLessonProgress,
  addBlock, updateBlock, moveBlock, deleteBlock, streamGenerateBlocks,
} from '../lib/api/lessons';
import type { Block, BlockPatch, Lesson, LessonStatus } from '../lib/types/lesson';
import { useToast } from './useToast';

type ShowToast = ReturnType<typeof useToast>['showToast'];

const makeErrToast = (showToast: ShowToast) => (action: string) => (err: unknown) =>
  showToast('error', `${action} failed: ${(err as Error).message || 'Unknown error'}`);

export function useCourses(wsId: string | undefined) {
  return useQuery({
    queryKey: ['lesson-courses', wsId],
    queryFn: () => listCourses(wsId!),
    enabled: !!wsId,
  });
}

export function useCourseData(wsId: string | undefined, courseId: string | undefined) {
  return useQuery({
    queryKey: ['lesson-course', wsId, courseId],
    queryFn: () => getCourse(wsId!, courseId!),
    enabled: !!wsId && !!courseId,
  });
}

export function useCourseLessons(wsId: string | undefined, courseId: string | undefined) {
  return useQuery({
    queryKey: ['lesson-course-lessons', wsId, courseId],
    queryFn: () => listCourseLessons(wsId!, courseId!),
    enabled: !!wsId && !!courseId,
  });
}

export function useLessonData(wsId: string | undefined, lessonId: string | undefined) {
  return useQuery({
    queryKey: ['lesson', wsId, lessonId],
    queryFn: () => getLesson(wsId!, lessonId!),
    enabled: !!wsId && !!lessonId,
  });
}

// Block-level mutations for one lesson. All invalidate ['lesson', wsId, lessonId]
// so the reading page (and the agent phase-refresh) re-renders in place.
export function useLessonBlockMutations(wsId: string, lessonId: string) {
  const qc = useQueryClient();
  const { showToast } = useToast();
  const invalidate = () => qc.invalidateQueries({ queryKey: ['lesson', wsId, lessonId] });
  const errToast = makeErrToast(showToast);

  const addBlockMut = useMutation({
    mutationFn: ({ block, index }: { block: Partial<Block> & { kind: string }; index?: number | null }) =>
      addBlock(wsId, lessonId, block, index),
    onSettled: invalidate,
    onError: errToast('Add block'),
  });

  const updateBlockMut = useMutation({
    mutationFn: ({ blockId, patch }: { blockId: string; patch: BlockPatch }) =>
      updateBlock(wsId, lessonId, blockId, patch),
    onSettled: invalidate,
    onError: errToast('Update block'),
  });

  const moveBlockMut = useMutation({
    mutationFn: ({ blockId, index }: { blockId: string; index: number }) =>
      moveBlock(wsId, lessonId, blockId, index),
    onSettled: invalidate,
    onError: errToast('Move block'),
  });

  const deleteBlockMut = useMutation({
    mutationFn: (blockId: string) => deleteBlock(wsId, lessonId, blockId),
    onSettled: invalidate,
    onError: errToast('Delete block'),
  });

  const generateMut = useMutation({
    // Streams blocks one-by-one: each arriving block is optimistically appended
    // to the lesson cache so it pops in live, instead of an all-or-nothing wait.
    mutationFn: (body: { prompt: string }) =>
      new Promise<{ added: number }>((resolve, reject) => {
        streamGenerateBlocks(wsId, lessonId, body, {
          onBlock: (block) => {
            qc.setQueryData<Lesson>(['lesson', wsId, lessonId], (prev) =>
              prev ? { ...prev, blocks: [...prev.blocks, block] } : prev);
          },
          onDone: (result) => {
            if (result.added === 0) showToast('info', 'Generation added no blocks.');
            resolve({ added: result.added });
          },
          onError: (message) => reject(new Error(message)),
        }).catch(reject);
      }),
    onSettled: invalidate,
    onError: errToast('Generate'),
  });

  return { addBlock: addBlockMut, updateBlock: updateBlockMut, moveBlock: moveBlockMut, deleteBlock: deleteBlockMut, generate: generateMut };
}

// Course/module/lesson lifecycle + progression. Invalidates the course tree and,
// for progression, the affected lesson queries (a completed lesson can unlock a sibling).
export function useCourseMutations(wsId: string) {
  const qc = useQueryClient();
  const { showToast } = useToast();
  const errToast = makeErrToast(showToast);
  const invalidateCourses = () => qc.invalidateQueries({ queryKey: ['lesson-courses', wsId] });
  const invalidateCourse = (courseId: string) => qc.invalidateQueries({ queryKey: ['lesson-course', wsId, courseId] });
  // Structural changes (add/remove a module or lesson, progression) must refresh
  // what the rail actually reads: the courses LIST (its modules[]) + the lesson
  // summaries -- not just the course-detail query.
  const invalidateCourseTree = (courseId: string) => {
    invalidateCourses();
    invalidateCourse(courseId);
    qc.invalidateQueries({ queryKey: ['lesson-course-lessons', wsId, courseId] });
  };

  const create = useMutation({
    mutationFn: (data: { title: string; description?: string }) => createCourse(wsId, data),
    onSettled: invalidateCourses,
    onError: errToast('Create course'),
  });

  const update = useMutation({
    mutationFn: ({ courseId, patch }: { courseId: string; patch: { title?: string; description?: string } }) =>
      updateCourse(wsId, courseId, patch),
    onSettled: (_d, _e, vars) => { invalidateCourses(); invalidateCourse(vars.courseId); },
    onError: errToast('Update course'),
  });

  const remove = useMutation({
    mutationFn: (courseId: string) => deleteCourse(wsId, courseId),
    onSettled: (_d, _e, courseId) => { invalidateCourses(); invalidateCourse(courseId); },
    onError: errToast('Delete course'),
  });

  const addModuleMut = useMutation({
    mutationFn: ({ courseId, title }: { courseId: string; title: string }) => addModule(wsId, courseId, { title }),
    onSettled: (_d, _e, vars) => invalidateCourseTree(vars.courseId),
    onError: errToast('Add module'),
  });

  const createLessonMut = useMutation({
    mutationFn: ({ courseId, moduleId, data }: { courseId: string; moduleId: string; data: { title: string; eyebrow?: string; meta?: string[] } }) =>
      createLesson(wsId, courseId, moduleId, data),
    onSettled: (_d, _e, vars) => invalidateCourseTree(vars.courseId),
    onError: errToast('Create lesson'),
  });

  const editLesson = useMutation({
    mutationFn: ({ lessonId, patch }: { lessonId: string; patch: { title?: string; eyebrow?: string; meta?: string[] } }) =>
      updateLesson(wsId, lessonId, patch),
    // Refresh BOTH the open lesson AND the rail summaries -- the rail shows the
    // lesson title (lesson-course-lessons), so a rename must invalidate it too
    // or the rail keeps the stale title until an unrelated mutation refreshes it.
    onSettled: (_d, _e, vars) => {
      qc.invalidateQueries({ queryKey: ['lesson', wsId, vars.lessonId] });
      qc.invalidateQueries({ queryKey: ['lesson-course-lessons', wsId] });
    },
    onError: errToast('Update lesson'),
  });

  const removeLesson = useMutation({
    mutationFn: ({ courseId, lessonId }: { courseId: string; lessonId: string }) => deleteLesson(wsId, courseId, lessonId),
    onSettled: (_d, _e, vars) => { invalidateCourseTree(vars.courseId); qc.invalidateQueries({ queryKey: ['lesson', wsId, vars.lessonId] }); },
    onError: errToast('Delete lesson'),
  });

  const progress = useMutation({
    mutationFn: ({ courseId, lessonId, status }: { courseId: string; lessonId: string; status: LessonStatus }) =>
      setLessonProgress(wsId, courseId, lessonId, status),
    // Completing a lesson can unlock a sibling, so refresh the whole course tree.
    onSettled: (_d, _e, vars) => { invalidateCourseTree(vars.courseId); qc.invalidateQueries({ queryKey: ['lesson', wsId] }); },
    onError: errToast('Update progress'),
  });

  return { create, update, remove, addModule: addModuleMut, createLesson: createLessonMut, editLesson, removeLesson, progress };
}

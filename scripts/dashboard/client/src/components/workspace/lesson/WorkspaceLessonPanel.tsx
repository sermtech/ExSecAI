import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { MessageSquare, MessagesSquare, Plus, Pencil, Trash2, Check, Sparkles } from 'lucide-react';
import './lessonview.css';
import { SelContext, type SelCtxValue, type SelMeta, type Mode } from './selContext';
import { chipLabel, type Selection, type Scope } from './logic';
import { LessonBlocks, type LessonAuthoring } from './LessonBlocks';
import { ScopeBar } from './ScopeBar';
import { LessonPresent } from './LessonPresent';
import BlockEditModal from './BlockEditModal';
import TextInputModal from './TextInputModal';
import ConfirmDialog from './ConfirmDialog';
import AddBlockMenu from './AddBlockMenu';
import CourseSwitcher from './CourseSwitcher';
import { useCourses, useCourseLessons, useLessonData, useCourseMutations, useLessonBlockMutations } from '../../../hooks/useLesson';
import { useWorkspaceAgent } from '../../../hooks/useWorkspaceAgent';
import { useToast } from '../../../hooks/useToast';
import { openChatPanel } from '../../../lib/chat-open';
import { getLesson, restoreLesson, runtimeCall } from '../../../lib/api/lessons';
import { useDockState } from '../agent-dock/useDockState';
import AgentDock from '../agent-dock/AgentDock';
import type { StagedContext } from '../agent-dock/agentDockContext';
import { shouldRefetchOnPhase } from '../agent-dock/shouldRefetchOnPhase';
import { buildLessonContext, buildLessonGrounding, groundLessonPrompt } from './buildLessonContext';
import { validateLessonEdit, blocksChanged } from './lessonEditSafety';
import { IconButton } from '../../ui/IconButton';
import { Button } from '../../ui/Button';
import { HOVER_REVEAL } from '../../ui/touch';
import type { Lesson, LessonStatus, LessonSummary, Block, BlockKind, RuntimeRequest } from '../../../lib/types/lesson';

/**
 * The Lessons surface for a workspace: a course rail (modules -> lessons with
 * live progress), a data-driven reading page rendered from the active lesson's
 * blocks with element/block/lesson/course selection, and a Read/Present toggle.
 *
 * TWO chats, deliberately separate:
 * - The WORKSPACE/LESSON chat = the reused dockable AgentDock on the shared
 *   workspace-agent socket (cwd = the workspace dir). "Ask agent" seeds it with
 *   the in-place edit context (RELATIVE path); the agent edits the lesson JSON,
 *   the phase-refresh shows the change in place, with a per-turn safety net +
 *   one-step Undo. This is the proven lesson editor.
 * - The GENERAL chat = the global ChatPanel (project root), opened via a
 *   distinct toolbar icon (openChatPanel), like other pages.
 */
export default function WorkspaceLessonPanel({ workspaceId }: { workspaceId: string }) {
  const { data: coursesData, isLoading: coursesLoading } = useCourses(workspaceId);
  const courses = coursesData?.courses ?? [];

  // Active course: the user's pick if it still exists, else the newest
  // (courses[0]). Mirrors the activeLessonId validity-checked-fallback idiom.
  const [selectedCourseId, setSelectedCourseId] = useState<string | null>(null);
  const activeCourse = (selectedCourseId && courses.find((c) => c.id === selectedCourseId)) || courses[0] || null;

  const { data: lessonsData } = useCourseLessons(workspaceId, activeCourse?.id);
  const lessonSummaries = useMemo(() => lessonsData?.lessons ?? {}, [lessonsData]);
  const lessonOrder = useMemo(() => activeCourse?.modules.flatMap((m) => m.lessonIds) ?? [], [activeCourse]);

  // Active lesson: the user's pick if it still exists, else the in-progress
  // lesson, else the first.
  const [selectedLessonId, setSelectedLessonId] = useState<string | null>(null);
  const defaultLessonId = useMemo(() => {
    const inProgress = lessonOrder.find((id) => lessonSummaries[id]?.status === 'in_progress');
    return inProgress ?? lessonOrder[0] ?? null;
  }, [lessonOrder, lessonSummaries]);
  const activeLessonId = (selectedLessonId && lessonOrder.includes(selectedLessonId)) ? selectedLessonId : defaultLessonId;
  const { data: lesson, isError: lessonError, error: lessonErrorObj } = useLessonData(workspaceId, activeLessonId ?? undefined);

  const [mode, setMode] = useState<Mode>('read');
  const [sels, setSels] = useState<Selection[]>([]);
  const [barOpen, setBarOpen] = useState(false);
  // Dock composer seed + the one-step Undo snapshot (full pre-edit lesson).
  const [seededText, setSeededText] = useState<{ text: string; nonce: number } | null>(null);
  const [pendingUndo, setPendingUndo] = useState<{ lessonId: string; lesson: Lesson } | null>(null);
  const { showToast } = useToast();

  const metaMap = useRef<Map<string, { el: HTMLElement; meta: SelMeta }>>(new Map());
  const scrollRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const active = sels.length ? sels[sels.length - 1] : null;

  // --- Agent dock (reused). Geometry + measured surface size for the width clamp. ---
  const dock = useDockState(workspaceId);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const [surfaceSize, setSurfaceSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const el = bodyRef.current;
    if (!el) return undefined;
    const observer = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect) setSurfaceSize({ width: rect.width, height: rect.height });
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const { agentPhase } = useWorkspaceAgent();
  const qc = useQueryClient();
  const courseMut = useCourseMutations(workspaceId);
  const blockMut = useLessonBlockMutations(workspaceId, activeLessonId ?? '');

  // Authoring UI state (Phase 3): the per-block editor, the add-block kind menu,
  // and two shared dialogs (single-text-input for create/rename, confirm for
  // deletes). editingBlock carries either an existing block (edit) or a kind (add).
  const [editingBlock, setEditingBlock] = useState<{ block?: Block; kind?: BlockKind } | null>(null);
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const [textModal, setTextModal] = useState<
    { title: string; label?: string; initialValue?: string; confirmText?: string; onSubmit: (v: string) => void } | null
  >(null);
  const [confirmModal, setConfirmModal] = useState<
    { title: string; message?: string; confirmText?: string; onConfirm: () => void } | null
  >(null);
  const [genPrompt, setGenPrompt] = useState('');
  const generating = blockMut.generate.isPending;

  // Bound runtime bridge for sandboxed widget/embed blocks in the active lesson.
  const lessonRuntime = useCallback(
    (blockId: string, req: RuntimeRequest) => runtimeCall(workspaceId, activeLessonId ?? '', blockId, req),
    [workspaceId, activeLessonId],
  );

  // Ground the agent at the lesson's JSON file on the first free-form dock
  // message per lesson, so "add a quiz" edits the JSON the Lessons page renders
  // (not a stray HTML/teach-pro file). Tracked per lesson -- NOT by message count,
  // because the workspace-agent session persists history. "Ask agent" messages
  // already carry the path and are skipped by groundLessonPrompt.
  const groundedLessonRef = useRef<string | null>(null);
  const groundOutgoing = useCallback((text: string): string => {
    if (!lesson || groundedLessonRef.current === lesson.id) return text;
    const grounded = groundLessonPrompt(text, buildLessonGrounding(lesson));
    if (grounded !== text) groundedLessonRef.current = lesson.id;
    return grounded;
  }, [lesson]);

  // --- Block authoring handlers ---
  const saveBlock = (data: Record<string, unknown>) => {
    if (!editingBlock) return;
    if (editingBlock.block) blockMut.updateBlock.mutate({ blockId: editingBlock.block.id, patch: data });
    else blockMut.addBlock.mutate({ block: data as Partial<Block> & { kind: string } });
    setEditingBlock(null);
  };
  const moveBlock = (block: Block, dir: -1 | 1) => {
    if (!lesson) return;
    const idx = lesson.blocks.findIndex((b) => b.id === block.id);
    if (idx === -1) return;
    const target = idx + dir;
    if (target < 0 || target >= lesson.blocks.length) return;
    blockMut.moveBlock.mutate({ blockId: block.id, index: target });
  };
  const deleteBlock = (block: Block) => setConfirmModal({
    title: 'Delete this block?', confirmText: 'Delete',
    onConfirm: () => { blockMut.deleteBlock.mutate(block.id); setConfirmModal(null); },
  });
  // Authoring controls only in read mode (Present renders its own clean blocks).
  const authoring: LessonAuthoring | undefined = (lesson && mode === 'read')
    ? { onEdit: (b) => setEditingBlock({ block: b }), onDelete: deleteBlock, onMove: moveBlock }
    : undefined;
  const submitGenerate = () => {
    const p = genPrompt.trim();
    if (!p || !activeLessonId) return;
    blockMut.generate.mutate({ prompt: p }, { onSuccess: () => setGenPrompt('') });
  };

  // --- Course / lesson lifecycle handlers ---
  const renameCourse = () => activeCourse && setTextModal({
    title: 'Rename course', initialValue: activeCourse.title, confirmText: 'Rename',
    onSubmit: (title) => { courseMut.update.mutate({ courseId: activeCourse.id, patch: { title } }); setTextModal(null); },
  });
  const deleteCourseConfirm = () => activeCourse && setConfirmModal({
    title: `Delete "${activeCourse.title}"?`, message: 'This deletes the course and all its lessons.', confirmText: 'Delete course',
    onConfirm: () => { courseMut.remove.mutate(activeCourse.id); setSelectedCourseId(null); setSelectedLessonId(null); setConfirmModal(null); },
  });
  // Switch courses: the old lesson pick is meaningless in the new course (the
  // activeLessonId derivation self-heals to that course's default), but the
  // selection chips must be cleared explicitly.
  const selectCourse = (courseId: string) => { setSelectedCourseId(courseId); setSelectedLessonId(null); clearAll(); };
  const renameLessonPrompt = (lessonId: string, current: string) => setTextModal({
    title: 'Rename lesson', initialValue: current, confirmText: 'Rename',
    onSubmit: (title) => { courseMut.editLesson.mutate({ lessonId, patch: { title } }); setTextModal(null); },
  });
  const deleteLessonConfirm = (lessonId: string, title: string) => activeCourse && setConfirmModal({
    title: `Delete lesson "${title}"?`, confirmText: 'Delete lesson',
    onConfirm: () => {
      courseMut.removeLesson.mutate({ courseId: activeCourse.id, lessonId });
      if (selectedLessonId === lessonId) setSelectedLessonId(null);
      setConfirmModal(null);
    },
  });
  const toggleDone = () => {
    if (!activeCourse || !lesson) return;
    courseMut.progress.mutate({ courseId: activeCourse.id, lessonId: lesson.id, status: lesson.status === 'done' ? 'in_progress' : 'done' });
  };

  // On each completed agent turn: refetch the lesson so an in-place edit shows
  // without leaving the surface, AND run the model-agnostic safety net -- if an
  // edit was in flight and the on-disk result is broken (block deleted/reordered,
  // or a corrupt file that fails to fetch), auto-revert to the pre-edit snapshot.
  const prevPhaseRef = useRef(agentPhase);
  useEffect(() => {
    const prev = prevPhaseRef.current;
    prevPhaseRef.current = agentPhase;
    // Turn START (idle -> active): snapshot the current (last-good) lesson so the
    // safety net + one-step Undo target the state right before THIS turn. Taking
    // it per-turn (not once at "Ask agent") means a good turn followed by a
    // broken turn reverts only the broken turn, never losing the good one.
    if (prev === 'idle' && agentPhase !== 'idle') {
      if (lesson && lesson.id === activeLessonId) {
        setPendingUndo({ lessonId: lesson.id, lesson: JSON.parse(JSON.stringify(lesson)) as Lesson });
      }
      return;
    }
    // Turn END (active -> idle): validate the on-disk result vs the pre-turn snapshot.
    if (!shouldRefetchOnPhase(prev, agentPhase)) return;
    const snap = pendingUndo;
    if (!snap || snap.lessonId !== activeLessonId) {
      qc.invalidateQueries({ queryKey: ['lesson', workspaceId, activeLessonId] });
      return;
    }
    (async () => {
      try {
        const fresh = await getLesson(workspaceId, snap.lessonId);
        const v = validateLessonEdit(snap.lesson.blocks, fresh.blocks);
        if (!v.ok) {
          await restoreLesson(workspaceId, snap.lessonId, snap.lesson);
          showToast('error', `Reverted the agent edit: ${v.reason}.`);
        }
      } catch {
        // A corrupt file fails to fetch (500) -> restore the known-good snapshot.
        try {
          await restoreLesson(workspaceId, snap.lessonId, snap.lesson);
          showToast('error', 'Reverted a broken agent edit (the lesson file was invalid).');
        } catch { /* nothing more we can do */ }
      } finally {
        qc.invalidateQueries({ queryKey: ['lesson', workspaceId, snap.lessonId] });
      }
    })();
  }, [agentPhase, lesson, qc, workspaceId, activeLessonId, pendingUndo, showToast]);

  // --- Selection machinery (adapted from the Lesson View port) ---
  const classCountFor = useCallback((kind: string) => {
    let n = 0;
    metaMap.current.forEach((v) => { if (v.meta.kind === kind) n += 1; });
    return n || 1;
  }, []);

  const register = useCallback((id: string, el: HTMLElement | null, meta: SelMeta) => {
    if (el) metaMap.current.set(id, { el, meta });
    else metaMap.current.delete(id);
  }, []);

  const positionBar = useCallback((id: string) => {
    const el = metaMap.current.get(id)?.el;
    const bar = barRef.current;
    if (!el || !bar) return;
    const r = el.getBoundingClientRect();
    const bw = 300, bh = bar.offsetHeight || 160;
    let top = r.top - bh - 10;
    if (top < 12) top = r.bottom + 10;
    let left = r.left;
    if (left + bw > window.innerWidth - 12) left = window.innerWidth - bw - 12;
    bar.style.top = `${top}px`;
    bar.style.left = `${Math.max(12, left)}px`;
  }, []);

  const makeSel = useCallback((id: string, meta: SelMeta): Selection => ({
    id, kind: meta.kind, label: meta.label, scope: 'element', blockTitle: meta.blockTitle, classCount: classCountFor(meta.kind),
  }), [classCountFor]);

  const select = useCallback((id: string, meta: SelMeta, additive: boolean) => {
    setSels((prev) => {
      const existing = prev.find((s) => s.id === id);
      if (additive && existing) return prev.filter((s) => s.id !== id);
      if (additive) return [...prev, makeSel(id, meta)];
      return [makeSel(id, meta)];
    });
    setBarOpen(true);
  }, [makeSel]);

  const setScope = (scope: Scope) => {
    if (!active) return;
    setSels((prev) => prev.map((s) => (s.id === active.id ? { ...s, scope } : s)));
  };

  const clearAll = useCallback(() => { setSels([]); setBarOpen(false); }, []);
  const removeChip = (id: string) => {
    setSels((prev) => {
      const next = prev.filter((s) => s.id !== id);
      if (!next.length) setBarOpen(false);
      return next;
    });
  };

  // "Ask agent" from the scope bar: open the WORKSPACE dock and seed the in-place
  // edit context for the selection (RELATIVE path -- the workspace agent runs with
  // cwd = the workspace dir). The pre-edit snapshot (safety net + Undo) is taken at
  // TURN START in the phase effect, so it reflects the state right before the turn.
  const askAgent = () => {
    if (!lesson) return;
    dock.openDock();
    setSeededText({ text: buildLessonContext(lesson, sels), nonce: Date.now() });
    setBarOpen(false);
  };

  const doUndo = async () => {
    if (!pendingUndo) return;
    const lid = pendingUndo.lessonId;
    try {
      await restoreLesson(workspaceId, lid, pendingUndo.lesson);
      showToast('info', 'Reverted to the version before the agent edit.');
    } catch (e) {
      showToast('error', `Undo failed: ${(e as Error).message}`);
    } finally {
      setPendingUndo(null);
      qc.invalidateQueries({ queryKey: ['lesson', workspaceId, lid] });
    }
  };

  // Create a course via the text-input modal: a course starts with one module +
  // one empty lesson so the user lands on something they can fill (Chat or AI generate).
  const newCourse = () => setTextModal({
    title: 'New course', initialValue: 'Untitled Course', confirmText: 'Create',
    onSubmit: async (title) => {
      setTextModal(null);
      try {
        const course = await courseMut.create.mutateAsync({ title });
        setSelectedCourseId(course.id); // make the new course active immediately
        const mod = await courseMut.addModule.mutateAsync({ courseId: course.id, title: 'Module 1' });
        const created = await courseMut.createLesson.mutateAsync({ courseId: course.id, moduleId: mod.id, data: { title: 'Lesson 1' } });
        setSelectedLessonId(created.id);
      } catch { /* the mutation surfaces its own error toast */ }
    },
  });
  const newLesson = () => {
    if (!activeCourse) return;
    setTextModal({
      title: 'New lesson', initialValue: 'New lesson', confirmText: 'Create',
      onSubmit: async (title) => {
        setTextModal(null);
        try {
          let moduleId = activeCourse.modules[0]?.id;
          if (!moduleId) moduleId = (await courseMut.addModule.mutateAsync({ courseId: activeCourse.id, title: 'Module 1' })).id;
          const created = await courseMut.createLesson.mutateAsync({ courseId: activeCourse.id, moduleId, data: { title } });
          setSelectedLessonId(created.id);
        } catch { /* toast handled by the mutation */ }
      },
    });
  };

  useLayoutEffect(() => { if (barOpen && active) positionBar(active.id); }, [barOpen, active, sels, positionBar]);
  useEffect(() => {
    if (!barOpen || !active) return undefined;
    const reposition = () => positionBar(active.id);
    const scroller = scrollRef.current;
    scroller?.addEventListener('scroll', reposition, { passive: true });
    window.addEventListener('resize', reposition);
    return () => { scroller?.removeEventListener('scroll', reposition); window.removeEventListener('resize', reposition); };
  }, [barOpen, active, positionBar]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && mode !== 'present') clearAll(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mode, clearAll]);

  const ctx: SelCtxValue = {
    readOnly: mode === 'present',
    mode,
    isSelected: (id) => sels.some((s) => s.id === id),
    isHighlighted: (id) => sels.some((s) => s.scope === 'class' && s.id !== id && metaMap.current.get(id)?.meta.kind === s.kind),
    select,
    register,
  };

  const stagedContext: StagedContext[] = sels.map((s) => ({ kind: s.scope, id: s.id, title: chipLabel(s) }));
  const undoDirty = !!(pendingUndo && lesson && pendingUndo.lessonId === lesson.id
    && blocksChanged(pendingUndo.lesson.blocks, lesson.blocks));

  const doneCount = lessonOrder.filter((id) => lessonSummaries[id]?.status === 'done').length;
  const percent = lessonOrder.length ? Math.round((doneCount / lessonOrder.length) * 100) : 0;

  if (coursesLoading) {
    return <div className="flex-1 flex items-center justify-center text-body text-fg-muted">Loading...</div>;
  }
  const RING_CIRC = 2 * Math.PI * 15;
  const ringOffset = RING_CIRC * (1 - percent / 100);

  return (
    <div ref={bodyRef} className="lv-root relative flex-1 min-h-0 flex max-lg:flex-col overflow-hidden">
      <SelContext.Provider value={ctx}>
        {/* LEFT RAIL */}
        {/* Below lg the rail stacks above the page: side by side its 220px left a
            phone about 200px to read in. */}
        <aside className="w-[220px] min-w-[220px] max-lg:w-full max-lg:min-w-0 max-lg:max-h-[40%] border-r border-line max-lg:border-r-0 max-lg:border-b"
          style={{ flexShrink: 0, background: 'var(--bg-secondary)', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
          <div className="group" style={{ padding: '16px 16px 14px', borderBottom: '1px solid var(--border-default)', display: 'flex', alignItems: 'center', gap: 11 }}>
            <svg width="34" height="34" viewBox="0 0 36 36" style={{ flexShrink: 0, transform: 'rotate(-90deg)' }}>
              <circle cx="18" cy="18" r="15" fill="none" stroke="var(--border-hover)" strokeWidth={3} />
              <circle cx="18" cy="18" r="15" fill="none" stroke="var(--accent-primary)" strokeWidth={3} strokeLinecap="round" strokeDasharray={RING_CIRC} strokeDashoffset={ringOffset} />
            </svg>
            <div style={{ minWidth: 0, flex: 1 }}>
              <CourseSwitcher courses={courses} activeCourseId={activeCourse?.id ?? null} onSelect={selectCourse} onNewCourse={newCourse} />
              <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>{activeCourse ? `${percent}% complete` : 'No course yet'}</div>
            </div>
            {activeCourse && (
              <div className={`flex gap-px coarse:gap-2 shrink-0 ${HOVER_REVEAL} transition-opacity`}>
                <IconButton icon={Pencil} label="Rename course" size="sm" onClick={renameCourse} />
                <IconButton icon={Trash2} label="Delete course" size="sm" onClick={deleteCourseConfirm} />
              </div>
            )}
          </div>
          <nav style={{ flex: 1, overflowY: 'auto', padding: '10px 8px' }}>
            {(activeCourse?.modules ?? []).map((mod, mi) => (
              <div key={mod.id}>
                <div className="flex gap-1.5 min-w-0 px-2 pt-3 pb-1 text-body font-semibold text-fg">
                  <span className="shrink-0 text-fg-muted font-normal">Module {mi + 1}</span><span className="truncate" title={mod.title}>{mod.title}</span>
                </div>
                {mod.lessonIds.map((lid) => {
                  const sum: LessonSummary | undefined = lessonSummaries[lid];
                  const status: LessonStatus = sum?.status ?? 'locked';
                  const isActive = lid === activeLessonId;
                  const locked = status === 'locked';
                  return (
                    <div key={lid} className="group" style={{ position: 'relative' }}>
                      <button disabled={locked} aria-current={isActive ? 'page' : undefined}
                        className={`pr-16 coarse:pr-[100px] coarse:min-h-11 ${isActive ? 'active:opacity-70' : 'lv-navitem active:opacity-70'}`}
                        onClick={() => { if (!locked) { setSelectedLessonId(lid); clearAll(); } }}
                        style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 9, paddingTop: 7, paddingBottom: 7, paddingLeft: 9, borderRadius: 8, fontSize: 13, textAlign: 'left',
                          color: isActive ? 'var(--text-primary)' : locked ? 'var(--text-muted)' : 'var(--text-secondary)',
                          background: isActive ? 'var(--bg-tertiary)' : undefined,
                          fontWeight: isActive ? 500 : undefined,
                          cursor: locked ? 'default' : 'pointer' }}>
                        <NavIcon status={status} />
                        <span>{sum?.title ?? lid}</span>
                      </button>
                      {/* Hover-revealed with a mouse; always shown on a finger (Rule H4). */}
                      <div className={`flex gap-px coarse:gap-1 ${HOVER_REVEAL} transition-opacity`}
                        style={{ position: 'absolute', right: 5, top: '50%', transform: 'translateY(-50%)' }}>
                        <IconButton icon={Pencil} label="Rename lesson" size="sm"
                          onClick={(e) => { e.stopPropagation(); renameLessonPrompt(lid, sum?.title ?? ''); }} />
                        <IconButton icon={Trash2} label="Delete lesson" size="sm"
                          onClick={(e) => { e.stopPropagation(); deleteLessonConfirm(lid, sum?.title ?? lid); }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            ))}
            <button type="button" onClick={activeCourse ? newLesson : newCourse}
              className="lv-addbtn coarse:min-h-11 transition-transform duration-100 active:scale-[0.97]"
              style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 8, padding: 9, marginTop: 8, borderRadius: 8, fontSize: 12.5, color: 'var(--text-muted)', border: '1px dashed var(--border-hover)', textAlign: 'left', cursor: 'pointer' }}>
              <Plus className="w-3.5 h-3.5" /><span>{activeCourse ? 'New lesson' : 'New course'}</span>
            </button>
          </nav>
        </aside>

        {/* CENTER */}
        <main style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', background: 'var(--bg-primary)', overflow: 'hidden' }}>
          <div className="px-5 max-lg:px-3 gap-2" style={{ minHeight: 52, flexShrink: 0, borderBottom: '1px solid var(--border-default)', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, color: 'var(--text-muted)', minWidth: 0, overflow: 'hidden', whiteSpace: 'nowrap' }}>
              <span>{activeCourse?.title ?? 'Lessons'}</span>
              {lesson && <><span style={{ opacity: .4 }}>/</span><span style={{ color: 'var(--text-secondary)' }}>{lesson.title}</span></>}
            </div>
            <div className="flex flex-wrap justify-end items-center gap-2 py-1">
              {lesson && (
                <div className="flex items-center gap-0.5 p-0.5 rounded-lg border border-line bg-surface">
                  {(['read', 'present'] as const).map((m) => {
                    const on = mode === m && m !== 'present';
                    return (
                      <button key={m} type="button" onClick={() => setMode(m)} aria-pressed={on}
                        className={`px-3 py-1 rounded-md text-cap font-medium capitalize coarse:min-h-11 transition-press duration-100 active:scale-[0.97] ${on ? 'bg-surface-2 text-fg' : 'text-fg-muted hover:text-fg'}`}>
                        {m}
                      </button>
                    );
                  })}
                </div>
              )}
              {lesson && (
                <>
                  <button type="button" onClick={toggleDone}
                    title={lesson.status === 'done' ? 'Mark as in progress' : 'Mark this lesson done'}
                    className={`inline-flex items-center gap-1 px-2 py-1 rounded text-cap font-medium coarse:min-h-11 transition-press duration-100 active:scale-[0.97] ${lesson.status === 'done' ? 'text-ok' : 'text-fg-2 hover:text-fg hover:bg-surface-2'}`}>
                    <Check className="w-3.5 h-3.5" />{lesson.status === 'done' ? 'Done' : 'Mark done'}
                  </button>
                  <IconButton icon={Pencil} label="Rename lesson" size="sm" onClick={() => renameLessonPrompt(lesson.id, lesson.title)} />
                  <IconButton icon={Trash2} label="Delete lesson" size="sm" onClick={() => deleteLessonConfirm(lesson.id, lesson.title)} />
                </>
              )}
              {undoDirty && (
                <Button variant="secondary" size="sm" onClick={doUndo} title="Revert the last agent edit">
                  Undo agent edit
                </Button>
              )}
              {/* Workspace/lesson chat (the editor): the dockable AgentDock on the workspace-agent socket. */}
              <Button variant="ghost" size="sm" icon={MessageSquare} onClick={dock.toggleOpen} pressed={dock.open} title="Toggle the lesson chat (edits this workspace)">
                Chat
              </Button>
              {/* General chat (project-wide): the global ChatPanel, distinct from the lesson dock. */}
              <IconButton icon={MessagesSquare} label="Open the general (project-wide) chat" size="sm" onClick={() => openChatPanel()} />
            </div>
          </div>
          <div ref={scrollRef} className="lv-scroll" onClick={(e) => { if (!(e.target as HTMLElement).closest('[data-kind]')) clearAll(); }}
            style={{ flex: 1, overflowY: 'auto', padding: '44px 32px 120px' }}>
            {lessonError ? (
              <div className="flex flex-col items-center justify-center gap-2 p-8 text-center">
                <div className="text-body font-medium text-err">Could not load this lesson.</div>
                <div className="max-w-md text-cap text-fg-muted">
                  {(lessonErrorObj as Error)?.message || 'The lesson file may be corrupt (e.g. an incomplete agent edit). Try Undo, or restore a snapshot.'}
                </div>
              </div>
            ) : lesson ? (
              <article style={{ maxWidth: 720, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 26 }}>
                <header style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  {lesson.eyebrow && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11, color: 'var(--accent-primary)', fontWeight: 600, letterSpacing: '.06em', textTransform: 'uppercase' }}>
                      <span style={{ width: 6, height: 6, borderRadius: '50%', background: 'var(--accent-primary)' }} />{lesson.eyebrow}
                    </div>
                  )}
                  <h1 style={{ fontFamily: 'var(--lv-serif)', fontSize: 40, lineHeight: 1.12, fontWeight: 600, color: 'var(--text-primary)', margin: 0, letterSpacing: '-.01em' }}>{lesson.title}</h1>
                  {lesson.meta && lesson.meta.length > 0 && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 14, fontSize: 12.5, color: 'var(--text-muted)' }}>
                      {lesson.meta.map((m, i) => <span key={m} style={{ display: 'flex', gap: 14 }}>{i > 0 && <span style={{ opacity: .4 }}>/</span>}{m}</span>)}
                    </div>
                  )}
                </header>
                <LessonBlocks blocks={lesson.blocks} authoring={authoring} runtimeCall={lessonRuntime} workspaceId={workspaceId} />
                {mode === 'read' && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginTop: 6 }}>
                    <button type="button" onClick={() => setAddMenuOpen(true)}
                      className="self-start inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-cap font-medium coarse:min-h-11 text-fg-2 border border-dashed border-line-strong hover:text-fg hover:bg-surface-2 transition-press duration-100 active:scale-[0.97]">
                      <Plus className="w-3.5 h-3.5" />Add block
                    </button>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <input
                        value={genPrompt}
                        onChange={(e) => setGenPrompt(e.target.value)}
                        onKeyDown={(e) => { if (e.key === 'Enter') submitGenerate(); }}
                        disabled={generating}
                        placeholder={lesson.blocks.length === 0 ? 'Describe this lesson and let AI draft it...' : 'Add more with AI (e.g. "add a quiz on X")...'}
                        className="flex-1 min-w-0 px-3 py-2 rounded-md text-body coarse:text-lead coarse:min-h-11 bg-surface border border-line text-fg placeholder:text-fg-muted focus:outline-none focus:border-[var(--border-focus)] disabled:opacity-60"
                      />
                      <Button variant="secondary" icon={Sparkles} onClick={submitGenerate} disabled={generating || !genPrompt.trim()} className="shrink-0">
                        {generating ? 'Generating...' : 'Generate'}
                      </Button>
                    </div>
                  </div>
                )}
              </article>
            ) : !activeCourse ? (
              <div className="flex flex-col items-center justify-center gap-3 p-8 text-center">
                <div className="text-note text-fg-2">No lessons yet.</div>
                <div className="max-w-md text-cap text-fg-muted">
                  Create a course to get started, then draft lessons with the <span className="font-medium text-fg-2">Generate</span> box (e.g. "add a quiz on X") or the workspace <span className="font-medium text-fg-2">Chat</span>. Both edit the lesson's JSON blocks, so changes appear here in place.
                </div>
                <Button variant="primary" icon={Plus} onClick={newCourse} disabled={courseMut.create.isPending}>
                  {courseMut.create.isPending ? 'Creating...' : 'New course'}
                </Button>
              </div>
            ) : (
              <div className="flex items-center justify-center text-body text-fg-muted">Loading lesson...</div>
            )}
          </div>
        </main>

        {/* WORKSPACE/LESSON AGENT DOCK (reused, live, workspace-scoped) */}
        {dock.open && (
          <AgentDock
            dock={dock}
            workspaceId={workspaceId}
            surfaceSize={surfaceSize}
            seededText={seededText}
            onSeededConsumed={() => setSeededText(null)}
            stagedContext={stagedContext}
            onClearContext={removeChip}
            transformOutgoing={groundOutgoing}
          />
        )}
      </SelContext.Provider>

      {barOpen && active && mode !== 'present' && (
        <ScopeBar ref={barRef} sel={active} onScope={setScope} onAsk={askAgent} />
      )}
      {mode === 'present' && lesson && <LessonPresent lesson={lesson} onExit={() => setMode('read')} runtimeCall={lessonRuntime} workspaceId={workspaceId} />}

      {/* --- Authoring modals (Phase 3) --- */}
      {editingBlock && (
        <BlockEditModal
          block={editingBlock.block}
          kind={editingBlock.kind}
          workspaceId={workspaceId}
          onSave={saveBlock}
          onClose={() => setEditingBlock(null)}
        />
      )}
      {addMenuOpen && (
        <AddBlockMenu
          onPick={(kind) => { setAddMenuOpen(false); setEditingBlock({ kind }); }}
          onClose={() => setAddMenuOpen(false)}
        />
      )}
      {textModal && (
        <TextInputModal
          title={textModal.title}
          label={textModal.label}
          initialValue={textModal.initialValue}
          confirmText={textModal.confirmText}
          onSubmit={textModal.onSubmit}
          onClose={() => setTextModal(null)}
        />
      )}
      {confirmModal && (
        <ConfirmDialog
          title={confirmModal.title}
          message={confirmModal.message}
          confirmText={confirmModal.confirmText}
          onConfirm={confirmModal.onConfirm}
          onClose={() => setConfirmModal(null)}
        />
      )}
    </div>
  );
}

function NavIcon({ status }: { status: LessonStatus }) {
  if (status === 'done') {
    return <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="var(--accent-primary)" strokeWidth={2.2} style={{ flexShrink: 0 }}><path d="M20 6L9 17l-5-5" /></svg>;
  }
  if (status === 'in_progress') {
    return <svg width="15" height="15" viewBox="0 0 24 24" fill="none" style={{ flexShrink: 0 }}><circle cx="12" cy="12" r="4" fill="var(--accent-primary)" /><circle cx="12" cy="12" r="9" stroke="var(--lv-ring)" strokeWidth={1.5} /></svg>;
  }
  return <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="var(--text-muted)" strokeWidth={2} style={{ flexShrink: 0 }}><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></svg>;
}

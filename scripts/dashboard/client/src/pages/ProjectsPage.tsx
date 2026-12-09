import { useState, useEffect, useRef } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  Play, Plus, Power, PowerOff, FolderPlus, X, Filter,
  ChevronLeft, ChevronRight, Rows3, LayoutGrid, SlidersHorizontal, Check,
} from 'lucide-react';
import {
  useTasks, useRunTask, useAbortTask, useUpdateTask,
  useDeleteTask, useDeleteTaskPermanently, useMoveTask,
} from '../hooks/useTasks';
import {
  useProjects, useCreateProject, useUpdateProject, usePauseProject,
  useResumeProject, useRunProject, useDeleteProject,
} from '../hooks/useProjects';
import { useTaskFiltering } from '../hooks/useTaskFiltering';
import { useIsMobile } from '../hooks/useIsMobile';
import { FilterModal } from '../components/FilterPanel';
import { getDisplayName, getTaskLink } from '../lib/format';
import { StatusGlyph, PriorityText } from '../components/tasks/TaskStatus';
import { Segmented } from '../components/tasks/Segmented';
import { ViewSwitch } from '../components/tasks/ViewSwitch';
import { StatusFilterPills } from '../components/StatusFilterPills';
import { useConfirm } from '../contexts/confirm-context-value';
import { Button } from '../components/ui/Button';
import { IconButton } from '../components/ui/IconButton';
import { Icon } from '../components/ui/Icon';
import { Input, Select } from '../components/ui/Field';
import { OverflowMenu } from '../components/ui/OverflowMenu';
import { ProjectTaskRow, ProjectTaskControls } from '../components/projects/ProjectTaskRow';
import { useBoardScroll } from '../components/projects/useBoardScroll';
import BottomSheet from '../components/ui/BottomSheet';
import { STATUS_FILTERS } from '../lib/status-ui';
import {
  projectActions, type ProjectHandlers, type ProjectTaskHandlers,
} from '../components/projects/project-actions';
import type { TaskSummary, Project } from '../lib/types';

// --- Sort ---

type SortBy = 'default' | 'priority' | 'status' | 'name-asc' | 'name-desc'
  | 'date-created-desc' | 'date-created-asc' | 'date-updated-desc' | 'date-updated-asc';

const PRIORITY_ORDER: Record<string, number> = { High: 0, Medium: 1 };
const STATUS_SORT_ORDER: Record<string, number> = {
  'In Progress': 0, 'Evaluating': 1, 'Pending': 2,
  'Paused': 3, 'Failed': 4, 'Completed': 5, 'Cancelled': 6,
};

function sortTaskList(tasks: TaskSummary[], by: SortBy): TaskSummary[] {
  if (by === 'default') return tasks;
  return [...tasks].sort((a, b) => {
    if (by === 'priority')          return (PRIORITY_ORDER[a.priority ?? ''] ?? 99) - (PRIORITY_ORDER[b.priority ?? ''] ?? 99);
    if (by === 'status')            return (STATUS_SORT_ORDER[a.status] ?? 99) - (STATUS_SORT_ORDER[b.status] ?? 99);
    if (by === 'name-asc')          return a.name.localeCompare(b.name);
    if (by === 'name-desc')         return b.name.localeCompare(a.name);
    if (by === 'date-created-desc') return (b.createdAt ?? '').localeCompare(a.createdAt ?? '');
    if (by === 'date-created-asc')  return (a.createdAt ?? '').localeCompare(b.createdAt ?? '');
    if (by === 'date-updated-desc') return (b.updatedAt ?? '').localeCompare(a.updatedAt ?? '');
    if (by === 'date-updated-asc')  return (a.updatedAt ?? '').localeCompare(b.updatedAt ?? '');
    return 0;
  });
}


/** The phone sheet's sort choices (the desktop select offers the full list). */
const MOBILE_SORTS: Array<{ value: SortBy; label: string }> = [
  { value: 'default', label: 'Default' },
  { value: 'priority', label: 'Priority' },
  { value: 'status', label: 'Status' },
  { value: 'name-asc', label: 'A-Z' },
  { value: 'name-desc', label: 'Z-A' },
  { value: 'date-updated-desc', label: 'Recent' },
];

// --- Board task views (desktop) ---
// Run / Stop and the "..." overflow are always visible: they were an icon cluster
// revealed only on hover (Rule H4), which no finger on a touch laptop could reach.

function dragProps(task: TaskSummary) {
  return {
    draggable: task.status !== 'In Progress',
    onDragStart: (e: React.DragEvent<HTMLDivElement>) => {
      if (task.status === 'In Progress') { e.preventDefault(); return; }
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', task.name);
      e.currentTarget.style.opacity = '0.5';
    },
    onDragEnd: (e: React.DragEvent<HTMLDivElement>) => { e.currentTarget.style.opacity = '1'; },
  };
}

interface BoardTaskProps {
  task: TaskSummary;
  moveTargets: string[];
  handlers: ProjectTaskHandlers;
}

/** Eval result as a word in its colour, not a tinted chip. */
function EvalText({ value }: { value: string }) {
  const tone = value === 'passed' ? 'text-ok' : value === 'failed' ? 'text-err' : 'text-warn';
  return <span className={tone}>eval {value}</span>;
}

/** "Medium · daily · role · eval passed": priority a word, machine values mono. */
function TaskMeta({ task }: { task: TaskSummary }) {
  const parts: Array<[string, React.ReactNode]> = [];
  if (task.priority) parts.push(['p', <PriorityText priority={task.priority} />]);
  if (task.schedule) parts.push(['s', <span className="font-mono" title={task.schedule}>{task.schedule}</span>]);
  if (task.role) parts.push(['r', <span title={task.role}>{task.role}</span>]);
  if (task.evaluationStatus) parts.push(['e', <EvalText value={task.evaluationStatus} />]);
  if (parts.length === 0) return null;
  return (
    <div className="truncate text-cap text-fg-muted mt-0.5">
      {parts.map(([k, node], i) => <span key={k}>{i > 0 && ' · '}{node}</span>)}
    </div>
  );
}

// Calm board items: the status is the glyph (its word is the glyph's label and
// the row's title), no coloured left border, no tint.
function TaskCard({ task, moveTargets, handlers }: BoardTaskProps) {
  const name = task.title || getDisplayName(task.name);
  const link = getTaskLink(task.name);

  return (
    <div
      className="rounded-lg border border-line bg-surface p-2.5 hover:bg-surface-2 transition-colors cursor-grab active:cursor-grabbing"
      {...dragProps(task)}
    >
      <div className="flex items-start gap-2">
        <span className="mt-0.5"><StatusGlyph status={task.status} /></span>
        <div className="flex-1 min-w-0">
          <Link to={link} className="text-body font-medium text-fg hover:underline underline-offset-2 line-clamp-2" title={name}>
            {name}
          </Link>
          <TaskMeta task={task} />
          {task.snippet && (
            <p className="text-cap text-fg-muted line-clamp-2 mt-1">{task.snippet}</p>
          )}
        </div>
        <ProjectTaskControls task={task} name={name} moveTargets={moveTargets} handlers={handlers} />
      </div>
    </div>
  );
}

function CompactTaskRow({ task, moveTargets, handlers }: BoardTaskProps) {
  const name = task.title || getDisplayName(task.name);
  const link = getTaskLink(task.name);
  return (
    <div
      className="py-1.5 px-1.5 rounded-md hover:bg-surface-2 transition-colors cursor-grab active:cursor-grabbing"
      {...dragProps(task)}
    >
      <div className="flex items-start gap-2">
        <span className="mt-0.5"><StatusGlyph status={task.status} /></span>
        <div className="flex-1 min-w-0">
          <Link to={link} className="text-body text-fg leading-snug hover:underline underline-offset-2 line-clamp-2" title={name}>
            {name}
          </Link>
          <TaskMeta task={task} />
        </div>
        <ProjectTaskControls task={task} name={name} moveTargets={moveTargets} handlers={handlers} />
      </div>
    </div>
  );
}

/** "6 pending · 4 completed": counts per status, each as glyph + number + word for AT. */
function StatusCounts({ counts, className = '' }: { counts: Record<string, number>; className?: string }) {
  const entries = Object.entries(counts).filter(([, v]) => v > 0);
  if (entries.length === 0) return null;
  return (
    <span className={`flex items-center gap-2 min-w-0 overflow-hidden ${className}`}>
      {entries.map(([status, n]) => {
        return (
          <span key={status} className="flex items-center gap-1 shrink-0 font-mono tabular-nums text-mini text-fg-muted" title={`${n} ${status}`}>
            <StatusGlyph status={status} />{n}
          </span>
        );
      })}
    </span>
  );
}

/** A disabled project says so in words, not only by dimming (TASKS-39, house rule C3). */
function OffWord() {
  return <span className="shrink-0 inline-flex items-center gap-1 text-cap text-fg-2"><Icon icon={PowerOff} size="xs" />Off</span>;
}

// --- ProjectColumn ---
// Receives task and project action handlers from the parent instead of creating its own.

function ProjectColumn({ project, tasks, allProjects, viewMode, projectHandlers, makeTaskHandlers }: {
  project: Project;
  tasks: TaskSummary[];
  allProjects: Project[];
  viewMode: 'compact' | 'cards';
  projectHandlers: ProjectHandlers;
  makeTaskHandlers: (task: TaskSummary) => ProjectTaskHandlers;
}) {
  const [dragOver, setDragOver] = useState(false);
  const moveMutation = useMoveTask();
  const navigate = useNavigate();

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    const taskName = e.dataTransfer.getData('text/plain');
    if (!taskName) return;
    const taskProject = taskName.includes('/') ? taskName.substring(0, taskName.indexOf('/')) : 'General';
    if (taskProject === project.name) return;
    moveMutation.mutate({ name: taskName, targetProject: project.name });
  };

  const counts: Record<string, number> = {};
  for (const t of tasks) { counts[t.status] = (counts[t.status] || 0) + 1; }

  return (
    <div
      className={`relative flex-shrink-0 w-[calc(100vw-48px)] sm:w-[300px] flex flex-col max-h-full rounded-xl border bg-surface transition-colors ${!project.enabled ? 'opacity-60' : ''} ${dragOver ? 'border-accent ring-1 ring-accent' : 'border-line'}`}
      onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; setDragOver(true); }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragOver(false); }}
      onDrop={handleDrop}
    >
      {/* Column header: the name as written (no forced uppercase), mono count. */}
      <div className="flex items-center gap-2 pl-3 pr-1.5 pt-2 pb-1">
        <h3 className="text-body font-semibold text-fg truncate shrink-0 max-w-[45%]" title={project.name}>{project.name}</h3>
        <span className="font-mono tabular-nums text-cap text-fg-muted">{tasks.length}</span>
        {!project.enabled && <OffWord />}
        {/* The counts give way first (clipped), so the project name stays readable. */}
        <StatusCounts counts={counts} />
        <div className="flex-1" />
        <div className="flex items-center shrink-0">
          <IconButton icon={Plus} size="sm" label={`New task in ${project.name}`}
            onClick={() => navigate(`/tasks/new?project=${encodeURIComponent(project.name)}`)} />
          <IconButton icon={project.enabled ? Power : PowerOff} size="sm"
            label={project.enabled ? `Disable project ${project.name}` : `Enable project ${project.name}`}
            onClick={projectHandlers.onToggle} />
          <OverflowMenu label={project.name} size="sm" panelClassName="w-48" actions={projectActions(project, projectHandlers)} />
        </div>
      </div>

      {/* Drag-drop indicator banner */}
      {dragOver && (
        <div className="mx-2 mb-1 px-2 py-1.5 rounded-md bg-surface-2 text-center text-cap text-fg-2 font-medium">
          Move to {project.name}
        </div>
      )}

      {/* Task list */}
      <div className={`flex-1 overflow-y-auto p-2 ${viewMode === 'compact' ? 'space-y-0' : 'space-y-2'} min-h-0`}>
        {tasks.length === 0 && (
          <div className="text-center text-fg-muted text-body py-8">No tasks</div>
        )}
        {tasks.map(task => {
          const props = {
            key: task.name,
            task,
            moveTargets: allProjects.filter(p => p.name !== task.project).map(p => p.name),
            handlers: makeTaskHandlers(task),
          };
          return viewMode === 'compact' ? <CompactTaskRow {...props} /> : <TaskCard {...props} />;
        })}
      </div>
    </div>
  );
}

// --- Mobile components ---

/** "12 tasks · 6 pending · 4 completed": every count spelled, no colour dots. */
function countSummary(project: Project): string {
  const parts = [`${project.taskCount} task${project.taskCount !== 1 ? 's' : ''}`];
  for (const [status, n] of Object.entries(project.statusCounts || {})) {
    if (n > 0) parts.push(`${n} ${status.toLowerCase()}`);
  }
  return parts.join(' · ');
}

/**
 * Overview card. The whole card opens the project tab -- through the name
 * button, whose `after:` layer stretches over the card -- and Run All sits
 * above that layer as its own 44px target.
 */
function MobileProjectCard({ project, onSelect, onRunAll }: {
  project: Project;
  onSelect: () => void;
  onRunAll: () => void;
}) {
  return (
    <div className={`relative rounded-xl border border-line bg-surface p-3 flex flex-col gap-2 ${!project.enabled ? 'opacity-60' : ''}`}>
      <div className="flex items-center justify-between gap-1">
        <button
          type="button"
          onClick={onSelect}
          aria-label={`Open project ${project.name}`}
          className="min-w-0 text-left text-body font-semibold text-fg after:absolute after:inset-0 after:rounded-xl after:content-[''] focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:outline-accent active:opacity-70"
        >
          <span className="block truncate" title={project.name}>{project.name}</span>
        </button>
        {!project.enabled && <OffWord />}
      </div>
      <span className="text-cap text-fg-muted">{countSummary(project)}</span>
      {project.taskCount === 0 && <span className="text-cap text-fg-muted">No tasks yet</span>}
      {project.taskCount > 0 && (
        <div className="relative z-sticky mt-auto">
          <Button size="sm" variant="ghost" fullWidth icon={Play} aria-label={`Run all tasks in ${project.name}`} onClick={onRunAll}>
            Run all
          </Button>
        </div>
      )}
    </div>
  );
}

// --- New project input ---

function NewProjectInput({ show, name, setName, onCreate, onCancel, isPending, placeholder }: {
  show: boolean;
  name: string;
  setName: (v: string) => void;
  onCreate: () => void;
  onCancel: () => void;
  isPending: boolean;
  placeholder: string;
}) {
  if (!show) return null;
  return (
    <div className="rounded-xl border border-line bg-surface p-3 flex items-center gap-2 shrink-0">
      <div className="flex-1 min-w-0">
        <Input
          type="text"
          aria-label="Project name"
          value={name}
          onChange={e => setName(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') onCreate(); if (e.key === 'Escape') onCancel(); }}
          placeholder={placeholder}
          autoFocus
        />
      </div>
      <Button variant="primary" onClick={onCreate} disabled={!name.trim()} loading={isPending}>Create</Button>
      <IconButton icon={X} label="Cancel new project" onClick={onCancel} />
    </div>
  );
}

// --- Main page ---

export default function ProjectsPage() {
  const { data: projects, isLoading: projectsLoading } = useProjects();
  const { data: tasks, isLoading: tasksLoading } = useTasks();
  const createProjectMut = useCreateProject();
  const updateProjectMut = useUpdateProject();
  const pauseProjectMut = usePauseProject();
  const resumeProjectMut = useResumeProject();
  const runProjectMut = useRunProject();
  const deleteProjectMut = useDeleteProject();
  const runTaskMut = useRunTask();
  const abortTaskMut = useAbortTask();
  const updateTaskMut = useUpdateTask();
  const deleteTaskMut = useDeleteTask();
  const deletePermanentlyTaskMut = useDeleteTaskPermanently();
  const moveTaskMut = useMoveTask();
  const confirm = useConfirm();
  const navigate = useNavigate();

  const isMobile = useIsMobile();
  const [showNewProject, setShowNewProject] = useState(false);
  const [newProjectName, setNewProjectName] = useState('');
  const [showFilterModal, setShowFilterModal] = useState(false);
  const [quickStatus, setQuickStatus] = useState('All');
  const [viewMode, setViewMode] = useState<'compact' | 'cards'>('compact');
  const [sortBy, setSortBy] = useState<SortBy>(() => (localStorage.getItem('projects.sortBy') as SortBy) || 'default');
  const { scrollRef, canScrollLeft, canScrollRight, scrollBy } = useBoardScroll();

  // Mobile-only state
  const [mobileTab, setMobileTab] = useState<string>(() => localStorage.getItem('projects.mobileTab') || 'overview');
  const [mobileQuickStatus, setMobileQuickStatus] = useState('All');
  const [mobileSheetOpen, setMobileSheetOpen] = useState(false);
  // The current chip is scrolled into view, so a saved tab far along the row is not hidden.
  const activeChipRef = useRef<HTMLButtonElement>(null);
  useEffect(() => { activeChipRef.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }, [mobileTab, isMobile]);

  // Prompt templates are not tasks: /tasks, the sidebar and the server's
  // project counts all leave them out, so the board does too. Counting them
  // here made PROMPTS read 71 on the board and "6 tasks" on its card (TASKS-20).
  const allTasks = (tasks || []).filter(t => t.type !== 'prompt');
  const { filters, updateFilters, clearFilters, filteredTasks, isFiltering, filterCount } = useTaskFiltering(allTasks);

  const isLoading = projectsLoading || tasksLoading;

  // A refusal (bad name, duplicate) keeps the field open with the server's
  // sentence in a toast (useCreateProject); only a success closes it.
  const handleCreateProject = () => {
    if (!newProjectName.trim()) return;
    createProjectMut.mutate(newProjectName.trim(), {
      onSuccess: () => { setNewProjectName(''); setShowNewProject(false); },
    });
  };

  const cancelNewProject = () => { setShowNewProject(false); setNewProjectName(''); };

  const changeSort = (v: SortBy) => { setSortBy(v); localStorage.setItem('projects.sortBy', v); };

  // Centralized task action handler factory: the phone rows and both board views use it.
  const makeTaskHandlers = (task: TaskSummary): ProjectTaskHandlers => ({
    onOpen: () => navigate(getTaskLink(task.name)),
    onRun: () => runTaskMut.mutate(task.name),
    onAbort: () => { void (async () => {
      if (await confirm({
        title: `Stop ${task.name}?`,
        message: 'The running agent session is aborted where it stands.',
        confirmLabel: 'Stop',
      })) abortTaskMut.mutate(task.name);
    })(); },
    onPause: () => updateTaskMut.mutate({ name: task.name, data: { status: 'Paused' } }),
    onArchive: () => { void (async () => {
      if (await confirm({
        title: `Archive "${getDisplayName(task.name)}"?`,
        message: 'The task moves out of the active list. You can still find it in the archive.',
        confirmLabel: 'Archive',
      })) deleteTaskMut.mutate(task.name);
    })(); },
    onDeletePermanently: () => { void (async () => {
      if (await confirm({
        title: `Permanently delete "${getDisplayName(task.name)}"?`,
        message: 'This removes the task file from TASKS/ and cannot be undone.',
        confirmLabel: 'Delete',
      })) deletePermanentlyTaskMut.mutate(task.name);
    })(); },
    onDuplicate: () => navigate(`/tasks/new?duplicate=${encodeURIComponent(task.name)}`),
    onMove: (targetProject: string) => moveTaskMut.mutate({ name: task.name, targetProject }),
  });

  // One project handler factory for the board column menu and the phone tab menu.
  const makeProjectHandlers = (project: Project): ProjectHandlers => ({
    onRunAll: () => runProjectMut.mutate(project.name),
    onPauseAll: () => pauseProjectMut.mutate(project.name),
    onResumeAll: () => resumeProjectMut.mutate(project.name),
    onToggle: () => updateProjectMut.mutate({ name: project.name, data: { enabled: !project.enabled } }),
    onDelete: () => { void (async () => {
      if (await confirm({
        title: `Delete project "${project.name}"?`,
        message: 'Tasks must be moved out first -- the delete fails while any remain.',
        confirmLabel: 'Delete',
      })) deleteProjectMut.mutate(project.name);
    })(); },
  });

  // Apply quick status filter on top of advanced filters
  const displayTasks = quickStatus === 'All' ? filteredTasks : filteredTasks.filter(t => t.status === quickStatus);

  // Group display tasks by project
  const tasksByProject = displayTasks.reduce((acc, task) => {
    const project = task.project || 'General';
    if (!acc[project]) acc[project] = [];
    acc[project].push(task);
    return acc;
  }, {} as Record<string, TaskSummary[]>);

  // Sort projects by order
  const sortedProjects = [...(projects || [])].sort((a, b) => a.order - b.order);

  // Hide empty project columns when filtering
  const anyFilterActive = isFiltering || quickStatus !== 'All';
  const visibleProjects = anyFilterActive
    ? sortedProjects.filter(p => (tasksByProject[p.name] || []).length > 0)
    : sortedProjects;
  const hiddenProjectCount = sortedProjects.length - visibleProjects.length;

  // ---- MOBILE LAYOUT ----
  if (isMobile) {
    const activeProject = sortedProjects.find(p => p.name === mobileTab);
    const resolvedTab = activeProject ? mobileTab : 'overview';

    const switchTab = (tab: string) => {
      setMobileTab(tab);
      setMobileQuickStatus('All');
      localStorage.setItem('projects.mobileTab', tab);
    };

    const mobileTasksByProject = filteredTasks.reduce((acc, task) => {
      const proj = task.project || 'General';
      if (!acc[proj]) acc[proj] = [];
      acc[proj].push(task);
      return acc;
    }, {} as Record<string, TaskSummary[]>);

    const projectTasks = resolvedTab !== 'overview' && activeProject
      ? sortTaskList(mobileTasksByProject[activeProject.name] || [], sortBy)
      : [];

    const filteredProjectTasks = mobileQuickStatus === 'All'
      ? projectTasks
      : projectTasks.filter(t => t.status === mobileQuickStatus);

    // ONE scrolling row of project chips (TASKS-08): wrapped, eleven projects
    // took four rows and pushed every task off the first screen. The row is its
    // own horizontal scroller, so the document never scrolls sideways. Each chip
    // is 44px on a finger with the square hit layer WebKit's rounded test needs;
    // the current one is neutral, not filled (house rule C1).
    const CHIP = "relative before:absolute before:content-[''] before:-inset-px inline-flex items-center shrink-0 h-8 coarse:min-h-11 px-3.5 rounded-full border text-body whitespace-nowrap transition-press active:scale-[0.97]";
    const chipState = (on: boolean) => on ? 'bg-surface-2 text-fg border-line-strong font-medium' : 'border-transparent text-fg-2 hover:bg-surface-2';
    const statusCounts = projectTasks.reduce((acc, t) => { acc[t.status] = (acc[t.status] || 0) + 1; return acc; }, {} as Record<string, number>);
    const sortLabel = MOBILE_SORTS.find(o => o.value === sortBy)?.label ?? 'Default';

    return (
      <div className="flex flex-col min-w-0 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h1 className="text-heading font-semibold">Projects</h1>
          <Button variant="ghost" icon={Plus} onClick={() => setShowNewProject(true)} aria-label="New project">New</Button>
        </div>
        <ViewSwitch current="board" full />

        <nav aria-label="Projects" className="flex gap-1.5 overflow-x-auto overscroll-x-contain [scrollbar-width:none] -mx-1 px-1">
          {[{ id: 'overview', label: 'Overview' }, ...sortedProjects.map(p => ({ id: p.name, label: p.name }))].map(tab => (
            <button
              key={tab.id}
              ref={resolvedTab === tab.id ? activeChipRef : undefined}
              type="button"
              onClick={() => switchTab(tab.id)}
              aria-current={resolvedTab === tab.id ? 'page' : undefined}
              className={`${CHIP} ${chipState(resolvedTab === tab.id)}`}
            >
              {tab.label}
            </button>
          ))}
        </nav>

        <NewProjectInput show={showNewProject} name={newProjectName} setName={setNewProjectName} onCreate={handleCreateProject}
          onCancel={cancelNewProject} isPending={createProjectMut.isPending} placeholder="Project name" />

        {/* Tab content */}
        <div>
          {resolvedTab === 'overview' ? (
            <div>
              <div className="mb-3 text-cap text-fg-muted">
                {sortedProjects.length} project{sortedProjects.length !== 1 ? 's' : ''}
              </div>
              {isLoading && (
                <div className="grid grid-cols-2 gap-3">
                  {[1, 2, 3, 4].map(i => <div key={i} className="skeleton h-[130px] rounded-xl" />)}
                </div>
              )}
              {!isLoading && sortedProjects.length === 0 && (
                <div className="text-center py-12">
                  <Icon icon={FolderPlus} size="lg" className="text-fg-muted mx-auto mb-3" />
                  <p className="text-fg-2 text-note mb-1">No projects yet</p>
                  <p className="text-fg-muted text-body">Tap New to create one</p>
                </div>
              )}
              <div className="grid grid-cols-2 gap-3 pb-4">
                {sortedProjects.map(project => (
                  <MobileProjectCard key={project.name} project={project} onSelect={() => switchTab(project.name)}
                    onRunAll={() => runProjectMut.mutate(project.name)} />
                ))}
              </div>
            </div>
          ) : activeProject ? (
            <div>
              {/* Project tab header, ONE line: name, Off, count, the filter chip
                  and the project menu. Status and sort live in a sheet, as on
                  /tasks, so the rows start on the first screen (TASKS-08). */}
              <div className="flex items-center gap-2 mb-2 min-w-0">
                <h2 className="text-title text-fg truncate min-w-0" title={activeProject.name}>{activeProject.name}</h2>
                {!activeProject.enabled && <OffWord />}
                <span className="text-cap text-fg-muted font-mono tabular-nums shrink-0">{projectTasks.length}</span>
                <div className="flex-1" />
                <button
                  type="button"
                  onClick={() => setMobileSheetOpen(true)}
                  aria-label={`Filter and sort: ${mobileQuickStatus}, by ${sortLabel}`}
                  className={`${CHIP} gap-1.5 ${chipState(mobileQuickStatus !== 'All')}`}
                >
                  <Icon icon={SlidersHorizontal} size="sm" />
                  {mobileQuickStatus}
                  <span className="font-mono tabular-nums text-fg-muted">{filteredProjectTasks.length}</span>
                </button>
                <OverflowMenu label={activeProject.name} panelClassName="w-52"
                  actions={projectActions(activeProject, makeProjectHandlers(activeProject))} />
              </div>

              {/* Task rows */}
              {isLoading && <div className="space-y-[3px]">{[1, 2, 3].map(i => <div key={i} className="skeleton h-14 rounded-lg" />)}</div>}
              {filteredProjectTasks.length > 0 && (
                <div className="rounded-xl border border-line bg-surface overflow-hidden">
                  {filteredProjectTasks.map(task => (
                    <ProjectTaskRow
                      key={task.name}
                      task={task}
                      moveTargets={sortedProjects.filter(p => p.name !== task.project).map(p => p.name)}
                      handlers={makeTaskHandlers(task)}
                    />
                  ))}
                </div>
              )}
              {!isLoading && filteredProjectTasks.length === 0 && (
                <div className="py-8 text-center text-body text-fg-muted">No tasks</div>
              )}

              <Link to={`/tasks/new?project=${encodeURIComponent(activeProject.name)}`}
                className="mt-3 w-full flex items-center justify-center gap-2 h-12 rounded-xl border border-dashed border-line-strong text-fg-2 text-body transition-press active:scale-[0.97]">
                <Icon icon={Plus} /> New task in {activeProject.name}
              </Link>

              {mobileSheetOpen && (
                <BottomSheet label="Filter and sort tasks" onClose={() => setMobileSheetOpen(false)}>
                  <div className="space-y-4">
                    <div className="flex items-center justify-between">
                      <h2 className="text-title">Filter and sort</h2>
                      <Button variant="ghost" onClick={() => setMobileSheetOpen(false)}>Close</Button>
                    </div>
                    <div role="radiogroup" aria-label="Status" className="rounded-xl border border-line bg-surface divide-y divide-line">
                      {STATUS_FILTERS.map(s => {
                        const n = s === 'All' ? projectTasks.length : (statusCounts[s] ?? 0);
                        return (
                          <button
                            key={s}
                            type="button"
                            role="radio"
                            aria-checked={mobileQuickStatus === s}
                            onClick={() => { setMobileQuickStatus(s); setMobileSheetOpen(false); }}
                            className="w-full flex items-center justify-between gap-2 px-4 min-h-12 text-left text-note active:bg-surface-2"
                          >
                            <span className={mobileQuickStatus === s ? 'text-fg font-medium' : 'text-fg-2'}>{s}</span>
                            <span className="flex items-center gap-2">
                              <span className="font-mono tabular-nums text-cap text-fg-muted">{n}</span>
                              {mobileQuickStatus === s && <Icon icon={Check} size="sm" className="text-fg" />}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                    <Select aria-label="Sort tasks" value={sortBy} onChange={e => changeSort(e.target.value as SortBy)}>
                      {MOBILE_SORTS.map(o => <option key={o.value} value={o.value}>Sort: {o.label}</option>)}
                    </Select>
                  </div>
                </BottomSheet>
              )}
            </div>
          ) : null}
        </div>
      </div>
    );
  }

  // ---- DESKTOP LAYOUT ----
  return (
    <div className="h-full flex flex-col min-w-0">
      {/* Header: large title; one accent action (New project). */}
      <div className="flex items-center justify-between gap-3 mb-4 flex-wrap">
        <div className="flex items-center gap-3 min-w-0">
          <h1 className="text-heading font-semibold">Projects</h1>
          {isFiltering && filterCount > 0 && (
            <span className="text-cap text-fg-muted font-mono tabular-nums">{filteredTasks.length} of {allTasks.length} tasks</span>
          )}
          {anyFilterActive && hiddenProjectCount > 0 && (
            <Button variant="ghost" size="sm" onClick={() => { clearFilters(); setQuickStatus('All'); }}>
              {hiddenProjectCount} project{hiddenProjectCount !== 1 ? 's' : ''} hidden -- show all
            </Button>
          )}
        </div>
        <div className="flex items-center gap-2 flex-wrap justify-end">
          <ViewSwitch current="board" />
          <Segmented
            label="Board density"
            value={viewMode}
            onChange={setViewMode}
            options={[
              { value: 'cards', label: 'Cards', icon: LayoutGrid },
              { value: 'compact', label: 'Compact', icon: Rows3 },
            ]}
          />
          <div className="w-48">
            <Select aria-label="Sort tasks" value={sortBy} onChange={e => changeSort(e.target.value as SortBy)}>
              <option value="default">Default order</option>
              <option value="priority">By priority</option>
              <option value="status">By status</option>
              <option value="name-asc">Name A-Z</option>
              <option value="name-desc">Name Z-A</option>
              <option value="date-created-desc">Newest first</option>
              <option value="date-created-asc">Oldest first</option>
              <option value="date-updated-desc">Recently modified</option>
              <option value="date-updated-asc">Least recently modified</option>
            </Select>
          </div>
          <Button variant="ghost" icon={Filter} onClick={() => setShowFilterModal(true)}
            aria-label={filterCount > 0 ? `Filters, ${filterCount} active` : 'Filters'}>
            Filters
            {filterCount > 0 && (
              <span className="inline-flex items-center justify-center min-w-5 h-5 px-1 rounded-full bg-surface-2 text-fg font-mono text-mini">{filterCount}</span>
            )}
          </Button>
          <Button variant="primary" icon={FolderPlus} onClick={() => setShowNewProject(true)}>New project</Button>
        </div>
      </div>

      {/* Quick status filters */}
      <StatusFilterPills
        active={quickStatus}
        onChange={setQuickStatus}
        counts={filteredTasks.reduce((acc, t) => { acc[t.status] = (acc[t.status] || 0) + 1; return acc; }, {} as Record<string, number>)}
        className="pb-1 mb-3"
      />

      {/* New project form */}
      {showNewProject && (
        <div className="mb-4">
          <NewProjectInput show name={newProjectName} setName={setNewProjectName} onCreate={handleCreateProject}
            onCancel={cancelNewProject} isPending={createProjectMut.isPending}
            placeholder="Project name (e.g. WORK, PERSONAL, SCHOOL)" />
        </div>
      )}

      {/* Kanban board */}
      <div className="flex-1 min-h-0">
        {isLoading && (
          <div className="flex gap-4 overflow-x-auto h-full">
            {[1, 2, 3].map(i => (
              <div key={i} className="flex-shrink-0 w-[300px] rounded-xl border border-line bg-surface p-4">
                <div className="skeleton h-5 w-24 mb-3" />
                <div className="space-y-2">
                  <div className="skeleton h-20 w-full rounded-lg" />
                  <div className="skeleton h-20 w-full rounded-lg" />
                  <div className="skeleton h-20 w-full rounded-lg" />
                </div>
              </div>
            ))}
          </div>
        )}

        {!isLoading && (
          <div className="relative h-full">
            {/* Wrapped, not positioned directly: a primitive's own `relative` beats a caller's `absolute`. */}
            {canScrollLeft && (
              <div className="hidden md:block absolute left-0 top-1/2 -translate-y-1/2 z-sticky">
                <IconButton icon={ChevronLeft} variant="secondary" label="Scroll projects left" onClick={() => scrollBy(-320)} />
              </div>
            )}
            {canScrollRight && (
              <div className="hidden md:block absolute right-0 top-1/2 -translate-y-1/2 z-sticky">
                <IconButton icon={ChevronRight} variant="secondary" label="Scroll projects right" onClick={() => scrollBy(320)} />
              </div>
            )}

            <div ref={scrollRef} className="flex gap-4 overflow-x-auto h-full pb-4">
              {visibleProjects.map(project => (
                <ProjectColumn
                  key={project.name}
                  project={project}
                  tasks={sortTaskList(tasksByProject[project.name] || [], sortBy)}
                  allProjects={sortedProjects}
                  viewMode={viewMode}
                  projectHandlers={makeProjectHandlers(project)}
                  makeTaskHandlers={makeTaskHandlers}
                />
              ))}

              {sortedProjects.length === 0 && (
                <div className="flex-1 flex items-center justify-center">
                  <div className="text-center">
                    <Icon icon={FolderPlus} size="lg" className="text-fg-muted mx-auto mb-3" />
                    <p className="text-fg-2 text-note mb-2">No projects yet</p>
                    <p className="text-fg-muted text-body mb-4">Create your first project to organize tasks</p>
                    <Button onClick={() => setShowNewProject(true)}>Create project</Button>
                  </div>
                </div>
              )}

              {sortedProjects.length > 0 && visibleProjects.length === 0 && anyFilterActive && (
                <div className="flex-1 flex items-center justify-center">
                  <div className="text-center">
                    <Icon icon={Filter} size="lg" className="text-fg-muted mx-auto mb-3" />
                    <p className="text-fg-2 text-note mb-2">No projects match current filters</p>
                    <Button onClick={() => { clearFilters(); setQuickStatus('All'); }}>Clear filters</Button>
                  </div>
                </div>
              )}

              {visibleProjects.length > 0 && (
                <button type="button" onClick={() => setShowNewProject(true)}
                  className="flex-shrink-0 w-[300px] flex items-center justify-center rounded-xl border border-dashed border-line-strong hover:bg-surface-2 cursor-pointer transition-press group min-h-[200px] active:scale-[0.97]">
                  <span className="text-center">
                    <Icon icon={Plus} size="lg" className="text-fg-muted group-hover:text-fg-2 mx-auto mb-2 transition-colors" />
                    <span className="text-body text-fg-muted group-hover:text-fg-2 transition-colors">Add project</span>
                  </span>
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      <FilterModal isOpen={showFilterModal} onClose={() => setShowFilterModal(false)} tasks={allTasks}
        filters={filters} filterCount={filterCount} onUpdateFilters={updateFilters} onClearFilters={clearFilters} />
    </div>
  );
}

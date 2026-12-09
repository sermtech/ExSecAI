import { useState, useEffect, lazy, Suspense, useCallback, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { useKeyboardNav } from '../hooks/useKeyboardNav';
import { useIsMobile, useIsCompact } from '../hooks/useIsMobile';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useSchedule, useSchedulerStatus, useStartScheduler, useStopScheduler, useReloadScheduler } from '../hooks/useEvents';
import { useUpdateTask, useTasks } from '../hooks/useTasks';
import { useProjects, serverRefusalText } from '../hooks/useProjects';
import { runTask, createTask, createGoogleEvent, deleteGoogleEvent, updateGoogleEvent } from '../lib/api';
import { scheduleGroup, type ScheduleGroup } from '../lib/schedule-utils';
import { useScheduleViewPrefs } from '../hooks/useScheduleViewPrefs';
import { useCalendarsConfig, useGoogleCalendarEvents, useUpdateCalendarsConfig, useSyncCalendars } from '../hooks/useCalendarLayers';
import type { CalendarsConfig, CalendarLayer } from '../lib/types/calendar';
import type { GoogleEventPopoverData } from '../components/schedule/CalendarView';
import ScheduleViewToggle from '../components/schedule/ScheduleViewToggle';
import ScheduleAgenda from '../components/schedule/ScheduleAgenda';
import CreateEventModal from '../components/schedule/CreateEventModal';
import EditGoogleEventModal from '../components/schedule/EditGoogleEventModal';
import CalendarLayerPanel from '../components/schedule/CalendarLayerPanel';
import AddCalendarModal from '../components/schedule/AddCalendarModal';
import ScheduleEntryRow from '../components/schedule/ScheduleEntryRow';
import EditScheduleDialog from '../components/schedule/EditScheduleDialog';
import { Button } from '../components/ui/Button';
import { IconButton } from '../components/ui/IconButton';
import { Select } from '../components/ui/Field';
import { RefreshCw, Plus, Layers } from 'lucide-react';
import { SSEStatusDot } from '../components/SSEStatusDot';
import { useConfirm } from '../contexts/confirm-context-value';
import { getTaskLink, getDisplayName } from '../lib/format';

const CalendarView = lazy(() => import('../components/schedule/CalendarView'));

/** Entries by the frequency their schedule's FIELDS describe (`lib/schedule-utils#scheduleGroup`). */
function groupByFrequency<T extends { schedule: string }>(entries: T[]): Partial<Record<ScheduleGroup, T[]>> {
  const groups: Partial<Record<ScheduleGroup, T[]>> = {};
  for (const entry of entries) {
    const group = scheduleGroup(entry.schedule);
    (groups[group] ??= []).push(entry);
  }
  return groups;
}

// Group keys stay as they were (they order the list); the heading is sentence case.
const groupHeading = (g: string) => g.charAt(0) + g.slice(1).toLowerCase();

const groupOrder: ScheduleGroup[] = ['Every Few Minutes', 'Hourly', 'Daily', 'Weekly', 'Monthly', 'Other'];

export default function SchedulePage() {
  const { data: schedule, isLoading, sseConnected, sseLastUpdate } = useSchedule();
  const { data: schedulerStatus } = useSchedulerStatus();
  const { data: projects } = useProjects();
  const { data: tasks } = useTasks();
  const updateMutation = useUpdateTask();
  const startMutation = useStartScheduler();
  const stopMutation = useStopScheduler();
  const reloadMutation = useReloadScheduler();
  const { viewMode, calendarView, setViewMode, setCalendarView } = useScheduleViewPrefs();
  const [projectFilter, setProjectFilter] = useState(() => {
    try {
      return localStorage.getItem('schedule.projectFilter') || 'All';
    } catch { return 'All'; }
  });
  useEffect(() => {
    try { localStorage.setItem('schedule.projectFilter', projectFilter); } catch { /* ignore */ }
  }, [projectFilter]);
  const [showCreate, setShowCreate] = useState(false);
  const [createDate, setCreateDate] = useState<Date | undefined>();
  const [showAddCalendar, setShowAddCalendar] = useState(false);
  const [editGoogleEvent, setEditGoogleEvent] = useState<GoogleEventPopoverData | null>(null);
  const [prefillEvent, setPrefillEvent] = useState<GoogleEventPopoverData | null>(null);
  const [showLayerPanel, setShowLayerPanel] = useState(() => {
    try {
      return localStorage.getItem('schedule.layerPanelOpen') === 'true';
    } catch { return false; }
  });
  const [viewRange, setViewRange] = useState<{ start: string; end: string } | null>(null);
  // The task whose recurrence the popover's Edit opened (B-056).
  const [editingTask, setEditingTask] = useState<string | null>(null);
  const qc = useQueryClient();
  const navigate = useNavigate();
  const confirm = useConfirm();

  // Calendar layers
  const { data: calendarsConfig } = useCalendarsConfig();
  const updateConfigMutation = useUpdateCalendarsConfig();
  const syncMutation = useSyncCalendars();
  const { data: googleEvents } = useGoogleCalendarEvents(
    viewRange?.start ?? null,
    viewRange?.end ?? null,
  );

  useEffect(() => {
    try { localStorage.setItem('schedule.layerPanelOpen', String(showLayerPanel)); } catch { /* ignore */ }
  }, [showLayerPanel]);

  const runMutation = useMutation({
    mutationFn: runTask,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['schedule'] });
    },
  });

  const isSchedulerEnabled = schedulerStatus?.enabled ?? false;
  const jobCount = schedulerStatus?.jobs?.length ?? 0;

  // The schedule snapshot is its own query: refreshing only ['tasks'] (what
  // useUpdateTask does) left the row on "Enable" until the stream caught up,
  // and never when the stream was down (TASKS-14).
  const handleToggle = useCallback((taskName: string, currentlyEnabled: boolean) => {
    const newStatus = currentlyEnabled ? 'Paused' : 'Pending';
    updateMutation.mutate({ name: taskName, data: { status: newStatus } }, {
      onSuccess: () => { qc.invalidateQueries({ queryKey: ['schedule'] }); },
    });
  }, [updateMutation, qc]);

  const handleSchedulerToggle = () => {
    if (isSchedulerEnabled) {
      stopMutation.mutate();
    } else {
      startMutation.mutate();
    }
  };

  const handleReload = () => {
    reloadMutation.mutate();
  };

  const handleRunNow = useCallback((taskName: string) => {
    runMutation.mutate(taskName);
  }, [runMutation]);

  // Edit opens the existing recurrence editor for that task (it did nothing
  // before 2026-10-27).
  const handleEditSchedule = useCallback((taskName: string) => {
    setEditingTask(taskName);
  }, []);

  const saveSchedule = (taskName: string, scheduleStr: string) => {
    updateMutation.mutate({ name: taskName, data: { schedule: scheduleStr } }, {
      onSuccess: () => { qc.invalidateQueries({ queryKey: ['schedule'] }); setEditingTask(null); },
    });
  };

  const removeSchedule = async (taskName: string) => {
    if (!await confirm({
      title: `Stop repeating ${taskName.replace(/\.md$/, '')}?`,
      message: 'Its Schedule line is cleared, so it no longer runs on its own. The task itself stays.',
      confirmLabel: 'Remove schedule',
    })) return;
    saveSchedule(taskName, '');
  };

  const handleCalendarCreateTask = useCallback((date: Date) => {
    setCreateDate(date);
    setShowCreate(true);
  }, []);

  // The file holds what the user chose and nothing else: it used to add
  // `Priority: High`, `Agent: admin-assistant`, a stock description and an
  // output.md deliverable nobody picked (TASKS-04). The modal has already
  // refused a schedule the scheduler cannot read.
  const handleCreateTaskSubmit = async (taskName: string, scheduleStr: string, description: string) => {
    const taskContent = `# ${taskName}\n\nStatus: Pending\nSchedule: ${scheduleStr}\n`
      + (description ? `\n## Description\n${description}\n` : '');
    try {
      await createTask({ name: taskName.toLowerCase().replace(/\s+/g, '-') + '.md', content: taskContent });
    } catch (err) {
      throw new Error(serverRefusalText(err as Error));
    }
    qc.invalidateQueries({ queryKey: ['schedule'] });
    qc.invalidateQueries({ queryKey: ['tasks'] });
  };

  const handleCreateGoogleEvent = async (data: {
    account: string;
    calendarId: string;
    summary: string;
    start: string;
    end: string;
    description?: string;
    location?: string;
  }) => {
    await createGoogleEvent(data);
    qc.invalidateQueries({ queryKey: ['google-calendar-events'] });
  };

  // Deleting a Google event is not undoable from here, so it asks first
  // (it deleted on the first click before 2026-10-27).
  const handleDeleteGoogleEvent = useCallback(async (eventId: string, account: string, calendarId: string) => {
    if (!await confirm({
      title: 'Delete this Google Calendar event?',
      message: `It is removed from ${account}'s calendar for everyone invited.`,
      confirmLabel: 'Delete',
    })) return;
    await deleteGoogleEvent(eventId, account, calendarId);
    qc.invalidateQueries({ queryKey: ['google-calendar-events'] });
  }, [qc, confirm]);

  const handleEditGoogleEvent = useCallback((event: GoogleEventPopoverData) => {
    setEditGoogleEvent(event);
  }, []);

  const handleCreateTaskFromEvent = useCallback((event: GoogleEventPopoverData) => {
    setPrefillEvent(event);
    setCreateDate(new Date(event.start));
    setShowCreate(true);
  }, []);

  const handleUpdateGoogleEvent = async (eventId: string, data: {
    account: string;
    calendarId: string;
    summary?: string;
    start?: string;
    end?: string;
    description?: string;
    location?: string;
  }) => {
    await updateGoogleEvent(eventId, data);
    qc.invalidateQueries({ queryKey: ['google-calendar-events'] });
  };

  const handleDatesChange = useCallback((start: Date, end: Date) => {
    setViewRange({ start: start.toISOString(), end: end.toISOString() });
  }, []);

  // Layer management
  const handleToggleLayer = useCallback((layerId: string, visible: boolean) => {
    if (!calendarsConfig) return;
    const updated: CalendarsConfig = {
      ...calendarsConfig,
      layers: calendarsConfig.layers.map(l =>
        l.id === layerId ? { ...l, visible } : l
      ),
    };
    updateConfigMutation.mutate(updated);
  }, [calendarsConfig, updateConfigMutation]);

  const handleRemoveLayer = useCallback((layerId: string) => {
    if (!calendarsConfig) return;
    const updated: CalendarsConfig = {
      ...calendarsConfig,
      layers: calendarsConfig.layers.filter(l => l.id !== layerId),
    };
    updateConfigMutation.mutate(updated);
  }, [calendarsConfig, updateConfigMutation]);

  const handleToggleAutoSync = useCallback((enabled: boolean) => {
    if (!calendarsConfig) return;
    const updated: CalendarsConfig = { ...calendarsConfig, autoSyncEnabled: enabled };
    updateConfigMutation.mutate(updated);
  }, [calendarsConfig, updateConfigMutation]);

  const handleAddLayers = useCallback((newLayers: CalendarLayer[]) => {
    if (!calendarsConfig) return;
    const updated: CalendarsConfig = {
      ...calendarsConfig,
      layers: [...calendarsConfig.layers, ...newLayers],
    };
    updateConfigMutation.mutate(updated);
  }, [calendarsConfig, updateConfigMutation]);

  // A task's title (its `# heading`), so rows and calendar events read as the
  // task and not as its path ("PROMPTS/prompt-..."; TASKS-21, TASKS-25).
  const titles = useMemo(() => new Map((tasks ?? []).map(t => [t.name, t.title])), [tasks]);

  // Enrich schedule entries with scheduler job data
  const enrichedSchedule = schedule?.map(entry => {
    const job = schedulerStatus?.jobs?.find(j => j.taskName === entry.taskName);
    return {
      ...entry,
      title: titles.get(entry.taskName) || getDisplayName(entry.taskName),
      lastFired: job?.lastFired || entry.lastFired,
      isRunning: job?.isRunning ?? false,
      cronExpr: job?.cronExpr,
      jobState: job?.state,
      parseError: job?.parseError,
      gate: job?.gate,
      lastGateAt: job?.lastGateAt,
      lastGateResult: job?.lastGateResult,
      gateError: job?.gateError,
    };
  });

  // Filter by project
  const filteredSchedule = useMemo(() =>
    enrichedSchedule?.filter(e =>
      projectFilter === 'All' || e.project === projectFilter
    ),
    [enrichedSchedule, projectFilter],
  );

  const groups = useMemo(() =>
    filteredSchedule ? groupByFrequency(filteredSchedule) : {},
    [filteredSchedule],
  );
  const isMobile = useIsMobile();
  // Below lg the calendar is a week strip and agenda (decision D4, TASKS-10).
  const isCompact = useIsCompact();

  // Flat list of schedule entries for keyboard nav (list view only)
  const flatEntries = useMemo(() => {
    if (viewMode !== 'list') return [];
    const result: typeof filteredSchedule = [];
    for (const groupName of groupOrder) {
      const entries = groups[groupName];
      if (entries && entries.length > 0) result.push(...entries);
    }
    return result;
  }, [groups, viewMode]);

  const { highlightedIndex } = useKeyboardNav({
    itemCount: flatEntries.length,
    // Enter OPENS the task (behaviour change 2026-10-27: it used to RUN it,
    // which made a keyboard confirm-key a launch key). Run keeps its button.
    onSelect: (idx) => {
      const entry = flatEntries[idx];
      if (entry) navigate(getTaskLink(entry.taskName));
    },
    disabled: isMobile || viewMode !== 'list',
    resetDeps: [projectFilter, viewMode],
  });
  return (
    <div className="space-y-5">
      {/* Below lg both halves of the header wrap. Held on one line the right
          half measured 628px against a 390px viewport, and the shell clips
          rather than scrolls, so Create/Layers/the project filter were gone. */}
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div className="flex items-baseline gap-3 flex-wrap min-w-0">
          <div className="flex items-center gap-2">
            <h1 className="text-heading font-semibold">Schedule</h1>
            <SSEStatusDot connected={sseConnected} lastUpdate={sseLastUpdate} />
          </div>
          <span className="text-body text-fg-muted">
            {isSchedulerEnabled && <>{jobCount} active {jobCount === 1 ? 'job' : 'jobs'} · </>}
            {schedule?.length || 0} recurring tasks
          </span>
        </div>
        <div className="flex items-center gap-2 flex-wrap min-w-0">
          {/* The scheduler's on/off: a switch with its state as a word. */}
          <button
            type="button"
            aria-pressed={isSchedulerEnabled}
            onClick={handleSchedulerToggle}
            disabled={startMutation.isPending || stopMutation.isPending}
            title={isSchedulerEnabled ? 'Scheduler is running -- pause it' : 'Scheduler is paused -- start it'}
            className="relative before:absolute before:content-[''] before:-inset-px inline-flex items-center gap-2 h-8 coarse:min-h-11 px-2 rounded-md text-body text-fg-2 hover:bg-surface-2 disabled:opacity-50 active:scale-[0.97] transition-press"
          >
            Scheduler
            <span aria-hidden="true" className={`relative inline-block w-8 h-[18px] rounded-full border transition-colors ${isSchedulerEnabled ? 'bg-ok border-ok' : 'bg-surface-2 border-line-strong'}`}>
              <span className={`absolute top-[2px] w-3 h-3 rounded-full transition-[left] ${isSchedulerEnabled ? 'left-[16px] bg-bg' : 'left-[2px] bg-fg-muted'}`} />
            </span>
            <span className={isSchedulerEnabled ? 'text-fg font-medium' : 'text-fg-muted'}>{isSchedulerEnabled ? 'Active' : 'Paused'}</span>
          </button>
          {isSchedulerEnabled && (
            <IconButton
              icon={RefreshCw}
              label="Reload all scheduled jobs"
              onClick={handleReload}
              disabled={reloadMutation.isPending}
              className={reloadMutation.isPending ? '[&_svg]:animate-spin' : undefined}
            />
          )}
          <ScheduleViewToggle viewMode={viewMode} onToggle={setViewMode} />
          {viewMode === 'calendar' && (
            <Button
              variant="ghost"
              pressed={showLayerPanel}
              icon={Layers}
              onClick={() => setShowLayerPanel(p => !p)}
              title="Toggle calendar layers"
            >
              Layers
            </Button>
          )}
          {projects && projects.length > 1 && (
            <div className="w-44 min-w-0 max-w-full">
              <Select
                aria-label="Filter by project"
                value={projectFilter}
                onChange={e => setProjectFilter(e.target.value)}
              >
                <option value="All">All projects</option>
                {projects.map(p => (
                  <option key={p.name} value={p.name}>{p.name}</option>
                ))}
              </Select>
            </div>
          )}
          <Button
            variant="primary"
            icon={Plus}
            onClick={() => { setCreateDate(undefined); setShowCreate(true); }}
          >
            New
          </Button>
        </div>
      </div>

      {isLoading && Array.from({ length: 3 }).map((_, i) => <div key={i} className="skeleton h-24 w-full rounded-lg" />)}

      {viewMode === 'calendar' ? (
        <div className="flex flex-col lg:flex-row gap-4">
          {showLayerPanel && (
            <CalendarLayerPanel
              config={calendarsConfig}
              isSyncing={syncMutation.isPending}
              onToggleLayer={handleToggleLayer}
              onSync={() => syncMutation.mutate()}
              onToggleAutoSync={handleToggleAutoSync}
              onAddCalendar={() => setShowAddCalendar(true)}
              onRemoveLayer={handleRemoveLayer}
            />
          )}
          <div className="flex-1 min-w-0">
            {isCompact ? (
              <ScheduleAgenda
                entries={filteredSchedule}
                googleEvents={googleEvents}
                layers={calendarsConfig?.layers}
                onRunNow={handleRunNow}
                onToggle={handleToggle}
                onEditSchedule={handleEditSchedule}
                onDeleteGoogleEvent={handleDeleteGoogleEvent}
                onEditGoogleEvent={handleEditGoogleEvent}
                onCreateTaskFromEvent={handleCreateTaskFromEvent}
                onDatesChange={handleDatesChange}
              />
            ) : (
            <Suspense fallback={<div className="skeleton h-[600px] w-full rounded-lg" />}>
              <CalendarView
                entries={filteredSchedule}
                googleEvents={googleEvents}
                layers={calendarsConfig?.layers}
                initialView={calendarView}
                onViewChange={setCalendarView}
                onRunNow={handleRunNow}
                onToggle={handleToggle}
                onEditSchedule={handleEditSchedule}
                onCreateTask={handleCalendarCreateTask}
                onDeleteGoogleEvent={handleDeleteGoogleEvent}
                onEditGoogleEvent={handleEditGoogleEvent}
                onCreateTaskFromEvent={handleCreateTaskFromEvent}
                onDatesChange={handleDatesChange}
              />
            </Suspense>
            )}
          </div>
        </div>
      ) : (
        <>
          {(() => {
            let flatIdx = 0;
            return groupOrder.map(groupName => {
            const entries = groups[groupName];
            if (!entries || entries.length === 0) return null;
            return (
              <div key={groupName}>
                <h2 className="text-body font-semibold text-fg mb-2 flex items-baseline gap-2">
                  {groupHeading(groupName)}
                  <span className="font-mono tabular-nums text-cap font-normal text-fg-muted">{entries.length}</span>
                </h2>
                <div className="rounded-xl border border-line bg-surface divide-y divide-line">
                  {entries.map((entry, i) => {
                    const navIdx = flatIdx++;
                    return (
                      <ScheduleEntryRow
                        key={i}
                        entry={entry}
                        navIndex={navIdx}
                        highlighted={highlightedIndex === navIdx}
                        runDisabled={runMutation.isPending}
                        onToggle={handleToggle}
                        onRun={handleRunNow}
                      />
                    );
                  })}
                </div>
              </div>
            );
          });
          })()}

          {schedule && schedule.length === 0 && (
            <div className="rounded-xl border border-line bg-surface p-8 text-center text-fg-2">
              <p>No recurring tasks configured</p>
              <p className="text-body mt-2">Create a recurring task to automate periodic work.</p>
            </div>
          )}
        </>
      )}

      {showCreate && (
        <CreateEventModal
          defaultDate={createDate}
          prefillFromEvent={prefillEvent ?? undefined}
          googleLayers={calendarsConfig?.layers}
          onClose={() => { setShowCreate(false); setPrefillEvent(null); }}
          onSubmit={handleCreateTaskSubmit}
          onCreateGoogleEvent={handleCreateGoogleEvent}
        />
      )}

      {showAddCalendar && (
        <AddCalendarModal
          existingLayerIds={calendarsConfig?.layers.map(l => l.id) || []}
          onClose={() => setShowAddCalendar(false)}
          onAdd={handleAddLayers}
        />
      )}

      {editingTask && (
        <EditScheduleDialog
          taskName={editingTask}
          schedule={schedule?.find(e => e.taskName === editingTask)?.schedule}
          onSave={(sch) => saveSchedule(editingTask, sch)}
          onRemove={() => { void removeSchedule(editingTask); }}
          onClose={() => setEditingTask(null)}
        />
      )}

      {editGoogleEvent && (
        <EditGoogleEventModal
          event={editGoogleEvent}
          onClose={() => setEditGoogleEvent(null)}
          onSubmit={handleUpdateGoogleEvent}
        />
      )}
    </div>
  );
}

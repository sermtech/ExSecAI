import { useMemo } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';
import { useStatus, useSchedule, useActivities, useSchedulerStatus } from '../hooks/useEvents';
import { useTasks } from '../hooks/useTasks';
import { useRalphLoops } from '../hooks/useRalphLoops';
import { useAutomations } from '../hooks/useAutomations';
import { useNow } from '../hooks/useNow';
import HeartbeatMonitor from '../components/HeartbeatMonitor';
import ServicesPanel from '../components/ServicesPanel';
import DashboardStrip from '../components/DashboardStrip';
import { HomeSection } from '../components/home/HomeSection';
import { NeedsYouSection } from '../components/home/NeedsYouSection';
import { RunningSection } from '../components/home/RunningSection';
import { NextSection } from '../components/home/NextSection';
import { DoneRecentlySection } from '../components/home/DoneRecentlySection';
import { HOME_LIST } from '../components/home/home-ui';
import {
  collectNeedsYou, fromQuery, homeConnection, runningTasks, runningThreads, sourceState, taskTitles, titleFor,
} from '../components/home/home-model';
import { useAllWorkspaceThreads } from '../components/home/useAllWorkspaceThreads';

/**
 * The bench (`/bench`): the agent sections that were Home until 2026-10-28,
 * moved here unchanged when Home became the owner's day ("Today",
 * `DashboardPage.tsx`; spec docs/plans/2026-10-28-home-today.md D9). Today keeps
 * one Agents line that links here. A greeting-free title, ONE sentence, then
 * what needs you, what is running and the system on the left; what is next and
 * what was done on the right. One column when two do not fit.
 *
 * Every section states a fact only from data it has (`home-model.ts#sourceState`):
 * skeletons while loading, "Not loaded" when its source failed. Whether the
 * data can be trusted at all is said ONCE, at the top (`homeConnection`, from
 * the 5s status poll): server never reached = a notice and no sections; status
 * poll failing over loaded data = "Updated Ns ago - reconnecting".
 *
 * LAYOUT (DESIGN-SYSTEM rule A3): the page root is the `@container`, so the two
 * columns follow the width the page actually has -- the docked chat panel and a
 * 1024px window both used to overlap them. Two columns need ~880px (a readable
 * Needs-you title beside the 340px right column); below that it is one column.
 * Nothing under the root renders a `position: fixed` layer in place (the
 * Services editor, menus and sheets portal to body).
 *
 * `/bench?services=open` (the status island's Services link) opens the
 * Services list and scrolls to it -- once the sections above it have their
 * data, so the scroll is not undone by content arriving above it.
 */
export default function BenchPage() {
  const statusQ = useStatus();
  const activitiesQ = useActivities(10);
  const scheduleQ = useSchedule();
  const schedulerQ = useSchedulerStatus();
  const tasksQ = useTasks();
  const loopsQ = useRalphLoops();
  const automationsQ = useAutomations();
  const threadsQ = useAllWorkspaceThreads();
  const now = useNow(60_000);

  const status = statusQ.data;
  const tasks = tasksQ.data;
  const loops = loopsQ.data;
  const automations = automationsQ.data;
  const { threads } = threadsQ;

  const src = {
    tasks: fromQuery(tasksQ),
    automations: fromQuery(automationsQ),
    threads: { loaded: !threadsQ.isLoading && !threadsQ.isError, failed: Boolean(threadsQ.isError) },
    loops: fromQuery(loopsQ),
    schedule: fromQuery(scheduleQ),
    activity: fromQuery(activitiesQ),
  };
  const needsState = sourceState(src.tasks, src.automations, src.threads);
  const runningState = sourceState(src.tasks, src.loops, src.threads);
  const nextState = sourceState(src.schedule);
  const doneState = sourceState(src.activity);
  const connection = homeConnection(
    { hasData: status !== undefined, isError: Boolean(statusQ.isError), updatedAt: statusQ.dataUpdatedAt ?? 0 },
    [
      { name: 'tasks', ...src.tasks }, { name: 'automations', ...src.automations }, { name: 'threads', ...src.threads },
      { name: 'Ralph loops', ...src.loops }, { name: 'the schedule', ...src.schedule }, { name: 'recent activity', ...src.activity },
    ],
  );

  const needs = useMemo(
    () => collectNeedsYou({ tasks: tasks ?? [], threads, automations: automations ?? [] }),
    [tasks, threads, automations],
  );
  const titles = useMemo(() => taskTitles(tasks ?? []), [tasks]);

  const runningTaskList = runningTasks(tasks ?? []);
  const runningLoops = (loops ?? []).filter(l => l.status === 'running');
  const workingThreads = runningThreads(threads);
  const taskCount = status?.taskCounts.inProgress ?? runningTaskList.length;

  const nextEntry = (scheduleQ.data ?? []).find(e => e.enabled && e.nextRun);
  const next = nextEntry?.nextRun ? { name: titleFor(nextEntry.taskName, titles), at: nextEntry.nextRun } : null;

  const summaryState = sourceState(src.tasks, src.automations, src.threads, src.loops, src.schedule);
  const summary = summaryState === 'ready'
    ? { needs: needs.length, running: taskCount + runningLoops.length + workingThreads.length, next }
    : null;

  // Hold the scroll request until the sections above Services stop growing.
  const settled = [needsState, runningState, nextState, doneState].every(s => s !== 'loading');
  const [params] = useSearchParams();
  const location = useLocation();
  const servicesRequest = params.get('services') === 'open' && settled ? location.key : null;

  return (
    <div className="@container mx-auto w-full max-w-[1040px] lg:pt-4 space-y-6 lg:space-y-8">
      <DashboardStrip
        title="The bench"
        status={status}
        tasks={tasks}
        summary={summary}
        summaryState={summaryState}
        connection={connection}
        now={new Date(now)}
      />

      {/* Never reached: the notice above is the whole page, so nothing below can read as an all-clear. */}
      {connection.kind !== 'down' && (
        <div data-home-grid className="flex flex-col gap-6 @min-[880px]:grid @min-[880px]:grid-cols-[minmax(0,1fr)_340px] @min-[880px]:gap-12">
          <div className="flex flex-col gap-6 min-w-0">
            <NeedsYouSection items={needs} state={needsState} pendingCount={status?.taskCounts.pending} />
            <RunningSection state={runningState} taskCount={taskCount} tasks={runningTaskList} loops={runningLoops} threads={workingThreads} />
            <HomeSection title="System">
              <div className={HOME_LIST}>
                <HeartbeatMonitor />
                <ServicesPanel openRequest={servicesRequest} />
              </div>
            </HomeSection>
          </div>

          <div className="flex flex-col gap-6 min-w-0">
            <NextSection
              state={nextState}
              entries={scheduleQ.data}
              titles={titles}
              schedulerOn={schedulerQ.isError ? undefined : schedulerQ.data?.enabled}
              now={now}
            />
            <DoneRecentlySection state={doneState} activities={activitiesQ.data} titles={titles} now={now} />
          </div>
        </div>
      )}
    </div>
  );
}

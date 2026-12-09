import { useMemo, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Flag } from 'lucide-react';
import { Icon } from '../ui/Icon';
import { ASIDE_LINK } from './home-ui';
import {
  fromQuery, runningTasks, runningThreads, sourceState, taskTitles, titleFor, whenPhrase,
  type SectionState,
} from './home-model';
import { useAllWorkspaceThreads } from './useAllWorkspaceThreads';
import { useNeedsYou } from './useNeedsYou';
import { useStatus, useSchedule } from '../../hooks/useEvents';
import { useTasks } from '../../hooks/useTasks';
import { useRalphLoops } from '../../hooks/useRalphLoops';
import { summarizeStrip } from '../../lib/dashboard-strip';

/**
 * The bench in one line (spec D9): what needs you, what is running, what is
 * next and today's spend, then a link to `/bench`, where the full sections are.
 * The counts come from the same definitions the bench uses
 * (`home-model.ts#collectNeedsYou`, `runningTasks`, `runningThreads`) and the
 * spend from `/api/status` via `summarizeStrip`, as the bench's facts line.
 * Its running dot is the ONE pulse on Today (calm rule C2), and only when
 * something is running. A fact whose data has not arrived is a skeleton, and
 * one whose source failed says "not loaded" -- never a zero it does not know.
 */
export function AgentsLine({ now }: { now: number }) {
  const statusQ = useStatus();
  const scheduleQ = useSchedule();
  const tasksQ = useTasks();
  const loopsQ = useRalphLoops();
  const threadsQ = useAllWorkspaceThreads();

  const tasks = tasksQ.data;
  const { threads } = threadsQ;
  const threadsSrc = { loaded: !threadsQ.isLoading && !threadsQ.isError, failed: Boolean(threadsQ.isError) };
  const runningState = sourceState(fromQuery(tasksQ), fromQuery(loopsQ), threadsSrc);
  const nextState = sourceState(fromQuery(scheduleQ));

  const { count: needs, state: needsState } = useNeedsYou();
  const running = (statusQ.data?.taskCounts.inProgress ?? runningTasks(tasks ?? []).length)
    + (loopsQ.data ?? []).filter((l) => l.status === 'running').length
    + runningThreads(threads).length;
  const nextEntry = (scheduleQ.data ?? []).find((e) => e.enabled && e.nextRun);
  const titles = useMemo(() => taskTitles(tasks ?? []), [tasks]);
  const spent = statusQ.data ? summarizeStrip(statusQ.data, tasks ?? []).spentToday : null;

  return (
    <div
      role="group"
      aria-label="Agents"
      className="flex flex-wrap items-center gap-x-4 gap-y-1 min-h-11 px-3 py-1.5 rounded-xl bg-surface-2 text-body"
    >
      <span className="font-semibold text-fg">Agents</span>
      <Fact name="Needs you" state={needsState}>
        <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-fg-2">
          <Icon icon={Flag} size="xs" className={needs > 0 ? 'text-warn' : 'text-fg-muted'} />
          Needs you <span className="font-mono tabular-nums text-fg-muted">{needs}</span>
        </span>
      </Fact>
      <Fact name="Running" state={runningState}>
        <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-fg-2">
          <span
            className={`w-1.5 h-1.5 rounded-full ${running > 0 ? 'bg-ok pulse-dot' : 'bg-line-strong'}`}
            aria-hidden="true"
          />
          Running <span className="font-mono tabular-nums text-fg-muted">{running}</span>
        </span>
      </Fact>
      <span className="max-lg:hidden contents">
        <Fact name="Next" state={nextState}>
          <span className="whitespace-nowrap text-fg-muted">
            {nextEntry?.nextRun
              ? <>Next: <span className="text-fg-2">{titleFor(nextEntry.taskName, titles)}</span> {whenPhrase(nextEntry.nextRun, new Date(now))}</>
              : 'Nothing scheduled'}
          </span>
        </Fact>
        {spent !== null && (
          <span className="whitespace-nowrap text-fg-muted">
            Spent today <span className="font-mono tabular-nums text-fg-2">${spent.toFixed(2)}</span>
          </span>
        )}
      </span>
      <Link to="/bench" className={`ml-auto whitespace-nowrap ${ASIDE_LINK}`}>Open the bench &rarr;</Link>
    </div>
  );
}

function Fact({ name, state, children }: { name: string; state: SectionState; children: ReactNode }) {
  if (state === 'loading') return <span className="skeleton inline-block h-3 w-20 rounded" aria-busy="true" />;
  if (state === 'failed') return <span className="whitespace-nowrap text-fg-muted">{name} not loaded</span>;
  return <>{children}</>;
}

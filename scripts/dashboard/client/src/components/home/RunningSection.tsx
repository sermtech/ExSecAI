import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Check, CircleDot, Repeat, GitBranch, type LucideIcon } from 'lucide-react';
import { Icon } from '../ui/Icon';
import { HomeSection } from './HomeSection';
import { ASIDE_LINK, HOME_LIST, HOME_ROW, HOME_ROW_LINK } from './home-ui';
import { getDisplayName, getTaskLink } from '../../lib/format';
import type { RalphLoop, TaskSummary } from '../../lib/types';
import { SkeletonRows, NotLoadedRow } from './RowStates';
import type { SectionState, WorkspaceThread } from './home-model';

const THREAD_WORD: Record<string, string> = { queued: 'Queued', planning: 'Planning', running: 'Running' };
const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

/**
 * "Running": tasks In Progress, Ralph loops running, workspace threads queued,
 * planning or running. The task COUNT is `/api/status`'s (as the old strip
 * used); the rows name them. Nothing here says how long a task has run:
 * `Last Run` is the previous run's stamp for a supervisor pickup (see
 * lib/dashboard-strip.ts), so an elapsed time would be fiction for some rows.
 * Until every source has loaded it says nothing about what is running.
 */
export function RunningSection({ state, taskCount, tasks, loops, threads }: {
  state: SectionState;
  taskCount: number;
  tasks: TaskSummary[];
  loops: RalphLoop[];
  threads: WorkspaceThread[];
}) {
  const total = taskCount + loops.length + threads.length;

  if (state !== 'ready') {
    return (
      <HomeSection title="Running">
        {state === 'loading' ? <SkeletonRows count={1} /> : <NotLoadedRow />}
      </HomeSection>
    );
  }

  return (
    <HomeSection
      title="Running"
      count={total}
      live={total > 0}
      aside={
        <>
          <Link to="/tasks?status=In Progress" className={ASIDE_LINK}>
            <span className="font-mono tabular-nums">{taskCount}</span>&nbsp;{plural(taskCount, 'task', 'tasks')}
          </Link>
          {' '}&middot;{' '}
          <span className="font-mono tabular-nums">{loops.length}</span> Ralph {plural(loops.length, 'loop', 'loops')}
          {' '}&middot;{' '}
          <span className="font-mono tabular-nums">{threads.length}</span> {plural(threads.length, 'thread', 'threads')}
        </>
      }
    >
      <div className={HOME_LIST}>
        {total === 0 && (
          <div className={HOME_ROW}>
            <Icon icon={Check} size="sm" className="text-fg-muted" />
            <span className="text-body text-fg-2">Nothing is running right now.</span>
          </div>
        )}
        {tasks.map(t => (
          <RunRow
            key={`t:${t.name}`}
            to={getTaskLink(t.name)}
            icon={CircleDot}
            title={t.title?.trim() || getDisplayName(t.name)}
            sub={<>Task &middot; {t.project}{t.agent && <> &middot; <span className="font-mono">{t.agent}</span></>}</>}
            word="Running"
          />
        ))}
        {loops.map(l => (
          <RunRow
            key={`l:${l.id}`}
            to={`/ralph-loops/${encodeURIComponent(l.id)}`}
            icon={Repeat}
            title={l.name}
            sub={<>Ralph loop &middot; {l.mode}{l.currentIteration != null && <> &middot; iteration <span className="font-mono tabular-nums">{l.currentIteration}/{l.maxIterations}</span></>}</>}
            word="Running"
          />
        ))}
        {threads.map(w => (
          <RunRow
            key={`w:${w.workspaceId}:${w.thread.id}`}
            to={`/workspaces/${encodeURIComponent(w.workspaceId)}`}
            icon={GitBranch}
            title={w.thread.title?.trim() || 'Untitled thread'}
            sub={<>Thread &middot; {w.workspaceName}</>}
            word={THREAD_WORD[w.thread.status] ?? 'Running'}
          />
        ))}
      </div>
    </HomeSection>
  );
}

function RunRow({ to, icon, title, sub, word }: { to: string; icon: LucideIcon; title: string; sub: ReactNode; word: string }) {
  return (
    <Link to={to} className={HOME_ROW_LINK}>
      <Icon icon={icon} size="sm" className="text-ok" />
      <span className="flex-1 min-w-0">
        <span className="block text-body font-medium text-fg truncate" title={title}>{title}</span>
        <span className="block text-cap text-fg-muted truncate">{sub}</span>
      </span>
      <span className="shrink-0 text-cap text-ok">{word}</span>
    </Link>
  );
}

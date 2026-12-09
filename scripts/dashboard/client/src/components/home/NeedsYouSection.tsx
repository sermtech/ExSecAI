import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { AlertCircle, Check, ChevronRight, Flag, GitPullRequest, Pause, Plus, CalendarDays } from 'lucide-react';
import { Icon } from '../ui/Icon';
import { Button } from '../ui/Button';
import { HomeSection } from './HomeSection';
import { ASIDE_LINK, HOME_LIST, HOME_ROW_LINK } from './home-ui';
import { SkeletonRows, NotLoadedRow } from './RowStates';
import type { NeedsYouItem, SectionState } from './home-model';

/** Rows shown before "Show all": enough to act on, short enough to see Running below. */
const FIRST = 5;

const KIND_ICON = {
  'failed-task': { icon: AlertCircle, tone: 'text-err' },
  automation: { icon: AlertCircle, tone: 'text-err' },
  'paused-automation': { icon: Pause, tone: 'text-warn' },
  thread: { icon: GitPullRequest, tone: 'text-warn' },
  'high-task': { icon: Flag, tone: 'text-warn' },
} as const;

/**
 * "Needs you": the items `collectNeedsYou` returns (its doc comment is the
 * definition). Each row opens the thing; the aside links every pending task.
 * Empty, it is the dot-grid empty state with the page's ONE accent control,
 * "New task", plus "View schedule" -- the old Quick actions. With items, the
 * header carries a quiet "New task" link instead (never accent: the rows are
 * what the owner came for). Loading draws skeleton rows; a failed source draws
 * "Not loaded", never the empty state.
 */
export function NeedsYouSection({ items, state, pendingCount }: {
  items: NeedsYouItem[];
  state: SectionState;
  pendingCount: number | undefined;
}) {
  const [all, setAll] = useState(false);
  const navigate = useNavigate();
  const shown = all ? items : items.slice(0, FIRST);

  return (
    <HomeSection
      title="Needs you"
      count={state === 'ready' ? items.length : null}
      aside={
        <>
          {state === 'ready' && items.length > 0 && (
            <>
              <Link to="/tasks/new" className={ASIDE_LINK}>New task</Link>
              {pendingCount != null && <> &middot; </>}
            </>
          )}
          {pendingCount != null && (
            <Link to="/tasks?status=Pending" className={ASIDE_LINK}>
              <span className="font-mono tabular-nums">{pendingCount}</span>&nbsp;pending {pendingCount === 1 ? 'task' : 'tasks'}
            </Link>
          )}
        </>
      }
    >
      {state === 'loading' ? (
        <SkeletonRows />
      ) : state === 'failed' ? (
        <NotLoadedRow />
      ) : items.length === 0 ? (
        <div className="dot-grid rounded-xl border border-line flex flex-col items-center text-center gap-2 px-6 py-10">
          <span className="w-11 h-11 rounded-xl grid place-items-center bg-surface-2 border border-line text-fg-2 mb-1">
            <Icon icon={Check} size="md" />
          </span>
          <p className="text-title font-semibold text-fg">Nothing needs you</p>
          <p className="text-body text-fg-2 max-w-xs">
            Failed tasks, threads waiting for review and urgent tasks land here. Quick ways to start:
          </p>
          <div className="flex flex-wrap justify-center gap-2 mt-1">
            <Button variant="primary" icon={Plus} onClick={() => navigate('/tasks/new')}>New task</Button>
            <Button variant="ghost" icon={CalendarDays} onClick={() => navigate('/schedule')}>View schedule</Button>
          </div>
        </div>
      ) : (
        <div className={HOME_LIST}>
          {shown.map(item => {
            const { icon, tone } = KIND_ICON[item.kind];
            const [kind, ...rest] = item.context;
            return (
              <Link key={item.key} to={item.to} className={HOME_ROW_LINK}>
                <Icon icon={icon} size="sm" className={tone} />
                <span className="flex-1 min-w-0">
                  <span className="block text-body font-medium text-fg truncate" title={item.title}>{item.title}</span>
                  <span className="block text-cap text-fg-muted truncate">
                    {kind}
                    {rest.map((part, i) => (
                      <span key={i}>
                        {' '}&middot;{' '}
                        <span className={contextClass(part)}>{part}</span>
                      </span>
                    ))}
                  </span>
                </span>
                <span className="hidden lg:inline-flex shrink-0 items-center h-7 px-2.5 rounded-md border border-line-strong text-cap font-medium text-fg">Open</span>
                <Icon icon={ChevronRight} size="sm" className="lg:hidden text-fg-muted" />
              </Link>
            );
          })}
          {items.length > FIRST && (
            <button
              type="button"
              onClick={() => setAll(a => !a)}
              aria-expanded={all}
              className={`${HOME_ROW_LINK} w-full text-left text-body text-fg-2`}
            >
              <span className="w-4 shrink-0" aria-hidden="true" />
              {all ? 'Show fewer' : `Show all ${items.length}`}
            </button>
          )}
        </div>
      )}
    </HomeSection>
  );
}

/** Status words get their status colour; High is weight 600 (calm rule: priority is a word). */
function contextClass(part: string): string {
  if (part === 'Failed' || part === 'Merge conflict') return 'text-err';
  if (part === 'Paused') return 'text-warn';
  if (part === 'High') return 'font-semibold text-fg-2';
  return '';
}

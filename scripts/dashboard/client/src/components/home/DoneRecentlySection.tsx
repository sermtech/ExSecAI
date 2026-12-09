import { Link } from 'react-router-dom';
import { AlertCircle, CheckCircle } from 'lucide-react';
import { Icon } from '../ui/Icon';
import { HomeSection } from './HomeSection';
import { HOME_LIST, HOME_ROW_LINK_TOP } from './home-ui';
import { dayTime, titleFor } from './home-model';
import { formatDurationMs, getTaskLink, timeAgo } from '../../lib/format';
import { SkeletonRows, NotLoadedRow } from './RowStates';
import type { SectionState } from './home-model';
import type { Activity } from '../../lib/types';

/**
 * "Done recently": the last six task runs, each linking to its task, with when
 * it ran (mono), the outcome as icon + word, then the duration
 * (`formatDurationMs`), the cost when the run carries one, and the relative
 * "1h ago" -- visible, because a phone has no tooltip. Titles get two lines.
 */
export function DoneRecentlySection({ state, activities, titles, now }: {
  state: SectionState;
  activities: Activity[] | undefined;
  titles: Map<string, string>;
  now: number;
}) {
  return (
    <HomeSection title="Done recently">
      {state === 'loading' ? <SkeletonRows /> : state === 'failed' ? <NotLoadedRow /> : (
      <div className={HOME_LIST}>
        {activities?.slice(0, 6).map((act, i) => {
          const ok = act.status === 'Completed';
          const name = titleFor(act.taskName, titles);
          return (
            <Link key={i} to={getTaskLink(act.taskName)} className={HOME_ROW_LINK_TOP}>
              <span className="w-16 shrink-0 font-mono tabular-nums text-cap text-fg-2 pt-px" title={new Date(act.timestamp).toLocaleString()}>
                {dayTime(act.timestamp, new Date(now))}
              </span>
              <span className="flex-1 min-w-0">
                <span className="block text-body font-medium text-fg line-clamp-2 break-words" title={act.taskName.replace(/\.md$/, '')}>{name}</span>
                <span className="flex items-center gap-1.5 text-cap min-w-0">
                  <span className={`inline-flex items-center gap-1 shrink-0 ${ok ? 'text-ok' : 'text-err'}`}>
                    <Icon icon={ok ? CheckCircle : AlertCircle} size="xs" />
                    {ok ? 'Completed' : act.status || 'Failed'}
                  </span>
                  <span className="text-fg-muted truncate">
                    <span className="font-mono tabular-nums">{formatDurationMs(act.durationMs)}</span>
                    {act.metrics?.costUsd ? <> &middot; <span className="font-mono tabular-nums">${act.metrics.costUsd.toFixed(4)}</span></> : null}
                    {' '}&middot; {timeAgo(act.timestamp)}
                  </span>
                </span>
              </span>
            </Link>
          );
        })}
        {(!activities || activities.length === 0) && (
          <div className="px-2.5 py-3 max-lg:px-3.5 text-body text-fg-muted">No recent activity</div>
        )}
      </div>
      )}
    </HomeSection>
  );
}

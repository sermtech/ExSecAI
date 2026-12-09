import { Link } from 'react-router-dom';
import { HomeSection } from './HomeSection';
import { ASIDE_LINK, HOME_LIST } from './home-ui';
import { dayTime, titleFor } from './home-model';
import { timeUntil } from '../../lib/format';
import { isRRuleSchedule, rruleToHumanLabel } from '../../lib/schedule-utils';
import { SkeletonRows, NotLoadedRow } from './RowStates';
import type { SectionState } from './home-model';
import type { ScheduleEntry } from '../../lib/types';

/**
 * A schedule in words. An RRULE is said through the shared formatter; anything
 * else, and a rule it cannot parse, is shown exactly as stored (as RRuleEditor
 * does) -- one bad task file must not take Home down.
 */
function scheduleLabel(schedule: string): string {
  if (!isRRuleSchedule(schedule)) return schedule;
  try { return rruleToHumanLabel(schedule); } catch { return schedule; }
}

/**
 * "Next": the next five enabled scheduled tasks (the server orders them by next
 * run), each with its time in mono, its name, its schedule in words, and a
 * countdown that turns green inside the hour. The aside says whether the
 * scheduler is on and links the full schedule (the old "View Full Schedule").
 *
 * Row contract (src/AGENTS.md, phone gate G4): the text column is
 * `flex-1 min-w-0`, and the countdown never shrinks. In the 340px column the
 * countdown sits on the schedule line, ahead of the label that truncates, so
 * the task's title gets the full width -- and two lines (`line-clamp-2`), since
 * runs of one task differ only at the end ("... (12:00 run)" / "(16:00 run)").
 */
export function NextSection({ state, entries, titles, schedulerOn, now }: {
  state: SectionState;
  entries: ScheduleEntry[] | undefined;
  /** Task file name -> title (`taskTitles`); a schedule entry carries only the file name. */
  titles: Map<string, string>;
  schedulerOn: boolean | undefined;
  now: number;
}) {
  const enabled = (entries ?? []).filter(e => e.enabled);
  return (
    <HomeSection
      title="Next"
      aside={
        <>
          {schedulerOn != null && <>{schedulerOn ? 'Auto on' : 'Auto off'} &middot; </>}
          <Link to="/schedule" className={`${ASIDE_LINK} underline`}>Schedule</Link>
        </>
      }
    >
      {state === 'loading' ? <SkeletonRows /> : state === 'failed' ? <NotLoadedRow /> : (
      <div className={HOME_LIST}>
        {enabled.slice(0, 5).map((entry, i) => {
          const name = titleFor(entry.taskName, titles);
          const soon = entry.nextRun != null && new Date(entry.nextRun).getTime() < now + 3_600_000;
          return (
            <div key={i} className="flex items-start gap-3 px-2.5 py-2 max-lg:px-3.5 max-lg:py-3">
              <span className="w-16 shrink-0 font-mono tabular-nums text-cap text-fg-2 pt-px">
                {entry.nextRun ? dayTime(entry.nextRun, new Date(now)) : '--'}
              </span>
              <div className="flex-1 flex flex-col min-w-0">
                <span className="text-body font-medium text-fg line-clamp-2 break-words" title={entry.taskName.replace(/\.md$/, '')}>{name}</span>
                <span className="flex items-baseline gap-1.5 min-w-0 text-cap">
                  <span className={`shrink-0 font-mono tabular-nums ${soon ? 'text-ok' : 'text-fg-2'}`}>{timeUntil(entry.nextRun)}</span>
                  <span className="text-fg-muted shrink-0" aria-hidden="true">&middot;</span>
                  <span className="text-fg-muted truncate" title={entry.schedule}>{scheduleLabel(entry.schedule)}</span>
                </span>
              </div>
            </div>
          );
        })}
        {enabled.length === 0 && (
          <div className="px-2.5 py-3 max-lg:px-3.5 text-body text-fg-muted">No scheduled tasks</div>
        )}
      </div>
      )}
    </HomeSection>
  );
}

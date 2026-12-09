import { Link } from 'react-router-dom';
import { HomeSection } from './HomeSection';
import { ASIDE_LINK, EXTERNAL_LINK, HOME_LIST, HOME_ROW_LINK_TOP } from './home-ui';
import { AccountNotes, EmptyRow, GoogleAside, MoreLine, PanelBody } from './TodayBits';
import { MIDDOT, durationLabel, hhmm, inLabel, sliceRows, splitAgenda } from './today-model';
import type { HomeEvent, HomeGoogle, HomeSnapshot } from '../../lib/types/home';

/**
 * Today's agenda, every account merged (the server sorts by start). Each row
 * opens the event in Google Calendar (`htmlLink`). Past events are muted; the
 * event happening now or next is the one highlighted row, with its countdown.
 * Read-only (D6).
 */
export function AgendaPanel({ snap, failed, rows, now }: {
  snap: HomeSnapshot | undefined;
  failed: boolean;
  rows: number;
  now: Date;
}) {
  const labels = snap?.google.accounts.map((a) => a.label).join(' + ');
  return (
    <HomeSection title="Today" aside={snap && <GoogleAside what={labels} google={snap.google} now={now} />}>
      <PanelBody snap={snap} failed={failed} rows={Math.min(rows, 4)}>
        {(s) => <Agenda google={s.google} rows={rows} now={now} />}
      </PanelBody>
    </HomeSection>
  );
}

function Agenda({ google, rows, now }: { google: HomeGoogle; rows: number; now: Date }) {
  const { today, tomorrow } = splitAgenda(google.agenda, now);
  const { shown, more } = sliceRows(today, rows);
  const t = now.getTime();
  const next = today.find((e) => !e.allDay && Date.parse(e.end) > t);
  const label = (e: HomeEvent) => google.accounts.find((a) => a.email === e.account)?.label ?? e.account;
  const firstTomorrow = tomorrow.find((e) => !e.allDay);

  return (
    <>
      <AccountNotes accounts={google.accounts} now={now} />
      {shown.length === 0
        ? <EmptyRow>Nothing on the calendar today.</EmptyRow>
        : (
          <div className={HOME_LIST}>
            {shown.map((e) => (
              <EventRow key={`${e.account}:${e.id}`} e={e} label={label(e)} now={t} isNext={e === next} />
            ))}
          </div>
        )}
      <MoreLine>
        {more > 0 && <><span className="font-mono tabular-nums">{more}</span> more today &middot; </>}
        Tomorrow:{' '}
        {tomorrow.length === 0
          ? 'nothing on the calendar'
          : <>
              <span className="font-mono tabular-nums">{tomorrow.length}</span> {tomorrow.length === 1 ? 'event' : 'events'}
              {firstTomorrow && <>, the first at <span className="font-mono tabular-nums">{hhmm(firstTomorrow.start)}</span></>}
            </>}
        {' '}&middot; <Link to="/schedule" className={ASIDE_LINK}>Open calendar</Link>
      </MoreLine>
    </>
  );
}

function EventRow({ e, label, now, isNext }: { e: HomeEvent; label: string; now: number; isNext: boolean }) {
  const past = !e.allDay && Date.parse(e.end) <= now;
  const started = Date.parse(e.start) <= now;
  const sub = [e.location, durationLabel(e)].filter(Boolean).join(MIDDOT);
  return (
    <a
      href={e.htmlLink}
      {...EXTERNAL_LINK}
      data-next={isNext || undefined}
      className={`${HOME_ROW_LINK_TOP} ${isNext ? 'bg-surface-2 max-lg:bg-surface' : ''}`}
    >
      <span className={`w-12 shrink-0 pt-px text-cap ${e.allDay ? '' : 'font-mono tabular-nums'} ${isNext ? 'text-fg' : past ? 'text-fg-muted' : 'text-fg-2'}`}>
        {e.allDay ? 'All day' : hhmm(e.start)}
      </span>
      <span className="flex-1 min-w-0 flex flex-col gap-0.5">
        <span className={`truncate text-body ${past ? 'text-fg-muted' : 'text-fg'} ${isNext ? 'font-medium' : ''}`} title={e.summary}>
          {e.summary || '(No title)'}
        </span>
        {sub && <span className="truncate text-cap text-fg-muted">{sub}</span>}
      </span>
      <span className="shrink-0 text-cap text-fg-muted">
        {isNext
          ? started
            ? <span className="text-fg-2">Now</span>
            : <><span className="text-fg-2">Next</span> &middot; in <span className="font-mono tabular-nums">{inLabel(Date.parse(e.start) - now)}</span></>
          : label}
      </span>
    </a>
  );
}

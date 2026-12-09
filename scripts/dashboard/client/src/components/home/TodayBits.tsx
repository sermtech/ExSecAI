import type { ReactNode } from 'react';
import { RefreshCw, TriangleAlert } from 'lucide-react';
import { Icon } from '../ui/Icon';
import { HOME_LIST, HOME_ROW } from './home-ui';
import { NotLoadedRow, SkeletonRows } from './RowStates';
import { accountNote, latestAsOf, syncedWhen } from './today-model';
import type { HomeAccountState, HomeGoogle, HomeSnapshot, HomeSourceMeta } from '../../lib/types/home';

/**
 * The small pieces every Today panel shares: where its source stands (loading,
 * not loaded, refreshing, stale with an error) and the muted line under a list.
 * State is a glyph plus a word (calm rule C3), never colour alone.
 */

/** The snapshot as a panel sees it: skeleton while loading, "Not loaded" when the fetch failed with nothing to show. */
export function PanelBody({ snap, failed, rows = 3, children }: {
  snap: HomeSnapshot | undefined;
  failed: boolean;
  rows?: number;
  children: (snap: HomeSnapshot) => ReactNode;
}) {
  if (snap) return <>{children(snap)}</>;
  return failed ? <NotLoadedRow /> : <SkeletonRows count={rows} />;
}

export function RefreshingWord() {
  return (
    <span className="inline-flex items-center gap-1">
      <Icon icon={RefreshCw} size="xs" />Refreshing
    </span>
  );
}

/** A Google panel's aside: what it is, then the time of the newest read -- or "Refreshing" while a read runs. */
export function GoogleAside({ what, google, now }: { what: ReactNode; google: HomeGoogle; now: Date }) {
  const asOf = latestAsOf(google.accounts);
  return (
    <>
      {what}
      {(google.refreshing || asOf) && <span aria-hidden="true"> &middot; </span>}
      {google.refreshing
        ? <RefreshingWord />
        : asOf && <span className="font-mono tabular-nums" title={`As of ${new Date(asOf).toLocaleString()}`}>{syncedWhen(asOf, now)}</span>}
    </>
  );
}

const NOTE = 'flex items-center gap-1.5 min-w-0 text-cap text-fg-muted';
const NOTES = 'flex flex-col gap-0.5 px-1 lg:px-2.5 mb-1.5';

/**
 * One line per account whose last read FAILED: its last good time and the
 * error ("Church synced yesterday 16:58 - token revoked"). The rows below are
 * that last good data; this line is what keeps it from reading as fresh (AC5).
 */
export function AccountNotes({ accounts, now }: { accounts: HomeAccountState[]; now: Date }) {
  const failing = accounts.filter((a) => a.error);
  if (failing.length === 0) return null;
  return (
    <div className={NOTES}>
      {failing.map((a) => (
        <p key={a.email} className={NOTE} title={a.error ?? undefined}>
          <Icon icon={TriangleAlert} size="xs" className="text-warn" />
          <span className="shrink-0 text-warn">{accountNote(a, now)}</span>
          <span className="truncate">&middot; {a.error}</span>
        </p>
      ))}
    </div>
  );
}

/** The same for a single-source panel (weather, todos): "Todos read 08:11 - <error>", or just the error. */
export function SourceNote({ name, meta, now }: { name: string; meta: HomeSourceMeta; now: Date }) {
  if (!meta.error) return null;
  return (
    <div className={NOTES}>
      <p className={NOTE} title={meta.error}>
        <Icon icon={TriangleAlert} size="xs" className="text-warn" />
        <span className="shrink-0 text-warn">{meta.asOf ? `${name} read ${syncedWhen(meta.asOf, now)}` : `${name} not read`}</span>
        <span className="truncate">&middot; {meta.error}</span>
      </p>
    </div>
  );
}

/** The muted line under a list: "N more", a count, a way out to the real app. */
export function MoreLine({ children }: { children: ReactNode }) {
  return <p className="px-2.5 max-lg:px-1 pt-1 text-cap text-fg-muted">{children}</p>;
}

/** An empty list says so in one quiet row. */
export function EmptyRow({ children }: { children: ReactNode }) {
  return (
    <div className={HOME_LIST}>
      <div className={HOME_ROW}><span className="text-body text-fg-muted">{children}</span></div>
    </div>
  );
}

/** A write that failed: the row is already restored; this says why, beside it. */
export function RowError({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="flex items-start gap-1.5 px-2.5 max-lg:px-3.5 pb-1.5 text-cap text-err">
      <Icon icon={TriangleAlert} size="xs" className="mt-0.5" />
      <span className="min-w-0 break-words">{children}</span>
    </p>
  );
}

import { useState } from 'react';
import { ChevronDown, ChevronRight, MessagesSquare, MoreHorizontal, Plus } from 'lucide-react';
import type { RoomSummary, TrashedRoom } from '../../lib/types';
import RecentlyDeleted from '../RecentlyDeleted';
import { TOUCH_HIT } from '../ui/touch';

export interface RoomsGroupProps {
  rooms: RoomSummary[];
  selectedSlug?: string | null;
  onSelect: (slug: string) => void;
  /** Opens the New room dialog. */
  onNew: () => void;
  /** Start with the Closed list open, and do not say "No open rooms" -- the Closed chip of the Rooms tab. */
  showClosed?: boolean;
  /** A row's "..." button (its menu). Absent = no button. */
  onMenuRoom?: (room: RoomSummary, anchor: HTMLElement) => void;
  /** Deleted rooms (the "Recently deleted" fold, as on the Agents page) and Restore. Absent `onRestore` = no fold. */
  trash?: TrashedRoom[];
  onRestore?: (name: string) => void;
  restoring?: boolean;
  /** The server's refusal of the last Restore (a 409: a room of that slug exists). */
  restoreError?: string;
}

const ROW =
  'flex items-center gap-2 w-full text-left rounded-md px-2 py-1.5 coarse:min-h-11 text-body hover:bg-[var(--nav-hover-bg)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]';

/**
 * The ROOMS group of the chat navigator (after AGENTS): shared conversations of agents. Open rooms
 * are listed; closed ones sit behind a toggle. Pure: data and callbacks via props.
 */
export default function RoomsGroup({ rooms, selectedSlug, onSelect, onNew, showClosed = false, onMenuRoom, trash, onRestore, restoring = false, restoreError }: RoomsGroupProps) {
  const [closedOpen, setClosedOpen] = useState(showClosed);
  const open = rooms.filter((r) => r.status === 'open');
  const closed = rooms.filter((r) => r.status === 'closed');
  const row = (r: RoomSummary) => (
    <li key={r.slug} className="flex items-center gap-0.5">
      <button
        type="button"
        onClick={() => onSelect(r.slug)}
        aria-current={r.slug === selectedSlug ? 'true' : undefined}
        title={`${r.title} -- ${r.participants.length} seat(s), owner ${r.owner}`}
        className={`${ROW} min-w-0 flex-1 ${r.slug === selectedSlug ? 'bg-surface-2 ring-1 ring-line-strong' : ''} ${r.status === 'closed' ? 'text-fg-muted' : 'text-fg'}`}
      >
        <MessagesSquare aria-hidden="true" className="w-3.5 h-3.5 shrink-0 text-fg-muted" />
        <span className="min-w-0 flex-1 truncate">{r.title}</span>
        <span className="shrink-0 text-micro text-fg-muted">{r.mode === 'deliberate' ? 'deliberate' : `${r.participants.length}`}</span>
      </button>
      {onMenuRoom && (
        <button
          type="button"
          onClick={(e) => onMenuRoom(r, e.currentTarget)}
          aria-label={`Actions for ${r.title}`}
          aria-haspopup="menu"
          className={`${TOUCH_HIT} shrink-0 grid place-items-center rounded-md p-1 text-fg-muted hover:text-fg-2 hover:bg-[var(--nav-hover-bg)] coarse:min-h-11 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]`}
        >
          <MoreHorizontal aria-hidden="true" className="w-3.5 h-3.5" />
        </button>
      )}
    </li>
  );
  return (
    <section aria-label="Rooms" data-testid="rooms-section">
      <div className="mt-3 flex items-center px-1.5">
        <h3 className="mr-auto text-micro font-semibold uppercase tracking-wide text-fg-muted">Rooms</h3>
        <button
          type="button"
          onClick={onNew}
          aria-label="New room"
          title="New room"
          className={`${TOUCH_HIT} grid place-items-center rounded-md p-1 text-fg-muted hover:text-fg-2 hover:bg-[var(--nav-hover-bg)] coarse:min-h-11 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]`}
        >
          <Plus aria-hidden="true" className="w-3.5 h-3.5" />
        </button>
      </div>
      {open.length === 0 ? (showClosed ? null : <p className="px-2 py-1 text-cap text-fg-muted">No open rooms</p>) : <ul>{open.map(row)}</ul>}
      {closed.length > 0 && (
        <>
          <button
            type="button"
            onClick={() => setClosedOpen((v) => !v)}
            aria-expanded={closedOpen}
            className={`${ROW} text-cap text-fg-muted`}
          >
            {closedOpen ? <ChevronDown aria-hidden="true" className="w-3.5 h-3.5" /> : <ChevronRight aria-hidden="true" className="w-3.5 h-3.5" />}
            <span>Closed</span>
            <span className="font-mono tabular-nums">{closed.length}</span>
          </button>
          {closedOpen && <ul>{closed.map(row)}</ul>}
        </>
      )}
      {onRestore && trash && trash.length > 0 && (
        <div className="mt-3">
          <RecentlyDeleted
            items={trash.map((t) => ({ name: t.name, stamp: '', at: '' }))}
            kind="room"
            onRestore={onRestore}
            restoring={restoring}
          />
          {restoreError && <p role="alert" className="px-2 py-1 text-cap text-err">{restoreError}</p>}
        </div>
      )}
    </section>
  );
}

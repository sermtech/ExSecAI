import { useEffect, useId, useRef, useState } from 'react';
import { ArrowLeft, Gavel, Lock, Send } from 'lucide-react';
import { Button } from '../ui/Button';
import { Textarea } from '../ui/Field';
import MarkdownView from '../markdown/MarkdownView';
import type { Room } from '../../lib/types';
import { applyMention, mentionAt, mentionCandidates } from './room-mentions';

export interface RoomViewProps {
  room: Room;
  /** Send the composer text (the server refuses an unknown @name and says so through `postError`). */
  onPost: (text: string) => void;
  /** Deliberate mode: every seat answers once, then the owner writes the verdict. */
  onDeliberate: () => void;
  /** Close the room: `undefined` = the owner agent writes the conclusion; text = close with it as written. */
  onCloseRoom: (outcome: string | undefined) => void;
  onBack: () => void;
  postError?: string;
  /** A post, deliberation or close is in flight. */
  busy?: boolean;
}

/** A stable colour for an author whose pack declares none. */
function fallbackColor(slug: string): string {
  let h = 0;
  for (const ch of slug) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return `hsl(${h} 55% 55%)`;
}

/** The room: its messages (author name and colour from the agent pack), the composer and the per-mode buttons. */
export default function RoomView({ room, onPost, onDeliberate, onCloseRoom, onBack, postError, busy }: RoomViewProps) {
  const [text, setText] = useState('');
  const [cursor, setCursor] = useState(0);
  const [active, setActive] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const [closing, setClosing] = useState(false);
  const [outcome, setOutcome] = useState('');
  const boxRef = useRef<HTMLTextAreaElement>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const pendingCursor = useRef<number | null>(null);
  const listId = useId();
  const open = room.status === 'open';
  const ownerIsHuman = room.owner === 'owner';

  useEffect(() => {
    const log = logRef.current;
    if (log) log.scrollTop = log.scrollHeight;
  }, [room.messages.length]);
  useEffect(() => {
    if (pendingCursor.current === null) return;
    boxRef.current?.focus();
    boxRef.current?.setSelectionRange(pendingCursor.current, pendingCursor.current);
    pendingCursor.current = null;
  }, [text]);

  const nameOf = (slug: string) => room.agents[slug]?.name ?? slug;
  const at = open ? mentionAt(text, cursor) : null;
  const candidates = at ? mentionCandidates(at.query, room.participants, room.agents) : [];
  const showList = candidates.length > 0 && !dismissed;
  const current = Math.min(active, Math.max(0, candidates.length - 1));

  const pick = (slug: string) => {
    if (!at) return;
    const next = applyMention(text, cursor, at, slug);
    pendingCursor.current = next.cursor;
    setText(next.text);
    setCursor(next.cursor);
    setActive(0);
  };
  const send = () => {
    const body = text.trim();
    if (!body) return;
    onPost(body);
    setText('');
    setCursor(0);
  };
  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (showList) {
      if (e.key === 'ArrowDown') { e.preventDefault(); setActive((current + 1) % candidates.length); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); setActive((current - 1 + candidates.length) % candidates.length); return; }
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); pick(candidates[current].slug); return; }
      if (e.key === 'Escape') { e.preventDefault(); setDismissed(true); return; }
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); }
  };
  const syncCursor = (el: HTMLTextAreaElement) => setCursor(el.selectionStart ?? el.value.length);

  const authorOf = (from: string) => (from === 'owner' ? 'You' : nameOf(from));
  const colorOf = (from: string) => (from === 'owner' ? undefined : (room.agents[from]?.color ?? fallbackColor(from)));
  const seatNames = room.participants.map(nameOf).join(', ');

  return (
    <section className="flex flex-col h-full min-h-0 min-w-0 bg-bg" aria-label={`Room: ${room.title}`}>
      <header className="flex items-start gap-2 px-3 py-2 border-b border-line">
        <Button variant="ghost" icon={ArrowLeft} onClick={onBack} aria-label="Back" />
        <div className="min-w-0 flex-1">
          <h2 className="text-body font-semibold text-fg truncate">{room.title}</h2>
          <p data-testid="room-meta" className="text-cap text-fg-muted">
            {`Owner: ${ownerIsHuman ? 'You' : nameOf(room.owner)} | Seats: ${seatNames} | ${room.mode} | ${room.status}`}
          </p>
        </div>
        {open && room.mode === 'deliberate' && (
          <Button variant="secondary" icon={Gavel} onClick={onDeliberate} disabled={busy}>Deliberate</Button>
        )}
        {open && (
          <Button variant="secondary" icon={Lock} onClick={() => (ownerIsHuman ? setClosing((v) => !v) : onCloseRoom(undefined))} disabled={busy}>
            Close room
          </Button>
        )}
      </header>

      <div ref={logRef} role="log" aria-label="Room messages" className="flex-1 min-h-0 overflow-y-auto px-3 py-2 flex flex-col gap-2">
        {room.messages.length === 0 && <p className="text-cap text-fg-muted">No messages yet. @mention a seated agent to ask it something.</p>}
        {room.messages.map((m, i) => (
          <div
            key={`${m.at}-${i}`}
            data-from={m.from === 'system' ? 'system' : undefined}
            className={m.from === 'system' ? 'text-cap italic text-fg-muted' : 'rounded-md bg-surface px-3 py-2'}
          >
            {m.from !== 'system' && (
              <span data-author className="block text-cap font-semibold" style={{ color: colorOf(m.from) }}>{authorOf(m.from)}</span>
            )}
            {m.from === 'owner' || m.from === 'system'
              // Typed text and the app's own notes are not markdown: line breaks and `_` stay as written.
              ? <span className="whitespace-pre-wrap break-words text-body text-fg">{m.text}</span>
              // An agent writes markdown (headings, lists, bold), as in the Outcome below.
              : <MarkdownView className="break-words">{m.text.trim()}</MarkdownView>}
          </div>
        ))}
        {room.outcome && (
          <div data-testid="room-outcome" className="rounded-md border border-line-strong px-3 py-2">
            <h3 className="text-cap font-semibold text-fg mb-1">Outcome</h3>
            <MarkdownView>{room.outcome.trim()}</MarkdownView>
          </div>
        )}
      </div>

      {open && closing && ownerIsHuman && (
        <div className="px-3 py-2 border-t border-line flex flex-col gap-2">
          <label htmlFor={`${listId}-outcome`} className="text-cap text-fg-2">Your outcome</label>
          <Textarea id={`${listId}-outcome`} rows={3} value={outcome} onChange={(e) => setOutcome(e.target.value)} />
          <div className="flex justify-end">
            <Button variant="primary" disabled={!outcome.trim() || busy} onClick={() => onCloseRoom(outcome.trim())}>Close with this outcome</Button>
          </div>
        </div>
      )}

      {open && (
        <div className="relative px-3 py-2 border-t border-line">
          {showList && (
            <ul id={listId} role="listbox" aria-label="Seated agents" className="absolute bottom-full left-3 right-3 mb-1 rounded-md border border-line-strong bg-surface shadow-lg overflow-hidden">
              {candidates.map((c, i) => (
                <li
                  key={c.slug}
                  role="option"
                  data-slug={c.slug}
                  aria-selected={i === current}
                  // mousedown, not click: the textarea must keep focus and its cursor.
                  onMouseDown={(e) => { e.preventDefault(); pick(c.slug); }}
                  className={`flex items-center gap-2 px-3 py-2 coarse:min-h-11 text-body cursor-pointer ${i === current ? 'bg-surface-2' : ''}`}
                >
                  <span className="font-medium text-fg">{c.name}</span>
                  <span className="text-cap text-fg-muted">@{c.slug}</span>
                </li>
              ))}
            </ul>
          )}
          <div className="flex items-end gap-2">
            <Textarea
              ref={boxRef}
              aria-label="Message"
              rows={2}
              value={text}
              placeholder="Message the room; @name asks that agent to reply"
              aria-autocomplete="list"
              aria-controls={showList ? listId : undefined}
              onChange={(e) => { setText(e.target.value); syncCursor(e.target); setDismissed(false); setActive(0); }}
              onKeyDown={onKeyDown}
              onKeyUp={(e) => syncCursor(e.currentTarget)}
              onClick={(e) => syncCursor(e.currentTarget)}
              className="flex-1 min-w-0 resize-none"
            />
            <Button variant="primary" icon={Send} onClick={send} disabled={!text.trim() || busy}>Send</Button>
          </div>
          {postError && <p role="alert" className="mt-1 text-cap text-err">{postError}</p>}
        </div>
      )}
    </section>
  );
}

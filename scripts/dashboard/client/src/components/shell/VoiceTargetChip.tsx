/**
 * WHERE AN UNADDRESSED SPOKEN TURN WOULD GO RIGHT NOW (chat UX A, 2026-10-29,
 * docs/plans/2026-10-29-chat-ux-improvements.md).
 *
 * Shown beside the Phoenix and Rec keys only while this device is listening and
 * the roster is in multi mode. It COMPUTES NO ROUTING RULE: Layout passes the
 * same `currentViewWorkspaceId` its `fallbackTargetRef` uses and the chat on
 * screen, and this component only turns those ids into names from the shared
 * chat-projects list (the cache Ctrl+K reads). The main chat's title comes from
 * the shared main socket, because General's chats are managed over it.
 *
 * Wide header: "Voice -> Anita - <title>", title cut at TITLE_MAX with the full
 * text in `title`. Narrow header (and every phone): an icon with the same
 * accessible name; a tap opens a small status popover holding the full text and
 * an "Open this chat" key, because a hover-only tooltip tells a finger nothing.
 */
import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AudioLines } from 'lucide-react';
import { chatProjectsQuery } from '../../hooks/useChatProjects';
import { GENERAL_PROJECT_ID } from '../../lib/api/chat-projects';
import { MAIN_CHAT_WORKSPACE_ID } from '../../lib/voiceRouting';
import { openChatPanel } from '../../lib/chat-open';
import { TOUCH_HIT } from '../ui/touch';

const TITLE_MAX = 28;

export interface VoiceTargetChipProps {
  /** `routing.mode`; the chip exists only for 'multi'. */
  mode: string;
  /** The wake agent is on and THIS device holds the lease. */
  listening: boolean;
  /** Layout's `currentViewWorkspaceId`: the workspace an unaddressed turn goes to. */
  workspaceId: string;
  /** The workspace chat on screen; ignored for the main chat. */
  chatId: string | null;
  /** The main chat's title (shared main socket). */
  mainChatTitle: string | null;
  /** Narrow header: icon only, tap shows the text. */
  compact: boolean;
}

const clip = (s: string) => (s.length > TITLE_MAX ? `${s.slice(0, TITLE_MAX - 3)}...` : s);

export default function VoiceTargetChip({
  mode, listening, workspaceId, chatId, mainChatTitle, compact,
}: VoiceTargetChipProps) {
  const { data } = useQuery(chatProjectsQuery);
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLSpanElement>(null);
  const iconRef = useRef<HTMLButtonElement>(null);
  // The compact popover closes like every menu here: Escape (focus back on the
  // icon) or a press anywhere outside it.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setOpen(false);
      iconRef.current?.focus();
    };
    const onDown = (e: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onDown);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onDown);
    };
  }, [open]);
  if (mode !== 'multi' || !listening) return null;

  const isMain = workspaceId === MAIN_CHAT_WORKSPACE_ID;
  const project = data?.projects.find((p) => p.id === (isMain ? GENERAL_PROJECT_ID : workspaceId));
  const name = isMain ? 'General' : (project?.name ?? workspaceId);
  const rawTitle = isMain
    ? mainChatTitle
    : (chatId ? project?.chats.find((c) => c.id === chatId)?.title ?? null : null);
  const target = rawTitle ? `${name} - ${rawTitle}` : name;
  const hint = `Unaddressed voice goes to ${target}. Say 'agent <name>' first to send elsewhere.`;
  const shown = `Voice -> ${rawTitle ? `${name} - ${clip(rawTitle)}` : name}`;
  const chip = 'inline-flex items-center gap-1.5 h-6 coarse:h-11 px-2 rounded-md text-xs text-fg-2 '
    + 'border border-line bg-surface-2 hover:text-fg shrink-0 max-w-[16rem]';

  if (compact) {
    return (
      <span ref={wrapRef} className="relative inline-flex shrink-0">
        <button
          ref={iconRef}
          type="button"
          aria-label={hint}
          aria-expanded={open}
          title={hint}
          onClick={() => setOpen((v) => !v)}
          className={`${TOUCH_HIT} inline-flex items-center justify-center w-6 h-6 rounded-md text-fg-2 border border-line bg-surface-2`}
        >
          <AudioLines className="w-3.5 h-3.5" />
        </button>
        {open && (
          <span
            role="status"
            className="absolute right-0 top-full mt-2 z-dropdown w-64 p-3 rounded-lg border border-line bg-surface-2 text-xs text-fg shadow-lg"
          >
            <span className="block">{hint}</span>
            <button
              type="button"
              aria-label="Open this chat"
              onClick={() => { setOpen(false); openChatPanel(); }}
              className="mt-2 inline-flex items-center min-h-11 px-3 rounded-md border border-line text-fg"
            >
              Open chat
            </button>
          </span>
        )}
      </span>
    );
  }

  return (
    <button
      type="button"
      aria-label={hint}
      title={hint}
      onClick={() => openChatPanel()}
      className={`${TOUCH_HIT} ${chip}`}
    >
      <AudioLines className="w-3.5 h-3.5 shrink-0" />
      <span className="truncate">{shown}</span>
    </button>
  );
}

import { Briefcase } from 'lucide-react';
import { useChiefChat } from '../../hooks/useChiefChat';
import { openManagerChat } from '../../lib/chat-open';
import { MANAGER_NAME, stateDotClass } from '../chat/nav/nav-model';
import type { NavChat } from '../chat/nav/types';

/**
 * One tap to Chief from anywhere: the app header, which stays on screen above the chat panel
 * at every width and in every panel mode (walked 2026-12-07). The click is "Hey Chief"'s
 * (lib/chat-open#openManagerChat): the active Chief chat, or a new one. The lamp is the
 * navigator's own state dot, shown while Chief runs or has something unread or failed.
 */
export default function ChiefButton({ chief }: {
  /** nav-model#managerChatOf: the active Chief chat, or null when there is none yet. */
  chief: NavChat | null;
}) {
  const state = chief && chief.state !== 'idle' ? chief.state : null;
  // "Open Chief", never bare "Chief": that is the navigator row's name (ManagerRow).
  const label = `Open ${MANAGER_NAME}${state ? ` (${state})` : ''}`;
  return (
    <button
      type="button"
      onClick={() => openManagerChat()}
      aria-label={label}
      title={label}
      // The square `before:-inset-px` layer is the hit area: WebKit hit-tests the ROUNDED shape (as Quick favorites).
      className="relative before:absolute before:content-[''] before:-inset-px shrink-0 inline-flex items-center justify-center w-11 h-11 lg:w-8 lg:h-8 rounded-lg text-fg-2 hover:text-fg hover:bg-surface-2 transition-press active:scale-95"
    >
      <Briefcase className="w-5 h-5 lg:w-4 lg:h-4" />
      {state && (
        <span
          data-testid="chief-lamp"
          aria-hidden="true"
          className={`absolute w-2 h-2 rounded-full top-2.5 right-2.5 lg:top-1 lg:right-1 ${stateDotClass(state)}`}
        />
      )}
    </button>
  );
}

/** The app header's button: reads the active Chief chat itself (hooks/useChiefChat). */
export function LiveChiefButton() {
  return <ChiefButton chief={useChiefChat()} />;
}

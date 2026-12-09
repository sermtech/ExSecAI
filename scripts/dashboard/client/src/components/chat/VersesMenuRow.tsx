import { BookOpen } from 'lucide-react';
import { useChatVersesSetting } from '../../hooks/useSettings';

/**
 * The chat More options menu's "Bible verse" switch (chat_verses.enabled). It
 * reads and writes the server setting itself, so the menu needs no new props;
 * books and translation stay as they are and live in Settings > Chat.
 */
export default function VersesMenuRow({ onDone }: { onDone: () => void }) {
  const { value, set } = useChatVersesSetting();
  if (!value) return null;
  return (
    <button
      type="button"
      role="switch"
      aria-checked={value.enabled}
      onClick={() => { set({ ...value, enabled: !value.enabled }); onDone(); }}
      className="w-full flex items-center gap-3 px-3 py-2.5 text-body text-fg-2 hover:bg-[var(--nav-hover-bg)] transition-press duration-100 active:scale-[0.97]"
    >
      <BookOpen className="w-4 h-4 shrink-0" />
      <span>Bible verse</span>
      <span className={`ml-auto text-micro ${value.enabled ? 'text-accent' : 'text-fg-muted'}`}>{value.enabled ? 'On' : 'Off'}</span>
    </button>
  );
}

import { UserCog } from 'lucide-react';

/**
 * The chat header kebab's "Edit persona" row, drawn only when the chat on screen is bound to an
 * agent (ChatPanel passes its slug). It opens the same drawer as the Agents tab's menu.
 */
export default function EditPersonaRow({ agent, onOpen, close }: { agent: string; onOpen: (agent: string) => void; close: () => void }) {
  return (
    <button
      type="button"
      onClick={() => { onOpen(agent); close(); }}
      className="w-full flex items-center gap-3 px-3 py-2.5 coarse:min-h-11 text-body text-fg-2 hover:bg-[var(--nav-hover-bg)] transition-press duration-100 active:scale-[0.97]"
    >
      <UserCog aria-hidden="true" className="w-4 h-4 shrink-0" />
      <span>Edit persona</span>
      <span className="ml-auto truncate text-mini text-fg-muted">{agent}</span>
    </button>
  );
}

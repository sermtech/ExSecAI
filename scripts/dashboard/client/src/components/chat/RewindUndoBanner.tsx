import { Undo2 } from 'lucide-react';

/**
 * The timed "Rewound -- ... Undo" strip shown after a rewind, on every chat
 * surface (ChatContentView, AgentChatView, AgentLane). Undo puts the removed
 * messages back in the SAME chat (`undo_rewind`); a rewind makes no copy.
 * Visibility and the timer are `hooks/useRewindUndo`.
 */
export function RewindUndoBanner({ preview, onUndo }: { preview: string; onUndo: () => void }) {
  return (
    <div className="flex items-center gap-1.5 px-4 py-1.5 text-cap text-fg-2 bg-surface border-b border-line shrink-0">
      <Undo2 className="w-3 h-3 shrink-0" />
      <span className="truncate">Rewound -- edit + resend the prompt, or undo. "{preview}"</span>
      <button
        onClick={onUndo}
        className="ml-auto px-2 py-0.5 coarse:min-h-11 coarse:min-w-11 rounded-md text-cap font-medium text-fg hover:bg-surface-2 transition-colors active:opacity-70 shrink-0"
      >
        Undo
      </button>
    </div>
  );
}

import { useState } from 'react';
import { MessageSquare, Check } from 'lucide-react';
import { useChatTrigger } from '../hooks/useChatTrigger';
import { TOUCH_HIT } from './ui/touch';

// Calm look (2026-10-27): a neutral ghost control, the seeded state in the ok
// colour; no tinted fill. TOUCH_HIT is applied HERE, not through each caller's className: 44px on a
// finger with the square layer WebKit's rounded hit test needs (ui/AGENTS.md).

export function ChatWithThis({ context, label, className, compact }: {
  context: string;
  label?: string;
  className?: string;
  compact?: boolean;
}) {
  const { triggerChat } = useChatTrigger();
  const [seeded, setSeeded] = useState(false);

  const handleClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    triggerChat(context, { autoSend: false });
    setSeeded(true);
    setTimeout(() => setSeeded(false), 2000);
  };

  if (compact) {
    return (
      <button
        onClick={handleClick}
        className={`${TOUCH_HIT} inline-flex items-center justify-center fine:min-w-6 fine:min-h-6 p-1 rounded transition-colors active:opacity-70 ${seeded ? 'text-ok' : 'text-fg-muted hover:text-fg hover:bg-surface-2'} ${className || ''}`}
        title={seeded ? 'Context loaded' : 'Chat about this'}
      >
        {seeded ? <Check className="w-3.5 h-3.5" /> : <MessageSquare className="w-3.5 h-3.5" />}
      </button>
    );
  }

  return (
    <button
      onClick={handleClick}
      className={`${TOUCH_HIT} flex items-center gap-1.5 h-8 px-3 rounded-md text-body font-medium transition-colors active:scale-[0.97] ${seeded ? 'text-ok' : 'text-fg-2 hover:text-fg hover:bg-surface-2'} ${className || ''}`}
      title={seeded ? 'Context loaded' : 'Chat about this'}
    >
      {seeded ? <Check className="w-3.5 h-3.5" /> : <MessageSquare className="w-3.5 h-3.5" />}
      {seeded ? 'Context loaded' : (label || 'Chat')}
    </button>
  );
}

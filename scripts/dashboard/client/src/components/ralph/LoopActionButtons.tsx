import { Play, Square, RotateCcw, Copy, MessageSquare } from 'lucide-react';
import { useChatTrigger } from '../../hooks/useChatTrigger';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';
import { OverflowMenu, type ListRowAction } from '../ui/OverflowMenu';

/**
 * A loop row's actions, the row-with-overflow pattern (DESIGN-SYSTEM.md section
 * 9): ONE visible primary action -- Start, Retry (failed) or Stop (running) --
 * plus a "..." holding Duplicate and Chat. Used by the phone list, the desktop
 * table and the cards, so the three cannot drift. Every control is named after
 * the loop, so a screen reader hears WHICH Start it is on. Replaces the
 * hover-revealed cluster, which a finger could never reveal (Rule H4). Stop is a
 * neutral button like Start (calm redesign): red lives only inside a confirm.
 */
export function LoopActionButtons({ name, status, onStart, onStop, onDuplicate, chatContext, iconOnly = false, className }: {
  name: string;
  status: string;
  onStart: () => void;
  onStop: () => void;
  onDuplicate?: () => void;
  chatContext?: string;
  /** The desktop table's form: the primary action as a 28px icon button. */
  iconOnly?: boolean;
  className?: string;
}) {
  const { triggerChat } = useChatTrigger();
  const running = status === 'running';
  const verb = running ? 'Stop' : status === 'failed' ? 'Retry' : 'Start';
  const icon = running ? Square : status === 'failed' ? RotateCcw : Play;
  const onPrimary = running ? onStop : onStart;

  const actions: ListRowAction[] = [];
  if (onDuplicate) actions.push({ label: 'Duplicate', icon: Copy, onSelect: onDuplicate });
  if (chatContext) actions.push({ label: 'Chat about this', icon: MessageSquare, onSelect: () => triggerChat(chatContext, { autoSend: false }) });

  return (
    // Clicks stop here: the row or card around these opens the loop.
    <div className={`flex items-center gap-1.5 shrink-0 ${className || ''}`} onClick={e => e.stopPropagation()}>
      {iconOnly ? (
        <IconButton icon={icon} label={`${verb} ${name}`} size="sm" onClick={onPrimary} />
      ) : (
        <Button size="sm" variant="secondary" icon={icon} aria-label={`${verb} ${name}`} onClick={onPrimary}>
          {verb}
        </Button>
      )}
      <OverflowMenu label={name} actions={actions} size="sm" />
    </div>
  );
}

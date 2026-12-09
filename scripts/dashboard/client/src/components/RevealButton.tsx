import { FolderOpen } from 'lucide-react';
import { useReveal, type RevealTarget } from './files/useReveal';
import { TOUCH_HIT } from './ui/touch';

/**
 * "Open this in Explorer" -- the one control, used by every surface that has
 * files: the files browser, a workspace, a Ralph loop, a workflow's context,
 * and task/prompt outputs. The action itself is `files/useReveal`, which menus
 * carrying the same item share.
 */
type Props = RevealTarget & {
  /** Show the word "Explorer" beside the icon. Off in dense toolbars. */
  label?: boolean;
  title?: string;
  className?: string;
};

export default function RevealButton({ label = true, title, className, ...target }: Props) {
  const reveal = useReveal();
  const onClick = () => { void reveal(target as RevealTarget); };

  return (
    <button
      onClick={onClick}
      title={title || 'Open in Windows Explorer'}
      className={className || `${TOUCH_HIT} h-6 px-2 flex items-center justify-center gap-1 rounded-md text-mini text-fg-muted hover:text-fg hover:bg-surface-2 shrink-0 transition-colors active:opacity-70`}
    >
      <FolderOpen className="w-3 h-3" />{label ? ' Explorer' : ''}
    </button>
  );
}

import { GitCompare, FolderTree } from 'lucide-react';
import { Icon } from '../ui/Icon';
import { useWorkspaceExplorer } from './workspace-explorer-context';

// 28px with a mouse, a 44px box on a finger; the square before: layer is the
// WebKit rounded hit-test fix (ui/AGENTS.md). Hand-rolled rather than `Button`
// because Button has no pressed state yet, and these are toggles. Calm
// (2026-10-27): ON is surface-2 + text-fg, never an accent tint; the count is
// plain mono text.
const toggleClass = (on: boolean, iconOnly: boolean) =>
  `relative inline-flex items-center justify-center gap-1.5 ${iconOnly ? 'px-1.5' : 'px-2.5'} py-1 rounded-md text-cap border ` +
  "before:absolute before:content-[''] before:-inset-px coarse:min-h-11 coarse:min-w-11 " +
  `transition-press duration-100 active:scale-[0.97] ${
    on
      ? 'border-line-strong text-fg bg-surface-2'
      : 'border-line text-fg-2 hover:bg-surface-2 hover:text-fg'
  }`;

/**
 * The Files and Changes toggles of the page's one explorer: Files toggles the
 * LEFT file-tree rail, Changes the RIGHT diff panel. One definition, rendered in
 * the Agent surface's header (AgentLaneExtras) and above the Terminal surface.
 * `iconOnly` (the Agent header on a compact width) drops the words but keeps
 * them as the accessible name; the changed-file count stays visible.
 */
export default function WorkspaceExplorerToggles({ iconOnly = false }: { iconOnly?: boolean }) {
  const { filesOpen, toggleFiles, changesOpen, toggleChanges, changedCount } = useWorkspaceExplorer();
  return (
    <>
      <button
        type="button"
        onClick={toggleFiles}
        aria-pressed={filesOpen}
        className={toggleClass(filesOpen, iconOnly)}
        title="Toggle the Files rail (Ctrl+B)"
      >
        <Icon icon={FolderTree} size={iconOnly ? 'auto' : 'sm'} />
        <span className={iconOnly ? 'sr-only' : undefined}>Files</span>
      </button>
      <button
        type="button"
        onClick={toggleChanges}
        aria-pressed={changesOpen}
        className={toggleClass(changesOpen, iconOnly)}
        title="Toggle the Changes panel"
      >
        <Icon icon={GitCompare} size={iconOnly ? 'auto' : 'sm'} />
        <span className={iconOnly ? 'sr-only' : undefined}>Changes</span>
        {changedCount > 0 && (
          <span className="ml-0.5 font-mono tabular-nums text-mini text-fg-2">
            {changedCount}
          </span>
        )}
      </button>
    </>
  );
}

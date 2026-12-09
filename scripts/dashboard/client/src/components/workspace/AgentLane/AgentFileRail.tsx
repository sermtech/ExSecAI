import { useCallback, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import FileTreePanel from '../../files/FileTreePanel';
import { IconButton } from '../../ui/IconButton';
import { useFocusTrap } from '../../../hooks/useFocusTrap';

/**
 * The Agent page's hideable LEFT file-tree rail -- a persistent, resizable
 * column hosting the full workspace file browser (FileTreePanel) with its
 * create/rename/delete/download CRUD. Replaces the old right-side "Files" tab;
 * the right panel is now Changes-only.
 *
 * Open/collapsed + width are owned by the parent (useAgentRail, localStorage-
 * backed). This component only renders the shell + a drag-to-resize handle and
 * forwards file opens to the in-app editor modal.
 */

interface AgentFileRailProps {
  workspaceId: string;
  width: number;
  onWidthChange: (width: number) => void;
  onCollapse: () => void;
  /** Open a file in the in-app editor modal. */
  onOpenFile: (path: string) => void;
  /**
   * On a phone the rail is a SHEET over the page (CODE-04): a scrim, a titled
   * panel with a Close button, the header and tab bar left visible above it.
   * It used to be a full-screen layer over the header and the tab bar.
   */
  mobile?: boolean;
  /**
   * Folder selected in the rail ('' = workspace root). Fires on mount with the
   * restored selection and on every change; it is where a file dropped on a
   * composer should be saved.
   */
  onSelectedDirChange?: (dir: string) => void;
  /** Offered on a folder's context menu; the folder's workspace-relative path. */
  onOpenTerminalHere?: (dir: string) => void;
}

export default function AgentFileRail({
  workspaceId, width, onWidthChange, onCollapse, onOpenFile, mobile = false, onSelectedDirChange, onOpenTerminalHere,
}: AgentFileRailProps) {
  const railRef = useRef<HTMLDivElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  const draggingRef = useRef(false);
  useFocusTrap(sheetRef, mobile);

  const onResizeMove = useCallback((e: MouseEvent) => {
    if (!draggingRef.current || !railRef.current) return;
    const left = railRef.current.getBoundingClientRect().left;
    onWidthChange(e.clientX - left);
  }, [onWidthChange]);

  const stopResize = useCallback(() => {
    draggingRef.current = false;
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
  }, []);

  useEffect(() => {
    window.addEventListener('mousemove', onResizeMove);
    window.addEventListener('mouseup', stopResize);
    return () => {
      window.removeEventListener('mousemove', onResizeMove);
      window.removeEventListener('mouseup', stopResize);
    };
  }, [onResizeMove, stopResize]);

  const startResize = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    draggingRef.current = true;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
  }, []);

  if (mobile) {
    // Its own sheet at z-overlay, under every dialog and menu the tree opens
    // (FileActionDialog at z-toast). ui/BottomSheet now sits at z-modal and
    // would also work; this one keeps no grabber because nothing drags.
    return createPortal(
      <>
        <div aria-hidden="true" className="fixed inset-0 z-overlay bg-scrim" onClick={onCollapse} />
        <div
          ref={sheetRef}
          role="dialog"
          aria-modal="true"
          aria-label="Explorer"
          className="fixed inset-x-0 bottom-0 z-overlay h-[min(80dvh,40rem)] flex flex-col min-h-0 bg-bg rounded-t-[18px] border-t border-line"
          style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
        >
          <div className="shrink-0 flex items-center justify-between gap-2 pl-4 pr-1 pt-1 border-b border-line">
            <span className="text-body font-semibold text-fg">Explorer</span>
            <IconButton icon={X} label="Close explorer" onClick={onCollapse} />
          </div>
          <div className="flex-1 min-h-0 flex flex-col">
            <FileTreePanel workspaceId={workspaceId} onFileOpen={(f) => onOpenFile(f.path)} onCollapse={onCollapse} onSelectedDirChange={onSelectedDirChange} onOpenTerminalHere={onOpenTerminalHere} />
          </div>
        </div>
      </>,
      document.body,
    );
  }

  return (
    <div
      ref={railRef}
      className="relative shrink-0 self-stretch min-h-0 flex flex-col"
      style={{ width }}
    >
      <FileTreePanel workspaceId={workspaceId} onFileOpen={(f) => onOpenFile(f.path)} onCollapse={onCollapse} onSelectedDirChange={onSelectedDirChange} onOpenTerminalHere={onOpenTerminalHere} />
      {/* Drag-to-resize handle on the rail's right edge. */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize files panel"
        onMouseDown={startResize}
        className="absolute top-0 right-0 h-full w-1.5 translate-x-1/2 cursor-col-resize z-10 hover:bg-[var(--accent-primary)]/30 transition-colors"
      />
    </div>
  );
}

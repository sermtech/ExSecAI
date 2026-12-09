import { useCallback, useRef, useState, type DragEvent } from 'react';
import { hasOsFiles } from './dragPayload';

/**
 * Per-element OS-file drop state, used by every file-browser row so a drop can
 * target that row's folder instead of the panel root.
 *
 * Two behaviours are load-bearing:
 *  - a NESTING COUNTER, the same technique DropZone uses: a row's own children
 *    fire dragenter/dragleave as the pointer crosses them, so a boolean would
 *    flicker the highlight;
 *  - STOP PROPAGATION on every phase while the drag is ours, so the panel-level
 *    DropZone behind the row neither shows its own overlay at the same time nor
 *    uploads the same files a second time into the panel's default folder.
 *
 * Only OS file drags are accepted (`hasOsFiles` reads `dt.types`, the one thing
 * readable during dragover). An internal row drag carries our own mime instead,
 * so dragging a row across other rows lights none of them up.
 */
export interface OsFileDropProps {
  onDragEnter: (e: DragEvent<HTMLElement>) => void;
  onDragOver: (e: DragEvent<HTMLElement>) => void;
  onDragLeave: (e: DragEvent<HTMLElement>) => void;
  onDrop: (e: DragEvent<HTMLElement>) => void;
}

export function useOsFileDrop(
  onFiles: (files: File[]) => void,
  disabled = false,
): { isOver: boolean; dropProps: OsFileDropProps } {
  const [isOver, setIsOver] = useState(false);
  const depth = useRef(0);

  const accepts = useCallback(
    (e: DragEvent<HTMLElement>) => !disabled && hasOsFiles(e.dataTransfer),
    [disabled],
  );

  const onDragEnter = useCallback((e: DragEvent<HTMLElement>) => {
    if (!accepts(e)) return;
    e.preventDefault();
    e.stopPropagation();
    depth.current += 1;
    setIsOver(true);
  }, [accepts]);

  const onDragOver = useCallback((e: DragEvent<HTMLElement>) => {
    if (!accepts(e)) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'copy';
  }, [accepts]);

  const onDragLeave = useCallback((e: DragEvent<HTMLElement>) => {
    if (!accepts(e)) return;
    e.stopPropagation();
    depth.current -= 1;
    if (depth.current <= 0) {
      depth.current = 0;
      setIsOver(false);
    }
  }, [accepts]);

  const onDrop = useCallback((e: DragEvent<HTMLElement>) => {
    if (!accepts(e)) return;
    e.preventDefault();
    e.stopPropagation();
    depth.current = 0;
    setIsOver(false);
    const files = Array.from(e.dataTransfer.files ?? []);
    if (files.length) onFiles(files);
  }, [accepts, onFiles]);

  return { isOver, dropProps: { onDragEnter, onDragOver, onDragLeave, onDrop } };
}

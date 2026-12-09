import { useState, useRef, useCallback } from 'react';
import { hasInternalFileDrag, decodeFileDrag, type FileDragPayload } from '../files/dragPayload';

/**
 * Drop-target wiring for INTERNAL file-browser drags (the app's custom mime),
 * shared by the IDE's terminal panel and editor surface. Depth-counted
 * enter/leave so child elements do not flicker the overlay, and only drags
 * carrying our mime are accepted at all -- OS files and stray text selections
 * fall through untouched.
 */
export function useInternalFileDrag(onPayload: (payload: FileDragPayload) => void) {
  const [dragOver, setDragOver] = useState(false);
  const depth = useRef(0);

  const onDragEnter = useCallback((e: React.DragEvent) => {
    if (!hasInternalFileDrag(e.dataTransfer)) return;
    e.preventDefault();
    depth.current += 1;
    setDragOver(true);
  }, []);

  const onDragOver = useCallback((e: React.DragEvent) => {
    if (!hasInternalFileDrag(e.dataTransfer)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  }, []);

  const onDragLeave = useCallback(() => {
    depth.current = Math.max(0, depth.current - 1);
    if (depth.current === 0) setDragOver(false);
  }, []);

  const onDrop = useCallback((e: React.DragEvent) => {
    depth.current = 0;
    setDragOver(false);
    const payload = decodeFileDrag(e.dataTransfer);
    if (!payload) return; // not one of our drags
    e.preventDefault();
    e.stopPropagation();
    onPayload(payload);
  }, [onPayload]);

  return { dragOver, dragProps: { onDragEnter, onDragOver, onDragLeave, onDrop } };
}

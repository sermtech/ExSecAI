import { useState, useRef, type ReactNode, type DragEvent } from 'react';
import { UploadCloud } from 'lucide-react';
import { hasOsFiles } from './dragPayload';

interface DropZoneProps {
  onFiles: (files: File[]) => void;
  label?: string;
  disabled?: boolean;
  className?: string;
  children: ReactNode;
}

/**
 * Wraps content and accepts dragged-in files, showing a dashed overlay while a
 * file drag is over it. Uses a nesting counter so child dragenter/leave events
 * don't flicker the overlay. The overlay is pointer-events-none so the drop
 * still lands on this container.
 */
export default function DropZone({ onFiles, label = 'Drop files to upload', disabled, className = '', children }: DropZoneProps) {
  const [dragging, setDragging] = useState(false);
  const depth = useRef(0);

  const onDragEnter = (e: DragEvent<HTMLDivElement>) => {
    if (disabled || !hasOsFiles(e.dataTransfer)) return;
    e.preventDefault();
    depth.current += 1;
    setDragging(true);
  };
  const onDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (disabled || !hasOsFiles(e.dataTransfer)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  };
  const onDragLeave = () => {
    if (disabled) return;
    depth.current -= 1;
    if (depth.current <= 0) { depth.current = 0; setDragging(false); }
  };
  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    if (disabled) return;
    e.preventDefault();
    depth.current = 0;
    setDragging(false);
    const files = Array.from(e.dataTransfer?.files ?? []);
    if (files.length) onFiles(files);
  };
  // Capture phase, so the overlay clears even when a descendant (a file-browser
  // row claiming the drop for its own folder) stops the event before it bubbles
  // here. Resetting only -- the drop itself stays the descendant's.
  const onDropCapture = () => {
    depth.current = 0;
    setDragging(false);
  };

  return (
    <div
      className={`relative ${className}`}
      onDragEnter={onDragEnter}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDropCapture={onDropCapture}
      onDrop={onDrop}
    >
      {children}
      {dragging && (
        <div className="absolute inset-0 z-header flex items-center justify-center pointer-events-none" aria-hidden="true">
          <div className="absolute inset-2 rounded-xl border-2 border-dashed border-accent bg-[var(--accent-subtle)]" />
          <div className="relative flex flex-col items-center gap-2 text-accent">
            <UploadCloud className="w-8 h-8" />
            <span className="text-body font-semibold">{label}</span>
          </div>
        </div>
      )}
    </div>
  );
}

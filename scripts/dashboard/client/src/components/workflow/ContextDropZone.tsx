import { useState, useRef, type ChangeEvent, type DragEvent } from 'react';
import { Upload } from 'lucide-react';
import { Button } from '../ui/Button';
import { useUploadWorkflowContext } from '../../hooks/useWorkflowContext';
import { hasOsFiles } from '../files/dragPayload';

interface ContextDropZoneProps {
  workflowId: string;
  /** Targets `branches/<branch>/context` instead of the workflow context dir. */
  branch?: string;
}

/**
 * Drop target for workflow context documents. The upload mutation owns the
 * toasts and the list invalidation, so a failure is always visible and a
 * success always refreshes the Context list.
 *
 * Drag state uses a nesting counter (same technique as
 * `components/files/DropZone.tsx`): a bare dragover/dragleave pair flickers
 * every time the pointer crosses a child element.
 */
export default function ContextDropZone({ workflowId, branch }: ContextDropZoneProps) {
  const [dragging, setDragging] = useState(false);
  const depth = useRef(0);
  const uploadMut = useUploadWorkflowContext();
  const pickerRef = useRef<HTMLInputElement>(null);

  const onDragEnter = (e: DragEvent<HTMLDivElement>) => {
    if (!hasOsFiles(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    depth.current += 1;
    setDragging(true);
  };

  const onDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (!hasOsFiles(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'copy';
  };

  const onDragLeave = () => {
    depth.current -= 1;
    if (depth.current <= 0) { depth.current = 0; setDragging(false); }
  };

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    depth.current = 0;
    setDragging(false);

    const files = Array.from(e.dataTransfer?.files ?? []);
    if (files.length === 0) return;
    uploadMut.mutate({ id: workflowId, files, branch });
  };

  // A phone has no drag source for OS files, so the zone also offers a picker.
  // Same upload call as a drop.
  const onPick = (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (files.length === 0) return;
    uploadMut.mutate({ id: workflowId, files, branch });
  };

  return (
    <div
      onDragEnter={onDragEnter}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      className={`border-2 border-dashed rounded-lg p-6 text-center transition-colors ${
        dragging
          ? 'border-accent bg-accent/5'
          : 'border-line hover:border-line'
      }`}
    >
      <Upload className={`w-6 h-6 mx-auto mb-2 ${dragging ? 'text-accent' : 'text-fg-2'}`} />
      <p className="text-cap text-fg-2">
        {uploadMut.isPending ? 'Uploading...' : 'Drop context documents here'}
      </p>
      <p className="text-micro text-fg-2 mt-1">
        Up to 20 files, 50MB each{branch ? ` -- branch ${branch}` : ''}
      </p>
      <input ref={pickerRef} type="file" multiple hidden onChange={onPick} aria-label="Choose context documents" />
      <Button className="mt-3" icon={Upload} disabled={uploadMut.isPending} onClick={() => pickerRef.current?.click()}>
        Choose files
      </Button>
    </div>
  );
}

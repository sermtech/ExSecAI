import { useCallback, useState, type DragEvent, type ClipboardEvent } from 'react';
import { decodeFileDrag, hasInternalFileDrag, hasOsFiles } from '../components/files/dragPayload';
import {
  appendReference,
  buildFileReference,
  dragScopeRefusal,
  partitionDroppedFiles,
  resolveUploadDir,
  type ComposerScope,
} from '../lib/composer-drop';
import { useFileUpload } from './useFileUpload';
import { useSurfaceNotice } from './useSurfaceNotice';

/**
 * The ONE drag / drop / paste handler set for a chat composer. ChatPanel,
 * AgentLane and AgentDock each carried a near-identical copy that inlined the
 * dropped file and quietly skipped anything it could not read; this replaces all
 * three.
 *
 * Two kinds of drag land here and they behave differently:
 *  - an OS file drag SAVES every file to disk (whatever its type) and then adds
 *    a reference to the saved path to the composer text;
 *  - a drag from a file browser row is already on disk, so it only adds the
 *    reference -- no network call at all.
 * A paste of files is a drop of those files, and so is a pick with the
 * paperclip (`acceptFiles`).
 *
 * The hook only ever ADDS text. It never clears or rewrites what the user has
 * typed, so a failed upload cannot eat a half-written message.
 */

export interface ComposerDropOptions {
  /** What this composer can reach. `null` = nothing; see `dragScopeRefusal`. */
  scope: ComposerScope | null;
  /** Folder selected in the workspace file rail; ignored for a project composer. */
  selectedDir?: string;
  /** Called with the text to add to the composer (paths, never a replacement). */
  onInsertReference: (reference: string) => void;
  /** Images additionally go down the existing inline vision path. */
  onInlineImages?: (files: File[]) => void;
  /**
   * Every refusal and every failure, with the reason.
   *
   * The user always sees a toast: an upload failure is toasted by
   * `useFileUpload` (which owns the request), and a scope refusal -- which no
   * other layer knows about -- is toasted here. This callback is the caller's
   * seam onto both, so nothing is swallowed silently.
   */
  onError?: (message: string) => void;
}

export interface ComposerDropHandlers {
  isDragOver: boolean;
  onDragOver: (e: DragEvent) => void;
  onDragLeave: (e: DragEvent) => void;
  onDrop: (e: DragEvent) => void;
  onPaste: (e: ClipboardEvent) => void;
  /**
   * The user chose these files by some other means -- the paperclip picker.
   *
   * Same path as a drop of the same files, which is the whole point: picking a
   * .docx used to reach `useAttachments.addFiles` directly and produce a
   * console warning and nothing else, while dragging it saved and referenced
   * it. One intent must not have two outcomes, one of them invisible.
   */
  acceptFiles: (files: FileList | File[]) => void;
}

/** Message text of a rejected upload, without inventing one when it is absent. */
function failureMessage(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  return String(err);
}

export function useComposerDrop({
  scope,
  selectedDir,
  onInsertReference,
  onInlineImages,
  onError,
}: ComposerDropOptions): ComposerDropHandlers {
  const [isDragOver, setIsDragOver] = useState(false);
  const showNotice = useSurfaceNotice();
  const { mutateAsync } = useFileUpload(scope?.kind === 'workspace' ? scope.workspaceId : undefined);

  const refuse = useCallback((message: string) => {
    showNotice('error', message);
    onError?.(message);
  }, [showNotice, onError]);

  const saveAndReference = useCallback(async (files: File[]) => {
    if (files.length === 0) return;
    if (!scope) {
      refuse('This panel is not bound to a workspace, so a dropped file has nowhere to go.');
      return;
    }

    const { toUpload, toInline } = partitionDroppedFiles(files);
    // Inline FIRST: the vision path is local work, and it must still happen even
    // if the save fails (the model can still see the image).
    if (toInline.length > 0) onInlineImages?.(toInline);

    let result;
    try {
      result = await mutateAsync({ dir: resolveUploadDir(scope, selectedDir), files: toUpload });
    } catch (err) {
      // useFileUpload already raised the error toast (useDomainMutation owns it),
      // so this re-surfaces the reason to the caller and stops. The composer text
      // is deliberately left exactly as the user typed it.
      onError?.(failureMessage(err));
      return;
    }

    // A 2xx that saved nothing: useFileUpload toasted SUCCESS for it, so this is
    // the only place that can tell the user their file is not there. Left
    // unhandled it was a throw out of an async void call -- console only.
    if (result.saved.length === 0) {
      refuse('The server accepted the upload but reported no saved file, so there is nothing to reference.');
      return;
    }

    onInsertReference(buildFileReference(result.saved.map((s) => s.path)));
  }, [scope, selectedDir, mutateAsync, onInsertReference, onInlineImages, onError, refuse]);

  const onDragOver = useCallback((e: DragEvent) => {
    const dt = e.dataTransfer;
    // `types` is all a dragover handler may read (the browser blocks getData
    // here), and it is enough to tell a droppable drag from a text selection.
    if (!dt || (!hasOsFiles(dt) && !hasInternalFileDrag(dt))) return;
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(true);
  }, []);

  const onDragLeave = useCallback((e: DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    // Leaving for a child element is not leaving the composer.
    const related = e.relatedTarget as Node | null;
    if (!related || !e.currentTarget.contains(related)) {
      setIsDragOver(false);
    }
  }, []);

  const onDrop = useCallback((e: DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(false);

    const dt = e.dataTransfer;
    if (!dt) return;

    if (hasInternalFileDrag(dt)) {
      const payload = decodeFileDrag(dt);
      // A malformed payload under our own mime is not one of our drags.
      if (!payload) return;
      const refusal = dragScopeRefusal(payload, scope);
      if (refusal) {
        refuse(refusal);
        return;
      }
      onInsertReference(buildFileReference([payload.path]));
      return;
    }

    const files = Array.from(dt.files ?? []);
    if (files.length > 0) void saveAndReference(files);
  }, [scope, onInsertReference, refuse, saveAndReference]);

  const onPaste = useCallback((e: ClipboardEvent) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const files: File[] = [];
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item.kind !== 'file') continue;
      const file = item.getAsFile();
      if (file) files.push(file);
    }
    if (files.length === 0) return;
    e.preventDefault();
    void saveAndReference(files);
  }, [saveAndReference]);

  const acceptFiles = useCallback((files: FileList | File[]) => {
    void saveAndReference(Array.from(files));
  }, [saveAndReference]);

  return { isDragOver, onDragOver, onDragLeave, onDrop, onPaste, acceptFiles };
}

/** Re-exported so a composer needs one import to add a reference to its text. */
export { appendReference };

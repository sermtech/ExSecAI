import { useCallback, useEffect, useRef, type MutableRefObject } from 'react';
import { createEchoLog } from './editor-echo';

/**
 * The slice of a Monaco editor this hook needs. Narrow on purpose: it is what
 * makes the hook testable without a real editor, which cannot run in jsdom.
 */
export interface ContentSyncEditor {
  getModel(): {
    getValue(): string;
    getFullModelRange(): unknown;
    applyEdits(edits: unknown[]): void;
  } | null;
  getSelection(): unknown;
  setSelection(selection: never): void;
  executeEdits(source: string, edits: unknown[]): void;
  pushUndoStop(): void;
}

/**
 * What both editors cast their own ref to, and WHY the cast is unavoidable.
 *
 * It is not that a real Monaco editor lacks anything above. `ITextModel`'s
 * `applyEdits` is OVERLOADED, and an overloaded method loses the bivariance
 * that would let its parameter match this interface's `unknown[]`; the
 * compiler says exactly that if the cast is removed. Widening the interface to
 * monaco's own edit types would drag monaco into this hook, which is precisely
 * what keeps it testable in jsdom.
 *
 * A helper FUNCTION taking the ref would read better and is not available:
 * `react-hooks/refs` forbids passing a ref to a function during render. So it
 * is a type, cast at each editor, explained once here.
 */
export type ContentSyncEditorRef = MutableRefObject<ContentSyncEditor | null>;

interface ContentSync {
  /** Call for every value the editor emits, so its own echoes are recognised. */
  rememberEmission(value: string): void;
  /**
   * Call from onMount. The editor does not exist during the first render, so
   * any content that arrived before it did was skipped and would otherwise
   * wait for the NEXT change to be applied.
   */
  syncNow(): void;
}

/**
 * Applies ONLY genuinely external content to a Monaco editor.
 *
 * @monaco-editor/react's own `value` sync replaces the entire document with
 * `forceMoveMarkers: true` whenever the prop stops matching the buffer, and
 * that flag drags every marker -- the caret included -- to the end of the
 * replaced range. Both editors here therefore withhold `value` and route
 * external text through this hook instead.
 *
 * The discriminator is that the editor knows what it emitted; see
 * `editor-echo.ts` for why a stale echo is indistinguishable from an external
 * change without it, and `test/manual/markdown-caret-repro.mjs` for the
 * measurements.
 */
export function useEditorContentSync({
  editorRef,
  content,
  identity,
  readOnly = false,
}: {
  editorRef: MutableRefObject<ContentSyncEditor | null>;
  content: string;
  /** Changing this discards the emission history -- a different document. */
  identity: string;
  readOnly?: boolean;
}): ContentSync {
  const echoRef = useRef(createEchoLog());
  // What the editor was seeded with, so the first prop after mount is not
  // mistaken for an external change.
  const seedRef = useRef(content);
  const identityRef = useRef(identity);

  const rememberEmission = useCallback((value: string) => {
    echoRef.current.remember(value);
  }, []);

  useEffect(() => {
    if (identityRef.current === identity) return;
    identityRef.current = identity;
    echoRef.current.reset();
  }, [identity]);

  // Mirrored in the effect below, not during render: `syncNow` is called from
  // the editor's onMount, which fires long after the effect has run at least
  // once, so these are always current by the time it reads them.
  const contentRef = useRef(content);
  const readOnlyRef = useRef(readOnly);

  const apply = useCallback(() => {
    const editor = editorRef.current;
    if (!editor) return;
    const model = editor.getModel();
    if (!model) return;
    const next = contentRef.current;
    if (next === model.getValue()) return;      // already in sync
    if (next === seedRef.current) return;       // the mount seed, echoed back
    if (echoRef.current.authored(next)) return; // our own typing, arriving late

    const selection = editor.getSelection();
    const edit = {
      range: model.getFullModelRange(),
      text: next,
      // Markers are NOT force-moved: an external change must not relocate the
      // caret. The selection is restored below and Monaco clamps it when the
      // new text is shorter.
      forceMoveMarkers: false,
    };
    if (readOnlyRef.current) {
      // executeEdits is refused on a read-only editor, so the update would
      // vanish with no error at all.
      model.applyEdits([edit]);
    } else {
      editor.executeEdits('external', [edit]);
      editor.pushUndoStop();
    }
    if (selection) editor.setSelection(selection as never);
    echoRef.current.reset();
    seedRef.current = next;
  }, [editorRef]);

  useEffect(() => {
    contentRef.current = content;
    readOnlyRef.current = readOnly;
    apply();
  }, [content, readOnly, apply]);

  return { rememberEmission, syncNow: apply };
}

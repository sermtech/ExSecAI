import { useCallback, useEffect, useRef, type ChangeEvent, type Dispatch, type KeyboardEvent, type SetStateAction } from 'react';
import type { TriggerDropdownHandle } from '../components/chat/TriggerDropdown';

/**
 * The composer's refs and handlers: the four refs, the growing textarea, and the
 * six handlers ChatPanel, AgentLane and AgentDock each wrote out separately.
 *
 * THE TEXT STATE STAYS WITH THE SURFACE, deliberately. An earlier version of
 * this hook owned `input`, and that produced a genuine cycle: `useComposerDrop`
 * needs `setInput` (a dropped file appends its path), while this hook needs
 * `drop.acceptFiles` (the paperclip takes the same path as a drop). Beyond the
 * drop, the text is read by `useWorkspaceFileList` and `useSlashMentions` and
 * written by rewind, seeding and the chat trigger -- so it is surface state that
 * several things share, not composer-private state. Passing it in keeps the
 * ordering honest instead of hiding it behind refs.
 *
 * WHAT IS DELIBERATELY NOT IN HERE, because folding it in would need flags that
 * read worse than the duplication removed:
 *
 *   - ChatPanel's shell-style command history, passed as `onUnhandledKeyDown`
 *     and tried only after the built-ins decline -- exactly where it sat inline.
 *   - the workspace surfaces' `slashDismissed` flag, as `onTextChanged`.
 *
 * The caret is read in a requestAnimationFrame because `selectionStart` is not
 * yet updated when React's onChange fires; reading it synchronously returns the
 * position from BEFORE the edit, which puts the slash-command dropdown's trigger
 * token in the wrong place.
 */

/** Matches the max-height each surface applied to its growing textarea. */
/** The composer textarea grows with its text up to this height, then scrolls. */
export const TEXTAREA_MAX_HEIGHT = 96;

export interface UseChatComposerOptions {
  input: string;
  setInput: Dispatch<SetStateAction<string>>;
  setCursor: Dispatch<SetStateAction<number>>;
  /** Enter (without shift) sends. */
  onSend: () => void;
  /** Ctrl+C aborts, but only mid-stream. */
  onAbort: () => void;
  isStreaming: boolean;
  /** A picked file takes the same path as a dropped one, so every type is saved
   *  and referenced rather than silently ignored. */
  acceptFiles: (files: FileList) => void;
  /** Tried AFTER the built-in keys decline. */
  onUnhandledKeyDown?: (e: KeyboardEvent<HTMLTextAreaElement>) => void;
  /** Fired on every text change, for state the surface owns. */
  onTextChanged?: () => void;
  /** Focus the textarea after a quick-prompt chip is clicked. */
  focusOnQuickPrompt?: boolean;
}

export interface ChatComposerState {
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  fileInputRef: React.RefObject<HTMLInputElement | null>;
  inputAreaRef: React.RefObject<HTMLDivElement | null>;
  dropdownRef: React.RefObject<TriggerDropdownHandle | null>;
  onInputChange: (value: string) => void;
  onKeyDown: (e: KeyboardEvent<HTMLTextAreaElement>) => void;
  onFilePick: () => void;
  onFileInputChange: (e: ChangeEvent<HTMLInputElement>) => void;
  onVoiceTextUpdate: (text: string) => void;
  onQuickPrompt: (prompt: string) => void;
  focus: () => void;
}

export function useChatComposer({
  input,
  setInput,
  setCursor,
  onSend,
  onAbort,
  isStreaming,
  acceptFiles,
  onUnhandledKeyDown,
  onTextChanged,
  focusOnQuickPrompt = false,
}: UseChatComposerOptions): ChatComposerState {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const inputAreaRef = useRef<HTMLDivElement>(null);
  const dropdownRef = useRef<TriggerDropdownHandle>(null);

  // Grow with the text, up to a ceiling; past that the textarea scrolls rather
  // than eating the transcript.
  useEffect(() => {
    const ta = textareaRef.current;
    if (!ta) return;
    ta.style.height = 'auto';
    ta.style.height = Math.min(ta.scrollHeight, TEXTAREA_MAX_HEIGHT) + 'px';
  }, [input]);

  const focus = useCallback(() => { textareaRef.current?.focus(); }, []);

  const onInputChange = useCallback((value: string) => {
    setInput(value);
    onTextChanged?.();
    // See the header note: selectionStart lags React's onChange by a frame.
    requestAnimationFrame(() => {
      setCursor(textareaRef.current?.selectionStart ?? value.length);
    });
  }, [setInput, setCursor, onTextChanged]);

  const onKeyDown = useCallback((e: KeyboardEvent<HTMLTextAreaElement>) => {
    // The slash/mention dropdown gets first refusal on arrows, enter, tab, esc.
    if (dropdownRef.current?.handleKeyDown(e)) return;
    if (e.ctrlKey && e.key === 'c' && isStreaming) {
      e.preventDefault();
      onAbort();
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      onSend();
      return;
    }
    onUnhandledKeyDown?.(e);
  }, [isStreaming, onAbort, onSend, onUnhandledKeyDown]);

  const onFilePick = useCallback(() => {
    fileInputRef.current?.click();
  }, []);

  const onFileInputChange = useCallback((e: ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      acceptFiles(e.target.files);
      e.target.value = ''; // so the same file can be picked twice running
    }
  }, [acceptFiles]);

  const onVoiceTextUpdate = useCallback((text: string) => {
    setInput((prev) => (prev ? `${prev} ${text}` : text));
  }, [setInput]);

  const onQuickPrompt = useCallback((prompt: string) => {
    setInput(prompt);
    if (focusOnQuickPrompt) textareaRef.current?.focus();
  }, [setInput, focusOnQuickPrompt]);

  return {
    textareaRef, fileInputRef, inputAreaRef, dropdownRef,
    onInputChange, onKeyDown, onFilePick, onFileInputChange,
    onVoiceTextUpdate, onQuickPrompt, focus,
  };
}

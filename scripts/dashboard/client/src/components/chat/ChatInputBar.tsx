import { useLayoutEffect, useRef, useState } from 'react';
import type { RefObject, KeyboardEvent, DragEvent, ClipboardEvent, ReactNode } from 'react';
import { Paperclip, FileText, Loader2, X, ArrowUp, Square, MonitorUp, MonitorPlay, Plus, Monitor, Check, AlertTriangle } from 'lucide-react';
import { DropdownMenu } from '../DropdownMenu';
import { MENU_ROW } from '../ui/OverflowMenu';
import type { AttachmentEntry } from '../../hooks/useAttachments';
import type { ScreenShareControl } from '../../hooks/useComposerScreenShare';
import VoiceInput from '../VoiceInput';
import { mirrorParts, type ComposerPreview, type LivePreview } from '../../lib/livePreview';
import { TOUCH_HIT } from './touch';
import { TouchCheckbox } from '../ui/TouchCheckbox';
import type { VoiceSocket } from '../../hooks/useVoiceSession';
import { useAttachView } from './AttachViewChip';
import { TEXTAREA_MAX_HEIGHT } from '../../hooks/useChatComposer';

export interface ChatInputBarProps {
  input: string;
  isConnected: boolean;
  isStreaming: boolean;
  /** A stop was sent and is not yet confirmed: the Stop button pulses, and one more press forces. */
  isStopping?: boolean;
  isMobile: boolean;
  hasAttachments: boolean;
  attachments: AttachmentEntry[];
  /** Whether the active chat model can receive images. Defaults to true. */
  imagesSupported?: boolean;
  isDragOver: boolean;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  fileInputRef: RefObject<HTMLInputElement | null>;
  onInputChange: (value: string) => void;
  onKeyDown: (e: KeyboardEvent<HTMLTextAreaElement>) => void;
  onPaste: (e: ClipboardEvent) => void;
  onSend: () => void;
  onAbort: () => void;
  onFilePick: () => void;
  onFileInputChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  /**
   * Attach a screenshot. OMITTED on a surface that cannot capture one -- every
   * phone, and any insecure origin, where `getDisplayMedia` does not exist. The
   * button is then absent rather than present-and-failing, because a control
   * that opens a picker the platform will never show reads as broken.
   */
  onScreenCapture?: () => void;
  /**
   * A LIVE screen share feeding this composer. OMITTED where the platform
   * cannot share a screen, same rule as `onScreenCapture`. When `active`, the
   * held frames ride the next message -- nothing leaves the machine until then.
   * Built by `screenShareControl`, which is the one place that decides when
   * these controls appear and what they expose.
   */
  screenShare?: ScreenShareControl;
  onRemoveAttachment: (id: string) => void;
  onDragOver: (e: DragEvent) => void;
  onDragLeave: (e: DragEvent) => void;
  onDrop: (e: DragEvent) => void;
  onVoiceTextUpdate: (text: string) => void;
  onVoiceAutoSend: (text: string) => void;
  /** The surface's voice transport, passed straight through to the mic. */
  /** The surface's voice transport. OMITTED on a surface that has none, which
   *  makes the mic fail loudly ("Voice is not available in this panel") instead
   *  of opening a live microphone that streams into nothing. */
  serverStt?: VoiceSocket;
  /** Open the surface's one Voice settings panel (mic gear). */
  onOpenVoiceSettings: () => void;
  /**
   * This composer's mic is the one the headset button toggles, and a
   * `composer_send` press sends through `onSend` (VoiceInput `headsetTarget`).
   * Set by the MAIN chat window only; the workspace lanes and dock leave it off.
   */
  headsetTarget?: boolean;
  /** Draw the mic. False on the passive pane of a split (voice follows focus). Default true. */
  voice?: boolean;
  /** Called when textarea receives focus (used for mobile keyboard handling) */
  onTextareaFocus?: () => void;
  /**
   * The surface's pickers (agent, model, factory, Fast), drawn in the
   * composer's own toolbar after "+" (calm redesign). Absent: none.
   */
  tools?: ReactNode;
  /**
   * The keyboard hint under the composer, mouse and keyboard only (hidden on
   * touch). `basic` names Enter / Shift+Enter (and Ctrl+V while the model sees
   * images); `commands` adds the / and @ menus of a surface that has them.
   * Absent: no hint line, and the placeholder keeps its own Ctrl+V tip.
   */
  hint?: 'basic' | 'commands';
  /**
   * "Attach current view" as the last row of the "+" menu (calm D11; it used to
   * be a chip row above the composer). Picking it describes the page behind the
   * panel and STAGES that text in the composer -- never sends it. Given, "+" is
   * always a menu, on a phone too. Absent: no such row.
   */
  attachView?: { onStage: (block: string) => void };
  /**
   * The live words a wake turn or desk dictation is hearing for THIS composer
   * (`useComposerSeed#useComposerPreview`). Drawn like the mic's own preview,
   * which wins while both are live. Absent: none.
   */
  remotePreview?: ComposerPreview | null;
  children?: React.ReactNode;
}

const NO_STAGE = () => {};

/** The page the attached view will describe, from the document title ("Tasks - ExSecAI" -> "Tasks"). */
function currentPageName(): string {
  return document.title.replace(/\s+-\s+ExSecAI$/, '').trim();
}

/** The composer toolbar's ghost buttons ("+"): 32px with a mouse, 44px on a finger. */
const COMPOSER_ICON_BTN = `${TOUCH_HIT} shrink-0 w-8 h-8 flex items-center justify-center rounded-md text-fg-2 hover:text-fg hover:bg-surface transition-all active:scale-[0.97] disabled:opacity-30 disabled:cursor-not-allowed`;

/** Send and Stop: a 32px circle filled with the text colour, never the accent (one accent fill per screen). */
const ROUND_BTN = `${TOUCH_HIT} shrink-0 w-8 h-8 flex items-center justify-center rounded-full bg-fg text-bg transition-all active:scale-95`;

const SEP = ' \u00b7 ';

function composerPlaceholder(isConnected: boolean, isMobile: boolean, imagesSupported: boolean, hinted: boolean): string {
  if (!isConnected) return 'Connecting...';
  // With a hint line the Ctrl+V tip lives there; the other way in is the
  // mic right below (its tooltip says "Hold to record"), so the placeholder need not say it.
  if (hinted) return 'Message the agent';
  // The Ctrl+V hint is meaningless on a phone -- there is no keyboard
  // shortcut to paste an image with, whether or not the model accepts one.
  if (isMobile) return 'Message the agent...';
  if (imagesSupported) return 'Message the agent... (paste images with Ctrl+V)';
  return 'Message the agent...';
}

function hintText(hint: 'basic' | 'commands', imagesSupported: boolean): string {
  const parts = ['Enter to send', 'Shift+Enter for a new line'];
  if (hint === 'commands') parts.push('/ for commands', '@ to mention an agent, skill, prompt or file');
  if (imagesSupported) parts.push('Ctrl+V pastes images');
  return parts.join(SEP);
}

export default function ChatInputBar({
  input,
  isConnected,
  isStreaming,
  isStopping = false,
  isMobile,
  hasAttachments,
  attachments,
  imagesSupported = true,
  isDragOver,
  textareaRef,
  fileInputRef,
  onInputChange,
  onKeyDown,
  onPaste,
  onSend,
  onAbort,
  onFilePick,
  onFileInputChange,
  onScreenCapture,
  screenShare,
  onRemoveAttachment,
  onDragOver,
  onDragLeave,
  onDrop,
  onVoiceTextUpdate,
  onVoiceAutoSend,
  serverStt,
  onOpenVoiceSettings,
  headsetTarget,
  voice = true,
  onTextareaFocus,
  tools,
  hint,
  attachView,
  remotePreview,
  children,
}: ChatInputBarProps) {
  const view = useAttachView(attachView?.onStage ?? NO_STAGE);
  const attachTitle = imagesSupported
    ? 'Attach files -- saved and referenced by path'
    : 'Attach files -- saved and referenced by path; the current model cannot see images';
  // "+" is a menu only when it has more than one way in; on a phone (no
  // screen capture, no attach-view) it is the paperclip itself.
  const plusIsMenu = Boolean(onScreenCapture || screenShare || attachView);
  // The words being recognised, drawn IN the box where they will land
  // (docs/plans/2026-10-29-composer-live-dictation-preview.md). Never part of
  // `input`, so Send, drafts and the queue cannot pick up a half-heard word.
  const [micPreview, setMicPreview] = useState<LivePreview | null>(null);
  const livePreview: ComposerPreview | null = micPreview ?? remotePreview ?? null;
  const mirror = livePreview ? mirrorParts(input, livePreview) : null;
  const mirrorRef = useRef<HTMLDivElement>(null);
  // Past the height cap the newest words stay in view.
  useLayoutEffect(() => {
    const m = mirrorRef.current;
    if (m) m.scrollTop = m.scrollHeight;
  }, [input, livePreview]);
  return (
    <>
      {/* Hidden file input. No `accept` filter: a picked file takes the same
          path as a dropped one -- it is SAVED to disk and referenced by path,
          whatever its type -- so a dialog that hides .docx / .zip / .mp4 would
          make the picker refuse what the drop accepts. `imagesSupported` still
          annotates the button and placeholder; the vision guard itself is
          server-side. */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        onChange={onFileInputChange}
        className="hidden"
      />

      {/* Input area with drag-drop zone. Calm redesign: ONE roomy box -- the
          text on top, a toolbar under it ("+", the surface's pickers, the mic,
          send) -- and a keyboard hint below on a mouse-and-keyboard device. */}
      <div
        className="@container relative px-3 pt-1.5 pb-3 shrink-0"
        style={{ paddingBottom: isMobile ? 'max(0.75rem, env(safe-area-inset-bottom))' : undefined }}
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
      >
        <div className="mx-auto w-full max-w-3xl">
        {isDragOver && (
          <div className="text-center text-fg text-xs font-medium mb-1.5">
            Drop files to attach
          </div>
        )}
        {children}
        {/* The "+" menu's Attach current view closes the menu at once, so its
            progress and any failure are said here, beside the composer. */}
        {attachView && (view.phase !== 'idle' || view.error) && (
          <div className="flex items-center gap-1.5 mb-1.5 text-cap">
            {view.phase === 'busy' && (
              <span className="inline-flex items-center gap-1.5 text-fg-muted"><Loader2 className="w-3.5 h-3.5 animate-spin" />Attaching current view</span>
            )}
            {view.phase === 'staged' && (
              <span className="inline-flex items-center gap-1.5 text-ok"><Check className="w-3.5 h-3.5" />View attached</span>
            )}
            {view.error && (
              <span className="inline-flex items-center gap-1.5 text-err" role="alert">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                {view.error}
              </span>
            )}
          </div>
        )}
        {/* A share must always have a VISIBLE owner: while one is running there
            is an unmissable marker with the off switch on it, so the sharing
            state can never be something only Chrome's own bar knows about. */}
        {screenShare?.active && (
          <div className="flex flex-wrap items-center gap-1.5 mb-1.5 text-xs">
            <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-err/10 text-err font-medium">
              <span className="w-1.5 h-1.5 rounded-full bg-err animate-pulse" />
              Sharing screen
            </span>
            <span className="text-fg-muted">
              {screenShare.proactive
                ? 'watching, and will speak up if it spots something'
                : 'the latest frames ride your next message'}
            </span>
            {screenShare.onProactiveChange && (
              <label className="flex items-center gap-1.5 text-fg-2 cursor-pointer select-none">
                <TouchCheckbox
                  checked={!!screenShare.proactive}
                  onChange={(on) => screenShare.onProactiveChange?.(on)}
                />
                Speak up unprompted
              </label>
            )}
            <button
              onClick={screenShare.onToggle}
              className={`${TOUCH_HIT} ml-auto px-2 py-0.5 rounded text-fg-2 hover:text-fg hover:bg-surface-2 transition-colors active:opacity-70`}
            >
              Stop
            </button>
          </div>
        )}
        <div
          className={`rounded-2xl border bg-surface-2 pl-3 pr-2 pt-2 pb-1.5 transition-colors focus-within:border-[var(--border-focus)] ${
            isDragOver ? 'border-[var(--border-focus)]' : 'border-line-strong'
          }`}
        >
          {/* Attachment preview chips */}
          {hasAttachments && (
            <div className="flex flex-wrap gap-1.5 pb-1.5">
              {attachments.map((att) => (
                <div
                  key={att.id}
                  className={`inline-flex items-center gap-1.5 pl-1.5 pr-1 py-0.5 rounded-md text-xs font-mono border transition-colors ${
                    att.status === 'error'
                      ? 'bg-err/10 border-err/30 text-err'
                      : att.status === 'processing'
                      ? 'bg-surface border-line text-fg-muted'
                      : 'bg-surface border-line text-fg-2'
                  }`}
                >
                  {att.previewUrl ? (
                    <img src={att.previewUrl} alt="" className="w-4 h-4 rounded object-cover" />
                  ) : att.status === 'processing' ? (
                    <Loader2 className="w-3 h-3 animate-spin" />
                  ) : (
                    <FileText className="w-3 h-3" />
                  )}
                  <span className="max-w-[100px] truncate">{att.name}</span>
                  <button
                    onClick={() => onRemoveAttachment(att.id)}
                    className={`${TOUCH_HIT} grid place-items-center p-0.5 rounded hover:bg-surface-2 transition-colors active:opacity-70`}
                    title="Remove"
                    aria-label={`Remove ${att.name}`}
                  >
                    <X className="w-2.5 h-2.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
          {/* While a preview is live the mirror, stacked in the same grid cell, is
              the one visible renderer: the input text, then the ghost -- after
              it with a space where the final is appended (or at the caret it
              will be spliced at), on its own line where the final is sent alone
              (`lib/livePreview#mirrorParts`). The textarea keeps focus, but its text,
              caret and scrollbar are hidden, so nothing of it can sit somewhere
              other than the mirror's words. Capped at the textarea's own grow
              limit and pinned to the newest line. */}
          <div className="grid">
          <textarea
            ref={textareaRef}
            value={input}
            onChange={(e) => {
              onInputChange(e.target.value);
            }}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
            onFocus={onTextareaFocus}
            placeholder={livePreview ? '' : composerPlaceholder(isConnected, isMobile, imagesSupported, hint !== undefined)}
            disabled={!isConnected}
            rows={1}
            className={`col-start-1 row-start-1 self-start block w-full resize-none bg-transparent px-1 py-1 coarse:min-h-11 text-base sm:text-sm coarse:text-base placeholder:text-fg-muted focus:outline-none disabled:opacity-50 ${
              livePreview ? 'text-transparent caret-transparent overflow-hidden' : 'text-fg'
            }`}
            style={{ maxHeight: '160px' }}
          />
          {mirror && (
            <div
              ref={mirrorRef}
              aria-hidden="true"
              data-testid="live-preview-mirror"
              className="col-start-1 row-start-1 self-start pointer-events-none overflow-hidden whitespace-pre-wrap break-words px-1 py-1 coarse:min-h-11 text-base sm:text-sm coarse:text-base text-fg"
              style={{ maxHeight: `${TEXTAREA_MAX_HEIGHT}px` }}
            >
              {mirror.before}
              {mirror.ownLine ? <br /> : mirror.lead}
              <span data-testid="live-preview-ghost" className="italic text-fg-muted">{mirror.ghost}</span>
              {mirror.trail}
              {mirror.after}
            </div>
          )}
          </div>
          {/* Below ~26rem of composer width (a docked panel with both side
              rails) the toolbar wraps onto two lines instead of squeezing. */}
          <div className="flex flex-wrap items-center gap-1 pt-1">
            {plusIsMenu ? (
              <DropdownMenu
                title="Add to message"
                panelClassName="w-60"
                trigger={
                  <button
                    type="button"
                    disabled={!isConnected}
                    aria-label={attachView ? 'Add files, a screenshot or the current view' : 'Add files, a screenshot or your screen'}
                    title={attachView ? 'Add files, a screenshot or the current view' : 'Add files, a screenshot or your screen'}
                    className={`${COMPOSER_ICON_BTN} ${screenShare?.active ? 'text-err' : ''}`}
                  >
                    <Plus className="w-4 h-4" />
                  </button>
                }
              >
                {(close) => (
                  <div className="py-1">
                    <button type="button" className={`${MENU_ROW} text-fg`} title={attachTitle} onClick={() => { onFilePick(); close(); }}>
                      <Paperclip className="w-4 h-4 shrink-0 text-fg-muted" />
                      <span className="truncate">Attach files</span>
                    </button>
                    {/* Screenshot: an attachment path -- it lands in the same
                        chips and takes the same send lane. Absent, not
                        disabled, where the platform has no screen capture. */}
                    {onScreenCapture && (
                      <button
                        type="button"
                        className={`${MENU_ROW} text-fg`}
                        title={imagesSupported
                          ? 'Attach a screenshot -- pick a window or screen'
                          : 'Attach a screenshot; the current model cannot see images, so it will be refused'}
                        onClick={() => { onScreenCapture(); close(); }}
                      >
                        <MonitorUp className="w-4 h-4 shrink-0 text-fg-muted" />
                        <span className="truncate">Attach a screenshot</span>
                      </button>
                    )}
                    {screenShare && (
                      <button
                        type="button"
                        role="menuitemcheckbox"
                        aria-checked={screenShare.active}
                        className={`${MENU_ROW} ${screenShare.active ? 'text-err' : 'text-fg'}`}
                        title={screenShare.active
                          ? 'Stop sharing your screen'
                          : 'Watch my screen -- frames are held on this machine and ride your next message'}
                        onClick={() => { screenShare.onToggle(); close(); }}
                      >
                        <MonitorPlay className="w-4 h-4 shrink-0 text-fg-muted" />
                        <span className="truncate">{screenShare.active ? 'Stop sharing screen' : 'Watch my screen'}</span>
                      </button>
                    )}
                    {attachView && (
                      <>
                        <div role="separator" className="my-1 h-px bg-line" />
                        <button
                          type="button"
                          className={`${MENU_ROW} text-fg`}
                          disabled={view.phase === 'busy'}
                          title="Attach a text description of the controls on this screen to your message. You can read and edit it before sending."
                          onClick={() => { void view.attach(); close(); }}
                        >
                          <Monitor className="w-4 h-4 shrink-0 text-fg-muted" />
                          <span className="truncate">Attach current view</span>
                          {currentPageName() && <span className="ml-auto pl-2 shrink-0 text-fg-muted truncate max-w-[8rem]">{currentPageName()}</span>}
                        </button>
                      </>
                    )}
                  </div>
                )}
              </DropdownMenu>
            ) : (
              <button
                type="button"
                onClick={onFilePick}
                disabled={!isConnected}
                aria-label="Attach files"
                className={COMPOSER_ICON_BTN}
                title={attachTitle}
              >
                <Plus className="w-4 h-4" />
              </button>
            )}
            {tools}
            <div className="ml-auto flex items-center gap-1.5">
              {voice && (
                <VoiceInput
                  onTextUpdate={onVoiceTextUpdate}
                  onAutoSend={onVoiceAutoSend}
                  disabled={!isConnected}
                  serverStt={serverStt}
                  hideSttGear={isMobile}
                  onOpenSettings={onOpenVoiceSettings}
                  headsetTarget={headsetTarget}
                  onHeadsetSend={onSend}
                  onLivePreview={setMicPreview}
                />
              )}
              {isStreaming ? (
                <button
                  onClick={onAbort}
                  className={`${ROUND_BTN} hover:opacity-80 ${isStopping ? 'animate-pulse' : ''}`}
                  title={isStopping ? 'Stopping... press again to force stop' : 'Stop (Ctrl+C)'}
                >
                  <Square className="w-3.5 h-3.5 fill-current" />
                </button>
              ) : (
                <button
                  onClick={onSend}
                  disabled={!isConnected || (!input.trim() && !hasAttachments)}
                  className={`${ROUND_BTN} hover:opacity-90 disabled:opacity-30 disabled:cursor-not-allowed`}
                  title="Send (Enter)"
                >
                  <ArrowUp className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>
        </div>
        {hint && (
          <div className="coarse:hidden mt-1.5 px-2 text-center text-mini text-fg-muted truncate">
            {hintText(hint, imagesSupported)}
          </div>
        )}
        </div>
      </div>
    </>
  );
}

import { useId, type ReactNode } from 'react';
import {
  X, RotateCw, Terminal, PanelRight, PanelLeft, AppWindow, Volume2, Play, Square,
  Loader2, Maximize2, Minimize2, MoreVertical, Zap, Mic, Gauge, Bell, BellOff, VolumeX, Settings2,
  AudioLines, ChevronDown, SquarePen, Folder, Pencil,
} from 'lucide-react';
import ModelPicker from '../../ModelPicker';
import ClaudeCodeModelInput from '../../ClaudeCodeModelInput';
import ChatFactoryMenu from '../ChatFactoryMenu';
import { DropdownMenu } from '../../DropdownMenu';
import WindowControls, { type WindowControlsProps } from '../WindowControls';
import { TOUCH_HIT } from '../touch';
import { PANEL_WIDTH_PRESETS, type PanelMode, type PanelWidthPreset } from '../../../hooks/usePanelLayout';
import type { ModelInfo, ChatFactoryConfig } from '../../../lib/types';
import type { ChatSurfaceCaps } from '../../../lib/chat-surface-model';
import type { ChatBackendName } from '../../../hooks/useChatSocket';
import VersesMenuRow from '../VersesMenuRow';
import { useSwipe, type SwipeDir } from '../../../lib/swipe';

type PanelTab = 'chat' | 'terminal';

// touch-compact lifts these to 44x44 below lg, which is why the bar itself is
// h-11 there: a 44px button in a 40px bar would overflow it by 2px a side.
// box-content below lg: the bottom border is OUTSIDE the 44px, or a 44px button
// overflows a 43px content box into the row under it by half a pixel.
const HEADER_BTN = 'touch-compact p-1.5 lg:min-w-[36px] lg:min-h-[36px] flex items-center justify-center transition-press duration-100 active:scale-[0.97]';

/** Labels for PANEL_WIDTH_PRESETS, same order. */
const WIDTH_PRESET_LABELS = ['1/3', '1/2', '2/3'] as const;
const FACTORY_KEYS = ['multiagent', 'planning', 'evaluation', 'checkpoints', 'skill_extraction'] as const;
const FACTORY_LABELS: Record<(typeof FACTORY_KEYS)[number], string> = {
  multiagent: 'Multi-agent',
  planning: 'Planning',
  evaluation: 'Evaluation',
  checkpoints: 'Checkpoints',
  skill_extraction: 'Skill extract',
};

/**
 * Presentational panel header: 3-zone layout (tabs | actions | close), including
 * the wide-mode action buttons and the collapsed-mode overflow menu. All state +
 * handlers stay in ChatPanel; this component is pure props in, JSX out.
 */
export interface ChatSurfaceHeaderProps {
  /** What this surface can do; a control whose capability is false is not
   *  rendered at all. See lib/chat-surface-model.ts for why. */
  caps: ChatSurfaceCaps;
  /** Surface-specific controls, rendered ahead of the shared ones. The
   *  workspace agent puts Context, Files, Changes and its cost chip here.
   *  NOTE this slot renders INLINE inside the action group's overflow-hidden;
   *  at a collapsed width the group has no spare pixels, so anything wide put
   *  here gets clipped unclickable. Collapsed-only content belongs in
   *  `overflowExtras` instead. */
  headerExtras?: ReactNode;
  /** Rows injected at the TOP of the kebab overflow menu, which renders at
   *  EVERY width (see the menu itself for why). Render-prop so a row can close
   *  the menu after acting. The chat panels' view switcher rides here whenever
   *  its inline form declines -- always when collapsed, and past
   *  INLINE_SWITCHER_MAX_VIEWS when wide. See ChatViewSwitcherMenu for the
   *  measurement that makes this fold mandatory. */
  overflowExtras?: (close: () => void) => ReactNode;
  panelMode?: PanelMode;
  isMobile: boolean;
  showCollapsed: boolean;
  onHeaderPointerDown?: (e: React.PointerEvent<HTMLElement>) => void;
  /** A sideways FINGER swipe on the header (lib/swipe): a phone's previous /
   *  next open chat (ChatPanel#cycleTab). Absent = no swipe. */
  onSwipe?: (dir: SwipeDir) => void;
  onHeaderDoubleClick?: () => void;
  /**
   * The chat's own name, shown next to the connection dot on a surface with
   * NO tab pair (`!caps.tabs` -- the chat-window agent view). Without this the
   * dot, refresh, kebab and close were the WHOLE header on a phone: nothing
   * said which chat was open. Absent (or `caps.tabs` true) draws nothing.
   */
  title?: string;
  /** Muted, next to `title`, only in wide mode (`!showCollapsed`) -- there is
   *  no room for it once the header collapses. */
  subtitle?: string;
  /**
   * THE ONE HEADER ROW's title (CHAT-03 on a phone, calm D11 on desktop): the
   * chat on screen, named, as a button that opens Open chats. A phone calls
   * `onOpen` (its sheet); desktop opens `menu` as a popover anchored here
   * (falling back to `onOpen`). It takes the space the controls leave. On
   * desktop the navigator toggle (Chats) leads it. `news` counts the OTHER
   * open chats with something new, drawn as a dot and a number.
   */
  titleButton?: {
    title: string;
    /** "<project> - <harness>" (nav-model#chatIdentity, chat UX F), muted beside
     *  the title INSIDE the trigger, and its accessible description. The title
     *  truncates first (down to 3ch), then this. */
    identity?: string;
    onOpen?: () => void;
    menu?: (close: () => void) => ReactNode;
    news?: number;
  };
  /** Draw the Chat | Terminal switch. Defaults to `caps.tabs`; the chat panel
   *  passes true only in full screen (calm D11: docked, floating and a phone
   *  reach the terminal through Open chats). */
  terminalSwitch?: boolean;
  /** The PANEL's window controls (Float/Dock, Full screen, Close), drawn at the
   *  end of this row in a docked or floating desktop panel (calm D11). Full
   *  screen draws them on its tab strip instead. */
  windowControls?: WindowControlsProps;
  /** Name the New button "New chat" with a pen (the chat panel's surfaces);
   *  without it the button stays "New session" (AgentLane, AgentDock). */
  newChat?: boolean;
  /** The explorer (Files / Changes / Agents / Subagents pane). A kebab row on
   *  desktop whenever given; an inline button too when `filesInline`. */
  onToggleFiles?: () => void;
  filesOpen?: boolean;
  filesInline?: boolean;
  /** The kebab's first row, "Rename chat", where the surface can rename. */
  onRenameChat?: () => void;
  // Tabs
  activeTab?: PanelTab;
  isConnected: boolean;
  onSelectChat?: () => void;
  onSelectTerminal?: () => void;
  // TTS
  ttsEnabled: boolean;
  /** Audio is sounding now (spinner vs square on the stop key). */
  ttsIsPlaying: boolean;
  /** The surface is talking at all (useChatTts#speaking): the stop key shows. */
  ttsSpeaking: boolean;
  hasAssistantMessage: boolean;
  /** Opens the one Voice settings panel (input, wake word and output in one). */
  onOpenVoiceSettings: () => void;
  /**
   * Quick mute for voice OUTPUT. AgentLane had one and ChatPanel did not; the
   * owner chose to give ChatPanel one too rather than lose it on the surface
   * being converged, so it lives here and both get it.
   */
  onToggleVoiceEnabled: () => void;
  /** "Speak replies on this device": THIS device's `speech.autoplay`
   *  (docs/plans/2026-10-27-tts-per-device-spec.md), never the global
   *  `output.autoplay`. Its switch sits in the kebab beside the speech switch,
   *  so a phone reaches both in one tap. */
  autoPlayEnabled: boolean;
  /** False while this browser has never been named: the switch shows off and
   *  says so, and turning it on opens the naming first (`useDeviceSpeech`). */
  deviceNamed: boolean;
  onToggleAutoPlay: () => void;
  onStopMessage: () => void;
  onPlayLastMessage: () => void;
  // Audio feedback chime on reply finish (server-wide setting)
  chimeEnabled: boolean;
  onToggleChime: () => void;
  // Backend (Pi in-process vs local Claude Code CLI)
  backend: ChatBackendName;
  onBackendChange: (backend: ChatBackendName) => void;
  /**
   * Say "Claude" instead of "Claude Code" on the backend pill.
   *
   * For narrow surfaces. Measured in a real browser: at the lesson dock's ~380px
   * default the full label WRAPS to two lines inside a fixed-height row, pushing
   * scrollHeight 42 past clientHeight 39. Nothing became unclickable, but it
   * looked broken. This is also what the dock's own header said before it
   * adopted the shell.
   */
  compactBackend?: boolean;
  // Fast mode: per-chat override (null = inherit global) + global setting.
  fastOverride?: boolean | null;
  fastGlobal?: boolean;
  onCycleFast?: () => void;
  // Model
  chatModel: string | null;
  /** What "Default" resolves to here, so the picker can name it. */
  defaultModelSpec?: string | null;
  models: ModelInfo[];
  onChangeModel: (spec: string | null) => void;
  onOpenMobileModelPicker?: () => void;
  // Context toggles
  includeGraph?: boolean;
  onToggleGraph?: () => void;
  includeInsights?: boolean;
  onToggleInsights?: () => void;
  // Factory
  factoryConfig?: ChatFactoryConfig | null;
  onFactoryConfigChange?: (config: ChatFactoryConfig | null) => void;
  // History + session
  historyOpen?: boolean;
  onToggleHistory?: () => void;
  onNewSession: () => void;
  /** Opens the full-screen ambient surface. Rendered only where caps.ambient
   *  is true, so the two embedded surfaces never receive it. */
  onOpenAmbient?: () => void;
  // Layout controls
  onToggleFullscreen?: () => void;
  onToggleMode?: () => void;
  onClose?: () => void;
  /** The kebab's Width row (1/3, 1/2, 2/3) for a docked or floating desktop
   *  panel; `active` is the preset the width sits on, if any. */
  widthPresets?: { active: PanelWidthPreset | null; onPick: (preset: PanelWidthPreset) => void };
  /**
   * The surface draws its pickers (backend, model, factory, Fast) in the
   * composer toolbar (shell/ComposerPickers, calm redesign), so the WIDE
   * header leaves them out. The kebab keeps every one of them either way.
   */
  pickersInComposer?: boolean;
}

const NO_SWIPE = () => {};

export default function ChatSurfaceHeader({
  caps,
  headerExtras,
  overflowExtras,
  panelMode,
  isMobile,
  showCollapsed,
  onHeaderPointerDown,
  onSwipe,
  onHeaderDoubleClick,
  title,
  subtitle,
  titleButton,
  terminalSwitch,
  windowControls,
  newChat = false,
  onToggleFiles,
  filesOpen = false,
  filesInline = false,
  onRenameChat,
  activeTab,
  isConnected,
  onSelectChat,
  onSelectTerminal,
  ttsEnabled,
  ttsIsPlaying,
  ttsSpeaking,
  hasAssistantMessage,
  onOpenVoiceSettings,
  onToggleVoiceEnabled,
  autoPlayEnabled,
  deviceNamed,
  onToggleAutoPlay,
  onStopMessage,
  onPlayLastMessage,
  chimeEnabled,
  onToggleChime,
  backend,
  onBackendChange,
  compactBackend = false,
  fastOverride,
  fastGlobal,
  onCycleFast,
  chatModel,
  defaultModelSpec,
  models,
  onChangeModel,
  onOpenMobileModelPicker,
  includeGraph,
  onToggleGraph,
  includeInsights,
  onToggleInsights,
  factoryConfig,
  onFactoryConfigChange,
  historyOpen,
  onToggleHistory,
  onNewSession,
  onOpenAmbient,
  onToggleFullscreen,
  onToggleMode,
  onClose,
  widthPresets,
  pickersInComposer = false,
}: ChatSurfaceHeaderProps) {
  const swipe = useSwipe(onSwipe ?? NO_SWIPE);
  const titleRow = titleButton;
  const switchShown = terminalSwitch ?? caps.tabs;
  // The navigator toggle (Chats) leads the title (mock chat.html), on a phone
  // too; without a title it keeps its old place among the actions.
  const historyLead = Boolean(titleRow);
  /*
    History toggle -- in the chat panel it opens the navigator pane (Chats,
    Ctrl+B; on a phone, its sheet). On a phone it is drawn ONLY leading a title
    (owner, 2026-10-28: All chats in one tap). Among the actions it cost 44px of
    a group that did not have it: at a 360px viewport that group's three 44px
    buttons needed 140px in a 126px box and were clipped by its overflow-hidden.
    Leading the title, the 44px comes out of the title's truncating width.
  */
  const historyToggle = caps.historyPanel && (!isMobile || historyLead) ? (
    <button
      onClick={() => onToggleHistory?.()}
      aria-label={historyOpen ? 'Hide chat history' : 'Show chat history'}
      aria-pressed={historyLead ? historyOpen : undefined}
      title={historyOpen ? 'Hide chats (Ctrl+B)' : 'Chats (Ctrl+B)'}
      // TOUCH_HIT's square ::before owns the rounded corners: WebKit hit-tests
      // the rounded shape, so a bare rounded-md 44px button misses its corners.
      className={`${HEADER_BTN} ${TOUCH_HIT} shrink-0 rounded-md ${
        historyOpen
          ? (historyLead ? 'bg-surface-2 text-fg' : 'text-accent')
          : 'text-fg-2 hover:text-fg'
      }`}
    >
      <PanelLeft className="w-4 h-4" />
    </button>
  ) : null;
  const titleLabel = titleRow
    ? `Chats: ${titleRow.title}${titleRow.news ? `, ${titleRow.news} with news` : ''}`
    : '';
  const identityId = useId();
  const describedBy = titleRow?.identity ? identityId : undefined;
  const titleInner = titleRow && (
    <>
      {/* The identity is a SECOND LINE under the title, not beside it: side by
          side the two needed their summed width, and in a 400px docked panel the
          title fell to "N..." while the identity painted over the ambient button
          (measured 2026-10-29). Stacked, the trigger needs only the wider line,
          and each line truncates on its own. */}
      <span className="flex flex-col items-start min-w-0 overflow-hidden leading-tight">
        <span data-chat-title="" className="truncate max-w-full">{titleRow.title}</span>
        {titleRow.identity && (
          <span
            id={identityId}
            data-chat-identity=""
            className="truncate max-w-full text-cap font-normal text-fg-muted"
          >
            {titleRow.identity}
          </span>
        )}
      </span>
      <ChevronDown className="w-4 h-4 shrink-0 text-fg-muted" />
      {titleRow.news ? (
        <span aria-hidden="true" className="ml-0.5 inline-flex items-center gap-1 shrink-0 text-fg-muted font-normal">
          <span className="w-1.5 h-1.5 rounded-full bg-fg" />
          <span className="font-mono text-cap">{titleRow.news}</span>
        </span>
      ) : null}
    </>
  );
  const titleBtnClass = 'touch-compact flex items-center gap-1 min-w-0 -ml-0.5 px-1.5 lg:h-8 rounded-md text-body font-semibold text-fg hover:bg-surface-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]';
  // A segmented control (calm redesign): the active half is the raised surface,
  // never an accent underline. The connection dot stays on Chat -- the one
  // live/dead signal of this header -- with no glow. Without a title it leads
  // the row (AgentLane-style surfaces); with one it sits among the actions.
  const terminalPair = switchShown ? (
    <div className="inline-flex shrink-0 items-center gap-0.5 rounded-lg border border-line p-0.5">
      <button
        onClick={() => onSelectChat?.()}
        title={isConnected ? 'Chat (connected)' : 'Chat (disconnected)'}
        className={`touch-compact flex items-center gap-1.5 ${isMobile ? 'px-2' : 'px-2.5'} py-0.5 rounded-md text-body font-medium transition-press duration-100 active:scale-[0.97] ${
          activeTab === 'chat' ? 'bg-surface-2 text-fg' : 'text-fg-muted hover:text-fg-2'
        }`}
      >
        <span aria-hidden="true" className={`w-1.5 h-1.5 rounded-full ${isConnected ? 'bg-ok' : 'bg-err'}`} />
        Chat
      </button>
      <button
        onClick={() => onSelectTerminal?.()}
        className={`touch-compact flex items-center gap-1.5 ${isMobile ? 'px-2' : 'px-2.5'} py-0.5 rounded-md text-body font-medium transition-press duration-100 active:scale-[0.97] ${
          activeTab === 'terminal' ? 'bg-surface-2 text-fg' : 'text-fg-muted hover:text-fg-2'
        }`}
      >
        <Terminal className="w-3 h-3" />
        Terminal
      </button>
    </div>
  ) : null;
  return (
    <div
      data-chat-header=""
      className={`h-11 max-lg:box-content lg:h-10 flex items-center gap-1 px-3 border-b border-line shrink-0${onSwipe ? ` ${swipe.className}` : ''}`}
      style={panelMode === 'floating' ? { cursor: 'grab' } : undefined}
      onPointerDown={(e) => { onHeaderPointerDown?.(e); if (onSwipe) swipe.onPointerDown(e); }}
      onPointerUp={onSwipe ? swipe.onPointerUp : undefined}
      onPointerCancel={onSwipe ? swipe.onPointerCancel : undefined}
      onDoubleClick={onHeaderDoubleClick}
    >
      {/* Without tabs the title zone is the one that GIVES WAY: flex-1 from a
          zero basis, so it takes only what the actions leave. It used to keep
          its full text width and squeeze the actions group to 0px (a long
          first-message chat name on a phone, 2026-10-21). */}
      <div className={`flex items-center gap-1.5 ${switchShown && !titleRow ? 'shrink-0' : 'flex-1 min-w-0'}`}>
        {historyLead && historyToggle}
        {titleRow && (titleRow.menu && !isMobile ? (
          <DropdownMenu
            title="Open chats"
            panelClassName="w-auto"
            trigger={
              <button type="button" aria-haspopup="menu" aria-label={titleLabel} aria-describedby={describedBy} title={`${titleRow.title}${titleRow.identity ? ` (${titleRow.identity})` : ''} - switch chat`} className={titleBtnClass}>
                {titleInner}
              </button>
            }
          >
            {(close) => titleRow.menu?.(close)}
          </DropdownMenu>
        ) : (
          <button
            type="button"
            onClick={() => titleRow.onOpen?.()}
            aria-haspopup="dialog"
            aria-label={titleLabel}
            aria-describedby={describedBy}
            title={titleRow.identity ? `${titleRow.title} (${titleRow.identity})` : titleRow.title}
            className={titleBtnClass}
          >
            {titleInner}
          </button>
        ))}
        {!caps.tabs && !titleRow && (
          // No tab pair here, but the connection dot is the only live/dead
          // signal this header carries, so it survives on its own.
          <span
            aria-label={isConnected ? 'Connected' : 'Disconnected'}
            title={isConnected ? 'Connected' : 'Disconnected'}
            className={`w-1.5 h-1.5 rounded-full mx-1 shrink-0 ${isConnected ? 'bg-ok' : 'bg-err'}`}
          />
        )}
        {!caps.tabs && !titleRow && title && (
          <span className="flex items-baseline gap-1.5 min-w-0">
            <span className="truncate text-body font-medium text-fg" title={title}>{title}</span>
            {subtitle && !showCollapsed && (
              <span className="truncate text-mini text-fg-muted shrink-0 max-w-[160px]">{subtitle}</span>
            )}
          </span>
        )}
        {!titleRow && terminalPair}
      </div>
      <div className={`flex items-center gap-1 min-w-0 justify-end overflow-hidden ${switchShown && !titleRow ? 'flex-1' : 'shrink-0'}`}>
        {titleRow && terminalPair}
        {(!caps.tabs || activeTab === 'chat') && (
          <>
            {headerExtras}
            {/* WIDE MODE: all buttons inline */}
            {!showCollapsed && (
              <>
                                {caps.voice && (<>
                <button
                  onClick={onToggleVoiceEnabled}
                  aria-label={ttsEnabled ? 'Mute voice output' : 'Unmute voice output'}
                  title={ttsEnabled ? 'Voice output on -- click to mute' : 'Voice output off -- click to enable'}
                  className={`${HEADER_BTN} ${
                    ttsEnabled
                      ? 'text-accent'
                      : 'text-fg-2 hover:text-fg'
                  }`}
                >
                  {ttsEnabled ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
                </button>
                <button
                  onClick={onOpenVoiceSettings}
                  aria-label="Voice settings"
                  title="Voice settings"
                  className={`${HEADER_BTN} ${
                    ttsEnabled
                      ? 'text-accent'
                      : 'text-fg-2 hover:text-fg'
                  }`}
                >
                  <Settings2 className="w-4 h-4" />
                </button>
                </>)}
                                {caps.voice && (<>
{/* Audio feedback chime: quick on/off (server-wide setting) */}
                <button
                  onClick={onToggleChime}
                  aria-label={chimeEnabled ? 'Finish chime on' : 'Finish chime off'}
                  title={chimeEnabled ? 'Chime on reply finish: on -- click to mute' : 'Chime on reply finish: off -- click to enable'}
                  className={`${HEADER_BTN} ${
                    chimeEnabled
                      ? 'text-accent'
                      : 'text-fg-2 hover:text-fg'
                  }`}
                >
                  {chimeEnabled ? <Bell className="w-4 h-4" /> : <BellOff className="w-4 h-4" />}
                </button>
                </>)}
                {!pickersInComposer && (<>
                {/* Backend toggle: Pi (in-process) vs Claude Code (local CLI) */}
                <div className="flex items-center gap-0.5 mr-0.5">
                  {(['pi', 'claude-code'] as ChatBackendName[]).map((b) => (
                    <button
                      key={b}
                      type="button"
                      onClick={() => { if (backend !== b) onBackendChange(b); }}
                      title={b === 'pi' ? 'Pi backend (in-process)' : 'Claude Code backend (local subscription session)'}
                      className={`px-2 py-1 rounded text-cap font-medium border whitespace-nowrap transition-press duration-100 active:scale-[0.97] ${
 backend === b
 ? 'border-line-strong text-fg bg-surface-2'
 : 'border-line text-fg-2 hover:text-fg'
 }`}
                    >
                      {b === 'pi' ? 'Pi' : (compactBackend ? 'Claude' : 'Claude Code')}
                    </button>
                  ))}
                </div>
                                {caps.fast && (<>
{/* Fast mode: per-chat tri-state override (Auto / On / Off).
                    Effective = override ?? global. Click cycles Auto->On->Off. */}
                {(() => {
                  const effective = fastOverride === null ? fastGlobal : fastOverride;
                  let label: string;
                  let title: string;
                  if (fastOverride === null) {
                    label = 'Fast: Auto';
                    title = `Fast mode: Auto (following global: ${fastGlobal ? 'On' : 'Off'}). Click to force On.`;
                  } else if (fastOverride) {
                    label = 'Fast: On';
                    title = 'Fast mode: On for this chat. Click to force Off.';
                  } else {
                    label = 'Fast: Off';
                    title = 'Fast mode: Off for this chat. Click to reset to Auto.';
                  }
                  return (
                    <button
                      type="button"
                      onClick={() => onCycleFast?.()}
                      title={title}
                      className={`flex items-center gap-1 px-2 py-1 mr-0.5 rounded text-cap font-medium border whitespace-nowrap shrink-0 transition-press duration-100 active:scale-[0.97] ${
 effective
 ? 'border-line-strong text-fg bg-surface-2'
 : 'border-line text-fg-2 hover:text-fg'
 }`}
                    >
                      <Gauge className={`w-3.5 h-3.5 ${effective ? 'fill-current' : ''}`} />
                      {label}
                    </button>
                  );
                })()}
                </>)}
                {backend === 'claude-code' ? (
                  <DropdownMenu
                    trigger={
                      <button
                        type="button"
                        title="Claude model"
                        className="px-2 py-1 rounded text-cap border border-line text-fg-2 hover:text-fg max-w-[140px] truncate transition-transform duration-100 active:scale-[0.97]"
                      >
                        {chatModel || 'Default'}
                      </button>
                    }
                    panelClassName="w-72"
                  >
                    {() => (
                      <div className="p-3">
                        <ClaudeCodeModelInput value={chatModel} onChange={onChangeModel} compact />
                      </div>
                    )}
                  </DropdownMenu>
                ) : (
                  <ModelPicker
                    value={chatModel}
                    onChange={onChangeModel}
                    models={models}
                    placeholder="Default"
                    defaultSpec={defaultModelSpec}
                    compact
                  />
                )}
                </>)}
                                {caps.contextToggles && (<>
<button
                  onClick={() => onToggleGraph?.()}
                  aria-label={includeGraph ? 'Knowledge Graph: ON (click to disable)' : 'Knowledge Graph: OFF (click to enable)'}
                  title={includeGraph ? 'Knowledge Graph: ON' : 'Knowledge Graph: OFF'}
                  className={`${HEADER_BTN} ${
                    includeGraph
                      ? 'text-accent'
                      : 'text-fg-2 hover:text-fg'
                  }`}
                >
                  <svg className="w-4 h-4" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
                    <circle cx="4" cy="4" r="2" /><circle cx="12" cy="4" r="2" /><circle cx="8" cy="12" r="2" />
                    <line x1="5.5" y1="5" x2="7" y2="10.5" /><line x1="10.5" y1="5" x2="9" y2="10.5" /><line x1="6" y1="4" x2="10" y2="4" />
                  </svg>
                </button>
                <button
                  onClick={() => onToggleInsights?.()}
                  aria-label={includeInsights ? 'Insights: ON (click to disable)' : 'Insights: OFF (click to enable)'}
                  title={includeInsights ? 'Insights: ON' : 'Insights: OFF'}
                  className={`${HEADER_BTN} ${
                    includeInsights
                      ? 'text-accent'
                      : 'text-fg-2 hover:text-fg'
                  }`}
                >
                  <svg className="w-4 h-4" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
                    <circle cx="8" cy="5" r="3" />
                    <path d="M6.5 8v3.5a1.5 1.5 0 003 0V8" />
                    <line x1="6" y1="14" x2="10" y2="14" />
                  </svg>
                </button>
                </>)}
                                {caps.factory && !pickersInComposer && (<>
                <ChatFactoryMenu
                  config={factoryConfig ?? null}
                  onConfigChange={onFactoryConfigChange ?? (() => {})}
                />
                </>)}
              </>
            )}
            {!historyLead && historyToggle}

            {/* Ambient mode: inline where the surface has it, in BOTH desktop
                layouts, because it is easier to reach for than to find in a
                menu. A phone's one header row has no room: the kebab has it. */}
            {caps.ambient && !isMobile && (
              <button
                onClick={() => onOpenAmbient?.()}
                aria-label="Open ambient mode"
                title="Ambient mode"
                className={`${HEADER_BTN} text-fg-2 hover:text-fg`}
              >
                <AudioLines className="w-4 h-4" />
              </button>
            )}

            {filesInline && onToggleFiles && (
              <button
                onClick={onToggleFiles}
                aria-label={filesOpen ? 'Hide files' : 'Show files'}
                aria-pressed={filesOpen}
                title="Files (Ctrl+Shift+E)"
                className={`${HEADER_BTN} rounded-md ${filesOpen ? 'bg-surface-2 text-fg' : 'text-fg-2 hover:text-fg'}`}
              >
                <Folder className="w-4 h-4" />
              </button>
            )}

            {/* New: always visible */}
            <button
              onClick={onNewSession}
              aria-label={newChat ? 'New chat' : 'New session'}
              title={newChat ? 'New chat' : 'New Session'}
              className={`${HEADER_BTN} text-fg-2 hover:text-fg`}
            >
              {newChat ? <SquarePen className="w-4 h-4" /> : <RotateCw className="w-4 h-4" />}
            </button>
          </>
        )}
        {/* The panel's window controls are NOT in this group: in a docked or
            floating panel they end the row in their own never-shrinking slot
            (`windowControls`, after the kebab); in full screen they sit on the
            tab strip (ChatTabs). Inside this overflow-hidden group they could
            be clipped, which once left full screen with no Restore. */}
      </div>

      {/*
        THE OVERFLOW MENU, AT EVERY WIDTH, IN ITS OWN SLOT THAT NEVER SHRINKS.

        The action group above is `justify-end overflow-hidden` with no wrap and
        no scroll, so a control that does not fit spills past the group's START
        edge and is clipped UNREACHABLE -- and since the spill is off the start
        edge, `scrollWidth === clientWidth`, so no overflow check can see it.
        Measured 2026-09-18 at a 1000px panel: the wide control set needed 807px
        of a 774px group, and the voice button was already outside it.

        So the kebab renders at every width (it used to be `showCollapsed`-only)
        and sits OUTSIDE that group, like Close: it is the one control whose
        reachability does not depend on the row fitting, which makes it the
        guaranteed home for the settings, voice and layout controls. While it
        lived inside the group it could be clipped too -- a long chat title took
        the whole bar and squeezed the group, kebab included, to 0px on a phone,
        where it is the only way to Voice settings (2026-10-21). In a wide
        header it duplicates controls that are also inline; both paths call the
        SAME handlers, so the two copies cannot drift.
      */}
      {(!caps.tabs || activeTab === 'chat') && (
      <div className="shrink-0 flex items-center">
        {/* ONE PLAY/STOP KEY IN ONE PLACE (2026-10-30). Stop is one tap while
            speech plays, at every width (2026-10-29): it sits here, outside the
            clippable action group like the kebab, so a long title or a phone
            cannot push it out of reach. A WIDE header shows Play in this same
            button while quiet, so the key never moves under the pointer when
            speech starts (Play used to sit inline and vanish). A collapsed
            header has no pixel to spare, so there Play stays in the kebab and
            the key exists only while talking. The spinner is synthesis; the
            tap stops either way. */}
        {caps.voice && ttsEnabled && (ttsSpeaking || !showCollapsed) && (
          <button
            type="button"
            onClick={ttsSpeaking ? onStopMessage : onPlayLastMessage}
            disabled={!ttsSpeaking && !hasAssistantMessage}
            aria-label={ttsSpeaking ? 'Stop TTS playback' : 'Play last response'}
            title={ttsSpeaking ? 'Stop playback' : 'Play last response'}
            className={`${HEADER_BTN} rounded-md ${ttsSpeaking
              ? 'text-accent hover:text-fg'
              : 'text-fg-2 hover:text-fg disabled:text-[var(--text-tertiary)] disabled:opacity-40 disabled:cursor-not-allowed'}`}
          >
            {!ttsSpeaking
              ? <Play className="w-4 h-4" />
              : ttsIsPlaying
                ? <Square className="w-3.5 h-3.5 fill-current" />
                : <Loader2 className="w-3.5 h-3.5 animate-spin" />}
          </button>
        )}
        <DropdownMenu
          trigger={
            <button
              type="button"
              aria-label="More options"
              title="More options"
              className={`${HEADER_BTN} text-fg-2 hover:text-fg`}
            >
              <MoreVertical className="w-4 h-4" />
            </button>
          }
          panelClassName="w-56"
        >
          {(close) => (
            <div className="py-1">
              {onRenameChat && (
                <button
                  onClick={() => { onRenameChat(); close(); }}
                  className="w-full flex items-center gap-3 px-3 py-2.5 text-body text-fg-2 hover:bg-[var(--nav-hover-bg)] transition-press duration-100 active:scale-[0.97]"
                >
                  <Pencil className="w-4 h-4 shrink-0" />
                  <span>Rename chat</span>
                </button>
              )}
              {/* The explorer: there is no right rail since calm D11, so a
                  docked or floating panel reaches it here (or Ctrl+Shift+E). */}
              {onToggleFiles && !isMobile && (
                <button
                  onClick={() => { onToggleFiles(); close(); }}
                  aria-label={filesOpen ? 'Files (open)' : 'Files'}
                  className="w-full flex items-center gap-3 px-3 py-2.5 text-body text-fg-2 hover:bg-[var(--nav-hover-bg)] transition-press duration-100 active:scale-[0.97]"
                >
                  <Folder className="w-4 h-4 shrink-0" />
                  <span>Files</span>
                  <span className="ml-auto font-mono text-cap text-fg-muted">Ctrl Shift E</span>
                </button>
              )}
              {(onRenameChat || (onToggleFiles && !isMobile)) && <div className="border-t border-line my-1" />}
              {/* Backend: Pi vs Claude Code */}
              <div className="px-3 py-1.5 flex items-center gap-1.5">
                {(['pi', 'claude-code'] as ChatBackendName[]).map((b) => (
                  <button
                    key={b}
                    type="button"
                    onClick={() => { if (backend !== b) onBackendChange(b); close(); }}
                    aria-pressed={backend === b}
                    className={`flex-1 px-2 py-1.5 coarse:min-h-11 rounded text-cap font-medium border transition-press duration-100 active:scale-[0.97] ${
 backend === b
 ? 'border-line-strong text-fg bg-surface-2'
 : 'border-line text-fg-2'
 }`}
                  >
                    {b === 'pi' ? 'Pi' : (compactBackend ? 'Claude' : 'Claude Code')}
                  </button>
                ))}
              </div>
                                  {caps.fast && (<>
{/* Fast mode (per-chat tri-state; cycles Auto -> On -> Off) */}
              <button
                onClick={() => onCycleFast?.()}
                className="w-full flex items-center gap-3 px-3 py-2.5 text-body text-fg-2 hover:bg-[var(--nav-hover-bg)] transition-press duration-100 active:scale-[0.97]"
              >
                <Gauge className="w-4 h-4 shrink-0" />
                <span>Fast mode</span>
                <span className="ml-auto text-micro text-accent">
                  {fastOverride === null ? (fastGlobal ? 'Auto (on)' : 'Auto (off)') : fastOverride ? 'On' : 'Off'}
                </span>
              </button>
              </>)}
              {/* Model */}
              <button
                onClick={() => { onOpenMobileModelPicker?.(); close(); }}
                className="w-full flex items-center gap-3 px-3 py-2.5 text-body text-fg-2 hover:bg-[var(--nav-hover-bg)] transition-press duration-100 active:scale-[0.97]"
              >
                <Mic className="w-4 h-4 shrink-0" />
                <span className="truncate">Model: {chatModel || 'Default'}</span>
              </button>
              {/* Bible verse in new chats (chat_verses): reads and writes the server setting itself. */}
              <VersesMenuRow onDone={close} />
                                  {caps.contextToggles && (<>
{/* Knowledge Graph */}
              <button
                onClick={() => { onToggleGraph?.(); close(); }}
                className="w-full flex items-center gap-3 px-3 py-2.5 text-body text-fg-2 hover:bg-[var(--nav-hover-bg)] transition-press duration-100 active:scale-[0.97]"
              >
                <svg className="w-4 h-4 shrink-0" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
                  <circle cx="4" cy="4" r="2" /><circle cx="12" cy="4" r="2" /><circle cx="8" cy="12" r="2" />
                  <line x1="5.5" y1="5" x2="7" y2="10.5" /><line x1="10.5" y1="5" x2="9" y2="10.5" /><line x1="6" y1="4" x2="10" y2="4" />
                </svg>
                <span>Knowledge Graph</span>
                {includeGraph && <span className="ml-auto text-micro text-accent">On</span>}
              </button>
              {/* Insights */}
              <button
                onClick={() => { onToggleInsights?.(); close(); }}
                className="w-full flex items-center gap-3 px-3 py-2.5 text-body text-fg-2 hover:bg-[var(--nav-hover-bg)] transition-press duration-100 active:scale-[0.97]"
              >
                <svg className="w-4 h-4 shrink-0" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
                  <circle cx="8" cy="5" r="3" />
                  <path d="M6.5 8v3.5a1.5 1.5 0 003 0V8" />
                  <line x1="6" y1="14" x2="10" y2="14" />
                </svg>
                <span>Insights</span>
                {includeInsights && <span className="ml-auto text-micro text-accent">On</span>}
              </button>
              </>)}
              <div className="border-t border-line my-1" />
                                  {caps.voice && (<>
{/* Voice settings -- ONE entry: mic, wake word and speech */}
              <button
                onClick={() => { onOpenVoiceSettings(); close(); }}
                className="w-full flex items-center gap-3 px-3 py-2.5 text-body text-fg-2 hover:bg-[var(--nav-hover-bg)] transition-press duration-100 active:scale-[0.97]"
              >
                <Mic className="w-4 h-4 shrink-0" />
                <span>Voice settings</span>
                {ttsEnabled && <span className="ml-auto text-micro text-accent">On</span>}
              </button>
              {/* Speech switches: no close(), so both can be set in one visit */}
              <button
                type="button"
                role="switch"
                aria-checked={ttsEnabled}
                aria-label="Speech output (all devices)"
                onClick={onToggleVoiceEnabled}
                className="w-full flex items-center gap-3 px-3 py-2.5 text-body text-fg-2 hover:bg-[var(--nav-hover-bg)] transition-press duration-100 active:scale-[0.97]"
              >
                {ttsEnabled ? <Volume2 className="w-4 h-4 shrink-0" /> : <VolumeX className="w-4 h-4 shrink-0" />}
                <span>Speech output (all devices)</span>
                <span className={`ml-auto text-micro ${ttsEnabled ? 'text-accent' : 'text-fg-muted'}`}>{ttsEnabled ? 'On' : 'Off'}</span>
              </button>
              {/* THIS device reads replies aloud by itself, for turns it started.
                  An unnamed browser shows off; the tap names it first, and
                  closes the menu, whose backdrop would sit over the naming dialog. */}
              <button
                type="button"
                role="switch"
                aria-checked={autoPlayEnabled}
                aria-label="Speak replies on this device"
                onClick={() => { if (!deviceNamed) close(); onToggleAutoPlay(); }}
                disabled={!ttsEnabled}
                title={ttsEnabled ? undefined : 'Turn on Speak replies first'}
                className="w-full flex items-center gap-3 px-3 py-2.5 text-body text-fg-2 hover:bg-[var(--nav-hover-bg)] transition-press duration-100 active:scale-[0.97] disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <AudioLines className="w-4 h-4 shrink-0" />
                <span className="flex flex-col items-start text-left">
                  <span>Speak replies on this device</span>
                  {!deviceNamed && <span className="text-cap text-fg-muted">Name this device first</span>}
                </span>
                <span className={`ml-auto text-micro ${autoPlayEnabled ? 'text-accent' : 'text-fg-muted'}`}>{autoPlayEnabled ? 'On' : 'Off'}</span>
              </button>
              {/* Finish chime toggle */}
              <button
                onClick={() => { onToggleChime(); close(); }}
                className="w-full flex items-center gap-3 px-3 py-2.5 text-body text-fg-2 hover:bg-[var(--nav-hover-bg)] transition-press duration-100 active:scale-[0.97]"
              >
                {chimeEnabled ? <Bell className="w-4 h-4 shrink-0" /> : <BellOff className="w-4 h-4 shrink-0" />}
                <span>Finish chime</span>
                {chimeEnabled && <span className="ml-auto text-micro text-accent">On</span>}
              </button>
              {/* TTS Play/Stop */}
              {ttsEnabled && (
                <button
                  onClick={() => { if (ttsSpeaking) { onStopMessage(); } else { onPlayLastMessage(); } close(); }}
                  disabled={!ttsSpeaking && !hasAssistantMessage}
                  className={`w-full flex items-center gap-3 px-3 py-2.5 text-body hover:bg-[var(--nav-hover-bg)] transition-press duration-100 active:scale-[0.97] disabled:opacity-40 ${
                    ttsSpeaking ? 'text-accent' : 'text-fg-2'
                  }`}
                >
                  {ttsSpeaking
                    ? <Square className="w-3.5 h-3.5 shrink-0" />
                    : <Play className="w-4 h-4 shrink-0" />}
                  <span>{ttsSpeaking ? 'Stop playback' : 'Play last response'}</span>
                </button>
              )}
              </>)}
              {caps.factory && (<>
              {/* Factory toggles (flat rows, not embedding ChatFactoryMenu to avoid z-index conflict) */}
              <div className="border-t border-line my-1" />
              <div className="px-3 py-1.5">
                <div className="text-cap text-fg-2 font-semibold">Factory pipeline</div>
              </div>
              {FACTORY_KEYS.map(key => {
                const isOn = factoryConfig?.[key] ?? false;
                return (
                  <button
                    key={key}
                    onClick={() => {
                      const next = { ...(factoryConfig || {} as ChatFactoryConfig), [key]: !isOn } as ChatFactoryConfig;
                      // Always send the explicit state: the server shows the merged config, and null
                      // would snap back to a default that may be ON (Skill Extract).
                      onFactoryConfigChange?.(next);
                      // no close() -- user may toggle multiple items
                    }}
                    className="w-full flex items-center gap-3 px-3 py-2.5 text-body text-fg-2 hover:bg-[var(--nav-hover-bg)] transition-press duration-100 active:scale-[0.97]"
                  >
                    <Zap className="w-4 h-4 shrink-0" />
                    <span>{FACTORY_LABELS[key]}</span>
                    {isOn && <span className="ml-auto text-micro text-accent">On</span>}
                  </button>
                );
              })}
              </>)}
              {/* Desktop only: a compact screen presents ONE layout, the
                  full-width sheet (usePanelLayout `layoutMode`), so these
                  would do nothing visible there. */}
              {caps.layoutControls && !isMobile && (<>
              <div className="border-t border-line my-1" />
              {/* Fullscreen */}
              <button
                onClick={() => { onToggleFullscreen?.(); close(); }}
                className="w-full flex items-center gap-3 px-3 py-2.5 text-body text-fg-2 hover:bg-[var(--nav-hover-bg)] transition-press duration-100 active:scale-[0.97]"
              >
                {panelMode === 'fullscreen' ? <Minimize2 className="w-4 h-4 shrink-0" /> : <Maximize2 className="w-4 h-4 shrink-0" />}
                <span>{panelMode === 'fullscreen' ? 'Exit fullscreen' : 'Fullscreen'}</span>
              </button>
              {/* Dock/Float */}
              {panelMode !== 'fullscreen' && (
                <button
                  onClick={() => { onToggleMode?.(); close(); }}
                  className="w-full flex items-center gap-3 px-3 py-2.5 text-body text-fg-2 hover:bg-[var(--nav-hover-bg)] transition-press duration-100 active:scale-[0.97]"
                >
                  {panelMode === 'docked' ? <AppWindow className="w-4 h-4 shrink-0" /> : <PanelRight className="w-4 h-4 shrink-0" />}
                  <span>{panelMode === 'docked' ? 'Float panel' : 'Dock panel'}</span>
                </button>
              )}
              {widthPresets && panelMode !== 'fullscreen' && (
                <div role="group" aria-label="Panel width" className="px-3 py-1.5 flex items-center gap-1.5">
                  <span className="text-cap text-fg-muted mr-1">Width</span>
                  {PANEL_WIDTH_PRESETS.map((preset, i) => {
                    const label = WIDTH_PRESET_LABELS[i];
                    const on = widthPresets.active === preset;
                    return (
                      <button
                        key={label}
                        type="button"
                        onClick={() => { widthPresets.onPick(preset); close(); }}
                        aria-pressed={on}
                        aria-label={`Panel width ${label}`}
                        className={`flex-1 px-2 py-1.5 coarse:min-h-11 rounded text-cap font-medium border transition-press duration-100 active:scale-[0.97] ${
                          on
                            ? 'border-line-strong text-fg bg-surface-2'
                            : 'border-line text-fg-2'
                        }`}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
              )}
              </>)}
              {caps.ambient && isMobile && (<>
              <div className="border-t border-line my-1" />
              <button
                onClick={() => { onOpenAmbient?.(); close(); }}
                className="w-full flex items-center gap-3 px-3 py-2.5 text-body text-fg-2 hover:bg-[var(--nav-hover-bg)] transition-press duration-100 active:scale-[0.97]"
              >
                <AudioLines className="w-4 h-4 shrink-0" />
                <span>Ambient mode</span>
              </button>
              </>)}
              {/* Surface rows (the chat view ring) come LAST: the menu's own
                  controls first, whatever the roster size (CHAT-04). */}
              {overflowExtras && (<>
              <div className="border-t border-line my-1" />
              {overflowExtras(close)}
              </>)}
            </div>
          )}
        </DropdownMenu>
      </div>
      )}

      {windowControls && !isMobile && (
        <>
          <span aria-hidden="true" className="w-px h-5 mx-1 bg-line shrink-0" />
          <WindowControls {...windowControls} />
        </>
      )}

      {caps.layoutControls && isMobile && (<>
      {/* Close: a PHONE only -- on desktop it sits on the tab strip beside
          Maximize/Dock (ChatTabs `windowControls`). Own zone, never shrinks. */}
      <button
        onClick={() => onClose?.()}
        aria-label="Close panel"
        title="Close"
        className={`${HEADER_BTN} shrink-0 text-fg-2 hover:text-fg`}
      >
        <X className="w-4 h-4" />
      </button>
      </>)}
    </div>
  );
}

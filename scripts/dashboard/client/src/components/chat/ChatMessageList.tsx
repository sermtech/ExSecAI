import { useState, useEffect, useDeferredValue, memo, type ReactNode, type RefObject } from 'react';
import { MessageSquare, Image as ImageIcon, Loader2, AlertTriangle, Undo2, GitBranch, MapPin, MapPinOff, Copy, Check, Clock } from 'lucide-react';
import MarkdownView, { type MarkdownComponents } from '../markdown/MarkdownView';
import { remarkChatHandles } from '../../lib/chat-links';
import { ReplyLink, TextWithChatLinks } from './ChatLink';
import type { ChatMessage, AgentPhase } from '../../hooks/useChatSocket';
import type { ActivityRecord } from '../../lib/agent-activity-types';
import { describeLocationNote, type LocationNote } from '../../lib/geolocation';
import AgentActivity from './AgentActivity';
import CapabilityCard from './capabilities/CapabilityCard';
import UiBlocks from '../generative-ui/UiBlocks';
import TtsPlaybackButton from '../TtsPlaybackButton';
import { HOVER_REVEAL, TOUCH_HIT } from './touch';
import { Button } from '../ui/Button';
import { splitQueued, queuedChipText } from '../../lib/prompt-queue';

/** A chat address in a finished reply is a chip that opens the chat (lib/chat-links). */
const REPLY_PLUGINS = [remarkChatHandles];
const REPLY_COMPONENTS = { a: ReplyLink } as MarkdownComponents;

/** Elapsed timer that re-renders independently every second */
function ElapsedTimer({ since }: { since: number }) {
  const [elapsed, setElapsed] = useState(0);

  useEffect(() => {
    const update = () => setElapsed(Math.floor((Date.now() - since) / 1000));
    update();
    const id = setInterval(update, 1000);
    return () => clearInterval(id);
  }, [since]);

  if (elapsed < 2) return null;
  return <span className="text-mini text-fg-muted font-mono tabular-nums ml-1">{elapsed}s</span>;
}

/**
 * Whether the turn above carried a position. Renders nothing while location
 * sharing is off, which is the overwhelming majority of messages.
 *
 * ICON ONLY (owner, 2026-10-27): a muted pin when it did, an orange crossed-out
 * pin when it did not. The sentence ("location NOT sent -- the fix timed out")
 * is the tooltip and the accessible name; the reason is also in the status
 * island's Location row.
 */
function LocationChip({ note }: { note?: LocationNote }) {
  if (!note) return null;
  const { text, ok } = describeLocationNote(note);
  return (
    <div className={`flex mt-1 ${ok ? 'text-fg-muted' : 'text-warn'}`}>
      <span role="img" aria-label={text} title={text}>
        {ok ? <MapPin className="w-3 h-3" aria-hidden /> : <MapPinOff className="w-3 h-3" aria-hidden />}
      </span>
    </div>
  );
}

/** Three staggered dots that read as "the assistant is composing". Pure (no
 *  timers) so it renders identically on the server and the client. */
function TypingDots() {
  return (
    <span className="inline-flex items-center gap-1" aria-hidden="true">
      {[0, 1, 2].map((i) => (
        <span
          key={i}
          className="inline-block w-1.5 h-1.5 rounded-full bg-fg-muted animate-bounce"
          style={{ animationDelay: `${i * 160}ms` }}
        />
      ))}
    </span>
  );
}

const REASSURE_THRESHOLD_S = 15;

/** After a long silent wait, reassure the user the (possibly slow) model is
 *  still working. Shown only in the window before the harder stalled+Abort
 *  banner takes over at STALE_THRESHOLD_S, so the two never contradict. */
function ReassuranceHint({ since }: { since: number }) {
  const [elapsed, setElapsed] = useState(0);

  useEffect(() => {
    const tick = () => setElapsed(Math.floor((Date.now() - since) / 1000));
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [since]);

  if (elapsed < REASSURE_THRESHOLD_S || elapsed >= STALE_THRESHOLD_S) return null;
  return (
    <div className="text-mini text-fg-muted mt-1">
      Still working -- this model can be slow to start.
    </div>
  );
}

// Phases where the model is composing but nothing is on screen yet -- the
// "looks like no reply" window. These get the prominent typing treatment.
const WAITING_PHASES: AgentPhase[] = ['thinking', 'preparing', 'preparing-response', 'continuing', 'processing-results'];
const WAITING_LABELS: Record<string, string> = {
  thinking: 'Reasoning...',
  preparing: 'Preparing...',
  'preparing-response': 'Preparing response...',
  continuing: 'Continuing...',
  'processing-results': 'Processing results...',
};

/** Shows the current agent phase with icon and label */
function ActivityIndicator({ phase, phaseStartedAt, liveActivity }: {
  phase: AgentPhase;
  phaseStartedAt: number;
  liveActivity: ActivityRecord | null;
}) {
  if (phase === 'idle' || phase === 'streaming') return null;

  // Waiting for the first token: a prominent, obviously-alive treatment
  // (animated dots + elapsed timer + a reassurance line) so a slow model does
  // not read as "no reply".
  if (WAITING_PHASES.includes(phase)) {
    return (
      <div data-testid="thinking-indicator" className="text-body">
        <div className="flex items-center gap-2 text-fg-2">
          <TypingDots />
          <span>{WAITING_LABELS[phase]}</span>
          <ElapsedTimer since={phaseStartedAt} />
        </div>
        <ReassuranceHint since={phaseStartedAt} />
      </div>
    );
  }

  // Active phases (tool-running, compacting, retrying): a compact informative
  // row -- these already read as alive (spinner + tool name).
  let icon: React.ReactNode;
  let label: string;

  switch (phase) {
    case 'tool-running': {
      const running = (liveActivity?.items ?? []).filter((item) => item.kind === 'tool' && item.status === 'running');
      icon = <Loader2 className="w-3 h-3 animate-spin text-fg-muted" />;
      label = running.length > 1
        ? `Running ${running.length} tools...`
        : `Running ${(running[0]?.kind === 'tool' && running[0].tool) || 'tool'}...`;
      break;
    }
    case 'compacting':
      icon = <Loader2 className="w-3 h-3 animate-spin text-fg-muted" />;
      label = 'Compacting context...';
      break;
    case 'retrying':
      icon = <span className="inline-block w-2 h-2 rounded-full bg-warn" />;
      label = 'Retrying...';
      break;
    default:
      return null;
  }

  return (
    <div className="flex items-center gap-2 text-fg-2 text-body mb-1">
      {icon}
      <span>{label}</span>
      <ElapsedTimer since={phaseStartedAt} />
    </div>
  );
}

const STALE_PHASES: AgentPhase[] = ['thinking', 'preparing', 'preparing-response', 'continuing'];
const STALE_THRESHOLD_S = 60;

/** Self-contained stalled-response warning. Own timer, no external state needed. */
function StalledBanner({ phase, since, onAbort }: {
  phase: AgentPhase;
  since: number;
  onAbort?: () => void;
}) {
  const [elapsed, setElapsed] = useState(0);

  useEffect(() => {
    const tick = () => setElapsed(Math.floor((Date.now() - since) / 1000));
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [since]);

  if (!STALE_PHASES.includes(phase) || elapsed < STALE_THRESHOLD_S) return null;

  return (
    <div className="flex items-center gap-2 px-3 py-2 mt-1 rounded-lg text-cap bg-surface border border-line text-fg-2">
      <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-warn" />
      <span>Response stalled -- no activity for <span className="font-mono tabular-nums">{elapsed}s</span></span>
      {onAbort && (
        <button
          onClick={onAbort}
          className={`${TOUCH_HIT} ml-auto px-2.5 py-1 rounded-md text-cap font-medium text-fg border border-line hover:bg-surface-2 transition-colors active:opacity-70`}
        >
          Abort
        </button>
      )}
    </div>
  );
}

/**
 * The reply being written, rendered as MARKDOWN with a typing caret
 * (2026-10-07). It was a monospace <pre> that jumped to formatted markdown when
 * the turn committed, so the formatting arrived all at once, after the fact.
 * Markdown is re-parsed as the text grows (at most once a frame upstream);
 * `useDeferredValue` lets React skip a parse under load instead of stalling
 * input. Half-written markdown is fine: an unclosed fence renders as a code
 * block to the end, an unclosed `**` shows its asterisks until it closes.
 */
function StreamingReply({ text }: { text: string }) {
  const deferred = useDeferredValue(text);
  return <MarkdownView caret className="break-words">{deferred}</MarkdownView>;
}

/**
 * Copy a reply's text (CHAT-21). Says what happened in its own label for two
 * seconds -- "Copied", or "Copy failed" when the browser refused (an insecure
 * origin has no clipboard API) -- rather than failing silently.
 */
function CopyReplyButton({ text }: { text: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  useEffect(() => {
    if (state === 'idle') return;
    const id = setTimeout(() => setState('idle'), 2000);
    return () => clearTimeout(id);
  }, [state]);
  const copy = () => {
    if (!navigator.clipboard) { setState('failed'); return; }
    navigator.clipboard.writeText(text).then(() => setState('copied'), () => setState('failed'));
  };
  const label = state === 'copied' ? 'Copied' : state === 'failed' ? 'Copy failed' : 'Copy reply';
  return (
    <button
      type="button"
      onClick={copy}
      aria-label={label}
      title={label}
      className={`${TOUCH_HIT} grid place-items-center w-7 h-7 rounded-md hover:bg-surface-2 active:opacity-70 ${state === 'failed' ? 'text-err' : 'text-fg-muted hover:text-fg'}`}
    >
      {state === 'copied' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
    </button>
  );
}

/** Memoized message row -- only re-renders when a field it renders (content, activity, location) or the playing state changes. */
const ChatMessageRow = memo(function ChatMessageRow({
  msg,
  isPlaying,
  onPlayMessage,
  onStopMessage,
  onRewind,
  onFork,
}: {
  msg: ChatMessage;
  isPlaying: boolean;
  onPlayMessage?: (message: ChatMessage) => void;
  onStopMessage?: () => void;
  onRewind?: (messageId: string) => void;
  onFork?: (messageId: string) => void;
}) {
  if (msg.role === 'user') {
    return (
      <div className="group flex justify-end items-start gap-1.5" data-msg-row="user">
        {/* Hover-revealed only for a mouse; always visible on touch (Rule H4). */}
        {onFork && (
          <button
            onClick={() => onFork(msg.id)}
            aria-label="Branch from this message"
            title="Branch -- copy this exchange and everything before it into a new chat"
            className={`${TOUCH_HIT} ${HOVER_REVEAL} grid place-items-center shrink-0 w-7 h-7 mt-1 rounded-md text-fg-muted hover:text-fg hover:bg-surface-2 active:opacity-70`}
          >
            <GitBranch className="w-3.5 h-3.5" />
          </button>
        )}
        {onRewind && (
          <button
            onClick={() => onRewind(msg.id)}
            aria-label="Rewind to this message"
            title="Rewind -- drop this and everything after it, edit the prompt (Undo puts it back)"
            className={`${TOUCH_HIT} ${HOVER_REVEAL} grid place-items-center shrink-0 w-7 h-7 mt-1 rounded-md text-fg-muted hover:text-fg hover:bg-surface-2 active:opacity-70`}
          >
            <Undo2 className="w-3.5 h-3.5" />
          </button>
        )}
        {/* A quiet bubble in the prose font (calm redesign): the owner's words
            are prose, not a machine value, so no monospace and no accent bar. */}
        <div data-msg-role="user" className="max-w-[85%] px-3.5 py-2.5 rounded-2xl rounded-br-md bg-surface-2 text-fg text-sm whitespace-pre-wrap break-words">
          <TextWithChatLinks text={msg.content} />
          {(msg.imageCount ?? 0) > 0 && (
            <div className="flex items-center gap-1 mt-1 text-xs text-fg-muted">
              <ImageIcon className="w-3 h-3" />
              {msg.imageCount} image{msg.imageCount! > 1 ? 's' : ''} attached
            </div>
          )}
          {/*
            Did THIS turn carry a position? Present only while sharing is on, so
            an ordinary chat is unchanged. It is here rather than only in the
            header because the header answers "is it on", and the question a
            person actually has -- on a phone, where there is no console -- is
            "did the message I just sent have my location on it".
          */}
          <LocationChip note={msg.location} />
        </div>
      </div>
    );
  }

  if (msg.role === 'system') {
    // A notice (Stopped, Model changed) is muted; only a failure is red.
    return (
      <div data-msg-role="system" className={`text-center text-body px-4 ${msg.tone === 'muted' ? 'text-fg-muted' : 'text-err'}`}>
        {msg.content}
      </div>
    );
  }

  // An assistant message with no words (a run that only used tools, or ended
  // empty) drew a lone Read aloud button (CHAT-17). No words, no text row and
  // no Read aloud / Copy; with nothing else on it either, no row at all.
  const hasText = msg.content.trim().length > 0;
  if (!hasText && !msg.activity) return null;

  return (
    <div className="flex justify-start">
      {/* The reply is plain text on the page, no bubble (calm redesign). */}
      <div data-msg-role="assistant" className="w-full min-w-0 text-sm text-fg overflow-hidden">
        {hasText && <MarkdownView remarkPlugins={REPLY_PLUGINS} components={REPLY_COMPONENTS}>{msg.content}</MarkdownView>}
        {hasText && (
          <div className="mt-1 flex items-center gap-0.5">
            {onPlayMessage && onStopMessage && (
              <TtsPlaybackButton
                text={msg.content}
                messageId={msg.id}
                isPlaying={isPlaying}
                onSpeak={(_text, _id) => onPlayMessage(msg)}
                onStop={onStopMessage}
              />
            )}
            <CopyReplyButton text={msg.content} />
          </div>
        )}
        {/* Capability cards sit OUTSIDE the collapsed activity: a confirm card
            hidden behind a disclosure is a costly action nobody can confirm. */}
        {msg.activity?.cards?.map((card) => <CapabilityCard key={card.id} card={card} />)}
        {/* show_ui blocks are part of the answer: after the cards, outside the activity. */}
        <UiBlocks blocks={msg.activity?.ui} />
        {msg.activity && <AgentActivity record={msg.activity} live={false} />}
      </div>
    </div>
  );
}, (prev, next) =>
  prev.msg.id === next.msg.id &&
  prev.msg.content === next.msg.content &&
  // The run's activity is stamped onto an ALREADY-RENDERED message at
  // agent_end, so it must be named here (reference equality: a new record
  // object is attached, never mutated in place). It carries the capability
  // cards too (`activity.cards`), so this line is also what repaints them;
  // each card's own STATE is re-read by the card, not passed through the row.
  prev.msg.activity === next.msg.activity &&
  // A field this list does not name is a field this list cannot show: the
  // location chip is stamped onto an ALREADY-RENDERED message once the fix
  // resolves, so without this line the state updated and the screen did not.
  // Reference equality is right because the note object is rebuilt per turn.
  prev.msg.location === next.msg.location &&
  prev.msg.tone === next.msg.tone &&
  prev.isPlaying === next.isPlaying &&
  prev.onRewind === next.onRewind &&
  prev.onFork === next.onFork
);

/**
 * A user message the server is HOLDING behind the running turn (chat UX plan L,
 * 2026-10-29). Drawn after that turn's activity and reply, never above it (finding
 * P-1). A quiet neutral chip -- clock glyph plus the word, "Queued 2 of 3" when
 * several wait -- and two actions: Edit (take it back into the composer) and Remove.
 * No Rewind or Branch: it is not saved until its turn starts.
 */
function QueuedMessageRow({ msg, index, count, onRemove, onEdit }: {
  msg: ChatMessage;
  index: number;
  count: number;
  onRemove?: (messageId: string) => void;
  onEdit?: (messageId: string) => void;
}) {
  return (
    <div className="flex flex-col items-end gap-1" data-msg-row="user" data-testid="queued-message">
      <div data-msg-role="user" className="max-w-[85%] px-3.5 py-2.5 rounded-2xl rounded-br-md bg-surface-2 text-fg-2 text-sm whitespace-pre-wrap break-words">
        {msg.content}
      </div>
      <div className="flex items-center gap-1 text-mini text-fg-muted">
        <span className="inline-flex items-center gap-1 px-1.5">
          <Clock className="w-3 h-3" aria-hidden />
          {queuedChipText(index, count)}
        </span>
        {onEdit && (
          <Button variant="ghost" size="sm" aria-label="Edit queued message" title="Take it back into the composer" onClick={() => onEdit(msg.id)}>
            Edit
          </Button>
        )}
        {onRemove && (
          <Button variant="ghost" size="sm" aria-label="Remove queued message" title="Remove it before it is sent to the agent" onClick={() => onRemove(msg.id)}>
            Remove
          </Button>
        )}
      </div>
    </div>
  );
}

export interface ChatMessageListProps {
  messages: ChatMessage[];
  isStreaming: boolean;
  currentStreamText: string;
  /** The run in flight's activity; rendered live under the phase indicator. */
  liveActivity: ActivityRecord | null;
  agentPhase: AgentPhase;
  phaseStartedAt: number;
  messagesContainerRef: RefObject<HTMLDivElement | null>;
  messagesEndRef: RefObject<HTMLDivElement | null>;
  onScroll: () => void;
  /** What a new, empty chat suggests (the chat panel passes SavedPromptSuggestions,
   *  2026-10-29). Absent = no chips; the list owns no suggestion content. */
  emptySuggestions?: ReactNode;
  onPlayMessage?: (message: ChatMessage) => void;
  onStopMessage?: () => void;
  playingMessageId?: string | null;
  onAbort?: () => void;
  /** If provided, user messages show a hover Undo2 icon that rewinds to that prompt. */
  onRewindToMessage?: (messageId: string) => void;
  /** If provided, user messages show a hover GitBranch icon that forks a new chat at that exchange. */
  onForkFromMessage?: (messageId: string) => void;
  /** Ids of user messages the server is holding, in run order: drawn after the running turn with a Queued chip. */
  queuedIds?: readonly string[];
  /** A queued message's Remove (`cancel_queued`). */
  onRemoveQueued?: (messageId: string) => void;
  /** A queued message's Edit (`cancel_queued`, its words back in the composer). */
  onEditQueued?: (messageId: string) => void;
}

const NO_QUEUE: readonly string[] = [];

export default function ChatMessageList({
  messages,
  isStreaming,
  currentStreamText,
  liveActivity,
  agentPhase,
  phaseStartedAt,
  messagesContainerRef,
  messagesEndRef,
  onScroll,
  emptySuggestions,
  onPlayMessage,
  onStopMessage,
  playingMessageId,
  onAbort,
  onRewindToMessage,
  onForkFromMessage,
  queuedIds = NO_QUEUE,
  onRemoveQueued,
  onEditQueued,
}: ChatMessageListProps) {
  const { settled, queued } = splitQueued(messages, queuedIds);
  return (
    <div
      ref={messagesContainerRef}
      onScroll={onScroll}
      className="flex-1 overflow-y-auto px-4 py-5"
    >
      {/* One readable column, centred when the panel is wide (calm redesign). */}
      <div className="mx-auto w-full max-w-3xl space-y-4">
      {messages.length === 0 && !isStreaming && (
        <div className="flex flex-col items-center justify-center gap-4 mt-12 px-4">
          <div className="w-12 h-12 rounded-full bg-surface-2 flex items-center justify-center">
            <MessageSquare className="w-6 h-6 text-fg-muted" />
          </div>
          <p className="text-fg-2 text-sm text-center">
            Send a message to start chatting with the agent.
          </p>
          {emptySuggestions}
          <p className="text-fg-muted text-xs text-center">
            Hold the mic button for voice input. Drag files to attach.
          </p>
        </div>
      )}

      {settled.map((msg) => (
        <ChatMessageRow
          key={msg.id}
          msg={msg}
          isPlaying={playingMessageId === msg.id}
          onPlayMessage={onPlayMessage}
          onStopMessage={onStopMessage}
          onRewind={onRewindToMessage}
          onFork={onForkFromMessage}
        />
      ))}

      {(agentPhase !== 'idle' || currentStreamText) && (
        <div className="flex justify-start">
          <div data-msg-role="assistant" className="w-full min-w-0 text-sm text-fg">
            <ActivityIndicator
              phase={agentPhase}
              phaseStartedAt={phaseStartedAt}
              liveActivity={liveActivity}
            />
            <StalledBanner phase={agentPhase} since={phaseStartedAt} onAbort={onAbort} />
            {currentStreamText && <StreamingReply text={currentStreamText} />}
            {liveActivity?.cards?.map((card) => <CapabilityCard key={card.id} card={card} />)}
            <UiBlocks blocks={liveActivity?.ui} />
            <AgentActivity record={liveActivity} live />
          </div>
        </div>
      )}

      {queued.map((msg, i) => (
        <QueuedMessageRow
          key={msg.id}
          msg={msg}
          index={i}
          count={queued.length}
          onRemove={onRemoveQueued}
          onEdit={onEditQueued}
        />
      ))}

      <div ref={messagesEndRef} />
      </div>
    </div>
  );
}

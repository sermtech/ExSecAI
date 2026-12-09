import { useCallback, useEffect, useRef } from 'react';

/**
 * Stick-to-bottom scrolling for a chat transcript.
 *
 * One copy of what ChatPanel, AgentLane and AgentDock each wrote out
 * separately: two refs, a `userScrolledRef` latch, an auto-scroll effect keyed
 * on the message list and the streaming text, and an onScroll handler that
 * decides whether the reader has deliberately scrolled away.
 *
 * The latch is the whole point. Without it a long answer streaming in would
 * yank the view back to the bottom while the reader is looking at something
 * further up. `handleScroll` clears it again the moment they return to within
 * SCROLL_THRESHOLD of the end, so following along resumes by itself.
 *
 * `markSent` exists because sending is the one moment the latch must be cleared
 * regardless of where the reader was: they just spoke, so they want to see the
 * reply. All three surfaces did `userScrolledRef.current = false` inline in
 * their send handler; this is that line, named.
 */

/** How close to the bottom still counts as "following along", in px. */
const SCROLL_THRESHOLD = 60;

export interface ChatScroll {
  /** Sentinel at the end of the transcript; scrolled into view. */
  messagesEndRef: React.RefObject<HTMLDivElement | null>;
  /** The scrolling container, measured to decide the latch. */
  messagesContainerRef: React.RefObject<HTMLDivElement | null>;
  onScroll: () => void;
  /** Clear the latch because the user just sent something. */
  markSent: () => void;
}

export interface UseChatScrollOptions {
  /** The transcript. Identity changes drive the auto-scroll. */
  messages: unknown;
  /** In-flight assistant text, which grows token by token. */
  streamText: string;
  /**
   * False suspends auto-scrolling without unmounting. ChatPanel needs this:
   * its transcript stays mounted while the Terminal tab is showing (so the PTY
   * survives), and scrolling a hidden transcript on every token is work nobody
   * can see. Defaults true, which is what the two workspace surfaces pass.
   */
  enabled?: boolean;
}

export function useChatScroll({
  messages,
  streamText,
  enabled = true,
}: UseChatScrollOptions): ChatScroll {
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const messagesContainerRef = useRef<HTMLDivElement>(null);
  const userScrolledRef = useRef(false);

  const scrollToBottom = useCallback(() => {
    if (!userScrolledRef.current && messagesEndRef.current) {
      messagesEndRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  }, []);

  // A transcript that comes INTO VIEW -- mounted, re-enabled, or handed its
  // whole history at once -- JUMPS to its newest message and starts following
  // again (CHAT-01). A smooth scroll there was over 14000px on a long chat: the
  // next render moved the end before it arrived, its own scroll events set the
  // latch half-way, and a phone opened a chat near its top.
  const wasEnabledRef = useRef(false);
  const hadMessagesRef = useRef(false);
  useEffect(() => {
    const hasMessages = !Array.isArray(messages) || messages.length > 0;
    const firstHistory = hasMessages && !hadMessagesRef.current;
    hadMessagesRef.current = hasMessages;
    if (!enabled) { wasEnabledRef.current = false; return; }
    if (!wasEnabledRef.current || firstHistory) {
      wasEnabledRef.current = true;
      userScrolledRef.current = false;
      messagesEndRef.current?.scrollIntoView({ block: 'end', behavior: 'auto' });
      return;
    }
    scrollToBottom();
  }, [messages, streamText, scrollToBottom, enabled]);

  const onScroll = useCallback(() => {
    const container = messagesContainerRef.current;
    if (!container) return;
    const atBottom =
      container.scrollHeight - container.scrollTop - container.clientHeight < SCROLL_THRESHOLD;
    userScrolledRef.current = !atBottom;
  }, []);

  const markSent = useCallback(() => {
    userScrolledRef.current = false;
  }, []);

  return { messagesEndRef, messagesContainerRef, onScroll, markSent };
}

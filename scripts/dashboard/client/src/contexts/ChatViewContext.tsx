import { useCallback, useMemo, useRef, useState, type ReactNode } from 'react';
import { MAIN_CHAT_VIEW, chatViewKey, type ChatView } from '../lib/chatViewModel';
import { ChatViewContext } from './chat-view-context-value';
import type { RosterTarget } from '../lib/roster-target';
import type { LivePreview, RemotePreviewSource } from '../lib/livePreview';
import { voiceLog } from '../lib/voiceLog';

/**
 * How long a seed may wait for its view's composer to mount.
 *
 * The pending seed exists to bridge ONE React render gap -- milliseconds -- and
 * this bound only decides when a seed nobody ever collected stops being
 * deliverable. Generous, because a slow device opening a heavy panel is still
 * the same moment to the user; short enough that a composer opened minutes later
 * is not ambushed by haunted text from a turn they have moved on from.
 */
const PENDING_SEED_TTL_MS = 15_000;

/**
 * Which conversation the main chat window shows, plus the badge bookkeeping the
 * header's view switcher draws.
 *
 * Mounted in Layout beside ChatSocketProvider, because both of its consumers
 * live at that height: ChatPanel renders the view, and the wake agent's
 * delivery wiring moves it (a spoken address switches the window to the agent
 * it landed on -- design criterion 9).
 *
 * The badge rules, and why each holds its shape:
 *
 *  - WORKING is per view key, driven by busy reports from whoever owns that
 *    view's socket. It is only as live as the sockets are: an agent with no
 *    open socket reports nothing, which is the roster host's stated cost.
 *  - UNREAD means the transcript GREW while the view was not displayed, and is
 *    cleared the moment the view is displayed (AgentDock's unread-dot rule,
 *    lifted beside the arrows). The FIRST report for a key never marks: a
 *    socket that opens late delivers its whole history as one jump, and
 *    history recovery is not news.
 */
export function ChatViewProvider({ children }: { children: ReactNode }) {
  const [view, setViewState] = useState<ChatView>(MAIN_CHAT_VIEW);
  const [displayedAgentChat, setDisplayedAgentChatState] = useState<RosterTarget | null>(null);
  // Same value, same object: an equal pair re-published every render must not
  // re-render every consumer.
  const setDisplayedAgentChat = useCallback((next: RosterTarget | null) => {
    setDisplayedAgentChatState((prev) => (
      prev?.workspaceId === next?.workspaceId && prev?.chatId === next?.chatId ? prev : next
    ));
  }, []);
  const [openAgentChats, setOpenAgentChatsState] = useState<readonly RosterTarget[]>([]);
  const setOpenAgentChats = useCallback((next: readonly RosterTarget[]) => {
    setOpenAgentChatsState((prev) => (
      prev.length === next.length
        && prev.every((p, i) => p.workspaceId === next[i].workspaceId && p.chatId === next[i].chatId)
        ? prev : next
    ));
  }, []);
  const [workingKeys, setWorkingKeys] = useState<ReadonlySet<string>>(new Set());
  const [unreadKeys, setUnreadKeys] = useState<ReadonlySet<string>>(new Set());

  // The displayed key, readable from the event-driven reporters below without
  // making their identity depend on the view (they are stored in refs by the
  // roster host, so a stale closure here would mark the displayed view unread).
  const viewKeyRef = useRef(chatViewKey(MAIN_CHAT_VIEW));
  // Last seen message count per key. A ref, not state: counts are inputs to the
  // unread decision, never rendered.
  const countsRef = useRef(new Map<string, number>());

  const setView = useCallback((next: ChatView) => {
    const key = chatViewKey(next);
    viewKeyRef.current = key;
    setViewState(next);
    // Displaying a view is what reads it.
    setUnreadKeys((prev) => {
      if (!prev.has(key)) return prev;
      const cleared = new Set(prev);
      cleared.delete(key);
      return cleared;
    });
  }, []);

  // Composers offered by whichever surfaces are mounted, keyed by view. A ref,
  // not state: registering is not something anything renders, and holding it as
  // state would re-render every consumer whenever a surface mounted.
  const composersRef = useRef(new Map<string, (text: string) => void>());
  // A seed whose view's composer was NOT mounted at call time, waiting for the
  // registration that delivers it. ONE entry, keyed by view: a `view` action
  // switches and seeds in the SAME tick, and the entering surface renders a
  // tick later -- so at seed time the only registered composer belongs to the
  // view being LEFT, and calling this "a miss" silently loses the words
  // (measured live 2026-08-27: 19 chars reached NO composer). A queue keyed to
  // the view removes the timing assumption entirely: whenever that view's
  // composer registers, the words land -- jsdom flushing synchronously and
  // Chrome not stops mattering.
  const pendingSeedRef = useRef<{ viewKey: string; text: string; at: number } | null>(null);
  /** Take the pending seed for `viewKey` if it is still fresh; drop it loudly
   *  when it expired. Lazy -- no timer -- because the only moments a pending
   *  seed can matter are a registration and a replacement. */
  const takePendingSeed = useCallback((viewKey: string): string | null => {
    const pending = pendingSeedRef.current;
    if (!pending || pending.viewKey !== viewKey) return null;
    pendingSeedRef.current = null;
    if (Date.now() - pending.at > PENDING_SEED_TTL_MS) {
      voiceLog('composer seed EXPIRED undelivered', {
        viewKey, chars: pending.text.length, ageMs: Date.now() - pending.at,
      });
      return null;
    }
    return pending.text;
  }, []);
  const registerComposer = useCallback((viewKey: string, append: (text: string) => void) => {
    composersRef.current.set(viewKey, append);
    // The other half of the seed contract: a seed that arrived before this
    // surface mounted is delivered the moment the surface exists. Registration
    // runs in an effect, so the setState inside `append` is legal here.
    const waiting = takePendingSeed(viewKey);
    if (waiting) append(waiting);
    return () => {
      // Only if it is still OURS: a remount can register the replacement before
      // the old one's cleanup runs, and an unconditional delete would then drop
      // the live composer.
      if (composersRef.current.get(viewKey) === append) composersRef.current.delete(viewKey);
    };
  }, [takePendingSeed]);
  // The displayed key is read HERE, at call time, from the ref -- not captured.
  // A view action switches and then seeds in the same tick, and reading a
  // captured value would send the payload to the view being LEFT.
  //
  // TRUE means the words are safe: landed now, or held for the composer of the
  // displayed view to collect on mount. FALSE only for empty text.
  const seedDisplayedComposer = useCallback((text: string) => {
    if (!text) return false;
    const viewKey = viewKeyRef.current;
    const append = composersRef.current.get(viewKey);
    if (append) {
      append(text);
      return true;
    }
    // No composer YET -- the ordinary case for a switch-and-seed, where the
    // entering surface has not rendered. Held for its registration. A seed
    // already waiting for the SAME view joins it (two dictations must not
    // destroy each other -- the append rule, applied to the queue); one waiting
    // for a DIFFERENT view is replaced, and the replacement is said out loud in
    // the trace because those words are now gone.
    const prior = pendingSeedRef.current;
    if (prior && prior.viewKey !== viewKey) {
      voiceLog('composer seed DROPPED -- replaced by a seed for another view', {
        viewKey: prior.viewKey, chars: prior.text.length,
      });
    }
    const joined = prior && prior.viewKey === viewKey
      && Date.now() - prior.at <= PENDING_SEED_TTL_MS
      ? `${prior.text} ${text}` : text;
    pendingSeedRef.current = { viewKey, text: joined, at: Date.now() };
    return true;
  }, []);

  // Live-preview offers per view, and which view each source is drawn in now.
  // Refs for the reason `composersRef` is one: nothing renders the registry.
  const previewersRef = useRef(new Map<string, (source: RemotePreviewSource, preview: LivePreview | null) => void>());
  const previewShownRef = useRef(new Map<RemotePreviewSource, string>());
  const registerComposerPreview = useCallback((
    viewKey: string,
    show: (source: RemotePreviewSource, preview: LivePreview | null) => void,
  ) => {
    previewersRef.current.set(viewKey, show);
    return () => {
      if (previewersRef.current.get(viewKey) === show) previewersRef.current.delete(viewKey);
    };
  }, []);
  const previewDisplayedComposer = useCallback((source: RemotePreviewSource, preview: LivePreview | null) => {
    const shownIn = previewShownRef.current.get(source);
    const target = preview ? viewKeyRef.current : null;
    if (shownIn !== undefined && shownIn !== target) previewersRef.current.get(shownIn)?.(source, null);
    const show = target === null ? undefined : previewersRef.current.get(target);
    if (target === null || !show) {
      previewShownRef.current.delete(source);
      return;
    }
    show(source, preview);
    previewShownRef.current.set(source, target);
  }, []);

  const noteViewActivity = useCallback(
    (key: string, info: { busy?: boolean; messageCount?: number }) => {
      if (info.busy !== undefined) {
        const busy = info.busy;
        setWorkingKeys((prev) => {
          if (prev.has(key) === busy) return prev;
          const next = new Set(prev);
          if (busy) next.add(key);
          else next.delete(key);
          return next;
        });
      }
      if (info.messageCount !== undefined) {
        const previous = countsRef.current.get(key);
        countsRef.current.set(key, info.messageCount);
        const grew = previous !== undefined && info.messageCount > previous;
        if (grew && key !== viewKeyRef.current) {
          setUnreadKeys((prev) => {
            if (prev.has(key)) return prev;
            const next = new Set(prev);
            next.add(key);
            return next;
          });
        }
      }
    },
    [],
  );

  const value = useMemo(
    () => ({
      view, setView, displayedAgentChat, setDisplayedAgentChat, openAgentChats, setOpenAgentChats,
      workingKeys, unreadKeys, noteViewActivity, registerComposer, seedDisplayedComposer,
      registerComposerPreview, previewDisplayedComposer,
    }),
    [view, setView, displayedAgentChat, setDisplayedAgentChat, openAgentChats, setOpenAgentChats,
      workingKeys, unreadKeys, noteViewActivity, registerComposer, seedDisplayedComposer,
      registerComposerPreview, previewDisplayedComposer],
  );

  return <ChatViewContext.Provider value={value}>{children}</ChatViewContext.Provider>;
}

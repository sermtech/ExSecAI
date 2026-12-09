import { Outlet, Link, useLocation } from 'react-router-dom';
import { X, Star, RotateCcw, AlertTriangle, RefreshCw, PanelRight } from 'lucide-react';
import { useState, useEffect, useRef, useCallback } from 'react';
import { useSidebarState } from '../hooks/useSidebarState';
import { useToast } from '../hooks/useToast';
import { useIsCompact } from '../hooks/useIsMobile';
import ChatPanel from './ChatPanel';
import ChatPill from './chat/ChatPill';
import CommandPalette from './CommandPalette';
import QuickMenu from './QuickMenu';
import PhoenixListeningIndicator from './PhoenixListeningIndicator';
import { useFavorites } from '../hooks/useFavorites';
import { useLaunchFavorite } from '../hooks/useLaunchFavorite';
import KeyboardCheatSheet from './KeyboardCheatSheet';
import BottomNav from './BottomNav';
import { useStateNotifications } from '../hooks/useStateNotifications';
import { useHotkey, isEditableElement } from '../hooks/useHotkey';
import { slotForKey } from '../lib/favorites-model';
import { useCommandPalette } from '../hooks/useCommandPalette';
import { onPhonePageTab } from '../lib/nav-groups';
import { useWakeAgent } from '../hooks/useWakeAgent';
import { MIC_STALLED_NOTICE } from '../hooks/useVoiceSession';
import { useWakeLease } from '../hooks/useWakeLease';
import { useVoiceConfigStream } from '../hooks/useVoiceConfigStream';
import { useDeskDictationStream } from '../hooks/useDeskDictationStream';
import { useDeskDeliveryStream } from '../hooks/useDeskDeliveryStream';
import { useHeadsetButton } from '../hooks/useHeadsetButton';
import { useStaleBuild } from '../hooks/useStaleBuild';
import { useCaptureRecorder } from '../hooks/useCaptureRecorder';
import { useCaptureDevice } from '../hooks/useCaptureDevice';
import HeaderTransport, { type PhoenixLamp } from './HeaderTransport';
import VoiceTargetChip from './shell/VoiceTargetChip';
import { useCaptureControl } from '../hooks/useCaptureControl';
import { useOpenLiveAssistRequests } from '../hooks/useOpenLiveAssistRequests';
import { listCaptureDevices } from '../lib/api/captures';
import CaptureDevicePicker from './captures/CaptureDevicePicker';
import { DECLARE_DEVICE_EVENT, type DeclareDeviceDetail } from '../lib/captureDeviceId';
import CaptureRecIndicator from './captures/CaptureRecIndicator';
import { useVoiceConfig } from '../hooks/useVoiceConfig';
import { useTerminalSpeech } from '../hooks/useTerminalSpeech';
import { postTerminalInput, putTerminalVoiceTarget, getTerminalVoiceRead } from '../lib/api/terminal';
import { ApiError } from '../lib/api/base';
import { getDisplayedTerminal as getDisplayedTerminalState } from '../lib/terminalVoiceTarget';
import type { TerminalPick } from '../hooks/wakeTurnDelivery';
import { openChatPanel, openGeneralChat, openManagerChat, openTerminalWindow, toggleChatPanel } from '../lib/chat-open';
import { showChatNotice } from '../lib/chat-notice';
import { OPEN_PALETTE_EVENT } from '../lib/palette-open';
import { useChatPanelOpen } from '../hooks/useChatPanelOpen';
import Sidebar from './shell/Sidebar';
import { LiveChiefButton } from './shell/ChiefButton';
import StatusIsland from './shell/StatusIsland';
import { useChatPanelHotkey, useReturnFocus, useShellTitle } from './shell/shell-hooks';
import { stopAllSpeech } from '../lib/tts-event-source';
import { useRosterChatHost } from '../hooks/useRosterChatHost';
import { useWorkspaces } from '../hooks/useWorkspaces';
import { comesOnScreen, undoVoiceSend, voiceSendName, type VoiceSendRecord } from '../hooks/wakeTurnDelivery';
import { viewAfterDelivery } from '../lib/chatViewModel';
import { resolveChatByNumber, resolveWorkspaceChat } from '../lib/workspace-chat';
import { chatCountLine } from '../lib/voiceChatNumber';
import { useVoiceCuePlayer } from '../hooks/useVoiceCuePlayer';
import { useOffscreenSettle } from '../hooks/useOffscreenSettle';
import { useChatView } from '../hooks/useChatView';
import { deliveredTurnView } from '../lib/chatViewModel';
import { MAIN_CHAT_WORKSPACE_ID, MANAGER_WORKSPACE_ID, isReservedTarget, type VoiceRoutingTarget } from '../lib/voiceRouting';
import { useQuery } from '@tanstack/react-query';
import { chatProjectsQuery } from '../hooks/useChatProjects';
import { isGeneralChatIn, isGeneralManagerChatIn } from './chat/nav/nav-model';
import { phraseForWorkspace } from '../lib/voiceRoster';
import type { LivePreview } from '../lib/livePreview';
import { useWakeComposerPreview } from '../hooks/useWakeComposerPreview';
import { writeClipboardText, writeSystemClipboardText, CLIPBOARD_OUTCOME_TEXT } from '../lib/clipboard';
import { ChatSocketProvider } from '../contexts/ChatSocketContext';
import { ChatViewProvider } from '../contexts/ChatViewContext';
import { useSharedChatSocket } from '../hooks/useSharedChatSocket';
import { isFullBleedRoute } from '../lib/full-bleed-routes';
import type { VoiceState } from '../lib/voiceSessionMachine';

/** How long a voice send's "Sent to <name>" toast offers Undo. */
const VOICE_UNDO_MS = 6000;
/** How long the "Did you mean ...?" notice for a damaged address stays up. */
const UNCERTAIN_NOTICE_MS = 8000;

/**
 * Below this HEADER width the status island shows as its compact key. Measured
 * against the header's own content box (a ResizeObserver), because a docked chat
 * panel makes the viewport lie: the header can be 480px wide in a 1440 window.
 * The right cluster wants ~560px with the full pill (star 32, pill ~240, deck
 * ~150, signals, chat toggle 32, gaps), plus room for the page title.
 */
const HEADER_ISLAND_MIN = 760;

/**
 * The app shell. Wrapped in ChatSocketProvider so the ONE `/ws/chat` connection
 * is shared by the visible ChatPanel and the hands-free wake agent mounted here
 * -- the wake agent used to own a second, hidden one, which is what made its
 * transcript one-sided and its reply correlation guesswork.
 */
export default function Layout() {
  return (
    <ChatSocketProvider>
      {/* The chat-window view (main chat vs a rostered agent) lives beside the
          socket provider because BOTH of its movers are mounted here: ChatPanel
          renders it, and the wake agent's delivery wiring switches it. */}
      <ChatViewProvider>
        <LayoutShell />
      </ChatViewProvider>
    </ChatSocketProvider>
  );
}

function LayoutShell() {
  useStateNotifications();
  const [dismissedWakeError, setDismissedWakeError] = useState<string | null>(null);
  // "Hey Phoenix" hands-free voice agent -- dark until this device holds the
  // wake lease. Mounted once here, on the SHARED chat socket, so the mic/wake-word
  // session survives page navigation and its turns land in the visible chat panel.
  const chat = useSharedChatSocket();
  // The rostered workspace agents a spoken turn can be addressed to. Mounted
  // beside the wake agent (not inside it) because it owns real WebSockets and
  // the wake agent must stay a hook a test can drive with no transport at all.
  // The host holds the agent the chat window DISPLAYS, whatever is still
  // finishing a turn, and whatever a delivery is warming.
  const { routing } = useVoiceConfig();
  const chatView = useChatView();
  // Declared up here because three later things report through it: a failed
  // capture, a refused clipboard write on a dictate turn, and the supervisor
  // trigger. Declaring it beside its first USE would put it below a callback
  // that closes over it.
  const { showToast } = useToast();
  const displayedWorkspaceId = chatView.view.kind === 'agent' ? chatView.view.workspaceId : null;
  // The chat on screen for that agent, only while it belongs to the displayed
  // workspace: the view can move (a spoken address) a beat before its tab opens.
  const publishedAgentChat = chatView.displayedAgentChat;
  const displayedAgentChat = publishedAgentChat && publishedAgentChat.workspaceId === displayedWorkspaceId
    ? publishedAgentChat
    : null;

  // Spoken boundary cues (sent / cancelled / replyFinished). The turn-open
  // predicate reads the wake state through a ref because the wake agent is
  // built BELOW (it needs the cue player); only 'capturing' blocks a cue --
  // that is the state where a live partial is feeding the address matcher.
  // The boundary stages fire while their own turn reports 'stopping', so
  // counting that state would suppress every sent/cancelled cue.
  const wakeStateRef = useRef<VoiceState>('idle');
  const isSttTurnOpen = useCallback(() => wakeStateRef.current === 'capturing', []);
  const cues = useVoiceCuePlayer({ enabled: routing.mode === 'multi', isTurnOpen: isSttTurnOpen });

  const noteViewActivity = chatView.noteViewActivity;
  const seedDisplayedComposer = chatView.seedDisplayedComposer;
  const playCue = cues.playCue;
  const setChatView = chatView.setView;
  const roster = useRosterChatHost(routing.agents, displayedAgentChat, {
    onBusyChange: (id, busy) => noteViewActivity(id, { busy }),
    onMessageCount: (id, count) => noteViewActivity(id, { messageCount: count }),
    onAgentSettled: (id) => {
      // The DISPLAYED surface speaks its own reply (its useChatTts); the cue
      // is for an agent finishing off-screen, and it names the agent so the
      // user can arrow over (design E.2).
      if (id === displayedWorkspaceId) return;
      // The ROUTE row's phrase, not merely the first row naming this id: a
      // workspace can carry both "agent anita" and "switch to anita", and the
      // cue reads its {agent} aloud -- "switch to anita is done." is a sentence
      // about the wrong thing.
      playCue('replyFinished', phraseForWorkspace(routing.agents, id));
    },
    // A voice Undo rewound an agent chat through the host's socket, which has
    // no composer: the words go to THAT chat's composer, shown. Switch first,
    // then seed -- the seed reads the view at call time and is held for a
    // composer that has not mounted yet.
    onRewound: (target, prompt) => {
      setChatView(deliveredTurnView(target.workspaceId, target.chatId));
      seedDisplayedComposer(prompt);
      openChatPanel();
    },
  }, chatView.openAgentChats);
  // The MAIN chat finishing while an agent is on screen: ChatPanel's useChatTts
  // does not read it aloud there (`displayed`), so it gets the same cue an
  // off-screen agent does, named by the main chat's roster row when it has one.
  const mainChatBusy = chat.agentPhase !== 'idle' || chat.isStreaming;
  useOffscreenSettle(mainChatBusy, chatView.view.kind === 'main', () => {
    playCue('replyFinished', phraseForWorkspace(routing.agents, MAIN_CHAT_WORKSPACE_ID));
  });

  // UNDO FOR EVERY VOICE SEND (chat UX C, 2026-10-29): a misheard turn that
  // was delivered anyway is one click from gone. Undo rewinds THAT message in
  // THAT chat (wakeTurnDelivery#undoVoiceSend); the server stops a running
  // turn and the words come back to the composer. Read through a latest-value
  // ref because the Undo click comes seconds after this render. On the chat's
  // notice line (lib/chat-notice), never a toast: on a phone the toast covered
  // the chat header -- the switcher -- for the whole 6s after every voice send.
  const { data: workspaceList } = useWorkspaces();
  const undoDepsRef = useRef({ chat, roster, workspaceList });
  useEffect(() => { undoDepsRef.current = { chat, roster, workspaceList }; });
  const offerVoiceUndo = useCallback((target: VoiceRoutingTarget, sent: VoiceSendRecord | null) => {
    const { workspaceList: list } = undoDepsRef.current;
    const name = voiceSendName(target, list?.find((w) => w.id === target.workspaceId)?.name ?? null);
    if (!sent) {
      // The send could not be named (no General chat id at send time): said,
      // with no Undo button that would rewind a guess.
      showChatNotice('info', `Sent to ${name}`);
      return;
    }
    showChatNotice('info', `Sent to ${name}`, VOICE_UNDO_MS, {
      label: 'Undo',
      onClick: () => {
        const { chat: mainChat, roster: host } = undoDepsRef.current;
        const refusal = undoVoiceSend(sent, {
          mainChatOnScreen: () => mainChat.chatId,
          rewindMain: mainChat.rewindToMessage,
          undoAgentSend: host.undoSend,
        });
        if (refusal) showChatNotice('error', `Could not undo: ${refusal}`);
        else openChatPanel();
      },
    });
  }, []);

  // WHERE AN UNADDRESSED TURN GOES. This is the one place the view becomes an
  // INPUT to routing, and it is deliberately a ref read at delivery time rather
  // than a value routing subscribes to: nothing downstream may re-run because
  // the view moved. The conversion from a ChatView to a delivery target lives
  // HERE and nowhere else, which is what keeps voice-routing.js and
  // wakeTurnDelivery.ts free of any view import (pinned at source level).
  //
  // The phrase is the roster row's, because that is what the cue's {agent}
  // placeholder was rendered against. A displayed chat with no row -- the main
  // chat when nothing points at the sentinel -- gets '', and the cue falls back
  // to its agentless line, which cannot name where the turn went. That is the
  // honest limit of a cue the owner never wrote a line for.
  const fallbackTargetRef = useRef<VoiceRoutingTarget>({
    workspaceId: MAIN_CHAT_WORKSPACE_ID, phrase: '',
  });
  const currentViewWorkspaceId = displayedWorkspaceId ?? MAIN_CHAT_WORKSPACE_ID;
  useEffect(() => {
    fallbackTargetRef.current = {
      workspaceId: currentViewWorkspaceId,
      phrase: phraseForWorkspace(routing.agents, currentViewWorkspaceId) ?? '',
    };
  }, [currentViewWorkspaceId, routing.agents]);
  const getFallbackTarget = useCallback(() => fallbackTargetRef.current, []);

  // MAY A MANAGER TURN BE SENT? Only into a General Manager chat on screen
  // (wakeTurnDelivery#sendToTarget asks this). Read at delivery through a ref, off
  // the SAME chat-projects cache the navigator reads, so a GM made a moment ago by
  // "Hey Chief" counts as soon as its chat_list_updated has refetched the list.
  const { data: chatProjects } = useQuery(chatProjectsQuery);
  const managerCheckRef = useRef({ mainShown: false, chatId: null as string | null, projects: chatProjects?.projects ?? [] });
  useEffect(() => {
    managerCheckRef.current = { mainShown: chatView.view.kind === 'main', chatId: chat.chatId, projects: chatProjects?.projects ?? [] };
  });
  const isManagerOnScreen = useCallback(() => {
    const { mainShown, chatId, projects } = managerCheckRef.current;
    return mainShown && isGeneralManagerChatIn(projects, chatId);
  }, []);
  // MAY A GENERAL TURN BE SENT? Only into a General chat that is not Chief (and the
  // named one, for "chat N"): Chief shares the main socket.
  const isGeneralOnScreen = useCallback((wanted?: string) => {
    const { mainShown, chatId, projects } = managerCheckRef.current;
    return mainShown && isGeneralChatIn(projects, chatId) && (wanted === undefined || wanted === chatId);
  }, []);

  // The terminal seams. Booleans/nulls rather than rejections, because the
  // delivery fork reports failures through onCancelled -- an ApiError has
  // nowhere better to land than "undeliverable". The speech half
  // (useTerminalSpeech) owns the speakCommand gate and the synthesis path.
  const terminalSpeech = useTerminalSpeech();
  const terminalInput = useCallback(async (input: { sessionId?: string; text?: string; key?: 'enter' | 'ctrl-c' }) => {
    try {
      await postTerminalInput(input);
      return true;
    } catch {
      return false;
    }
  }, []);
  // The terminal on screen, as the chat panel publishes it. null = no terminal
  // focused, so an unaddressed turn takes the chat fallback as before.
  const getDisplayedTerminal = useCallback(() => getDisplayedTerminalState(), []);
  // A spoken number ("terminal two") counts within the project on screen: the
  // displayed terminal's, else the displayed chat's (the main-chat and manager
  // sentinels are General). The server resolves it; this only says which project.
  const selectTerminal = useCallback(async (name: string): Promise<TerminalPick> => {
    const viewed = fallbackTargetRef.current.workspaceId;
    const project = getDisplayedTerminalState()?.projectId
      ?? (viewed === MAIN_CHAT_WORKSPACE_ID || viewed === MANAGER_WORKSPACE_ID ? 'general' : viewed);
    try {
      const r = await putTerminalVoiceTarget({ name, project });
      if (r.sessionId === null) return { ok: false };
      return { ok: true, id: r.sessionId, projectId: r.project ?? 'general' };
    } catch (err) {
      // A number past the project's last terminal carries the sentence to speak.
      // Unknown and ambiguous both land in the plain refusal: either way nothing
      // was set, and the fork cancels loudly with the spoken name preserved.
      if (err instanceof ApiError && err.body?.code === 'out_of_range' && typeof err.body.error === 'string') {
        return { ok: false, line: err.body.error };
      }
      return { ok: false };
    }
  }, []);
  const readTerminal = useCallback(async (sessionId?: string) => {
    try {
      const r = await getTerminalVoiceRead(sessionId);
      return r.text;
    } catch {
      return null;
    }
  }, []);
  // THE UNIVERSAL STOP ("hey jarvis, stop"). One composed seam, every
  // constituent idempotent and best-effort in parallel -- a stop must never
  // fail because one of its targets was already quiet:
  //   1. every speaking surface (`stopAllSpeech`, the one loop over the sources
  //      that the wake word, the composer mic and desk dictation also use);
  //   2. the main chat's running generation;
  //   3. the DISPLAYED workspace agent's generation, when one is socketed;
  //   4. Ctrl+C to the terminal on screen, else the voice target (fire-and-forget;
  //      409 no-target is an already-quiet constituent, not a failure).
  const stopAgentGeneration = chat?.abort;
  const abortDisplayedAgent = roster.abortAgent;
  const stopEverything = useCallback(() => {
    stopAllSpeech('voice stop');
    stopAgentGeneration?.();
    const displayed = fallbackTargetRef.current.workspaceId;
    if (displayed && displayed !== MAIN_CHAT_WORKSPACE_ID) abortDisplayedAgent?.(displayed);
    const terminalId = getDisplayedTerminalState()?.id;
    void postTerminalInput(terminalId ? { sessionId: terminalId, key: 'ctrl-c' } : { key: 'ctrl-c' }).catch(() => { /* no target = already quiet */ });
  }, [stopAgentGeneration, abortDisplayedAgent]);

  const wake = useWakeAgent(chat, {
    deliverToAgent: roster.deliverToAgent,
    // Supplied ONLY in multi mode: in single mode nothing is ever unaddressed,
    // so a fallback target would be an answer to a question nobody asks.
    getFallbackTarget: routing.mode === 'multi' ? getFallbackTarget : undefined,
    // A turn that could not be delivered is not destroyed: the text lands in
    // the composer so recovery is one click rather than saying it all again.
    // APPENDED through the seed seam, never `openChatPanel(text)` -- that
    // REPLACES the composer, and with the affirmative-close rule this path now
    // also carries a watchdog-preserved transcript (up to five minutes of
    // room audio); replacing a draft the owner was typing with it would be a
    // second data loss shipped inside a safety fix. The seed holds for an
    // unmounted composer, and the panel is opened so the words are seen.
    onDiscardedTranscript: (text) => {
      seedDisplayedComposer(text);
      openChatPanel();
    },
    // The chat the voice turn was addressed to becomes the displayed chat.
    // One direction only: nothing lets the view steer a turn back. The
    // main-chat sentinel maps to home rather than an agent panel --
    // deliveredTurnView is the one place that reads the sentinel as a view.
    //
    // A SEND names the chat it went to (the roster host records it), so the
    // window opens THAT chat rather than re-resolving one (2026-10-29), and the
    // send is offered for Undo. A `switched` view move is set by switchView.
    onDelivered: (target, kind, mainChatSend) => {
      const isSend = kind === 'sent' || kind === 'sentFallback';
      const toMain = isReservedTarget(target.workspaceId);
      const agentSend = isSend && !toMain ? roster.sentTo(target.workspaceId) : null;
      // A `switched` delivery sets nothing here: switchView already did, WITH the
      // chat a spoken "chat N" named (viewAfterDelivery returns null for it).
      const next = viewAfterDelivery(target, kind, agentSend?.chatId);
      if (next) setChatView(next);
      openChatPanel();
      if (!isSend) return;
      offerVoiceUndo(target, toMain
        ? (mainChatSend ? { workspaceId: MAIN_CHAT_WORKSPACE_ID, ...mainChatSend } : null)
        : agentSend);
    },
    // A DAMAGED address with one suggestion ("Church, reply ..."): nothing was
    // sent. Show the suggested agent and put the words UNSENT in its composer
    // -- switch first, then seed, as a view-with-payload does -- and say so.
    // "Anita chat two, fix it" carries chatNumber: that chat is opened, and an
    // unknown number is refused (the words go to the composer, unsent), never
    // opened on the default chat.
    onUncertainAddress: (text, suggestion) => {
      const workspaceId = suggestion.workspaceId as string;
      const { chatNumber } = suggestion;
      const seedAndTell = (message: string) => {
        seedDisplayedComposer(text);
        openChatPanel();
        showChatNotice('info', message, UNCERTAIN_NOTICE_MS);
      };
      const open = (chatId?: string) => {
        setChatView(deliveredTurnView(workspaceId, chatId));
        const tell = () => seedAndTell(`Did you mean ${suggestion.phrase}? Your words are in its composer -- press Send.`);
        if (!isReservedTarget(workspaceId)) { tell(); return; }
        // General and Chief share the main socket: open the right chat and seed
        // only once it shows, or the words land in the composer being left.
        if (workspaceId === MANAGER_WORKSPACE_ID) openManagerChat();
        else openGeneralChat(chatId);
        const onScreen = workspaceId === MANAGER_WORKSPACE_ID ? isManagerOnScreen : () => isGeneralOnScreen(chatId);
        void comesOnScreen(onScreen).then((shown) => {
          if (shown) { tell(); return; }
          // Not on screen in time: the words still land somewhere reachable, unsent,
          // and the notice says where they are rather than naming the wrong chat.
          seedDisplayedComposer(text);
          openChatPanel();
          showChatNotice('info', `Did you mean ${suggestion.phrase}? It did not come on screen, so your words are in this composer, unsent.`, UNCERTAIN_NOTICE_MS);
        });
      };
      if (chatNumber === undefined) { open(); return; }
      resolveChatByNumber(workspaceId, chatNumber).then((pick) => {
        if ('chatId' in pick) open(pick.chatId);
        else seedAndTell(chatCountLine(suggestion.phrase, chatNumber, pick.count));
      }, () => seedAndTell(`Could not read the chats of ${suggestion.phrase}.`));
    },
    // A `view` phrase: move the window and SEND NOTHING. It goes through the
    // same deliveredTurnView the addressed path uses, so the sentinel reads as
    // the main chat in exactly one place.
    //
    // The MANAGER sentinel ("Hey Chief") reads as the main chat AND opens the
    // General Manager chat in it -- the panel's own "Ask manager", so voice and
    // the button can never pick different chats. A false wake therefore moves
    // the view and sends nothing, like any bound word. The MAIN-CHAT sentinel
    // opens a General chat that is not Chief (openGeneralChat), chat N when named.
    switchView: (workspaceId, chatId) => {
      setChatView(deliveredTurnView(workspaceId, chatId));
      if (workspaceId === MANAGER_WORKSPACE_ID) openManagerChat();
      else if (workspaceId === MAIN_CHAT_WORKSPACE_ID) openGeneralChat(chatId);
      openChatPanel();
    },
    // The chat a workspace `view` opens -- the picker's rule (on screen, else an
    // open tab, else the default), creating one when the workspace has none.
    resolveViewChat: (workspaceId) => resolveWorkspaceChat(workspaceId, {
      displayed: displayedAgentChat,
      openChats: chatView.openAgentChats,
    }),
    isManagerOnScreen,
    isGeneralOnScreen,
    // A `dictate` payload, and a payload spoken alongside a `view` phrase.
    // APPENDS to whatever chat is displayed -- deliberately not the
    // openChatPanel(seed) path above, which REPLACES the composer and would let
    // a second dictation destroy the first.
    insertAtComposer: seedDisplayedComposer,
    // WHICH CLIPBOARD. The browser's own is refused while the tab is in the
    // background, which is exactly the state the owner dictates in -- so when
    // `routing.systemPaste` is on, the SERVER's Windows clipboard takes the text
    // instead (and in 'paste' mode presses Ctrl+V into the focused window).
    //
    // ONE branch, and it lives here rather than inside the dictate path:
    // `wakeTurnDelivery` owns the ORDER (composer first, clipboard second) and
    // must keep working with no clipboard at all. Swapping the dep leaves that
    // ordering untouched and keeps the recoverable copy in the composer either
    // way. 'off' is byte-for-byte the previous behaviour; the mode is also
    // enforced server-side, so this branch is which door to knock on, never the
    // permission itself.
    writeClipboard: routing.systemPaste === 'off' ? writeClipboardText : writeSystemClipboardText,
    // The clipboard is best-effort by nature: the composer insert has already
    // happened, so a refusal costs nothing but has to be SAID, or the user
    // reaches for a paste that is not there. 'ok' says nothing -- a toast per
    // successful dictation would be noise.
    onClipboard: (outcome) => {
      if (outcome === 'ok') return;
      showToast('warning', CLIPBOARD_OUTCOME_TEXT[outcome]);
    },
    // A fault the session recovered from by itself (a dropped microphone that
    // was re-opened): told, not alarmed -- the agent stayed on.
    onNotice: (message) => showToast('info', message),
    // Voice terminal control: type/run/stop against the server-held voice
    // target, point the target by spoken name, and read the tail aloud.
    terminalInput,
    selectTerminal,
    getDisplayedTerminal,
    readTerminal,
    // "Show terminal": the panel opens on its terminal tab (the picked one, else
    // the last viewed) -- the same event seam every other panel opener rides.
    showTerminal: openTerminalWindow,
    stopEverything,
    speakText: terminalSpeech.speakText,
    echoRunCommand: terminalSpeech.echoRunCommand,
    playCue,
  });
  useEffect(() => { wakeStateRef.current = wake.state; });
  // The live words of a wake turn and of desk dictation, drawn in the chat on
  // screen (docs/plans/2026-10-29-live-preview-everywhere.md).
  useWakeComposerPreview(wake, routing, currentViewWorkspaceId, MAIN_CHAT_WORKSPACE_ID);
  const previewDisplayedComposer = chatView.previewDisplayedComposer;
  const previewDeskInComposer = useCallback(
    (preview: LivePreview | null) => previewDisplayedComposer('desk', preview),
    [previewDisplayedComposer],
  );
  // WHERE it is listening, for the pill's label and title. Same lease the agent
  // obeys, so the header cannot name a device the agent is not on.
  const lease = useWakeLease();
  // The push half of that lease: the device that LOSES it is not the device that
  // clicked, so it has to be told. ONE subscriber for the whole app -- it lands
  // in the ['voice'] query cache every voice consumer already reads -- riding the
  // app's single multiplexed SSE connection.
  useVoiceConfigStream();
  // Desk dictation's key-down happens in another app while the reply plays
  // here: the pushed `recording` status stops every speaking surface. ONE
  // subscriber for the whole app, on the same connection.
  useDeskDictationStream(previewDeskInComposer, currentViewWorkspaceId);
  // Desk dictation with a composer output (docs/plans/2026-10-21-headset-button.md):
  // this tab claims the transcript and puts it in the chat ON SCREEN. The arrow
  // around openChatPanel is load-bearing: called with an argument it REPLACES
  // the composer text.
  useDeskDeliveryStream({
    seedComposer: seedDisplayedComposer,
    sendToChat: chat.sendPrompt,
    openPanel: () => openChatPanel(),
  });
  // The browser headset button (Media Session), active only on a device whose
  // capture-registry `headset.enabled` is on.
  useHeadsetButton();
  // A tab outlives a server restart and a rebuild on the code it loaded; say so.
  const staleBuild = useStaleBuild();

  // CAPTURES: the Rec key beside Phoenix in the header's transport housing
  // (HeaderTransport) starts or stops a recording on this device. Until
  // 2026-10-19 it was a hidden long press on the Phoenix chip.
  //
  // The recorder shares nothing with the wake agent -- its own getUserMedia, its
  // own MediaRecorder, opus over HTTP -- so a capture cannot disturb Phoenix or
  // the composer microphone. Mounted here, beside the wake agent, for the same
  // reason: Layout outlives navigation, so a recording survives changing pages.
  const voice = useVoiceConfig();
  const captureDevice = useCaptureDevice();
  const recorder = useCaptureRecorder();

  // The device picker, as a promise the recorder can await. Identity is
  // DECLARED, never inferred (see useCaptureDevice) -- and a picker rather than
  // a text prompt because picking an EXISTING name is the primary action: it is
  // what binds a second origin on the same machine to the same device id.
  const [devicePrompt, setDevicePrompt] =
    useState<{ suggested: string; settle: (name: string | null) => void } | null>(null);
  const askDeviceName = useCallback((suggested: string) => new Promise<string | null>((resolve) => {
    setDevicePrompt({
      suggested,
      settle: (name) => { setDevicePrompt(null); resolve(name); },
    });
  }), []);

  // The ONE start path of this recorder: the Rec key AND a chat
  // capability card's "Start recording" (the `exsecai:start-recording` window
  // event, answered with the new capture id) both go through it.
  const { toggleCapture } = useCaptureControl({
    recorder,
    captureDevice,
    askDeviceName,
    sources: voice.capture?.sources ?? 'mic',
    showToast,
  });
  // A chat card's "Open live assist": navigates to the page with the agent and card.
  useOpenLiveAssistRequests();

  /**
   * A name for this browser, chosen WITHOUT a prompt where that is safe.
   *
   * `registerDevice` matches names case-insensitively and returns the EXISTING
   * device. That is the whole mechanism that lets one machine reached on four
   * origins converge on one id -- and it is equally the mechanism that would
   * merge two different PCs into one. Two machines sharing an id BOTH match the
   * lease, and on 2026-08-18 two armed devices opened a turn 62 ms apart, both
   * fed real audio, and neither produced a character.
   *
   * So the suggestion is accepted silently only when nothing in the registry
   * holds it. A name already taken is genuinely ambiguous -- this machine on a
   * second origin, or a different machine of the same make -- and only the user
   * can say which, so that case still asks.
   */
  const autoDeviceName = useCallback(async (suggested: string): Promise<string | null> => {
    try {
      const known = await listCaptureDevices();
      if (!known.some((d) => d.name.toLowerCase() === suggested.toLowerCase())) {
        return suggested;
      }
    } catch {
      // Registry unreachable. Asking is the safe side of not knowing.
    }
    return askDeviceName(suggested);
  }, [askDeviceName]);

  /**
   * ARMING PHOENIX MUST NOT OPEN A RECORDING, and until 2026-08-20 it could not
   * avoid one. The lease names a DECLARED device, the only way to declare one
   * was this button's LONG press, and that long press also starts a capture --
   * so a fresh browser that asked to listen for the wake word was told to
   * long-press, and got a name prompt and a live recording of the room.
   *
   * Declaring is a precondition of the LEASE, not of recording. This does that
   * and nothing else; `toggleCapture` still owns the microphone.
   */
  const enablePhoenix = useCallback(async () => {
    if (wake.enabled) {
      wake.setEnabled(false);
      return;
    }
    const wasNamed = captureDevice.device !== null;
    const device = await captureDevice.ensure(autoDeviceName);
    if (!device) return;          // the user abandoned the name prompt
    // The first press may NAME this browser without asking (autoDeviceName);
    // say so, or the press looks like it did nothing (SHELL-15).
    if (!wasNamed) {
      showToast('info', `This browser is now "${device.deviceName}" for Phoenix and recordings. Rename it on Captures.`);
    }
    wake.setEnabled(true);
  }, [wake, captureDevice, autoDeviceName, showToast]);

  // "Speak replies on this device" in an undeclared browser (useDeviceSpeech)
  // names it through THE declare flow -- this picker -- before saving. Asked,
  // never auto-named: the owner is choosing which device talks. The listener
  // reads `ensure` through a ref so it is attached once.
  const ensureDeviceRef = useRef(captureDevice.ensure);
  useEffect(() => { ensureDeviceRef.current = captureDevice.ensure; });
  useEffect(() => {
    const onRequest = (e: Event) => {
      const detail = (e as CustomEvent<DeclareDeviceDetail>).detail;
      detail.handled = true;
      detail.answer = ensureDeviceRef.current(askDeviceName).then((d) => d?.deviceId ?? null);
    };
    window.addEventListener(DECLARE_DEVICE_EVENT, onRequest);
    return () => window.removeEventListener(DECLARE_DEVICE_EVENT, onRequest);
  }, [askDeviceName]);

  // It is hearing the USER only while capturing: 'armed' is local wake-word
  // listening (nothing leaves the machine) and 'speaking' is the app talking.
  const wakeListening = wake.state === 'capturing';

  /* WHERE it is listening is said, not just whether. The switch is a lease
     naming ONE device: a key that only said OFF while the phone held the
     microphone read as "Phoenix is broken", and before 2026-08-08 a tap here
     opened the microphone on every other browser with nothing on screen saying
     so. A press claims the lease, which is also how it is taken back. Since the
     keys went icon-first (2026-10-19) the lamp carries it -- a hollow ring for
     "another device holds it" -- and the tooltip names the device. */
  /* A MICROPHONE THAT STOPPED DELIVERING IS NOT "ON". 2026-10-07 21:04:49Z the
     AudioContext suspended while armed and this pill said ON for 11.5 minutes
     of a session that could hear nothing. While the session rebuilds the mic
     (useVoiceSession, design 2026-10-08 3.6) the lamp pulses amber; the agent is
     still on and still holds the lease, so the key stays down. */
  const micPaused = wake.enabled && wake.micState === 'stalled';
  const phoenixLamp: PhoenixLamp = micPaused
    ? 'stalled'
    : !wake.enabled
    ? (lease.listener !== null ? 'elsewhere' : 'off')
    : wake.state === 'capturing'
    ? 'capturing'
    : wake.state === 'speaking' || wake.state === 'stopping'
    ? 'speaking'
    : 'armed';
  const phoenixTitle = micPaused
    ? `${MIC_STALLED_NOTICE} ${lease.description} - the microphone stopped sending audio and is being reopened - click to stop listening`
    : wake.enabled
    ? `${lease.description} (${wake.state}) - click to stop listening`
    : `${lease.description} - click to listen on THIS device instead`;
  const { isCollapsed, toggleSidebar } = useSidebarState();
  const location = useLocation();
  // Compact = phones + tablets/iPad (<=1023px): no sidebar, the tab bar and /more.
  const isMobile = useIsCompact();
  const chatPanelOpen = useChatPanelOpen();

  // Command palette: Ctrl+K, the sidebar's Search row, and /more's search
  // fall-through, which hands over the text typed there (SHELL-09).
  const palette = useCommandPalette();
  useHotkey('k', palette.toggle, { ctrlOrMeta: true });
  const openPalette = palette.open;
  useEffect(() => {
    const onOpen = (e: Event) => openPalette((e as CustomEvent<{ query?: string } | null>).detail?.query);
    window.addEventListener(OPEN_PALETTE_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_PALETTE_EVENT, onOpen);
  }, [openPalette]);
  // Ctrl+J toggles the chat panel everywhere but the IDE (CHAT-09, decision D3).
  useChatPanelHotkey(location.pathname);

  // Quick favorites menu
  const quickBtnRef = useRef<HTMLButtonElement>(null);
  const [quickOpen, setQuickOpen] = useState(false);
  const { data: favorites } = useFavorites();
  const launchFavorite = useLaunchFavorite();
  const toggleQuick = () => setQuickOpen(prev => !prev);
  const closeQuick = useCallback(() => setQuickOpen(false), []);
  // Keys 1-9 then 0 fire the first ten favorites in global order. Same guard as
  // useHotkey: never while typing, and never while any dialog is open -- the
  // Quick menu is one, and inside it the keys fire the open TAB's slots instead.
  const launchSlotRef = useRef<(index: number) => void>(() => {});
  useEffect(() => {
    launchSlotRef.current = (index: number) => {
      const fav = (favorites || [])[index];
      if (fav) launchFavorite(fav);
    };
  });
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      const slot = slotForKey(e.key);
      if (slot < 0) return;
      if (isEditableElement() || document.querySelector('[role="dialog"]')) return;
      e.preventDefault();
      launchSlotRef.current(slot);
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Cheat sheet
  const [cheatSheetOpen, setCheatSheetOpen] = useState(false);
  useHotkey('?', () => setCheatSheetOpen(prev => !prev), { shift: true });

  // Closing any of the three overlays gives focus back to what opened it (SHELL-05).
  useReturnFocus(quickOpen);
  useReturnFocus(palette.isOpen);
  useReturnFocus(cheatSheetOpen);

  /*
   * The header measures ITSELF (a ResizeObserver, not a media query): its
   * width is viewport MINUS sidebar, which no media query knows. It spans the
   * docked chat panel too (`.app-header` in index.css hands back the page
   * column's panel margin, 2026-10-29); before that it was viewport minus
   * sidebar minus panel, 480px at a 1440 window. Below HEADER_ISLAND_MIN the
   * status island shows as its compact key and the page title gives way.
   */
  const headerRef = useRef<HTMLElement>(null);
  const [headerWide, setHeaderWide] = useState(true);
  useEffect(() => {
    const el = headerRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      setHeaderWide(entry.contentRect.width >= HEADER_ISLAND_MIN);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // The route's nav name, or the title the page published (usePageTitle); also
  // the document title (SHELL-08, CROSS-11).
  const pageTitle = useShellTitle(location.pathname);
  // A phone shows the wordmark on its tab pages and the page's title everywhere
  // else, so a More destination says where you are (SHELL-08).
  const phoneTitle = isMobile && !onPhonePageTab(location.pathname) ? pageTitle : '';
  const todayCrumb = location.pathname === '/'
    ? new Date().toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })
    : '';

  /**
   * The FULL-BLEED routes, the IDE and /files: each draws its own chrome edge to
   * edge and must fill the space under the header exactly. Giving them the
   * padded content column meant guessing what to subtract -- `calc(100dvh-6rem)`
   * reserved 96px for a header and padding that actually cost 72 on the IDE,
   * and forgot the 56px tab bar on /files, which ran 44-48px past the window
   * below lg (CODE-07). Without the padding the page is `flex-1` and does no
   * viewport arithmetic. The mobile tab-bar clearance stays.
   */
  const fullBleed = isFullBleedRoute(location.pathname);

  /* Phoenix and Rec share one housing and NO gesture (HeaderTransport). It is
     rendered in BOTH header widths and never folds into any menu (design
     section 10, owner ruling; the calm redesign keeps it). */
  const transport = (
    <HeaderTransport
      phoenixOn={wake.enabled}
      phoenixLamp={phoenixLamp}
      phoenixTitle={phoenixTitle}
      onPhoenix={() => { void enablePhoenix(); }}
      recording={recorder.recording}
      onRecord={toggleCapture}
      voiceTarget={(
        <VoiceTargetChip
          mode={routing.mode}
          listening={wake.enabled}
          workspaceId={currentViewWorkspaceId}
          chatId={displayedAgentChat?.chatId ?? null}
          mainChatTitle={chat.chatTitle}
          compact={isMobile || !headerWide}
        />
      )}
    />
  );

  /* QUICK FAVORITES IS ALWAYS ONE TAP (owner, 2026-10-19): a star in the header
     at every width, never folded into a menu. The square `before:-inset-px`
     layer is its hit area: WebKit hit-tests the ROUNDED shape. */
  const quickButton = (
    <button
      ref={quickBtnRef}
      onClick={toggleQuick}
      aria-expanded={quickOpen}
      aria-haspopup="dialog"
      title="Quick favorites"
      aria-label="Quick favorites"
      className="relative before:absolute before:content-[''] before:-inset-px shrink-0 inline-flex items-center justify-center w-11 h-11 lg:w-8 lg:h-8 rounded-lg text-fg-2 hover:text-fg hover:bg-surface-2 transition-press active:scale-95"
    >
      <Star className="w-5 h-5 lg:w-4 lg:h-4" />
    </button>
  );

  /* The capture and wake signals that live beside the deck: the REC level, the
     resume key for a lane reaped while it held the microphone (only the device
     holding the stream can resume it), and the live "I hear you" indicator. */
  const liveSignals = (
    <>
      <CaptureRecIndicator level={recorder.level} />
      {recorder.interruptedLanes.length > 0 && (
        <button
          onClick={() => { void recorder.resume(); }}
          title={`Recording stopped on this device (${recorder.interruptedLanes.join(', ')}). ` +
            'Click to continue on a new track -- the gap stays visible in the recording.'}
          aria-label="Resume the interrupted recording on this device"
          className="flex items-center gap-1.5 px-2 py-1 min-h-[44px] lg:min-h-0 rounded-md text-xs font-medium border border-warn/40 bg-warn/10 text-warn shrink-0 active:scale-[0.97] transition-transform duration-100"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">Resume</span>
        </button>
      )}
      <PhoenixListeningIndicator active={wakeListening} interim={wake.interim} />
    </>
  );

  return (
    /*
     * `h-screen` ONLY on the full-bleed route, and it is half of a two-part fix
     * -- neither half works alone (measured 2026-08-08: /ide with a 400-paragraph
     * file open made a 12,583px document). `min-h-screen` is a FLOOR, so no
     * percentage height below it ever resolves; the other half is `min-h-0` on
     * the content column below. Every other route scrolls the DOCUMENT by design.
     *
     * No dot grid behind the app any more (calm redesign): it is kept for
     * canvases and empty states only.
     */
    <div className={`flex min-h-screen bg-bg ${fullBleed ? 'h-screen' : ''}`}>
      {/* The first Tab stop on every page (CROSS-10): 28 stops of sidebar and
          header used to stand between a keyboard and the page. */}
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-max focus:px-3 focus:py-2 focus:rounded-md focus:bg-surface focus:text-fg focus:border focus:border-line-strong"
      >
        Skip to content
      </a>
      {!isMobile && (
        <Sidebar collapsed={isCollapsed} onToggleCollapsed={toggleSidebar} onOpenPalette={() => palette.open()} />
      )}

      {/* Main Content */}
      <main className="flex-1 main-content flex flex-col min-h-screen min-w-0 bg-surface">
        {/*
          THE HEADER (calm redesign, 2026-10-27).
          Desktop: [page title  crumb] ............ [star] [status island] [Phoenix|Rec] [signals] [chat panel]
          Phone:   [ExSecAI] ............ [star] [Phoenix|Rec] [signals] [status key]
          The six chips (Fast, Location, Auto, the HUD ticker, theme, Run Now) and
          the collapsed header's More menu are ONE status island now; Phoenix and
          Rec stay in the header at every width; there is no hamburger (the phone
          navigates by its tab bar and /more). Desktop also has the chat pill
          bottom right (D10, ChatPill); the header's chat button stays beside it.
          Every phone control is a 44x44 hit area, and the top safe-area inset is
          padded so a standalone page never puts controls under the Dynamic Island.
        */}
        <header
          ref={headerRef}
          className={`app-header h-[calc(3.25rem+env(safe-area-inset-top))] pt-[env(safe-area-inset-top)] sticky top-0 bg-surface border-b border-line flex items-center gap-2 px-2 lg:px-4 z-header`}
        >
          {isMobile && phoneTitle ? (
            <span title={phoneTitle} className="min-w-0 pl-2 pr-1 text-lead font-semibold text-fg truncate">{phoneTitle}</span>
          ) : isMobile ? (
            <Link to="/" className="shrink-0 pl-2 pr-1 min-h-[44px] inline-flex items-center font-bold text-lead tracking-tight text-fg" aria-label="ExSecAI home">
              ExSec<span className="text-accent">AI</span>
            </Link>
          ) : (
            <div className="flex items-baseline gap-2 min-w-0">
              <span title={pageTitle} className="text-body font-semibold text-fg truncate min-w-0">{pageTitle}</span>
              {todayCrumb && <span className="text-body text-fg-muted shrink-0">{todayCrumb}</span>}
            </div>
          )}
          <div className="flex-1 min-w-0" />
          <div className="flex items-center gap-1 lg:gap-2 shrink-0">
            {quickButton}
            {!isMobile && headerWide && <StatusIsland />}
            {transport}
            {liveSignals}
            {(isMobile || !headerWide) && <StatusIsland compact />}
            <LiveChiefButton />
            {!isMobile && (
              <button
                type="button"
                onClick={toggleChatPanel}
                aria-pressed={chatPanelOpen}
                title={chatPanelOpen ? 'Close the chat panel (Ctrl+J)' : 'Open the chat panel (Ctrl+J)'}
                aria-label={chatPanelOpen ? 'Close the chat panel' : 'Open the chat panel'}
                className={`shrink-0 inline-flex items-center justify-center w-8 h-8 coarse:w-11 coarse:h-11 rounded-lg transition-press active:scale-95 ${chatPanelOpen ? 'bg-surface-2 text-fg' : 'text-fg-2 hover:text-fg hover:bg-surface-2'}`}
              >
                <PanelRight className="w-4 h-4" />
              </button>
            )}
          </div>
        </header>

        {/*
          ERRORS GET A ROW, NOT A SLIVER. A full-width row costs the header
          nothing, shows the whole message, and can be dismissed. Dismissal is
          keyed on the TEXT, so a different failure re-opens the banner instead of
          being swallowed by an earlier dismissal.
        */}
        {/* Not dismissable: until it reloads, this tab speaks an older protocol
            and the server may refuse what it sends (2026-10-15: "Prompt names
            no chat"). A reload, not an automatic one, because that would cut a
            live voice turn or a half-typed message. */}
        {staleBuild && (
          <div
            role="alert"
            className="flex items-center gap-2 px-3 sm:px-4 md:px-6 py-2 border-b border-warn/30 bg-warn/10 text-warn"
          >
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span className="flex-1 min-w-0 text-body leading-snug">
              The dashboard was updated and this page is out of date. Messages sent from it may be refused.
            </span>
            <button
              onClick={() => window.location.reload()}
              className="shrink-0 min-h-[44px] lg:min-h-0 inline-flex items-center gap-1.5 px-3 py-1 rounded border border-warn/40 hover:bg-warn/15 transition-press active:scale-95"
            >
              <RefreshCw className="w-4 h-4" />
              Reload
            </button>
          </div>
        )}
        {wake.error && dismissedWakeError !== wake.error && (
          <div
            role="alert"
            className="flex items-start gap-2 px-3 sm:px-4 md:px-6 py-2 border-b border-err/30 bg-err/10 text-err"
          >
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <span className="flex-1 min-w-0 text-body leading-snug">{wake.error}</span>
            <button
              onClick={() => setDismissedWakeError(wake.error)}
              aria-label="Dismiss this message"
              title="Dismiss"
              className="shrink-0 min-w-[44px] min-h-[44px] lg:min-w-0 lg:min-h-0 lg:p-1 inline-flex items-center justify-center rounded text-err hover:bg-err/15 transition-press active:scale-95"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* min-h-0 is the second half of the full-bleed height fix above.
            Below lg the last row must clear the tab bar (56px + the home
            indicator) -- a phone has no floating chat button, so the old
            9.5rem clearance (Rule A2) shrinks to the bar plus a little air. A
            full-bleed page clears EXACTLY the bar (the one height token): the
            old pb-20 left a 24px strip of page colour under the IDE.
            From lg the page keeps an 88px lane (pb-22) under its last row, so
            the desktop chat pill (bottom 20px, 40-44px tall) never covers it
            once scrolled to the end. Full-bleed routes get no pill. */}
        <div
          id="main-content"
          tabIndex={-1}
          className={`flex-1 min-w-0 overflow-x-clip lg:pb-0 focus:outline-none ${fullBleed ? 'pb-[calc(var(--tabbar-height)+env(safe-area-inset-bottom))] flex flex-col min-h-0' : 'px-4 pt-4 sm:px-5 md:px-8 md:pt-6 pb-[calc(5.5rem+env(safe-area-inset-bottom))] lg:pb-22'}`}
        >
          <Outlet />
        </div>
        {isMobile && <BottomNav />}
      </main>
      <ChatPanel />
      <ChatPill />
      {/* Renders nothing. Each entry is one workspace-agent WebSocket the host
          decided to hold open -- the agent being displayed, plus any still
          finishing a turn. Mounted here rather than inside the wake agent so
          that hook stays drivable in a test with no transport. */}
      {roster.sockets}
      <CommandPalette
        isOpen={palette.isOpen}
        onClose={palette.close}
        recentItems={palette.recentItems}
        onAddRecent={palette.addRecent}
        initialQuery={palette.initialQuery}
        transport={{
          phoenixOn: wake.enabled,
          onPhoenix: () => { void enablePhoenix(); },
          recording: recorder.recording,
          onRecord: () => { void toggleCapture(); },
        }}
        onOpenCheatSheet={() => setCheatSheetOpen(true)}
      />
      <KeyboardCheatSheet isOpen={cheatSheetOpen} onClose={() => setCheatSheetOpen(false)} />
      {quickOpen && <QuickMenu onClose={closeQuick} anchorRef={quickBtnRef} />}
      {devicePrompt && (
        <CaptureDevicePicker
          suggested={devicePrompt.suggested}
          onChoose={devicePrompt.settle}
          onCancel={() => devicePrompt.settle(null)}
        />
      )}
    </div>
  );
}

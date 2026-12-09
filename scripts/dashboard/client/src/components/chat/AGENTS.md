# components/chat -- chat surfaces, composer, history

## Purpose

- The chat surfaces (main panel, workspace lane, lesson dock, chat-window agent view)
  and the single shell they share, the composer, the history panel (AgentLane's), the
  page-context attachment path into chat, and the chat panel's three panes: the
  Projects > Chats navigator, the open-chat tabs, and the Files / Changes / Agents /
  Subagents explorer.

## Ownership

- `components/chat/**`, plus `lib/chat-surface-model.ts` and `lib/pageContext.ts`
  which decide what each surface draws and what context it can attach.
- The microphone and TTS these surfaces expose are owned by `src/hooks/AGENTS.md`.
- Surfaces: `ChatPanel` (main, mounted in `Layout`), `AgentLane` (workspace Agent tab),
  `AgentDock` (lesson panel), `AgentChatView` (agent tab in the panel).
- Shell: `shell/ChatSurfaceHeader.tsx` (the ONE header), `hooks/useChatTts.ts`,
  `hooks/useChatScroll.ts`, `hooks/useChatComposer.ts`; `ChatMessageList`, `ChatInputBar`,
  `AgentActivity.tsx`, `capabilities/`, `generative-ui/UiBlocks.tsx`.
- Panes: `nav/` (navigator, `nav-model.ts`, `nav-adapter.ts`, `NavMenus.tsx`),
  `chat-tabs.ts` (pure tab reducer) + `ChatTabs.tsx`, `ChatSidePane.tsx`,
  `chat-pane-layout.ts`, `ChatMobileSheet.tsx`, `OpenChatsList.tsx`, `ChatPill.tsx`.

## Local Contracts

- CHATPANEL IS NEVER UNMOUNTED: closed = `visibility: hidden` (PTY survives). DOM queries
  must filter for visible elements. A view switch hides the main surface, never unmounts.
- `lib/chat-surface-model.ts` decides what each surface DRAWS: a false capability is not
  rendered (never disabled or faked). `factory` false on the workspace agent is a decision.
- `useChatComposer` does NOT own the composer text, and must not (cycle with `useComposerDrop`).
- `__ttsSource` is the only thing separating two live TTS consumers; an untagged event is
  REFUSED. The tag is per SURFACE; AgentChatView uses `CHAT_WINDOW_AGENT_TTS_SOURCE`.
- AgentDock has a microphone but no TTS, deliberately (single ref slots on the shared socket).
- A voice socket is passed WHOLE or not at all (`captureClaim`); omitting it still typechecks.
- AgentChatView opens its OWN `useWorkspaceAgentSocket`, never the mission page's provider.
  Caps `CHAT_WINDOW_AGENT_CAPS`; drift test in `lib/chat-surface-model.test.ts`.
- MOUNT ONLY THE ACTIVE TAB'S AGENT VIEW (plus a split's passive pane): at most TWO.
- Agent activity renders through `AgentActivity.tsx` ONLY. `ChatMessageRow`'s memo
  comparator names `msg.activity` and `onFork`.
- Capability cards render OUTSIDE and ABOVE the collapsed activity; show_ui blocks after
  the cards, before `AgentActivity`. A card's STATE is always re-read
  (`GET /api/capabilities/cards/:id`); mutations invalidate. Nothing runs until Confirm.
- `JobCard` reads the hub topic `capability-job:<capability>/<jobId>` via `useSSESnapshot`,
  never its own EventSource.
- Client actions are window events defined once in `lib/capability-client-actions.ts`,
  handled in `components/Layout.tsx`: `exsecai:start-recording`, `exsecai:open-live-assist`.
  An unhandled request FAILS at once; keyed on capability id (`CLIENT_ACTIONS`).
- `ChatContentView` renders the task page's `SubagentPanel` (raw `subagentTrace`), never a copy.
- Empty chat: `ChatMessageList` owns no suggestion content (`emptySuggestions` slot); both
  chat views pass ONE `EmptyChatSuggestions`. `{{variable}}` prompts excluded; a tap fills,
  never sends. Verse reads server setting `chat_verses`; renders NOTHING on load/off/error.
- Queued messages draw AFTER the running turn (`lib/prompt-queue.ts#splitQueued`).
- Composer seeding: `hooks/useComposerSeed.ts`; `ChatViewContext.seedDisplayedComposer`
  reads the displayed key AT CALL TIME and HOLDS a seed until that composer registers.
  `useSpokenComposerInsert` splices at the caret if focused, else appends; never replaces.
- Rewind is in place (refills composer); Branch is the only copy. Undo strip is ONE
  component, `RewindUndoBanner` + `hooks/useRewindUndo`; Undo sends `undo_rewind`.
- A rewind refill NEVER overwrites a non-empty draft, nor opens/focuses while `document.hidden`.
- Routed prompt run: `lib/prompt-run-target.ts#planPromptRun`; agent sends wait for the
  socket's first `agent_history` (`historyLoaded`); new General via `newSessionThenSend`.
- A notice about a chat is shown IN the chat (`lib/chat-notice#showChatNotice`,
  `hooks/useSurfaceNotice`), never a toast; a path that opens no chat stays a toast.
- Chat handles: `lib/chat-links#splitChatHandles` is the ONE recogniser (`general`,
  `workspace`; never inside code); drawn as `chat/ChatLink` (an `<a>`).
- View movement goes through `lib/chatViewModel.ts`, the one cycling rule. The switcher is
  ABSENT in single mode. Routing modules never import the view model (source test).
- A view switch changes NOTHING but the view; `MAIN_CHAT_WORKSPACE_ID` is never an agent view.
- Tab and view move together; each sync effect fires on ONE trigger and reads the other
  through a ref. `lib/workspace-chat.ts#pickWorkspaceChat` picks a chat-less view's chat.
- Data: `nav/nav-adapter.ts#toNavProjects` is the ONE mapping of server rows (unknown
  backend THROWS); every pane, tab and Open chats row reads that `NavProject[]`.
- Tabs: `main` (one, never closable), `agent {workspaceId, chatId}`, `terminal {id,
  projectId}` (key `terminal:<project>/<id>`). One `ProjectTerminals` per project.
- Open tabs are ONE shared set server-side under settings key `chat_tabs`, never
  localStorage; `hooks/useChatTabsSync.ts` adopts, then writes, never before; prune only
  after the project list LOADED, never a tab with a `hint`. `MAX_SAVED_CHAT_TABS` (30)
  = server `MAX_CHAT_TABS` (`routes/system/settings.js#validateChatTabs`). No live sync.
- A terminal tab is saved only while the split names it; two terminals of ONE project
  never split (`ChatPanel#pairInstead`).
- Split view: full screen only; focused pane IS `activeKey`; rules in `chat-tabs.ts`
  (`settle`). A second General chat is a PINNED pane `general:<chatId>`, never a tab
  (`activate` THROWS on one). Each project's terminal surface renders ONCE via a portal
  host that is MOVED, never re-rendered. Panes render in SIDE order.
- "Open" has ONE definition, `chat-tabs#openNavKeys`.
- Search: `nav/nav-model.ts#matchChat` is the only chat search; never add a second.
  Message bodies via `GET /api/chat-search` through ONE hook `hooks/useChatMessageSearch.ts`.
- Ctrl+K reads the SAME `chatProjectsQuery` cache through `toNavProjects`; archived chats
  and terminals are never offered.
- Picks go through the panel's own row path (`lib/chat-open.ts`, `OPEN_CHAT_PANEL_EVENT`,
  `selectNavChat`); a key the list lacks is a chat notice, never a guess.
- GM: `nav-model#MANAGER_NAME` ("Chief") is the ONE display name; role id stays
  `general-manager`. `managerChatOf` and `GENERAL_MANAGER_AGENT` mirror
  `server/lib/general-manager.js`, pinned by `nav-model.drift.test.ts`. The GM group is
  built in ONE place, `toNavProjects`: an AGENT group (Agents tab) whose id is the pack slug
  `general-manager`; its chats stay General's. Chief outside the panel: `shell/ChiefButton`
  in the app header at every width, named "Open Chief".
- `RECENT_ACTIVE_WINDOW_MS` mirrors `scripts/core/chat-activity-window.js`
  (`nav/nav-model.drift.test.ts`).
- `EMPTY_CHAT_TITLE` ("New chat") is the one empty-chat name; server twin
  `chat-store.js#EMPTY_CHAT_TITLE`. The client keeps no copy of the default agent title.
- `voiceChatNumbers` uses core's `voice-chat-number.js#numberChats`, so badge and spoken
  number cannot differ.
- `chat_nav` and `chat_panes` persist SERVER-SIDE (never localStorage); validated by
  `FIELD_VALIDATORS` in `routes/system/settings.js`. Every `chat_nav` write carries every key.
- The panel is scope tabs (`nav/scope-model.ts#NAV_SCOPES`, mirrored by the server validator, drift
  test in `test/settings-validate-chat-nav.test.js`); tab and sliders state live in `chat_nav`.
  "Needs me" = `scope-model.ts#needsMe` (unread chats); the task count beside it is home-model's.
- Agent/room/workspace menus: `nav/ScopeMenus.tsx` only; Edit persona: `AgentPersonaDrawer.tsx`
  over `lib/agent-persona.ts` (rewrites only edited sections and keys; byte-identical round trip).
  An agent band's wake button (`ProjectGroup#wake`) shows no state until wake-state has loaded.
- Neither `useChatPanes` nor `useChatNavView` writes before adoption; adoption keys on
  the settings having LOADED. Pane open/closed is TRANSIENT on a phone.
- `--live-text` / band tokens: `lib/live-contrast.test.ts` holds all 32 themes to 4.5:1.
- Window controls are ONE component, `WindowControls.tsx`, never inside the
  `overflow-hidden` action group. The kebab renders at every width in its own `shrink-0` slot.
- A header control whose width scales with data needs a ceiling
  (`INLINE_SWITCHER_MAX_VIEWS`); put nothing wide in `headerExtras` on a collapsed surface.
- Compact (< 1024px) presents ONE layout, the full-width sheet; the saved mode is never rewritten.
- Page context: `buildPageContextBlock` has exactly ONE caller (`pageContext.test.ts`
  walks the tree; do not NAME the builder elsewhere). Values capped HERE; NO selector or
  DOM id; `includeState`, `accessibleNames`, `includeDisabled` are opt-in. Secrets
  defended three ways in `dehydrate.ts`; mutation-test any change.
- Escape: a nested dismissible calls `e.preventDefault()`; ChatPanel's one listener
  checks `e.defaultPrevented`. Never bind Escape inside `ChatMobileSheet`.
- An agent tab's unsent draft is owned by ChatPanel (`initialDraft` / `onDraftChange`).
- New General chat: `new_session {backend}`, never `set_backend`.
- The composer sizes by a CONTAINER query, never a viewport breakpoint.
- Composer live preview ghost is NEVER part of `input`.
- Touch: every chat control 44px on `pointer: coarse` via `chat/touch.ts` `TOUCH_HIT`.

## Work Guidance

- jsdom cannot see clipping or async seed timing; use the real-browser checks/walks.
- jsdom has no `scrollIntoView`: tests rendering `ChatTabs`/`ChatPanel` stub it.
- `lib/swipe`'s `className` (`touch-pan-y`) must be on the swiped element.
- Every flex item between `chat-panes` and a message list needs `min-w-0`.
- Overlay panes are OPAQUE; a `fixed` child inside the transformed panel is a trap.
- Keys (Alt+N, Alt+[/], Ctrl+J) never act while an `.xterm` / `.monaco-editor` has focus.

## Verification

- The client-wide harness in the parent `../../AGENTS.md` Verification section applies.
- Phone gate for this surface (repo root, read-only; non-GET /api is stubbed in
  chat mode): `MSYS_NO_PATHCONV=1 node test/manual/touch-target-gate.mjs --origin
  http://127.0.0.1:5173 --routes / --chat` (General), `--chat-tab 1` (an agent tab
  with a transcript), `--chat --chat-click Chats` / `--chat-tab 1 --chat-click Files`
  (the phone sheets).
  Run the build/lint/unit gates plus whichever real-Chrome smoke covers this surface.

## Child DOX Index

No child AGENTS.md.

## Detail

Full text: `docs/architecture/dox/scripts-dashboard-client-src-components-chat.md`. Covers:
- Empty state, streaming, queue, shell, activity, capability cards, client actions.
- Composer seeding, rewind/branch, chat moves, routed runs, notices, chat links.
- Agent view: switcher gates, kebab, speech switches. Page-context block and secrets.
- Panes: tabs, `chat_tabs` sync/prune, split and terminal panes, pinned General, Active
  group, GM, search, Ctrl+K, hotkeys, discard offer, window controls, density, findability.
- Phone sheets, Escape, drafts, titles; calm redesign; touch targets; phone gate results.

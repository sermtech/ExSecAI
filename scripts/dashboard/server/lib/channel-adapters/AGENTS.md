# channel-adapters -- Telegram, WhatsApp and the web-chat lane

## Purpose

- The channel adapter pattern (base contract, registry) and its implementations:
  Telegram, WhatsApp/Baileys pairing, and the shared router that drives the Pi lane
  for web chat and Telegram alike.
- Map: `channel-router.js` (`ChannelRouter`), `whatsapp-pairing.js`, `whatsapp-store.js` (archive),
  `whatsapp-send-guard.js`, `lib/whatsapp-voice.js`, `lib/whatsapp-media.js`, `channels/whatsapp.js`,
  `channels/telegram.js`, `lib/telegram-ask-service.js`, `telegram-ask-store.js`, `lib/turn-watchdog.js`.

## Ownership

- `channel-adapters/**`, plus `channel-router.js` and `whatsapp-pairing.js` in the
  parent directory, which these adapters are the only consumers of.

## Local Contracts

- `ChannelRouter` is the ONLY driver of the Pi lane for web chat + Telegram + WhatsApp; owns the
  inactivity/tool-timeout watchdogs and the empty-completion retry.
- It HEARS the Pi session only through the manager's `onPiEvent`, registered ONCE at construction
  (injectable as `piEvents`); it never subscribes to a session itself.
- On synthetic `session_ended` it clears run state; `_runPrompt` does not re-prompt a stopped run.
- Watchdog (`lib/turn-watchdog.js`): the TOOL clock runs from when the tool phase STARTED; not moved
  by `tool_execution_update`, `queue_update` or a second parallel tool. `queue_update` is not
  activity for the inactivity clock either.
- Adapters register via `registerChannel`; they never talk to the Pi session directly.
- The empty-completion retry DOES NOT fire on a transport error: `_lastRunError` (set in the
  `message_end` handler, cleared at the START of every run) tells "said nothing" from "died"; the
  error is still broadcast. The pi loop RETURNS on `stopReason: 'error'`, so the retry ladder never
  sees it.
- `whatsapp-pairing.js`: PURE state machine (`reducePairing`), panel copy (`describePairing`), the
  ONE JID parser (`jidDigits`/`phoneFromJid`). `channels/whatsapp.js` and
  `routes/realtime/channels.js` never reimplement a transition.
- The panel must never CLAIM the passkey gate: name it as something to check, never as measured.
  Rewording it in the client deletes the only enforcement.
- Baileys v7 removed `printQRInTerminal`; we render the QR (`qrcode`). Do not pass that option back.
- `makeWASocket` MUST get `version` from `fetchLatestBaileysVersion()`, with NO fallback to the
  bundled value (a stale version is refused with 405 before any QR).
- `setupWhatsApp` connects at boot ONLY when enabled, but always answers
  `startPairing()`/`getPairing()`/`cancelPairing()`. A pairing-only connection does NOT
  `registerChannel` or serve chat, but DOES feed the archive.
- `setupWhatsApp` returns the open `store`; callers never re-open the DB file.
- SELF-CHAT (`whatsapp.self_chat: true`, absent === off): only the owner's own chat is exempt from
  the `fromMe` drop, matched by `isOwnChat` against BOTH `sock.user.id` and `sock.user.lid`; it
  bypasses the DM allowlist. `fromMe` elsewhere is never answered. Handler routes only `'notify'`,
  never `'append'` (no loop).
- VOICE NOTES are transcribed, prefixed `VOICE_NOTE_PREFIX`, answered as text
  (`lib/whatsapp-voice.js#transcribeVoiceNote`: `capture-media.js` decode, 30 s windows, SHARED live
  `STTService`). Every non-transcript outcome is said IN THE CHAT.
- Baileys socket options (pinned by `test/whatsapp-config.test.js`; `baileys` injectable):
  `markOnlineOnConnect: false` (else the owner's phone loses push); `getMessage` reading from the
  store; `syncFullHistory: false` AND `shouldSyncHistoryMessage` refusing only `syncType === FULL`.
- `whatsapp-store.js` is the archive (Baileys keeps nothing), `node:sqlite`. DB path is defined ONCE
  as `whatsappStorePath` in `workspace-context.js` (`<DATA_ROOT>/MEMORY/whatsapp.db`).
- Archiving is separate from routing: two `messages.upsert` subscriptions, not one shared filter.
- `extractMessageText` lives in the store only (one definition site).
- `resolveRecipient`/`resolveChat` REFUSE TO GUESS: several matches -> `jid: null` + candidates.
- INBOUND MEDIA is one switch on the UNWRAPPED message (`whatsapp-store.js#unwrapMessage`; Python
  twin `WRAPPERS` in the `owner-whatsapp` skill's `wa.py` -- keep the lists equal).
  `channels/whatsapp.js#resolveMedia` handles audio, image (bytes ALWAYS passed), video, document;
  `albumMessage` parent ignored. `MAX_INBOUND_BYTES` (100 MB) checked against `fileLength` BEFORE
  download; all downloads via injectable `downloadMedia`; saved via `pdf-uploads.js#saveUpload` into
  `.dashboard-uploads/`, swept after one hour.
- OUTBOUND HAS ONE DOOR: `POST /api/channels/whatsapp/send` (tools also run in the supervisor, which
  has no socket). JSON `{recipient, text, confirm, allow_unknown}` or multipart (`files` = exactly
  one file; `confirm`/`allow_unknown` true only for string `'true'`; 100 MB via
  `makeUploadMiddleware`). Callers UPLOAD BYTES; the server never opens a caller-named path.
- Outbound content shape is decided ONLY by `lib/whatsapp-media.js#buildOutboundContent` from
  `file-types.js`; a caption wins, else `text` becomes the caption.
- Message actions (`delete`, `edit`, `react`, `delete-for-me`) sit behind the same guard; `/send`
  returns the sent `id`. Nothing reaches the socket without the guard. The `owner-whatsapp` skill
  has no other send path.
- Own chats (`getOwnJids`, live `sock.user` id + lid) are pre-confirmed and not strangers; kill
  switch and rate limit still apply.
- `WhatsAppAdapter` (notifications) takes `getSock`, never a socket; registered unconditionally;
  `isEnabled()` reads the live socket; `sendDocument` uses `buildOutboundContent`.
- `whatsapp-send-guard.js` owns the outbound guards, five rules:
  1. `whatsapp_tools.send_enabled` RE-READ ON EVERY CHECK.
  2. Recipient must be a KNOWN CONTACT, except a request with `allow_unknown` (`allowUnknown`), for
     that request only and only for a plain `<digits>@s.whatsapp.net` JID (keeps groups out).
  3. Ambiguity refuses with candidates.
  4. Rolling per-minute rate limit, charged ONLY by `record()` on messages actually sent.
  5. First message to a recipient per process is HELD (`confirmation_required`, 409) with the name.
- Audit `whatsappAuditPath` (`<DATA_ROOT>/MEMORY/whatsapp-sent.jsonl`) records every decision incl.
  refusals, `textLength` not text; file sends record `kind`, `fileName`, `bytes`. A socket throw is
  a failure, answered 502. `record(verdict, meta)` takes `meta.action` + `meta.messageId`.
- `whatsapp_tools.read_enabled` and `send_enabled` are independent, both default off; reading never
  implies sending. `validateSettings` refuses a non-boolean gate or out-of-range rate.
- PROACTIVE INTERJECTION (`channel-router.js`): `markNextTurnInterjection()` arms one turn;
  `clearInterjection()` releases it without a turn. It does NOT stream
  (`SUPPRESSED_WHILE_INTERJECTING`). Text is HELD at each `turn_end`, decided at `agent_end`. A
  decline broadcasts NOTHING (not even `agent_end`). An empty interjection is a decline, never
  retried. Delivered ones persist with `interjection: true`. Released also by `resetSubscription()`
  and the contamination branch.
- Constructor injectables `{ appendHistory, streamText }` are REQUIRED for a meaningful test.
- Chat NOOP sentinel is a DIFFERENT string: `LIVE_ASSIST_NOOP` on the chat lane resets that chat's
  session and broadcasts `session_contaminated`; the chat sentinel is `CHAT_SCREEN_NOOP`
  (`scripts/core/chat-screen-contract.js`, `isChatScreenNoop`). Neither token may prefix the other.
- TELEGRAM APPROVAL BUTTONS: the dashboard is the ONE receiver of taps. `channels/telegram.js` hands
  every `callback_query:data` to a LAZY `onCallbackQuery`; unhandled taps still get an empty
  `answerCallbackQuery`. `lib/telegram-ask-service.js` sends via `NotificationService.send`
  (`replyMarkup`, returns `{ messageId }`); `TelegramAdapter` has `editMessage` and `answerCallback`.
  1. ONE POLLER PER BOT: after a 409, restart polling at most 3 times, 10 s apart
     (`pollRetryDelayMs`). Others reach taps via `/api/channels/telegram/asks`, never by polling.
  2. CLAIM FIRST: `telegram-ask-store.js#claimAnswer` is synchronous and persists before returning.
  3. Only the owner answers (`callback_query.from.id` == ask chat id == `notifications.default_chat_id`).
  4. NO HTTP ROUTE ANSWERS AN ASK.
  5. A record is created only after the send succeeds; "no answer" = `status: 'expired'`,
     `answer: null`, NOT approved. `boot()` expires overdue asks and re-arms the rest.
  Store `telegramAsksPath` (`<DATA_ROOT>/CAPABILITIES/telegram-asks.json`); corrupt file throws;
  terminal records pruned after 30 days.

## Work Guidance

- With no `DASHBOARD_PASS` the dashboard has no login (and any same-box process can take the local token): never add a route that takes a file path or answers an ask.
- A gated account and an unanswered phone emit the identical pairing trace.
- Reasoning maps to `thinking_*`, which does not set `_sawOutputThisRun`.
- The initial WhatsApp history sync arrives once per link; a link made without the filter must be
  relinked.

## Verification

- The dashboard-server harness in the parent `../AGENTS.md` Verification section applies.
- Tests: `test/pi-session-events.test.js`, `test/turn-watchdog.test.js`,
  `test/channel-router-upstream-error.test.js`, `test/whatsapp-pairing.test.js`,
  `test/whatsapp-self-chat.test.js`, `test/whatsapp-config.test.js`, `test/whatsapp-store.test.js`,
  `test/whatsapp-adapter.test.js`, `test/whatsapp-send-guard.test.js`,
  `test/whatsapp-send-route.test.js`, `test/whatsapp-message-actions.test.js`,
  `test/telegram-ask-store.test.js`, `test/telegram-ask-service.test.js`,
  `test/telegram-callback-wiring.test.js`.
- Probe: `test/manual/whatsapp-pairing-probe.mjs` (throwaway data root, real WhatsApp servers).

## Child DOX Index

No child AGENTS.md.

## Detail

`docs/architecture/dox/scripts-dashboard-server-lib-channel-adapters.md` (BINDING) covers:
- router subscription history and watchdog re-arm bug
- empty-completion retry vs transport error rationale
- pairing passkey gate, Baileys version 405 measurement
- self-chat LID matching, voice-note windowing, socket-option incidents
- archive design (sqlite choice, two subscriptions), inbound media wrappers
- outbound door rationale, own-chat exemption, adapter `getSock` fix
- send-guard rules with rationale; interjection rules and their past failures
- NOOP sentinel reasoning; Telegram approval-button rules and Grammy 409 behaviour

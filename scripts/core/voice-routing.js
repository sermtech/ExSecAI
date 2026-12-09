/**
 * Head-anchored agent addressing -- the mirror image of endword.js.
 *
 * In `routing.mode: 'multi'` a wake turn NAMES its agent in the first words
 * ("agent work do the thing ... send it"). endword decides WHEN a turn ends;
 * this decides WHERE it goes. The two compose and are deliberately separate
 * fields -- see docs/plans/2026-08-25-voice-agent-routing-design.md.
 *
 * The matching primitives (escaping, longest-first ordering, punctuation
 * tolerance between words, the unicode word class) are IMPORTED from endword.js
 * rather than copied. Two matchers that can disagree about one sentence is a
 * worse failure than two constants that can disagree about a number, because
 * no test anyone thought to write down would catch it.
 *
 * THE LEAD-IN IS THE LOAD-BEARING PART. A wake turn's transcript does not begin
 * where the user thinks it does: useAudioSession keeps a pre-recording ring
 * buffer (`preRecordingBufferMs`, default 500 ms) that IS wired to the wake
 * session, so the audio handed to the ASR usually opens with the tail of the
 * wake word -- "Jarvis, agent work ...". Whisper-family models add their own
 * leading tokens ("Okay,"). A strict ^ anchor would therefore cancel almost
 * every correctly addressed turn.
 *
 * The lead-in is an ALLOWLIST, not a character budget. A budget ("anything in
 * the first 24 characters") silently accepts a real sentence that happens to
 * contain a call phrase early -- "please tell the agent work is done" would
 * route, and route SILENTLY, which is the failure mode ranked worst in the
 * design review. Absorbing exactly the tokens we know leak in is decidable, and
 * anything else means the user did not address the turn at its head.
 */

import {
  WORD, normalizePhrases, phraseBody, stripEndPhrase, stripEndPhraseFromClosedTurn,
  heardEndPhrase,
} from './endword.js';
import {
  BUILTIN_WAKE_HEADS, DEFAULT_WAKE_WORDS, WAKE_GREETINGS, distinctiveTokens, leadInWordsOf,
} from './voice-wake-set.js';
import { parseChatNumber } from './voice-chat-number.js';

/**
 * The RESERVED workspace id meaning "the main chat" -- the shared chat panel,
 * not a rostered workspace agent.
 *
 * Multi mode fails fast on an unaddressed turn (`cancelled: 'no_address'`, an
 * owner decision), which left the main chat unreachable by voice: the owner's
 * log shows 61 turns cancelled that way with no phrase that could mean "the
 * chat". A roster entry may point its call phrase ("agent chat") at this id
 * instead of a workspace. Real workspace ids are server-minted `fw-*`, so this
 * can never collide with one.
 *
 * ONE definition site, re-exported to the client through lib/voiceRouting.ts.
 * The matcher treats it as any roster entry; every layer that keys on a
 * workspace id must know it is not one: delivery sends it down the chat socket
 * (wakeTurnDelivery), the socket host never opens a workspace socket for it
 * (useRosterChatHost), the view ring does not grow a second main entry
 * (chatViewModel), and PUT /api/voice skips the workspace-existence check.
 */
export const MAIN_CHAT_WORKSPACE_ID = 'main-chat';

/**
 * The RESERVED workspace id meaning "the General Manager" (2026-11-01, plan
 * docs/plans/2026-11-01-hey-chief-manager.md). Like MAIN_CHAT_WORKSPACE_ID it
 * names no workspace: a turn to it rides the chat socket, and the CLIENT opens
 * the active General Manager chat before that send (the "Ask manager" rule,
 * nav-model.ts#managerChatOf) -- so it is a General chat chosen by role, never by
 * whatever General chat was last on screen.
 */
export const MANAGER_WORKSPACE_ID = 'manager';

/**
 * A reserved target id: one that names no workspace, so no layer may look it up
 * in the workspace registry or open a workspace socket for it. The ONE predicate
 * every such check asks.
 * @param {unknown} id
 */
export function isReservedTarget(id) {
  return id === MAIN_CHAT_WORKSPACE_ID || id === MANAGER_WORKSPACE_ID;
}

/**
 * What a matched head phrase DOES. One flat table: every spoken phrase is one
 * row mapping to one action, and there is no prefix, no second slot and no
 * grammar. "agent anita" is a row, "switch to anita" is a row, "dictate" is a
 * row; the word "command" in "command dictate" is an ordinary word in a phrase,
 * not a mechanism.
 *
 * The distinguishing property is whether the action CONSUMES THE PAYLOAD AND
 * SENDS:
 *   route   -- the payload goes to the named workspace agent, or to the
 *              main-chat sentinel. Today's behavior, byte for byte.
 *   view    -- switch the displayed chat and SEND NOTHING. Needs a workspaceId.
 *   dictate -- capture the payload to the composer and the clipboard. Sends
 *              nothing and names no workspace, so it carries NO workspaceId.
 *
 * The TERMINAL five (2026-08-28) address a PTY, never an agent, so like
 * dictate they carry no workspaceId -- "which terminal" is the server-held
 * voice target, one definition site, not a config field. Per type the payload
 * means:
 *   terminal       -- TYPE the payload at the prompt (sanitised; cannot
 *                     execute). Empty = abandoned press, silence.
 *   terminalRun    -- type the payload and press Enter. Empty = BARE ENTER --
 *                     deliberate, so "terminal <cmd>" / eyeball / "run it" is
 *                     a free two-step for a command worth looking at first.
 *   terminalStop   -- Ctrl+C into the running command. Payload irrelevant.
 *   terminalRead   -- read the terminal's tail aloud. Payload irrelevant.
 *   terminalSelect -- point voice at the terminal NAMED BY THE PAYLOAD.
 *                     Empty = a switch with no name, the loud empty_payload.
 *   terminalShow   -- put the terminal WINDOW on screen (the view-action shape
 *                     for terminals). Empty = the NORMAL case, just show; a
 *                     payload names a terminal and retargets FIRST, so one
 *                     phrase can switch-and-look.
 * Design: docs/plans/2026-08-28-voice-terminal-control-design.md.
 *
 * ABSENCE MEANS 'route', decided explicitly: the live roster's entries carry no
 * `action` field and they are precisely the records that must keep working
 * unedited. See docs/plans/2026-08-26-voice-command-center.md.
 */
export const TERMINAL_ACTION_TYPES = Object.freeze([
  'terminal', 'terminalRun', 'terminalStop', 'terminalRead', 'terminalSelect',
  'terminalShow',
]);

/**
 * The universal STOP (2026-08-28, owner ask: '"hey Jarvis, stop" ... it
 * speaking, it should stop speaking. if running agent, it should stop agent
 * action, terminal, same thing'). One row, one seam: every speaking surface,
 * the running chat generation, the displayed workspace agent and the
 * voice-target terminal, all interrupted at once. Deliberately NOT in
 * TERMINAL_ACTION_TYPES -- it is app-wide -- and workspace-less like dictate.
 * Every constituent is idempotent (a second stop of a stopped thing is a
 * no-op), which is what qualifies it for the early fire beside terminalStop.
 */
export const ACTION_TYPES = Object.freeze(['route', 'view', 'dictate', ...TERMINAL_ACTION_TYPES, 'stopAll', 'bind']);

/**
 * Does a row of this action type NAME A WORKSPACE? The one rule the validator
 * and the resolver both ask, so they cannot disagree about which rows carry a
 * `workspaceId` and which must refuse one.
 */
export function actionNamesWorkspace(action) {
  return action === 'route' || action === 'view';
}

/**
 * What happens to a multi-mode turn that matched NO row.
 *
 *   'cancel'  -- fail fast: deliver nothing, say so loudly, keep the text for
 *                the composer. Guessing an agent for a coding instruction is
 *                worse than losing the turn.
 *   'current' -- deliver to whatever chat is displayed, and NAME it in the
 *                spoken cue so a misroute is audible within seconds.
 *
 * The cost of 'current' is stated rather than hidden: a MISHEARD phrase no
 * longer cancels. The whole instruction lands on whoever was selected, that
 * agent may have a working directory and write powers, and there is no undo --
 * the distinct spoken cue is DETECTION, not prevention.
 */
export const UNADDRESSED_MODES = Object.freeze(['current', 'cancel']);

/**
 * What an ABSENT `routing.unaddressed` means -- one definition, here, because
 * this module is the one that branches on it and `voice-config.js` (which fills
 * the default in) cannot be imported from the client.
 *
 * 'current' is the owner's decision (2026-08-26), and it CHANGES BEHAVIOR on
 * every existing multi-mode root including the live one: turns that used to
 * cancel now land on the displayed chat. The cost is named rather than hidden
 * -- see UNADDRESSED_MODES -- and `'cancel'` restores the old posture in one
 * field.
 */
export const DEFAULT_UNADDRESSED = 'current';

/**
 * How far dictated text is allowed to travel OFF THE PAGE, as an escalation.
 *
 *   'off'       -- nowhere. The payload reaches the composer and the browser's
 *                  own clipboard exactly as it does today, and the server
 *                  touches nothing outside itself.
 *   'clipboard' -- the server also puts the text on the WINDOWS system
 *                  clipboard, so it can be pasted into any application by hand.
 *   'paste'     -- the above, and the server then sends Ctrl+V to whatever
 *                  window has focus.
 *
 * The three are ordered least-to-most invasive, and the order is load-bearing
 * for anything rendering them: 'paste' types into a window this app did not
 * open and cannot see -- a terminal, a chat box, a code editor mid-edit -- so a
 * misheard turn becomes keystrokes in someone else's application with no undo.
 *
 * It lives HERE beside ACTION_TYPES rather than in `voice-config.js` for that
 * file's stated reason: it reaches `fs` through `file-ops.js`, so the client
 * cannot import it and a definition there would need a client mirror.
 */
export const SYSTEM_PASTE_MODES = Object.freeze(['off', 'clipboard', 'paste']);

/**
 * What an ABSENT `routing.systemPaste` means: 'off'.
 *
 * Unlike DEFAULT_UNADDRESSED above, this default is chosen for SAFETY rather
 * than for continuity with what the owner already had. Every stored root
 * predates the field, so absence is precisely the set of configurations that
 * must stay inert -- synthetic keystrokes into arbitrary windows is not a
 * capability that may arrive because someone upgraded. Turning it on is one
 * field, and the person who types it is the person who decided.
 */
export const DEFAULT_SYSTEM_PASTE = 'off';

/**
 * The delivery instruction for an UNADDRESSED turn, minted by this module.
 *
 * It is deliberately NOT a member of ACTION_TYPES: no table row may declare it,
 * because it is not a thing the user configures -- it is what core says when
 * nothing matched and the policy is 'current'.
 *
 * It exists because `action: null` ALREADY MEANS SINGLE MODE, and the delivery
 * layer cannot tell the two apart from a null: one must go to the shared chat
 * exactly as it always has, the other to whatever chat is displayed. Core is
 * the layer that knows the mode and the policy, so core says which. It carries
 * NO workspaceId, because core is view-free and only the delivery layer knows
 * where the fallback lands.
 */
const FALLBACK_ACTION = Object.freeze({ type: 'fallback', phrase: '' });

/**
 * The action a roster entry declares. Absence is 'route' -- see ACTION_TYPES.
 * An unrecognized value is NOT coerced: it reaches here only if validation was
 * bypassed, and answering 'route' for it would silently send a turn the user
 * meant as a look-only switch.
 */
function entryAction(entry) {
  const declared = entry && entry.action;
  if (declared === undefined || declared === null || declared === '') return 'route';
  return ACTION_TYPES.includes(declared) ? declared : null;
}

/**
 * THE PHRASES THE MATCHER ACTUALLY ACCEPTS -- the roster as configured, then
 * every row's ALIASES, then the DERIVED switch rows (2026-10-15). Every place
 * that matches a transcript against the roster reads THIS list, never
 * `routing.agents` directly, so the server's finalize, the client's live
 * address pill, the earcon and the early stop cannot disagree about a phrase.
 *
 *  - ALIASES: other spellings of a row's phrase ("agent vilma" for "agent
 *    wilma" -- the transcriber hears a V). Each is a copy of its row.
 *  - DERIVED: every ROUTE row addressed "agent X" (by its phrase or an alias)
 *    also answers "switch to agent X" and "switch to X" as a VIEW of the same
 *    workspace, so every agent can be shown the same way without a hand-typed
 *    row per agent.
 *  - DERIVED: "switch to terminal" answers as the first terminalShow row.
 *
 * A configured phrase or alias ALWAYS wins: a derived phrase is skipped when it
 * equals one, or when either is a word-prefix of the other (save-time
 * validation refuses that ambiguity between configured phrases; a derived one
 * must not reintroduce it). Two derived phrases CAN collide: "agent agent z"
 * and "agent z" are both legal configured phrases and both derive "switch to
 * agent z". A phrase derived by two different rows is dropped for both, so
 * neither silently wins on list order.
 *
 * Every row carries `sourceIndex`, the configured row it came from, so the
 * earcon motif (keyed on roster position) and the early stop resolve through
 * it.
 *
 * @param {ReadonlyArray<{phrase: string, aliases?: string[], workspaceId?: string, action?: string}>} agents
 * @returns {Array<{phrase: string, workspaceId?: string, action?: string, sourceIndex: number}>}
 */
export function effectiveRoutingAgents(agents) {
  const list = Array.isArray(agents) ? agents : [];
  const norm = (p) => (typeof p === 'string' ? p.trim().toLowerCase() : '');
  // Phrases first, then aliases, so the order is every row's own phrase before
  // any alias of any row.
  const phraseRows = [];
  const aliasRows = [];
  list.forEach((a, i) => {
    if (!a || !norm(a.phrase)) return;
    const { aliases, ...row } = a;
    phraseRows.push({ ...row, phrase: norm(a.phrase), sourceIndex: i });
    for (const alias of Array.isArray(aliases) ? aliases : []) {
      if (norm(alias)) aliasRows.push({ ...row, phrase: norm(alias), sourceIndex: i });
    }
  });
  const configured = [...phraseRows, ...aliasRows];
  const taken = configured.map((r) => r.phrase);
  const collides = (p) => taken.some((t) => t === p || t.startsWith(`${p} `) || p.startsWith(`${t} `));
  // "switch to terminal" mirrors the FIRST terminalShow row, so the phrase works
  // without a config migration. It joins `configured` BEFORE the agent rows are
  // derived, so a derived "switch to X" cannot take it, and it yields to any
  // configured row it collides with.
  const showRow = configured.find((r) => entryAction(r) === 'terminalShow');
  if (showRow && !collides('switch to terminal')) {
    configured.push({ phrase: 'switch to terminal', action: 'terminalShow', sourceIndex: showRow.sourceIndex });
    taken.push('switch to terminal');
  }
  const candidates = [];
  for (const r of configured) {
    if (entryAction(r) !== 'route' || !r.workspaceId) continue;
    const m = /^agent\s+(.+)$/u.exec(r.phrase);
    if (!m) continue;
    for (const phrase of [`switch to agent ${m[1]}`, `switch to ${m[1]}`]) {
      if (collides(phrase)) continue;
      candidates.push({ phrase, workspaceId: r.workspaceId, action: 'view', sourceIndex: r.sourceIndex });
    }
  }
  // Ambiguous when two DIFFERENT configured rows derive the same phrase; one
  // row deriving it twice (a phrase and its alias) is not ambiguous.
  const owners = new Map();
  for (const c of candidates) {
    if (!owners.has(c.phrase)) owners.set(c.phrase, new Set());
    owners.get(c.phrase).add(c.sourceIndex);
  }
  const derived = [];
  for (const c of candidates) {
    if (owners.get(c.phrase).size > 1 || derived.some((d) => d.phrase === c.phrase)) continue;
    derived.push(c);
  }
  return [...configured, ...derived];
}

/**
 * Tokens permitted to appear BEFORE the call phrase.
 *
 * Two sources, and nothing else: the wake word's own tail bleeding in from the
 * pre-roll, and the small set of discourse particles an ASR emits at the head
 * of an utterance. Adding a content word here would re-open the silent
 * misrouting this allowlist exists to close.
 */
export const HEAD_LEAD_IN_WORDS = Object.freeze([
  // The wake word's GREETING, which the pre-roll captures. The wake word's
  // NAME ("jarvis", "phoenix") is not here: it depends on which words are
  // loaded, so it arrives as `leadInWords` (voice-wake-set.js#leadInWordsOf).
  ...WAKE_GREETINGS,
  // ASR discourse junk.
  'okay', 'ok', 'so', 'um', 'uh', 'ah', 'er', 'well', 'now',
  'yeah', 'yes', 'right', 'alright', 'and', 'the',
]);

/**
 * The wake-name lead-in when a caller passes none: the DEFAULT word set's
 * (['jarvis']), derived rather than typed, so a caller that predates
 * configurable wake words reads transcripts exactly as it always did. A caller
 * holding a configured `wake.words` MUST pass `leadInWordsOf(effective)`, or a
 * word the owner turned off keeps being absorbed and a new one is not.
 */
const DEFAULT_LEAD_IN_WORDS = Object.freeze(leadInWordsOf({
  wake: { engine: 'openwakeword', phrases: [], words: DEFAULT_WAKE_WORDS },
}, BUILTIN_WAKE_HEADS));

/** The `leadInWords` option, validated: absent means the default set. */
function leadInWordsOpt(opts) {
  const words = opts && opts.leadInWords;
  if (words === undefined) return DEFAULT_LEAD_IN_WORDS;
  if (!Array.isArray(words) || words.some((w) => typeof w !== 'string' || !w.trim())) {
    throw new Error('leadInWords must be an array of non-empty strings');
  }
  return words;
}

/**
 * Hard ceiling on lead-in tokens, on top of the allowlist.
 *
 * The allowlist alone already refuses ordinary prose; this bounds the
 * pathological case where an utterance really does open with a run of
 * particles ("okay so well now, agent work ..."). Four covers "hey jarvis"
 * plus two particles.
 */
export const MAX_HEAD_LEAD_IN_TOKENS = 4;

/** Separators a transcriber may put between or after words. */
const SEP = '[\\s,;:.!?-]';

/**
 * The lead-in group: up to N allowlisted words, each followed by separators.
 * Anchored at the start of the string by the caller.
 */
function leadInPattern(leadInWords) {
  const words = [...HEAD_LEAD_IN_WORDS, ...leadInWords].map((w) => phraseBody(w.toLowerCase())).join('|');
  return `(?:${SEP}*(?:${words})(?!${WORD})){0,${MAX_HEAD_LEAD_IN_TOKENS}}${SEP}*`;
}

/**
 * The matcher for ONE phrase at the head of a transcript.
 *
 * The boundary guards are applied only when the phrase actually starts/ends
 * with a word character -- asserting a word boundary next to punctuation
 * asserts the opposite of what a reader expects and would silently never fire.
 * Same rule, same reason, as endword's tailPattern.
 */
function headPatternFor(phrase, leadInWords) {
  // "switch to X" also answers "switched to X": the multilingual transcriber
  // (voice.json language 'auto') hears "switch to agent church" that way
  // (measured 2026-11-29), and nobody addresses the app in the past tense.
  const body = phraseBody(phrase).replace(/^switch(?=\[)/u, 'switch(?:ed)?');
  const startsWord = new RegExp(`^${WORD}`, 'u').test(phrase);
  const endsWord = new RegExp(`${WORD}$`, 'u').test(phrase);
  const before = startsWord ? `(?<!${WORD})` : '';
  const after = endsWord ? `(?!${WORD})` : '';
  return new RegExp(`^${leadInPattern(leadInWords)}${before}(?:${body})${after}`, 'iu');
}

/**
 * Find the addressed phrase and where it ends.
 * @returns {{ phrase: string, endIndex: number } | null}
 */
function findHead(text, phrases, leadInWords) {
  const subject = typeof text === 'string' ? text.trim() : '';
  if (!subject) return null;
  // normalizePhrases orders LONGEST FIRST, so "agent work" is tried before
  // "agent" and the longer address wins -- the same guarantee endword gives.
  for (const phrase of normalizePhrases(phrases)) {
    const m = headPatternFor(phrase, leadInWords).exec(subject);
    if (m) return { phrase, endIndex: m[0].length };
  }
  return null;
}

/**
 * Which configured phrase addressed this transcript, if any?
 *
 * Returns the CONFIGURED spelling (trimmed, lowercased) rather than the matched
 * text, because the caller looks the roster up by it and the transcript's own
 * casing and punctuation are incidental.
 *
 * @param {string} text - the transcript (a live partial is fine)
 * @param {string[]} phrases - configured call phrases; empty matches NOTHING
 * @param {{leadInWords?: string[]}} [opts] - the loaded wake words' distinctive
 *   tokens (voice-wake-set.js#leadInWordsOf); absent = the default set, jarvis
 * @returns {string|null}
 */
export function matchHeadPhrase(text, phrases, opts) {
  const hit = findHead(text, phrases, leadInWordsOpt(opts));
  return hit ? hit.phrase : null;
}

/**
 * Take the lead-in and the call phrase off the front of the transcript.
 *
 * It addressed the app, not the agent. Leaving it in means the model reads
 * "agent work refactor the parser", which degrades the answer in the way that
 * reads as a wrong answer rather than an error -- the worst kind to diagnose.
 * A transcript that was ONLY an address strips to '', which the caller is
 * expected to decline to send.
 */
export function stripHeadPhrase(text, phrases, opts) {
  const subject = typeof text === 'string' ? text.trim() : '';
  const hit = findHead(subject, phrases, leadInWordsOpt(opts));
  if (!hit) return subject;
  return subject.slice(hit.endIndex).replace(new RegExp(`^${SEP}+`, 'u'), '').trim();
}

/**
 * Resolve a transcript to the table row it addressed.
 *
 * Returns null in single mode, when routing is absent, and when nothing
 * matched -- three different reasons for the same answer, deliberately, because
 * only the caller knows whether "nothing matched" should cancel the turn
 * (multi mode) or is simply not a question being asked (single mode).
 *
 * A `dictate` row carries NO `workspaceId` key at all rather than an undefined
 * one: it names no workspace, and a key that is present-but-undefined is the
 * shape a later `'workspaceId' in row` test reads as "there is one".
 *
 * @param {string} text
 * @param {{mode?: string, agents?: Array<{phrase: string, workspaceId?: string, action?: string}>}} [routing]
 * @param {{leadInWords?: string[]}} [opts] - see matchHeadPhrase
 * @returns {{ workspaceId?: string, phrase: string, action: string } | null}
 */
export function resolveAddress(text, routing, opts) {
  if (!routing || routing.mode !== 'multi') return null;
  const agents = effectiveRoutingAgents(routing.agents);
  if (agents.length === 0) return null;
  const phrase = matchHeadPhrase(text, agents.map((a) => a.phrase), opts);
  if (!phrase) return null;
  const entry = agents.find((a) => a.phrase === phrase);
  if (!entry) return null;
  const action = entryAction(entry);
  if (!action) return null;
  return actionNamesWorkspace(action)
    ? { workspaceId: entry.workspaceId, phrase, action }
    : { phrase, action };
}

/**
 * Is there anything to DO for this finished turn?
 *
 * ONE definition, because the answer is not "is there text". A `view` action's
 * whole effect is the switch, so "switch to anita send it" -- which strips to
 * nothing and is the ORDINARY way to use one -- still has work to do. Every
 * other action with an empty payload is an abandoned press and is silence.
 *
 * IT EXISTS BECAUSE THE RULE WAS WRITTEN TWICE AND ONE COPY WAS WRONG. The
 * capture hook has its own "anything to deliver" gate upstream of the delivery
 * fork's, and only the fork carried the view exception -- so a bare switch
 * phrase was dropped before it ever reached the branch that handles it: no
 * switch, no cue, no error. Every test for that exception called the fork
 * directly and passed. It is the same shape as the 2026-08-19 tail strip that
 * shipped at one of its two sites with every test green, and the same answer:
 * a site that ASKS this function cannot disagree with a site that also asks it.
 *
 * @param {{text: string, action: {type: string}|null, cancelled: string|null}} finalized
 * @returns {boolean}
 */
export function hasDeliverableTurn(finalized) {
  if (!finalized || finalized.cancelled) return false;
  if (finalized.text) return true;
  // "agent anita chat 50": the number IS the request (a switch, or a refusal).
  if (finalized.action?.chatNumber !== undefined) return true;
  return EMPTY_PAYLOAD_STILL_WORKS.includes(finalized.action?.type);
}

/**
 * Action types whose empty-payload turn still has work to do: a bare `view` is
 * "just move", a bare `terminalRun` is a bare Enter, and stop/read never
 * needed words at all. NOT `terminal` (nothing to type is an abandoned press)
 * and NOT `terminalSelect` (a switch with no name is the empty_payload no-op).
 */
const EMPTY_PAYLOAD_STILL_WORKS = Object.freeze([
  'view', 'terminalRun', 'terminalStop', 'terminalRead', 'terminalShow', 'stopAll',
]);

/**
 * THE ONE FINALIZE HELPER every delivery site calls.
 *
 * Both strips live here on purpose. The tail strip shipped at ONE of its two
 * delivery sites on 2026-08-19 -- the client hook had it, the Live Assist
 * server path did not -- and every client test stayed green, because they all
 * drove the path that worked. A third site cannot forget a strip it does not
 * perform: it asks this function for a finished transcript instead.
 *
 * Order matters. The tail strip runs FIRST, against the raw transcript, so the
 * end phrase is still where endword's end-anchored pattern expects it. The head
 * match then runs on what remains.
 *
 * THE TAIL STRIP HAS TWO FORMS, picked by `closedByEndPhrase`. The plain form
 * is END-ANCHORED and unchanged. The flagged form -- only the reducer can set
 * the flag, because only it knows the turn was CLOSED by an end phrase heard
 * in a partial -- additionally reconciles a DRIFTED final: the final is a
 * different decode that kept filling until the close reached the server, so
 * the phrase may no longer be at its tail (2026-08-27 case B delivered
 * "... Send it up just in shop"). The reconcile truncates at the last
 * occurrence, bounded to the final's tail region, and every outcome is
 * reported in `endStrip` so the caller can trace WHY a text went through
 * unchanged. See endword.js#stripEndPhraseFromClosedTurn.
 *
 * @param {string} text
 * @param {object} opts
 * @param {object} [opts.routing]      - voice.json routing section
 * @param {string} [opts.endpointMode] - 'vad' | 'smartturn' | 'endword'
 * @param {string[]} [opts.endPhrases] - configured end phrases
 * @param {boolean} [opts.closedByEndPhrase] - the reducer closed this turn on
 *   an end phrase heard in a partial (endword mode only)
 * @param {string[]} [opts.leadInWords] - the loaded wake words' distinctive
 *   tokens (voice-wake-set.js#leadInWordsOf); absent = the default set
 * @param {{workspaceId: string, phrase: string}} [opts.wakeBinding] - the turn
 *   was opened by a BOUND wake word: its target and the FIRED word's phrase.
 *   Absent on a general fire, which runs today's path unchanged.
 * @returns {{ text: string,
 *             action: {type: string, workspaceId?: string, phrase: string}|null,
 *             cancelled: 'no_address'|'empty_payload'|'dangling_binding'|'uncertain_address'|null,
 *             suggestion?: {type: string, workspaceId?: string, phrase: string}|null,
 *             nearMiss?: boolean,
 *             endStrip: 'tail'|'reconciled'|'refused_outside_bound'|'refused_no_occurrence'|'none' }}
 */
export function finalizeRoutedTranscript(text, opts = {}) {
  const { routing, endpointMode, endPhrases, closedByEndPhrase, wakeBinding } = opts;
  if (wakeBinding !== undefined) {
    if (!wakeBinding || typeof wakeBinding.workspaceId !== 'string' || !wakeBinding.workspaceId.trim()
        || typeof wakeBinding.phrase !== 'string' || !wakeBinding.phrase.trim()) {
      throw new Error(`wakeBinding needs a non-empty workspaceId and phrase, got ${JSON.stringify(wakeBinding)}`);
    }
    // Unreachable through a saved config (validateWakeCoherence refuses a bound
    // word outside multi mode), so reaching it is a caller bug -- and delivering
    // the turn as a plain single-mode send would silently drop the binding.
    if (!routing || routing.mode !== 'multi') {
      throw new Error('wakeBinding needs routing.mode "multi"');
    }
  }
  const leadInWords = wakeBinding
    ? [...new Set([...leadInWordsOpt(opts), ...distinctiveTokens(wakeBinding.phrase)])]
    : leadInWordsOpt(opts);
  const raw = typeof text === 'string' ? text : '';
  let afterTail;
  let endStrip;
  if (endpointMode !== 'endword') {
    afterTail = raw.trim();
    endStrip = 'none';
  } else if (closedByEndPhrase) {
    const reconciled = stripEndPhraseFromClosedTurn(raw, endPhrases || []);
    afterTail = reconciled.text;
    endStrip = reconciled.outcome;
  } else {
    afterTail = stripEndPhrase(raw, endPhrases || []);
    // 'tail' when the anchor fired, 'none' when there was nothing to take off:
    // the distinction is what makes a drifted delivery legible in the trace.
    // Decided by the MATCHER, not by string comparison -- stripEndPhrase also
    // trims trailing separators on a miss, which is not a strip.
    endStrip = heardEndPhrase(raw, endPhrases || []) ? 'tail' : 'none';
  }

  if (!routing || routing.mode !== 'multi') {
    return { text: afterTail, action: null, cancelled: null, endStrip };
  }

  const hit = resolveAddress(afterTail, routing, { leadInWords });
  // A BOUND fire whose transcript names no agent goes to the word's target. The
  // transcript head is asked FIRST, so "hey phoenix, agent church ..." still
  // reaches church: speaking an address always beats the word's default.
  if (!hit && wakeBinding) return withChatNumber(finalizeBound(afterTail, routing, wakeBinding, endStrip), { homophones: false });
  if (!hit) {
    // A NEAR-MISS is asked before the unaddressed policy, under BOTH policies:
    // a head that is a roster phrase missing its leading word ("Church, reply
    // ..." for "agent church, reply ...") or one word off is an address the
    // recogniser damaged, not an unaddressed turn -- delivering it to the
    // displayed chat is the misroute measured on 2026-10-28 (it started an agent
    // turn that offered to email a real contact). See nearMissAddress.
    const near = nearMissAddress(afterTail, routing, leadInWords);
    if (near) return withChatNumber({ ...near, endStrip });
    // The unaddressed policy is owned HERE, as the no-address decision always
    // has been -- one definition site for what an unmatched turn means.
    //
    // 'cancel' is fail fast: an unaddressed turn is NOT delivered anywhere,
    // because routing a coding instruction to a guessed agent is worse than
    // losing the turn. 'current' hands the decision to the delivery layer,
    // which alone knows what is displayed; core stays view-free.
    //
    // The text is returned either way, so the caller can hand it back to the
    // composer.
    const policy = routing.unaddressed === undefined ? DEFAULT_UNADDRESSED : routing.unaddressed;
    return policy === 'cancel'
      ? { text: afterTail, action: null, cancelled: 'no_address', endStrip }
      : { text: afterTail, action: FALLBACK_ACTION, cancelled: null, endStrip };
  }

  const payload = stripHeadPhrase(afterTail, effectiveRoutingAgents(routing.agents).map((a) => a.phrase), { leadInWords });
  const action = actionNamesWorkspace(hit.action)
    ? { type: hit.action, workspaceId: hit.workspaceId, phrase: hit.phrase }
    : { type: hit.action, phrase: hit.phrase };

  // An empty payload means different things per action, and collapsing them
  // would be wrong in both directions.
  //
  // For `route` it is an ABANDONED PRESS -- the user said an address and an end
  // phrase and nothing else. The caller declines to send and says nothing;
  // marking it would make every abandoned press an error, the mistake the
  // empty-final report was careful to avoid. `terminal` shares the rule:
  // nothing to type is the same abandoned press with a different sink.
  //
  // For `dictate` it is a MISTAKE THE USER NEEDS TOLD ABOUT: an explicit
  // capture command with nothing to capture. Silence there looks exactly like
  // a successful capture of nothing, and the clipboard would go untouched with
  // no way to tell. `terminalSelect` shares it: a switch command with no name
  // switched nothing, and silence would read as a switch that happened.
  //
  // For `view` it is the NORMAL case ("switch to anita send it"), and for
  // `terminalRun` it is the DELIBERATE case -- a bare Enter on the staged
  // line, the second half of the look-then-run two-step.
  //
  // `bind` shares the dictate rule: a bind command naming no word bound nothing.
  const cancelled = (action.type === 'dictate' || action.type === 'terminalSelect' || action.type === 'bind') && !payload
    ? 'empty_payload'
    : null;

  return withChatNumber({ text: payload, action, cancelled, endStrip }, { bareNumber: true });
}

/**
 * "chat N" right after an AGENT address picks that chat (voice-chat-number.js):
 * the number moves from the payload onto the action as `chatNumber`, so it is
 * never sent as text. Only a route or view of a real workspace or of the main
 * chat (General, numbered like a project, Chief's chats excluded) -- the manager
 * (Chief, one active chat) keeps "chat two" as ordinary words. Absent = today's picker.
 * `homophones: false` for a BOUND wake word, which has no spoken address before
 * "chat": "chat to me about it" is a sentence there, "chat two" a number.
 *
 * `bareNumber: true` (the exact-match path only): a matched phrase that itself
 * ends in the word "chat" ("switch to agent chat two") leaves the payload
 * "two", so the number is read as "chat two" -- homophones off, and only when
 * the end or clause punctuation follows it: "agent chat two, fix it" is chat 2,
 * "agent chat two things" is a sentence.
 */
function withChatNumber(result, opts = {}) {
  const a = result.action;
  if (!a || (a.type !== 'route' && a.type !== 'view') || !a.workspaceId || a.workspaceId === MANAGER_WORKSPACE_ID) return result;
  const { bareNumber, ...parseOpts } = opts;
  const subject = result.text.trim();
  const bare = bareNumber === true && /(?:^|\s)chat$/iu.test(a.phrase) && !/^chat(?![\p{L}\p{N}])/iu.test(subject);
  const parsed = parseChatNumber(bare ? `chat ${subject}` : result.text, bare ? { homophones: false } : parseOpts);
  if (!parsed) return result;
  if (bare) {
    const consumed = subject.slice(0, subject.length - parsed.rest.length);
    if (parsed.rest && !/[,;:.!?]/u.test(/[\s,;:.!?-]*$/u.exec(consumed)[0])) return result;
  }
  return { ...result, text: parsed.rest, action: { ...a, chatNumber: parsed.number } };
}

/** Words too common to identify an agent on their own in a clipped phrase. */
const NEAR_MISS_FILLER = new Set(['to', 'the', 'a', 'an', 'of', 'agent', 'switch']);
/** Only addresses that reach an agent or move the view are guessed at. */
const NEAR_MISS_ACTIONS = Object.freeze(['route', 'view']);
const TOKEN_RE = new RegExp(`[^${SEP.slice(1, -1)}]+`, 'gu');

function editDistance(a, b) {
  const row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cur = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = cur;
    }
  }
  return row[b.length];
}

/** One word heard close to another: 4+ letters, 1 edit (2 from 7 letters). */
function nearToken(heard, word) {
  if (Math.min(heard.length, word.length) < 4) return false;
  return editDistance(heard, word) <= (Math.max(heard.length, word.length) >= 7 ? 2 : 1);
}

/**
 * An address the recogniser damaged (2026-10-29, chat UX evaluation V3/V4).
 *
 * Asked only after the exact head match failed. A ROUTE or VIEW row's phrase
 * counts as near when the transcript's head (after the lead-in) is
 *   - the phrase with its leading word(s) MISSING ("church" / "to anita" for
 *     "agent church" / "switch to anita") -- the word after the wake word was
 *     lost in 5 of 8 measured turns -- provided what is left holds a word that
 *     is not filler; or
 *   - the whole phrase with exactly ONE word a near spelling ("agent anito").
 *
 * The outcome, by what the candidates are:
 *   - none: null, and the caller applies the unaddressed policy as before;
 *   - candidates in TWO workspaces: held with no suggestion, text untouched;
 *   - one workspace with a ROUTE candidate and words after it: HELD as
 *     `cancelled: 'uncertain_address'` with the route as `suggestion` -- the
 *     delivery layer puts the words in that agent's composer UNSENT;
 *   - otherwise a VIEW of that workspace (a view sends nothing, so performing
 *     it is safe), flagged `nearMiss: true` for the trace.
 */
function nearMissAddress(text, routing, leadInWords) {
  const subject = text.trim();
  const lead = new RegExp(`^${leadInPattern(leadInWords)}`, 'iu').exec(subject);
  const rest = subject.slice(lead ? lead[0].length : 0);
  const toks = [...rest.matchAll(TOKEN_RE)].map((m) => ({ w: m[0].toLowerCase(), end: m.index + m[0].length }));
  if (toks.length === 0) return null;

  const candidates = [];
  for (const row of effectiveRoutingAgents(routing.agents)) {
    const type = entryAction(row);
    if (!NEAR_MISS_ACTIONS.includes(type) || !row.workspaceId) continue;
    const words = row.phrase.split(/\s+/u);
    let consumed = null;
    // Clipped: the longest remainder first (fewest words dropped).
    for (let s = 1; s < words.length && consumed === null; s++) {
      const left = words.slice(s);
      if (left.length > toks.length) continue;
      if (!left.some((w) => w.length >= 3 && !NEAR_MISS_FILLER.has(w))) continue;
      if (left.every((w, i) => toks[i].w === w)) consumed = left.length;
    }
    // One word off, the whole phrase.
    if (consumed === null && words.length <= toks.length) {
      let near = 0;
      const ok = words.every((w, i) => {
        if (toks[i].w === w) return true;
        if (nearToken(toks[i].w, w)) { near += 1; return true; }
        return false;
      });
      if (ok && near === 1) consumed = words.length;
    }
    if (consumed !== null) candidates.push({ type, workspaceId: row.workspaceId, phrase: row.phrase, consumed });
  }
  if (candidates.length === 0) return null;

  if (new Set(candidates.map((c) => c.workspaceId)).size > 1) {
    return { text: subject, action: null, cancelled: 'uncertain_address', suggestion: null };
  }
  const payloadOf = (c) => rest.slice(toks[c.consumed - 1].end).replace(new RegExp(`^${SEP}+`, 'u'), '').trim();
  const longest = (type) => candidates.filter((c) => c.type === type).sort((a, b) => b.consumed - a.consumed)[0];
  const route = longest('route');
  const view = longest('view');
  // "Anita chat two, fix the login": the number rides on the suggestion and is
  // never part of the words seeded into the composer. With nothing after it the
  // turn is a view, which withChatNumber reads below.
  const numbered = route && route.workspaceId !== MANAGER_WORKSPACE_ID ? parseChatNumber(payloadOf(route)) : null;
  const routeWords = numbered ? numbered.rest : route && payloadOf(route);
  if (route && routeWords) {
    return {
      text: routeWords,
      action: null,
      cancelled: 'uncertain_address',
      suggestion: {
        type: 'route', workspaceId: route.workspaceId, phrase: route.phrase,
        ...(numbered ? { chatNumber: numbered.number } : {}),
      },
    };
  }
  const shown = view ?? route;
  return {
    text: payloadOf(shown),
    action: { type: 'view', workspaceId: shown.workspaceId, phrase: shown.phrase },
    cancelled: null,
    nearMiss: true,
  };
}

/**
 * Deliver a BOUND wake fire whose transcript named no agent.
 *
 * The target is phrased by the FIRST route row naming its workspace (the name
 * the cues and the pill already use), or 'main chat' for the main chat with no
 * row. A workspace no route row names is `dangling_binding`: the roster changed
 * under the word (coherence refuses saving that, so this is a stale client
 * config), and guessing a destination is the silent misroute multi mode
 * exists to refuse. The text is kept for the composer, like 'no_address'.
 *
 * The payload loses the FIRED word -- any tail of its distinctive tokens, the
 * pre-roll often keeps only the last -- and the greetings and ASR particles in
 * front of it. Nothing after the word is touched (the same rule as a call
 * phrase), and no OTHER word's tokens are, because they are not what woke it.
 */
function finalizeBound(afterTail, routing, wakeBinding, endStrip) {
  const { workspaceId } = wakeBinding;
  const row = effectiveRoutingAgents(routing.agents)
    .find((a) => entryAction(a) === 'route' && a.workspaceId === workspaceId);
  if (!row && !isReservedTarget(workspaceId)) {
    return { text: afterTail, action: null, cancelled: 'dangling_binding', endStrip };
  }
  const tokens = distinctiveTokens(wakeBinding.phrase);
  const tails = tokens.map((_, i) => tokens.slice(i).join(' '));
  const payload = stripHeadPhrase(afterTail, tails, { leadInWords: [] });
  return {
    text: payload,
    action: { type: 'route', workspaceId, phrase: row ? row.phrase : reservedTargetName(workspaceId) },
    cancelled: null,
    endStrip,
  };
}

/**
 * What a reserved target is called when no roster row names it ('main chat',
 * 'chief' -- Chief's spoken name; 'manager' is the MANAGER project's word); null for any other id. The bound-turn address and the client's
 * binding labels both read it, so the two cannot name a target differently.
 * @param {unknown} id
 * @returns {string | null}
 */
export function reservedTargetName(id) {
  if (id === MAIN_CHAT_WORKSPACE_ID) return 'main chat';
  if (id === MANAGER_WORKSPACE_ID) return 'chief';
  return null;
}

/** A spoken bind payload's comparable form: lower-case, punctuation as spaces. */
const bindNorm = (s) => String(s).toLowerCase().replace(/[,.!?;:"]+/g, ' ').replace(/\s+/g, ' ').trim();

/** `words` with ONE leading greeting dropped, the way a head's name is spoken. */
const dropGreeting = (s) => distinctiveTokens(s).join(' ');

/**
 * What a `bind` turn asks for: which wake word, and its new role.
 *
 * Split on the LAST " to " (a word or row phrase may itself say "to"). LEFT is a
 * catalog head, by its phrase or distinctive name, a leading hey/hi/hello
 * optional ("phoenix" = "hey phoenix"). RIGHT is `general`, `off`, `chat` /
 * `main chat` (the main chat), `manager` (the General Manager), or a ROUTE row's phrase or alias with a leading
 * "agent" optional -- only a route row is a place a woken turn can be sent. No
 * " to " at all turns the word off ("bind phoenix").
 *
 * It resolves NAMES only. Whether the change is ALLOWED (the last general word,
 * a word bound outside multi mode) is the config's decision: the caller saves
 * `{ wake: { words: { [head]: role } } }` and speaks the 400 if one comes back,
 * so this never holds a second copy of those rules. `words` is accepted for
 * that reason and not consulted.
 *
 * @param {string} payload - the finalized text after the bind row's phrase
 * @param {{catalog: ReadonlyArray<{id: string, phrase: string, names?: readonly string[]}>,
 *          words?: object, agents: ReadonlyArray<object>}} ctx
 * @returns {{head: string, role: 'general' | {workspaceId: string} | null}
 *          | {error: 'unknown_wake_word' | 'unknown_target' | 'empty_payload'}}
 */
export function parseBindPayload(payload, { catalog, agents }) {
  const text = bindNorm(payload);
  if (!text) return { error: 'empty_payload' };
  const cut = text.lastIndexOf(' to ');
  const left = cut === -1 ? text : text.slice(0, cut).trim();
  const right = cut === -1 ? null : text.slice(cut + 4).trim();

  const spoken = dropGreeting(left);
  const head = catalog.find((h) => [h.phrase, ...(h.names || [])]
    .some((form) => bindNorm(form) === left || dropGreeting(bindNorm(form)) === spoken));
  if (!head) return { error: 'unknown_wake_word' };

  if (right === null || right === 'off') return { head: head.id, role: null };
  if (right === 'general') return { head: head.id, role: 'general' };
  if (right === 'chat' || right === 'main chat') {
    return { head: head.id, role: { workspaceId: MAIN_CHAT_WORKSPACE_ID } };
  }
  // Chief is "chief" in speech; "manager" is the MANAGER project's word (2026-11-09).
  if (right === 'chief' || right === 'the chief') {
    return { head: head.id, role: { workspaceId: MANAGER_WORKSPACE_ID } };
  }
  const bare = right.replace(/^agent /, '');
  const row = effectiveRoutingAgents(agents).find((a) => entryAction(a) === 'route' && a.workspaceId
    && (a.phrase === right || a.phrase === bare || a.phrase === `agent ${bare}`));
  return row ? { head: head.id, role: { workspaceId: row.workspaceId } } : { error: 'unknown_target' };
}

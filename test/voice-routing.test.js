/**
 * The HEAD-anchored agent address matcher (scripts/core/voice-routing.js).
 *
 * Mirror image of endword's tail matcher, sharing its escaping, longest-first
 * ordering, punctuation tolerance and unicode word boundary -- one definition
 * site, per the design doc docs/plans/2026-08-25-voice-agent-routing-design.md.
 *
 * The lead-in tolerance is the load-bearing part and is NOT cosmetic:
 * useAudioSession keeps a pre-recording ring buffer (default 500 ms) that is
 * wired to the wake session, so a wake turn's transcript usually OPENS with the
 * tail of the wake word ("Jarvis,"). A strict ^ anchor would cancel almost
 * every correctly addressed turn.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import {
  matchHeadPhrase,
  stripHeadPhrase,
  resolveAddress,
  finalizeRoutedTranscript,
  HEAD_LEAD_IN_WORDS,
  MAX_HEAD_LEAD_IN_TOKENS,
  MAIN_CHAT_WORKSPACE_ID,
} from '../scripts/core/voice-routing.js';
// The action-table constants are read through the NAMESPACE on purpose. A named
// import of an export that does not exist yet is a link-time SyntaxError that
// takes the entire file down with it, which would hide which tests are actually
// red -- the namespace lets each one fail on its own assertion.
import * as voiceRouting from '../scripts/core/voice-routing.js';
import { BUILTIN_WAKE_HEADS, DEFAULT_WAKE_WORDS } from '../scripts/core/voice-wake-set.js';

const PHRASES = ['agent work', 'agent personal', 'context work'];

// --- the action vocabulary -------------------------------------------------
// One flat table: every head phrase is one row mapping a spoken phrase to an
// ACTION. Membership AND order are pinned because the client mirrors these lists
// in lib/voiceDefaults.ts and a drift test compares them element by element --
// a reordered enum there reads as a real difference.

test('ACTION_TYPES pins the action vocabulary, in order', () => {
  assert.deepEqual(voiceRouting.ACTION_TYPES, [
    'route', 'view', 'dictate',
    'terminal', 'terminalRun', 'terminalStop', 'terminalRead', 'terminalSelect',
    'terminalShow', 'stopAll', 'bind',
  ]);
});

test('UNADDRESSED_MODES pins the two unmatched-head policies, in order', () => {
  assert.deepEqual(voiceRouting.UNADDRESSED_MODES, ['current', 'cancel']);
});

test('DEFAULT_UNADDRESSED is current -- an unaddressed turn goes to the displayed chat', () => {
  // The owner's choice, and it flips in the SAME change that wires the fallback
  // delivery, so no build ever ships a policy with nothing behind it. The cost
  // is stated rather than hidden: a MISHEARD phrase no longer cancels, the whole
  // instruction lands on whoever was selected, and the distinct sentFallback cue
  // is DETECTION, not prevention. 'cancel' remains the one-field recovery.
  assert.equal(voiceRouting.DEFAULT_UNADDRESSED, 'current');
  assert.ok(voiceRouting.UNADDRESSED_MODES.includes(voiceRouting.DEFAULT_UNADDRESSED));
});

// --- matchHeadPhrase -------------------------------------------------------

test('matches a phrase at the very head of the transcript', () => {
  assert.equal(matchHeadPhrase('agent work refactor the parser', PHRASES), 'agent work');
});

test('"switched to X" answers a "switch to X" row (how the multilingual transcriber hears it); the payload still strips', () => {
  const phrases = ['switch to agent manager', 'agent manager'];
  assert.equal(matchHeadPhrase('Switched to agent manager.', phrases), 'switch to agent manager');
  assert.equal(stripHeadPhrase('Switched to agent manager, check the backlog', phrases), 'check the backlog');
  assert.equal(matchHeadPhrase('Switching to agent manager.', phrases), null, 'only the past tense is forgiven');
});

test('tolerates the pre-roll wake-word tail ahead of the phrase', () => {
  // The exact shape the 500 ms pre-roll produces on a wake turn.
  assert.equal(matchHeadPhrase('Jarvis, agent work refactor the parser', PHRASES), 'agent work');
});

test('tolerates leading ASR junk tokens', () => {
  assert.equal(matchHeadPhrase('Okay, agent personal remind me later', PHRASES), 'agent personal');
});

test('refuses a lead-in containing a word outside the allowlist', () => {
  // "well" is an allowed particle; "anyway" is not, so this is ordinary prose
  // that happens to contain a call phrase -- it must NOT route.
  assert.ok(HEAD_LEAD_IN_WORDS.includes('well'));
  assert.ok(!HEAD_LEAD_IN_WORDS.includes('anyway'));
  assert.equal(matchHeadPhrase('well anyway what I wanted was agent work do it', PHRASES), null);
});

test('refuses a run of allowlisted particles longer than the ceiling', () => {
  const particles = HEAD_LEAD_IN_WORDS.slice(0, MAX_HEAD_LEAD_IN_TOKENS + 1).join(' ');
  assert.equal(matchHeadPhrase(`${particles} agent work do it`, PHRASES), null);
});

test('accepts a run of allowlisted particles up to the ceiling', () => {
  assert.equal(matchHeadPhrase('okay so well now agent work do it', PHRASES), 'agent work');
});

test('prefers the longest phrase when one prefixes another', () => {
  const phrases = ['agent', 'agent work'];
  assert.equal(matchHeadPhrase('agent work do it', phrases), 'agent work');
});

test('respects the word boundary at the tail of the phrase', () => {
  assert.equal(matchHeadPhrase('agent workshop is fun', ['agent work']), null);
});

test('tolerates transcriber punctuation between the phrase words', () => {
  assert.equal(matchHeadPhrase('agent, work do it', PHRASES), 'agent work');
});

test('is case insensitive and returns the configured spelling', () => {
  assert.equal(matchHeadPhrase('AGENT WORK do it', PHRASES), 'agent work');
});

test('an empty phrase list matches nothing', () => {
  assert.equal(matchHeadPhrase('agent work do it', []), null);
});

test('does not match a phrase that only appears later in the sentence', () => {
  assert.equal(matchHeadPhrase('please tell the agent work is done', ['agent work']), null);
});

// --- stripHeadPhrase -------------------------------------------------------

test('strips the lead-in, the phrase and its trailing separators', () => {
  assert.equal(
    stripHeadPhrase('Jarvis, agent work refactor the parser', PHRASES),
    'refactor the parser',
  );
});

test('strip is a no-op when nothing matched', () => {
  assert.equal(stripHeadPhrase('refactor the parser', PHRASES), 'refactor the parser');
});

test('a transcript that is ONLY the address strips to empty', () => {
  assert.equal(stripHeadPhrase('agent work', PHRASES), '');
});

// --- resolveAddress --------------------------------------------------------

const ROUTING_MULTI = {
  mode: 'multi',
  agents: [
    { phrase: 'agent work', workspaceId: 'fw-work' },
    { phrase: 'agent personal', workspaceId: 'fw-personal' },
  ],
};

test('resolveAddress returns the addressed workspace in multi mode', () => {
  // An entry with no `action` field is a route -- absence has ONE stated
  // meaning, and the live roster's 13 entries are exactly the records that
  // must keep working unedited.
  assert.deepEqual(
    resolveAddress('Jarvis, agent personal remind me', ROUTING_MULTI),
    { workspaceId: 'fw-personal', phrase: 'agent personal', action: 'route' },
  );
});

test('resolveAddress returns null in single mode even when a phrase matches', () => {
  const single = { mode: 'single', agents: ROUTING_MULTI.agents };
  assert.equal(resolveAddress('agent work do it', single), null);
});

test('resolveAddress returns null when the routing config is absent', () => {
  assert.equal(resolveAddress('agent work do it', undefined), null);
});

test('resolveAddress returns null when no phrase matched', () => {
  assert.equal(resolveAddress('just do the thing', ROUTING_MULTI), null);
});

// --- resolveAddress across action types ------------------------------------
// The roster widens from "which AGENT was addressed" to "which ACTION was
// addressed". Same list, same matcher, one more field per row.

const ROUTING_ACTIONS = {
  mode: 'multi',
  agents: [
    { phrase: 'agent work', workspaceId: 'fw-work' },
    { phrase: 'switch to anita', action: 'view', workspaceId: 'fw-anita' },
    { phrase: 'dictate', action: 'dictate' },
    // "command" is an ordinary word inside a phrase, never a prefix mechanism.
    { phrase: 'command dictate', action: 'dictate' },
  ],
};

test('an entry with no action field resolves as a route', () => {
  assert.deepEqual(
    resolveAddress('agent work refactor the parser', ROUTING_ACTIONS),
    { workspaceId: 'fw-work', phrase: 'agent work', action: 'route' },
  );
});

test('a view entry resolves with its workspace and its type', () => {
  assert.deepEqual(
    resolveAddress('switch to anita', ROUTING_ACTIONS),
    { workspaceId: 'fw-anita', phrase: 'switch to anita', action: 'view' },
  );
});

test('a dictate entry resolves with NO workspaceId key at all', () => {
  // Not "undefined workspaceId" -- absent. A dictate row sends nothing
  // anywhere, so every consumer that keys on a workspace id must find nothing
  // to key on rather than a hole it might treat as the main chat.
  const out = resolveAddress('dictate buy milk and eggs', ROUTING_ACTIONS);
  assert.deepEqual(out, { phrase: 'dictate', action: 'dictate' });
  assert.ok(!('workspaceId' in out));
});

test('longest-first ordering still holds ACROSS action types', () => {
  // The alias pair is legal precisely because the match is head-anchored:
  // "command dictate" does not start with "dictate", so neither row is a head
  // prefix of the other and the longer spelling wins on its own turn.
  assert.deepEqual(
    resolveAddress('command dictate buy milk', ROUTING_ACTIONS),
    { phrase: 'command dictate', action: 'dictate' },
  );
  assert.deepEqual(
    resolveAddress('dictate buy milk', ROUTING_ACTIONS),
    { phrase: 'dictate', action: 'dictate' },
  );
});

// --- finalizeRoutedTranscript ---------------------------------------------

const END_PHRASES = ['send it', 'over to you'];

test('finalize strips BOTH the head address and the tail end phrase', () => {
  const out = finalizeRoutedTranscript('Jarvis, agent work refactor the parser send it', {
    routing: ROUTING_MULTI,
    endpointMode: 'endword',
    endPhrases: END_PHRASES,
  });
  assert.deepEqual(out, {
    text: 'refactor the parser',
    action: { type: 'route', workspaceId: 'fw-work', phrase: 'agent work' },
    cancelled: null,
    endStrip: 'tail',
  });
});

test('finalize cancels the turn when multi mode found no address', () => {
  const out = finalizeRoutedTranscript('refactor the parser send it', {
    // `unaddressed` is now spelled out rather than relied on as the default --
    // asking for the fail-fast policy by name is the proof the option is wired.
    routing: { ...ROUTING_MULTI, unaddressed: 'cancel' },
    endpointMode: 'endword',
    endPhrases: END_PHRASES,
  });
  // Whole-object, because `assert.equal(out.action, null)` also passes when the
  // key is missing entirely -- which is the shape being replaced.
  assert.deepEqual(out, {
    text: 'refactor the parser',
    action: null,
    cancelled: 'no_address',
    endStrip: 'tail',
  });
});

test('finalize in single mode strips the end phrase and never cancels', () => {
  const out = finalizeRoutedTranscript('refactor the parser send it', {
    routing: { mode: 'single', agents: [] },
    endpointMode: 'endword',
    endPhrases: END_PHRASES,
  });
  assert.deepEqual(out, { text: 'refactor the parser', action: null, cancelled: null, endStrip: 'tail' });
});

test('finalize with no routing config behaves exactly as today', () => {
  const out = finalizeRoutedTranscript('refactor the parser send it', {
    endpointMode: 'endword',
    endPhrases: END_PHRASES,
  });
  assert.deepEqual(out, { text: 'refactor the parser', action: null, cancelled: null, endStrip: 'tail' });
});

test('finalize leaves the tail alone outside endword mode', () => {
  const out = finalizeRoutedTranscript('agent work refactor the parser send it', {
    routing: ROUTING_MULTI,
    endpointMode: 'vad',
    endPhrases: END_PHRASES,
  });
  assert.equal(out.text, 'refactor the parser send it');
  assert.deepEqual(out.action, { type: 'route', workspaceId: 'fw-work', phrase: 'agent work' });
});

// --- the main-chat sentinel ------------------------------------------------
// Multi mode fails fast on an unaddressed turn (owner decision), which made
// the main chat unreachable by voice -- 61 turns died as no_address. A roster
// entry may point a phrase at this RESERVED id instead of a workspace.

test('MAIN_CHAT_WORKSPACE_ID cannot collide with a server-minted workspace id', () => {
  assert.equal(MAIN_CHAT_WORKSPACE_ID, 'main-chat');
  assert.ok(!MAIN_CHAT_WORKSPACE_ID.startsWith('fw-'));
});

const ROUTING_WITH_MAIN = {
  mode: 'multi',
  agents: [
    { phrase: 'agent work', workspaceId: 'fw-work' },
    { phrase: 'agent chat', workspaceId: MAIN_CHAT_WORKSPACE_ID },
  ],
};

test('the reserved phrase resolves to the sentinel like any other roster entry', () => {
  assert.deepEqual(
    resolveAddress('Jarvis, agent chat what time is it', ROUTING_WITH_MAIN),
    { workspaceId: MAIN_CHAT_WORKSPACE_ID, phrase: 'agent chat', action: 'route' },
  );
});

test('finalize targets the sentinel and strips its phrase', () => {
  const out = finalizeRoutedTranscript('agent chat what time is it send it', {
    routing: ROUTING_WITH_MAIN,
    endpointMode: 'endword',
    endPhrases: END_PHRASES,
  });
  assert.deepEqual(out, {
    text: 'what time is it',
    action: { type: 'route', workspaceId: MAIN_CHAT_WORKSPACE_ID, phrase: 'agent chat' },
    cancelled: null,
    endStrip: 'tail',
  });
});

test('a genuinely unaddressed turn STILL cancels when the sentinel is rostered', () => {
  // The guarantee the whole feature rests on: the sentinel is reachable only by
  // NAME. A no-match must keep cancelling, or "I did not hear an agent"
  // silently becomes "send it to the main chat" -- the misrouting multi mode
  // exists to refuse. The policy is now named explicitly on the routing literal.
  const out = finalizeRoutedTranscript('what time is it send it', {
    routing: { ...ROUTING_WITH_MAIN, unaddressed: 'cancel' },
    endpointMode: 'endword',
    endPhrases: END_PHRASES,
  });
  assert.deepEqual(out, {
    text: 'what time is it',
    action: null,
    cancelled: 'no_address',
    endStrip: 'tail',
  });
});

test('a transcript that was ONLY an address and an end phrase finalizes to empty text', () => {
  // A route with an empty payload stays SILENT: an address with nothing after
  // it is an abandoned press, and the caller declines to send. Contrast the
  // dictate case below, which is loud.
  const out = finalizeRoutedTranscript('agent work send it', {
    routing: ROUTING_MULTI,
    endpointMode: 'endword',
    endPhrases: END_PHRASES,
  });
  assert.deepEqual(out, {
    text: '',
    action: { type: 'route', workspaceId: 'fw-work', phrase: 'agent work' },
    cancelled: null,
    endStrip: 'tail',
  });
});

// --- finalize across action types ------------------------------------------

test('finalize reports a view action and PRESERVES the payload spoken with it', () => {
  // A view switches the chat window and sends nothing, but a payload spoken
  // anyway is the user's words -- it lands in the new view's composer. Dropping
  // it silently is the failure this shape exists to make impossible.
  const out = finalizeRoutedTranscript('switch to anita check the deploy send it', {
    routing: ROUTING_ACTIONS,
    endpointMode: 'endword',
    endPhrases: END_PHRASES,
  });
  assert.deepEqual(out, {
    text: 'check the deploy',
    action: { type: 'view', workspaceId: 'fw-anita', phrase: 'switch to anita' },
    cancelled: null,
    endStrip: 'tail',
  });
});

test('a view action with an empty payload is the NORMAL case, not a cancellation', () => {
  const out = finalizeRoutedTranscript('switch to anita send it', {
    routing: ROUTING_ACTIONS,
    endpointMode: 'endword',
    endPhrases: END_PHRASES,
  });
  assert.deepEqual(out, {
    text: '',
    action: { type: 'view', workspaceId: 'fw-anita', phrase: 'switch to anita' },
    cancelled: null,
    endStrip: 'tail',
  });
});

test('finalize reports a dictate action with no workspace at all', () => {
  const out = finalizeRoutedTranscript('Jarvis, dictate buy milk and eggs send it', {
    routing: ROUTING_ACTIONS,
    endpointMode: 'endword',
    endPhrases: END_PHRASES,
  });
  assert.deepEqual(out, {
    text: 'buy milk and eggs',
    action: { type: 'dictate', phrase: 'dictate' },
    cancelled: null,
    endStrip: 'tail',
  });
  assert.ok(!('workspaceId' in out.action));
});

test('the longer alias strips its whole phrase, not the shorter row inside it', () => {
  const out = finalizeRoutedTranscript('command dictate notes send it', {
    routing: ROUTING_ACTIONS,
    endpointMode: 'endword',
    endPhrases: END_PHRASES,
  });
  assert.deepEqual(out, {
    text: 'notes',
    action: { type: 'dictate', phrase: 'command dictate' },
    cancelled: null,
    endStrip: 'tail',
  });
});

test('a dictate action with nothing to capture is a LOUD no-op', () => {
  // Deliberately UNLIKE the empty route above. "dictate" is an explicit capture
  // command, so an empty payload is a mistake the user has to be told about;
  // an address alone is an abandoned press, which is not an error. The action
  // is still reported, so the caller can name what failed.
  const out = finalizeRoutedTranscript('dictate send it', {
    routing: ROUTING_ACTIONS,
    endpointMode: 'endword',
    endPhrases: END_PHRASES,
  });
  assert.deepEqual(out, {
    text: '',
    action: { type: 'dictate', phrase: 'dictate' },
    cancelled: 'empty_payload',
    endStrip: 'tail',
  });
});

// --- routing.unaddressed: who owns an unmatched head -----------------------

test("unaddressed 'current' returns a FALLBACK action, never a bare null", () => {
  // `action: null` ALREADY means single mode, and the delivery layer cannot tell
  // the two apart from a null: one must go down the chat socket exactly as it
  // always has, the other must go to whatever agent is displayed. Core is the
  // only layer that knows the mode, so core says which -- a null here would make
  // the two indistinguishable at the one place the difference decides a
  // destination.
  //
  // The action names NO workspace. Core stays view-free; only the delivery layer
  // knows what is displayed, and a workspaceId key here would be core answering
  // a question it cannot see.
  const out = finalizeRoutedTranscript('check the deploy send it', {
    routing: { ...ROUTING_MULTI, unaddressed: 'current' },
    endpointMode: 'endword',
    endPhrases: END_PHRASES,
  });
  assert.deepEqual(out, {
    text: 'check the deploy',
    action: { type: 'fallback', phrase: '' },
    cancelled: null,
    endStrip: 'tail',
  });
  assert.ok(!('workspaceId' in out.action));

  // The contrast that makes the shape worth having. Both of these are still a
  // bare null, and they must stay one.
  const single = finalizeRoutedTranscript('check the deploy send it', {
    routing: { mode: 'single', agents: [] },
    endpointMode: 'endword',
    endPhrases: END_PHRASES,
  });
  assert.deepEqual(single, { text: 'check the deploy', action: null, cancelled: null, endStrip: 'tail' });
  const noRouting = finalizeRoutedTranscript('check the deploy send it', {
    endpointMode: 'endword',
    endPhrases: END_PHRASES,
  });
  assert.deepEqual(noRouting, { text: 'check the deploy', action: null, cancelled: null, endStrip: 'tail' });
});

test('the fallback action is minted by CORE -- no roster row may declare it', () => {
  // 'fallback' is not a thing anyone can SAY. It is core's word for "multi mode,
  // nothing matched", so it is deliberately outside the vocabulary a config row
  // draws from; a row declaring it would be a phrase whose delivery branch
  // expects a destination the row cannot name.
  assert.ok(!voiceRouting.ACTION_TYPES.includes('fallback'));
  // An unrecognized action is not coerced to 'route' -- see entryAction.
  assert.equal(resolveAddress('agent bogus do it', {
    mode: 'multi',
    agents: [{ phrase: 'agent bogus', action: 'fallback', workspaceId: 'fw-x' }],
  }), null);
  // ...while an unmatched head under the 'current' policy emits one from core.
  const out = finalizeRoutedTranscript('do the thing send it', {
    routing: { ...ROUTING_MULTI, unaddressed: 'current' },
    endpointMode: 'endword',
    endPhrases: END_PHRASES,
  });
  assert.equal(out.action.type, 'fallback');
});

test('an ABSENT unaddressed field means current, the shipped default', () => {
  // Absence of a predicate field must have one stated meaning, and the existing
  // roster entries are precisely the ones that lack it. That meaning changed on
  // purpose with the delivery: every stored multi-mode root, the live one
  // included, now falls back instead of cancelling.
  assert.ok(!('unaddressed' in ROUTING_MULTI));
  assert.equal(voiceRouting.DEFAULT_UNADDRESSED, 'current');
  const out = finalizeRoutedTranscript('check the deploy send it', {
    routing: ROUTING_MULTI,
    endpointMode: 'endword',
    endPhrases: END_PHRASES,
  });
  assert.deepEqual(out, {
    text: 'check the deploy',
    action: { type: 'fallback', phrase: '' },
    cancelled: null,
    endStrip: 'tail',
  });
});


// --- reconciling a DRIFTED final with a turn the reducer closed on an end
// --- phrase (2026-08-27, owner case B) --------------------------------------
//
// The MATCHER STAYS END-ANCHORED -- "send it back to the previous version"
// must not end a turn, and nothing here loosens that. What is reconciled is
// TWO TRANSCRIPTS: the reducer closes the turn on a PARTIAL whose tail matched,
// and the server's FINAL is a different decode that by then holds seconds of
// post-phrase audio -- so the phrase is no longer at the final's tail and the
// end-anchored strip correctly removes nothing, delivering the end phrase plus
// trailing garbage to the agent. The reconcile is gated on `closedByEndPhrase`
// (only the reducer knows) and BOUNDED to the final's tail region, so an end
// phrase quoted early in legitimate prose can never truncate it.

import * as endword from '../scripts/core/endword.js';

// The real incident, byte for byte: server final 112 chars, delivered 100.
const CASE_B_FINAL = 'Agent chat. Please search the web for free events near Greenwood, Exampleland this week. Send it up just in shop';
const CASE_B_WANT = 'Please search the web for free events near Greenwood, Exampleland this week.';
const DEFAULT_END_PHRASES = ['over to you', 'okay send it', 'send it', 'go ahead', 'over'];

test('the case B final really is the incident shape', () => {
  assert.equal(CASE_B_FINAL.length, 112);
  // The end-anchored strip finds nothing: the phrase drifted off the tail.
  assert.equal(endword.heardEndPhrase(CASE_B_FINAL, DEFAULT_END_PHRASES), false);
  assert.equal(endword.stripEndPhrase(CASE_B_FINAL, DEFAULT_END_PHRASES), CASE_B_FINAL);
});

test('closedByEndPhrase reconciles the case B final at the last occurrence', () => {
  const out = finalizeRoutedTranscript(CASE_B_FINAL, {
    routing: { mode: 'multi', agents: [{ phrase: 'agent chat', workspaceId: MAIN_CHAT_WORKSPACE_ID }] },
    endpointMode: 'endword',
    endPhrases: DEFAULT_END_PHRASES,
    closedByEndPhrase: true,
  });
  assert.equal(out.text, CASE_B_WANT);
  assert.equal(out.action.type, 'route');
  assert.equal(out.action.workspaceId, MAIN_CHAT_WORKSPACE_ID);
  assert.equal(out.endStrip, 'reconciled');
});

test('without the flag the same final goes through unchanged -- the reducer is the only witness', () => {
  const out = finalizeRoutedTranscript(CASE_B_FINAL, {
    routing: { mode: 'multi', agents: [{ phrase: 'agent chat', workspaceId: MAIN_CHAT_WORKSPACE_ID }] },
    endpointMode: 'endword',
    endPhrases: DEFAULT_END_PHRASES,
  });
  assert.ok(out.text.includes('Send it up just in shop'.toLowerCase()) || out.text.includes('Send it up just in shop'));
  assert.equal(out.endStrip, 'none');
});

test('the reconcile REFUSES an occurrence outside the tail bound -- early prose is never truncated', () => {
  // An end phrase quoted legitimately, early: "send it back to the previous
  // version...". If the (garbled) real closer never made it into the final,
  // the last recognizable occurrence is this one -- 91 chars from the end,
  // far outside any drift the close latency can produce -- and truncating
  // there would silently delete most of the instruction.
  const early = 'send it back to the previous version and then rerun the full suite and tell me what changed';
  assert.ok(early.length - early.toLowerCase().lastIndexOf('send it') > endword.DRIFT_TAIL_BOUND_CHARS);
  const out = finalizeRoutedTranscript(early, {
    endpointMode: 'endword',
    endPhrases: DEFAULT_END_PHRASES,
    closedByEndPhrase: true,
  });
  assert.equal(out.text, early);
  assert.equal(out.endStrip, 'refused_outside_bound');
});

test('the reconcile REFUSES when no occurrence exists at all, and says so', () => {
  // A close on a partial the final never reproduced: nothing to anchor on, so
  // the text goes through unchanged and the outcome names why.
  const out = finalizeRoutedTranscript('please tell me the weather for tomorrow', {
    endpointMode: 'endword',
    endPhrases: DEFAULT_END_PHRASES,
    closedByEndPhrase: true,
  });
  assert.equal(out.text, 'please tell me the weather for tomorrow');
  assert.equal(out.endStrip, 'refused_no_occurrence');
});

test('a tail match still wins, byte for byte, flag or no flag', () => {
  const text = 'check the deploy send it';
  const flagged = finalizeRoutedTranscript(text, {
    endpointMode: 'endword', endPhrases: DEFAULT_END_PHRASES, closedByEndPhrase: true,
  });
  const plain = finalizeRoutedTranscript(text, {
    endpointMode: 'endword', endPhrases: DEFAULT_END_PHRASES,
  });
  assert.equal(flagged.text, 'check the deploy');
  assert.equal(plain.text, 'check the deploy');
  assert.equal(flagged.endStrip, 'tail');
  assert.equal(plain.endStrip, 'tail');
});

test('the bound is the documented constant and the incident sits inside it', () => {
  // 48 was chosen from the measured shape of a drift, not taste: the phrase
  // itself (<= ~12 chars) plus ~2.5 s of continued speech at a fast ~14
  // chars/s before the close reaches the server. The real incident began 23
  // chars from the end. A drift where the room kept talking for 4+ seconds
  // exceeds it and is REFUSED -- at that distance, truncating at a phrase is
  // more likely to delete real content than to remove drift.
  assert.equal(endword.DRIFT_TAIL_BOUND_CHARS, 48);
  assert.ok(112 - 89 <= endword.DRIFT_TAIL_BOUND_CHARS);
});

test('a mid-word hit is not an occurrence -- "send items" cannot anchor a truncation', () => {
  const text = 'please send items to the warehouse and confirm the count';
  const out = finalizeRoutedTranscript(text, {
    endpointMode: 'endword', endPhrases: DEFAULT_END_PHRASES, closedByEndPhrase: true,
  });
  assert.equal(out.text, text);
  assert.equal(out.endStrip, 'refused_no_occurrence');
});

// --- Aliases and derived switch phrases (2026-10-15) -------------------------
// "Switch to agent Vilma." matched nothing: the roster said "agent wilma"
// and "switch to sam", the transcriber wrote a V, and the "switch to agent
// X" form every other agent had was missing for this one. A row may now carry
// ALIASES (other spellings of its phrase), and every "agent X" route row also
// answers "switch to agent X" and "switch to X" as a view -- unless a phrase
// the owner configured says otherwise.

const SAM = { phrase: 'agent wilma', aliases: ['agent vilma'], workspaceId: 'fw-sam' };
const multi = (...agents) => ({ mode: 'multi', agents });

test('alias: an alias routes exactly like the row phrase', () => {
  assert.deepEqual(
    resolveAddress('Agent Vilma, find jobs near Elmwood', multi(SAM)),
    { workspaceId: 'fw-sam', phrase: 'agent vilma', action: 'route' },
  );
});

test('alias: the alias is stripped from the payload like the phrase', () => {
  const out = finalizeRoutedTranscript('agent vilma find jobs send it', {
    routing: multi(SAM), endpointMode: 'endword', endPhrases: ['send it'],
  });
  assert.equal(out.text, 'find jobs');
  assert.equal(out.action.workspaceId, 'fw-sam');
});

test('derived: "switch to agent X" and "switch to X" view the agent, for the phrase and every alias', () => {
  for (const said of ['Switch to agent Vilma.', 'switch to agent wilma', 'switch to vilma', 'Switch to Wilma']) {
    const hit = resolveAddress(said, multi(SAM));
    assert.equal(hit?.action, 'view', said);
    assert.equal(hit?.workspaceId, 'fw-sam', said);
  }
});

test('derived: a phrase the owner configured always wins over a derived one', () => {
  const routing = multi(
    { phrase: 'agent anita', workspaceId: 'fw-a' },
    { phrase: 'switch to anita', workspaceId: 'fw-b', action: 'view' },
  );
  assert.equal(resolveAddress('switch to anita', routing).workspaceId, 'fw-b');
});

test('derived: a derived phrase that would be a prefix of a configured one is not added', () => {
  const rows = voiceRouting.effectiveRoutingAgents([
    { phrase: 'agent church', workspaceId: 'fw-c' },
    { phrase: 'switch to church work', workspaceId: 'fw-c', action: 'view' },
  ]);
  const phrases = rows.map((r) => r.phrase);
  assert.ok(!phrases.includes('switch to church'), 'would make "switch to church work" ambiguous');
  assert.ok(phrases.includes('switch to agent church'));
});

test('derived: only "agent X" ROUTE rows derive, and every row names its source row', () => {
  const rows = voiceRouting.effectiveRoutingAgents([
    { phrase: 'dictate', action: 'dictate' },
    { phrase: 'switch to work', workspaceId: 'fw-w', action: 'view' },
    SAM,
  ]);
  assert.deepEqual(rows.map((r) => [r.phrase, r.action ?? 'route', r.sourceIndex]), [
    ['dictate', 'dictate', 0],
    ['switch to work', 'view', 1],
    ['agent wilma', 'route', 2],
    ['agent vilma', 'route', 2],
    ['switch to agent wilma', 'view', 2],
    ['switch to wilma', 'view', 2],
    ['switch to agent vilma', 'view', 2],
    ['switch to vilma', 'view', 2],
  ]);
});

test('derived: every row\'s own phrase precedes ANY alias, whatever the row order', () => {
  // The aliased row is FIRST and another row follows. Per-row interleaving
  // (wilma, vilma, bob) would put an alias ahead of bob's own phrase.
  const rows = voiceRouting.effectiveRoutingAgents([
    SAM,
    { phrase: 'agent bob', workspaceId: 'fw-bob' },
  ]);
  const at = (p) => rows.findIndex((r) => r.phrase === p);
  assert.ok(at('agent wilma') >= 0 && at('agent bob') >= 0 && at('agent vilma') >= 0);
  assert.ok(at('agent wilma') < at('agent vilma'), 'row phrase before its alias');
  assert.ok(at('agent bob') < at('agent vilma'), 'another row\'s own phrase before ANY alias');
});

test('derived: a configured phrase is never duplicated by a derived one', () => {
  // Counted on the effective list itself: first-match ordering would hide a
  // duplicate, because configured rows always precede derived ones.
  const rows = voiceRouting.effectiveRoutingAgents([
    { phrase: 'agent anita', workspaceId: 'fw-a' },
    { phrase: 'switch to anita', workspaceId: 'fw-b', action: 'view' },
  ]);
  const hits = rows.filter((r) => r.phrase === 'switch to anita');
  assert.equal(hits.length, 1, 'the derived "switch to anita" must be skipped');
  assert.equal(hits[0].workspaceId, 'fw-b');
  assert.equal(hits[0].sourceIndex, 1);
});

test('derived: a phrase two DIFFERENT rows would both derive is dropped, so neither silently wins', () => {
  // "agent agent z" derives "switch to agent z"; so does "agent z". Both rows
  // are legal configured phrases (neither is a word-prefix of the other).
  const rows = voiceRouting.effectiveRoutingAgents([
    { phrase: 'agent agent z', workspaceId: 'fw-1' },
    { phrase: 'agent z', workspaceId: 'fw-2' },
  ]);
  const phrases = rows.map((r) => r.phrase);
  assert.ok(!phrases.includes('switch to agent z'), 'ambiguous derived phrase must not be offered');
  assert.ok(phrases.includes('switch to agent agent z'));
  assert.ok(phrases.includes('switch to z'));
});

// --- rebindable wake words (docs/plans/2026-10-25-rebindable-wake-words.md) ---

test('bind is a workspace-less action, last in the vocabulary', () => {
  assert.equal(voiceRouting.ACTION_TYPES.at(-1), 'bind');
  assert.equal(voiceRouting.actionNamesWorkspace('bind'), false);
});

test('HEAD_LEAD_IN_WORDS keeps the greetings and ASR particles but no wake NAME', () => {
  // The name part comes from the configured words (leadInWordsOf); a hard-coded
  // "jarvis" here would keep absorbing a word the owner turned off.
  assert.ok(!HEAD_LEAD_IN_WORDS.includes('jarvis'));
  for (const w of ['hey', 'hi', 'hello', 'okay', 'um', 'the']) assert.ok(HEAD_LEAD_IN_WORDS.includes(w), w);
});

test('without leadInWords the lead-in is the DEFAULT word set: jarvis, exactly as before', () => {
  assert.equal(matchHeadPhrase('Hey Jarvis, agent work do it', PHRASES), 'agent work');
  assert.equal(stripHeadPhrase('Jarvis, agent work do it', PHRASES), 'do it');
  assert.equal(matchHeadPhrase('Phoenix, agent work do it', PHRASES), null);
});

const WB_WORK = { phrase: 'agent work', workspaceId: 'fw-work' };

test('leadInWords replaces the wake-name part of the lead-in', () => {
  const opts = { leadInWords: ['phoenix'] };
  assert.equal(matchHeadPhrase('Hey Phoenix, agent work do it', PHRASES, opts), 'agent work');
  assert.equal(stripHeadPhrase('Phoenix, agent work do it', PHRASES, opts), 'do it');
  // jarvis is off in this set, so its tail is ordinary prose and does not route.
  assert.equal(matchHeadPhrase('Jarvis, agent work do it', PHRASES, opts), null);
  assert.deepEqual(
    resolveAddress('Phoenix, agent work do it', { mode: 'multi', agents: [WB_WORK] }, opts),
    { workspaceId: 'fw-work', phrase: 'agent work', action: 'route' },
  );
  const out = finalizeRoutedTranscript('Phoenix, agent work do it', {
    routing: { mode: 'multi', agents: [WB_WORK] }, leadInWords: ['phoenix'],
  });
  assert.deepEqual(out.action, { type: 'route', workspaceId: 'fw-work', phrase: 'agent work' });
  assert.equal(out.text, 'do it');
});

const WB_ROUTING = {
  mode: 'multi',
  unaddressed: 'cancel',
  agents: [
    WB_WORK,
    { phrase: 'agent personal', workspaceId: 'fw-personal' },
    { phrase: 'switch to church', workspaceId: 'fw-church', action: 'view' },
    { phrase: 'bind', action: 'bind' },
  ],
};
const PHOENIX_TO_WORK = { workspaceId: 'fw-work', phrase: 'hey phoenix' };
const fin = (text, wakeBinding, over = {}) => finalizeRoutedTranscript(text, {
  routing: WB_ROUTING, endpointMode: 'endword', endPhrases: END_PHRASES, wakeBinding, ...over,
});

test('a bound fire with no address in the transcript routes to its target', () => {
  assert.deepEqual(fin('refactor the parser send it', PHOENIX_TO_WORK), {
    text: 'refactor the parser',
    action: { type: 'route', workspaceId: 'fw-work', phrase: 'agent work' },
    cancelled: null,
    endStrip: 'tail',
  });
});

test('the TRANSCRIPT HEAD wins over the binding', () => {
  // "hey phoenix, agent personal ..." goes to personal, even though no
  // leadInWords were passed: the fired word's own tail is always absorbed.
  const out = fin('Hey Phoenix, agent personal remind me send it', PHOENIX_TO_WORK);
  assert.deepEqual(out.action, { type: 'route', workspaceId: 'fw-personal', phrase: 'agent personal' });
  assert.equal(out.text, 'remind me');
});

test('the fired word\'s tokens and ASR particles are stripped from the payload head', () => {
  assert.equal(fin('Okay, hey Phoenix, refactor it send it', PHOENIX_TO_WORK).text, 'refactor it');
  assert.equal(fin('phoenix. refactor it send it', PHOENIX_TO_WORK).text, 'refactor it');
  // Nothing AFTER the word is touched -- the call-phrase rule -- so a payload
  // opening with a particle keeps it ("the" is content here, not junk).
  assert.equal(fin('Hey Phoenix, the build is broken send it', PHOENIX_TO_WORK).text, 'the build is broken');
  // No wake word heard at the head: nothing to strip.
  assert.equal(fin('okay refactor it send it', PHOENIX_TO_WORK).text, 'okay refactor it');
});

test('ANOTHER word\'s tokens are not stripped from a bound payload', () => {
  assert.equal(fin('Jarvis, refactor it send it', PHOENIX_TO_WORK).text, 'Jarvis, refactor it');
});

test('a binding to the main chat names its roster row, or "main chat" when there is none', () => {
  const toMain = { workspaceId: MAIN_CHAT_WORKSPACE_ID, phrase: 'hey phoenix' };
  assert.deepEqual(fin('what time is it send it', toMain).action,
    { type: 'route', workspaceId: MAIN_CHAT_WORKSPACE_ID, phrase: 'main chat' });
  const withRow = { ...WB_ROUTING, agents: [...WB_ROUTING.agents, { phrase: 'agent chat', workspaceId: MAIN_CHAT_WORKSPACE_ID }] };
  assert.deepEqual(fin('what time is it send it', toMain, { routing: withRow }).action,
    { type: 'route', workspaceId: MAIN_CHAT_WORKSPACE_ID, phrase: 'agent chat' });
});

test('a binding to the manager sentinel routes with no roster row, named "chief"', () => {
  const toManager = { workspaceId: voiceRouting.MANAGER_WORKSPACE_ID, phrase: 'hey chief' };
  assert.equal(voiceRouting.MANAGER_WORKSPACE_ID, 'manager');
  assert.deepEqual(fin('Hey Chief, show me the one that is waiting send it', toManager), {
    text: 'show me the one that is waiting',
    action: { type: 'route', workspaceId: 'manager', phrase: 'chief' },
    cancelled: null,
    endStrip: 'tail',
  });
});

test('isReservedTarget names exactly the two sentinels', () => {
  assert.equal(voiceRouting.isReservedTarget('main-chat'), true);
  assert.equal(voiceRouting.isReservedTarget('manager'), true);
  assert.equal(voiceRouting.isReservedTarget('fw-work'), false);
  assert.equal(voiceRouting.isReservedTarget(undefined), false);
});

test('a binding no route row names is cancelled as dangling_binding, text kept', () => {
  // A view row naming the workspace is not a route row: there is nowhere to SEND.
  assert.deepEqual(fin('do it send it', { workspaceId: 'fw-church', phrase: 'hey phoenix' }), {
    text: 'do it', action: null, cancelled: 'dangling_binding', endStrip: 'tail',
  });
});

test('a bound turn with an empty payload is an abandoned press, like any route', () => {
  assert.deepEqual(fin('phoenix send it', PHOENIX_TO_WORK), {
    text: '', action: { type: 'route', workspaceId: 'fw-work', phrase: 'agent work' },
    cancelled: null, endStrip: 'tail',
  });
});

test('a malformed binding, or one under single mode, throws -- coherence refuses that config', () => {
  assert.throws(() => fin('do it', PHOENIX_TO_WORK, { routing: { mode: 'single', agents: [] } }), /multi/);
  assert.throws(() => fin('do it', { workspaceId: '', phrase: 'hey phoenix' }), /wakeBinding/);
});

test('no wakeBinding: an unaddressed turn keeps today\'s policy', () => {
  assert.equal(fin('do it send it', undefined).cancelled, 'no_address');
});

test('a bind row finalizes with its payload, and an empty one is the loud empty_payload', () => {
  assert.deepEqual(fin('bind phoenix to work send it', undefined), {
    text: 'phoenix to work', action: { type: 'bind', phrase: 'bind' }, cancelled: null, endStrip: 'tail',
  });
  assert.equal(fin('bind send it', undefined).cancelled, 'empty_payload');
});

const PHOENIX = { id: 'hey_phoenix', phrase: 'hey phoenix', names: [], url: '/p', sha256: 'abc', bytes: 1 };
const ATLAS = { id: 'okay_atlas', phrase: 'okay atlas', names: [], url: '/x', sha256: 'def', bytes: 1 };
const CATALOG = [...BUILTIN_WAKE_HEADS, PHOENIX, ATLAS];

// --- parseBindPayload ------------------------------------------------------

const AGENTS = [
  { phrase: 'agent church', workspaceId: 'fw-church', aliases: ['agent chirch'] },
  { phrase: 'agent work', workspaceId: 'fw-work' },
  { phrase: 'switch to work', workspaceId: 'fw-work', action: 'view' },
  { phrase: 'dictate', action: 'dictate' },
];
const bind = (payload) => voiceRouting.parseBindPayload(payload, {
  catalog: CATALOG, words: DEFAULT_WAKE_WORDS, agents: AGENTS,
});

test('parseBindPayload binds a word to a route row, "agent" optional', () => {
  assert.deepEqual(bind('phoenix to church'), { head: 'hey_phoenix', role: { workspaceId: 'fw-church' } });
  assert.deepEqual(bind('hey phoenix to agent church'), { head: 'hey_phoenix', role: { workspaceId: 'fw-church' } });
  assert.deepEqual(bind('Hey Phoenix to Agent Chirch.'), { head: 'hey_phoenix', role: { workspaceId: 'fw-church' } });
});

test('parseBindPayload knows general, off and the main chat', () => {
  assert.deepEqual(bind('phoenix to general'), { head: 'hey_phoenix', role: 'general' });
  assert.deepEqual(bind('jarvis to off'), { head: 'hey_jarvis', role: null });
  assert.deepEqual(bind('phoenix to chat'), { head: 'hey_phoenix', role: { workspaceId: 'main-chat' } });
  assert.deepEqual(bind('phoenix to main chat'), { head: 'hey_phoenix', role: { workspaceId: 'main-chat' } });
});

// Chief is spoken "chief" (owner, 2026-11-09): "manager" is the MANAGER workspace's
// word ("agent manager"), so it binds like any route row and never means Chief.
test('parseBindPayload binds a word to Chief by "chief"; "manager" is the MANAGER project', () => {
  assert.deepEqual(bind('phoenix to chief'), { head: 'hey_phoenix', role: { workspaceId: 'manager' } });
  assert.deepEqual(bind('phoenix to the chief'), { head: 'hey_phoenix', role: { workspaceId: 'manager' } });
  const agents = [...AGENTS, { phrase: 'agent manager', workspaceId: 'fw-manager' }];
  const withManager = (payload) => voiceRouting.parseBindPayload(payload, { catalog: CATALOG, words: DEFAULT_WAKE_WORDS, agents });
  assert.deepEqual(withManager('phoenix to manager'), { head: 'hey_phoenix', role: { workspaceId: 'fw-manager' } });
  assert.deepEqual(withManager('phoenix to agent manager'), { head: 'hey_phoenix', role: { workspaceId: 'fw-manager' } });
  assert.deepEqual(bind('phoenix to manager'), { error: 'unknown_target' }, 'with no MANAGER row, "manager" names nothing');
  assert.equal(voiceRouting.reservedTargetName('manager'), 'chief');
});

test('parseBindPayload with no " to " turns the word off', () => {
  assert.deepEqual(bind('okay atlas'), { head: 'okay_atlas', role: null });
  assert.deepEqual(bind('phoenix'), { head: 'hey_phoenix', role: null });
  // Only a GREETING is optional: "okay" is part of okay atlas's name.
  assert.deepEqual(bind('atlas'), { error: 'unknown_wake_word' });
});

test('parseBindPayload splits on the LAST " to "', () => {
  const catalog = [...CATALOG, { id: 'go_to_bed', phrase: 'go to bed', names: [], url: '/y', sha256: 'z', bytes: 1 }];
  assert.deepEqual(
    voiceRouting.parseBindPayload('go to bed to work', { catalog, words: DEFAULT_WAKE_WORDS, agents: AGENTS }),
    { head: 'go_to_bed', role: { workspaceId: 'fw-work' } },
  );
});

test('parseBindPayload names what it could not resolve', () => {
  assert.deepEqual(bind('owner to church'), { error: 'unknown_wake_word' });
  assert.deepEqual(bind('phoenix to narnia'), { error: 'unknown_target' });
  // A view or dictate row is not a target a word can be bound to.
  assert.deepEqual(bind('phoenix to dictate'), { error: 'unknown_target' });
  assert.deepEqual(bind(''), { error: 'empty_payload' });
  assert.deepEqual(bind('  .  '), { error: 'empty_payload' });
});

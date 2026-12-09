/**
 * "chat N" -- picking ONE chat of a rostered workspace agent by voice
 * (core/voice-chat-number.js, wired into voice-routing.js#finalizeRoutedTranscript).
 * Spec: the voice chat selection report, Option A.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import {
  NUMBER_WORDS, parseChatNumber, numberChats, chatByNumber, chatCountLine,
} from '../scripts/core/voice-chat-number.js';
import { finalizeRoutedTranscript, hasDeliverableTurn, MAIN_CHAT_WORKSPACE_ID, MANAGER_WORKSPACE_ID } from '../scripts/core/voice-routing.js';

test('the shared number table folds one..nineteen and the tens to numbers', () => {
  assert.strictEqual(NUMBER_WORDS.one, 1);
  assert.strictEqual(NUMBER_WORDS.three, 3);
  assert.strictEqual(NUMBER_WORDS.ten, 10);
  assert.strictEqual(NUMBER_WORDS.nineteen, 19);
  assert.strictEqual(NUMBER_WORDS.thirty, 30);
  assert.strictEqual(NUMBER_WORDS.ninety, 90);
});

test('parseChatNumber reads a word, a digit and the homophones right after "chat"', () => {
  assert.deepStrictEqual(parseChatNumber('chat two, fix the login'), { number: 2, rest: 'fix the login' });
  assert.deepStrictEqual(parseChatNumber('Chat 2. Fix the login'), { number: 2, rest: 'Fix the login' });
  assert.deepStrictEqual(parseChatNumber('chat to, fix the login'), { number: 2, rest: 'fix the login' });
  assert.deepStrictEqual(parseChatNumber('chat too'), { number: 2, rest: '' });
  assert.deepStrictEqual(parseChatNumber('chat for, deploy'), { number: 4, rest: 'deploy' });
  assert.deepStrictEqual(parseChatNumber('chat won'), { number: 1, rest: '' });
  assert.deepStrictEqual(parseChatNumber('chat ate'), { number: 8, rest: '' });
  assert.deepStrictEqual(parseChatNumber('chat number three, go'), { number: 3, rest: 'go' });
});

test('parseChatNumber reads any digit count and spoken numbers up to 99', () => {
  assert.deepStrictEqual(parseChatNumber('chat 38'), { number: 38, rest: '' });
  assert.deepStrictEqual(parseChatNumber('chat 120, hi'), { number: 120, rest: 'hi' });
  assert.deepStrictEqual(parseChatNumber('chat thirty eight'), { number: 38, rest: '' });
  assert.deepStrictEqual(parseChatNumber('chat thirty-eight, fix it'), { number: 38, rest: 'fix it' });
  assert.deepStrictEqual(parseChatNumber('Chat Twenty One. Go'), { number: 21, rest: 'Go' });
  assert.deepStrictEqual(parseChatNumber('chat number ninety nine'), { number: 99, rest: '' });
  assert.deepStrictEqual(parseChatNumber('chat twelve'), { number: 12, rest: '' });
  assert.deepStrictEqual(parseChatNumber('chat twenty'), { number: 20, rest: '' });
  // A comma ends the number: "twenty, one more thing" is chat 20.
  assert.deepStrictEqual(parseChatNumber('chat twenty, one more thing'), { number: 20, rest: 'one more thing' });
  // A homophone after a tens word is ambiguous ("twenty for" is how the
  // recogniser writes "twenty four"): it refuses as 0, never chat 20 or 24.
  assert.strictEqual(parseChatNumber('chat twenty to fix it').number, 0);
  assert.strictEqual(parseChatNumber('chat thirty for').number, 0);
  // A teen is not a tens word, and a second number word that does not join refuses.
  assert.strictEqual(parseChatNumber('chat twelve one').number, 0, 'two number words that do not join refuse (review 2026-11-07)');
});

test('parseChatNumber leaves everything else alone', () => {
  assert.strictEqual(parseChatNumber('chat about the login'), null);
  assert.strictEqual(parseChatNumber('fix chat two'), null, 'only at the head of the payload');
  assert.strictEqual(parseChatNumber('to fix the login'), null, 'homophones count only after "chat"');
  assert.strictEqual(parseChatNumber('chatty two'), null);
  assert.strictEqual(parseChatNumber(''), null);
});

const CHATS = [
  { id: 'ac-mhc00003-ccc', archived: false },
  { id: 'ac-mhc00001-aaa', archived: false },
  { id: 'ac-mhc00002-bbb', archived: true },
  { id: 'ac-mhc00004-ddd', archived: false },
];

test('numberChats numbers unarchived chats NEWEST id first, archived excluded', () => {
  assert.deepStrictEqual(numberChats(CHATS), [
    { id: 'ac-mhc00004-ddd', number: 1 },
    { id: 'ac-mhc00003-ccc', number: 2 },
    { id: 'ac-mhc00001-aaa', number: 3 },
  ]);
});

test('chatByNumber picks the numbered chat and refuses a number with no chat', () => {
  assert.deepStrictEqual(chatByNumber(CHATS, 1), { chatId: 'ac-mhc00004-ddd', number: 1 });
  assert.deepStrictEqual(chatByNumber(CHATS, 3), { chatId: 'ac-mhc00001-aaa', number: 3 });
  assert.deepStrictEqual(chatByNumber(CHATS, 4), { error: 'out_of_range', count: 3 });
  assert.deepStrictEqual(chatByNumber(CHATS, 0), { error: 'out_of_range', count: 3 });
  assert.deepStrictEqual(chatByNumber(CHATS, 2.5), { error: 'out_of_range', count: 3 });
});

test('every number a badge shows is callable: chat 38 of 44 (the live Church case)', () => {
  const many = Array.from({ length: 44 }, (_, i) => ({ id: `ac-mhc${String(i).padStart(5, '0')}-x` }));
  assert.deepStrictEqual(chatByNumber(many, 38), { chatId: 'ac-mhc00006-x', number: 38 });
  assert.deepStrictEqual(chatByNumber(many, 44), { chatId: 'ac-mhc00000-x', number: 44 });
  assert.deepStrictEqual(chatByNumber(many, 45), { error: 'out_of_range', count: 44 });
});

test('chatCountLine names the agent and the real range', () => {
  assert.strictEqual(chatCountLine('switch to agent church', 50, 44), 'There is no chat 50. Church has chats 1 to 44.');
  assert.strictEqual(chatCountLine('agent anita', 5, 2), 'There is no chat 5. Anita has chats 1 to 2.');
  assert.strictEqual(chatCountLine('switch to church work', 3, 1), 'There is no chat 3. Church work has 1 chat.');
  assert.strictEqual(chatCountLine('agent anita', 1, 0), 'There is no chat 1. Anita has no chats.');
});

const ROUTING = {
  mode: 'multi',
  agents: [
    { phrase: 'agent anita', workspaceId: 'fw-anita' },
    { phrase: 'agent chat', workspaceId: MAIN_CHAT_WORKSPACE_ID },
  ],
};

test('"agent X chat N, <msg>" routes with chatNumber and strips "chat N" from the payload', () => {
  const r = finalizeRoutedTranscript('Jarvis, agent anita chat two, fix the login', { routing: ROUTING });
  assert.strictEqual(r.text, 'fix the login');
  assert.deepStrictEqual(r.action, { type: 'route', workspaceId: 'fw-anita', phrase: 'agent anita', chatNumber: 2 });
});

test('"switch to [agent] X chat N" is a view with chatNumber and nothing left to send', () => {
  for (const said of ['switch to anita chat to', 'switch to agent anita chat 2']) {
    const r = finalizeRoutedTranscript(said, { routing: ROUTING });
    assert.strictEqual(r.text, '', said);
    assert.strictEqual(r.action.type, 'view', said);
    assert.strictEqual(r.action.chatNumber, 2, said);
  }
});

test('a bare address keeps today\'s rule: no chatNumber', () => {
  const r = finalizeRoutedTranscript('agent anita, fix the login', { routing: ROUTING });
  assert.deepStrictEqual(r.action, { type: 'route', workspaceId: 'fw-anita', phrase: 'agent anita' });
  assert.strictEqual(r.text, 'fix the login');
});

// General is numbered like a project (docs/plans/2026-11-09-chief-general-routing.md);
// Chief has only one active chat, so "chat two" stays words there.
test('the main chat (General) takes "chat N" like a project: route and view', () => {
  const r = finalizeRoutedTranscript('agent chat chat two, hello', { routing: ROUTING });
  assert.deepStrictEqual(r.action, { type: 'route', workspaceId: MAIN_CHAT_WORKSPACE_ID, phrase: 'agent chat', chatNumber: 2 });
  assert.strictEqual(r.text, 'hello');
  const v = finalizeRoutedTranscript('switch to agent chat chat 3', { routing: ROUTING });
  assert.strictEqual(v.action.type, 'view');
  assert.strictEqual(v.action.chatNumber, 3);
});

test('Chief keeps "chat two" as words: it has no numbers', () => {
  const routing = { ...ROUTING, agents: [...ROUTING.agents, { phrase: 'agent chief', workspaceId: MANAGER_WORKSPACE_ID }] };
  const r = finalizeRoutedTranscript('agent chief chat two, hello', { routing });
  assert.strictEqual(r.action.chatNumber, undefined);
  assert.strictEqual(r.text, 'chat two, hello');
});

test('"switch to agent church chat 38" is a view of chat 38 (the owner-reported turn)', () => {
  const routing = { mode: 'multi', agents: [{ phrase: 'agent church', workspaceId: 'fw-church' }] };
  const r = finalizeRoutedTranscript('switch to agent church chat 38', { routing });
  assert.strictEqual(r.text, '');
  assert.strictEqual(r.action.type, 'view');
  assert.strictEqual(r.action.chatNumber, 38);
  const spoken = finalizeRoutedTranscript('agent anita chat thirty eight, hi', { routing: ROUTING });
  assert.strictEqual(spoken.action.chatNumber, 38);
  assert.strictEqual(spoken.text, 'hi');
});

test('a number with no chat still parses; the delivery layer refuses it', () => {
  const r = finalizeRoutedTranscript('agent anita chat 12, hi', { routing: ROUTING });
  assert.strictEqual(r.action.chatNumber, 12);
  assert.strictEqual(r.text, 'hi');
});

// ---- review round 2026-11-07 ----

test('parseChatNumber: real words that merely START like a number are not numbers', () => {
  assert.strictEqual(parseChatNumber("chat won't load"), null);
  assert.strictEqual(parseChatNumber("chat two's title"), null);
  assert.strictEqual(parseChatNumber('chat to-do list'), null);
  assert.strictEqual(parseChatNumber('chat for-loop fails'), null);
  assert.strictEqual(parseChatNumber('chat thirty-eight\'s title'), null);
  // A valid compound and a plain number still work.
  assert.deepStrictEqual(parseChatNumber('chat thirty-eight, go'), { number: 38, rest: 'go' });
  assert.deepStrictEqual(parseChatNumber('chat two - fix it'), { number: 2, rest: 'fix it' });
});

test('parseChatNumber: hundred / thousand / a stray second number word refuse, never take the first word', () => {
  const one = parseChatNumber('chat one hundred, hi');
  assert.strictEqual(one.number, 100);
  assert.strictEqual(one.rest, 'hi');
  assert.strictEqual(parseChatNumber('chat two thousand').number, 2000);
  // Not a valid <=99 compound: out of range (0 is never a chat), not chat 12.
  assert.strictEqual(parseChatNumber('chat twelve one').number, 0);
  assert.strictEqual(parseChatNumber('chat twenty twenty, hi').number, 0);
  assert.strictEqual(parseChatNumber('chat one hundred twenty').number, 0);
  // A comma still ends the number.
  assert.deepStrictEqual(parseChatNumber('chat twelve, one more'), { number: 12, rest: 'one more' });
});

test('parseChatNumber: "chat zero" parses as 0 and chatByNumber refuses it', () => {
  assert.deepStrictEqual(parseChatNumber('chat zero'), { number: 0, rest: '' });
  assert.deepStrictEqual(parseChatNumber('chat 0, hi'), { number: 0, rest: 'hi' });
  assert.deepStrictEqual(chatByNumber(CHATS, 0), { error: 'out_of_range', count: 3 });
});

test('parseChatNumber: inherited object properties are not numbers ("chat constructor")', () => {
  assert.strictEqual(parseChatNumber('chat constructor'), null);
  assert.strictEqual(parseChatNumber('chat toString please'), null);
  assert.strictEqual(parseChatNumber('chat __proto__'), null);
});

test('parseChatNumber can refuse the homophones (bound wake words have no spoken address)', () => {
  assert.strictEqual(parseChatNumber('chat to me about the login', { homophones: false }), null);
  assert.strictEqual(parseChatNumber('chat for you', { homophones: false }), null);
  assert.deepStrictEqual(parseChatNumber('chat two, go', { homophones: false }), { number: 2, rest: 'go' });
  assert.deepStrictEqual(parseChatNumber('chat 3', { homophones: false }), { number: 3, rest: '' });
});

test('a BOUND wake word keeps "chat to me about the login" as text, but still takes "chat two"', () => {
  const wakeBinding = { workspaceId: 'fw-anita', phrase: 'hey anita' };
  const text = finalizeRoutedTranscript('hey anita, chat to me about the login', { routing: ROUTING, wakeBinding });
  assert.strictEqual(text.action.chatNumber, undefined);
  assert.strictEqual(text.text, 'chat to me about the login');
  const num = finalizeRoutedTranscript('hey anita, chat two, fix it', { routing: ROUTING, wakeBinding });
  assert.strictEqual(num.action.chatNumber, 2);
  assert.strictEqual(num.text, 'fix it');
});

test('a clipped address with "chat N" suggests the agent WITH the number, never seeding "chat two" as text', () => {
  const r = finalizeRoutedTranscript('Anita chat two, fix the login', { routing: ROUTING });
  assert.strictEqual(r.cancelled, 'uncertain_address');
  assert.strictEqual(r.text, 'fix the login');
  assert.deepStrictEqual(r.suggestion, { type: 'route', workspaceId: 'fw-anita', phrase: 'agent anita', chatNumber: 2 });
});

test('a clipped address with only "chat N" is a near-miss VIEW of that chat', () => {
  const r = finalizeRoutedTranscript('Anita chat two', { routing: ROUTING });
  assert.strictEqual(r.text, '');
  assert.strictEqual(r.action.type, 'view');
  assert.strictEqual(r.action.chatNumber, 2);
});

test('"agent anita chat 50" with no message still carries its number on a route (not dropped)', () => {
  const r = finalizeRoutedTranscript('agent anita chat 50', { routing: ROUTING });
  assert.strictEqual(r.text, '');
  assert.strictEqual(r.action.chatNumber, 50);
  assert.strictEqual(hasDeliverableTurn(r), true);
  assert.strictEqual(hasDeliverableTurn({ text: '', action: { type: 'route', phrase: 'x' }, cancelled: null }), false);
});

// ---- wrong-chat round 2026-11-07: homophones ----

test('parseChatNumber: a tens word plus a homophone refuses (0), whatever the homophone', () => {
  for (const said of ['chat twenty for the login', 'chat twenty to', 'chat twenty too, hi', 'chat thirty-for', 'chat forty won', 'chat fifty ate']) {
    assert.strictEqual(parseChatNumber(said)?.number, 0, said);
  }
  // The homophone is swallowed with the number: none of it leaks into the message.
  assert.deepStrictEqual(parseChatNumber('chat twenty for the login'), { number: 0, rest: 'the login' });
  // The ambiguity is in the recogniser, so a bound wake word refuses too.
  assert.strictEqual(parseChatNumber('chat twenty for the login', { homophones: false }).number, 0);
  // A comma still ends the number, and a real unit still joins.
  assert.deepStrictEqual(parseChatNumber('chat twenty, for the login'), { number: 20, rest: 'for the login' });
  assert.deepStrictEqual(parseChatNumber('chat twenty four, the login'), { number: 24, rest: 'the login' });
});

test('parseChatNumber: a homophone is a number only as the whole remainder or before a comma / sentence end', () => {
  assert.strictEqual(parseChatNumber('chat to me about the login'), null);
  assert.strictEqual(parseChatNumber('chat for a second about the build'), null);
  assert.strictEqual(parseChatNumber('chat too much noise here'), null);
  assert.strictEqual(parseChatNumber('chat won the game'), null);
  assert.strictEqual(parseChatNumber('chat ate lunch'), null);
  assert.strictEqual(parseChatNumber('chat number to me'), null);
  assert.deepStrictEqual(parseChatNumber('chat to'), { number: 2, rest: '' });
  assert.deepStrictEqual(parseChatNumber('chat to.'), { number: 2, rest: '' });
  assert.deepStrictEqual(parseChatNumber('chat for. Deploy it'), { number: 4, rest: 'Deploy it' });
  assert.deepStrictEqual(parseChatNumber('chat won ; go'), { number: 1, rest: 'go' });
  assert.deepStrictEqual(parseChatNumber('chat number to, go'), { number: 2, rest: 'go' });
  // Digits and real number words keep working before plain words.
  assert.deepStrictEqual(parseChatNumber('chat two fix the login'), { number: 2, rest: 'fix the login' });
  assert.deepStrictEqual(parseChatNumber('chat four about the build'), { number: 4, rest: 'about the build' });
  assert.deepStrictEqual(parseChatNumber('chat 2 fix it'), { number: 2, rest: 'fix it' });
});

test('an addressed sentence that starts "chat to/for ..." goes to the default chat untouched', () => {
  const routing = { mode: 'multi', agents: [...ROUTING.agents, { phrase: 'agent church', workspaceId: 'fw-church' }] };
  for (const said of ['agent anita chat to me about the login', 'agent anita, chat for a second about the build']) {
    const r = finalizeRoutedTranscript(said, { routing });
    assert.deepStrictEqual(r.action, { type: 'route', workspaceId: 'fw-anita', phrase: 'agent anita' }, said);
    assert.strictEqual(r.text, said.replace(/^agent anita,? /, ''), said);
  }
  const numbered = finalizeRoutedTranscript('agent anita chat to, fix the login', { routing });
  assert.strictEqual(numbered.action.chatNumber, 2);
  assert.strictEqual(numbered.text, 'fix the login');
  const ambiguous = finalizeRoutedTranscript('agent church chat twenty for the login', { routing });
  assert.strictEqual(ambiguous.action.chatNumber, 0, 'refused, not chat 20');
  // The near-miss path reads the same rule: no number on the suggestion.
  const near = finalizeRoutedTranscript('Anita chat to me about the login', { routing });
  assert.strictEqual(near.suggestion?.chatNumber, undefined);
});

test('parseChatNumber: a tens word before a contraction or hyphenated word keeps its number (review 2026-11-07)', () => {
  assert.deepStrictEqual(parseChatNumber('chat twenty to-do list'), { number: 20, rest: 'to-do list' });
  assert.deepStrictEqual(parseChatNumber("chat twenty won't load"), { number: 20, rest: "won't load" });
  assert.deepStrictEqual(parseChatNumber("chat twenty for's"), { number: 20, rest: "for's" });
});

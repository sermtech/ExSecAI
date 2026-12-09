/**
 * Voice terminal routing, lane A (docs/plans/2026-11-19-voice-terminal-routing.md):
 *  - A1 "chat N" after a configured phrase that itself ends in "chat"
 *    ("switch to agent chat two"), exact-match path only, bare number only when
 *    the end or clause punctuation follows it.
 *  - A2 a derived "switch to terminal" row that mirrors the terminalShow row.
 * The fixture is shaped like the live config but built here; the live file is never read.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import {
  finalizeRoutedTranscript,
  effectiveRoutingAgents,
  MAIN_CHAT_WORKSPACE_ID,
} from '../scripts/core/voice-routing.js';

const AGENTS = [
  { phrase: 'agent chat', workspaceId: MAIN_CHAT_WORKSPACE_ID },
  { phrase: 'switch to agent chat', action: 'view', workspaceId: MAIN_CHAT_WORKSPACE_ID },
  { phrase: 'switch terminal', action: 'terminalSelect' },
  { phrase: 'show terminal', action: 'terminalShow' },
];
const ROUTING = { mode: 'multi', agents: AGENTS };

const fin = (text, routing = ROUTING, extra = {}) =>
  finalizeRoutedTranscript(text, { routing, endpointMode: 'manual', ...extra });

// --- A1 ---------------------------------------------------------------------

test('"switch to agent chat two" views the main chat, chat 2, no text', () => {
  const out = fin('switch to agent chat two');
  assert.equal(out.action.type, 'view');
  assert.equal(out.action.workspaceId, MAIN_CHAT_WORKSPACE_ID);
  assert.equal(out.action.chatNumber, 2);
  assert.equal(out.text, '');
});

test('"switch to agent chat number three" and a digit and a trailing period', () => {
  assert.equal(fin('switch to agent chat number three').action.chatNumber, 3);
  assert.equal(fin('switch to agent chat 4').action.chatNumber, 4);
  const out = fin('switch to agent chat one.');
  assert.equal(out.action.chatNumber, 1);
  assert.equal(out.text, '');
});

test('"agent chat two, fix it" routes to chat 2 with the rest as text', () => {
  const out = fin('agent chat two, fix it');
  assert.equal(out.action.type, 'route');
  assert.equal(out.action.chatNumber, 2);
  assert.equal(out.text, 'fix it');
});

test('a number word that starts a sentence is not a chat number', () => {
  for (const said of [
    'agent chat two of them are broken',
    'agent chat number two items',
    'agent chat 2 things to do',
    'agent chat two-thirds done',
  ]) {
    const out = fin(said);
    assert.equal(out.action.type, 'route', said);
    assert.equal('chatNumber' in out.action, false, said);
    assert.match(out.text, /^(two|number two|2)/, said);
  }
});

test('homophones stay off: "agent chat to me" is a sentence', () => {
  const out = fin('agent chat to me about it');
  assert.equal('chatNumber' in out.action, false);
  assert.equal(out.text, 'to me about it');
});

test('the existing "chat N" payload path still wins', () => {
  const out = fin('agent chat chat two, fix it');
  assert.equal(out.action.chatNumber, 2);
  assert.equal(out.text, 'fix it');
});

test('a bound wake word does not take a bare number', () => {
  // These payloads WOULD be numbered on the exact path ("agent chat two" is chat 2).
  const routing = { mode: 'multi', agents: [{ phrase: 'agent chat', workspaceId: 'fw-work' }] };
  const bound = { wakeBinding: { workspaceId: 'fw-work', phrase: 'agent chat' } };
  for (const said of ['two', 'two, fix it']) {
    const out = fin(said, routing, bound);
    assert.equal(out.action.type, 'route', said);
    assert.equal('chatNumber' in out.action, false, said);
    assert.equal(out.text, said);
  }
  assert.equal(fin('agent chat two, fix it', routing).action.chatNumber, 2, 'same payload, exact path, is numbered');
});

test('a near-miss address ending in chat takes no bare number', () => {
  // "to agent chat" / "witch to agent chat" are damaged "switch to agent chat" rows.
  const routing = { mode: 'multi', agents: [{ phrase: 'switch to agent chat', action: 'view', workspaceId: MAIN_CHAT_WORKSPACE_ID }] };
  for (const said of ['to agent chat two', 'witch to agent chat two']) {
    const out = fin(said, routing);
    assert.equal(out.nearMiss, true, said);
    assert.equal(out.action.type, 'view', said);
    assert.equal('chatNumber' in out.action, false, said);
    assert.equal(out.text, 'two', said);
  }
  assert.equal(fin('switch to agent chat two', routing).action.chatNumber, 2, 'the exact phrase is numbered');
});

test('a phrase not ending in chat takes no bare number', () => {
  const routing = { mode: 'multi', agents: [{ phrase: 'agent work', workspaceId: 'fw-work' }] };
  const out = fin('agent work two, fix it', routing);
  assert.equal('chatNumber' in out.action, false);
  assert.equal(out.text, 'two, fix it');
});

// --- A2 ---------------------------------------------------------------------

test('"switch to terminal" derives from the terminalShow row', () => {
  const out = fin('switch to terminal');
  assert.equal(out.action.type, 'terminalShow');
  assert.equal(out.text, '');
  assert.equal(out.cancelled, null);
});

test('"switch to terminal two" carries the number as text', () => {
  const out = fin('switch to terminal two');
  assert.equal(out.action.type, 'terminalShow');
  assert.equal(out.text, 'two');
});

test('the derived row is sourced from the first terminalShow row', () => {
  const rows = effectiveRoutingAgents(AGENTS);
  const row = rows.find((r) => r.phrase === 'switch to terminal');
  assert.deepEqual(row, { phrase: 'switch to terminal', action: 'terminalShow', sourceIndex: 3 });
  assert.equal(rows.filter((r) => r.phrase === 'switch to terminal').length, 1);
});

test('no terminalShow row, no derived row', () => {
  const rows = effectiveRoutingAgents(AGENTS.filter((a) => a.action !== 'terminalShow'));
  assert.equal(rows.some((r) => r.phrase === 'switch to terminal'), false);
});

test('a configured row that collides blocks the derived row', () => {
  // Exact phrase: the configured row wins and is the only one.
  const exact = effectiveRoutingAgents([...AGENTS, { phrase: 'switch to terminal', action: 'terminalSelect' }]);
  const rows = exact.filter((r) => r.phrase === 'switch to terminal');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].action, 'terminalSelect');
  // Word-prefix collisions in both directions: no derived row.
  for (const phrase of ['switch to terminal now', 'switch to']) {
    const out = effectiveRoutingAgents([...AGENTS, { phrase, action: 'terminalSelect' }]);
    assert.equal(out.some((r) => r.phrase === 'switch to terminal'), false, phrase);
  }
});

test('an agent named terminal still resolves and derives its own rows', () => {
  const agents = [...AGENTS, { phrase: 'agent terminal', workspaceId: 'fw-term' }];
  const rows = effectiveRoutingAgents(agents);
  assert.ok(rows.some((r) => r.phrase === 'switch to terminal' && r.action === 'terminalShow'));
  assert.equal(rows.some((r) => r.phrase === 'switch to agent terminal' && r.action === 'view'), true);
  const out = fin('agent terminal run the tests', { mode: 'multi', agents });
  assert.equal(out.action.type, 'route');
  assert.equal(out.action.workspaceId, 'fw-term');
  assert.equal(out.text, 'run the tests');
  assert.equal(fin('switch to terminal two', { mode: 'multi', agents }).action.type, 'terminalShow');
});

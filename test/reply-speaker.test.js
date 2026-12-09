/**
 * The per-socket reply speaker (lib/reply-speaker.js), driven with the reply events
 * a socket receives. It owns no synthesis: it turns those events into the tts_stream
 * open/push/end messages the client used to send (kokoro), or into speech_piece
 * messages (browser). Plan: docs/plans/2026-10-08-voice-smoothness-and-stalls.md,
 * Track V.
 *
 * Boundaries deliberately fall in different places across deltas: a fixture shape
 * every case shares counts as one test (AGENTS.md, 2026-09-20).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createReplySpeaker } from '../scripts/dashboard/server/lib/reply-speaker.js';

function setup({ live = true, backend = 'kokoro' } = {}) {
  const dispatched = [];
  const sent = [];
  let t = 1000;
  const speaker = createReplySpeaker({
    dispatch: (m) => dispatched.push(m),
    send: (m) => sent.push(m),
    now: () => t,
  });
  speaker.configure({ live, backend });
  const delta = (d) => speaker.observe({ type: 'text_delta', delta: d });
  const ev = (type) => speaker.observe({ type });
  return { speaker, dispatched, sent, delta, ev, tick: (ms) => { t += ms; } };
}

/** The dispatched messages as compact strings: "open", "push:<text>", "end". */
const ops = (dispatched) => dispatched.map((m) => (m.op === 'push' ? `push:${m.text}` : m.op));
const pushes = (dispatched) => dispatched.filter((m) => m.op === 'push').map((m) => m.text);

test('first sentence is pushed while the reply is still streaming (V-1)', () => {
  const { dispatched, delta, ev } = setup();
  delta('Sure. Here is');
  assert.deepEqual(ops(dispatched), ['open', 'push:Sure.'], 'spoken before " the plan." arrives');
  delta(' the plan.\n');
  assert.deepEqual(pushes(dispatched), ['Sure.', 'Here is the plan.']);
  ev('turn_end');
  ev('agent_end');
  assert.deepEqual(ops(dispatched), ['open', 'push:Sure.', 'push:Here is the plan.', 'end']);
  for (const m of dispatched) assert.equal(m.type, 'tts_stream');
  const id = dispatched[0].ttsSessionId;
  assert.ok(id && dispatched.every((m) => m.ttsSessionId === id), 'one session for the whole run');
});

test('a terminator in one delta and its whitespace in the next', () => {
  const { dispatched, delta } = setup();
  delta('First.');
  assert.deepEqual(dispatched, [], 'nothing opened before a piece is complete');
  delta(' Second');
  assert.deepEqual(ops(dispatched), ['open', 'push:First.']);
});

test('a newline split from its line across deltas', () => {
  const { dispatched, delta, ev } = setup();
  delta('- one');
  delta('\n- tw');
  delta('o\n');
  ev('agent_end');
  assert.deepEqual(pushes(dispatched), ['- one', '- two']);
});

test('a fence split across deltas is held whole and pushed as one piece (V-6)', () => {
  const { dispatched, delta, ev } = setup();
  delta('Look:\n``');
  delta('`js\nconst a = 1. b');
  assert.deepEqual(pushes(dispatched), ['Look:'], 'nothing inside the fence yet');
  delta('();\n``');
  delta('`\nAfter.');
  ev('agent_end');
  assert.deepEqual(pushes(dispatched), ['Look:', '```js\nconst a = 1. b();\n```', 'After.']);
});

test('notes between tool calls are spoken at their turn_end, one session per run (V-3)', () => {
  const { dispatched, delta, ev, speaker } = setup();
  delta('Checking your calendar');
  assert.deepEqual(dispatched, []);
  ev('turn_end');
  assert.deepEqual(ops(dispatched), ['open', 'push:Checking your calendar']);
  speaker.observe({ type: 'tool_start', toolName: 'calendar' });
  speaker.observe({ type: 'tool_end' });
  delta('You are free at three.');
  ev('turn_end');
  ev('agent_end');
  assert.deepEqual(ops(dispatched), ['open', 'push:Checking your calendar', 'push:You are free at three.', 'end']);
});

test('turn_end with nothing buffered pushes nothing and does not open', () => {
  const { dispatched, delta, ev } = setup();
  delta('Done.\n');
  ev('turn_end');
  ev('turn_end');
  assert.deepEqual(ops(dispatched), ['open', 'push:Done.']);
  ev('turn_end'); // a tool-only turn after the run's text
  assert.equal(dispatched.length, 2);
});

test('a run with no text at all opens nothing, so it never preempts a replay', () => {
  const { dispatched, ev, speaker } = setup();
  speaker.observe({ type: 'tool_start', toolName: 'x' });
  ev('turn_end');
  ev('agent_end');
  assert.deepEqual(dispatched, []);
});

test('a run of only whitespace opens nothing', () => {
  const { dispatched, delta, ev } = setup();
  delta('  \n\n ');
  ev('agent_end');
  assert.deepEqual(dispatched, []);
});

test('error ends the run like agent_end: tail flushed, session ended, next run reopens', () => {
  const { dispatched, delta, ev } = setup();
  delta('Partial answer');
  ev('error');
  assert.deepEqual(ops(dispatched), ['open', 'push:Partial answer', 'end']);
  const first = dispatched[0].ttsSessionId;
  delta('Retry. ');
  const reopen = dispatched[3];
  assert.equal(reopen.op, 'open');
  assert.notEqual(reopen.ttsSessionId, first, 'a fresh session for the next run');
  assert.equal(pushes(dispatched).at(-1), 'Retry.');
});

test('an error outside any run is ignored', () => {
  const { dispatched, ev } = setup();
  ev('error');
  ev('agent_end');
  assert.deepEqual(dispatched, []);
});

test('nothing at all while live is off (V-2)', () => {
  const { dispatched, sent, delta, ev } = setup({ live: false });
  delta('Hello there. More. ');
  ev('turn_end');
  ev('agent_end');
  assert.deepEqual(dispatched, []);
  assert.deepEqual(sent, []);
});

test('silence() drops the rest of the run; the next run speaks from its first sentence (V-4)', () => {
  const { dispatched, delta, ev, speaker } = setup();
  delta('One. Two');
  assert.deepEqual(pushes(dispatched), ['One.']);
  speaker.silence();
  delta('. Three. Four');
  ev('turn_end');
  ev('agent_end');
  assert.deepEqual(ops(dispatched), ['open', 'push:One.'], 'no push and no end after the stop');
  delta('Next run. ');
  assert.deepEqual(ops(dispatched).slice(2), ['open', 'push:Next run.']);
  assert.notEqual(dispatched[2].ttsSessionId, dispatched[0].ttsSessionId);
});

test('silence() between runs does not mute the next run', () => {
  const { dispatched, delta, ev, speaker } = setup();
  delta('A. ');
  ev('agent_end');
  speaker.silence(); // the stop square pressed while the last run's audio drains
  delta('B. ');
  assert.deepEqual(pushes(dispatched), ['A.', 'B.']);
});

test('browser backend sends speech_piece and never dispatches (V-5)', () => {
  const { dispatched, sent, delta, ev } = setup({ backend: 'browser' });
  delta('Hello there. ');
  assert.deepEqual(sent, [{ type: 'speech_piece', text: 'Hello there.', run: 1 }]);
  delta('Bye');
  ev('agent_end');
  delta('Again. ');
  assert.deepEqual(sent.map((m) => [m.text, m.run]), [['Hello there.', 1], ['Bye', 1], ['Again.', 2]]);
  assert.deepEqual(dispatched, []);
});

test('browser backend: silence() drops the rest of the run', () => {
  const { sent, delta, speaker } = setup({ backend: 'browser' });
  delta('One. ');
  speaker.silence();
  delta('Two. ');
  assert.deepEqual(sent.map((m) => m.text), ['One.']);
});

test('live toggled OFF mid-run ends the open session and speaks no more; back ON resumes at the next piece', () => {
  const { dispatched, delta, ev, speaker } = setup();
  delta('One. Tw');
  speaker.configure({ live: false, backend: 'kokoro' });
  assert.deepEqual(ops(dispatched), ['open', 'push:One.', 'end'], 'queued audio finishes; tts_done follows');
  delta('o. Three. Fo');
  assert.equal(dispatched.length, 3);
  speaker.configure({ live: true, backend: 'kokoro' });
  delta('ur. ');
  ev('agent_end');
  // The feeder kept tracking while off, so the next piece is a real sentence
  // start rather than the fragment "o."
  assert.deepEqual(ops(dispatched).slice(3), ['open', 'push:Four.', 'end']);
});

test('live toggled ON mid-run starts at the next complete piece, not a fragment', () => {
  const { dispatched, delta, speaker } = setup({ live: false });
  delta('Half a sen');
  speaker.configure({ live: true, backend: 'kokoro' });
  delta('tence. Next. ');
  assert.deepEqual(pushes(dispatched), ['Half a sentence.', 'Next.']);
});

test('switching backend mid-run ends the kokoro session and continues on the browser', () => {
  const { dispatched, sent, delta, speaker } = setup();
  delta('One. ');
  speaker.configure({ live: true, backend: 'browser' });
  delta('Two. ');
  assert.deepEqual(ops(dispatched), ['open', 'push:One.', 'end']);
  assert.deepEqual(sent.map((m) => m.text), ['Two.']);
});

test('an unknown backend is kokoro', () => {
  const { dispatched, sent, delta } = setup({ backend: 'nonsense' });
  delta('Hi. ');
  assert.deepEqual(ops(dispatched), ['open', 'push:Hi.']);
  assert.deepEqual(sent, []);
});

test('join() primes a mid-run replay WITHOUT speaking it; the rest of the run speaks', () => {
  const { dispatched, delta, ev, speaker } = setup();
  // The socket attaches while a run has already streamed this much; another
  // socket (or this one before a reconnect) has spoken its complete sentences.
  speaker.join('Already said. Half a sen');
  assert.deepEqual(dispatched, [], 'the replay is not spoken');
  delta('tence. Then more.');
  ev('agent_end');
  assert.deepEqual(pushes(dispatched), ['Half a sentence.', 'Then more.']);
});

test('join() to another chat ends the current run without speaking its tail', () => {
  const { dispatched, delta, ev, speaker } = setup();
  delta('Chat A says this. And a half');
  speaker.join('');
  assert.deepEqual(ops(dispatched), ['open', 'push:Chat A says this.', 'end']);
  delta('Chat B. ');
  ev('agent_end');
  assert.deepEqual(ops(dispatched).slice(3), ['open', 'push:Chat B.', 'end']);
});

test('open carries the run start time so first_delta_to_first_audio_ms can be measured', () => {
  const { dispatched, delta, tick } = setup();
  delta('Thinking out loud');
  tick(250);
  delta('. ');
  assert.equal(dispatched[0].op, 'open');
  assert.equal(dispatched[0].firstDeltaAt, 1000, 'the FIRST delta, not the open');
});

test('pieces stream in order across many one-character deltas', () => {
  const { dispatched, delta, ev } = setup();
  for (const c of 'One. Two! Three?\n- four\n') delta(c);
  ev('agent_end');
  assert.deepEqual(pushes(dispatched), ['One.', 'Two!', 'Three?', '- four']);
  assert.equal(dispatched.filter((m) => m.op === 'open').length, 1);
});

test('tool_start flushes the note before it as its own piece; the answer starts a new piece', () => {
  const { dispatched, delta, ev, speaker } = setup();
  delta("I'll check that.");
  assert.deepEqual(dispatched, [], 'no whitespace follows the terminator yet');
  speaker.observe({ type: 'tool_start', toolName: 'Read' });
  assert.deepEqual(ops(dispatched), ['open', "push:I'll check that."], 'pushed at the tool, not at the end of the run');
  delta('Done. It works.');
  ev('agent_end');
  assert.deepEqual(pushes(dispatched), ["I'll check that.", 'Done.', 'It works.']);
  assert.equal(ops(dispatched).at(-1), 'end');
});

test('tool_start with nothing buffered pushes nothing', () => {
  const { dispatched, delta, ev, speaker } = setup();
  delta('Sure. ');
  const before = dispatched.length;
  speaker.observe({ type: 'tool_start', toolName: 'Read' });
  speaker.observe({ type: 'tool_start', stepId: 's2', tool: 'Bash' });
  assert.equal(dispatched.length, before);
  ev('agent_end');
});

test('tool_start outside a run does nothing', () => {
  const { dispatched, sent, speaker } = setup();
  speaker.observe({ type: 'tool_start', toolName: 'Read' });
  assert.deepEqual(dispatched, []);
  assert.deepEqual(sent, []);
});

test('tool_start flushes on the browser backend too', () => {
  const { sent, delta, speaker } = setup({ backend: 'browser' });
  delta('Checking now.');
  speaker.observe({ type: 'tool_start', toolName: 'Read' });
  assert.deepEqual(sent.map((m) => m.text), ['Checking now.']);
});

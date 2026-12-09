import { test } from 'node:test';
import assert from 'node:assert';
import { makeFakeBackend } from '../scripts/core/agent-backend.js';
import { runCouncil } from '../scripts/dashboard/server/lib/council/council-engine.js';

/** Build a harness: scripted backends per seat, recorded events + stored messages. */
function harness(council, { lines = {}, getCommands, synthThrows = false } = {}) {
  const backends = {};
  const counters = {};
  for (const seat of council.panel) {
    counters[seat.id] = 0;
    backends[seat.id] = makeFakeBackend({
      // Fixed `lines` -> repeats (drives convergence tests); otherwise vary per
      // turn so a normal full run does NOT converge early.
      script: () => {
        const line = lines[seat.id] ?? `line from ${seat.label} #${++counters[seat.id]}`;
        return [{ type: 'text_delta', delta: line }, { type: 'turn_end', text: line }];
      },
    });
  }
  const events = [];
  const stored = [];
  let synthCalls = 0;
  let seq = 0;
  return {
    backends,
    events,
    stored,
    get synthCalls() { return synthCalls; },
    opts: {
      council,
      emit: (type, data) => events.push({ type, data }),
      getCommands: getCommands || (() => []),
      createSeatBackend: (seat) => backends[seat.id],
      appendMessage: (msg) => { const m = { ...msg, id: `m${seq++}`, ts: 't' }; stored.push(m); return m; },
      saveCouncil: () => {},
      synthesizeVerdict: async (_c, transcript) => {
        synthCalls++;
        if (synthThrows) throw new Error('synth boom');
        return { call: 'verdict', transcriptLen: transcript.length };
      },
    },
  };
}

function council(overrides = {}) {
  return {
    id: 'c1', name: 'C', question: 'Q?', brief: null,
    panel: [
      { id: 's1', label: 'One', persona: 'p', instructions: '', backend: 'pi', model: null, tools: 'none', temperature: 0.5 },
      { id: 's2', label: 'Two', persona: 'p', instructions: '', backend: 'pi', model: null, tools: 'none', temperature: 0.5 },
    ],
    workflow: 'full', rounds: 3, defaultMode: 'transcript',
    status: 'idle', currentRound: 0, verdict: null,
    ...overrides,
  };
}

const msgs = (h) => h.events.filter(e => e.type === 'message');

test('full: round-robin emits panel.length * rounds messages', async () => {
  const c = council({ rounds: 3 });
  const h = harness(c);
  await runCouncil(h.opts);
  assert.equal(msgs(h).length, 6, '2 seats x 3 rounds');
  assert.equal(c.status, 'complete');
});

test('emits speaker_start, then token, then message per turn, in order', async () => {
  const c = council({ rounds: 1 });
  const h = harness(c);
  await runCouncil(h.opts);
  const types = h.events.map(e => e.type);
  const i = types.indexOf('speaker_start');
  assert.equal(types[i], 'speaker_start');
  assert.equal(types[i + 1], 'token');
  assert.equal(types[i + 2], 'message');
  assert.ok(types.includes('council_start') && types.includes('council_end'));
});

test('quick: exactly one round regardless of rounds', async () => {
  const c = council({ workflow: 'quick', rounds: 5 });
  const h = harness(c);
  await runCouncil(h.opts);
  assert.equal(msgs(h).length, 2, 'one round only');
});

test('stop command halts after the current speaker', async () => {
  const c = council({ rounds: 3 });
  let drains = 0;
  const h = harness(c, { getCommands: () => { drains++; return drains === 3 ? [{ type: 'stop' }] : []; } });
  await runCouncil(h.opts);
  assert.equal(msgs(h).length, 2, 'round 1 completes, stop before round 2 speaker 1');
  assert.equal(c.status, 'stopped');
});

test('inject lands as a user message before the next speaker and is visible to it', async () => {
  const c = council({ rounds: 1 });
  let drains = 0;
  const h = harness(c, { getCommands: () => { drains++; return drains === 1 ? [{ type: 'inject', content: 'WATCH THE GAP', sender: 'You' }] : []; } });
  await runCouncil(h.opts);
  const userMsg = h.stored.find(m => m.speaker === 'user');
  assert.ok(userMsg, 'a user message was stored');
  assert.match(userMsg.content, /WATCH THE GAP/);
  // first real speaker's prompt should include the injected line (transcript)
  assert.match(h.backends.s1.prompts[0].text, /WATCH THE GAP/);
});

test('convergence short-circuits before max rounds', async () => {
  const c = council({ rounds: 5 });
  // identical lines each round -> jaccard 1 -> converges after round 2
  const h = harness(c, { lines: { s1: 'same words always', s2: 'second same words' } });
  await runCouncil(h.opts);
  assert.ok(h.events.some(e => e.type === 'converged'), 'converged emitted');
  assert.equal(msgs(h).length, 4, 'stopped after round 2, not 5 rounds');
});

test('transcript carries prior rounds into later prompts', async () => {
  const c = council({ rounds: 2, panel: [{ id: 's1', label: 'One', persona: 'p', instructions: '', backend: 'pi', tools: 'none' }] });
  const h = harness(c, { lines: { s1: 'UNIQUE_ROUND_CONTENT' } });
  await runCouncil(h.opts);
  // s1 spoke twice; its 2nd prompt must include the 1st round's content
  assert.ok(h.backends.s1.prompts.length >= 2);
  assert.match(h.backends.s1.prompts[1].text, /UNIQUE_ROUND_CONTENT/);
});

test('verdict synthesized once at the end with the full transcript', async () => {
  const c = council({ rounds: 2 });
  const h = harness(c);
  await runCouncil(h.opts);
  assert.equal(h.synthCalls, 1);
  const verdictEvt = h.events.find(e => e.type === 'verdict');
  assert.ok(verdictEvt);
  assert.equal(verdictEvt.data.verdict.transcriptLen, 4);
  assert.deepEqual(c.verdict, verdictEvt.data.verdict);
});

test('verdict failure is non-fatal: status stays complete, verdict null', async () => {
  const c = council({ rounds: 1 });
  const h = harness(c, { synthThrows: true });
  await runCouncil(h.opts);
  assert.equal(c.status, 'complete', 'deliberation still completes');
  assert.equal(c.verdict, null);
  assert.ok(h.events.some(e => e.type === 'verdict_error'));
});

test('createSeatBackend is awaited (async factory resolves before use)', async () => {
  // Regression for the missing-await bug: the real factory is async.
  const c = council({ rounds: 1 });
  const h = harness(c);
  h.opts.createSeatBackend = (seat) => Promise.resolve(h.backends[seat.id]);
  await runCouncil(h.opts);
  assert.equal(msgs(h).length, 2, 'async-created backends still produce messages');
  assert.equal(c.status, 'complete');
});

test('an empty errored turn is skipped from the transcript and convergence', async () => {
  const c = council({ rounds: 2 });
  const h = harness(c);
  // s2 errors with no text every turn
  h.backends.s2 = makeFakeBackend({ script: () => [{ type: 'error', error: 'rate limit' }] });
  await runCouncil(h.opts);
  assert.ok(h.stored.every((m) => m.speaker !== 's2'), 's2 empty-errored turns not persisted');
  assert.ok(h.events.some((e) => e.type === 'speaker_error' && e.data.speaker === 's2'));
  assert.ok(!h.events.some((e) => e.type === 'converged'), 'no false convergence from empty turns');
});

test('a canEnd seat ending with [CONCLUDE] stops after the round (status complete, token stripped)', async () => {
  const c = council({ rounds: 5, panel: [
    { id: 's1', label: 'One', persona: 'p', tools: 'none', canEnd: true },
    { id: 's2', label: 'Two', persona: 'p', tools: 'none', canEnd: true },
  ] });
  const h = harness(c, { lines: { s1: 'I think we are done here [CONCLUDE]', s2: 'agreed' } });
  await runCouncil(h.opts);
  assert.equal(msgs(h).length, 2, 'finishes round 1 then stops, not all 5 rounds');
  assert.ok(h.events.some(e => e.type === 'concluded' && e.data.speaker === 's1'), 'concluded emitted');
  assert.equal(c.status, 'complete', 'concluded -> complete (verdict synthesizes)');
  assert.equal(h.synthCalls, 1);
  const s1msg = h.stored.find(m => m.speaker === 's1');
  assert.ok(!/\[CONCLUDE\]/.test(s1msg.content), 'sentinel stripped from the message');
  assert.match(s1msg.content, /we are done here/);
});

test('a non-canEnd seat emitting [CONCLUDE] is ignored; rounds run on, token still stripped', async () => {
  const c = council({ rounds: 2, panel: [
    { id: 's1', label: 'One', persona: 'p', tools: 'none', canEnd: false },
    { id: 's2', label: 'Two', persona: 'p', tools: 'none', canEnd: true },
  ] });
  const h = harness(c, { lines: { s1: 'lets stop [CONCLUDE]', s2: 'other point' } });
  await runCouncil(h.opts);
  assert.equal(msgs(h).length, 4, 'both rounds run (conclusion ignored for non-canEnd seat)');
  assert.ok(!h.events.some(e => e.type === 'concluded'), 'no concluded event');
  const s1msg = h.stored.find(m => m.speaker === 's1');
  assert.ok(!/\[CONCLUDE\]/.test(s1msg.content), 'sentinel still stripped for cleanliness');
});

test('resume continues from a seeded transcript for N more rounds + re-synthesizes', async () => {
  const c = council({ rounds: 3, currentRound: 3, status: 'complete' });
  const seeded = [
    { id: 'm0', speaker: 's1', label: 'One', round: 3, content: 'PRIOR_S1', ts: 't' },
    { id: 'm1', speaker: 's2', label: 'Two', round: 3, content: 'PRIOR_S2', ts: 't' },
    { id: 'm2', speaker: 'user', label: 'You', round: 4, content: 'KEEP_GOING', ts: 't' },
  ];
  const h = harness(c);
  h.opts.resume = { transcript: seeded, startRound: 4, rounds: 2 };
  await runCouncil(h.opts);
  assert.equal(msgs(h).length, 4, '2 seats x 2 new rounds');
  assert.deepEqual([...new Set(h.stored.map(m => m.round))].sort(), [4, 5], 'new rounds are 4 and 5');
  assert.match(h.backends.s1.prompts[0].text, /PRIOR_S1/, 'seeded transcript is visible');
  assert.match(h.backends.s1.prompts[0].text, /KEEP_GOING/, 'the steer is visible');
  assert.equal(c.status, 'complete');
  assert.equal(h.synthCalls, 1, 're-synthesized verdict');
  assert.equal(h.events.find(e => e.type === 'verdict').data.verdict.transcriptLen, 7, '3 seeded + 4 new');
});

test('fanout: each seat answers once in parallel with no cross-talk', async () => {
  const c = council({ workflow: 'fanout', rounds: 3 });
  const h = harness(c, { lines: { s1: 'AAA', s2: 'BBB' } });
  await runCouncil(h.opts);
  assert.equal(msgs(h).length, 2, 'one message per seat');
  // no cross-talk: s2's prompt must not contain s1's content
  assert.ok(!h.backends.s2.prompts[0].text.includes('AAA'), 'fanout has no shared transcript');
  assert.equal(h.synthCalls, 1, 'synthesizer still runs');
});

test('engine accumulates per-seat and total usage onto the council', async () => {
  const c = council({ workflow: 'quick', rounds: 1 });
  const usage = { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.001 } };
  const backends = {};
  for (const seat of c.panel) {
    backends[seat.id] = makeFakeBackend({
      script: () => [
        { type: 'text_delta', delta: `line ${seat.id}` },
        { type: 'turn_end', text: `line ${seat.id}`, usage },
      ],
    });
  }
  const events = [];
  const stored = [];
  let seq = 0;
  await runCouncil({
    council: c,
    emit: (type, data) => events.push({ type, data }),
    getCommands: () => [],
    createSeatBackend: (seat) => backends[seat.id],
    appendMessage: (msg) => { const m = { ...msg, id: `m${seq++}`, ts: 't' }; stored.push(m); return m; },
    saveCouncil: () => {},
    synthesizeVerdict: async () => ({ ok: true }),
  });
  assert.equal(c.cost.total.turns, 2);
  assert.equal(c.cost.total.totalTokens, 30);
  assert.ok(Math.abs(c.cost.total.totalUsd - 0.002) < 1e-9);
  assert.equal(c.cost.perSeat.s1.turns, 1);
  assert.equal(c.cost.perSeat.s1.totalTokens, 15);
  assert.equal(c.cost.perSeat.s2.turns, 1);
});

test('a turn with tokens but NO cost object still counts: turns 1, tokens accrued, USD 0', async () => {
  // The configured default model can be a free-model bridge whose turn_end
  // carries token counts and no cost object at all. Dropping the whole usage
  // object (the old behavior) silently lost turns AND tokens.
  const c = council({ workflow: 'quick', rounds: 1, panel: [
    { id: 's1', label: 'One', persona: 'p', tools: 'none' },
  ] });
  const backends = {
    s1: makeFakeBackend({
      script: () => [
        { type: 'text_delta', delta: 'free' },
        { type: 'turn_end', text: 'free', usage: { input_tokens: 100, output_tokens: 50 } },
      ],
    }),
  };
  let seq = 0;
  await runCouncil({
    council: c,
    emit: () => {},
    getCommands: () => [],
    createSeatBackend: (seat) => backends[seat.id],
    appendMessage: (msg) => ({ ...msg, id: `m${seq++}`, ts: 't' }),
    saveCouncil: () => {},
    synthesizeVerdict: async () => ({ ok: true }),
  });
  assert.equal(c.cost.total.turns, 1, 'the turn is counted');
  assert.equal(c.cost.total.input, 100);
  assert.equal(c.cost.total.output, 50);
  assert.equal(c.cost.total.totalTokens, 150, 'tokens accrued');
  assert.equal(c.cost.total.totalUsd, 0, 'no cost signal -> USD 0, not invented');
  assert.equal(c.cost.perSeat.s1.turns, 1);
  assert.equal(c.cost.perSeat.s1.totalTokens, 150);
});

test('a turn with NO usage at all emits usage_missing naming the seat, and the run continues', async () => {
  const c = council({ workflow: 'quick', rounds: 1 });
  const h = harness(c); // fake backends emit turn_end with no usage
  await runCouncil(h.opts);
  const missing = h.events.filter(e => e.type === 'usage_missing');
  assert.equal(missing.length, 2, 'one per seat turn');
  assert.deepEqual(missing.map(e => e.data.speaker).sort(), ['s1', 's2']);
  assert.equal(missing[0].data.label, 'One', 'the seat is named');
  assert.equal(missing[0].data.round, 1);
  assert.equal(msgs(h).length, 2, 'the deliberation still ran');
  assert.equal(c.status, 'complete', 'fail-loud, not fail-stop');
});

test('engine normalizes a Claude-style turn_end (cost + Anthropic usage) into real cost', async () => {
  const c = council({ workflow: 'quick', rounds: 1 });
  const backends = {};
  for (const seat of c.panel) {
    backends[seat.id] = makeFakeBackend({
      // Claude backend shape: turn_end carries `cost` (total_cost_usd) + Anthropic `usage`.
      script: () => [
        { type: 'text_delta', delta: 'x' },
        { type: 'turn_end', text: 'x', cost: 0.05,
          usage: { input_tokens: 40, output_tokens: 12, cache_read_input_tokens: 3, cache_creation_input_tokens: 0 } },
      ],
    });
  }
  const stored = [];
  let seq = 0;
  await runCouncil({
    council: c,
    emit: () => {},
    getCommands: () => [],
    createSeatBackend: (seat) => backends[seat.id],
    appendMessage: (msg) => { const m = { ...msg, id: `m${seq++}`, ts: 't' }; stored.push(m); return m; },
    saveCouncil: () => {},
    synthesizeVerdict: async () => ({ ok: true }),
  });
  assert.equal(c.cost.total.turns, 2);
  assert.equal(c.cost.perSeat.s1.input, 40);
  assert.equal(c.cost.perSeat.s1.output, 12);
  assert.equal(c.cost.perSeat.s1.cacheRead, 3);
  assert.equal(c.cost.perSeat.s1.totalTokens, 55);
  assert.ok(Math.abs(c.cost.total.totalUsd - 0.1) < 1e-9, 'two seats x 0.05 = 0.10 USD');
});

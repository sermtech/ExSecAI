import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

const mod = await import('../scripts/core/judge-runner.ts');
const {
  evaluate,
  buildJudgePrompt,
  parseJudgeResponse,
  __setCreateSessionForTests,
} = mod;

// ---------- Fake session factory ----------
function makeFakeSession({
  text = 'PASS: ok',
  cost = 0.01,
  tokens = { input: 100, output: 50 },
  promptDelayMs = 5,
  throwOnPrompt = null,
} = {}) {
  let subscribers = [];
  let aborted = false;
  let abortResolver = null;
  return {
    aborted: () => aborted,
    subscribe(cb) { subscribers.push(cb); },
    abort() {
      aborted = true;
      if (abortResolver) abortResolver();
    },
    async prompt(_text) {
      if (throwOnPrompt) throw throwOnPrompt;
      await new Promise((resolve) => {
        const t = setTimeout(resolve, promptDelayMs);
        abortResolver = () => { clearTimeout(t); resolve(); };
      });
      if (aborted) return;
      for (const cb of subscribers) {
        cb({
          type: 'agent_end',
          messages: [{ role: 'assistant', content: [{ type: 'text', text }] }],
        });
      }
    },
    getSessionStats() { return { cost, tokens }; },
  };
}

function baseArgs(overrides = {}) {
  return {
    criteria: [],
    taskContent: 'do thing',
    workingState: '',
    lastAssistantText: 'done',
    modelId: null,
    projectRoot: process.cwd(),
    ...overrides,
  };
}

// ---------- parseJudgeResponse ----------
describe('parseJudgeResponse', () => {
  it('parses PASS prefix', () => {
    const r = parseJudgeResponse('PASS: all criteria met');
    assert.equal(r.pass, true);
    assert.equal(r.reasoning, 'all criteria met');
  });
  it('parses FAIL prefix', () => {
    const r = parseJudgeResponse('FAIL: missing X');
    assert.equal(r.pass, false);
    assert.equal(r.reasoning, 'missing X');
  });
  it('treats malformed response as FAIL (fail-fast)', () => {
    const r = parseJudgeResponse('Sure thing!');
    assert.equal(r.pass, false);
    assert.match(r.reasoning, /did not match/i);
  });
  it('trims surrounding whitespace before parsing', () => {
    const r = parseJudgeResponse('\n\n  PASS: ok  \n');
    assert.equal(r.pass, true);
    assert.equal(r.reasoning, 'ok');
  });
});

// ---------- buildJudgePrompt ----------
describe('buildJudgePrompt', () => {
  it('includes success criteria as bullets when present', () => {
    const p = buildJudgePrompt({
      criteria: ['Tests pass', 'Docs updated'],
      taskContent: 'Task body',
      workingState: '',
      lastAssistantText: 'Done',
    });
    assert.match(p, /## Success Criteria/);
    assert.match(p, /- Tests pass/);
    assert.match(p, /- Docs updated/);
  });
  it('omits Success Criteria section when criteria is empty', () => {
    const p = buildJudgePrompt({ criteria: [], taskContent: 'T', workingState: '', lastAssistantText: 'A' });
    assert.doesNotMatch(p, /## Success Criteria/);
  });
  it('truncates lastAssistantText to last 2000 chars', () => {
    const long = 'x'.repeat(5000) + 'TAIL';
    const p = buildJudgePrompt({ criteria: [], taskContent: '', workingState: '', lastAssistantText: long });
    assert.match(p, /TAIL/);
    assert.ok(p.length < long.length, 'prompt should be shorter than the 5000-char input');
  });
  it('emits PASS/FAIL response format instructions', () => {
    const p = buildJudgePrompt({ criteria: [], taskContent: '', workingState: '', lastAssistantText: '' });
    assert.match(p, /PASS:/);
    assert.match(p, /FAIL:/);
  });
});

// ---------- evaluate (with mocked SDK boundary) ----------
describe('evaluate', () => {
  beforeEach(() => __setCreateSessionForTests(null));

  it('returns PASS verdict with cost/tokens/durationMs from session stats', async () => {
    __setCreateSessionForTests(async () => makeFakeSession({ text: 'PASS: looks good', cost: 0.0123, tokens: { input: 100, output: 50 } }));
    const v = await evaluate(baseArgs({ criteria: ['x'] }));
    assert.equal(v.pass, true);
    assert.equal(v.reasoning, 'looks good');
    assert.equal(v.cost, 0.0123);
    assert.deepEqual(v.tokens, { input: 100, output: 50 });
    assert.ok(typeof v.durationMs === 'number' && v.durationMs >= 0);
  });

  it('returns FAIL verdict when judge says FAIL', async () => {
    __setCreateSessionForTests(async () => makeFakeSession({ text: 'FAIL: criterion B failed' }));
    const v = await evaluate(baseArgs());
    assert.equal(v.pass, false);
    assert.match(v.reasoning, /criterion B/);
  });

  it('returns FAIL with "judge timeout" when prompt exceeds timeoutMs', async () => {
    __setCreateSessionForTests(async () => makeFakeSession({ promptDelayMs: 500 }));
    const v = await evaluate(baseArgs({ timeoutMs: 50 }));
    assert.equal(v.pass, false);
    assert.equal(v.reasoning, 'judge timeout');
  });

  it('returns FAIL with "judge aborted" when pre-aborted signal is passed', async () => {
    __setCreateSessionForTests(async () => makeFakeSession({ text: 'PASS: should not see this' }));
    const ac = new AbortController();
    ac.abort();
    const v = await evaluate(baseArgs({ signal: ac.signal }));
    assert.equal(v.pass, false);
    assert.match(v.reasoning, /aborted/);
  });

  it('returns FAIL with "judge aborted" when signal aborts mid-prompt', async () => {
    __setCreateSessionForTests(async () => makeFakeSession({ promptDelayMs: 500 }));
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 20);
    const v = await evaluate(baseArgs({ signal: ac.signal }));
    assert.equal(v.pass, false);
    assert.match(v.reasoning, /aborted/);
  });

  it('returns FAIL on session.prompt() throwing without leaking the error', async () => {
    __setCreateSessionForTests(async () => makeFakeSession({ throwOnPrompt: new Error('boom') }));
    const v = await evaluate(baseArgs());
    assert.equal(v.pass, false);
    assert.match(v.reasoning, /boom|error/i);
  });

  it('accumulates cost across multiple calls when caller sums them', async () => {
    __setCreateSessionForTests(async () => makeFakeSession({ text: 'PASS: ok', cost: 0.02 }));
    const v1 = await evaluate(baseArgs());
    const v2 = await evaluate(baseArgs());
    assert.equal(v1.cost + v2.cost, 0.04);
  });

  it('treats malformed judge output as FAIL', async () => {
    __setCreateSessionForTests(async () => makeFakeSession({ text: 'I think so, yes' }));
    const v = await evaluate(baseArgs());
    assert.equal(v.pass, false);
    assert.match(v.reasoning, /did not match|format/i);
  });
});

/**
 * `council-design` expand type: proposes workflow + rounds + brief + panel from
 * a council question.
 *
 * Nothing here calls a model. The prompt builder and the response parser are
 * pure, so they are exercised directly; the route is mounted with
 * AiExpandService.prototype.expand stubbed, which is the only seam that would
 * otherwise reach an LLM.
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert';
import express from 'express';
import { AiExpandService } from '../scripts/dashboard/server/lib/ai-expand-service.js';
import aiExpandRouter from '../scripts/dashboard/server/routes/system/ai-expand.js';

const svc = new AiExpandService(process.cwd());

const QUESTION = 'Should we rewrite the billing service in Go?';

const GOOD = {
  workflow: 'fanout',
  rounds: 2,
  brief: '## Goals\nDecide the rewrite.\n## Key Questions\nWhat breaks?',
  panel: [
    { label: 'Platform Engineer', persona: 'You have run Go services in production for a decade.', temperature: 0.4 },
    { label: 'Finance Lead', persona: 'You own the billing P&L and hate downtime.', temperature: 0.5 },
  ],
  reasoning: 'A one-shot fan-out gets independent reads before anyone anchors.',
};

// --- prompt -------------------------------------------------------------

test('council-design prompt carries the question verbatim', () => {
  const p = svc._buildPrompt('council-design', QUESTION, {});
  assert.ok(p.includes(QUESTION), 'the question must reach the model');
});

test('council-design prompt names every workflow the engine implements', () => {
  const p = svc._buildPrompt('council-design', QUESTION, {});
  for (const w of ['full', 'quick', 'debate-to-consensus', 'fanout']) {
    assert.ok(p.includes(`"${w}"`), `prompt must offer the ${w} workflow`);
  }
});

// --- parser: fail fast, never partial -----------------------------------

test('council-design parse throws on unparseable output', () => {
  assert.throws(() => svc._parseResponse('council-design', 'I think a debate would be nice.'),
    /No valid JSON/);
});

test('council-design parse throws on malformed JSON', () => {
  assert.throws(() => svc._parseResponse('council-design', '{ workflow: fanout, }'), /Failed to parse/);
});

test('council-design parse throws on a workflow the engine cannot run', () => {
  const bad = JSON.stringify({ ...GOOD, workflow: 'roundtable' });
  assert.throws(() => svc._parseResponse('council-design', bad), /workflow/);
});

test('council-design parse throws on a non-integer or out-of-range rounds', () => {
  assert.throws(() => svc._parseResponse('council-design', JSON.stringify({ ...GOOD, rounds: 'three' })), /rounds/);
  assert.throws(() => svc._parseResponse('council-design', JSON.stringify({ ...GOOD, rounds: 0 })), /rounds/);
  assert.throws(() => svc._parseResponse('council-design', JSON.stringify({ ...GOOD, rounds: 99 })), /rounds/);
});

test('council-design parse throws on a missing brief', () => {
  const { brief: _brief, ...rest } = GOOD;
  assert.throws(() => svc._parseResponse('council-design', JSON.stringify(rest)), /brief/);
});

test('council-design parse throws on an empty panel', () => {
  assert.throws(() => svc._parseResponse('council-design', JSON.stringify({ ...GOOD, panel: [] })), /panel/);
});

test('council-design parse throws when any seat lacks a persona -- and returns nothing partial', () => {
  const bad = { ...GOOD, panel: [GOOD.panel[0], { label: 'Ghost' }] };
  let returned = 'sentinel';
  assert.throws(() => { returned = svc._parseResponse('council-design', JSON.stringify(bad)); }, /persona/);
  assert.equal(returned, 'sentinel', 'a rejected design must not hand back a half-built object');
});

test('council-design parse accepts a well-formed design, fences and all', () => {
  const out = svc._parseResponse('council-design', '```json\n' + JSON.stringify(GOOD) + '\n```');
  assert.equal(out.workflow, 'fanout');
  assert.equal(out.rounds, 2);
  assert.equal(out.panel.length, 2);
  assert.equal(out.panel[0].label, 'Platform Engineer');
});

test('expand rejects an unknown type before opening any session', async () => {
  await assert.rejects(() => svc.expand('council-blueprint', QUESTION), /Unknown expand type/);
});

// --- route --------------------------------------------------------------

describe('POST /api/ai/expand', () => {
  // The stub is installed only once this suite starts, so the service tests
  // above still exercise the real expand().
  const realExpand = AiExpandService.prototype.expand;
  let server;

  before(() => {
    AiExpandService.prototype.expand = async function stub(type, prompt) {
      return { result: { echoedType: type, echoedPrompt: prompt }, model: 'stub-model' };
    };
    const app = express();
    app.use(express.json());
    app.use('/api/ai', aiExpandRouter(process.cwd()));
    server = app.listen(0);
  });

  after(() => {
    AiExpandService.prototype.expand = realExpand;
    server.close();
  });

  const post = (body) => fetch(`http://127.0.0.1:${server.address().port}/api/ai/expand`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });

  test('accepts type council-design', async () => {
    const res = await post({ type: 'council-design', prompt: QUESTION });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.result.echoedType, 'council-design');
    assert.equal(body.result.echoedPrompt, QUESTION);
  });

  test('still refuses an unknown type with 400', async () => {
    const res = await post({ type: 'council-blueprint', prompt: QUESTION });
    assert.equal(res.status, 400);
  });

  test('refuses an empty prompt with 400', async () => {
    const res = await post({ type: 'council-design', prompt: '   ' });
    assert.equal(res.status, 400);
  });
});

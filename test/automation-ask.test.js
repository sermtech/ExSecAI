/**
 * The automation `ask` capability: `caps.ask(key, question, opts)` messages the
 * owner with buttons through the dashboard and waits for his tap.
 *
 * Pinned here: the declaration is enforced (fail-closed, like every capability);
 * the key sent to the server is prefixed with the automation id, so a re-fire of
 * the same trigger gets the stored answer instead of a second message; channel
 * conditions return `answered:false` with a reason and never throw; bad arguments
 * DO throw; preview never messages anyone; and `ask` is repeat-safe for retry.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { createAsk } from '../scripts/supervisor/automation-ask.js';
import { createAutomationCapabilities } from '../scripts/supervisor/automation-capabilities.js';
import { createPreviewCapabilities, renderPreview } from '../scripts/supervisor/automation-preview.js';
import { repeatUnsafeAction } from '../scripts/supervisor/automation-retry.js';
import { buildPlan, planningCapabilities, renderPlan } from '../scripts/supervisor/automation-plan.js';
import { defineAutomation, malformedAction } from '../scripts/automation/src/graph/define.ts';
import { step, trigger, workflow } from '../scripts/automation/src/graph/authoring.ts';

const CODE_ROOT = path.resolve(import.meta.dirname, '..');
const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const PENDING = { id: 'ask-1-abcdef01', status: 'pending', answer: null, expiresAt: 0 };

function fakeDashboard(sequence) {
  const calls = [];
  let i = 0;
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    const next = sequence[Math.min(i++, sequence.length - 1)];
    if (next instanceof Error) throw next;
    return next;
  };
  return { calls, fetchImpl };
}

test('declared call: posts the automation-prefixed key, waits, returns the choice', async () => {
  const d = fakeDashboard([
    json(201, { ask: PENDING }),
    json(200, { ask: PENDING }),
    json(200, { ask: { ...PENDING, status: 'answered', answer: { value: 'two', label: '2pm' } } }),
  ]);
  const ask = createAsk({ dashboardBaseUrl: 'http://dash', fetchImpl: d.fetchImpl, automationId: 'inbox-triage' });
  const r = await ask('msg-abc', 'Which slot?', { choices: [{ label: '9am', value: 'nine' }, { label: '2pm', value: 'two' }], timeoutMinutes: 30 });
  assert.deepEqual(r, { answered: true, choice: 'two', askId: 'ask-1-abcdef01' });
  const body = JSON.parse(d.calls[0].init.body);
  assert.equal(d.calls[0].url, 'http://dash/api/channels/telegram/asks');
  assert.equal(body.key, 'inbox-triage:msg-abc');
  assert.deepEqual(body.source, { kind: 'automation', label: 'inbox-triage' });
  assert.equal(body.timeoutMinutes, 30);
  assert.match(d.calls[1].url, /\/ask-1-abcdef01\?waitSeconds=55$/);
});

test('an existing answer for the key (200) comes straight back without waiting', async () => {
  const d = fakeDashboard([json(200, { ask: { ...PENDING, status: 'answered', answer: { value: 'deny', label: 'Deny' } } })]);
  const r = await createAsk({ dashboardBaseUrl: 'http://dash', fetchImpl: d.fetchImpl, automationId: 'a' })('k', 'Q');
  assert.deepEqual(r, { answered: true, choice: 'deny', askId: 'ask-1-abcdef01' });
  assert.equal(d.calls.length, 1);
});

test('expired and cancelled are answered:false with the reason', async () => {
  for (const status of ['expired', 'cancelled']) {
    const d = fakeDashboard([json(201, { ask: { ...PENDING, status } })]);
    const r = await createAsk({ dashboardBaseUrl: 'http://dash', fetchImpl: d.fetchImpl, automationId: 'a' })('k', 'Q');
    assert.deepEqual(r, { answered: false, choice: null, askId: 'ask-1-abcdef01', reason: status });
  }
});

test('channel refusals return answered:false with the server reason, never throw', async () => {
  for (const [status, reason] of [[503, 'telegram-disabled'], [403, 'blocked'], [429, 'too-many-pending'], [502, 'send-failed']]) {
    const d = fakeDashboard([json(status, { reason, error: 'x' })]);
    const r = await createAsk({ dashboardBaseUrl: 'http://dash', fetchImpl: d.fetchImpl, automationId: 'a' })('k', 'Q');
    assert.deepEqual(r, { answered: false, choice: null, reason });
  }
});

test('unreachable dashboard and a lost connection are named reasons', async () => {
  const down = fakeDashboard([new Error('ECONNREFUSED')]);
  assert.deepEqual(await createAsk({ dashboardBaseUrl: 'http://dash', fetchImpl: down.fetchImpl, automationId: 'a' })('k', 'Q'),
    { answered: false, choice: null, reason: 'dashboard-unreachable' });
  const lost = fakeDashboard([json(201, { ask: PENDING }), new Error('socket hang up')]);
  assert.deepEqual(await createAsk({ dashboardBaseUrl: 'http://dash', fetchImpl: lost.fetchImpl, automationId: 'a' })('k', 'Q'),
    { answered: false, choice: null, askId: 'ask-1-abcdef01', reason: 'dashboard-connection-lost' });
});

test('bad arguments throw: empty key, empty question, and a 400 from the server', async () => {
  const d = fakeDashboard([json(400, { reason: 'invalid', error: 'choices must be an array of 1..8 items' })]);
  const ask = createAsk({ dashboardBaseUrl: 'http://dash', fetchImpl: d.fetchImpl, automationId: 'a' });
  await assert.rejects(ask('', 'Q'), /key/);
  await assert.rejects(ask('k', ''), /question/);
  await assert.rejects(ask('k', 'Q', { choices: [] }), /1\.\.8/);
});

function liveCaps(declared, fetchImpl) {
  return createAutomationCapabilities({
    codeRoot: CODE_ROOT,
    dataRoot: os.tmpdir(), configDir: os.tmpdir(), stableDir: path.join(os.tmpdir(), 'ask-cap-unused'),
    account: null, declared: new Set(declared), automationId: 'demo',
    dashboardBaseUrl: 'http://dash', fetchImpl,
  });
}

test('UNDECLARED ask is refused by the enforcer, naming "ask"; nothing is posted', async () => {
  const d = fakeDashboard([json(201, { ask: PENDING })]);
  await assert.rejects(liveCaps(['notify'], d.fetchImpl).ask('k', 'Q'), /performed "ask", which it does not declare/);
  assert.equal(d.calls.length, 0);
});

test('DECLARED ask goes through the live capability', async () => {
  const d = fakeDashboard([json(201, { ask: { ...PENDING, status: 'answered', answer: { value: 'approve', label: 'Approve' } } })]);
  const r = await liveCaps(['ask'], d.fetchImpl).ask('k', 'Q');
  assert.equal(r.choice, 'approve');
  assert.equal(JSON.parse(d.calls[0].init.body).key, 'demo:k');
});

test('preview: no message, answered:false reason preview, journal lists the ask', async () => {
  const { caps, journal } = createPreviewCapabilities({ codeRoot: CODE_ROOT, account: null, declared: new Set(['ask']), automationId: 'demo' });
  assert.deepEqual(await caps.ask('k', 'Deploy?'), { answered: false, choice: null, reason: 'preview' });
  assert.equal(journal.asks.length, 1);
  assert.equal(journal.asks[0].question, 'Deploy?');
  const out = renderPreview({ definition: { id: 'demo', label: 'Demo' }, run: { outcomes: {}, routedFailures: {}, executed: [] }, journal, event: { id: 'e1' }, nodeOrder: [], ms: 1 });
  assert.match(out, /would ASK {2}k/);
  const undeclared = createPreviewCapabilities({ codeRoot: CODE_ROOT, account: null, declared: new Set(), automationId: 'demo' });
  await assert.rejects(undeclared.caps.ask('k', 'Q'), /"ask"/);
});

test('retry: ask is repeat-safe (the server dedupes on the key)', () => {
  assert.equal(repeatUnsafeAction('ask'), null);
});

test('define.ts: "ask" is a bare capability name', () => {
  assert.equal(malformedAction('ask'), null);
});

test('plan: an automation that declares ask says it messages and WAITS', () => {
  const asker = defineAutomation({
    id: 'asker', label: 'Asker', uses: ['ask'],
    build: () => workflow('asker', 'Asker', [trigger('t'), step('s', { after: ['t'] }, async () => 1)]),
  });
  const plan = buildPlan({ definition: asker, workflow: asker.build(planningCapabilities({ account: null })), file: 'x.ts' });
  assert.equal(plan.asks, true);
  const out = renderPlan(plan);
  assert.match(out, /ASK {4}you on Telegram with buttons and WAIT/);
  assert.doesNotMatch(out, /message you: it does not declare/);
});

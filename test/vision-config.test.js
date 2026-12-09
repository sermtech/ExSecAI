/**
 * Tests for the Live Assist vision-stage cascade.
 *
 * The reasoning model and the vision model are configured INDEPENDENTLY,
 * because this machine's default reasoning model (`zen_bridge/big-pickle`) is
 * declared `input: ["text"]` and cannot see. The cascade decides which harness
 * and model read a screen frame, without touching the reasoning session.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeVisionConfig,
  validateVisionConfig,
  resolveVisionConfig,
  planScreenAttachment,
} from '../scripts/dashboard/server/lib/vision-config.js';

// --- normalize -------------------------------------------------------------

test('normalize: absent, empty and null all mean "inherit"', () => {
  assert.deepEqual(normalizeVisionConfig(undefined), { harness: null, model: null, timeoutMs: null });
  assert.deepEqual(normalizeVisionConfig(null), { harness: null, model: null, timeoutMs: null });
  assert.deepEqual(normalizeVisionConfig({}), { harness: null, model: null, timeoutMs: null });
  assert.deepEqual(normalizeVisionConfig({ harness: null, model: null }), { harness: null, model: null, timeoutMs: null });
});

test('normalize: a blank or whitespace-only string is null, never a value', () => {
  // The council cascade shipped with this exact bug: `??` does not treat '' as
  // nullish, so an empty model won its tier, then failed a truthiness check
  // downstream and silently skipped the tier below while the UI named it.
  assert.deepEqual(normalizeVisionConfig({ harness: '', model: '   ' }), { harness: null, model: null, timeoutMs: null });
});

test('normalize: real values are trimmed and kept', () => {
  assert.deepEqual(
    normalizeVisionConfig({ harness: ' claude-code ', model: ' claude-haiku-4-5 ' }),
    { harness: 'claude-code', model: 'claude-haiku-4-5', timeoutMs: null },
  );
});

// --- validate --------------------------------------------------------------

test('validate: accepts the two real harnesses and null', () => {
  assert.equal(validateVisionConfig({ harness: 'pi', model: null }), null);
  assert.equal(validateVisionConfig({ harness: 'claude-code', model: 'x' }), null);
  assert.equal(validateVisionConfig({ harness: null, model: null }), null);
  assert.equal(validateVisionConfig(undefined), null);
});

test('validate: an unknown harness is refused BY NAME', () => {
  const err = validateVisionConfig({ harness: 'claude' });
  assert.match(err, /claude/, 'the message must name the offending value');
  assert.match(err, /pi/);
  // 'claude' is the councils' spelling and the exact value an agent PUT into
  // chat_backend on 2026-08-02, where it persisted and was silently ignored.
});

test('validate: refuses a non-object and non-string fields', () => {
  assert.match(validateVisionConfig('pi'), /object/);
  assert.match(validateVisionConfig({ harness: 'pi', model: 7 }), /model/);
});

// --- resolve ---------------------------------------------------------------

const settingsWith = (v) => ({ live_assist_vision: v });

test('resolve: nothing configured anywhere means NO vision stage', () => {
  assert.equal(resolveVisionConfig({}, {}), null);
  assert.equal(resolveVisionConfig({}, settingsWith({ harness: null, model: null })), null);
});

test('resolve: the harness is the on switch, not the model', () => {
  // A model alone cannot route anywhere, and claude-code legitimately takes a
  // null model (the subscription default), so the harness decides.
  assert.equal(resolveVisionConfig({}, settingsWith({ model: 'some-model' })), null);
  assert.deepEqual(
    resolveVisionConfig({}, settingsWith({ harness: 'claude-code' })),
    { harness: 'claude-code', model: null, timeoutMs: undefined },
  );
});

test('resolve: settings supply the default', () => {
  assert.deepEqual(
    resolveVisionConfig({}, settingsWith({ harness: 'pi', model: 'mimo-v2.5-free' })),
    { harness: 'pi', model: 'mimo-v2.5-free', timeoutMs: undefined },
  );
});

test('resolve: a session pin beats settings, field by field', () => {
  const settings = settingsWith({ harness: 'pi', model: 'mimo-v2.5-free' });
  assert.deepEqual(
    resolveVisionConfig({ vision: { harness: 'claude-code', model: 'claude-haiku-4-5' } }, settings),
    { harness: 'claude-code', model: 'claude-haiku-4-5', timeoutMs: undefined },
  );
  // Each field inherits on its own -- pinning only the harness keeps the
  // settings model, which is what "null means inherit" has to mean per field.
  assert.deepEqual(
    resolveVisionConfig({ vision: { harness: 'claude-code' } }, settings),
    { harness: 'claude-code', model: 'mimo-v2.5-free', timeoutMs: undefined },
  );
  assert.deepEqual(
    resolveVisionConfig({ vision: { model: 'qwen/qwen3.6-plus:free' } }, settings),
    { harness: 'pi', model: 'qwen/qwen3.6-plus:free', timeoutMs: undefined },
  );
});

test('resolve: a blank session value inherits rather than winning its tier', () => {
  assert.deepEqual(
    resolveVisionConfig({ vision: { harness: '', model: '' } }, settingsWith({ harness: 'pi', model: 'm' })),
    { harness: 'pi', model: 'm', timeoutMs: undefined },
  );
});

test('resolve: an invalid harness throws rather than silently disabling vision', () => {
  // Returning null here would look identical to "no vision configured", and the
  // user would see a reasoning-only answer with no indication their setting was
  // ignored. Fail fast instead.
  assert.throws(() => resolveVisionConfig({ vision: { harness: 'gpt' } }, {}), /gpt/);
});

// ---------------------------------------------------------------------------
// planScreenAttachment -- how a chunk's frames reach the model, decided as one
// pure function so every branch is checkable without a model, a socket or a
// session. It is the only place that knows the three outcomes exist.
// ---------------------------------------------------------------------------

const SEEING = { input: ['text', 'image'] };
const BLIND = { input: ['text'] };

test('plan: no frames means nothing changes about the turn', () => {
  assert.deepEqual(planScreenAttachment({ frames: [], vision: null, reasoningModel: BLIND }), { mode: 'none' });
});

test('plan: a configured vision stage wins even when the reasoning model can see', () => {
  // An explicit setting is a decision, not a hint. Silently bypassing it because
  // the reasoning model happens to be vision-capable would make the setting
  // untestable from the outside.
  const plan = planScreenAttachment({
    frames: [{}], vision: { harness: 'claude-code', model: null }, reasoningModel: SEEING,
  });
  assert.equal(plan.mode, 'vision');
});

test('plan: with no vision stage, a seeing reasoning model gets the frames directly', () => {
  assert.deepEqual(
    planScreenAttachment({ frames: [{}], vision: null, reasoningModel: SEEING }),
    { mode: 'direct' },
  );
});

test('plan: a blind reasoning model and no vision stage is REFUSED, loudly', () => {
  // This is the shipped default on this machine (zen_bridge/big-pickle is
  // input:["text"]). The Pi SDK strips the images and the agent answers as
  // though the screen were blank, which is worse than an error: it is a
  // confident answer about something nobody looked at.
  const plan = planScreenAttachment({
    frames: [{}], vision: null, reasoningModel: BLIND, reasoningModelSpec: 'zen_bridge/big-pickle',
  });
  assert.equal(plan.mode, 'refuse');
  assert.match(plan.error, /big-pickle/);
  assert.match(plan.error, /vision/i);
});

test('plan: an unknown reasoning model is refused too, not assumed capable', () => {
  // A model we cannot look up might be blind, and guessing "probably fine"
  // reintroduces exactly the silent failure this guard exists for.
  const plan = planScreenAttachment({ frames: [{}], vision: null, reasoningModel: null });
  assert.equal(plan.mode, 'refuse');
});

// ---------------------------------------------------------------------------
// timeoutMs. A LOCAL model is legitimately slower than a hosted one --
// Qwen3-VL-8B on this box measured 51s and 315s across two runs, against a
// claude-code read at 13s -- so the 60s default cannot be the only option.
// It is bounded ABOVE by the 90s the Live Assist queue allows for a whole
// chunk: a reader permitted to outlive that takes the reasoning turn with it.
// ---------------------------------------------------------------------------

test('resolve: timeoutMs cascades like the other fields', () => {
  assert.equal(
    resolveVisionConfig({}, settingsWith({ harness: 'pi', timeoutMs: 80000 })).timeoutMs,
    80000,
  );
  assert.deepEqual(
    resolveVisionConfig({ vision: { timeoutMs: 20000 } }, settingsWith({ harness: 'pi', timeoutMs: 80000 })).timeoutMs,
    20000,
  );
});

test('resolve: an unset timeout stays undefined so the reader keeps its own default', () => {
  assert.equal(resolveVisionConfig({}, settingsWith({ harness: 'pi' })).timeoutMs, undefined);
});

test('validate: a timeout must be a number, and minutes are legal', () => {
  // A local model on a loaded consumer GPU takes MINUTES, not seconds: measured
  // on this box, Ornith 9B took 139.8s and Qwen3-VL-8B 315.7s on the same
  // screen. A ceiling tuned for hosted models makes local unusable by
  // construction, so the bound is generous and the operator owns the choice.
  assert.equal(validateVisionConfig({ harness: 'pi', timeoutMs: 300000 }), null);
  assert.equal(validateVisionConfig({ harness: 'pi', timeoutMs: 600000 }), null);
  assert.match(validateVisionConfig({ harness: 'pi', timeoutMs: 'soon' }), /timeoutMs/);
  assert.match(validateVisionConfig({ harness: 'pi', timeoutMs: 200 }), /timeoutMs/);
  assert.match(validateVisionConfig({ harness: 'pi', timeoutMs: 99_000_000 }), /timeoutMs/);
});

/**
 * Tests for `lib/screen-attach.js` -- the ONE decision about how attached
 * images reach a model, shared by every chat surface.
 *
 * Why this module exists: three surfaces accept images and each answered the
 * question differently. `chat.js` had an inline guard keyed on the backend
 * name; `live-assist-session.js#_readScreen` had a fuller one keyed on the
 * resolved model; and `workspace-agent-manager.js#prompt` had NONE AT ALL, so a
 * text-only pi model silently dropped every workspace image -- `pi-backend.js`
 * declares `capabilities: { images: true }`, which is true of the TRANSPORT and
 * says nothing about the model at the other end.
 *
 * The refusal is a THROW, not a return value. A returned error is a value a
 * caller can forget to read, and forgetting it reproduces exactly the silent
 * drop this module was written to end.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  planAndReadScreen,
  ScreenRefusedError,
  HARNESS_SEES_IMAGES,
} from '../scripts/dashboard/server/lib/screen-attach.js';

/** Two real registry shapes, so the fixtures cannot drift from the real ones. */
const SEEING = { id: 'bartowski/Ornith-1.0-9B-Q5_K_L-vision', input: ['text', 'image'] };
const BLIND = { id: 'bartowski/Ornith-1.0-9B-Q5_K_L', input: ['text'] };

const FRAME = { type: 'image', data: 'AAAA', mimeType: 'image/jpeg' };

/** A reader stub that records what it was asked and whether it was disposed. */
function makeReader({ describe, onDispose } = {}) {
  const calls = [];
  let disposed = 0;
  return {
    calls,
    get disposed() { return disposed; },
    factory: () => ({
      async describe(args) {
        calls.push(args);
        if (describe) return describe(args);
        return 'a description of the screen';
      },
      async dispose() {
        disposed++;
        onDispose?.();
      },
    }),
  };
}

/** Everything a call needs, with the seeing model and the pi harness. */
function base(overrides = {}) {
  return {
    projectRoot: '/nowhere',
    images: [FRAME],
    question: 'what is this error?',
    harness: 'pi',
    reasoningModelSpec: 'llama-swap/bartowski/Ornith-1.0-9B-Q5_K_L-vision',
    vision: null,
    resolveModel: () => SEEING,
    createReader: () => { throw new Error('createReader must not be called'); },
    ...overrides,
  };
}

// --- no images -------------------------------------------------------------

test('no images is "none": no model is resolved and no reader is built', async () => {
  let resolved = 0;
  for (const images of [undefined, null, []]) {
    const out = await planAndReadScreen(base({
      images,
      resolveModel: () => { resolved++; return BLIND; },
    }));
    assert.deepEqual(out, { mode: 'none', onScreen: null, images: [] });
  }
  // A blind model with no images must never refuse -- that would break every
  // ordinary text turn on a text-only model, which is most turns.
  assert.equal(resolved, 0, 'the model must not even be looked up when there are no images');
});

// --- direct ----------------------------------------------------------------

test('a model that lists "image" gets the frames directly, unchanged', async () => {
  const out = await planAndReadScreen(base());
  assert.equal(out.mode, 'direct');
  assert.equal(out.onScreen, null);
  assert.deepEqual(out.images, [FRAME]);
});

// --- refuse ----------------------------------------------------------------

test('a text-only model REFUSES, naming the model, instead of dropping the image', async () => {
  const err = await assert.rejects(
    () => planAndReadScreen(base({
      reasoningModelSpec: 'llama-swap/bartowski/Ornith-1.0-9B-Q5_K_L',
      resolveModel: () => BLIND,
    })),
    ScreenRefusedError,
  ).then(() => null).catch((e) => e);
  assert.equal(err, null);

  // And the message has to name the offending model, or the user cannot act on
  // it: "images do not work" is not a fixable report.
  await planAndReadScreen(base({
    reasoningModelSpec: 'llama-swap/bartowski/Ornith-1.0-9B-Q5_K_L',
    resolveModel: () => BLIND,
  })).then(
    () => assert.fail('expected a refusal'),
    (e) => {
      assert.ok(e instanceof ScreenRefusedError);
      assert.match(e.message, /Ornith-1\.0-9B-Q5_K_L/);
    },
  );
});

test('a model spec that does not resolve counts as BLIND, not as "probably fine"', async () => {
  // chat.js used to pass here: it refused only when the lookup SUCCEEDED and
  // said text-only, so an unresolvable spec fell through and the image was
  // dropped in silence. Guessing reintroduces the failure the guard exists for.
  await planAndReadScreen(base({ resolveModel: () => null })).then(
    () => assert.fail('expected a refusal for an unresolvable model'),
    (e) => assert.ok(e instanceof ScreenRefusedError),
  );
});

test('a model with no input list counts as blind', async () => {
  await planAndReadScreen(base({ resolveModel: () => ({ id: 'x' }) })).then(
    () => assert.fail('expected a refusal'),
    (e) => assert.ok(e instanceof ScreenRefusedError),
  );
});

test('the refusal names the SURFACE the user is actually on', async () => {
  // The shared message used to be hardcoded to "The Live Assist model ... Set a
  // vision harness in Settings (live_assist_vision)" -- advice that is simply
  // false on the chat and workspace surfaces, which have no such setting in
  // this phase. Stale prose is this repo's most expensive recurring defect;
  // a message must not name a screen the reader is not looking at.
  const cases = [
    ['chat', /chat model/i, /Live Assist/],
    ['workspace', /workspace agent model/i, /Live Assist/],
  ];
  for (const [surface, expect, forbid] of cases) {
    await planAndReadScreen(base({ resolveModel: () => BLIND, surface })).then(
      () => assert.fail('expected a refusal'),
      (e) => {
        assert.match(e.message, expect);
        assert.doesNotMatch(e.message, forbid, surface + ' must not mention another surface');
        assert.doesNotMatch(e.message, /live_assist_vision/, surface + ' has no such setting');
      },
    );
  }
});

test('the default surface keeps the Live Assist wording byte-identical', async () => {
  await planAndReadScreen(base({ resolveModel: () => BLIND })).then(
    () => assert.fail('expected a refusal'),
    (e) => assert.equal(
      e.message,
      'The Live Assist model (llama-swap/bartowski/Ornith-1.0-9B-Q5_K_L-vision) cannot see images, '
      + 'and no vision harness is configured, so the screen would be silently dropped. '
      + 'Set a vision harness and model in Settings (live_assist_vision), or choose a vision-capable model.',
    ),
  );
});

// --- harness that always sees ----------------------------------------------

test('claude-code sees images whatever the registry says, and is never looked up', async () => {
  // The Claude CLI drives models that are not in our registry at all, so a
  // registry miss there is a fact about the registry, not about the model.
  // This is the ONE copy of that assumption; chat.js used to hold its own.
  assert.ok(HARNESS_SEES_IMAGES.has('claude-code'));
  const out = await planAndReadScreen(base({
    harness: 'claude-code',
    reasoningModelSpec: null,
    resolveModel: () => { throw new Error('resolveModel must not be called for claude-code'); },
  }));
  assert.equal(out.mode, 'direct');
  assert.deepEqual(out.images, [FRAME]);
});

// --- vision stage ----------------------------------------------------------

test('a configured vision stage reads the frames and returns prose, not pixels', async () => {
  const reader = makeReader({ describe: () => 'A stack trace: TypeError at line 42.' });
  const out = await planAndReadScreen(base({
    vision: { harness: 'claude-code', model: null },
    createReader: reader.factory,
    resolveModel: () => BLIND,          // the reasoner is blind; that is the point
  }));
  assert.equal(out.mode, 'vision');
  assert.equal(out.onScreen, 'A stack trace: TypeError at line 42.');
  assert.deepEqual(out.images, [], 'pixels must NOT also be attached -- the reasoner is blind');
  assert.equal(reader.calls.length, 1);
  assert.deepEqual(reader.calls[0].frames, [FRAME]);
  assert.equal(reader.calls[0].question, 'what is this error?');
});

test('an explicit vision stage runs even when the reasoning model could have seen', async () => {
  // A setting is a decision, not a hint. Bypassing it because the reasoner
  // happens to be vision-capable makes the setting unobservable from outside.
  const reader = makeReader();
  const out = await planAndReadScreen(base({
    vision: { harness: 'pi', model: 'some/vision-model' },
    createReader: reader.factory,
    resolveModel: () => SEEING,
  }));
  assert.equal(out.mode, 'vision');
  assert.equal(reader.calls.length, 1);
});

test('the prior description is carried to the reader so it can report CHANGE', async () => {
  const reader = makeReader();
  await planAndReadScreen(base({
    vision: { harness: 'pi', model: 'm' },
    createReader: reader.factory,
    priorDescription: 'previously: an empty editor',
  }));
  assert.equal(reader.calls[0].priorDescription, 'previously: an empty editor');
});

test('the reader is disposed even when the read throws', async () => {
  // A reader holds a live agent session or a spawned CLI child. Leaking one per
  // failed turn is how a long session ends up with a fleet of orphans.
  const reader = makeReader({ describe: () => { throw new Error('vision model exploded'); } });
  await planAndReadScreen(base({
    vision: { harness: 'pi', model: 'm' },
    createReader: reader.factory,
  })).then(
    () => assert.fail('expected the read to propagate'),
    (e) => assert.match(e.message, /vision model exploded/),
  );
  assert.equal(reader.disposed, 1, 'the reader must be disposed on the failure path too');
});

test('the reader is disposed on the success path', async () => {
  const reader = makeReader();
  await planAndReadScreen(base({ vision: { harness: 'pi', model: 'm' }, createReader: reader.factory }));
  assert.equal(reader.disposed, 1);
});

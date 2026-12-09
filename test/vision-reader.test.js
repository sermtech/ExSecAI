/**
 * The vision reader: the stage that turns screen frames into TEXT for a
 * reasoning model that may not be able to see.
 *
 * Two harnesses behind one interface. Both are READ-ONLY by construction, for
 * the reason `capture-agent.js` records: a pass that looks at someone else's
 * screen must not be able to act on what it sees. On the pi side that takes
 * `tools: []` AND `sharedTools: false`; on the claude side `restrictTools:
 * 'none'` (which also pins the MCP surface) and no mcpConfigPath.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createVisionReader, buildVisionPrompt } from '../scripts/dashboard/server/lib/vision-reader.js';

const FRAME = { type: 'image', data: 'QUJD', mimeType: 'image/jpeg' };

/**
 * A fake Pi SDK session, shaped from a real event trace captured on this
 * machine 2026-08-04: streaming providers emit `message_update` text deltas,
 * and EVERY provider ends the turn with `turn_end` carrying the finished
 * message (content blocks, stopReason, errorMessage).
 */
function fakePiSession(text, { content, stopReason, errorMessage } = {}) {
  const handlers = new Set();
  return {
    prompts: [],
    subscribe(h) { handlers.add(h); return () => handlers.delete(h); },
    async prompt(promptText, opts) {
      this.prompts.push({ promptText, opts });
      const message = {
        role: 'assistant',
        content: content ?? (text ? [{ type: 'text', text }] : []),
        stopReason: stopReason ?? 'stop',
        errorMessage,
      };
      for (const h of handlers) {
        if (text && !stopReason) {
          h({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', textDelta: text } });
        }
        h({ type: 'turn_end', message });
      }
    },
  };
}

function piDeps(text, capture = {}) {
  return {
    _bootstrapAgentSession: async (projectRoot, opts) => {
      capture.projectRoot = projectRoot;
      capture.opts = opts;
      capture.session = fakePiSession(text);
      return { session: capture.session };
    },
  };
}

/** A fake claude backend that answers with `text` on the next prompt. */
function claudeDeps(text, capture = {}) {
  capture.built = [];
  return {
    _makeClaude: (args) => {
      capture.built.push(args);
      const handlers = new Set();
      const backend = {
        disposed: false,
        subscribe(h) { handlers.add(h); return () => handlers.delete(h); },
        async prompt(input) {
          capture.lastPrompt = input;
          for (const h of handlers) h({ type: 'turn_end', text });
        },
        async dispose() { backend.disposed = true; },
      };
      capture.last = backend;
      return backend;
    },
  };
}

// --- prompt ----------------------------------------------------------------

test('the prompt asks what bears on the QUESTION, and carries it verbatim', () => {
  const p = buildVisionPrompt({ question: 'why does this test fail', frameCount: 2 });
  assert.match(p, /why does this test fail/);
  // A bare "describe this screen" produces unusable prose; the whole value of
  // the stage is that it reads for a purpose.
  assert.doesNotMatch(p, /^describe the screen/i);
});

test('the prompt carries prior context only when there is some', () => {
  const withPrior = buildVisionPrompt({ question: 'q', frameCount: 1, priorDescription: 'a login form' });
  assert.match(withPrior, /a login form/);
  const without = buildVisionPrompt({ question: 'q', frameCount: 1 });
  assert.doesNotMatch(without, /Earlier/i);
});

// --- pi harness ------------------------------------------------------------

test('pi: the reader is read-only, which takes BOTH flags', async () => {
  const cap = {};
  const reader = createVisionReader('/proj', { harness: 'pi', model: 'mimo-v2.5-free' }, piDeps('a chart', cap));
  await reader.describe({ frames: [FRAME], question: 'what is this' });
  assert.deepEqual(cap.opts.tools, [], 'no coding tools');
  assert.equal(cap.opts.sharedTools, false, 'and no memory/task writers either');
  assert.equal(cap.opts.modelSpec, 'mimo-v2.5-free');
  assert.equal(cap.projectRoot, '/proj');
});

test('pi: frames ride PromptOptions.images and the text comes back', async () => {
  const cap = {};
  const reader = createVisionReader('/proj', { harness: 'pi', model: null }, piDeps('a bar chart', cap));
  const out = await reader.describe({ frames: [FRAME], question: 'what is this' });
  assert.equal(out, 'a bar chart');
  assert.deepEqual(cap.session.prompts[0].opts.images, [FRAME]);
});

test('pi: a fresh session per call, so nothing accumulates', async () => {
  const sessions = [];
  const deps = {
    _bootstrapAgentSession: async () => {
      const s = fakePiSession('x');
      sessions.push(s);
      return { session: s };
    },
  };
  const reader = createVisionReader('/proj', { harness: 'pi', model: null }, deps);
  await reader.describe({ frames: [FRAME], question: 'a' });
  await reader.describe({ frames: [FRAME], question: 'b' });
  assert.equal(sessions.length, 2);
});

// --- claude harness --------------------------------------------------------

test('claude: built read-only, stateless, with no MCP bridge', async () => {
  const cap = {};
  const reader = createVisionReader('/proj', { harness: 'claude-code', model: 'claude-haiku-4-5' }, claudeDeps('a form', cap));
  await reader.describe({ frames: [FRAME], question: 'what is this' });
  const args = cap.built[0];
  assert.equal(args.restrictTools, 'none');
  assert.equal(args.stateless, true);
  assert.ok(!args.mcpConfigPath, 'restrictTools + mcpConfigPath would throw, and the bridge holds writers');
  assert.equal(args.model, 'claude-haiku-4-5');
});

test('claude: runs in a neutral cwd, not the project', async () => {
  const cap = {};
  const reader = createVisionReader('/proj', { harness: 'claude-code', model: null }, claudeDeps('x', cap));
  await reader.describe({ frames: [FRAME], question: 'q' });
  // The CLI auto-loads CLAUDE.md from its cwd; a describer should not inherit
  // the project's operating rules, and no flag suppresses that -- only cwd.
  assert.notEqual(cap.built[0].cwd, '/proj');
});

test('claude: frames reach the prompt and the answer comes back', async () => {
  const cap = {};
  const reader = createVisionReader('/proj', { harness: 'claude-code', model: null }, claudeDeps('a login form', cap));
  const out = await reader.describe({ frames: [FRAME], question: 'q' });
  assert.equal(out, 'a login form');
  assert.deepEqual(cap.lastPrompt.images, [FRAME]);
});

test('claude: a fresh backend per call, and the old one is disposed', async () => {
  const cap = {};
  const reader = createVisionReader('/proj', { harness: 'claude-code', model: null }, claudeDeps('x', cap));
  await reader.describe({ frames: [FRAME], question: 'a' });
  const first = cap.last;
  await reader.describe({ frames: [FRAME], question: 'b' });
  assert.equal(cap.built.length, 2);
  assert.equal(first.disposed, true, 'a reader that keeps its backend keeps its history');
});

// --- failure ---------------------------------------------------------------

test('an empty answer is a FAILURE, not an empty description', async () => {
  // Returning '' would be attached to the reasoning prompt as an "## On screen"
  // block saying nothing, and the reasoning model would answer confidently about
  // a screen nobody read.
  const reader = createVisionReader('/proj', { harness: 'pi', model: null }, piDeps('   '));
  await assert.rejects(() => reader.describe({ frames: [FRAME], question: 'q' }), /empty/i);
});

test('describe with no frames is a programming error, not a silent no-op', async () => {
  const reader = createVisionReader('/proj', { harness: 'pi', model: null }, piDeps('x'));
  await assert.rejects(() => reader.describe({ frames: [], question: 'q' }), /frame/i);
});

test('an unknown harness throws at construction', () => {
  assert.throws(() => createVisionReader('/proj', { harness: 'gpt', model: null }), /gpt/);
});

test('a model error surfaces rather than becoming a blank read', async () => {
  const deps = {
    _makeClaude: () => {
      const handlers = new Set();
      return {
        subscribe(h) { handlers.add(h); return () => handlers.delete(h); },
        async prompt() { for (const h of handlers) h({ type: 'error', error: 'model exploded' }); },
        async dispose() {},
      };
    },
  };
  const reader = createVisionReader('/proj', { harness: 'claude-code', model: null }, deps);
  await assert.rejects(() => reader.describe({ frames: [FRAME], question: 'q' }), /model exploded/);
});

// ---------------------------------------------------------------------------
// A TIMEOUT MUST KILL THE WORK, not just free the caller. Racing a timer
// against a promise abandons the loser: the claude child keeps running and
// billing with nobody watching, and at the 20s proactive floor the next trigger
// starts another one on top of it. This repo has shipped exactly this bug
// before -- interrupting a TTS answer abandoned only the stream while the
// worker ran the synthesis to completion, and one abandoned answer starved
// every following one.
// ---------------------------------------------------------------------------

test('claude: a timeout disposes the backend, so the child is killed', async () => {
  let disposed = false;
  const deps = {
    _makeClaude: () => ({
      subscribe() { return () => {}; },
      async prompt() { /* never answers */ },
      async dispose() { disposed = true; },
    }),
    timeoutMs: 30,
  };
  const reader = createVisionReader('/proj', { harness: 'claude-code', model: null }, deps);
  await assert.rejects(() => reader.describe({ frames: [FRAME], question: 'q' }), /timed out/i);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(disposed, true, 'an orphaned claude child keeps running and keeps billing');
});

test('pi: a timeout aborts and disposes the session', async () => {
  let aborted = false;
  let disposed = false;
  const deps = {
    _bootstrapAgentSession: async () => ({
      session: {
        subscribe() { return () => {}; },
        async prompt() { await new Promise(() => {}); },  // never settles
        abort() { aborted = true; },
        dispose() { disposed = true; },
      },
    }),
    timeoutMs: 30,
  };
  const reader = createVisionReader('/proj', { harness: 'pi', model: null }, deps);
  await assert.rejects(() => reader.describe({ frames: [FRAME], question: 'q' }), /timed out/i);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(aborted, true, 'the in-flight model request must be cancelled');
  assert.equal(disposed, true);
});

test('pi: a successful read disposes its session too', async () => {
  let disposed = false;
  const session = fakePiSession('a chart');
  session.dispose = () => { disposed = true; };
  const reader = createVisionReader('/proj', { harness: 'pi', model: null }, {
    _bootstrapAgentSession: async () => ({ session }),
  });
  await reader.describe({ frames: [FRAME], question: 'q' });
  assert.equal(disposed, true, 'one session per call means each one has to be let go');
});

// ---------------------------------------------------------------------------
// A provider ERROR must say what went wrong. Observed live 2026-08-04: pointing
// the pi harness at zen_bridge/mimo-v2.5-free returned no text at all, and the
// reader reported "returned an empty description" -- true, useless, and aimed
// at the wrong suspect. The real cause was sitting in the finished message:
// `stopReason: 'error'` with `Upstream HTTP 429 FreeUsageLimitError`, after the
// SDK had already retried three times. An error message that misdirects the
// next debugger costs more than no message.
// ---------------------------------------------------------------------------

test('pi: a provider error surfaces the provider\'s own reason', async () => {
  const deps = {
    _bootstrapAgentSession: async () => ({
      session: fakePiSession(null, {
        stopReason: 'error',
        errorMessage: 'Upstream HTTP 429: FreeUsageLimitError: Rate limit exceeded.',
      }),
    }),
  };
  const reader = createVisionReader('/proj', { harness: 'pi', model: 'mimo-v2.5-free' }, deps);
  await assert.rejects(
    () => reader.describe({ frames: [FRAME], question: 'q' }),
    /429|rate limit/i,
  );
});

test('pi: the finished message is the authoritative text, not just the deltas', async () => {
  // A non-streaming provider emits no text_delta at all; the answer only exists
  // on the finished message. Reading deltas alone loses the whole turn.
  const deps = {
    _bootstrapAgentSession: async () => ({
      session: fakePiSession(null, { content: [{ type: 'text', text: 'a spreadsheet' }] }),
    }),
  };
  const reader = createVisionReader('/proj', { harness: 'pi', model: null }, deps);
  assert.equal(await reader.describe({ frames: [FRAME], question: 'q' }), 'a spreadsheet');
});

test('the reader honours a configured timeout, since a local model is slower', async () => {
  const deps = {
    _makeClaude: () => ({
      subscribe() { return () => {}; },
      async prompt() { /* never answers */ },
      async dispose() {},
    }),
  };
  const reader = createVisionReader('/proj', { harness: 'claude-code', model: null, timeoutMs: 40 }, deps);
  const startedAt = Date.now();
  await assert.rejects(() => reader.describe({ frames: [FRAME], question: 'q' }), /timed out after 40ms/);
  assert.ok(Date.now() - startedAt < 5000, 'it used the configured 40ms, not the 60s default');
});

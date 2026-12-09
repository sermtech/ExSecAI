/**
 * council-verdict.test.js -- the verdict synthesizer must JUDGE the transcript,
 * not do agentic work. It boots a fresh agent session, and that session must
 * carry ZERO tools: a stored verdict on disk once began "I'll start by checking
 * the TMP directory exists, then build the documentation package...", i.e. the
 * judge went off and used its coding tools instead of writing a verdict.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import { synthesizeVerdict } from '../scripts/dashboard/server/lib/council/council-verdict.js';

/** A fake bootstrap: records the options it was handed, returns a scripted session. */
function fakeBootstrap(reply = '## The call\nShip it.') {
  const calls = [];
  const prompts = [];
  const bootstrap = async (projectRoot, options) => {
    calls.push({ projectRoot, options });
    let listener = null;
    return {
      session: {
        subscribe: (cb) => { listener = cb; return () => { listener = null; }; },
        prompt: async (text) => {
          prompts.push(text);
          listener?.({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', textDelta: reply } });
        },
        dispose: () => {},
      },
    };
  };
  return { bootstrap, calls, prompts };
}

const council = { id: 'c1', question: 'Should we ship on Friday?' };
const transcript = [
  { label: 'One', content: 'SEAT_ONE_SAID_THIS' },
  { label: 'Two', content: 'SEAT_TWO_SAID_THAT' },
];

test('the verdict session is constructed with an explicitly empty tool set', async () => {
  const f = fakeBootstrap();
  await synthesizeVerdict('/root', council, transcript, { bootstrap: f.bootstrap });
  assert.equal(f.calls.length, 1, 'bootstrapped exactly once');
  assert.deepEqual(f.calls[0].options.tools, [], 'no tools at all -- a judge does not act');
  assert.equal(f.calls[0].projectRoot, '/root');
  assert.equal(f.calls[0].options.sessionMode, 'create');
});

test('the prompt carries the question and the full transcript', async () => {
  const f = fakeBootstrap();
  await synthesizeVerdict('/root', council, transcript, { bootstrap: f.bootstrap });
  assert.equal(f.prompts.length, 1);
  assert.match(f.prompts[0], /Should we ship on Friday\?/);
  assert.match(f.prompts[0], /One: SEAT_ONE_SAID_THIS/);
  assert.match(f.prompts[0], /Two: SEAT_TWO_SAID_THAT/);
});

test('returns the streamed markdown, trimmed', async () => {
  const f = fakeBootstrap('  ## The call\nShip it.  ');
  const out = await synthesizeVerdict('/root', council, transcript, { bootstrap: f.bootstrap });
  assert.deepEqual(out, { markdown: '## The call\nShip it.' });
});

test('empty output fails fast', async () => {
  const f = fakeBootstrap('   ');
  await assert.rejects(
    () => synthesizeVerdict('/root', council, transcript, { bootstrap: f.bootstrap }),
    /produced no output/,
  );
});

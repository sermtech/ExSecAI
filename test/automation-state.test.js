/**
 * `state` -- the cross-run cursor four of the owner's tasks hand-roll in prose.
 *
 * `ambient-watch`, `commitment-scan`, `wl2-summarize-next` and
 * `pinterest-pin-from-queue` each ask a model to keep a Markdown `STATE.md`
 * accurate across runs. This is that as data, and the tests that matter are the
 * FAIL-FAST ones: a cursor that silently reads as empty re-notifies everything it
 * has ever seen, which is the exact failure a dedup ledger exists to prevent.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { STATE_FILE, createState } from '../scripts/supervisor/automation-state.js';

function seed(t, contents = null) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'auto-state-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const stateFile = path.join(dir, STATE_FILE);
  if (contents !== null) fs.writeFileSync(stateFile, contents, 'utf8');
  return { dir, stateFile, state: createState({ stateFile }) };
}

test('the first run reads an empty object, not an error', async (t) => {
  const { state } = seed(t);
  assert.deepEqual(await state.read(), {});
});

test('what one run writes, the next run reads', async (t) => {
  const { state, stateFile } = seed(t);
  await state.write({ seen: ['a', 'b'], consecutiveFailures: 2 });
  assert.deepEqual(await createState({ stateFile }).read(), { seen: ['a', 'b'], consecutiveFailures: 2 });
});

test('a write leaves no temporary file behind', async (t) => {
  // `atomicWrite` renames over the target; a leftover `.tmp.<pid>` beside it would
  // mean the rename never happened and the read is coming from somewhere else.
  const { state, dir } = seed(t);
  await state.write({ x: 1 });
  assert.deepEqual(fs.readdirSync(dir), [STATE_FILE]);
});

test('an UNPARSEABLE state file throws and names the file', async (t) => {
  // Fail fast. Returning {} here is how a rate limiter forgets it has already
  // notified and a dedup ledger re-surfaces a month of email.
  const { state, stateFile } = seed(t, '{ this is not json');
  await assert.rejects(() => state.read(), (err) => (
    /is not readable JSON/.test(err.message) && err.message.includes(stateFile)
  ));
});

test('a state file that is not an object throws rather than being used', async (t) => {
  for (const bad of ['[1,2,3]', '"hello"', 'null', '7']) {
    const { state } = seed(t, bad);
    await assert.rejects(() => state.read(), /must hold a JSON object/, `accepted ${bad}`);
  }
});

test('writing anything but a plain object is refused at the call site', async (t) => {
  const { state } = seed(t);
  for (const bad of [null, undefined, 'text', 7, ['a']]) {
    await assert.rejects(() => state.write(bad), /state.write needs a plain object/,
      `accepted ${JSON.stringify(bad ?? null)}`);
  }
});

test('the file is human-readable JSON, because a person will read it', async (t) => {
  const { state, stateFile } = seed(t);
  await state.write({ cursor: 18 });
  assert.equal(fs.readFileSync(stateFile, 'utf8'), '{\n  "cursor": 18\n}\n');
});

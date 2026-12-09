import { test } from 'node:test';
import assert from 'node:assert';
import { AGENT_HARNESSES, legalHarnessesText } from '../scripts/core/agent-harness.js';
import { HARNESS_MODEL_CATALOG, harnessModelError } from '../scripts/core/model-catalog.js';
import { CHAT_BACKENDS } from '../scripts/dashboard/server/lib/chat-backends.js';

// Harness and model belong to each chat, not an agent (owner 2026-11-17): the
// agent-level resolver and its tests are gone with it.

test('the harness list has ONE definition site', () => {
  // A second copy is how the 2026-08-02 incident happened: a chat_backend of
  // 'claude' persisted through one validator and was coerced by the live lane.
  assert.strictEqual(CHAT_BACKENDS, AGENT_HARNESSES);
});

test('legalHarnessesText names every harness, built from the list', () => {
  assert.equal(legalHarnessesText(), AGENT_HARNESSES.map((h) => `"${h}"`).join(' or '));
});

test('the model catalog says, for EVERY harness, whether it can check that harness\'s model names', () => {
  // A new harness must declare its catalog (or that it has none) before chat_control can
  // validate a model for it; harnessModelError throws for a harness with no entry.
  assert.deepEqual(Object.keys(HARNESS_MODEL_CATALOG).sort(), [...AGENT_HARNESSES].sort());
  assert.throws(() => harnessModelError('opencode', 'x'), /no entry for harness "opencode"/);
});

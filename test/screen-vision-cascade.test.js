/**
 * The `screen_vision` tier -- Phase B.
 *
 * Live Assist got a vision stage first, under the key `live_assist_vision`,
 * because it was the only surface with frames. Now the chat and workspace
 * composers can attach a screenshot too, and they need the same stage: a
 * reasoning model that cannot see is the COMMON case on this machine, and
 * without a reader those surfaces can only refuse.
 *
 * `screen_vision` is the every-surface key. `live_assist_vision` keeps working
 * FOREVER -- it is on disk in real data roots, and silently ignoring it would
 * turn a configured vision stage into no vision stage with nothing said.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  validateVisionConfig,
  resolveVisionConfig,
} from '../scripts/dashboard/server/lib/vision-config.js';

// --- the new tier ----------------------------------------------------------

test('screen_vision alone configures a stage', () => {
  const v = resolveVisionConfig({}, { screen_vision: { harness: 'pi', model: 'some/vision' } });
  assert.deepEqual(v, { harness: 'pi', model: 'some/vision', timeoutMs: undefined });
});

test('the legacy key keeps working on its own, unchanged', () => {
  // A real data root has this on disk today. Ignoring it would silently turn a
  // configured vision stage into none.
  const v = resolveVisionConfig({}, { live_assist_vision: { harness: 'claude-code', model: null } });
  assert.deepEqual(v, { harness: 'claude-code', model: null, timeoutMs: undefined });
});

test('screen_vision outranks live_assist_vision', () => {
  const v = resolveVisionConfig({}, {
    screen_vision: { harness: 'pi', model: 'new/model' },
    live_assist_vision: { harness: 'claude-code', model: 'old/model' },
  });
  assert.equal(v.harness, 'pi');
  assert.equal(v.model, 'new/model');
});

test('inherit is PER FIELD across the new tier, like every tier below it', () => {
  // The same convention session->global already uses. Pinning only the harness
  // must keep the model from the tier below.
  const v = resolveVisionConfig({}, {
    screen_vision: { harness: 'pi', model: null },
    live_assist_vision: { harness: 'claude-code', model: 'kept/model' },
  });
  assert.equal(v.harness, 'pi');
  assert.equal(v.model, 'kept/model');
});

test('a session config still outranks both settings tiers', () => {
  const v = resolveVisionConfig(
    { vision: { harness: 'claude-code' } },
    { screen_vision: { harness: 'pi', model: 'm' }, live_assist_vision: { harness: 'pi', model: 'x' } },
  );
  assert.equal(v.harness, 'claude-code');
  assert.equal(v.model, 'm', 'the model still comes from the highest tier that names one');
});

test('no key anywhere is still "off"', () => {
  assert.equal(resolveVisionConfig({}, {}), null);
  assert.equal(resolveVisionConfig({}, { screen_vision: { harness: null, model: null } }), null);
});

test('a blank harness in the new tier is not a value, so the tier below wins', () => {
  // `??` does not treat '' as nullish. The council cascade shipped exactly this
  // bug: an empty value won its tier, then failed a truthiness check below.
  const v = resolveVisionConfig({}, {
    screen_vision: { harness: '  ', model: '' },
    live_assist_vision: { harness: 'pi', model: 'real/model' },
  });
  assert.equal(v.harness, 'pi');
  assert.equal(v.model, 'real/model');
});

// --- validation names the key it was given ---------------------------------

test('validation reports the FIELD it was actually given', () => {
  // The messages used to hard-code "live_assist_vision", so a bad screen_vision
  // was reported against a key the user had not touched -- the same stale-prose
  // defect as the refusal text that sent a workspace user to a Live Assist
  // setting.
  const err = validateVisionConfig({ harness: 'claude' }, 'screen_vision');
  assert.match(err, /screen_vision\.harness/);
  assert.doesNotMatch(err, /live_assist_vision/);

  assert.match(validateVisionConfig(42, 'screen_vision'), /^screen_vision must be an object/);
  assert.match(validateVisionConfig({ model: 7 }, 'screen_vision'), /^screen_vision\.model/);
  assert.match(validateVisionConfig({ timeoutMs: 1 }, 'screen_vision'), /^screen_vision\.timeoutMs/);
});

test('the default field name is still the legacy key, so existing callers are unchanged', () => {
  assert.match(validateVisionConfig({ harness: 'claude' }), /live_assist_vision\.harness/);
});

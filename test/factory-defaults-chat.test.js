/**
 * The chat factory pipeline's DEFAULTS.
 *
 * `mergeFactoryConfig` defaulted multiagent, planning, evaluation and checkpoints to
 * TRUE, so a data root that never mentions them runs all four stages on every chat
 * prompt. Measured consequence: a prompt saying "reply with the word PONG" triggered
 * `[Planning] Level 2: TACTICAL step decomposition` and a subagent spawn, and real chat
 * turns ran 72-300s. Hands-free voice needs seconds, so the default is wrong for the
 * only caller.
 *
 * It IS the only caller: `mergeFactoryConfig` is used at `chat.js:263` and `:561` and
 * nowhere else, so this changes chat and not task execution.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mergeFactoryConfig } from '../scripts/supervisor/factory-pipeline.js';
import { createFactoryContext } from '../scripts/supervisor/factory-context.js';
import { readAdvancedSettings } from '../scripts/core/file-ops.js';

/**
 * The REAL lookup, over a root with no advanced-settings.json at all.
 *
 * The first version of this test stubbed `getAdvSetting` as `(_k, d) => d`, which made
 * it pass while the change under test was DEAD CODE: `readAdvancedSettings` is
 * `{...DEFAULT_SETTINGS, ...file}` (file-ops.js:15) and factory-context's getter is
 * `settings[key] !== undefined ? settings[key] : defaultValue` (factory-context.js:20),
 * so the fallback argument is never reached and only DEFAULT_SETTINGS decides. A test
 * that cannot fail for the real reason is not a test.
 */
function realGetter() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-defaults-'));
  return (key, fallback) => {
    const settings = readAdvancedSettings(root);
    return settings[key] !== undefined ? settings[key] : fallback;
  };
}

test('a settings object handed to mergeFactoryConfig gives the config the disk read gives', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-settings-'));
  fs.mkdirSync(path.join(root, 'CONFIG'));
  fs.writeFileSync(path.join(root, 'CONFIG', 'advanced-settings.json'), JSON.stringify({ factory_enable_pre_execution_planning: true }));
  const { getAdvSetting } = createFactoryContext(root);
  const fromDisk = mergeFactoryConfig({}, getAdvSetting);
  assert.equal(fromDisk.planning, true);
  assert.deepEqual(mergeFactoryConfig({}, getAdvSetting, readAdvancedSettings(root)), fromDisk);
});

/** Kept for the two override tests below, where the stub is the point. */
const unset = (_key, fallback) => fallback;

test('an unconfigured root runs NO model-calling factory stages on a chat turn', () => {
  const cfg = mergeFactoryConfig({}, realGetter());
  assert.equal(cfg.multiagent, false);
  assert.equal(cfg.planning, false);
  assert.equal(cfg.evaluation, false);
  assert.equal(cfg.checkpoints, false);
  // Skill Extract is not a model stage: a one-line hint, ON by default (skill-suggest.js).
  assert.equal(cfg.skill_extraction, true);
  assert.equal(cfg.model_per_role, false);
});

test('an explicit true still turns a stage on -- this is a default change, not a removal', () => {
  const on = (key, fallback) => (key === 'factory_enable_pre_execution_planning' ? true : fallback);
  assert.equal(mergeFactoryConfig({}, on).planning, true);
});

test('a per-session override still beats the default in both directions', () => {
  assert.equal(mergeFactoryConfig({ planning: true }, unset).planning, true);
  const allOn = (_k, _d) => true;
  assert.equal(mergeFactoryConfig({ planning: false }, allOn).planning, false);
});

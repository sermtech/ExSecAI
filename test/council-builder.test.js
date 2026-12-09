import { test } from 'node:test';
import assert from 'node:assert';
import { normalizeConfig, archetypesToPanel } from '../scripts/dashboard/server/lib/council/council-builder.js';

test('normalizeConfig: valid config passes through with defaults', () => {
  const c = normalizeConfig({ question: 'Pivot to B2C?', panel: [{ label: 'For' }, { label: 'Against' }] });
  assert.equal(c.question, 'Pivot to B2C?');
  assert.equal(c.name, 'Pivot to B2C?');
  assert.equal(c.workflow, 'full');
  assert.equal(c.panel.length, 2);
});

test('normalizeConfig: empty panel rejects (400)', () => {
  assert.throws(() => normalizeConfig({ question: 'Q', panel: [] }), /panel/i);
  assert.throws(() => normalizeConfig({ question: 'Q' }), /panel/i);
});

test('normalizeConfig: missing name and question rejects', () => {
  assert.throws(() => normalizeConfig({ panel: [{ label: 'A' }] }), /name or a question/i);
});

test('normalizeConfig: invalid backend enum rejects fail-fast', () => {
  assert.throws(() => normalizeConfig({ question: 'Q', panel: [{ label: 'A', backend: 'gpt' }] }), /invalid backend/i);
});

test('normalizeConfig: invalid tools enum rejects fail-fast', () => {
  assert.throws(() => normalizeConfig({ question: 'Q', panel: [{ label: 'A', tools: 'sudo' }] }), /invalid tools/i);
});

test('normalizeConfig: invalid workflow rejects', () => {
  assert.throws(() => normalizeConfig({ question: 'Q', panel: [{ label: 'A' }], workflow: 'freeforall' }), /invalid workflow/i);
});

test('normalizeConfig: thrown errors carry a 400 status', () => {
  try { normalizeConfig({ question: 'Q', panel: [] }); assert.fail('should throw'); }
  catch (e) { assert.equal(e.status, 400); }
});

test('archetypesToPanel maps suggest-archetypes output to seats', () => {
  const panel = archetypesToPanel({ archetypes: [
    { name: 'Analyst', persona: 'data', temperature: 0.3, color: '#3b82f6' },
    { name: 'Creative', persona: 'ideas', temperature: 0.9 },
  ] });
  assert.equal(panel.length, 2);
  assert.equal(panel[0].label, 'Analyst');
  assert.equal(panel[0].temperature, 0.3);
  assert.equal(panel[0].backend, 'pi');
  assert.equal(panel[0].tools, 'none');
});

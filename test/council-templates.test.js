import { test } from 'node:test';
import assert from 'node:assert';
import { listTemplates, instantiateTemplate } from '../scripts/dashboard/server/lib/council/council-templates.js';

test('listTemplates returns at least 8 templates with the required shape', () => {
  const tpls = listTemplates();
  assert.ok(tpls.length >= 8, `expected >= 8 templates, got ${tpls.length}`);
  for (const t of tpls) {
    assert.ok(t.id && typeof t.id === 'string', 'template has id');
    assert.ok(t.name && typeof t.name === 'string', 'template has name');
    assert.ok(Array.isArray(t.panel) && t.panel.length >= 2, `${t.id} has a panel`);
    assert.ok(t.workflow, `${t.id} has a workflow`);
  }
});

test('listTemplates includes the 5 generic + 3 domain ids', () => {
  const ids = listTemplates().map(t => t.id);
  for (const id of ['debate', 'roundtable', 'redteam', 'proscons', 'reflection',
                     'trading-desk', 'lecture-prep', 'project-triage']) {
    assert.ok(ids.includes(id), `missing template: ${id}`);
  }
});

test('instantiateTemplate(debate) yields a judge + two sides', () => {
  const t = instantiateTemplate('debate');
  assert.ok(t.panel.length >= 3);
  const labels = t.panel.map(p => p.label.toLowerCase());
  assert.ok(labels.some(l => l.includes('judge')), 'has a judge');
});

test('instantiateTemplate(trading-desk) yields the analyst/skeptic/contrarian seats', () => {
  const t = instantiateTemplate('trading-desk');
  const labels = t.panel.map(p => p.label.toLowerCase()).join(',');
  assert.ok(labels.includes('analyst'));
  assert.ok(labels.includes('skeptic'));
  assert.ok(labels.includes('contrarian'));
});

test('instantiateTemplate returns a fresh copy (callers can mutate safely)', () => {
  const a = instantiateTemplate('roundtable');
  a.panel[0].label = 'MUTATED';
  const b = instantiateTemplate('roundtable');
  assert.notEqual(b.panel[0].label, 'MUTATED');
});

test('instantiateTemplate throws on unknown id (fail-fast, no fallback)', () => {
  assert.throws(() => instantiateTemplate('does-not-exist'), /unknown template/i);
});

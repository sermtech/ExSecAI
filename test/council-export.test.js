import { test } from 'node:test';
import assert from 'node:assert';
import { formatVerdictRecord } from '../scripts/dashboard/server/lib/council/council-export.js';

test('formatVerdictRecord renders a dated markdown block with metadata', () => {
  const council = {
    id: 'council_abc', name: 'Hire decision', question: 'Should we hire X?',
    workflow: 'debate-to-consensus', rounds: 3,
    panel: [{ label: 'Optimist' }, { label: 'Skeptic' }],
    verdict: { markdown: '## The call\nHire.' },
  };
  const out = formatVerdictRecord(council, new Date('2026-07-02T10:00:00Z'));
  assert.match(out, /^## 2026-07-02 -- Hire decision$/m);
  assert.match(out, /Question: Should we hire X\?/);
  assert.match(out, /Panel: Optimist, Skeptic/);
  assert.match(out, /Workflow: debate-to-consensus/);
  assert.match(out, /## The call\nHire\./);
  assert.match(out, /council_abc/); // provenance
});

test('formatVerdictRecord throws when there is no verdict', () => {
  assert.throws(() => formatVerdictRecord({ id: 'x', name: 'n', verdict: null }, new Date()),
    /no verdict/i);
});

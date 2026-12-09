import { describe, it, expect } from 'vitest';

import { nameProblem, slugFrom } from './automation-name';

describe('nameProblem', () => {
  it('accepts a folder-safe name that is not taken', () => {
    expect(nameProblem('inbox-triage', ['priority-inbox'])).toBeNull();
    expect(nameProblem('a1', [])).toBeNull();
  });

  it('refuses empty, unsafe, and taken names', () => {
    expect(nameProblem('', [])).toMatch(/Give the automation a name/);
    for (const bad of ['Inbox', '1inbox', 'in box', 'in_box', '../x', 'a/b', '-a']) {
      expect(nameProblem(bad, []), bad).toMatch(/lower-case/);
    }
    expect(nameProblem('desk-check', ['Desk-Check'])).toMatch(/already exists/);
  });
});

describe('slugFrom', () => {
  it('turns a label into a name the rule accepts', () => {
    expect(slugFrom('Inbox triage!')).toBe('inbox-triage');
    expect(slugFrom('  W5: Weekly page ')).toBe('w5-weekly-page');
    expect(nameProblem(slugFrom('Inbox triage!'), [])).toBeNull();
  });

  it('gives an empty suggestion, not an invalid one, for a label with no usable letters', () => {
    expect(slugFrom('123 !!')).toBe('');
    expect(slugFrom('')).toBe('');
  });
});

import { describe, it, expect } from 'vitest';

import { armingWord, automationWord } from './approval-word';
import type { ArmingDoc } from '../../lib/types';

const doc = (tasks: ArmingDoc['tasks']): ArmingDoc => ({ planHash: 'h1', tasks });

describe('automationWord (BUILD-14: a status on every list card)', () => {
  it('Not armed when no task arms it', () => {
    expect(automationWord(doc([])).label).toBe('Not armed');
  });
  it('Paused when every trigger is paused', () => {
    expect(automationWord(doc([{ task: 'a.md', fields: { Status: 'Paused', 'Approved Plan': 'h1' } }])).label).toBe('Paused');
  });
  it('Needs approval when armed but no armed task approved the current plan', () => {
    const w = automationWord(doc([{ task: 'a.md', fields: { Status: 'Pending', 'Approved Plan': 'old' } }]));
    expect(w.label).toBe('Needs approval');
    expect(w.status).toBe('halted');
  });
  it('Armed only when an armed task approved the current plan', () => {
    expect(automationWord(doc([
      { task: 'a.md', fields: { Status: 'Pending', 'Approved Plan': 'h1' } },
      { task: 'b.md', fields: { Status: 'Paused' } },
    ])).label).toBe('Armed');
  });
});

describe('armingWord', () => {
  it('reads Pending as Armed and keeps any other Status in sentence case', () => {
    expect(armingWord({ task: 'a.md', fields: { Status: 'Pending' } }).label).toBe('Armed');
    expect(armingWord({ task: 'a.md', fields: { Status: 'Paused' } }).label).toBe('Paused');
    expect(armingWord({ task: 'a.md', fields: {} }).label).toBe('No status');
  });
});

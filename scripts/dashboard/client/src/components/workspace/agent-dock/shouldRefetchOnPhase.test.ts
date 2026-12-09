import { describe, it, expect } from 'vitest';
import { shouldRefetchOnPhase } from './shouldRefetchOnPhase';
import type { AgentPhase } from '../../../hooks/useChatSocket';

const WORKING_PHASES: AgentPhase[] = [
  'preparing',
  'thinking',
  'preparing-response',
  'tool-running',
  'processing-results',
  'streaming',
  'continuing',
  'compacting',
  'retrying',
];

describe('shouldRefetchOnPhase', () => {
  it('returns true on a real active->idle transition for every working phase', () => {
    for (const prev of WORKING_PHASES) {
      expect(shouldRefetchOnPhase(prev, 'idle')).toBe(true);
    }
  });

  it('returns false when idle stays idle', () => {
    expect(shouldRefetchOnPhase('idle', 'idle')).toBe(false);
  });

  it('returns false when idle transitions into a working phase', () => {
    expect(shouldRefetchOnPhase('idle', 'streaming')).toBe(false);
    expect(shouldRefetchOnPhase('idle', 'preparing')).toBe(false);
  });

  it('returns false when moving between two working phases', () => {
    expect(shouldRefetchOnPhase('thinking', 'streaming')).toBe(false);
    expect(shouldRefetchOnPhase('tool-running', 'processing-results')).toBe(false);
  });

  it('returns false when idle is reported again without ever leaving idle (no-op transition guard)', () => {
    expect(shouldRefetchOnPhase('idle', 'idle')).toBe(false);
  });
});

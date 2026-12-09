import { describe, expect, it } from 'vitest';
import { heartbeatNextLabel } from './heartbeat-display';

describe('heartbeatNextLabel', () => {
  it('says paused for a paused heartbeat, never a countdown', () => {
    expect(heartbeatNextLabel({ status: 'paused', minutesUntilNext: -290925 })).toBe('paused');
  });
  it('says overdue, never a negative number', () => {
    expect(heartbeatNextLabel({ status: 'overdue', minutesUntilNext: -5 })).toBe('overdue');
    expect(heartbeatNextLabel({ status: 'active', minutesUntilNext: 0 })).toBe('overdue');
  });
  it('counts down while active', () => {
    expect(heartbeatNextLabel({ status: 'active', minutesUntilNext: 12 })).toBe('in 12m');
  });
  it('has nothing to say without a next run', () => {
    expect(heartbeatNextLabel({ status: 'active', minutesUntilNext: null })).toBeNull();
  });
});

import { describe, it, expect } from 'vitest';
import { parseSessionEvents, type SessionEvent } from './parseLogEvents';

// TASKS-36: the Log printed "Turn Complete 165,746 tokens ($0.0000)" beside a
// Results cost of $0.9162. The two are different measures: the card is ONE
// assistant message as pi priced it, and pi prices a model its registry lists
// at cost 0 (a proxied model) at exactly $0; the run's cost on Results comes
// from the supervisor, which estimates from the token counts when pi reports
// nothing (supervisor.js, `estimateCost`). So a zero from pi is "unpriced",
// not "free", and must not be printed as a cost.
function turn(cost: number | undefined): SessionEvent {
  return {
    type: 'message',
    message: {
      role: 'assistant',
      content: [{ type: 'text', text: 'All done, the report is written.' }],
      stopReason: 'stop',
      usage: { input: 165000, output: 746, totalTokens: 165746, ...(cost === undefined ? {} : { cost: { total: cost } }) },
    },
  } as unknown as SessionEvent;
}

const turnCard = (cost: number | undefined) =>
  parseSessionEvents([turn(cost)]).find(c => c.title === 'Turn Complete');

describe('Turn Complete cost', () => {
  it('omits a zero cost: pi reports 0 for a model it has no price for', () => {
    expect(turnCard(0)?.summary).toBe('165,746 tokens');
  });

  it('prints a real per-turn cost', () => {
    expect(turnCard(0.0123)?.summary).toBe('165,746 tokens ($0.0123)');
  });

  it('prints tokens alone when no cost is reported', () => {
    expect(turnCard(undefined)?.summary).toBe('165,746 tokens');
  });
});

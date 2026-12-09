import { describe, it, expect } from 'vitest';
import { calloutType, CALLOUT_TYPES } from './markdown-callouts';

/** GitHub alerts: the first line of a blockquote is `> [!TYPE]`, any case. */
describe('calloutType', () => {
  it('reads each of the five types', () => {
    for (const t of CALLOUT_TYPES) expect(calloutType(`> [!${t}]`)).toBe(t);
  });

  it('is case-insensitive and tolerates spacing, as GitHub is', () => {
    expect(calloutType('> [!warning]')).toBe('WARNING');
    expect(calloutType('>[!Note]  ')).toBe('NOTE');
    expect(calloutType('  > [!TIP]')).toBe('TIP');
  });

  it('is not a callout otherwise', () => {
    expect(calloutType('> plain quote')).toBeNull();
    expect(calloutType('> [!DANGER]')).toBeNull();
    expect(calloutType('[!NOTE]')).toBeNull();
    expect(calloutType('> text [!NOTE]')).toBeNull();
    expect(calloutType('### US-001: Story [Priority: 1]')).toBeNull();
  });
});

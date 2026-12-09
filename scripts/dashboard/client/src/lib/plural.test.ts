import { describe, it, expect } from 'vitest';

import { pluralize } from './plural';

describe('pluralize', () => {
  it('uses the singular for exactly one, the plural for everything else including zero', () => {
    expect(pluralize(1, 'node')).toBe('1 node');
    expect(pluralize(0, 'node')).toBe('0 nodes');
    expect(pluralize(2, 'node')).toBe('2 nodes');
  });

  it('takes an irregular plural', () => {
    expect(pluralize(1, 'child', 'children')).toBe('1 child');
    expect(pluralize(3, 'child', 'children')).toBe('3 children');
  });
});

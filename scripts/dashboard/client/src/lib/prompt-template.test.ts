import { describe, it, expect } from 'vitest';
import { fillPromptVariables } from './prompt-template';

describe('fillPromptVariables', () => {
  it('replaces each {{name}}, tolerating inner spaces', () => {
    expect(fillPromptVariables('Hi {{name}}, re {{ topic }}.', { name: 'Ana', topic: 'budget' }))
      .toBe('Hi Ana, re budget.');
  });

  it('leaves a placeholder whose value is missing or empty, so a skipped field stays visible', () => {
    expect(fillPromptVariables('{{a}} {{b}} {{c}}', { a: 'x', b: '' })).toBe('x {{b}} {{c}}');
  });
});

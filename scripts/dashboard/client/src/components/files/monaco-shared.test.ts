import { describe, it, expect } from 'vitest';
import { LANGUAGE_MAP, getLanguageForFile } from './monaco-shared';

// 'typescriptreact' / 'javascriptreact' are VSCode language ids that the Monaco
// build we ship does NOT register, so .tsx/.jsx rendered as plaintext. Monaco's
// own 'typescript' / 'javascript' modes handle JSX syntax fine. Pin the fix.
describe('LANGUAGE_MAP react extensions', () => {
  it('maps tsx to typescript (a language Monaco actually knows)', () => {
    expect(LANGUAGE_MAP.tsx).toBe('typescript');
    expect(getLanguageForFile('App.tsx')).toBe('typescript');
  });

  it('maps jsx to javascript', () => {
    expect(LANGUAGE_MAP.jsx).toBe('javascript');
    expect(getLanguageForFile('App.jsx')).toBe('javascript');
  });
});

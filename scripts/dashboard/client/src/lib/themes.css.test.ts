import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { THEMES } from './themes';

// Reads index.css from disk, so it is type-checked by tsconfig.node.json
// (same arrangement as style-contract.test.ts).
const CSS = readFileSync(join(__dirname, '..', 'index.css'), 'utf8');

// The registry and index.css are two halves of one decision. A theme without a
// palette block silently renders as Midnight; one without a preview selector
// renders its picker swatch in whatever theme the page is in.
describe('theme registry / index.css pairing', () => {
  it('every theme has a palette block and a picker-preview selector', () => {
    for (const t of THEMES) {
      expect(CSS, `${t.id} preview selector`).toContain(`[data-theme-preview="${t.id}"]`);
      if (t.id !== 'midnight') expect(CSS, `${t.id} palette block`).toContain(`:root[data-theme="${t.id}"]`);
    }
  });
});

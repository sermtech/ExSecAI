// @vitest-environment node
import { describe, it, expect } from 'vitest';
// @ts-expect-error -- untyped server module, imported for comparison only
import { FILE_KIND_EXTENSIONS as SERVER_TABLES } from '../../../server/lib/file-types.js';
import { FILE_KIND_EXTENSIONS } from './file-types';

/**
 * `file-types.ts` is a HAND MIRROR of the server's `lib/file-types.js`: the
 * browser cannot import that module (it sits outside the Vite root), yet both
 * halves must agree on what kind a file is -- the server decides what a content
 * route returns, the client decides how a tree row looks and what it may edit.
 * Ten disagreeing extension sets is what docs/plans/2026-10-01-one-file-system.md
 * was written to remove; this test keeps it at one. It imports BOTH, never
 * parses source text.
 */
describe('the client file-kind tables do not drift from the server', () => {
  it('deep-equals FILE_KIND_EXTENSIONS', () => {
    expect(FILE_KIND_EXTENSIONS).toEqual(SERVER_TABLES);
  });
});

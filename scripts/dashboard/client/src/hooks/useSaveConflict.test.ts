// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { readSaveConflict } from './useFileContent';
import { ApiError } from '../lib/api/base';

/**
 * A refused save must be recognisable, because the whole point of refusing it
 * is that the user gets told rather than losing someone else's work silently.
 */
describe('readSaveConflict', () => {
  const conflict = (body: object) => new ApiError(409, JSON.stringify(body));

  it('reads the file state out of a 409', () => {
    expect(readSaveConflict(conflict({
      error: 'changed', current: { content: 'theirs', modified: 't2' },
    }))).toEqual({ content: 'theirs', modified: 't2' });
  });

  it('is not fooled by another status', () => {
    expect(readSaveConflict(new ApiError(500, JSON.stringify({
      current: { content: 'theirs', modified: 't2' },
    })))).toBeNull();
  });

  it('is not fooled by a 409 without the file state', () => {
    expect(readSaveConflict(conflict({ error: 'changed' }))).toBeNull();
  });

  // A half-formed body must not become a "conflict" the UI then offers to
  // load, because loading it would replace the draft with undefined.
  it('rejects a partial body rather than half-trusting it', () => {
    expect(readSaveConflict(conflict({ current: { content: 'theirs' } }))).toBeNull();
    expect(readSaveConflict(conflict({ current: { modified: 't2' } }))).toBeNull();
    expect(readSaveConflict(conflict({ current: 'theirs' }))).toBeNull();
  });

  it('is not fooled by an ordinary Error or a non-error', () => {
    expect(readSaveConflict(new Error('409: nope'))).toBeNull();
    expect(readSaveConflict(null)).toBeNull();
    expect(readSaveConflict('409')).toBeNull();
  });
});

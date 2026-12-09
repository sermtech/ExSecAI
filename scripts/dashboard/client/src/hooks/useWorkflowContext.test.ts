import { describe, it, expect } from 'vitest';
import { formatContextSize, uploadedSummary, serverErrorMessage } from './useWorkflowContext';

describe('formatContextSize', () => {
  it('keeps small files in bytes', () => {
    expect(formatContextSize(0)).toBe('0 B');
    expect(formatContextSize(1023)).toBe('1023 B');
  });

  it('switches to KB and MB at the 1024 boundaries', () => {
    expect(formatContextSize(1024)).toBe('1.0 KB');
    expect(formatContextSize(1536)).toBe('1.5 KB');
    expect(formatContextSize(1024 * 1024)).toBe('1.0 MB');
    expect(formatContextSize(52 * 1024 * 1024)).toBe('52.0 MB');
  });

  // Fail fast: a size that is not a real byte count is a broken listing, and
  // rendering "NaN B" would hide it.
  it('throws on a size that cannot be a byte count', () => {
    expect(() => formatContextSize(Number.NaN)).toThrow(/byte count/);
    expect(() => formatContextSize(-1)).toThrow(/byte count/);
  });
});

describe('uploadedSummary', () => {
  it('agrees with itself about the count', () => {
    expect(uploadedSummary(1)).toBe('Uploaded 1 file');
    expect(uploadedSummary(3)).toBe('Uploaded 3 files');
  });

  it('throws when the server reported nothing uploaded', () => {
    expect(() => uploadedSummary(0)).toThrow(/no files/i);
  });
});

describe('serverErrorMessage', () => {
  it('unwraps the JSON error body fetchJSON packs into the message', () => {
    expect(serverErrorMessage(new Error('413: {"error":"File too large"}')))
      .toBe('File too large');
  });

  it('keeps a plain-text body as-is', () => {
    expect(serverErrorMessage(new Error('500: something broke')))
      .toBe('500: something broke');
  });

  it('stringifies a non-Error rejection', () => {
    expect(serverErrorMessage('boom')).toBe('boom');
  });
});

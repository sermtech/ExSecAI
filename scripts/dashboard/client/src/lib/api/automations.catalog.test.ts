/**
 * The two Phase 3 reads. The catalog is a straight fetch; the file list is
 * shape-checked, because a picker built on a guessed shape would show an empty
 * folder instead of saying the server answered something else.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

import { fetchAutomationFiles, fetchNodeCatalog } from './automations';
import { fetchJSON } from './base';

vi.mock('./base', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./base')>()),
  fetchJSON: vi.fn(),
}));

beforeEach(() => vi.mocked(fetchJSON).mockReset());

describe('fetchNodeCatalog', () => {
  it('reads GET /automations/node-catalog', async () => {
    vi.mocked(fetchJSON).mockResolvedValue({ types: [] });
    await fetchNodeCatalog();
    expect(vi.mocked(fetchJSON).mock.calls[0][0]).toMatch(/\/automations\/node-catalog$/);
  });
});

describe('fetchAutomationFiles', () => {
  it('asks for one folder of one automation and returns the entries', async () => {
    vi.mocked(fetchJSON).mockResolvedValue({ files: [{ path: 'rules/a.md', size: 3 }] });
    await expect(fetchAutomationFiles('inbox triage', 'rules')).resolves.toEqual([{ path: 'rules/a.md', size: 3 }]);
    expect(vi.mocked(fetchJSON).mock.calls[0][0]).toMatch(/\/automations\/inbox%20triage\/files\?dir=rules$/);
  });

  it('an empty folder is an empty list, not an error', async () => {
    vi.mocked(fetchJSON).mockResolvedValue({ files: [] });
    await expect(fetchAutomationFiles('a', 'templates')).resolves.toEqual([]);
  });

  it.each([
    ['a bare array', ['rules/a.md']],
    ['no files key', {}],
    ['entries without a path', { files: [{ name: 'a.md' }] }],
    ['null', null],
  ])('throws on %s instead of listing nothing', async (_label, body) => {
    vi.mocked(fetchJSON).mockResolvedValue(body);
    await expect(fetchAutomationFiles('a', 'rules')).rejects.toThrow(/did not answer/);
  });
});

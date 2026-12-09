/**
 * The Phase 3 section C reads and writes. Each read is shape-checked (a guess
 * would show an empty panel for a server that answered something else), and the
 * file save is checked against its base mtime before the PUT.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

import {
  StaleFileError, approvePlan, createAutomation, fetchArming, fetchAutomationFileText, fetchPlan, fetchRunFiles, putArming,
  createAutomationFile, fetchAutomationTemplates, runFileUrl, saveAutomationFile,
} from './automations.around';
import { fetchJSON } from './base';

vi.mock('./base', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./base')>()),
  fetchJSON: vi.fn(),
}));

const fj = vi.mocked(fetchJSON);
// Braces: a beforeEach that RETURNS the mock is treated as its cleanup hook and calls it with no arguments.
beforeEach(() => { fj.mockReset(); });

/** Answer by URL, so a test states what each route says and the call ORDER is asserted separately. */
function routes(map: Record<string, unknown>) {
  fj.mockImplementation(async (url: string) => {
    const hit = Object.keys(map).find((k) => url.includes(k));
    if (!hit) throw new Error(`unexpected request ${url}`);
    const v = map[hit];
    if (v instanceof Error) throw v;
    return v as never;
  });
}

describe('createAutomation', () => {
  it('POSTs the name and label, and the template when there is one', async () => {
    fj.mockResolvedValue({ name: 'inbox' });
    await createAutomation({ name: 'inbox', label: 'Inbox' });
    const [url, init] = fj.mock.calls[0];
    expect(url).toMatch(/\/automations$/);
    expect(init?.method).toBe('POST');
    expect(JSON.parse(init?.body as string)).toEqual({ name: 'inbox', label: 'Inbox' });
  });
});

describe('fetchAutomationTemplates', () => {
  it('returns the list from GET /automations/templates', async () => {
    const templates = [{ name: 'desk-check', label: 'Desk check', form: 'split' }];
    fj.mockResolvedValue({ templates });
    await expect(fetchAutomationTemplates()).resolves.toEqual(templates);
    expect(fj.mock.calls[0][0]).toMatch(/\/automations\/templates$/);
  });

  it.each([
    ['no templates key', {}],
    ['a template with no label', { templates: [{ name: 'x', form: 'split' }] }],
    ['a template with no name', { templates: [{ label: 'X', form: 'split' }] }],
    ['a form that is neither', { templates: [{ name: 'x', label: 'X', form: 'weird' }] }],
  ])('throws on %s rather than offering a half-known template', async (_n, body) => {
    fj.mockResolvedValue(body);
    await expect(fetchAutomationTemplates()).rejects.toThrow(/did not answer/);
  });
});

describe('fetchArming', () => {
  it('returns the document when it has the promised shape', async () => {
    const doc = { planHash: 'abc', tasks: [{ task: 'Automations/x--daily.md', fields: { Status: 'Paused' } }] };
    fj.mockResolvedValue(doc);
    await expect(fetchArming('x')).resolves.toEqual(doc);
    expect(fj.mock.calls[0][0]).toMatch(/\/automations\/x\/arming$/);
  });

  it('throws on every other shape instead of showing "no triggers"', async () => {
    for (const bad of [null, [], {}, { planHash: 1, tasks: [] }, { planHash: 'a' }, { planHash: 'a', tasks: [{ task: 't' }] },
      { planHash: 'a', tasks: [{ fields: {} }] }, { planHash: 'a', tasks: [{ task: 't', fields: [] }] }]) {
      fj.mockResolvedValueOnce(bad);
      await expect(fetchArming('x'), JSON.stringify(bad)).rejects.toThrow(/did not answer/);
    }
  });
});

describe('putArming', () => {
  it('PUTs the task and its fields, nulls included', async () => {
    fj.mockResolvedValue({});
    await putArming('x', { task: 'Automations/x--daily.md', fields: { Schedule: 'daily 7:00 AM', Trigger: null } });
    const [url, init] = fj.mock.calls[0];
    expect(url).toMatch(/\/automations\/x\/arming$/);
    expect(init?.method).toBe('PUT');
    expect(JSON.parse(init?.body as string)).toEqual({ task: 'Automations/x--daily.md', fields: { Schedule: 'daily 7:00 AM', Trigger: null } });
  });
});

describe('fetchPlan and approvePlan', () => {
  it('reads { text, hash, uses, placeholders } and throws on anything else', async () => {
    const hole = { node: 'n', label: 'The node', setting: 'calendarId', value: 'CHANGE-ME-ID' };
    fj.mockResolvedValueOnce({ text: 'plan', hash: 'h', uses: ['notify'], placeholders: [hole] });
    await expect(fetchPlan('x')).resolves.toEqual({ text: 'plan', hash: 'h', uses: ['notify'], placeholders: [hole] });
    const ok = { text: 'p', hash: 'h', uses: [], placeholders: [] };
    for (const bad of [
      { ...ok, placeholders: undefined }, { ...ok, placeholders: 'no' }, { ...ok, placeholders: [{ node: 'n' }] },
      { ...ok, placeholders: [{ ...hole, value: 3 }] },
      { text: 'p', hash: 'h', placeholders: [] }, { ...ok, uses: [1] }, { ...ok, text: undefined }, { ...ok, text: 1 },
    ]) {
      fj.mockResolvedValueOnce(bad);
      await expect(fetchPlan('x'), JSON.stringify(bad)).rejects.toThrow(/did not answer/);
    }
  });

  it('approve sends the task and never a hash', async () => {
    fj.mockResolvedValue({});
    await approvePlan('x', 'Automations/x--daily.md');
    const [url, init] = fj.mock.calls[0];
    expect(url).toMatch(/\/automations\/x\/approve$/);
    expect(JSON.parse(init?.body as string)).toEqual({ task: 'Automations/x--daily.md' });
  });
});

describe('fetchRunFiles and runFileUrl', () => {
  it('reads the listing and checks each entry', async () => {
    fj.mockResolvedValueOnce({ files: [{ path: 'work/a.md', size: 3, mtimeMs: 5 }] });
    await expect(fetchRunFiles('x', 'run 1')).resolves.toHaveLength(1);
    expect(fj.mock.calls[0][0]).toMatch(/\/automations\/x\/runs\/run%201\/files$/);
    for (const bad of [{}, { files: [{ path: 'a' }] }, { files: [{ path: 'a', size: '3', mtimeMs: 1 }] }, { files: 'no' }]) {
      fj.mockResolvedValueOnce(bad);
      await expect(fetchRunFiles('x', 'r'), JSON.stringify(bad)).rejects.toThrow(/did not answer/);
    }
  });

  it('builds a URL a browser tab can open', () => {
    expect(runFileUrl('x', 'r 1', 'work/a b.html')).toMatch(/\/automations\/x\/runs\/r%201\/file\?path=work%2Fa%20b\.html$/);
  });
});

describe('fetchAutomationFileText', () => {
  it('takes the base mtime from the listing, read BEFORE the text', async () => {
    const order: string[] = [];
    fj.mockImplementation(async (url: string) => {
      order.push(url.includes('/files?') ? 'list' : 'read');
      return (url.includes('/files?') ? { files: [{ path: 'rules/a.md', size: 3, mtimeMs: 111 }] } : { content: 'hello' }) as never;
    });
    await expect(fetchAutomationFileText('x', 'rules/a.md')).resolves.toEqual({ path: 'rules/a.md', content: 'hello', mtimeMs: 111 });
    expect(order).toEqual(['list', 'read']);
  });

  it('throws when the listing lacks the file, lacks mtimeMs, or the read has no content', async () => {
    routes({ '/files?': { files: [{ path: 'rules/other.md', mtimeMs: 1 }] } });
    await expect(fetchAutomationFileText('x', 'rules/a.md')).rejects.toThrow(/not in the listing/);

    routes({ '/files?': { files: [{ path: 'rules/a.md', size: 1 }] } });
    await expect(fetchAutomationFileText('x', 'rules/a.md')).rejects.toThrow(/did not report mtimeMs/);

    routes({ '/files?': { files: [{ path: 'rules/a.md', mtimeMs: 1 }] }, '/file?': { text: 'wrong key' } });
    await expect(fetchAutomationFileText('x', 'rules/a.md')).rejects.toThrow(/\{ content: string \}/);
  });

  it('refuses a path that is not inside a folder', async () => {
    await expect(fetchAutomationFileText('x', 'graph.json')).rejects.toThrow(/not inside a folder/);
  });
});

describe('saveAutomationFile', () => {
  const file = { path: 'rules/a.md', content: 'new', baseMtimeMs: 100 };

  it('writes only when the listing still shows the base mtime, sending path and content', async () => {
    routes({ '/files?': { files: [{ path: 'rules/a.md', mtimeMs: 100 }] }, '/file': {} });
    await saveAutomationFile('x', file);
    const put = fj.mock.calls.find(([, init]) => init?.method === 'PUT');
    expect(put).toBeTruthy();
    expect(put![0]).toMatch(/\/automations\/x\/file$/);
    expect(JSON.parse(put![1]?.body as string)).toEqual({ path: 'rules/a.md', content: 'new' });
  });

  it('REFUSES, and does not PUT, when the file changed since the edit began', async () => {
    routes({ '/files?': { files: [{ path: 'rules/a.md', mtimeMs: 101 }] } });
    await expect(saveAutomationFile('x', file)).rejects.toBeInstanceOf(StaleFileError);
    expect(fj.mock.calls.some(([, init]) => init?.method === 'PUT')).toBe(false);
  });

  it('refuses when the file went BACKWARD in time too (a restore is still a change)', async () => {
    routes({ '/files?': { files: [{ path: 'rules/a.md', mtimeMs: 50 }] } });
    await expect(saveAutomationFile('x', file)).rejects.toThrow(/changed on disk/);
  });
});

describe('createAutomationFile', () => {
  it('PUTs an empty file with createOnly, so a name that exists is refused by the server, never replaced', async () => {
    fj.mockResolvedValue({});
    await createAutomationFile('x', 'rules/new.md');
    const [url, init] = fj.mock.calls[0];
    expect(url).toMatch(/\/automations\/x\/file$/);
    expect(init?.method).toBe('PUT');
    expect(JSON.parse(init?.body as string)).toEqual({ path: 'rules/new.md', content: '', createOnly: true });
  });
});

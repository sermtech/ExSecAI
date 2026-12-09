// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { FilePreviewModal } from './FilePreviewModal';

const editorProps: Array<{ readOnly?: boolean; onSave?: unknown }> = [];
vi.mock('./SimpleMonacoEditor', () => ({
  default: (p: { content: string; onChange: (c: string) => void; readOnly?: boolean; onSave?: unknown }) => {
    editorProps.push(p);
    return <textarea data-testid="monaco" readOnly={p.readOnly} value={p.content} onChange={(e) => p.onChange(e.target.value)} />;
  },
}));
vi.mock('../markdown/MarkdownEditor', () => ({
  default: (p: { content: string; onChange: (c: string) => void; readOnly?: boolean; onSave?: unknown }) => {
    editorProps.push(p);
    return <textarea data-testid="markdown-editor" readOnly={p.readOnly} value={p.content} onChange={(e) => p.onChange(e.target.value)} />;
  },
}));
const lastEditor = () => editorProps[editorProps.length - 1];
vi.mock('../logs/ActivityCardStream', () => ({
  ActivityCardStream: () => <div data-testid="activity-stream" />,
}));

const MOD = '2026-10-01T10:00:00.000Z';
const fetchMock = vi.fn();

function answer(body: unknown, status = 200) {
  return Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));
}

const urls = {
  getContentUrl: (fp: string) => `/c/${fp}`,
  getRawUrl: (fp: string) => `/c/${fp}?raw=1`,
  getDownloadUrl: (fp: string) => `/d/${fp}`,
  getSaveUrl: (fp: string) => `/c/${fp}`,
  getDeleteUrl: (fp: string) => `/x/${fp}`,
};

beforeEach(() => {
  editorProps.length = 0;
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('FilePreviewModal renders through FileViewer by the server kind', () => {
  it('an image plays from the raw URL and offers no Save', async () => {
    fetchMock.mockReturnValueOnce(answer({ path: 'p.png', fileType: 'image', binary: true, size: 5, modified: MOD }));
    render(<FilePreviewModal isOpen onClose={() => {}} filePath="p.png" {...urls} />);
    const img = await screen.findByRole('img');
    expect(img.getAttribute('src')).toBe('/c/p.png?raw=1');
    expect(screen.queryByTitle('Save')).toBeNull();
  });

  it('an mp4 the server calls video gets a <video>, not a binary card', async () => {
    fetchMock.mockReturnValueOnce(answer({ path: 'v.mp4', fileType: 'video', binary: true, size: 5, modified: MOD }));
    render(<FilePreviewModal isOpen onClose={() => {}} filePath="v.mp4" {...urls} />);
    await waitFor(() => expect(document.querySelector('video')?.getAttribute('src')).toBe('/c/v.mp4?raw=1'));
  });

  it('markdown edits and saves against the mtime it was read at', async () => {
    fetchMock
      .mockReturnValueOnce(answer({ path: 'n.md', fileType: 'markdown', content: '# a', size: 3, modified: MOD }))
      .mockReturnValueOnce(answer({ ok: true, modified: '2026-10-01T10:01:00.000Z' }));
    render(<FilePreviewModal isOpen onClose={() => {}} filePath="n.md" {...urls}
      buildSavePayload={(fp, content, expectedModified) => ({ path: fp, content, expectedModified })} />);
    await screen.findByTestId('markdown-editor');
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByTestId('markdown-editor'), { target: { value: '# ab' } });
    fireEvent.click(screen.getByTitle('Save'));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    const [, init] = fetchMock.mock.calls[1];
    expect(JSON.parse(init.body)).toEqual({ path: 'n.md', content: '# ab', expectedModified: MOD });
  });

  it('a 409 save keeps the buffer on screen and says the file moved', async () => {
    fetchMock
      .mockReturnValueOnce(answer({ path: 'a.ts', fileType: 'text', content: 'x', size: 1, modified: MOD }))
      .mockReturnValueOnce(answer({ error: 'conflict' }, 409));
    render(<FilePreviewModal isOpen onClose={() => {}} filePath="a.ts" {...urls} />);
    await screen.findByTestId('monaco');
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByTestId('monaco'), { target: { value: 'xy' } });
    fireEvent.click(screen.getByTitle('Save'));
    expect(await screen.findByText(/changed on disk/i)).toBeTruthy();
    expect((screen.getByTestId('monaco') as HTMLTextAreaElement).value).toBe('xy');
  });

  it('html keeps its sandboxed preview, jsonl its activity stream with no Save', async () => {
    fetchMock.mockReturnValueOnce(answer({ path: 'r.html', fileType: 'text', content: '<p>x</p>', size: 8, modified: MOD }));
    render(<FilePreviewModal isOpen onClose={() => {}} filePath="r.html" {...urls} />);
    await waitFor(() => expect(document.querySelector('iframe')?.getAttribute('sandbox')).toBe('allow-same-origin'));
    cleanup();
    fetchMock.mockReturnValueOnce(answer({ path: 't.jsonl', fileType: 'text', content: '{}', size: 2, modified: MOD }));
    render(<FilePreviewModal isOpen onClose={() => {}} filePath="t.jsonl" {...urls} />);
    expect(await screen.findByTestId('activity-stream')).toBeTruthy();
    expect(screen.queryByTitle('Save')).toBeNull();
  });
});

describe('FilePreviewModal opens text read-only (TASKS-26, TASKS-15)', () => {
  it('a markdown file opens read-only with an Edit button, and Edit makes it editable', async () => {
    fetchMock.mockReturnValueOnce(answer({ path: 'n.md', fileType: 'markdown', content: '# a', size: 3, modified: MOD }));
    render(<FilePreviewModal isOpen onClose={() => {}} filePath="n.md" {...urls} />);
    await screen.findByTestId('markdown-editor');
    expect(lastEditor().readOnly).toBe(true);
    expect(screen.queryByTitle('Save')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect(lastEditor().readOnly).toBeFalsy();
  });

  // A show_ui FileCard opens this from chat, where a block may only show (never act).
  it('readOnly offers no Edit and no Delete', async () => {
    fetchMock.mockReturnValueOnce(answer({ path: 'n.md', fileType: 'markdown', content: '# a', size: 3, modified: MOD }));
    render(<FilePreviewModal isOpen readOnly onClose={() => {}} filePath="n.md" {...urls} />);
    await screen.findByTestId('markdown-editor');
    expect(lastEditor().readOnly).toBe(true);
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
  });

  it('a plain text file opens read-only too', async () => {
    fetchMock.mockReturnValueOnce(answer({ path: 'a.ts', fileType: 'text', content: 'x', size: 1, modified: MOD }));
    render(<FilePreviewModal isOpen onClose={() => {}} filePath="a.ts" {...urls} />);
    await screen.findByTestId('monaco');
    expect(lastEditor().readOnly).toBe(true);
  });

  it('the header Save is the only Save: the editor gets no onSave of its own', async () => {
    fetchMock.mockReturnValueOnce(answer({ path: 'n.md', fileType: 'markdown', content: '# a', size: 3, modified: MOD }));
    render(<FilePreviewModal isOpen onClose={() => {}} filePath="n.md" {...urls} />);
    await screen.findByTestId('markdown-editor');
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect(lastEditor().onSave).toBeUndefined();
    expect(screen.getAllByTitle('Save')).toHaveLength(1);
  });
});

describe('FilePreviewModal header controls are named', () => {
  it('the close, delete and download controls have accessible names', async () => {
    fetchMock.mockReturnValueOnce(answer({ path: 'p.png', fileType: 'image', binary: true, size: 5, modified: MOD }));
    const onClose = vi.fn();
    render(<FilePreviewModal isOpen onClose={onClose} filePath="p.png" {...urls} />);
    await screen.findByRole('img');
    expect(screen.getByRole('button', { name: 'Delete' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Download' }).getAttribute('href')).toBe('/d/p.png');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalled();
  });
});

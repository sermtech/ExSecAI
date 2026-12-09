// @vitest-environment jsdom
/**
 * The one composer drag/drop/paste handler set, replacing the three copies that
 * used to live in ChatPanel, AgentLane and AgentDock.
 *
 * jsdom cannot perform a real drag, so the events are fakes -- but everything
 * below the event is real: the hook's own logic, `useFileUpload`, and
 * `useDomainMutation`'s toasting and invalidation. Only the network leaf
 * (`lib/api`) and the toast sink are doubled.
 */
import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import type { ReactNode } from 'react';
import { renderHook, act, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { FILE_DRAG_MIME } from '../components/files/dragPayload';
import type { UploadResult } from '../lib/api/content';

const uploadFiles = vi.fn<(dir: string, files: File[]) => Promise<UploadResult>>();
const uploadWorkspaceFiles = vi.fn<(id: string, dir: string, files: File[]) => Promise<UploadResult>>();
vi.mock('../lib/api', () => ({
  uploadFiles: (dir: string, files: File[]) => uploadFiles(dir, files),
  uploadWorkspaceFiles: (id: string, dir: string, files: File[]) => uploadWorkspaceFiles(id, dir, files),
}));

const showToast = vi.fn();
vi.mock('./useToast', () => ({ useToast: () => ({ showToast, toasts: [], hideToast: vi.fn() }) }));

import { useComposerDrop } from './useComposerDrop';

// --- fake DataTransfer / events -------------------------------------------

class FakeDataTransfer {
  private store = new Map<string, string>();
  files: File[];

  constructor(files: File[] = []) {
    this.files = files;
  }

  get types(): readonly string[] {
    return [...(this.files.length > 0 ? ['Files'] : []), ...this.store.keys()];
  }

  setData(format: string, value: string): void { this.store.set(format, value); }
  getData(format: string): string { return this.store.get(format) ?? ''; }
}

function internalDrag(payload: unknown): FakeDataTransfer {
  const dt = new FakeDataTransfer();
  dt.setData(FILE_DRAG_MIME, JSON.stringify(payload));
  dt.setData('text/plain', (payload as { path: string }).path);
  return dt;
}

function dragEvent(dt: FakeDataTransfer) {
  return {
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
    dataTransfer: dt,
    currentTarget: { contains: () => false },
    relatedTarget: null,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any;
}

function pasteEvent(files: File[]) {
  return {
    preventDefault: vi.fn(),
    clipboardData: {
      items: files.map((f) => ({ kind: 'file', getAsFile: () => f })),
    },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any;
}

function png(name = 'shot.png'): File { return new File(['x'], name, { type: 'image/png' }); }
function zip(name = 'archive.zip'): File { return new File(['x'], name, { type: 'application/zip' }); }

function wrapper({ children }: { children: ReactNode }) {
  const qc = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
}

interface Spies {
  onInsertReference: Mock<(reference: string) => void>;
  onInlineImages: Mock<(files: File[]) => void>;
  onError: Mock<(message: string) => void>;
}

function makeSpies(): Spies {
  return {
    onInsertReference: vi.fn<(reference: string) => void>(),
    onInlineImages: vi.fn<(files: File[]) => void>(),
    onError: vi.fn<(message: string) => void>(),
  };
}

function renderWorkspaceDrop(spies: Spies, selectedDir = 'data') {
  return renderHook(
    () => useComposerDrop({
      scope: { kind: 'workspace', workspaceId: 'ws-1' },
      selectedDir,
      ...spies,
    }),
    { wrapper },
  );
}

beforeEach(() => {
  uploadFiles.mockReset();
  uploadWorkspaceFiles.mockReset();
  showToast.mockReset();
});

// --- OS file drops ---------------------------------------------------------

describe('dropping OS files onto a workspace composer', () => {
  it('uploads into the folder the rail has selected and references the saved path', async () => {
    uploadWorkspaceFiles.mockResolvedValue({ saved: [{ path: 'data/sales.xlsx', name: 'sales.xlsx' }] });
    const spies = makeSpies();
    const { result } = renderWorkspaceDrop(spies);

    const file = new File(['x'], 'sales.xlsx', { type: 'application/vnd.ms-excel' });
    act(() => { result.current.onDrop(dragEvent(new FakeDataTransfer([file]))); });

    await waitFor(() => expect(spies.onInsertReference).toHaveBeenCalledWith('data/sales.xlsx'));
    expect(uploadWorkspaceFiles).toHaveBeenCalledWith('ws-1', 'data', [file]);
    expect(spies.onError).not.toHaveBeenCalled();
  });

  // B3/B6: the toast names where the file landed, taken from the path the
  // SERVER reported saving.
  it('toasts the destination folder', async () => {
    uploadWorkspaceFiles.mockResolvedValue({ saved: [{ path: 'data/sales.xlsx', name: 'sales.xlsx' }] });
    const spies = makeSpies();
    const { result } = renderWorkspaceDrop(spies);

    act(() => { result.current.onDrop(dragEvent(new FakeDataTransfer([zip()]))); });

    await waitFor(() => expect(showToast).toHaveBeenCalledWith('success', 'Uploaded 1 file to data'));
  });

  it('falls back to the workspace root when no folder is selected', async () => {
    uploadWorkspaceFiles.mockResolvedValue({ saved: [{ path: 'notes.pdf', name: 'notes.pdf' }] });
    const spies = makeSpies();
    const { result } = renderWorkspaceDrop(spies, '');

    act(() => { result.current.onDrop(dragEvent(new FakeDataTransfer([zip('notes.pdf')]))); });

    await waitFor(() => expect(uploadWorkspaceFiles).toHaveBeenCalledWith('ws-1', '', expect.any(Array)));
  });

  // B4: the type that used to be dropped on the floor with a console warning.
  it('accepts a .zip, which the inline-only path silently skipped', async () => {
    uploadWorkspaceFiles.mockResolvedValue({ saved: [{ path: 'data/archive.zip', name: 'archive.zip' }] });
    const spies = makeSpies();
    const { result } = renderWorkspaceDrop(spies);

    const file = zip();
    act(() => { result.current.onDrop(dragEvent(new FakeDataTransfer([file]))); });

    await waitFor(() => expect(spies.onInsertReference).toHaveBeenCalledWith('data/archive.zip'));
    expect(uploadWorkspaceFiles).toHaveBeenCalledWith('ws-1', 'data', [file]);
    expect(spies.onInlineImages).not.toHaveBeenCalled();
  });

  // B5: an image is saved AND still handed to the inline vision path.
  it('saves an image and also sends it inline', async () => {
    uploadWorkspaceFiles.mockResolvedValue({ saved: [{ path: 'data/shot.png', name: 'shot.png' }] });
    const spies = makeSpies();
    const { result } = renderWorkspaceDrop(spies);

    const image = png();
    act(() => { result.current.onDrop(dragEvent(new FakeDataTransfer([image]))); });

    expect(spies.onInlineImages).toHaveBeenCalledWith([image]);
    await waitFor(() => expect(spies.onInsertReference).toHaveBeenCalledWith('data/shot.png'));
    expect(uploadWorkspaceFiles).toHaveBeenCalledWith('ws-1', 'data', [image]);
  });

  it('references every saved path when several files are dropped at once', async () => {
    uploadWorkspaceFiles.mockResolvedValue({
      saved: [{ path: 'data/a.csv', name: 'a.csv' }, { path: 'data/b.csv', name: 'b.csv' }],
    });
    const spies = makeSpies();
    const { result } = renderWorkspaceDrop(spies);

    act(() => {
      result.current.onDrop(dragEvent(new FakeDataTransfer([zip('a.csv'), zip('b.csv')])));
    });

    await waitFor(() => expect(spies.onInsertReference).toHaveBeenCalledWith('data/a.csv data/b.csv'));
  });

  // A 2xx that saved nothing is still a file the user handed the app and lost.
  // `useFileUpload` toasts SUCCESS for it, so the only place that can say
  // otherwise is here.
  it('refuses loudly when the server accepted the upload but saved nothing', async () => {
    uploadWorkspaceFiles.mockResolvedValue({ saved: [] });
    const spies = makeSpies();
    const { result } = renderWorkspaceDrop(spies);

    act(() => { result.current.onDrop(dragEvent(new FakeDataTransfer([zip()]))); });

    await waitFor(() => expect(spies.onError).toHaveBeenCalledWith(expect.stringMatching(/no saved file/i)));
    expect(showToast).toHaveBeenCalledWith('error', expect.stringMatching(/no saved file/i));
    expect(spies.onInsertReference).not.toHaveBeenCalled();
  });

  // B10: a failure never eats the message the user was typing -- the hook only
  // ever ADDS text, and on failure it adds none.
  it('leaves the composer untouched and reports the server message on failure', async () => {
    uploadWorkspaceFiles.mockRejectedValue(new Error('File too large'));
    const spies = makeSpies();
    const { result } = renderWorkspaceDrop(spies);

    act(() => { result.current.onDrop(dragEvent(new FakeDataTransfer([zip()]))); });

    await waitFor(() => expect(spies.onError).toHaveBeenCalledWith('File too large'));
    expect(spies.onInsertReference).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith('error', 'File too large');
  });
});

// --- the paperclip picker --------------------------------------------------

/**
 * The picker used to call `useAttachments.addFiles` directly, so PICKING a
 * .docx produced a console warning and nothing else while DRAGGING the same
 * file saved and referenced it. Same intent, two outcomes, one of them silent.
 * `acceptFiles` is the named entry point that puts both on one path.
 */
describe('choosing files with the paperclip', () => {
  it('saves a .docx and references it, exactly as dragging it does', async () => {
    uploadWorkspaceFiles.mockResolvedValue({ saved: [{ path: 'data/brief.docx', name: 'brief.docx' }] });
    const spies = makeSpies();
    const { result } = renderWorkspaceDrop(spies);

    const file = new File(['x'], 'brief.docx', {
      type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    });
    act(() => { result.current.acceptFiles([file]); });

    await waitFor(() => expect(spies.onInsertReference).toHaveBeenCalledWith('data/brief.docx'));
    expect(uploadWorkspaceFiles).toHaveBeenCalledWith('ws-1', 'data', [file]);
    expect(spies.onInlineImages).not.toHaveBeenCalled();
    expect(spies.onError).not.toHaveBeenCalled();
  });

  it('takes the FileList an <input type=file> hands over, not just an array', async () => {
    uploadWorkspaceFiles.mockResolvedValue({ saved: [{ path: 'data/archive.zip', name: 'archive.zip' }] });
    const spies = makeSpies();
    const { result } = renderWorkspaceDrop(spies);

    const file = zip();
    const fileList = { 0: file, length: 1, item: (i: number) => (i === 0 ? file : null) };
    act(() => { result.current.acceptFiles(fileList as unknown as FileList); });

    await waitFor(() => expect(uploadWorkspaceFiles).toHaveBeenCalledWith('ws-1', 'data', [file]));
  });

  it('saves a picked image and still sends it inline', async () => {
    uploadWorkspaceFiles.mockResolvedValue({ saved: [{ path: 'data/shot.png', name: 'shot.png' }] });
    const spies = makeSpies();
    const { result } = renderWorkspaceDrop(spies);

    const image = png();
    act(() => { result.current.acceptFiles([image]); });

    expect(spies.onInlineImages).toHaveBeenCalledWith([image]);
    await waitFor(() => expect(spies.onInsertReference).toHaveBeenCalledWith('data/shot.png'));
  });

  it('reports a failed upload instead of letting the pick vanish', async () => {
    uploadWorkspaceFiles.mockRejectedValue(new Error('File too large'));
    const spies = makeSpies();
    const { result } = renderWorkspaceDrop(spies);

    act(() => { result.current.acceptFiles([zip()]); });

    await waitFor(() => expect(spies.onError).toHaveBeenCalledWith('File too large'));
    expect(spies.onInsertReference).not.toHaveBeenCalled();
  });

  it('picks into UPLOADS on the main chat, like a drop there', async () => {
    uploadFiles.mockResolvedValue({ saved: [{ path: 'UPLOADS/brief.docx', name: 'brief.docx' }] });
    const spies = makeSpies();
    const { result } = renderHook(
      () => useComposerDrop({ scope: { kind: 'project' }, ...spies }),
      { wrapper },
    );

    act(() => { result.current.acceptFiles([zip('brief.docx')]); });

    await waitFor(() => expect(uploadFiles).toHaveBeenCalledWith('UPLOADS', expect.any(Array)));
    expect(spies.onInsertReference).toHaveBeenCalledWith('UPLOADS/brief.docx');
  });
});

describe('dropping OS files onto the main chat', () => {
  it('uploads into UPLOADS through the project route', async () => {
    uploadFiles.mockResolvedValue({ saved: [{ path: 'UPLOADS/invoice.pdf', name: 'invoice.pdf' }] });
    const spies = makeSpies();
    const { result } = renderHook(
      () => useComposerDrop({ scope: { kind: 'project' }, ...spies }),
      { wrapper },
    );

    act(() => { result.current.onDrop(dragEvent(new FakeDataTransfer([zip('invoice.pdf')]))); });

    await waitFor(() => expect(spies.onInsertReference).toHaveBeenCalledWith('UPLOADS/invoice.pdf'));
    expect(uploadFiles).toHaveBeenCalledWith('UPLOADS', expect.any(Array));
    expect(uploadWorkspaceFiles).not.toHaveBeenCalled();
  });
});

// --- internal drags from the file browser ----------------------------------

describe('dragging a file-browser row onto a composer', () => {
  it('inserts the path and makes no network call', () => {
    const spies = makeSpies();
    const { result } = renderWorkspaceDrop(spies);

    const dt = internalDrag({
      scope: 'workspace', workspaceId: 'ws-1', path: 'src/main.ts', name: 'main.ts', type: 'file',
    });
    act(() => { result.current.onDrop(dragEvent(dt)); });

    expect(spies.onInsertReference).toHaveBeenCalledWith('src/main.ts');
    expect(uploadWorkspaceFiles).not.toHaveBeenCalled();
    expect(uploadFiles).not.toHaveBeenCalled();
  });

  it('refuses a row from another scope rather than inserting a path that does not exist', () => {
    const spies = makeSpies();
    const { result } = renderWorkspaceDrop(spies);

    const dt = internalDrag({
      scope: 'project', path: 'TASKS/SELF/heartbeat.md', name: 'heartbeat.md', type: 'file',
    });
    act(() => { result.current.onDrop(dragEvent(dt)); });

    expect(spies.onInsertReference).not.toHaveBeenCalled();
    expect(spies.onError).toHaveBeenCalledWith(expect.stringContaining('TASKS/SELF/heartbeat.md'));
    expect(showToast).toHaveBeenCalledWith('error', expect.stringContaining('project file browser'));
  });

  it('ignores a drag that is neither ours nor a file, without erroring', () => {
    const spies = makeSpies();
    const { result } = renderWorkspaceDrop(spies);

    const dt = new FakeDataTransfer();
    dt.setData('text/plain', 'just some selected text');
    act(() => { result.current.onDrop(dragEvent(dt)); });

    expect(spies.onInsertReference).not.toHaveBeenCalled();
    expect(spies.onError).not.toHaveBeenCalled();
    expect(uploadWorkspaceFiles).not.toHaveBeenCalled();
  });
});

// --- paste -----------------------------------------------------------------

describe('pasting files', () => {
  it('behaves like a drop of those files', async () => {
    uploadWorkspaceFiles.mockResolvedValue({ saved: [{ path: 'data/shot.png', name: 'shot.png' }] });
    const spies = makeSpies();
    const { result } = renderWorkspaceDrop(spies);

    const image = png();
    const evt = pasteEvent([image]);
    act(() => { result.current.onPaste(evt); });

    expect(evt.preventDefault).toHaveBeenCalled();
    expect(spies.onInlineImages).toHaveBeenCalledWith([image]);
    await waitFor(() => expect(uploadWorkspaceFiles).toHaveBeenCalledWith('ws-1', 'data', [image]));
  });

  it('leaves an ordinary text paste alone', () => {
    const spies = makeSpies();
    const { result } = renderWorkspaceDrop(spies);

    const evt = pasteEvent([]);
    act(() => { result.current.onPaste(evt); });

    expect(evt.preventDefault).not.toHaveBeenCalled();
    expect(uploadWorkspaceFiles).not.toHaveBeenCalled();
  });
});

// --- drag-over state -------------------------------------------------------

describe('the drag-over highlight', () => {
  it('turns on for an OS file drag and off again on leave', () => {
    const spies = makeSpies();
    const { result } = renderWorkspaceDrop(spies);

    expect(result.current.isDragOver).toBe(false);
    act(() => { result.current.onDragOver(dragEvent(new FakeDataTransfer([zip()]))); });
    expect(result.current.isDragOver).toBe(true);
    act(() => { result.current.onDragLeave(dragEvent(new FakeDataTransfer([zip()]))); });
    expect(result.current.isDragOver).toBe(false);
  });

  it('turns on for an internal file-browser drag too', () => {
    const spies = makeSpies();
    const { result } = renderWorkspaceDrop(spies);

    const dt = internalDrag({
      scope: 'workspace', workspaceId: 'ws-1', path: 'src/main.ts', name: 'main.ts', type: 'file',
    });
    act(() => { result.current.onDragOver(dragEvent(dt)); });
    expect(result.current.isDragOver).toBe(true);
  });

  it('stays off for a drag carrying neither files nor our mime', () => {
    const spies = makeSpies();
    const { result } = renderWorkspaceDrop(spies);

    const dt = new FakeDataTransfer();
    dt.setData('text/plain', 'selected text');
    const evt = dragEvent(dt);
    act(() => { result.current.onDragOver(evt); });

    expect(result.current.isDragOver).toBe(false);
    expect(evt.preventDefault).not.toHaveBeenCalled();
  });

  it('clears the highlight after a drop', async () => {
    uploadWorkspaceFiles.mockResolvedValue({ saved: [{ path: 'data/archive.zip', name: 'archive.zip' }] });
    const spies = makeSpies();
    const { result } = renderWorkspaceDrop(spies);

    act(() => { result.current.onDragOver(dragEvent(new FakeDataTransfer([zip()]))); });
    expect(result.current.isDragOver).toBe(true);
    act(() => { result.current.onDrop(dragEvent(new FakeDataTransfer([zip()]))); });
    expect(result.current.isDragOver).toBe(false);
    await waitFor(() => expect(uploadWorkspaceFiles).toHaveBeenCalled());
  });
});

// --- a composer with no scope ----------------------------------------------

describe('a composer with no scope at all', () => {
  it('refuses the drop loudly instead of letting the browser navigate to the file', () => {
    const spies = makeSpies();
    const { result } = renderHook(
      () => useComposerDrop({ scope: null, ...spies }),
      { wrapper },
    );

    const evt = dragEvent(new FakeDataTransfer([zip()]));
    act(() => { result.current.onDrop(evt); });

    expect(evt.preventDefault).toHaveBeenCalled();
    expect(uploadFiles).not.toHaveBeenCalled();
    expect(uploadWorkspaceFiles).not.toHaveBeenCalled();
    expect(spies.onError).toHaveBeenCalledWith(expect.stringMatching(/not bound to a workspace/i));
  });
});

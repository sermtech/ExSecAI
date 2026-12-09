// @vitest-environment jsdom
/**
 * The inline attachment path after the scanned-PDF fallback was retired.
 *
 * That fallback existed only because there was no way to get a file onto disk
 * from the web chat; dropping a file now saves it (see useComposerDrop), so the
 * base64 round trip is gone. What must NOT come back is the shape it left
 * behind: an attachment marked 'ready', shown as a chip, and then dropped on
 * send because two of the three composers never read that field.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';

// pdfjs is mocked at the leaf so the hook's own extraction + quality checks run
// for real. This document has a page, and that page has no text -- a scan.
vi.mock('pdfjs-dist', () => ({
  GlobalWorkerOptions: {},
  getDocument: () => ({
    promise: Promise.resolve({
      numPages: 1,
      getPage: () => Promise.resolve({ getTextContent: () => Promise.resolve({ items: [] }) }),
    }),
  }),
}));

const showToast = vi.fn();
vi.mock('./useToast', () => ({ useToast: () => ({ showToast, toasts: [], hideToast: vi.fn() }) }));

import { useAttachments } from './useAttachments';

beforeEach(() => {
  showToast.mockReset();
  // jsdom has no object-URL implementation, and an accepted image asks for one.
  globalThis.URL.createObjectURL = vi.fn(() => 'blob:stub');
  globalThis.URL.revokeObjectURL = vi.fn();
});

function scannedPdf(): File {
  return new File(['%PDF-1.4 scanned bytes'], 'scan.pdf', { type: 'application/pdf' });
}

function textFile(name: string): File {
  return new File(['hello'], name, { type: 'text/plain' });
}

/** A file whose bytes are not allocated but whose reported size is over the cap. */
function oversized(name: string, type: string, megabytes: number): File {
  const file = new File(['x'], name, { type });
  Object.defineProperty(file, 'size', { value: megabytes * 1024 * 1024 });
  return file;
}

describe('a PDF with no extractable text', () => {
  it('fails the attachment loudly instead of becoming a chip that is dropped on send', async () => {
    const { result } = renderHook(() => useAttachments());

    act(() => { result.current.addFiles([scannedPdf()]); });

    await waitFor(() => expect(result.current.attachments[0]?.status).toBe('error'));
    expect(result.current.attachments[0].error).toMatch(/no text/i);
    // Nothing is offered for sending, so nothing can be silently discarded.
    expect(result.current.getProcessedData()).toEqual({ images: [], textParts: [] });
  });

  it('says how to get the file to the agent anyway', async () => {
    const { result } = renderHook(() => useAttachments());

    act(() => { result.current.addFiles([scannedPdf()]); });

    await waitFor(() => expect(result.current.attachments[0]?.status).toBe('error'));
    expect(result.current.attachments[0].error).toMatch(/drop it on the composer/i);
  });
});

/**
 * Both limits used to be `console.warn` + `continue`. The live case is an image
 * that the composer drop saved to disk and referenced correctly, but that the
 * model was never shown -- with nothing anywhere to say so.
 */
describe('a refused attachment', () => {
  it('says so in a toast when the file is over the inline size limit', () => {
    const { result } = renderHook(() => useAttachments());

    act(() => { result.current.addFiles([oversized('shot.png', 'image/png', 12)]); });

    expect(result.current.attachments).toHaveLength(0);
    expect(showToast).toHaveBeenCalledWith('error', expect.stringContaining('shot.png'));
    expect(showToast).toHaveBeenCalledWith('error', expect.stringContaining('10MB'));
  });

  it('still attaches the files that are within the limit', () => {
    const { result } = renderHook(() => useAttachments());

    act(() => {
      result.current.addFiles([oversized('huge.png', 'image/png', 12), textFile('notes.md')]);
    });

    expect(result.current.attachments.map((a) => a.name)).toEqual(['notes.md']);
    expect(showToast).toHaveBeenCalledWith('error', expect.stringContaining('huge.png'));
  });

  it('says so in a toast when the attachment count limit is reached', () => {
    const { result } = renderHook(() => useAttachments());

    act(() => {
      result.current.addFiles([1, 2, 3, 4, 5, 6].map((n) => textFile(`n${n}.md`)));
    });

    expect(result.current.attachments).toHaveLength(5);
    expect(showToast).toHaveBeenCalledWith('error', expect.stringContaining('n6.md'));
    expect(showToast).toHaveBeenCalledWith('error', expect.stringContaining('5'));
  });

  it('counts what is already attached, not just the new batch', () => {
    const { result } = renderHook(() => useAttachments());

    act(() => { result.current.addFiles([1, 2, 3, 4, 5].map((n) => textFile(`n${n}.md`))); });
    expect(showToast).not.toHaveBeenCalled();

    act(() => { result.current.addFiles([textFile('late.md')]); });

    expect(result.current.attachments).toHaveLength(5);
    expect(showToast).toHaveBeenCalledWith('error', expect.stringContaining('late.md'));
  });

  it('says so in a toast when the type cannot be shown to the model inline', () => {
    const { result } = renderHook(() => useAttachments());

    act(() => {
      result.current.addFiles([new File(['x'], 'archive.zip', { type: 'application/zip' })]);
    });

    expect(result.current.attachments).toHaveLength(0);
    expect(showToast).toHaveBeenCalledWith('error', expect.stringContaining('archive.zip'));
  });

  it('reads a MIME-less file as text when the one file-kind table calls it text', () => {
    const { result } = renderHook(() => useAttachments());
    act(() => { result.current.addFiles([new File(['x'], 'rows.jsonl', { type: '' })]); });
    expect(result.current.attachments).toHaveLength(1);
  });
});

describe('getProcessedData', () => {
  it('has exactly the two lanes every composer reads', () => {
    const { result } = renderHook(() => useAttachments());
    expect(Object.keys(result.current.getProcessedData()).sort()).toEqual(['images', 'textParts']);
  });
});

/**
 * `addImage` -- the lane a CAPTURED screenshot takes.
 *
 * A screen capture is already an encoded JPEG at the size and quality the
 * feature measured (1280 long edge, q0.7 -> ~90-190 KB). Routing it back
 * through `addFiles` would decode it to a File and re-encode it on a canvas at
 * a different quality, compounding JPEG artifacts on exactly the screen text
 * the model has to read. There is no file, so there is nothing to decode.
 *
 * What it must NOT do is bypass the rules `addFiles` enforces: the same
 * five-attachment ceiling, the same chip, the same refusal channel.
 */
describe('addImage (captured frames)', () => {
  const FRAME = { data: 'QUJD', mimeType: 'image/jpeg' };

  it('lands as a READY image attachment that getProcessedData will send', async () => {
    const { result } = renderHook(() => useAttachments());
    act(() => { result.current.addImage({ ...FRAME, name: 'Screen.jpg' }); });

    await waitFor(() => expect(result.current.attachments).toHaveLength(1));
    const att = result.current.attachments[0];
    expect(att.status).toBe('ready');
    expect(att.name).toBe('Screen.jpg');

    const { images, textParts } = result.current.getProcessedData();
    expect(textParts).toEqual([]);
    expect(images).toEqual([{ type: 'image', data: 'QUJD', mimeType: 'image/jpeg' }]);
  });

  it('honours the same five-attachment ceiling as a dropped file', async () => {
    const { result } = renderHook(() => useAttachments());
    act(() => {
      for (let i = 0; i < 6; i++) result.current.addImage({ ...FRAME, name: `s${i}.jpg` });
    });
    await waitFor(() => expect(result.current.attachments).toHaveLength(5));
    // Refused loudly, never silently: a capture that vanished with no message
    // is indistinguishable from a broken button.
    expect(showToast).toHaveBeenCalledWith('error', expect.stringMatching(/5 files/i));
  });

  it('can be removed like any other attachment', async () => {
    const { result } = renderHook(() => useAttachments());
    act(() => { result.current.addImage({ ...FRAME, name: 'Screen.jpg' }); });
    await waitFor(() => expect(result.current.attachments).toHaveLength(1));
    const { id } = result.current.attachments[0];
    act(() => { result.current.removeAttachment(id); });
    expect(result.current.attachments).toHaveLength(0);
    expect(result.current.getProcessedData().images).toEqual([]);
  });
});

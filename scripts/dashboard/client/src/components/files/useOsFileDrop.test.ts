// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import type { DragEvent } from 'react';
import { useOsFileDrop } from './useOsFileDrop';

/**
 * A drag event carries only what the handlers are allowed to read during
 * dragover: `dataTransfer.types`. `files` is populated for the drop.
 */
function dragEvent(opts: { osFiles?: boolean; internal?: boolean; files?: File[] } = {}) {
  const types = [
    ...(opts.osFiles === false ? [] : ['Files']),
    ...(opts.internal ? ['application/x-exsecai-file'] : []),
  ];
  const e = {
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
    dataTransfer: { types, files: opts.files ?? [], dropEffect: '' },
  };
  return e as unknown as DragEvent<HTMLElement> & typeof e;
}

const aFile = () => new File(['x'], 'notes.pdf');

describe('useOsFileDrop', () => {
  it('is not over anything until an OS file drag enters', () => {
    const { result } = renderHook(() => useOsFileDrop(vi.fn()));
    expect(result.current.isOver).toBe(false);
  });

  it('highlights on enter and clears on the matching leave', () => {
    const { result } = renderHook(() => useOsFileDrop(vi.fn()));
    act(() => { result.current.dropProps.onDragEnter(dragEvent()); });
    expect(result.current.isOver).toBe(true);
    act(() => { result.current.dropProps.onDragLeave(dragEvent()); });
    expect(result.current.isOver).toBe(false);
  });

  it('does not flicker when the drag crosses a child element', () => {
    const { result } = renderHook(() => useOsFileDrop(vi.fn()));
    act(() => { result.current.dropProps.onDragEnter(dragEvent()); }); // into the row
    act(() => { result.current.dropProps.onDragEnter(dragEvent()); }); // into its label
    act(() => { result.current.dropProps.onDragLeave(dragEvent()); }); // out of the row box
    expect(result.current.isOver).toBe(true);
    act(() => { result.current.dropProps.onDragLeave(dragEvent()); }); // out of the label
    expect(result.current.isOver).toBe(false);
  });

  it('never goes negative, so a stray leave cannot arm the next enter', () => {
    const { result } = renderHook(() => useOsFileDrop(vi.fn()));
    act(() => { result.current.dropProps.onDragLeave(dragEvent()); });
    act(() => { result.current.dropProps.onDragLeave(dragEvent()); });
    act(() => { result.current.dropProps.onDragEnter(dragEvent()); });
    expect(result.current.isOver).toBe(true);
    act(() => { result.current.dropProps.onDragLeave(dragEvent()); });
    expect(result.current.isOver).toBe(false);
  });

  it('ignores an internal row drag -- dragging a row over a row must not light it up', () => {
    const onFiles = vi.fn();
    const { result } = renderHook(() => useOsFileDrop(onFiles));
    const e = dragEvent({ osFiles: false, internal: true });
    act(() => { result.current.dropProps.onDragEnter(e); });
    expect(result.current.isOver).toBe(false);
    expect(e.preventDefault).not.toHaveBeenCalled();
    act(() => { result.current.dropProps.onDrop(e); });
    expect(onFiles).not.toHaveBeenCalled();
  });

  it('claims the drag from the panel behind it', () => {
    const { result } = renderHook(() => useOsFileDrop(vi.fn()));
    const e = dragEvent();
    act(() => { result.current.dropProps.onDragEnter(e); });
    expect(e.preventDefault).toHaveBeenCalled();
    expect(e.stopPropagation).toHaveBeenCalled();
  });

  it('emits the dropped files once and clears the highlight', () => {
    const onFiles = vi.fn();
    const { result } = renderHook(() => useOsFileDrop(onFiles));
    const f = aFile();
    act(() => { result.current.dropProps.onDragEnter(dragEvent()); });
    act(() => { result.current.dropProps.onDrop(dragEvent({ files: [f] })); });
    expect(onFiles).toHaveBeenCalledTimes(1);
    expect(onFiles).toHaveBeenCalledWith([f]);
    expect(result.current.isOver).toBe(false);
  });

  it('does not call back for a drop carrying no files', () => {
    const onFiles = vi.fn();
    const { result } = renderHook(() => useOsFileDrop(onFiles));
    act(() => { result.current.dropProps.onDrop(dragEvent({ files: [] })); });
    expect(onFiles).not.toHaveBeenCalled();
  });

  it('accepts nothing while disabled', () => {
    const onFiles = vi.fn();
    const { result } = renderHook(() => useOsFileDrop(onFiles, true));
    act(() => { result.current.dropProps.onDragEnter(dragEvent()); });
    expect(result.current.isOver).toBe(false);
    act(() => { result.current.dropProps.onDrop(dragEvent({ files: [aFile()] })); });
    expect(onFiles).not.toHaveBeenCalled();
  });

  it('sets a copy cursor on dragover', () => {
    const { result } = renderHook(() => useOsFileDrop(vi.fn()));
    const e = dragEvent();
    act(() => { result.current.dropProps.onDragOver(e); });
    expect(e.preventDefault).toHaveBeenCalled();
    expect(e.dataTransfer.dropEffect).toBe('copy');
  });
});

// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useRef } from 'react';
import { useEditorContentSync, type ContentSyncEditor } from './useEditorContentSync';

/** The smallest thing that behaves like a Monaco editor for this hook. */
function fakeEditor(initial: string) {
  let text = initial;
  let selection: unknown = { id: 'sel' };
  const calls = { executeEdits: 0, applyEdits: 0, setSelection: 0 };
  const editor = {
    getModel: () => ({
      getValue: () => text,
      getFullModelRange: () => ({ range: true }),
      applyEdits: (edits: { text: string }[]) => { calls.applyEdits++; text = edits[0].text; },
    }),
    getSelection: () => selection,
    setSelection: (s: unknown) => { calls.setSelection++; selection = s; },
    executeEdits: (_src: string, edits: { text: string }[]) => { calls.executeEdits++; text = edits[0].text; },
    pushUndoStop: () => {},
  };
  return { editor: editor as unknown as ContentSyncEditor, calls, read: () => text };
}

function mount(initialContent: string, target: ReturnType<typeof fakeEditor>, identity = 'a.md') {
  return renderHook(
    ({ content, id }: { content: string; id: string }) => {
      const ref = useRef<ContentSyncEditor | null>(target.editor);
      return useEditorContentSync({ editorRef: ref, content, identity: id });
    },
    { initialProps: { content: initialContent, id: identity } },
  );
}

describe('useEditorContentSync', () => {
  it('does nothing when the content prop already matches the buffer', () => {
    const t = fakeEditor('hello');
    const h = mount('hello', t);
    h.rerender({ content: 'hello', id: 'a.md' });
    expect(t.calls.executeEdits).toBe(0);
  });

  // The bug this exists for: the parent re-render lost the race with typing,
  // so the value that arrives is one the editor emitted keystrokes ago.
  it('ignores a STALE value the editor itself emitted', () => {
    const t = fakeEditor('h');
    const h = mount('h', t);
    act(() => { h.result.current.rememberEmission('he'); });
    act(() => { h.result.current.rememberEmission('hel'); });
    act(() => { h.result.current.rememberEmission('hell'); });
    // The editor is at 'hell'; React finally delivers 'he'.
    h.rerender({ content: 'he', id: 'a.md' });
    expect(t.calls.executeEdits).toBe(0);
    expect(t.read()).toBe('h');
  });

  it('applies a value the editor never emitted', () => {
    const t = fakeEditor('mine');
    const h = mount('mine', t);
    h.rerender({ content: 'an agent wrote this', id: 'a.md' });
    expect(t.calls.executeEdits).toBe(1);
    expect(t.read()).toBe('an agent wrote this');
  });

  it('restores the selection after an external apply, and never force-moves markers', () => {
    const t = fakeEditor('mine');
    const h = mount('mine', t);
    const spy = vi.spyOn(t.editor, 'executeEdits');
    h.rerender({ content: 'external', id: 'a.md' });
    const edits = spy.mock.calls[0][1] as { forceMoveMarkers: boolean }[];
    expect(edits[0].forceMoveMarkers).toBe(false);
    expect(t.calls.setSelection).toBe(1);
  });

  // A read-only editor refuses executeEdits, so an external push through it
  // would vanish with no error at all.
  it('pushes through the model when read-only', () => {
    const t = fakeEditor('mine');
    const h = renderHook(
      ({ content }: { content: string }) => {
        const ref = useRef<ContentSyncEditor | null>(t.editor);
        return useEditorContentSync({ editorRef: ref, content, identity: 'a.md', readOnly: true });
      },
      { initialProps: { content: 'mine' } },
    );
    h.rerender({ content: 'external' });
    expect(t.calls.executeEdits).toBe(0);
    expect(t.calls.applyEdits).toBe(1);
    expect(t.read()).toBe('external');
  });

  // Switching files must not let what you typed in the last one suppress the
  // new one, however unlikely the collision.
  it('forgets its emissions when the identity changes', () => {
    const t = fakeEditor('a-content');
    const h = mount('a-content', t);
    act(() => { h.result.current.rememberEmission('shared text'); });
    h.rerender({ content: 'shared text', id: 'b.md' });
    expect(t.calls.executeEdits).toBe(1);
    expect(t.read()).toBe('shared text');
  });

  it('survives an editor that is not mounted yet', () => {
    const h = renderHook(
      ({ content }: { content: string }) => {
        const ref = useRef<ContentSyncEditor | null>(null);
        return useEditorContentSync({ editorRef: ref, content, identity: 'a.md' });
      },
      { initialProps: { content: 'x' } },
    );
    expect(() => h.rerender({ content: 'y' })).not.toThrow();
  });
});

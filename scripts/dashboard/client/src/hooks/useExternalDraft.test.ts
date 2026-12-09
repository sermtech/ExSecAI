// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useExternalDraft } from './useExternalDraft';

const mount = (remote: string, identity = 'wf-1') =>
  renderHook(
    ({ r, id }: { r: string; id: string }) => useExternalDraft(r, id),
    { initialProps: { r: remote, id: identity } },
  );

describe('useExternalDraft', () => {
  it('starts as the remote text, clean', () => {
    const h = mount('server text');
    expect(h.result.current.value).toBe('server text');
    expect(h.result.current.dirty).toBe(false);
    expect(h.result.current.remoteChanged).toBe(false);
  });

  it('adopts a remote change silently while there is nothing to lose', () => {
    const h = mount('v1');
    h.rerender({ r: 'v2', id: 'wf-1' });
    expect(h.result.current.value).toBe('v2');
    expect(h.result.current.dirty).toBe(false);
    expect(h.result.current.remoteChanged).toBe(false);
  });

  // The defect this hook replaces: five editors on the Workflows page reset
  // their draft whenever a five-second poll saw the file change, and while a
  // loop runs the agent rewrites prd.md and appends to guardrails.md on every
  // iteration. Unsaved edits vanished with no message.
  it('NEVER discards unsaved edits when the remote changes', () => {
    const h = mount('v1');
    act(() => { h.result.current.setValue('my unsaved work'); });
    h.rerender({ r: 'an agent rewrote this', id: 'wf-1' });
    expect(h.result.current.value).toBe('my unsaved work');
    expect(h.result.current.dirty).toBe(true);
  });

  it('reports the conflict instead of resolving it', () => {
    const h = mount('v1');
    act(() => { h.result.current.setValue('mine'); });
    h.rerender({ r: 'theirs', id: 'wf-1' });
    expect(h.result.current.remoteChanged).toBe(true);
    expect(h.result.current.remote).toBe('theirs');
  });

  it('does not cry conflict when the remote is unchanged', () => {
    const h = mount('v1');
    act(() => { h.result.current.setValue('mine'); });
    h.rerender({ r: 'v1', id: 'wf-1' });
    expect(h.result.current.remoteChanged).toBe(false);
  });

  it('typing back to the original text is not dirty', () => {
    const h = mount('v1');
    act(() => { h.result.current.setValue('v2'); });
    act(() => { h.result.current.setValue('v1'); });
    expect(h.result.current.dirty).toBe(false);
  });

  it('acceptRemote takes theirs and goes clean', () => {
    const h = mount('v1');
    act(() => { h.result.current.setValue('mine'); });
    h.rerender({ r: 'theirs', id: 'wf-1' });
    act(() => { h.result.current.acceptRemote(); });
    expect(h.result.current.value).toBe('theirs');
    expect(h.result.current.dirty).toBe(false);
    expect(h.result.current.remoteChanged).toBe(false);
  });

  it('keepMine silences the notice but keeps the edits dirty', () => {
    const h = mount('v1');
    act(() => { h.result.current.setValue('mine'); });
    h.rerender({ r: 'theirs', id: 'wf-1' });
    act(() => { h.result.current.keepMine(); });
    expect(h.result.current.remoteChanged).toBe(false);
    expect(h.result.current.value).toBe('mine');
    expect(h.result.current.dirty).toBe(true);
  });

  it('a further remote change after keepMine is reported again', () => {
    const h = mount('v1');
    act(() => { h.result.current.setValue('mine'); });
    h.rerender({ r: 'theirs', id: 'wf-1' });
    act(() => { h.result.current.keepMine(); });
    h.rerender({ r: 'theirs again', id: 'wf-1' });
    expect(h.result.current.remoteChanged).toBe(true);
  });

  it('markSaved re-baselines, so the save echoing back is not a conflict', () => {
    const h = mount('v1');
    act(() => { h.result.current.setValue('mine'); });
    act(() => { h.result.current.markSaved('mine'); });
    expect(h.result.current.dirty).toBe(false);
    h.rerender({ r: 'mine', id: 'wf-1' });
    expect(h.result.current.remoteChanged).toBe(false);
    expect(h.result.current.value).toBe('mine');
  });

  // markSaved takes the text that was ACTUALLY written, and it is required.
  // When it defaulted to the current draft, anything typed while the save was
  // in flight was re-baselined as saved without ever being sent: the editor
  // went clean, no further auto-save fired, and those characters were lost.
  it('keeps text typed DURING an in-flight save dirty', () => {
    const h = mount('v1');
    act(() => { h.result.current.setValue('sent'); });
    // ... the request is in flight, and the user keeps typing ...
    act(() => { h.result.current.setValue('sent + typed after'); });
    // ... now the response for "sent" arrives.
    act(() => { h.result.current.markSaved('sent'); });

    expect(h.result.current.value).toBe('sent + typed after');
    expect(h.result.current.dirty).toBe(true);
  });

  // Switching to another workflow, branch or file must not carry a draft or a
  // conflict across -- they belong to the thing you left.
  it('resets completely when the identity changes', () => {
    const h = mount('v1', 'wf-1');
    act(() => { h.result.current.setValue('mine'); });
    h.rerender({ r: 'other thing', id: 'wf-2' });
    expect(h.result.current.value).toBe('other thing');
    expect(h.result.current.dirty).toBe(false);
    expect(h.result.current.remoteChanged).toBe(false);
  });
});

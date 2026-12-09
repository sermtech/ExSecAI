// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';

import { EMPTY_HISTORY, commitEdit, forgetMoves, recordMove, redoEdit, undoEdit, undoKeyAction, type EditHistory } from './edit-history';

type D = string | null;
const start = (): EditHistory<D> => EMPTY_HISTORY as EditHistory<D>;

describe('edit history over the draft', () => {
  it('undo walks back through every edit, to "nothing unsaved", and redo walks forward again', () => {
    let h = start();
    h = commitEdit(h, 'a');
    h = commitEdit(h, 'ab');
    expect(h.draft).toBe('ab');
    let u = undoEdit(h, {});
    expect(u.history.draft).toBe('a');
    u = undoEdit(u.history, {});
    expect(u.history.draft).toBeNull();
    expect(undoEdit(u.history, {}).history).toBe(u.history);
    let r = redoEdit(u.history, {});
    r = redoEdit(r.history, {});
    expect(r.history.draft).toBe('ab');
    expect(redoEdit(r.history, {}).history).toBe(r.history);
  });

  it('a new edit after an undo drops the redo branch', () => {
    let h = commitEdit(commitEdit(start(), 'a'), 'ab');
    h = undoEdit(h, {}).history;
    h = commitEdit(h, 'ac');
    expect(h.future).toHaveLength(0);
    expect(redoEdit(h, {}).history.draft).toBe('ac');
  });

  it('an edit that changes nothing is not a step', () => {
    const h = commitEdit(start(), 'a');
    expect(commitEdit(h, 'a')).toBe(h);
  });

  it('typing into one field is ONE step: same key in a row coalesces', () => {
    let h = start();
    h = commitEdit(h, 'x', 'patch:n1:prompt');
    h = commitEdit(h, 'xy', 'patch:n1:prompt');
    h = commitEdit(h, 'xyz', 'patch:n1:prompt');
    expect(undoEdit(h, {}).history.draft).toBeNull();
    // A different field, or any other edit between, starts a new step.
    h = commitEdit(h, 'xyz!', 'patch:n1:label');
    expect(undoEdit(h, {}).history.draft).toBe('xyz');
  });

  it('an undo ends the coalescing run, so the next keystroke is its own step', () => {
    let h = commitEdit(commitEdit(start(), 'x', 'k'), 'xy', 'k');
    h = commitEdit(h, 'q', 'other');
    h = undoEdit(h, {}).history;
    h = commitEdit(h, 'xyz', 'k');
    expect(undoEdit(h, {}).history.draft).toBe('xy');
  });

  it('a move is a step: undo hands back the old positions to apply and redo the new ones', () => {
    let h = commitEdit(start(), 'a');
    h = recordMove(h, { n1: { x: 0, y: 0 } });
    const u = undoEdit(h, { n1: { x: 50, y: 9 }, n2: { x: 1, y: 1 } });
    expect(u.history.draft).toBe('a');
    expect(u.positions).toEqual({ n1: { x: 0, y: 0 } });
    const r = redoEdit(u.history, { n1: { x: 0, y: 0 } });
    expect(r.positions).toEqual({ n1: { x: 50, y: 9 } });
    // The draft step under it still undoes after the move.
    expect(undoEdit(u.history, {}).history.draft).toBeNull();
  });

  it('a move with no positions records nothing', () => {
    const h = start();
    expect(recordMove(h, {})).toBe(h);
  });
});

describe('which key means undo or redo', () => {
  const key = (over: Partial<{ key: string; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean; target: unknown }>) =>
    ({ key: 'z', ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, target: null, ...over });

  it('Ctrl+Z undoes; Ctrl+Shift+Z and Ctrl+Y redo; Cmd works as Ctrl', () => {
    expect(undoKeyAction(key({ ctrlKey: true }))).toBe('undo');
    expect(undoKeyAction(key({ ctrlKey: true, shiftKey: true, key: 'Z' }))).toBe('redo');
    expect(undoKeyAction(key({ ctrlKey: true, key: 'y' }))).toBe('redo');
    expect(undoKeyAction(key({ metaKey: true }))).toBe('undo');
  });

  it('plain Z, Alt combos and other letters are not undo', () => {
    expect(undoKeyAction(key({}))).toBeNull();
    expect(undoKeyAction(key({ ctrlKey: true, altKey: true }))).toBeNull();
    expect(undoKeyAction(key({ ctrlKey: true, key: 'x' }))).toBeNull();
  });

  it('inside a text field the browser keeps its own text undo', () => {
    const input = { closest: (sel: string) => (sel.includes('input') ? {} : null) };
    expect(undoKeyAction(key({ ctrlKey: true, target: input }))).toBeNull();
  });

  // Fix round 1, finding 8: Monaco types through an EditContext div, not an input.
  it('never inside a nokey region, a role=textbox, a dialog or the chat panel', () => {
    for (const html of [
      '<div class="nokey"><div id="t"></div></div>',
      '<div role="textbox" id="t"></div>',
      '<div role="dialog"><button id="t"></button></div>',
      '<aside data-chat-panel-open="true"><button id="t"></button></aside>',
    ]) {
      document.body.innerHTML = html;
      expect(undoKeyAction(key({ ctrlKey: true, target: document.getElementById('t') })), html).toBeNull();
    }
    document.body.innerHTML = '<button id="t"></button>';
    expect(undoKeyAction(key({ ctrlKey: true, target: document.getElementById('t') }))).toBe('undo');
    document.body.innerHTML = '';
  });
});

describe('a Tidy replaces every position (fix round 1, finding 3)', () => {
  it('forgetMoves drops the move steps on both stacks and keeps every draft step in order', () => {
    let h = commitEdit(start(), 'a');
    h = recordMove(h, { n1: { x: 0, y: 0 } });
    h = commitEdit(h, 'ab');
    h = recordMove(h, { n1: { x: 5, y: 5 } });
    h = undoEdit(h, { n1: { x: 9, y: 9 } }).history; // a move now waits on the redo stack
    const f = forgetMoves(h);
    expect(f.past.map((s) => s.kind)).toEqual(['draft', 'draft']);
    expect(f.future).toHaveLength(0);
    expect(undoEdit(f, {}).positions).toBeNull();
    expect(undoEdit(f, {}).history.draft).toBe('a');
  });

  it('with no move steps it changes nothing', () => {
    const h = commitEdit(start(), 'a');
    expect(forgetMoves(h)).toBe(h);
  });
});

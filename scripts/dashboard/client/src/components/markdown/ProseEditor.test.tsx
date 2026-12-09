// @vitest-environment jsdom
// The task checkbox drawn in place of `[ ]` / `[x]` is a control, so it gets the
// touch-target floor: a 24px button with a mouse, 44px on a finger (the same
// shape as ui/TouchCheckbox), never a 13px native checkbox.
import { describe, it, expect, afterEach } from 'vitest';
import { render, cleanup, waitFor, fireEvent } from '@testing-library/react';
import ProseEditor, { type ProseEditorHandle } from './ProseEditor';

afterEach(cleanup);

describe('ProseEditor task checkbox', () => {
  it('is a role=checkbox button with its own hit area, and toggles the marker', async () => {
    let doc = '- [ ] write tests\n';
    const { container } = render(<ProseEditor content={doc} onChange={(v) => { doc = v; }} />);
    const box = await waitFor(() => {
      const el = container.querySelector('.cm-task-checkbox');
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    expect(box.tagName).toBe('BUTTON');
    expect(box.getAttribute('role')).toBe('checkbox');
    expect(box.getAttribute('aria-checked')).toBe('false');
    expect(container.querySelector('input[type="checkbox"]')).toBeNull();
    fireEvent.mouseDown(box);
    expect(doc).toBe('- [x] write tests\n');
  });
});

/*
 * CROSS-08 (2026-10-27): Tab indents inside the editor, so a keyboard user who
 * tabs in is held there -- Escape then Tab leaves (CodeMirror's tab-focus
 * mode), but nothing said so, and the focused editor drew no outline. The hint
 * is the editor's accessible description and is shown while it has focus.
 */
describe('ProseEditor keyboard escape hint', () => {
  it('describes how to leave, and links the description to the editable surface', async () => {
    const { container } = render(<ProseEditor content="text" onChange={() => {}} />);
    const content = await waitFor(() => {
      const el = container.querySelector('.cm-content');
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    const id = content.getAttribute('aria-describedby');
    expect(id).toBeTruthy();
    expect(document.getElementById(id as string)?.textContent).toMatch(/Esc then Tab to leave/);
  });

  it('a read-only editor captures no Tab and carries no hint', async () => {
    const { container } = render(<ProseEditor content="text" onChange={() => {}} readOnly />);
    await waitFor(() => expect(container.querySelector('.cm-content')).not.toBeNull());
    expect(container.textContent).not.toMatch(/Esc then Tab/);
  });
});

/*
 * Off the caret's line the editor hides markdown syntax, and a link's `(url)`
 * is syntax. But lezer tags a BARE `https://...` as `URL` too, so every bare
 * link in a note vanished, leaving `- ` on its line (2026-10-28). The editor
 * here is unfocused, which hides everything that counts as syntax.
 */
describe('ProseEditor links', () => {
  it('shows every URL that is the text itself, and hides only a link destination', async () => {
    const doc = 'bare https://x.com/a?s=20 here\n\n'
      + 'www.example.com\n\n'
      + '<https://auto.example/c>\n\n'
      + 'see [the docs](https://hidden.example/d)\n\n'
      // A URL in a link's TEXT is the text, though its parent is the Link too.
      + '[https://shown.example/f](https://hidden.example/g)\n\n'
      + '[see https://inline.example/h now](https://hidden.example/i)\n\n'
      + '[ref]: https://ref.example/e\n';
    const { container } = render(<ProseEditor content={doc} onChange={() => {}} />);
    const content = await waitFor(() => {
      const el = container.querySelector('.cm-content');
      expect(el?.textContent).toContain('the docs');
      return el as HTMLElement;
    });
    const text = content.textContent ?? '';
    expect(text).toContain('https://x.com/a?s=20');
    expect(text).toContain('www.example.com');
    expect(text).toContain('https://auto.example/c');
    expect(text).toContain('https://ref.example/e');
    expect(text).toContain('https://shown.example/f');
    expect(text).toContain('https://inline.example/h');
    expect(text).not.toContain('https://hidden.example');
  });
});

/*
 * The toolbar's syntax in the editor itself (spec D5, D6) and the two ways a
 * command reaches it: the handle the toolbar calls, and the shortcuts (D8).
 */
describe('ProseEditor highlight, callouts and commands', () => {
  it('draws ==text== as a highlight with its equals signs hidden off the caret line', async () => {
    const { container } = render(<ProseEditor content={'remember ==this== today\n'} onChange={() => {}} />);
    const content = await waitFor(() => {
      const el = container.querySelector('.cm-content');
      expect(el?.textContent).toContain('this');
      return el as HTMLElement;
    });
    expect(content.textContent).not.toContain('==');
  });

  it('colors a GitHub alert by its type, every line of it', async () => {
    const { container } = render(<ProseEditor content={'> [!WARNING]\n> disk full\n\nafter\n'} onChange={() => {}} />);
    await waitFor(() => expect(container.querySelectorAll('.cm-callout-warning').length).toBe(2));
    expect(container.querySelector('.cm-callout-title')?.textContent).toContain('WARNING');
  });

  it('runs a command through its handle and reports the text', async () => {
    let doc = 'hello\n';
    const handle: { current: ProseEditorHandle | null } = { current: null };
    const { container } = render(<ProseEditor ref={handle} content={doc} onChange={(v) => { doc = v; }} />);
    await waitFor(() => expect(container.querySelector('.cm-content')).not.toBeNull());
    handle.current?.run({ kind: 'heading', level: 2 });
    expect(doc).toBe('## hello\n');
  });

  it('binds Ctrl+B to bold', async () => {
    let doc = 'x\n';
    const { container } = render(<ProseEditor content={doc} onChange={(v) => { doc = v; }} />);
    const content = await waitFor(() => {
      const el = container.querySelector('.cm-content');
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    fireEvent.keyDown(content, { key: 'b', code: 'KeyB', ctrlKey: true });
    expect(doc).toBe('****x\n');
  });
});

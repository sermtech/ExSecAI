// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { useImperativeHandle, useState, type ComponentProps, type Ref } from 'react';
import { render, screen, waitFor, fireEvent, cleanup, act } from '@testing-library/react';
import MarkdownEditor from './MarkdownEditor';
import type { FormatCommand } from '../../lib/markdown-commands';

// What the toolbar asked the prose editor to do, through its handle.
const ran: FormatCommand[] = [];

// Neither editor runs meaningfully in jsdom, and these tests are about which
// one you get, not what it does. Each stand-in reports the props that matter.
// `data-testid="*-ctrl-s"` stands in for each editor's own Ctrl+S binding.
vi.mock('../files/SimpleMonacoEditor', () => ({
  default: ({ content, onChange, filePath, onSave }: {
    content: string; onChange: (v: string) => void; filePath: string; onSave?: () => void;
  }) => (
    <>
      <textarea data-testid="source" data-filepath={filePath} value={content}
        onChange={e => onChange(e.target.value)} />
      <span data-testid="source-ctrl-s" onClick={() => onSave?.()} />
    </>
  ),
}));
vi.mock('./ProseEditor', () => ({
  default: function ProseStandIn({ content, onChange, onSave, placeholder, ref }: {
    content: string; onChange: (v: string) => void; onSave?: () => void; placeholder?: string;
    ref?: Ref<{ run(cmd: FormatCommand): void }>;
  }) {
    useImperativeHandle(ref, () => ({ run: (cmd: FormatCommand) => { ran.push(cmd); } }), []);
    return (
    <>
      <textarea data-testid="prose" value={content} placeholder={placeholder} onChange={e => onChange(e.target.value)} />
      <span data-testid="prose-ctrl-s" onClick={() => onSave?.()} />
    </>
    );
  },
}));

afterEach(cleanup);
beforeEach(() => { localStorage.clear(); ran.length = 0; });

const DOC = '# Unique Heading Marker\n\nbody text';
const MIXED = 'crlf line\r\nlf line\nmore\n';
const noop = () => {};

/** A caller that feeds the editor's own edits back, as every real caller does. */
function Controlled({ initial = DOC, ...rest }: { initial?: string } & Partial<ComponentProps<typeof MarkdownEditor>>) {
  const [text, setText] = useState(initial);
  return <MarkdownEditor content={text} onChange={setText} {...rest} />;
}

const prose = () => waitFor(() => expect(screen.getByTestId('prose')).toBeTruthy());
const source = () => waitFor(() => expect(screen.getByTestId('source')).toBeTruthy());

describe('MarkdownEditor modes', () => {
  it('opens in prose, where you type into the rendered document', async () => {
    render(<MarkdownEditor content={DOC} onChange={noop} />);
    await prose();
    expect(screen.queryByTestId('source')).toBeNull();
  });

  it('Source switches to the raw editor', async () => {
    render(<MarkdownEditor content={DOC} onChange={noop} />);
    await prose();
    fireEvent.click(screen.getByRole('button', { name: /^source$/i }));
    await source();
    expect(screen.queryByTestId('prose')).toBeNull();
  });

  it('Prose switches back', async () => {
    render(<MarkdownEditor content={DOC} onChange={noop} />);
    fireEvent.click(screen.getByRole('button', { name: /^source$/i }));
    await source();
    fireEvent.click(screen.getByRole('button', { name: /^prose$/i }));
    await prose();
  });

  it('offers no Split, which was removed', async () => {
    render(<MarkdownEditor content={DOC} onChange={noop} />);
    await prose();
    expect(screen.queryByRole('button', { name: /split/i })).toBeNull();
  });

  it('a read-only document is rendered, with nothing to switch', async () => {
    render(<MarkdownEditor content={DOC} onChange={noop} readOnly />);
    expect(await screen.findByText('Unique Heading Marker')).toBeTruthy();
    expect(screen.queryByTestId('prose')).toBeNull();
    expect(screen.queryByTestId('source')).toBeNull();
    expect(screen.queryByRole('button', { name: /^prose$/i })).toBeNull();
  });
});

/**
 * The safety rule, and it outranks the user's preference: prose can only give
 * back what it was given when the document has ONE kind of line ending. These
 * files are machine-read, so a file it cannot return unchanged opens as source
 * -- which preserves bytes exactly -- and says why.
 */
describe('MarkdownEditor refuses prose for a document it cannot return unchanged', () => {
  it('forces source for mixed line endings', async () => {
    render(<MarkdownEditor content={MIXED} onChange={noop} />);
    await source();
    expect(screen.queryByTestId('prose')).toBeNull();
  });

  it('says why, rather than just behaving oddly', async () => {
    render(<MarkdownEditor content={MIXED} onChange={noop} />);
    await source();
    expect(screen.getByRole('status').textContent).toMatch(/mixes line endings/i);
  });

  it('disables the Prose control instead of letting it do nothing', async () => {
    render(<MarkdownEditor content={MIXED} onChange={noop} />);
    await source();
    expect(screen.getByRole('button', { name: /^prose$/i })).toHaveProperty('disabled', true);
  });

  it('overrides even a stored preference for prose', async () => {
    localStorage.setItem('markdown.mode.mixed', 'prose');
    render(<MarkdownEditor content={MIXED} onChange={noop} modeKey="mixed" />);
    await source();
  });

  it('says nothing when the document is fine', async () => {
    render(<MarkdownEditor content={DOC} onChange={noop} />);
    await prose();
    expect(screen.queryByRole('status')).toBeNull();
  });
});

describe('MarkdownEditor mode memory', () => {
  it('remembers the chosen mode under its modeKey', async () => {
    const { unmount } = render(<MarkdownEditor content={DOC} onChange={noop} modeKey="ralph-prd" />);
    fireEvent.click(screen.getByRole('button', { name: /^source$/i }));
    await source();
    unmount();

    render(<MarkdownEditor content={DOC} onChange={noop} modeKey="ralph-prd" />);
    await source();
  });

  it('two modeKeys do not share a memory', async () => {
    const { unmount } = render(<MarkdownEditor content={DOC} onChange={noop} modeKey="a" />);
    fireEvent.click(screen.getByRole('button', { name: /^source$/i }));
    await source();
    unmount();

    render(<MarkdownEditor content={DOC} onChange={noop} modeKey="b" />);
    await prose();
  });

  it('without a modeKey it does not write anything down', async () => {
    render(<MarkdownEditor content={DOC} onChange={noop} />);
    fireEvent.click(screen.getByRole('button', { name: /^source$/i }));
    await source();
    expect(Object.keys(localStorage)).toEqual([]);
  });

  // Anyone who used this before prose existed has 'preview' or 'split' stored.
  // Both meant "not the raw editor", so both land in prose rather than in a
  // mode that no longer exists.
  it('reads a pre-prose stored mode as prose', async () => {
    for (const legacy of ['preview', 'split']) {
      localStorage.setItem('markdown.mode.legacy', legacy);
      const { unmount } = render(<MarkdownEditor content={DOC} onChange={noop} modeKey="legacy" />);
      await prose();
      unmount();
    }
  });
});

describe('MarkdownEditor editing', () => {
  it('reports what was typed in prose', async () => {
    const onChange = vi.fn();
    render(<MarkdownEditor content={DOC} onChange={onChange} />);
    await prose();
    fireEvent.change(screen.getByTestId('prose'), { target: { value: 'typed' } });
    expect(onChange).toHaveBeenCalledWith('typed');
  });

  it('reports what was typed in source', async () => {
    const onChange = vi.fn();
    render(<MarkdownEditor content={DOC} onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: /^source$/i }));
    await source();
    fireEvent.change(screen.getByTestId('source'), { target: { value: 'typed' } });
    expect(onChange).toHaveBeenCalledWith('typed');
  });

  it('names the buffer for the source editor', async () => {
    render(<MarkdownEditor content={DOC} onChange={noop} filePath="prd.md" />);
    fireEvent.click(screen.getByRole('button', { name: /^source$/i }));
    await source();
    expect(screen.getByTestId('source').getAttribute('data-filepath')).toBe('prd.md');
  });

  // Save is reachable from BOTH modes now. It used to be drawn only alongside
  // the raw editor, which would leave prose with no save button at all.
  it('offers Save in prose as well as source', async () => {
    const onSave = vi.fn();
    render(<Controlled onSave={onSave} />);
    await prose();
    fireEvent.change(screen.getByTestId('prose'), { target: { value: 'edited' } });
    fireEvent.click(screen.getByRole('button', { name: /save/i }));
    expect(onSave).toHaveBeenCalled();
  });

  it('offers no Save when no save handler was given', async () => {
    render(<MarkdownEditor content={DOC} onChange={noop} />);
    await prose();
    expect(screen.queryByRole('button', { name: /save/i })).toBeNull();
  });
});

// One row above the document on every device (spec D2, approved 2026-10-28):
// formatting on the left, Save / Prose / Source on the right. It used to float
// over the text's corner with a mouse; floating, it sat on a phone's H1.
describe('MarkdownEditor toolbar', () => {
  it('is one in-flow row above the document, holding formatting and the mode buttons', async () => {
    render(<MarkdownEditor content={DOC} onChange={noop} onSave={noop} />);
    await prose();
    const bar = screen.getByRole('toolbar', { name: 'Formatting' });
    expect((bar.getAttribute('class') ?? '').split(/\s+/)).not.toContain('absolute');
    expect(bar.compareDocumentPosition(screen.getByTestId('prose')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    for (const name of [/^bold/i, /save/i, /^prose$/i, /^source$/i]) {
      expect(bar.contains(screen.getByRole('button', { name }))).toBe(true);
    }
  });

  it('sends a toolbar command to the prose editor', async () => {
    render(<MarkdownEditor content={DOC} onChange={noop} />);
    await prose();
    fireEvent.click(screen.getByRole('button', { name: /^bold/i }));
    expect(ran).toEqual([{ kind: 'inline', mark: 'bold' }]);
  });

  it('shows no formatting in source mode, only Save and the modes', async () => {
    render(<MarkdownEditor content={DOC} onChange={noop} onSave={noop} />);
    await prose();
    fireEvent.click(screen.getByRole('button', { name: /^source$/i }));
    await source();
    expect(screen.queryByRole('toolbar', { name: 'Formatting' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^bold/i })).toBeNull();
    expect(screen.getByRole('button', { name: /^prose$/i })).toBeTruthy();
  });

  it('shows no toolbar at all when read-only', () => {
    render(<MarkdownEditor content={DOC} onChange={noop} readOnly />);
    expect(screen.queryByRole('toolbar')).toBeNull();
  });

  it('a narrow row moves the mode switch into More', async () => {
    render(<MarkdownEditor content={DOC} onChange={noop} />);
    await prose();
    const modes = screen.getByRole('button', { name: /^source$/i }).closest('[data-row-only]');
    expect(modes).not.toBeNull();
  });

  it('its buttons are 44px tall on a finger', async () => {
    render(<MarkdownEditor content={DOC} onChange={noop} onSave={noop} />);
    await prose();
    for (const name of [/save/i, /prose/i, /source/i]) {
      const t = (screen.getByRole('button', { name }).getAttribute('class') ?? '').split(/\s+/);
      expect(t).toContain('coarse:min-h-11');
    }
  });
});

/*
 * SAVE IS GATED ON A REAL CHANGE (2026-10-27). The root of two P0 data losses:
 * the toolbar Save and Ctrl+S were ALWAYS live, so a task editor holding text
 * from before a run wrote "Status: Paused" back over the server's "Completed"
 * (TASKS-01), and a memory file restored as "" wrote "" over 43 bytes, and over
 * core.md on live (LIBB-01). Save now acts only when the text differs from what
 * the editor was last given from outside -- a load, a server refresh, a save.
 */
describe('MarkdownEditor saves only a real change', () => {
  const saveButton = () => screen.getByRole('button', { name: /save/i }) as HTMLButtonElement;

  it('Save is disabled, and Ctrl+S does nothing, until the text is edited', async () => {
    const onSave = vi.fn();
    render(<Controlled onSave={onSave} />);
    await prose();
    expect(saveButton().disabled).toBe(true);
    fireEvent.click(screen.getByTestId('prose-ctrl-s'));
    expect(onSave).not.toHaveBeenCalled();
    fireEvent.change(screen.getByTestId('prose'), { target: { value: 'edited' } });
    expect(saveButton().disabled).toBe(false);
    fireEvent.click(screen.getByTestId('prose-ctrl-s'));
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it('gates Ctrl+S in source mode too', async () => {
    const onSave = vi.fn();
    render(<Controlled onSave={onSave} />);
    fireEvent.click(screen.getByRole('button', { name: /^source$/i }));
    await source();
    fireEvent.click(screen.getByTestId('source-ctrl-s'));
    expect(onSave).not.toHaveBeenCalled();
  });

  it('typing back to the loaded text is clean again', async () => {
    render(<Controlled onSave={noop} />);
    await prose();
    fireEvent.change(screen.getByTestId('prose'), { target: { value: 'edited' } });
    fireEvent.change(screen.getByTestId('prose'), { target: { value: DOC } });
    expect(saveButton().disabled).toBe(true);
  });

  it('content that arrives from OUTSIDE (a load, a server refresh) is the new clean state (TASKS-01, LIBB-01)', async () => {
    const onSave = vi.fn();
    const { rerender } = render(<MarkdownEditor content="" onChange={noop} onSave={onSave} />);
    await prose();
    // The file loads after mount; then the server rewrites it after a run.
    rerender(<MarkdownEditor content="Status: Paused" onChange={noop} onSave={onSave} />);
    expect(saveButton().disabled).toBe(true);
    rerender(<MarkdownEditor content="Status: Completed" onChange={noop} onSave={onSave} />);
    expect(saveButton().disabled).toBe(true);
    fireEvent.click(screen.getByTestId('prose-ctrl-s'));
    expect(onSave).not.toHaveBeenCalled();
  });

  it('after a save the text is clean; a save that resolves false (failed, already shown) stays dirty', async () => {
    let fail = false;
    const onSave = vi.fn(() => Promise.resolve(fail ? false : undefined));
    render(<Controlled onSave={onSave} />);
    await prose();
    fireEvent.change(screen.getByTestId('prose'), { target: { value: 'one' } });
    await act(async () => { fireEvent.click(saveButton()); });
    expect(saveButton().disabled).toBe(true);

    fail = true;
    fireEvent.change(screen.getByTestId('prose'), { target: { value: 'two' } });
    await act(async () => { fireEvent.click(saveButton()); });
    expect(saveButton().disabled).toBe(false);
  });

  it('a caller that tracks its own dirty state decides', async () => {
    const onSave = vi.fn();
    const { rerender } = render(<MarkdownEditor content={DOC} onChange={noop} onSave={onSave} dirty />);
    await prose();
    expect(saveButton().disabled).toBe(false);
    rerender(<MarkdownEditor content={DOC} onChange={noop} onSave={onSave} dirty={false} />);
    expect(saveButton().disabled).toBe(true);
    fireEvent.click(screen.getByTestId('prose-ctrl-s'));
    expect(onSave).not.toHaveBeenCalled();
  });

  it('hideToolbarSave drops the duplicate button but keeps a gated Ctrl+S (TASKS-15, LIBA-18, BUILD-34)', async () => {
    const onSave = vi.fn();
    render(<Controlled onSave={onSave} hideToolbarSave />);
    await prose();
    expect(screen.queryByRole('button', { name: /save/i })).toBeNull();
    fireEvent.change(screen.getByTestId('prose'), { target: { value: 'edited' } });
    fireEvent.click(screen.getByTestId('prose-ctrl-s'));
    expect(onSave).toHaveBeenCalledTimes(1);
  });
});

/*
 * TASKS-27: Source mode is Monaco, which @monaco-editor/react fetches from
 * cdn.jsdelivr.net. Offline it showed "Loading..." forever, and the choice was
 * remembered, so the next editor opened stuck too. It now gives up visibly.
 */
describe('MarkdownEditor when the source editor never loads', () => {
  it('shows an error after the timeout and offers prose', async () => {
    vi.useFakeTimers();
    try {
      render(<MarkdownEditor content={DOC} onChange={noop} modeKey="stuck" />);
      fireEvent.click(screen.getByRole('button', { name: /^source$/i }));
      await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
      expect(screen.getByRole('alert').textContent).toMatch(/source editor did not load/i);
      fireEvent.click(screen.getByRole('button', { name: /use prose/i }));
      expect(localStorage.getItem('markdown.mode.stuck')).toBe('prose');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('MarkdownEditor placeholder', () => {
  it('passes a caller placeholder to prose, and keeps the default otherwise', async () => {
    const { unmount } = render(<MarkdownEditor content="" onChange={noop} placeholder="Describe what this task should do" />);
    await prose();
    expect(screen.getByTestId('prose').getAttribute('placeholder')).toBe('Describe what this task should do');
    unmount();
    render(<MarkdownEditor content="" onChange={noop} />);
    await prose();
    expect(screen.getByTestId('prose').getAttribute('placeholder')).toBe('Start writing...');
  });

  it('without onSave there is no toolbar Save at all', async () => {
    render(<Controlled />);
    await prose();
    fireEvent.change(screen.getByTestId('prose'), { target: { value: 'edited' } });
    expect(screen.queryByRole('button', { name: /save/i })).toBeNull();
  });
});

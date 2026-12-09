// @vitest-environment jsdom
/**
 * The picker only PICKS: it lists the groups it is handed, filters them, and
 * reports the expression chosen (without braces). Where the text lands is the
 * field's business and is covered with the form in `TypedSettings.test.tsx`.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';

import ReferencePicker from './ReferencePicker';
import type { ReferenceGroup } from '../../lib/references';

afterEach(cleanup);

const GROUPS: ReferenceGroup[] = [
  { title: 'Trigger event', entries: [{ label: 'trigger', expr: 'trigger' }, { label: 'mails', expr: 'trigger.mails' }] },
  { title: 'File text', entries: [{ label: 'rules/voice.md', expr: 'file "rules/voice.md"' }], note: 'Cut short; type the rest by hand.' },
];

describe('ReferencePicker', () => {
  it('reports the expression, not the label, so a file reference keeps its quotes', () => {
    const onInsert = vi.fn();
    render(<ReferencePicker groups={GROUPS} onInsert={onInsert} onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'rules/voice.md' }));
    expect(onInsert).toHaveBeenCalledWith('file "rules/voice.md"');
    fireEvent.click(screen.getByRole('button', { name: 'mails' }));
    expect(onInsert).toHaveBeenLastCalledWith('trigger.mails');
  });

  it('shows each group under its title, with its note', () => {
    render(<ReferencePicker groups={GROUPS} onInsert={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByText('Trigger event')).toBeTruthy();
    expect(screen.getByText('File text')).toBeTruthy();
    expect(screen.getByText('Cut short; type the rest by hand.')).toBeTruthy();
  });

  it('filters on the expression, drops groups with no match, and says when nothing matches', () => {
    render(<ReferencePicker groups={GROUPS} onInsert={vi.fn()} onClose={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('filter references'), { target: { value: 'TRIGGER.mai' } });
    expect(screen.getByRole('button', { name: 'mails' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'trigger' })).toBeNull();
    expect(screen.queryByText('File text')).toBeNull();

    fireEvent.change(screen.getByLabelText('filter references'), { target: { value: 'zzz' } });
    expect(screen.getByText('Nothing to reference here yet.')).toBeTruthy();
  });

  it('says so, rather than showing an empty box, when there are no groups', () => {
    render(<ReferencePicker groups={[]} onInsert={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByText('Nothing to reference here yet.')).toBeTruthy();
  });

  it('keeps an empty group that carries a note, so the owner is told what to do', () => {
    render(<ReferencePicker groups={[{ title: 'File text', entries: [], note: 'No files yet. Make one in the Files tab.' }]} onInsert={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByText('File text')).toBeTruthy();
    expect(screen.getByText(/Make one in the Files tab/)).toBeTruthy();
  });

  it('but hides it while a filter is typed (nothing matches, and the note is not a match)', () => {
    render(<ReferencePicker groups={[{ title: 'File text', entries: [], note: 'No files yet.' }]} onInsert={vi.fn()} onClose={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('filter references'), { target: { value: 'x' } });
    expect(screen.queryByText('File text')).toBeNull();
  });

  it('closes', () => {
    const onClose = vi.fn();
    render(<ReferencePicker groups={GROUPS} onInsert={vi.fn()} onClose={onClose} />);
    fireEvent.click(screen.getByRole('button', { name: 'close references' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

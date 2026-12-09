// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import WorkspaceAccessSelect from './WorkspaceAccessSelect';

vi.mock('../hooks/useWorkspaces', () => ({
  useWorkspaces: () => ({ data: [{ id: 'w1', name: 'Church site' }, { id: 'w2', name: 'Notes' }] }),
}));

afterEach(cleanup);

describe('WorkspaceAccessSelect', () => {
  it('offers "No project (data root)" first, then every workspace by name', () => {
    render(<WorkspaceAccessSelect value={{}} onChange={vi.fn()} />);
    const options = Array.from((screen.getByLabelText('Run inside') as HTMLSelectElement).options).map((o) => o.textContent);
    expect(options).toEqual(['No project (data root)', 'Church site', 'Notes']);
  });

  it('shows no access select until a workspace is chosen', () => {
    render(<WorkspaceAccessSelect value={{}} onChange={vi.fn()} />);
    expect(screen.queryByLabelText('Access')).toBeNull();
  });

  it('choosing a workspace reports it with access defaulting to read-only', () => {
    const onChange = vi.fn();
    render(<WorkspaceAccessSelect value={{}} onChange={onChange} />);
    fireEvent.change(screen.getByLabelText('Run inside'), { target: { value: 'w1' } });
    expect(onChange).toHaveBeenCalledWith({ workspace: 'w1', access: 'read-only' });
  });

  it('with a workspace set, the access select shows plain labels and reports a change', () => {
    const onChange = vi.fn();
    render(<WorkspaceAccessSelect value={{ workspace: 'w1', access: 'read-only' }} onChange={onChange} />);
    const access = screen.getByLabelText('Access') as HTMLSelectElement;
    expect(Array.from(access.options).map((o) => o.textContent)).toEqual([
      'Read only - can look, cannot change',
      'Full - can edit files',
    ]);
    fireEvent.change(access, { target: { value: 'full' } });
    expect(onChange).toHaveBeenCalledWith({ workspace: 'w1', access: 'full' });
  });

  it('choosing "No project" clears both fields', () => {
    const onChange = vi.fn();
    render(<WorkspaceAccessSelect value={{ workspace: 'w1', access: 'full' }} onChange={onChange} />);
    fireEvent.change(screen.getByLabelText('Run inside'), { target: { value: '' } });
    expect(onChange).toHaveBeenCalledWith({});
  });

  it('keeps a saved workspace id selectable even when the list no longer has it', () => {
    render(<WorkspaceAccessSelect value={{ workspace: 'gone', access: 'full' }} onChange={vi.fn()} />);
    expect((screen.getByLabelText('Run inside') as HTMLSelectElement).value).toBe('gone');
  });
});

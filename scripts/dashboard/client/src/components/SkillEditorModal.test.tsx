// @vitest-environment jsdom
/**
 * LIBA-09: a read-only (global) skill offered a Save, a Source toggle and
 * "Ctrl+S to save", and Save silently did nothing. The viewer now renders the
 * document read-only and offers no save affordance at all.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ConfirmContext } from '../contexts/confirm-context-value';

const api = vi.hoisted(() => ({ fetchSkill: vi.fn(), updateSkill: vi.fn() }));
vi.mock('../lib/api', () => api);
vi.mock('./RemoteChangedNotice', () => ({ default: () => null }));
vi.mock('./markdown/MarkdownEditor', () => ({
  default: (p: { readOnly?: boolean; onSave?: () => void }) => (
    <div data-testid="editor" data-readonly={String(!!p.readOnly)} data-has-save={String(!!p.onSave)} />
  ),
}));

import SkillEditorModal from './SkillEditorModal';

function renderModal() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <ConfirmContext.Provider value={vi.fn(async () => true)}>
        <SkillEditorModal isOpen skillName="apple-design" onClose={vi.fn()} />
      </ConfirmContext.Provider>
    </QueryClientProvider>,
  );
}

afterEach(cleanup);

describe('SkillEditorModal', () => {
  it('a global skill is read-only: no Save, no save hint, the editor renders read-only', async () => {
    api.fetchSkill.mockResolvedValue({ name: 'apple-design', content: '# A', editable: false, source: 'Global Pi' });
    renderModal();
    const editor = await screen.findByTestId('editor');
    expect(editor.dataset.readonly).toBe('true');
    expect(editor.dataset.hasSave).toBe('false');
    expect(screen.queryByRole('button', { name: /Save/ })).toBeNull();
    expect(screen.queryByText(/Ctrl\+S/)).toBeNull();
    expect(screen.getByText(/Read-only - Global Pi/)).toBeTruthy();
  });

  it('an app skill is editable and keeps its one Save', async () => {
    api.fetchSkill.mockResolvedValue({ name: 'apple-design', content: '# A', editable: true });
    renderModal();
    const editor = await screen.findByTestId('editor');
    expect(editor.dataset.readonly).toBe('false');
    expect(screen.getAllByRole('button', { name: /Save/ })).toHaveLength(1);
  });
});

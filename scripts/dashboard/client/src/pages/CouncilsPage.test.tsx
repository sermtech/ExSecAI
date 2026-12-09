// @vitest-environment jsdom
/**
 * The hop between the workspace councils drawer and the create form: the drawer
 * hands the workspace over in the URL (/councils?new=1&dir=...), and this page
 * opens the form already pointed at it. Without this, "+ New council" in a
 * workspace would open an EMPTY form and the attachment would be lost.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import CouncilsPage from './CouncilsPage';
import type { ModelInfo } from '../lib/types';

const MODELS: ModelInfo[] = [
  { provider: 'openai', id: 'gpt-x', name: 'GPT X', api: 'openai-completions', reasoning: false },
];

vi.mock('../hooks/useCouncils', () => ({
  useCouncils: () => ({ data: [] }),
  useCouncil: () => ({ data: null, isLoading: false }),
  useCouncilTemplates: () => ({ data: [] }),
  useSuggestPanel: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useCreateCouncil: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useUpdateCouncil: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useStartCouncil: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useStopCouncil: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useContinueCouncil: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useInjectCouncil: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useDeleteCouncil: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useSaveCouncilAsTemplate: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useExportCouncilVerdict: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useScheduleCouncil: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useUnscheduleCouncil: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));
vi.mock('../hooks/useModels', () => ({ useModels: () => ({ models: MODELS, isLoading: false }) }));
vi.mock('../hooks/useSkills', () => ({ useSkills: () => ({ data: [] }) }));
vi.mock('../hooks/useToast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('../contexts/confirm-context-value', () => ({ useConfirm: () => vi.fn().mockResolvedValue(true) }));
vi.mock('../hooks/useSettings', () => ({ useSettings: () => ({ data: {} }) }));

const renderAt = (url: string) =>
  render(<MemoryRouter initialEntries={[url]}><CouncilsPage /></MemoryRouter>);

const wsField = () => screen.getByLabelText('Workspace directory') as HTMLInputElement;

beforeEach(() => { vi.clearAllMocks(); });
afterEach(cleanup);

describe('CouncilsPage workspace hand-off', () => {
  it('opens the create form prefilled with the directory from the URL', () => {
    renderAt(`/councils?new=1&dir=${encodeURIComponent('E:\\PROJECTS\\app')}`);
    expect(wsField().value).toBe('E:\\PROJECTS\\app');
  });

  it('opens no form at all without the parameter', () => {
    renderAt('/councils');
    expect(screen.queryByLabelText('Workspace directory')).toBeNull();
  });
});

describe('one h1 per page (BUILD-14 pattern)', () => {
  it('with nothing open, the rail heading is the page h1', () => {
    renderAt('/councils');
    const h1s = screen.getAllByRole('heading', { level: 1 });
    expect(h1s.map((h) => h.textContent)).toEqual(['Councils']);
  });

  it('with the create form open, the form title is the only h1', () => {
    renderAt('/councils?new=1');
    const h1s = screen.getAllByRole('heading', { level: 1 });
    expect(h1s).toHaveLength(1);
    expect(h1s[0].textContent).not.toBe('Councils');
  });
});

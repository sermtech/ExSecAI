// @vitest-environment jsdom
/**
 * The paused-session config editor (D-044) is a centred dialog with a mouse and a
 * bottom sheet on a phone (calm redesign: "config -> sheet"). Both carry the same
 * controls and both Apply through the same handler.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import PausedConfigEditor from './PausedConfigEditor';
import type { LiveAssistConfig } from '../../lib/types';

const mobile = vi.hoisted(() => ({ value: false }));
vi.mock('../../hooks/useIsMobile', () => ({ useIsMobile: () => mobile.value }));
vi.mock('../../lib/api', () => ({
  fetchAgents: async () => [{ name: 'admin-assistant', role: 'Helps' }, { name: 'coder', role: 'Codes' }],
  fetchSkills: async () => [{ name: 'google-all' }],
}));
vi.mock('../ui/BottomSheet', () => ({
  default: ({ children, label }: { children: ReactNode; label: string }) => (
    <div data-testid="sheet" role="dialog" aria-label={label}>{children}</div>
  ),
}));

const CONFIG: LiveAssistConfig = {
  agentName: 'admin-assistant', agentDescription: '', skills: ['google-all'],
  sessionMode: 'sliding', transcriptionModel: 'server-stt',
} as LiveAssistConfig;

beforeEach(() => { mobile.value = false; });
afterEach(cleanup);

function renderEditor(onSave = vi.fn()) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <PausedConfigEditor config={CONFIG} onSave={onSave} onClose={() => {}} />
    </QueryClientProvider>,
  );
  return onSave;
}

describe('PausedConfigEditor', () => {
  it('is a centred dialog with a mouse', () => {
    renderEditor();
    expect(screen.queryByTestId('sheet')).toBeNull();
    expect(screen.getByRole('dialog', { name: 'Edit session config' })).toBeTruthy();
  });

  it('is a bottom sheet on a phone, with the same controls and Apply', () => {
    mobile.value = true;
    const onSave = renderEditor();
    expect(screen.getByTestId('sheet')).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'Custom description' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Remove skill google-all' }));
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(onSave).toHaveBeenCalledWith({ skills: [] });
  });
});

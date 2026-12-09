// @vitest-environment jsdom
/**
 * Desk chat settings (docs/plans/2026-10-21-desk-chat-hotkey.md): the switch,
 * the chat hotkey, which agent hears it (the General chat or a project's
 * agent), and whether each press continues the conversation or starts a new
 * one. A server refusal is shown beside the controls.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, waitFor, fireEvent } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import DeskChatSettings from './DeskChatSettings';
import { getDeskDictationStatus, updateVoiceConfig, type VoiceDeskSettings } from '../../lib/api/voice';
import { fetchWorkspaces } from '../../lib/api/workspaces';
import { defaultVoiceConfig } from '../../lib/voiceTestKit';

vi.mock('../../lib/api/voice', () => ({ getDeskDictationStatus: vi.fn(), updateVoiceConfig: vi.fn() }));
vi.mock('../../lib/api/workspaces', () => ({ fetchWorkspaces: vi.fn() }));

function wrapper({ children }: { children: ReactNode }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
}

const DESK: VoiceDeskSettings = {
  enabled: true, hotkey: 'numpad_multiply', cues: 'marimba', prerollMs: 400, maxSeconds: 120,
  stop: 'hold', output: 'paste', headsetEnabled: false, headsetStop: 'toggle', headsetOutput: 'paste', silenceMs: 1500,
  chatEnabled: false, chatHotkey: 'ctrl+numpad_multiply', chatStop: 'hold', chatOutput: 'agent',
  chatTarget: 'general', chatConversation: 'continue',
};
const KEYS = [
  { name: 'numpad_multiply', label: 'Numpad *', bareSafe: true },
  { name: 'f9', label: 'F9', bareSafe: false },
];

async function renderChat(desk: VoiceDeskSettings = DESK) {
  render(<DeskChatSettings desk={desk} isOpen />, { wrapper });
  await screen.findByRole('option', { name: 'ExSecAI' });
  await screen.findByRole('option', { name: 'F9' });
}

beforeEach(() => {
  vi.mocked(getDeskDictationStatus).mockReset().mockResolvedValue({
    status: { enabled: true, state: 'armed', detail: '', mic: null, hotkey: null, chatHotkey: null, pid: 1 },
    keys: KEYS, stopModes: ['hold', 'toggle', 'silence'], outputs: ['paste', 'composer', 'agent'], headsetHotkey: 'media_play_pause', modifiers: ['ctrl', 'alt', 'shift', 'win'], cues: ['marimba', 'pop', 'beeps', 'off'],
  });
  vi.mocked(updateVoiceConfig).mockReset().mockResolvedValue(defaultVoiceConfig());
  vi.mocked(fetchWorkspaces).mockReset().mockResolvedValue([
    { id: 'fw-1', name: 'ExSecAI', directory: 'E:/x' },
  ] as never);
});

afterEach(cleanup);

describe('DeskChatSettings', () => {
  it('the switch saves chatEnabled', async () => {
    await renderChat();
    fireEvent.click(screen.getByLabelText('Enable desk chat'));
    await waitFor(() => expect(updateVoiceConfig).toHaveBeenCalledWith({ desk: { chatEnabled: true } }));
  });

  it('shows the chat chord in its own picker', async () => {
    await renderChat();
    expect((screen.getByLabelText('Chat hotkey key') as HTMLSelectElement).value).toBe('numpad_multiply');
  });

  it('lists the General chat first, then every project agent, and saves the pick', async () => {
    await renderChat();
    const select = screen.getByLabelText('Desk chat agent') as HTMLSelectElement;
    expect([...select.options].map((o) => o.textContent)).toEqual(['General chat', 'ExSecAI']);
    fireEvent.change(select, { target: { value: 'workspace:fw-1' } });
    await waitFor(() => expect(updateVoiceConfig).toHaveBeenCalledWith({ desk: { chatTarget: 'workspace:fw-1' } }));
  });

  it('a target whose project is gone still shows, named as missing', async () => {
    await renderChat({ ...DESK, chatTarget: 'workspace:fw-gone' });
    expect(screen.getByRole('option', { name: 'Missing project (fw-gone)' })).toBeTruthy();
  });

  it('stop mode and output pickers save, and the output offers Send to the agent', async () => {
    await renderChat();
    fireEvent.change(screen.getByLabelText('Chat stop'), { target: { value: 'toggle' } });
    await waitFor(() => expect(updateVoiceConfig).toHaveBeenCalledWith({ desk: { chatStop: 'toggle' } }));
    const out = screen.getByLabelText('Chat output') as HTMLSelectElement;
    expect(out.value).toBe('agent');
    expect([...out.options].map((o) => o.textContent)).toContain('Send to the agent');
    fireEvent.change(out, { target: { value: 'paste' } });
    await waitFor(() => expect(updateVoiceConfig).toHaveBeenCalledWith({ desk: { chatOutput: 'paste' } }));
  });

  it('saves the conversation choice', async () => {
    await renderChat();
    fireEvent.change(screen.getByLabelText('Desk chat conversation'), { target: { value: 'new' } });
    await waitFor(() => expect(updateVoiceConfig).toHaveBeenCalledWith({ desk: { chatConversation: 'new' } }));
  });

  it('shows the server refusal beside the controls', async () => {
    vi.mocked(updateVoiceConfig).mockRejectedValue(new Error('numpad_multiply already starts dictation; pick another chat hotkey'));
    await renderChat();
    fireEvent.click(screen.getByLabelText('Enable desk chat'));
    expect(await screen.findByText(/already starts dictation/)).toBeTruthy();
  });
});

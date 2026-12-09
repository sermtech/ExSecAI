// @vitest-environment jsdom
/**
 * Desk dictation settings: the hotkey is composed from a key plus modifier
 * checkboxes, a key that is not bare-safe is never saved without a modifier
 * (the server would 400 it), and the helper's state is shown as a sentence.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, waitFor, fireEvent } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import DeskDictationSettings from './DeskDictationSettings';
import {
  getDeskDictationStatus, updateVoiceConfig,
  type DeskDictationInfo, type VoiceDeskSettings,
} from '../../lib/api/voice';
import { defaultVoiceConfig } from '../../lib/voiceTestKit';

vi.mock('../../lib/api/voice', () => ({
  getDeskDictationStatus: vi.fn(),
  updateVoiceConfig: vi.fn(),
}));

function wrapper({ children }: { children: ReactNode }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
}

const DESK: VoiceDeskSettings = {
  enabled: true, hotkey: 'ctrl+f9', cues: 'marimba', prerollMs: 400, maxSeconds: 120,
  stop: 'hold', output: 'paste', headsetEnabled: false, headsetStop: 'toggle',
  headsetOutput: 'paste', silenceMs: 1500,
  chatEnabled: false, chatHotkey: 'ctrl+numpad_multiply', chatStop: 'hold', chatOutput: 'agent',
  chatTarget: 'general', chatConversation: 'continue',
};

function info(over: Partial<DeskDictationInfo['status']> = {}): DeskDictationInfo {
  return {
    status: { enabled: true, state: 'armed', detail: '', mic: 'Desk Mic', hotkey: 'ctrl+f9', chatHotkey: null, pid: 1, ...over },
    keys: [
      { name: 'numpad_multiply', label: 'Numpad *', bareSafe: true },
      { name: 'f9', label: 'F9', bareSafe: false },
      { name: 'space', label: 'Space', bareSafe: false },
    ],
    modifiers: ['ctrl', 'alt', 'shift', 'win'],
    cues: ['marimba', 'pop', 'beeps', 'off'],
    stopModes: ['hold', 'toggle', 'silence', 'endword', 'smartturn'],
    outputs: ['paste', 'paste_enter', 'composer', 'composer_send'],
    headsetHotkey: 'media_play_pause',
  };
}

/** The option values a select offers, in order. */
function optionValues(label: string): string[] {
  return Array.from((screen.getByLabelText(label) as HTMLSelectElement).options).map((o) => o.value);
}

async function renderDesk(desk: VoiceDeskSettings = DESK, status = info()) {
  vi.mocked(getDeskDictationStatus).mockResolvedValue(status);
  render(<DeskDictationSettings desk={desk} isOpen />, { wrapper });
  await waitFor(() => expect(getDeskDictationStatus).toHaveBeenCalled());
  // Keys arrive with the status query.
  await screen.findByRole('option', { name: 'Space' });
}

beforeEach(() => {
  vi.mocked(getDeskDictationStatus).mockReset();
  vi.mocked(updateVoiceConfig).mockReset().mockResolvedValue(defaultVoiceConfig());
});

afterEach(cleanup);

describe('DeskDictationSettings', () => {
  it('shows the current hotkey parsed back into key and modifiers', async () => {
    await renderDesk();
    expect((screen.getByLabelText('Hotkey key') as HTMLSelectElement).value).toBe('f9');
    expect(screen.getByLabelText('Ctrl').getAttribute('aria-checked')).toBe('true');
    expect(screen.getByLabelText('Alt').getAttribute('aria-checked')).toBe('false');
  });

  it('ticking Ctrl on a non-bare-safe key saves ctrl+<key> in canonical order', async () => {
    await renderDesk({ ...DESK, hotkey: 'alt+f9' });
    fireEvent.click(screen.getByLabelText('Ctrl'));
    await waitFor(() =>
      expect(updateVoiceConfig).toHaveBeenCalledWith({ desk: { hotkey: 'ctrl+alt+f9' } }));
  });

  it('a non-bare-safe key with no modifier is not saved and says why', async () => {
    await renderDesk({ ...DESK, hotkey: 'ctrl+f9' });
    fireEvent.click(screen.getByLabelText('Ctrl'));
    expect(updateVoiceConfig).not.toHaveBeenCalled();
    expect(screen.getByText(/needs at least one modifier/i)).toBeTruthy();
    // Ticking a modifier afterwards completes the chord and saves it.
    fireEvent.click(screen.getByLabelText('Shift'));
    await waitFor(() =>
      expect(updateVoiceConfig).toHaveBeenCalledWith({ desk: { hotkey: 'shift+f9' } }));
  });

  it('choosing a non-bare-safe key from a bare-safe hotkey does not save', async () => {
    await renderDesk({ ...DESK, hotkey: 'numpad_multiply' });
    fireEvent.change(screen.getByLabelText('Hotkey key'), { target: { value: 'space' } });
    expect(updateVoiceConfig).not.toHaveBeenCalled();
    expect(screen.getByText(/needs at least one modifier/i)).toBeTruthy();
  });

  it('changing sounds saves desk.cues', async () => {
    await renderDesk();
    fireEvent.change(screen.getByLabelText('Dictation sounds'), { target: { value: 'beeps' } });
    await waitFor(() => expect(updateVoiceConfig).toHaveBeenCalledWith({ desk: { cues: 'beeps' } }));
  });

  it('shows the server reason next to the hotkey when a save is refused', async () => {
    vi.mocked(updateVoiceConfig).mockRejectedValue(new Error('unknown key "zz"'));
    await renderDesk();
    fireEvent.click(screen.getByLabelText('Alt'));
    expect(await screen.findByText(/unknown key "zz"/)).toBeTruthy();
  });

  it('shows the server detail for a conflict', async () => {
    await renderDesk(DESK, info({ state: 'conflict', detail: 'Butler desk helper is running' }));
    expect(await screen.findByText('Butler desk helper is running')).toBeTruthy();
  });

  it('shows the ready sentence and the mic name when armed', async () => {
    await renderDesk();
    expect(await screen.findByText('Ready: hold ctrl+f9 to dictate')).toBeTruthy();
    expect(screen.getByText('Desk Mic')).toBeTruthy();
  });

  it('shows the lookback under Timing and limits and saves it', async () => {
    await renderDesk();
    expect(screen.queryByLabelText('Lookback')).toBeNull();
    fireEvent.click(screen.getByText('Timing and limits'));
    fireEvent.change(screen.getByLabelText('Lookback'), { target: { value: '800' } });
    await waitFor(() => expect(updateVoiceConfig).toHaveBeenCalledWith({ desk: { prerollMs: 800 } }));
  });

  it('offers the stop modes and outputs the server serves, in plain words', async () => {
    await renderDesk();
    expect(optionValues('Hotkey stop')).toEqual(['hold', 'toggle', 'silence', 'endword', 'smartturn']);
    expect(optionValues('Hotkey output')).toEqual(['paste', 'paste_enter', 'composer', 'composer_send']);
    expect(screen.getAllByRole('option', { name: 'Press again to stop' }).length).toBeGreaterThan(0);
    expect(screen.getAllByRole('option', { name: /Paste and press Enter/ }).length).toBeGreaterThan(0);
  });

  it('keeps no client copy of the lists: a shorter served list renders shorter', async () => {
    const status = info();
    await renderDesk(DESK, { ...status, stopModes: ['hold', 'toggle'], outputs: ['paste'] });
    expect(optionValues('Hotkey stop')).toEqual(['hold', 'toggle']);
    expect(optionValues('Hotkey output')).toEqual(['paste']);
  });

  it('saves the hotkey stop and output', async () => {
    await renderDesk();
    fireEvent.change(screen.getByLabelText('Hotkey stop'), { target: { value: 'toggle' } });
    await waitFor(() => expect(updateVoiceConfig).toHaveBeenCalledWith({ desk: { stop: 'toggle' } }));
    fireEvent.change(screen.getByLabelText('Hotkey output'), { target: { value: 'composer' } });
    await waitFor(() => expect(updateVoiceConfig).toHaveBeenCalledWith({ desk: { output: 'composer' } }));
  });

  it('says press, not hold, when the hotkey toggles', async () => {
    await renderDesk({ ...DESK, stop: 'toggle' });
    expect(await screen.findByText('Ready: press ctrl+f9 to dictate')).toBeTruthy();
  });

  it('the headset toggle saves headsetEnabled and warns about Play/Pause', async () => {
    await renderDesk();
    expect(screen.getByText(/Play\/Pause/)).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Use the headset button for dictation'));
    await waitFor(() => expect(updateVoiceConfig).toHaveBeenCalledWith({ desk: { headsetEnabled: true } }));
  });

  it('the headset stop list is the served list minus hold, and saves', async () => {
    await renderDesk({ ...DESK, headsetEnabled: true });
    expect(optionValues('Headset stop')).toEqual(['toggle', 'silence', 'endword', 'smartturn']);
    fireEvent.change(screen.getByLabelText('Headset stop'), { target: { value: 'endword' } });
    await waitFor(() => expect(updateVoiceConfig).toHaveBeenCalledWith({ desk: { headsetStop: 'endword' } }));
    fireEvent.change(screen.getByLabelText('Headset output'), { target: { value: 'composer_send' } });
    await waitFor(() => expect(updateVoiceConfig).toHaveBeenCalledWith({ desk: { headsetOutput: 'composer_send' } }));
  });

  it('shows the silence length only when a binding stops on silence, and saves it', async () => {
    await renderDesk();
    expect(screen.queryByLabelText('Silence that ends it')).toBeNull();
    cleanup();
    await renderDesk({ ...DESK, headsetStop: 'silence' });
    fireEvent.change(screen.getByLabelText('Silence that ends it'), { target: { value: '2000' } });
    await waitFor(() => expect(updateVoiceConfig).toHaveBeenCalledWith({ desk: { silenceMs: 2000 } }));
  });
});

describe('DeskDictationSettings chat key', () => {
  it('status sentence names the chat key when the helper reports one', async () => {
    vi.mocked(getDeskDictationStatus).mockResolvedValue(
      info({ chatHotkey: 'ctrl+numpad_multiply' }),
    );
    render(<DeskDictationSettings desk={DESK} isOpen />, { wrapper });
    expect(await screen.findByText(/ctrl\+numpad_multiply to talk to an agent/)).toBeTruthy();
  });
});

// @vitest-environment jsdom
/**
 * The Settings page's Voice section. It exists as its own component rather than
 * as markup inside SettingsPage so this behaviour -- it draws the SAME panel the
 * microphone gear opens, as a pushed page on the group tapped (SET-06: the
 * page variant, not a modal) -- is testable without standing up the whole page
 * and its dozen API mocks. Visiting /settings does not mount it (only the Voice
 * section does), so the page itself starts no voice fetch.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import VoiceSettingsCard from './VoiceSettingsCard';
import { ConfirmProvider } from '../contexts/ConfirmContext';
import { getVoiceConfig, updateVoiceConfig } from '../lib/api/voice';
import { MIGRATION_MARKER } from '../lib/voiceSettingsMigration';
import { defaultVoiceConfig } from '../lib/voiceTestKit';

vi.mock('../lib/api/voice', () => ({
  getVoiceConfig: vi.fn(),
  updateVoiceConfig: vi.fn(),
  getCueManifest: vi.fn(async () => ({ engineVersion: 'kokoro-1', stages: {} })),
  getTtsEngines: vi.fn(async () => []),
  getDeskDictationStatus: vi.fn(async () => ({
    status: { enabled: false, state: 'off', detail: '', mic: null, hotkey: null, chatHotkey: null, pid: null },
    keys: [], modifiers: [], cues: [],
  })),
  getDeskShortcuts: vi.fn(async () => ({
    enabled: false, rows: [], problems: [], agents: [], keys: [], modifiers: [], dictationHotkey: null, chatHotkey: null,
    status: { enabled: false, state: 'off', detail: '', mic: null, hotkey: null, chatHotkey: null, pid: null },
  })),
}));

vi.mock('../hooks/useToast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('../hooks/useSettings', () => ({
  useChimeSetting: () => ({ enabled: true, setEnabled: vi.fn(), toggle: vi.fn() }),
}));

let initialUrl = '/settings?section=voice';
function wrapper({ children }: { children: ReactNode }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return (
    <QueryClientProvider client={qc}>
      <ConfirmProvider>
      <MemoryRouter initialEntries={['/settings', initialUrl]} initialIndex={1}>
        <Routes><Route path="/settings" element={<>{children}<LocationProbe /></>} /></Routes>
      </MemoryRouter>
      </ConfirmProvider>
    </QueryClientProvider>
  );
}

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="location">{loc.search}</div>;
}

beforeEach(() => {
  vi.mocked(getVoiceConfig).mockReset().mockResolvedValue(defaultVoiceConfig());
  vi.mocked(updateVoiceConfig).mockReset().mockResolvedValue(defaultVoiceConfig());
  localStorage.clear();
  localStorage.setItem(MIGRATION_MARKER, '1');
});

afterEach(cleanup);

describe('VoiceSettingsCard (Settings > Voice)', () => {
  beforeEach(() => { initialUrl = '/settings?section=voice'; });

  it('lists the seven groups with what each is doing, without opening the panel', async () => {
    render(<VoiceSettingsCard />, { wrapper });

    expect(screen.getByRole('heading', { name: 'Voice' })).toBeTruthy();
    for (const name of ['Microphone', 'End of turn', 'Wake word', 'Spoken replies', 'Agents', 'Desk PC', 'Recordings']) {
      expect(screen.getByRole('button', { name })).toBeTruthy();
    }
    // The summary is the panel's own (voice/voiceSummaries.ts), read from the config.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Agents' }).getAttribute('aria-describedby')).toBeTruthy());
    expect(screen.getByText('One agent')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('link', { name: 'Voice diagnostics' }).getAttribute('href')).toBe('/voice-diagnostics');
  });

  it('opens the tapped group IN PLACE, as a pushed page -- the same panel the gear opens', async () => {
    render(<VoiceSettingsCard />, { wrapper });

    fireEvent.click(screen.getByRole('button', { name: 'Wake word' }));

    expect(await screen.findByRole('heading', { name: 'Wake word' })).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByTestId('location').textContent).toBe('?section=voice&voice=wake');
    // Proof it is the real panel and not a stand-in: the per-device wake
    // controls are reachable from here too, which is the requirement.
    expect(screen.getByLabelText(/interrupt while speaking/i)).toBeTruthy();
    expect(screen.getByLabelText(/quick re-arm/i)).toBeTruthy();
    // The group list is replaced by the group.
    expect(screen.queryByRole('button', { name: 'Recordings' })).toBeNull();
  });

  it('"< Voice" goes back to the group list, and Back is how it goes', async () => {
    render(<VoiceSettingsCard />, { wrapper });
    fireEvent.click(screen.getByRole('button', { name: 'Microphone' }));
    await screen.findByRole('heading', { name: 'Microphone' });

    fireEvent.click(screen.getByRole('button', { name: 'Voice' }));

    expect(await screen.findByRole('button', { name: 'Recordings' })).toBeTruthy();
    expect(screen.getByTestId('location').textContent).toBe('?section=voice');
  });

  it('a link naming a setting opens its group on it (what Settings search does)', async () => {
    initialUrl = '/settings?section=voice&voice=bargeIn';
    render(<VoiceSettingsCard />, { wrapper });

    expect(await screen.findByRole('heading', { name: 'Wake word' })).toBeTruthy();
    expect(document.querySelector('[data-setting="bargeIn"]')).toBeTruthy();

    // Opened by a link, not pushed by this page: going back drops the parameter.
    fireEvent.click(screen.getByRole('button', { name: 'Voice' }));
    expect(await screen.findByRole('button', { name: 'Recordings' })).toBeTruthy();
    expect(screen.getByTestId('location').textContent).toBe('?section=voice');
  });
});

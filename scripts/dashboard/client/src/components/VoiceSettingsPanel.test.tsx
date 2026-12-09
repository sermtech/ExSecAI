// @vitest-environment jsdom
/**
 * VoiceSettingsPanel -- the ONE voice settings surface (Phase 2c-ii of the voice
 * architecture cleanup). Replaces SttSettingsModal (503 lines) +
 * TtsSettingsModal (237).
 *
 * These tests assert BEHAVIOUR that the two modals had, not their markup: every
 * control still writes to the store it wrote to before. That is the point of the
 * phase -- the panel is a UI consolidation, so anything a user could change
 * before must still be changeable, and must still land in the same place.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, waitFor, fireEvent, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ConfirmProvider } from '../contexts/ConfirmContext';
import type { ReactNode } from 'react';
import VoiceSettingsPanel from './VoiceSettingsPanel';
import { getVoiceConfig, updateVoiceConfig, getTtsEngines } from '../lib/api/voice';
import { SERVER_TTS_ENGINES } from '../lib/ttsEngines';
import { MIGRATION_MARKER } from '../lib/voiceSettingsMigration';
import { defaultVoiceConfig } from '../lib/voiceTestKit';
import {
  VOICE_INPUT_DEFAULTS,
  VOICE_OUTPUT_DEFAULTS,
  VOICE_ENDPOINT_DEFAULTS,
  VOICE_CAPTURE_DEFAULTS,
  CAPTURE_MODELS,
} from '../lib/voiceDefaults';
import { listCaptureDevices, updateCaptureDeviceSettings } from '../lib/api/captures';
import { DECLARE_DEVICE_EVENT, type DeclareDeviceDetail } from '../lib/captureDeviceId';
import type { CaptureDevice } from '../lib/types/capture';

vi.mock('../lib/api/voice', () => ({
  getVoiceConfig: vi.fn(),
  updateVoiceConfig: vi.fn(),
  fetchWakeHeads: vi.fn(async () => [
    { id: 'hey_jarvis', phrase: 'hey jarvis', names: ['jarvis'], url: '/m/hey_jarvis.onnx', builtIn: true },
  ]),
  getCueManifest: vi.fn(async () => ({ engineVersion: 'kokoro-1', stages: {} })),
  // GET /api/tts/engines: the panel draws each engine's voice list from this.
  getTtsEngines: vi.fn(async () => [
    { id: 'kokoro', label: 'Kokoro', capabilities: { speed: true }, active: false, voices: [
      { id: 'af_heart', group: 'American English (Female)' },
      { id: 'am_adam', group: 'American English (Male)' },
    ] },
    { id: 'pocket', label: 'Pocket TTS', capabilities: { speed: false }, active: true, voices: [
      { id: 'alba', group: 'Pocket TTS voices' },
      { id: 'george', group: 'Pocket TTS voices' },
    ] },
  ]),
  getDeskDictationStatus: vi.fn(async () => ({
    status: { enabled: false, state: 'off', detail: '', mic: null, hotkey: null, chatHotkey: null, pid: null },
    keys: [], modifiers: [], cues: [],
  })),
  getDeskShortcuts: vi.fn(async () => ({
    enabled: false, rows: [], problems: [], agents: [], keys: [], modifiers: [], dictationHotkey: null, chatHotkey: null,
    status: { enabled: false, state: 'off', detail: '', mic: null, hotkey: null, chatHotkey: null, pid: null },
  })),
}));

/**
 * The capture-device registry, which since 2026-08-20 is where the two
 * per-device wake fields live (they were in localStorage, which is per ORIGIN --
 * one laptop on four addresses held four copies of one setting).
 */
let registry: CaptureDevice[] = [];
vi.mock('../lib/api/captures', () => ({
  listCaptureDevices: vi.fn(async () => registry),
  updateCaptureDeviceSettings: vi.fn(async () => registry[0]),
}));

const showToast = vi.fn();
vi.mock('../hooks/useToast', () => ({ useToast: () => ({ showToast }) }));

const setChimeEnabled = vi.fn();
vi.mock('../hooks/useSettings', () => ({
  useChimeSetting: () => ({ enabled: true, setEnabled: setChimeEnabled, toggle: vi.fn() }),
}));

function wrapper({ children }: { children: ReactNode }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={qc}><ConfirmProvider>{children}</ConfirmProvider></QueryClientProvider>;
}

/** Render the panel open and wait for the server config to land. */
async function open(props: Partial<React.ComponentProps<typeof VoiceSettingsPanel>> = {}) {
  const onClose = props.onClose ?? vi.fn();
  render(<VoiceSettingsPanel isOpen onClose={onClose} {...props} />, { wrapper });
  await waitFor(() => expect(vi.mocked(getVoiceConfig)).toHaveBeenCalled());
  await screen.findByRole('dialog');
  return { onClose };
}

beforeEach(() => {
  vi.mocked(getVoiceConfig).mockReset().mockResolvedValue(defaultVoiceConfig());
  vi.mocked(updateVoiceConfig).mockReset().mockResolvedValue(defaultVoiceConfig());
  showToast.mockReset();
  setChimeEnabled.mockReset();
  registry = [];
  vi.mocked(listCaptureDevices).mockClear();
  vi.mocked(updateCaptureDeviceSettings).mockClear();
  localStorage.clear();
  // The one-time legacy-store migration lives in useVoiceConfig. Mark it done so
  // it cannot fire an extra PUT and make these assertions ambiguous.
  localStorage.setItem(MIGRATION_MARKER, '1');
});

afterEach(cleanup);

/** The open group's content, without the rail (whose summaries repeat some of its text). */
function pane(group: string) {
  return within(screen.getByRole('region', { name: group }));
}

/** One group renders at a time: open it from the rail by its exact name. */
function goTo(group: string) {
  fireEvent.click(screen.getByRole('button', { name: group }));
}

describe('VoiceSettingsPanel', () => {
  it('renders nothing while closed', () => {
    const { container } = render(
      <VoiceSettingsPanel isOpen={false} onClose={vi.fn()} />, { wrapper },
    );
    expect(container.firstChild).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('offers the seven groups in its rail and opens on Microphone', async () => {
    await open();
    const rail = within(screen.getByRole('navigation', { name: /voice settings sections/i }));
    for (const name of ['Microphone', 'End of turn', 'Wake word', 'Spoken replies', 'Agents', 'Desk PC', 'Recordings']) {
      expect(rail.getByRole('button', { name })).toBeTruthy();
    }
    expect(screen.getByRole('heading', { level: 2, name: 'Microphone' })).toBeTruthy();
    expect(rail.getByRole('button', { name: 'Microphone' }).getAttribute('aria-current')).toBe('true');
    goTo('Wake word');
    expect(screen.getByRole('heading', { level: 2, name: 'Wake word' })).toBeTruthy();
    expect(screen.queryByRole('heading', { level: 2, name: 'Microphone' })).toBeNull();
  });

  it('search finds a setting by its OLD name and jumps to it, opening its disclosure', async () => {
    await open();
    fireEvent.change(screen.getByLabelText(/search voice settings/i), { target: { value: 'hard cap' } });
    const hit = screen.getByRole('button', { name: /pause that always ends a turn/i });
    expect(hit.textContent).toMatch(/end of turn/i);
    fireEvent.click(hit);
    expect(screen.getByRole('heading', { level: 2, name: 'End of turn' })).toBeTruthy();
    expect(screen.getByLabelText(/pause that always ends a turn/i)).toBeTruthy();
  });

  it('search says so when nothing matches', async () => {
    await open();
    fireEvent.change(screen.getByLabelText(/search voice settings/i), { target: { value: 'zzzz' } });
    expect(screen.getByText(/no setting matches/i)).toBeTruthy();
  });

  it('Escape in a non-empty search clears it instead of closing', async () => {
    const { onClose } = await open();
    const box = screen.getByLabelText(/search voice settings/i) as HTMLInputElement;
    fireEvent.change(box, { target: { value: 'voice' } });
    fireEvent.keyDown(box, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    await waitFor(() => expect(box.value).toBe(''));
  });

  it('closes on Escape', async () => {
    const { onClose } = await open();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });

  // --- Input section (was SttSettingsModal) -------------------------------

  it('saves the VAD mode to the server config', async () => {
    await open();
    fireEvent.click(screen.getByRole('button', { name: /push-to-talk/i }));
    await waitFor(() =>
      expect(updateVoiceConfig).toHaveBeenCalledWith({ input: { vadMode: 'push-to-talk' } }));
  });

  it('saves the transcript destination (dictation vs auto-send)', async () => {
    await open();
    fireEvent.click(screen.getByRole('button', { name: /auto-send/i }));
    await waitFor(() =>
      expect(updateVoiceConfig).toHaveBeenCalledWith({ input: { defaultMode: 'auto-send' } }));
  });

  it('saves the transcription compute device (cpu vs gpu)', async () => {
    // input.sttDevice, default 'cpu' (owner decision 2026-08-27). GPU restores
    // the previous Vulkan behavior; the value is an intent the server maps, so
    // the control offers exactly the two words the config accepts. There is
    // deliberately NO TTS twin -- kokoro's GPU path does not exist on this
    // stack (test/manual/tts-device-probe.mjs).
    await open();
    fireEvent.click(screen.getByRole('button', { name: /sound cleanup/i }));
    fireEvent.click(screen.getByRole('button', { name: /^gpu/i }));
    await waitFor(() =>
      expect(updateVoiceConfig).toHaveBeenCalledWith({ input: { sttDevice: 'gpu' } }));
  });

  it('saves the language, which is what the server derives the STT model from', async () => {
    await open();
    fireEvent.change(screen.getByLabelText(/language/i), { target: { value: 'es-ES' } });
    await waitFor(() =>
      expect(updateVoiceConfig).toHaveBeenCalledWith({ language: 'es-ES' }));
  });

  it('keeps the advanced mic tuning behind a disclosure, and saves it', async () => {
    await open();
    expect(screen.queryByLabelText(/noise suppression/i)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /sound cleanup/i }));
    fireEvent.click(screen.getByLabelText(/noise suppression/i));

    await waitFor(() =>
      expect(updateVoiceConfig).toHaveBeenCalledWith({ input: { noiseSuppression: false } }));
  });

  it('saves the getUserMedia constraint sliders (silence after speech)', async () => {
    await open();
    goTo('End of turn');
    fireEvent.click(screen.getByRole('button', { name: /^fine tuning$/i }));
    fireEvent.change(screen.getByLabelText(/pause before checking/i), { target: { value: '900' } });
    await waitFor(() =>
      expect(updateVoiceConfig).toHaveBeenCalledWith({ input: { silenceAfterSpeechMs: 900 } }));
  });

  // --- Wake word section --------------------------------------------------

  it('saves the wake threshold to the server config', async () => {
    // Phase 4c moved the wake settings out of localStorage into voice.json, so
    // the wake agent can no longer read a different store than the microphone
    // does. Before 4c this test asserted the localStorage write, deliberately.
    // The slider is openWakeWord's, so it is drawn only with that engine selected.
    const base = defaultVoiceConfig();
    vi.mocked(getVoiceConfig).mockResolvedValue({ ...base, wake: { ...base.wake, engine: 'openwakeword' as const } });
    await open();
    goTo('Wake word');
    fireEvent.click(screen.getByRole('button', { name: /^sensitivity$/i }));
    fireEvent.change(screen.getByLabelText(/wake sensitivity/i), { target: { value: '0.75' } });
    await waitFor(() =>
      expect(updateVoiceConfig).toHaveBeenCalledWith({ wake: { threshold: 0.75 } }));
  });

  it('does NOT offer barge-in, because nothing implements it', async () => {
    // It used to. Phase 4e deleted usePhoenix, barge-in's only consumer, and left
    // the checkbox here writing `wake.bargeIn` for nobody to read -- a control that
    // told the user they could talk over the reply when they could not. Wiring it
    // instead would be dead code by design: wake mode is the only mode with a
    // 'speaking' state, and there only the wake word interrupts (inventory row 12).
    await open();
    goTo('Wake word');
    expect(screen.queryByLabelText(/barge-in/i)).toBeNull();
  });

  it('leaves the wake settings alone when resetting the mic and speech defaults', async () => {
    // They are in the same file now, so a careless reset would sweep away wake
    // tuning that the button does not claim to touch.
    await open();
    fireEvent.click(screen.getByRole('button', { name: /reset mic and replies/i }));
    await waitFor(() => expect(updateVoiceConfig).toHaveBeenCalledTimes(1));
    expect(vi.mocked(updateVoiceConfig).mock.calls[0][0]).not.toHaveProperty('wake');
  });

  it('links to the voice diagnostics page (the iPhone discriminator)', async () => {
    await open();
    const link = screen.getByRole('link', { name: /diagnostics/i });
    expect(link.getAttribute('href')).toBe('/voice-diagnostics');
  });

  // --- Output section (was TtsSettingsModal) ------------------------------

  it('saves the TTS master toggle', async () => {
    await open();
    goTo('Spoken replies');
    fireEvent.click(screen.getByLabelText(/enable speech/i));
    await waitFor(() =>
      expect(updateVoiceConfig).toHaveBeenCalledWith({ output: { enabled: true } }));
  });

  it('offers this device and every server engine; choosing one saves it', async () => {
    // 2026-10-30: pocket is the default server engine (first audio ~76 ms);
    // the options come from core/tts-engines.js, the server's own table.
    await open();
    goTo('Spoken replies');
    expect(screen.getByRole('button', { name: /this device/i })).toBeTruthy();
    expect(screen.getByRole('button', { name: /pocket tts/i })).toBeTruthy();
    const kokoro = screen.getByRole('button', { name: /kokoro/i });
    expect(kokoro).toBeTruthy();
    fireEvent.click(kokoro);
    await waitFor(() =>
      expect(updateVoiceConfig).toHaveBeenCalledWith({ output: { backend: 'kokoro' } }));
  });

  it('tells the surface about a backend change, so it can silence the other one', async () => {
    const onOutputChange = vi.fn();
    await open({ onOutputChange });
    goTo('Spoken replies');
    fireEvent.click(screen.getByRole('button', { name: /kokoro/i }));
    expect(onOutputChange).toHaveBeenCalledWith({ backend: 'kokoro' });
  });

  // docs/plans/2026-10-27-tts-per-device-spec.md: replies speak per DEVICE, and
  // the global output.autoplay is the desk PC's switch only.
  it("'Speak replies on this device' saves THIS device's speech.autoplay, never output.autoplay", async () => {
    localStorage.setItem('exsecai.capture.deviceId', 'dev-laptop');
    registry = [{ deviceId: 'dev-laptop', name: 'Laptop', createdAt: '', lastSeenAt: '' }];
    await open();
    goTo('Spoken replies');
    await waitFor(() => expect(listCaptureDevices).toHaveBeenCalled());
    const box = screen.getByRole('checkbox', { name: 'Speak replies on this device' });
    expect(box.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(box);
    await waitFor(() =>
      expect(updateCaptureDeviceSettings).toHaveBeenCalledWith('dev-laptop', { speech: { autoplay: true } }));
    expect(updateVoiceConfig).not.toHaveBeenCalled();
  });

  it('shows the device switch on when this device has it on', async () => {
    localStorage.setItem('exsecai.capture.deviceId', 'dev-laptop');
    registry = [{ deviceId: 'dev-laptop', name: 'Laptop', createdAt: '', lastSeenAt: '', speech: { autoplay: true } }];
    await open();
    goTo('Spoken replies');
    await waitFor(() =>
      expect(screen.getByRole('checkbox', { name: 'Speak replies on this device' }).getAttribute('aria-checked')).toBe('true'));
  });

  // As the headset card does: the naming picker cannot open over this panel
  // (the panel is the top layer), so the switch waits, and says where to name it.
  it('an unnamed browser shows it off and disabled, and says where to name the device', async () => {
    const asked = vi.fn((e: Event) => {
      const detail = (e as CustomEvent<DeclareDeviceDetail>).detail;
      detail.handled = true;
      detail.answer = Promise.resolve(null);
    });
    window.addEventListener(DECLARE_DEVICE_EVENT, asked);
    try {
      await open();
      goTo('Spoken replies');
      const box = screen.getByRole('checkbox', { name: 'Speak replies on this device' }) as HTMLButtonElement;
      expect(box.getAttribute('aria-checked')).toBe('false');
      expect(box.disabled).toBe(true);
      expect(pane('Spoken replies').getByText(/not been named/i)).toBeTruthy();
      fireEvent.click(box);
      expect(asked).not.toHaveBeenCalled();
      expect(updateCaptureDeviceSettings).not.toHaveBeenCalled();
    } finally { window.removeEventListener(DECLARE_DEVICE_EVENT, asked); }
  });

  it('Spoken replies no longer carries the global auto-play switch', async () => {
    await open();
    goTo('Spoken replies');
    expect(screen.queryByLabelText(/auto-play agent replies/i)).toBeNull();
    expect(screen.queryByLabelText('Speak desk replies on this PC')).toBeNull();
  });

  it("'Speak desk replies on this PC' lives in Desk PC and saves output.autoplay", async () => {
    await open();
    goTo('Desk PC');
    fireEvent.click(screen.getByLabelText('Speak desk replies on this PC'));
    await waitFor(() =>
      expect(updateVoiceConfig).toHaveBeenCalledWith({ output: { autoplay: false } }));
  });

  it('saves the read-aloud mode', async () => {
    await open();
    goTo('Spoken replies');
    fireEvent.click(screen.getByRole('button', { name: /final reply only/i }));
    await waitFor(() =>
      expect(updateVoiceConfig).toHaveBeenCalledWith({ output: { autoplayMode: 'final' } }));
  });

  // The mode is shared by every device that speaks, so the desk switch (global
  // output.autoplay) no longer disables it -- it used to.
  it('keeps the read-aloud mode editable while the desk switch is off', async () => {
    const base = defaultVoiceConfig();
    vi.mocked(getVoiceConfig).mockResolvedValue({ ...base, output: { ...base.output, autoplay: false } });
    await open();
    goTo('Spoken replies');
    expect((screen.getByRole('button', { name: /final reply only/i }) as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByRole('button', { name: /as it is written/i }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("lists the selected engine's voices, grouped, and saves a change to ITS field", async () => {
    const onOutputChange = vi.fn();
    const base = defaultVoiceConfig();
    vi.mocked(getVoiceConfig).mockResolvedValue({ ...base, output: { ...base.output, backend: 'kokoro' } });
    await open({ onOutputChange });
    goTo('Spoken replies');
    await waitFor(() => expect(screen.getByRole('option', { name: 'am_adam' })).toBeTruthy());
    fireEvent.change(screen.getByLabelText(/^voice$/i), { target: { value: 'am_adam' } });
    await waitFor(() =>
      expect(updateVoiceConfig).toHaveBeenCalledWith({ output: { voice: 'am_adam' } }));
    // The surface needs to know, so it can restart a live TTS session with the
    // new voice -- that side effect belonged to the old modal's callers.
    expect(onOutputChange).toHaveBeenCalledWith({ voice: 'am_adam' });
  });

  it('on pocket: its own voices, saved as pocketVoice, and no speed slider', async () => {
    await open();
    goTo('Spoken replies');
    await waitFor(() => expect(screen.getByRole('option', { name: 'george' })).toBeTruthy());
    expect(screen.queryByRole('option', { name: 'am_adam' })).toBeNull();
    fireEvent.change(screen.getByLabelText(/^voice$/i), { target: { value: 'george' } });
    await waitFor(() =>
      expect(updateVoiceConfig).toHaveBeenCalledWith({ output: { pocketVoice: 'george' } }));
    expect(screen.queryByRole('slider', { name: /speed/i })).toBeNull();
    expect(screen.getByText('Natural pace')).toBeTruthy();
  });

  it('still shows the current voice when no catalog is available', async () => {
    const base = defaultVoiceConfig();
    vi.mocked(getVoiceConfig).mockResolvedValue({ ...base, output: { ...base.output, backend: 'kokoro' } });
    vi.mocked(getTtsEngines).mockResolvedValueOnce([
      { id: 'kokoro', label: 'Kokoro', capabilities: SERVER_TTS_ENGINES.kokoro, active: true, voices: [] },
      { id: 'pocket', label: 'Pocket TTS', capabilities: SERVER_TTS_ENGINES.pocket, active: false, voices: [] },
    ]);
    await open();
    goTo('Spoken replies');
    const select = screen.getByLabelText(/^voice$/i) as HTMLSelectElement;
    expect(select.value).toBe(VOICE_OUTPUT_DEFAULTS.voice);
    expect(select.textContent).toContain('not loaded');
  });

  it('reports speed changes to the surface as well as the server', async () => {
    const onOutputChange = vi.fn();
    const base = defaultVoiceConfig();
    vi.mocked(getVoiceConfig).mockResolvedValue({ ...base, output: { ...base.output, backend: 'kokoro' } });
    await open({ onOutputChange });
    goTo('Spoken replies');
    fireEvent.change(screen.getByLabelText(/speed/i), { target: { value: '1.5' } });
    await waitFor(() =>
      expect(updateVoiceConfig).toHaveBeenCalledWith({ output: { speed: 1.5 } }));
    expect(onOutputChange).toHaveBeenCalledWith({ speed: 1.5 });
  });

  it('offers Test voice only when the surface can actually speak', async () => {
    await open();
    goTo('Spoken replies');
    expect(screen.queryByRole('button', { name: /test voice/i })).toBeNull();
    cleanup();

    const onTestVoice = vi.fn();
    await open({ onTestVoice });
    goTo('Spoken replies');
    fireEvent.click(screen.getByRole('button', { name: /test voice/i }));
    expect(onTestVoice).toHaveBeenCalledWith(expect.stringContaining('test'));
  });

  it('keeps the reply chime toggle (the one audio place)', async () => {
    await open();
    goTo('Spoken replies');
    fireEvent.click(screen.getByLabelText(/chime/i));
    expect(setChimeEnabled).toHaveBeenCalledWith(false);
  });

  // --- Footer -------------------------------------------------------------

  it('resets input and output in ONE request, leaving language and wake alone', async () => {
    await open();
    fireEvent.click(screen.getByRole('button', { name: /reset mic and replies/i }));
    await waitFor(() => expect(updateVoiceConfig).toHaveBeenCalledTimes(1));
    expect(updateVoiceConfig).toHaveBeenCalledWith({
      input: { ...VOICE_INPUT_DEFAULTS },
      output: { ...VOICE_OUTPUT_DEFAULTS },
    });
  });

  it('calls onClose from Done', async () => {
    const { onClose } = await open();
    fireEvent.click(screen.getByRole('button', { name: /done/i }));
    expect(onClose).toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// The two PER-DEVICE wake toggles
//
// Every other control in this panel writes the shared server config. These two
// do not, and that is the point: what is safe depends on the room -- speaker
// volume, mic distance, and how good this platform's echo canceller is -- so a
// value tuned by ear on the laptop must not be applied to the iPad.
// ---------------------------------------------------------------------------

describe('interrupt and quick re-arm are per-device', () => {
  const THIS_DEVICE = 'dev-desktop';

  /** This origin's declared device, carrying whatever it overrides. */
  function declare(wake?: Record<string, boolean>) {
    localStorage.setItem('exsecai.capture.deviceId', THIS_DEVICE);
    registry = [{
      deviceId: THIS_DEVICE, name: 'Desk PC', createdAt: '', lastSeenAt: '', wake,
    }];
  }

  /** The panel with the wake agent switched on, so the toggles are live. */
  async function openWithWakeOn(wake?: Record<string, boolean>) {
    const config = defaultVoiceConfig();
    declare(wake);
    vi.mocked(getVoiceConfig).mockResolvedValue({
      ...config,
      wake: { ...config.wake, listener: THIS_DEVICE },
    });
    const opened = await open();
    goTo('Wake word');
    return opened;
  }

  it('offers both toggles once the wake agent is on', async () => {
    await openWithWakeOn();
    expect(screen.getByLabelText(/interrupt while speaking/i)).toBeTruthy();
    expect(screen.getByLabelText(/quick re-arm/i)).toBeTruthy();
  });

  it('stores a change on THIS DEVICE and never in the shared config', async () => {
    await openWithWakeOn();

    fireEvent.click(screen.getByLabelText(/interrupt while speaking/i));

    // Interrupt is ON by default from 2026-07-26, so the click turns it OFF for
    // this device -- and an override of false is precisely the value a truthiness
    // check would drop, which is why it is asserted rather than assumed. It is
    // keyed on the DEVICE id, so it follows this machine to its other origins
    // instead of being four separate answers.
    await waitFor(() => expect(updateCaptureDeviceSettings)
      .toHaveBeenCalledWith(THIS_DEVICE, { wake: { bargeIn: false } }));
    // The whole point: the iPad must not inherit it.
    expect(updateVoiceConfig).not.toHaveBeenCalled();
  });

  it('turning quick re-arm OFF is stored as a value, not as an absence', async () => {
    // The shared default is true, so an override of false is the case a
    // truthiness check would silently discard.
    await openWithWakeOn();

    fireEvent.click(screen.getByLabelText(/quick re-arm/i));

    await waitFor(() => expect(updateCaptureDeviceSettings)
      .toHaveBeenCalledWith(THIS_DEVICE, { wake: { quickRearm: false } }));
    expect(updateVoiceConfig).not.toHaveBeenCalled();
  });

  it('says when a value came from this device, and gives the shared one back', async () => {
    // Nothing overridden yet: no way back is offered.
    await openWithWakeOn();
    expect(screen.queryByRole('button', { name: /shared default/i })).toBeNull();
    cleanup();

    // A device that HAS overridden it shows the way back, and taking it sends a
    // null -- the only way to say "inherit again", since `undefined` cannot
    // survive JSON.
    await openWithWakeOn({ quickRearm: false });
    await waitFor(() =>
      expect(screen.getByRole('checkbox', { name: /quick re-arm/i }).getAttribute('aria-checked')).toBe('false'));

    fireEvent.click(await screen.findByRole('button', { name: /shared default/i }));

    await waitFor(() => expect(updateCaptureDeviceSettings)
      .toHaveBeenCalledWith(THIS_DEVICE, { wake: { quickRearm: null } }));
  });

  // DELIBERATELY INVERTED 2026-07-29. This asserted `disabled === true` while the
  // wake agent was off. Both fields write a STORED PREFERENCE, not a live action,
  // and the enable switch lived on a different screen (the header pill) -- so a
  // user opening this panel with Phoenix off saw two greyed rows and reasonably
  // concluded Phoenix had no settings at all. Being able to set them up BEFORE
  // arming the agent is the point.
  it('stays editable while the wake agent is off, and persists', async () => {
    declare();
    await open();   // defaultVoiceConfig leaves the wake lease empty
    goTo('Wake word');
    // ui/TouchCheckbox (a button), not a 13px native box.
    const bargeIn = screen.getByRole('checkbox', { name: /interrupt while speaking/i }) as HTMLButtonElement;
    const rearm = screen.getByRole('checkbox', { name: /quick re-arm/i }) as HTMLButtonElement;
    expect(bargeIn.tagName).toBe('BUTTON');
    expect(bargeIn.disabled).toBe(false);
    expect(rearm.disabled).toBe(false);

    fireEvent.click(bargeIn);
    await waitFor(() => expect(updateCaptureDeviceSettings)
      .toHaveBeenCalledWith(THIS_DEVICE, { wake: { bargeIn: false } }));
  });

  it('an UNNAMED browser inherits the shared values and says why', async () => {
    // The override is keyed on the declared device, so a browser that has never
    // named itself has nowhere to put one. It must still render and still show
    // what is in force -- not crash, and not demand a declaration -- but a click
    // it could not save would be a control that silently does nothing.
    await open();   // no exsecai.capture.deviceId
    goTo('Wake word');

    const bargeIn = screen.getByRole('checkbox', { name: /interrupt while speaking/i }) as HTMLButtonElement;
    expect(bargeIn.getAttribute('aria-checked')).toBe('true');   // the shared default
    expect(bargeIn.disabled).toBe(true);
    expect((screen.getByRole('checkbox', { name: /quick re-arm/i }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/these two are stored per device/i)).toBeTruthy();

    expect(listCaptureDevices).not.toHaveBeenCalled();
    expect(updateCaptureDeviceSettings).not.toHaveBeenCalled();
  });
});

/**
 * THE CAPTURE TRANSCRIPTION MODEL (2026-08-20).
 *
 * Long-form recordings are transcribed by a background worker whose model is a
 * five-way choice the server has always validated (`CAPTURE_MODELS` in
 * scripts/core/voice-config.js, allowlisted on PUT /api/voice) -- and which had
 * NO control anywhere in the client. Same shape as endpoint.mode before
 * 2026-07-29: fully built, fully plumbed, unreachable.
 *
 * It is a SHARED setting, not a per-device one -- the pool runs on the server --
 * so it is rendered outside the Recording section's device gate: an unnamed
 * browser must still be able to change which model transcribes its captures.
 */
describe('the capture transcription model picker', () => {
  it('offers every model the server accepts, and no others', async () => {
    await open();
    goTo('Recordings');
    const select = screen.getByLabelText(/transcription model/i) as HTMLSelectElement;
    const values = Array.from(select.options).map((o) => o.value);
    expect(values).toEqual([...CAPTURE_MODELS]);
  });

  it('shows the model currently in force', async () => {
    await open();
    goTo('Recordings');
    const select = screen.getByLabelText(/transcription model/i) as HTMLSelectElement;
    expect(select.value).toBe(VOICE_CAPTURE_DEFAULTS.model);
  });

  it('saves a change as a capture patch, touching nothing else', async () => {
    await open();
    goTo('Recordings');
    fireEvent.change(screen.getByLabelText(/transcription model/i), {
      target: { value: 'parakeet-tdt-0.6b-v3-q8' },
    });
    await waitFor(() => expect(updateVoiceConfig)
      .toHaveBeenCalledWith({ capture: { model: 'parakeet-tdt-0.6b-v3-q8' } }));
  });

  it('is reachable on a browser that has never been named', async () => {
    // The Recording section's per-device controls are gated on a declared
    // capture device. This one is not, because it is not per device.
    localStorage.removeItem('exsecai.capture.deviceId');
    await open();
    goTo('Recordings');
    expect(screen.getByLabelText(/transcription model/i)).toBeTruthy();
  });
});

/**
 * END OF TURN (2026-07-29). Endpointing was a fixed 600 ms silence timer, so a
 * mid-sentence pause sent a partial prompt. The semantic detector (Smart Turn
 * v3.2) was already built, wired and loading at boot -- and unreachable, because
 * `endpoint` had no UI at all. These assert the controls exist and write to the
 * server config the voice sockets actually read.
 */
describe('VoiceSettingsPanel end-of-turn controls', () => {
  /**
   * SCOPED TO THE GROUP since 2026-08-28. There are two end-of-turn pickers now
   * -- the composer's and the wake agent's -- offering the same three labels, so
   * an unscoped `getByRole('button', { name: /silence timer/i })` matches both
   * and cannot say which one a click reached. That ambiguity is the bug these
   * two tests would otherwise hide.
   */
  const composerModes = () => within(screen.getByRole('group', { name: 'End of turn' }));

  it('switches endpointing to the semantic detector', async () => {
    await open();
    goTo('End of turn');
    fireEvent.click(composerModes().getByRole('button', { name: /smart turn/i }));
    await waitFor(() =>
      expect(updateVoiceConfig).toHaveBeenCalledWith({ endpoint: { mode: 'smartturn' } }));
  });

  it('switches back to the silence timer', async () => {
    vi.mocked(getVoiceConfig).mockResolvedValue({
      ...defaultVoiceConfig(),
      endpoint: { ...defaultVoiceConfig().endpoint, mode: 'smartturn', maxWaitMs: 8000 },
    });
    await open();
    goTo('End of turn');
    fireEvent.click(composerModes().getByRole('button', { name: /silence timer/i }));
    await waitFor(() =>
      expect(updateVoiceConfig).toHaveBeenCalledWith({ endpoint: { mode: 'vad' } }));
  });

  /**
   * THE HANDS-FREE PICKER (2026-08-28). `wake.endpoint` exists because a woken
   * turn holds the wake detector OFF for its whole length, so under End phrase a
   * missed phrase leaves the agent deaf until the ceiling and the turn is then
   * discarded. A field with no control is this repo's most-repeated defect, so
   * these two pin that it is reachable and that it writes the WAKE section.
   */
  it('writes the wake section, not the composer one', async () => {
    await open();
    goTo('End of turn');
    const wakeModes = within(screen.getByRole('group', { name: 'Hands-free end of turn' }));
    fireEvent.click(wakeModes.getByRole('button', { name: /smart turn/i }));
    await waitFor(() =>
      expect(updateVoiceConfig).toHaveBeenCalledWith({ wake: { endpoint: 'smartturn' } }));
  });

  it('shows the wake agent on Silence timer while the composer is on End phrase', async () => {
    // The two are independent, which is the whole point of the split.
    const base = defaultVoiceConfig();
    vi.mocked(getVoiceConfig).mockResolvedValue({
      ...base,
      endpoint: { ...base.endpoint, mode: 'endword' },
    });
    await open();
    goTo('End of turn');
    const selected = (group: string, name: RegExp) =>
      within(screen.getByRole('group', { name: group }))
        .getByRole('button', { name })
        .getAttribute('aria-pressed') === 'true';
    expect(selected('End of turn', /end phrase/i)).toBe(true);
    expect(selected('Hands-free end of turn', /silence timer/i)).toBe(true);
  });

  it('a fresh config reads as Balanced -- the shipped defaults ARE the Balanced pair', async () => {
    // The defaults were 600 / 6000 while Balanced was 600 / 8000, so a fresh
    // install highlighted NO preset (found 2026-10-21). 8000 was the July intent
    // (docs/decisions/2026-07.md, "Flipped to smartturn with maxWaitMs 8000",
    // which only ever reached the data root) and the owner's live value.
    await open();
    goTo('End of turn');
    expect(screen.getByRole('button', { name: /^balanced$/i }).getAttribute('aria-pressed')).toBe('true');
  });

  it('a preset sets the pause tolerance and the cap in ONE request', async () => {
    // One request, so the two cannot land half-applied -- the same reason
    // handleReset sends input and output together.
    await open();
    goTo('End of turn');
    fireEvent.click(screen.getByRole('button', { name: /patient/i }));
    await waitFor(() => expect(updateVoiceConfig).toHaveBeenCalledWith({
      input: { silenceAfterSpeechMs: 800 },
      endpoint: { maxWaitMs: 15000 },
    }));
  });

  it('exposes the cap and the threshold as raw values under Fine tuning', async () => {
    await open();
    goTo('End of turn');
    fireEvent.click(screen.getByRole('button', { name: /^fine tuning$/i }));

    fireEvent.change(await screen.findByLabelText(/pause that always ends/i), { target: { value: '12000' } });
    await waitFor(() =>
      expect(updateVoiceConfig).toHaveBeenCalledWith({ endpoint: { maxWaitMs: 12000 } }));

    fireEvent.change(screen.getByLabelText(/smart turn confidence/i), { target: { value: '0.45' } });
    await waitFor(() =>
      expect(updateVoiceConfig).toHaveBeenCalledWith({ endpoint: { threshold: 0.45 } }));
  });
});

/**
 * The Phoenix switch, which is a LEASE naming ONE device (2026-08-18).
 *
 * It was only on the header pill until 2026-07-29, so the panel had to tell the
 * user in prose to go somewhere else to turn the feature on. Both surfaces move
 * the same lease through useWakeLease now, so they cannot disagree -- and because
 * exactly one device may hold it, the panel has to say WHERE it is listening
 * rather than showing a bare tick. Two devices both armed is what destroyed the
 * owner's turns: they opened 62 ms apart and neither produced a character.
 */
describe('VoiceSettingsPanel wake lease', () => {
  const THIS_DEVICE = 'dev-desktop';

  beforeEach(() => {
    localStorage.setItem('exsecai.capture.deviceId', THIS_DEVICE);
  });

  /** A config with the lease wherever the test wants it. */
  function leaseHeldBy(listener: string | null) {
    const config = defaultVoiceConfig();
    return { ...config, wake: { ...config.wake, listener } };
  }

  it('claims the lease for THIS device, naming it on the wire', async () => {
    await open();
    goTo('Wake word');
    fireEvent.click(screen.getByLabelText(/listen for the wake word/i));

    await waitFor(() =>
      expect(updateVoiceConfig).toHaveBeenCalledWith({ wake: { listener: THIS_DEVICE } }));
  });

  it('hands the lease back to NOBODY, never to another device', async () => {
    vi.mocked(getVoiceConfig).mockResolvedValue(leaseHeldBy(THIS_DEVICE));
    await open();
    goTo('Wake word');
    expect(screen.getByLabelText(/listen for the wake word/i).getAttribute('aria-checked')).toBe('true');

    fireEvent.click(screen.getByLabelText(/listen for the wake word/i));

    await waitFor(() =>
      expect(updateVoiceConfig).toHaveBeenCalledWith({ wake: { listener: null } }));
  });

  it('is OFF here, and says where it IS listening, when another device holds it', async () => {
    // The panel that made this necessary: a bare unticked box on the desktop
    // while the phone held the microphone reads as "Phoenix is broken".
    vi.mocked(getVoiceConfig).mockResolvedValue(leaseHeldBy('dev-xxxxxxxxxxxx'));
    await open();
    goTo('Wake word');

    expect(screen.getByLabelText(/listen for the wake word/i).getAttribute('aria-checked')).toBe('false');
    // The friendly name comes from the device registry -- the id alone answers
    // nothing. Until it loads the id is shown rather than a blank.
    await pane('Wake word').findByText(/listening on (iPhone|dev-xxxxxxxxxxxx)/i);
  });

  it('says nobody is listening when the lease is empty', async () => {
    await open();
    goTo('Wake word');
    expect(pane('Wake word').getByText(/nobody is listening/i)).toBeTruthy();
  });

  it('refuses, in words, on a browser that has never been named', async () => {
    // The lease holds a DECLARED capture device. A browser with none cannot ever
    // hold it, so the switch must explain instead of silently staying off.
    localStorage.removeItem('exsecai.capture.deviceId');
    await open();
    goTo('Wake word');

    const box = screen.getByLabelText(/listen for the wake word/i) as HTMLInputElement;
    expect(box.disabled).toBe(true);
    expect(pane('Wake word').getByText(/this device has not been named yet/i)).toBeTruthy();
    // The way out, in the wake section itself. (The Recording section carries a
    // similar sentence, hence the specific wording rather than a bare match.)
    expect(screen.getByText(/before it can listen: tap Hey Phoenix in the header/i)).toBeTruthy();

    fireEvent.click(box);
    expect(updateVoiceConfig).not.toHaveBeenCalled();
  });
});

/**
 * END PHRASES AND THE LONG-FORM CEILING.
 *
 * `endpoint.phrases` and `endpoint.maxTurnMs` were both live and plumbed to all
 * three voice sessions, and neither had a control: the phrases were rendered as
 * READ-ONLY prose inside the "Decide by" hint, and `maxTurnMs` appeared nowhere
 * in this file at all. That mattered most for the phrase list, because End
 * phrase mode ignores silence entirely -- if the one phrase you can say is
 * mis-transcribed, nothing ends the turn until the five-minute ceiling you also
 * could not reach.
 *
 * Both are endword-only and are rendered only in that mode. Ordering is NOT the
 * editor's job: `scripts/core/endword.js` sorts the phrases longest-first
 * itself, so "over" can never shadow "over to you" however they are stored.
 */
/**
 * THE WAKE ENGINE (docs/plans/2026-10-22-sherpa-wake-engine.md). Sherpa spots the
 * typed phrases; openWakeWord is the fixed "hey jarvis" model with a score
 * threshold. Each engine's own control is drawn only when it is selected,
 * because the other engine ignores it -- a control that does nothing reads as
 * a broken one.
 */
describe('the wake engine and its phrases', () => {
  const withWake = (wake: Partial<ReturnType<typeof defaultVoiceConfig>['wake']>) => {
    const base = defaultVoiceConfig();
    vi.mocked(getVoiceConfig).mockResolvedValue({ ...base, wake: { ...base.wake, ...wake } });
  };

  it('saves the engine choice', async () => {
    await open();
    goTo('Wake word');
    fireEvent.click(pane('Wake word').getByRole('button', { name: /hey jarvis model \(openwakeword\)/i }));
    await waitFor(() =>
      expect(updateVoiceConfig).toHaveBeenCalledWith({ wake: { engine: 'openwakeword' } }));
  });

  it('sherpa: shows the phrase list and NO sensitivity slider', async () => {
    await open();   // sherpa is the default
    goTo('Wake word');
    const wake = pane('Wake word');
    expect(wake.getByLabelText(/add a wake phrase/i)).toBeTruthy();
    expect(wake.getByText('hey jarvis')).toBeTruthy();
    expect(wake.queryByRole('button', { name: /^sensitivity$/i })).toBeNull();
  });

  it('openWakeWord: shows the sensitivity slider and NO phrase list', async () => {
    withWake({ engine: 'openwakeword' });
    await open();
    goTo('Wake word');
    const wake = pane('Wake word');
    expect(wake.getByRole('button', { name: /^sensitivity$/i })).toBeTruthy();
    expect(wake.queryByLabelText(/add a wake phrase/i)).toBeNull();
  });

  it('openWakeWord: draws the Wake words roles; sherpa does not', async () => {
    await open();
    goTo('Wake word');
    expect(pane('Wake word').queryByLabelText(/role for hey jarvis/i)).toBeNull();
    cleanup();
    withWake({ engine: 'openwakeword' });
    await open();
    goTo('Wake word');
    const sel = await screen.findByLabelText(/role for hey jarvis/i);
    expect((sel as HTMLSelectElement).value).toBe('general');
  });

  it('a role change PUTs only that key; null turns a word off', async () => {
    withWake({ engine: 'openwakeword' });
    await open();
    goTo('Wake word');
    fireEvent.change(await screen.findByLabelText(/role for hey jarvis/i), { target: { value: 'off' } });
    await waitFor(() =>
      expect(updateVoiceConfig).toHaveBeenCalledWith({ wake: { words: { hey_jarvis: null } } }));
  });

  it('a refused role change shows the server message inline', async () => {
    withWake({ engine: 'openwakeword' });
    vi.mocked(updateVoiceConfig).mockRejectedValueOnce(
      Object.assign(new Error('400: {}'), { body: { error: 'Keep at least one General word' } }));
    await open();
    goTo('Wake word');
    fireEvent.change(await screen.findByLabelText(/role for hey jarvis/i), { target: { value: 'off' } });
    expect((await screen.findByRole('alert')).textContent).toContain('Keep at least one General word');
    expect((screen.getByLabelText(/role for hey jarvis/i) as HTMLSelectElement).value).toBe('general');
  });

  it('adds a phrase in its stored form, and a duplicate is a no-op', async () => {
    await open();
    goTo('Wake word');
    const box = screen.getByLabelText(/add a wake phrase/i);
    fireEvent.change(box, { target: { value: '  Hello   Phoenix ' } });
    fireEvent.click(screen.getByRole('button', { name: /add wake phrase/i }));
    await waitFor(() =>
      expect(updateVoiceConfig).toHaveBeenCalledWith({ wake: { phrases: ['hey jarvis', 'hello phoenix'] } }));

    vi.mocked(updateVoiceConfig).mockClear();
    fireEvent.change(box, { target: { value: 'Hey Jarvis' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(updateVoiceConfig).not.toHaveBeenCalled();
  });

  it('removes a phrase, but never the last one', async () => {
    withWake({ phrases: ['hey jarvis', 'computer'] });
    await open();
    goTo('Wake word');
    fireEvent.click(screen.getByRole('button', { name: /remove wake phrase computer/i }));
    await waitFor(() =>
      expect(updateVoiceConfig).toHaveBeenCalledWith({ wake: { phrases: ['hey jarvis'] } }));

    cleanup();
    withWake({ phrases: ['hey jarvis'] });
    await open();
    goTo('Wake word');
    const last = screen.getByRole('button', { name: /remove wake phrase hey jarvis/i }) as HTMLButtonElement;
    expect(last.disabled).toBe(true);
  });

  it('surfaces the server refusing a phrase', async () => {
    vi.mocked(updateVoiceConfig).mockRejectedValue(new Error('wake.phrases[1] must be letters, spaces and apostrophes'));
    await open();
    goTo('Wake word');
    fireEvent.change(screen.getByLabelText(/add a wake phrase/i), { target: { value: 'hey r2d2' } });
    fireEvent.click(screen.getByRole('button', { name: /add wake phrase/i }));
    await waitFor(() => expect(showToast).toHaveBeenCalledWith('error',
      expect.stringContaining('wake.phrases[1] must be letters, spaces and apostrophes')));
  });
});

describe('end phrases and the long-form ceiling', () => {
  const endwordConfig = () => {
    const base = defaultVoiceConfig();
    return { ...base, endpoint: { ...base.endpoint, mode: 'endword' as const } };
  };

  it('shows neither unless End phrase is the mode', async () => {
    await open();
    goTo('End of turn');
    expect(screen.queryByLabelText(/add an end phrase/i)).toBeNull();
    expect(screen.queryByLabelText(/longest turn without a phrase/i)).toBeNull();
  });

  /**
   * THE TWO GATES ARE NOT THE SAME GATE (2026-08-28, found in review of the
   * `wake.endpoint` split). They shared one `endpoint.mode === 'endword'` test,
   * so choosing End phrase for the HANDS-FREE agent while the composer stayed on
   * the silence timer left the phrase list unreachable -- in the one mode whose
   * own hint says "NOTHING else ends it" -- with the panel quoting a phrase the
   * user could see and not edit. That is the built-capability-behind-a-missing-
   * control defect this repo names as its most repeated.
   *
   * The CEILING stays composer-only, and that asymmetry is the point rather than
   * an oversight: `maxTurn()` ignores `endwordMaxTurnMs` in wake mode, so
   * offering that slider to a wake-endword user would be a control that does
   * nothing -- the same defect wearing the other face.
   */
  it('reaches the phrase list when only the WAKE agent is on End phrase', async () => {
    const base = defaultVoiceConfig();
    vi.mocked(getVoiceConfig).mockResolvedValue({
      ...base,
      endpoint: { ...base.endpoint, mode: 'vad' as const },
      wake: { ...base.wake, endpoint: 'endword' as const },
    });
    await open();
    goTo('End of turn');
    expect(screen.getByLabelText(/add an end phrase/i)).toBeTruthy();
    expect(screen.queryByLabelText(/longest turn without a phrase/i))
      .toBeNull();
  });

  it('lists every phrase with its own way to remove it', async () => {
    vi.mocked(getVoiceConfig).mockResolvedValue(endwordConfig());
    await open();
    goTo('End of turn');
    for (const phrase of VOICE_ENDPOINT_DEFAULTS.phrases) {
      expect(screen.getByRole('button', { name: `Remove end phrase ${phrase}` })).toBeTruthy();
    }
  });

  it('removing one writes the remaining list', async () => {
    vi.mocked(getVoiceConfig).mockResolvedValue(endwordConfig());
    await open();
    goTo('End of turn');
    fireEvent.click(screen.getByRole('button', { name: 'Remove end phrase over' }));
    await waitFor(() => expect(vi.mocked(updateVoiceConfig)).toHaveBeenCalled());
    expect(vi.mocked(updateVoiceConfig).mock.calls[0][0]).toEqual({
      endpoint: { phrases: ['over to you', 'okay send it', 'send it', 'go ahead'] },
    });
  });

  it('adds a phrase lowercased and trimmed', async () => {
    vi.mocked(getVoiceConfig).mockResolvedValue(endwordConfig());
    await open();
    goTo('End of turn');
    fireEvent.change(screen.getByLabelText(/add an end phrase/i), {
      target: { value: '  That Is All  ' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^add end phrase$/i }));
    await waitFor(() => expect(vi.mocked(updateVoiceConfig)).toHaveBeenCalled());
    expect(vi.mocked(updateVoiceConfig).mock.calls[0][0]).toEqual({
      endpoint: { phrases: [...VOICE_ENDPOINT_DEFAULTS.phrases, 'that is all'] },
    });
  });

  it('refuses a duplicate and an empty phrase without writing', async () => {
    vi.mocked(getVoiceConfig).mockResolvedValue(endwordConfig());
    await open();
    goTo('End of turn');
    const box = screen.getByLabelText(/add an end phrase/i);
    const add = screen.getByRole('button', { name: /^add end phrase$/i });

    fireEvent.click(add);                                        // empty
    fireEvent.change(box, { target: { value: '   ' } });
    fireEvent.click(add);                                        // whitespace
    fireEvent.change(box, { target: { value: 'SEND IT' } });
    fireEvent.click(add);                                        // already there
    expect(vi.mocked(updateVoiceConfig)).not.toHaveBeenCalled();
  });

  it('refuses to remove the last phrase, because the mode would have no way out', async () => {
    const one = defaultVoiceConfig();
    vi.mocked(getVoiceConfig).mockResolvedValue({
      ...one,
      endpoint: { ...one.endpoint, mode: 'endword' as const, phrases: ['over'] },
    });
    await open();
    goTo('End of turn');
    const remove = screen.getByRole('button', { name: 'Remove end phrase over' }) as HTMLButtonElement;
    expect(remove.disabled).toBe(true);
    fireEvent.click(remove);
    expect(vi.mocked(updateVoiceConfig)).not.toHaveBeenCalled();
  });

  it('writes the ceiling in milliseconds from a control in minutes', async () => {
    vi.mocked(getVoiceConfig).mockResolvedValue(endwordConfig());
    await open();
    goTo('End of turn');
    const slider = screen.getByLabelText(/longest turn without a phrase/i) as HTMLInputElement;
    expect(slider.value).toBe('5');                    // 300000 ms as shipped
    fireEvent.change(slider, { target: { value: '3' } });
    await waitFor(() => expect(vi.mocked(updateVoiceConfig)).toHaveBeenCalled());
    expect(vi.mocked(updateVoiceConfig).mock.calls[0][0]).toEqual({
      endpoint: { maxTurnMs: 180000 },
    });
  });
});

/**
 * The spoken-cue editor's WIRING: the rules live in VoiceCueEditor.test.tsx;
 * these assert the panel hands each stage's list to the store whole, under
 * routing.cues, so the server can merge untouched stages through.
 */
describe('spoken cue lines (Spoken replies group)', () => {
  it('adding a line writes that stage WHOLE under routing.cues', async () => {
    await open();
    goTo('Spoken replies');
    fireEvent.click(screen.getByRole('button', { name: 'Sent' }));
    fireEvent.change(screen.getByLabelText(/add a sent cue line/i), {
      target: { value: 'On its way to {agent}.' },
    });
    fireEvent.click(screen.getByRole('button', { name: /add sent cue line/i }));
    await waitFor(() => expect(vi.mocked(updateVoiceConfig)).toHaveBeenCalled());
    expect(vi.mocked(updateVoiceConfig).mock.calls[0][0]).toEqual({
      routing: { cues: { sent: ['On its way to {agent}.'] } },
    });
  });

  it('removing the only line writes an EMPTY list -- cues are optional', async () => {
    const base = defaultVoiceConfig();
    vi.mocked(getVoiceConfig).mockResolvedValue({
      ...base,
      routing: { ...base.routing, cues: { ...base.routing.cues, sent: ['Sent.'], sentFallback: [], switched: [], captured: [], cancelled: [], replyFinished: [] } },
    });
    await open();
    goTo('Spoken replies');
    fireEvent.click(screen.getByRole('button', { name: 'Sent' }));
    fireEvent.click(screen.getByRole('button', { name: /remove sent cue line "Sent\."/i }));
    await waitFor(() => expect(vi.mocked(updateVoiceConfig)).toHaveBeenCalled());
    expect(vi.mocked(updateVoiceConfig).mock.calls[0][0]).toEqual({
      routing: { cues: { sent: [] } },
    });
  });
});

/**
 * THE SEARCH INDEX MATCHES THE SCREEN. voice/voiceSettingsIndex.ts is what search
 * and the rail read; every `data-setting` the panel draws must be in it, under
 * the group it is drawn in, and every entry must be drawn somewhere. Rendered in
 * the most permissive state (both end-of-turn modes on End phrase, a named
 * device, a surface that can speak) with every disclosure opened, so nothing
 * conditional hides from the comparison.
 */
describe('the settings index matches what each group draws', () => {
  it('every rendered setting is indexed under its group, and every entry renders', async () => {
    const { VOICE_GROUPS, VOICE_SETTINGS } = await import('./voice/voiceSettingsIndex');
    const base = defaultVoiceConfig();
    // The wake engine is the one condition no single state satisfies: the phrase
    // list is sherpa's and the sensitivity slider openWakeWord's. Both are
    // rendered, and what each group draws is the union of the two passes.
    const configFor = (engine: 'sherpa' | 'openwakeword') => ({
      ...base,
      endpoint: { ...base.endpoint, mode: 'endword' as const },
      wake: { ...base.wake, endpoint: 'endword' as const, engine },
    });
    localStorage.setItem('exsecai.capture.deviceId', 'dev-index');
    registry = [{
      deviceId: 'dev-index', name: 'Index PC', createdAt: '', lastSeenAt: '',
      audioResolved: {
        autoGainControl: true, echoCancellation: false, noiseSuppression: false,
        gain: 1, bitsPerSecond: 32000, levelMeter: true,
      },
    }];
    // Each engine hides the other engine's control; everything else is drawn in both.
    const onlyFor: Record<string, 'sherpa' | 'openwakeword'> = {
      wakePhrases: 'sherpa', wakeThreshold: 'openwakeword', wakeWords: 'openwakeword',
    };
    for (const engine of ['sherpa', 'openwakeword'] as const) {
      cleanup();
      vi.mocked(getVoiceConfig).mockResolvedValue(configFor(engine));
      await open({ onTestVoice: vi.fn() });
      await waitFor(() => expect(vi.mocked(listCaptureDevices)).toHaveBeenCalled());
      for (const g of VOICE_GROUPS) {
        goTo(g.title);
        const region = screen.getByRole('region', { name: g.title });
        const expected = VOICE_SETTINGS
          .filter((s) => s.group === g.id && (onlyFor[s.id] ?? engine) === engine)
          .map((s) => s.id).sort();
        await waitFor(() => {
          // Open every disclosure in the group (a cue stage counts too). Inside the
          // wait: a disclosure drawn only once the config lands must be opened too.
          for (let i = 0; i < 20; i++) {
            const closed = region.querySelector('button[aria-expanded="false"]');
            if (!closed) break;
            fireEvent.click(closed);
          }
          const drawn = [...region.querySelectorAll('[data-setting]')]
            .map((el) => el.getAttribute('data-setting'))
            .sort();
          expect({ engine, group: g.id, drawn }).toEqual({ engine, group: g.id, drawn: expected });
        });
      }
    }
  }, 30_000); // renders every group once per wake engine: 0.7 s alone, over 5 s under full-suite load
});

describe('VoiceSettingsPanel -- an unsaved desk shortcut is not dropped silently (SET-03)', () => {
  async function dirtyShortcut() {
    const onClose = vi.fn();
    await open({ onClose, initialGroup: 'desk' });
    fireEvent.click(await screen.findByRole('button', { name: 'Add shortcut' }));
    return onClose;
  }

  it('Done asks first; Keep editing keeps the panel and the row', async () => {
    const onClose = await dirtyShortcut();
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    const ask = await screen.findByRole('alertdialog', { name: 'Discard unsaved desk shortcuts?' });
    fireEvent.click(within(ask).getByRole('button', { name: 'Keep editing' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('group', { name: 'Shortcut 1' })).toBeTruthy();
  });

  it('Discard closes', async () => {
    const onClose = await dirtyShortcut();
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it('switching group asks too, since only the open group is drawn', async () => {
    await dirtyShortcut();
    goTo('Microphone');
    expect(await screen.findByRole('alertdialog', { name: 'Discard unsaved desk shortcuts?' })).toBeTruthy();
  });

  it('closes without asking when nothing is unsaved', async () => {
    const onClose = vi.fn();
    await open({ onClose, initialGroup: 'desk' });
    await screen.findByRole('button', { name: 'Add shortcut' });
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('tells its host while a shortcut is unsaved', async () => {
    const onDirtyChange = vi.fn();
    await open({ initialGroup: 'desk', onDirtyChange });
    fireEvent.click(await screen.findByRole('button', { name: 'Add shortcut' }));
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(true));
  });
});

describe('VoiceSettingsPanel -- page variant (SET-06)', () => {
  it('draws one group in place: no dialog, rail, search or Done', async () => {
    render(<VoiceSettingsPanel isOpen variant="page" onClose={vi.fn()} initialGroup="wake" />, { wrapper });
    await waitFor(() => expect(vi.mocked(getVoiceConfig)).toHaveBeenCalled());
    expect(await screen.findByLabelText(/interrupt while speaking/i)).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('navigation', { name: 'Voice settings sections' })).toBeNull();
    expect(screen.queryByRole('searchbox', { name: 'Search voice settings' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Done' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Reset mic and replies' })).toBeTruthy();
  });
});

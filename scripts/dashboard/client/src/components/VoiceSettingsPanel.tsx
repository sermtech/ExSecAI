import { useState, useEffect, useCallback, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useQuery } from '@tanstack/react-query';
import { useFocusTrap } from '../hooks/useFocusTrap';
import { useConfirm } from '../contexts/confirm-context-value';
import {
  X, RotateCcw, Mic, ChevronDown, Timer, Radio, Volume2, Users, Keyboard, CircleDot,
} from 'lucide-react';
import {
  getCueManifest, getTtsEngines,
  type VoiceInputSettings, type VoiceEndpointSettings, type VoiceOutputSettings,
} from '../lib/api/voice';
import { useVoiceConfig } from '../hooks/useVoiceConfig';
import { useWakeTuning } from '../hooks/useWakeTuning';
import { useWakeLease } from '../hooks/useWakeLease';
import { useCaptureAudioSettings, type UseCaptureAudioSettings } from '../hooks/useCaptureAudioSettings';
import { useDeviceWakeSettings } from '../hooks/useDeviceWakeSettings';
import {
  usePhoenixSettings,
  PHOENIX_WAKE_THRESHOLD_MIN,
  PHOENIX_WAKE_THRESHOLD_MAX,
} from '../hooks/usePhoenixSettings';
import { useChimeSetting } from '../hooks/useSettings';
import { useWakeTelemetry } from '../hooks/useWakeTelemetry';
import { usePhoenixDiagnostics } from '../hooks/usePhoenixDiagnostics';
import { formatWakeScore, formatTimeAgo } from '../lib/phoenixWakeTelemetry';
import {
  VOICE_INPUT_DEFAULTS, VOICE_OUTPUT_DEFAULTS, CAPTURE_MODELS,
  type CaptureModel, type RoutingMode,
} from '../lib/voiceDefaults';
import { isBrowserSpeechAvailable } from '../lib/browserSpeech';
import { SERVER_TTS_ENGINES, isServerEngine, type TtsBackend } from '../lib/ttsEngines';
import { useWorkspaces } from '../hooks/useWorkspaces';
import VoiceRosterEditor from './voice/VoiceRosterEditor';
import VoiceCueEditor from './voice/VoiceCueEditor';
import { wakePhrasesOf, phraseOfHeadId, type WakeRole } from '../lib/voiceWakeSet';
import { WakeWordRolesLive } from './voice/WakeWordRoles';
import DeskDictationSettings from './voice/DeskDictationSettings';
import DeskShortcutsSettings from './voice/DeskShortcutsSettings';
import HeadsetButtonSettings from './voice/HeadsetButtonSettings';
import DeviceSpeechSetting from './voice/DeviceSpeechSetting';
import DeskChatSettings from './voice/DeskChatSettings';
import {
  CheckboxField, Chip, Disclosure, Field, Hint, ScopeBadge, SectionHeading, SliderField, ToggleGroup,
} from './voice/settingsControls';
import {
  VOICE_DISCLOSURES, VOICE_GROUPS, VOICE_SETTINGS, searchVoiceSettings,
  type VoiceDisclosureId, type VoiceGroupId, type VoiceSettingEntry,
} from './voice/voiceSettingsIndex';
import {
  CAPTURE_MODEL_LABELS, LANGUAGE_OPTIONS, voiceGroupSummaries,
} from './voice/voiceSummaries';
import { Button, CONTROL_BASE, VARIANT_CLASS } from './ui/Button';
import { IconButton } from './ui/IconButton';
import { Input, Select } from './ui/Field';

/**
 * The ONE voice settings surface: Input (microphone + language), Wake word, and
 * Output (speech). Replaces SttSettingsModal and TtsSettingsModal, which were
 * two panels over what is now a single server-side config, reachable from
 * different gears and each showing half the picture.
 *
 * Almost everything here writes straight to CONFIG/voice.json through
 * useVoiceConfig, in the server's own vocabulary -- no adapter layer, so there is
 * nowhere for a field name to drift. (Wake tuning moved there too, in Phase 4c;
 * usePhoenixSettings is now a VIEW over the same config. Comments here claiming
 * it still writes localStorage survived that migration by two phases and misled
 * a later session twice, which is why they are gone.)
 *
 * TWO THINGS IN THE WAKE SECTION ARE NOT PLAIN SHARED SETTINGS, and they are not
 * the same kind of exception:
 *  - Interrupt and Quick re-arm trade latency against the app waking on its own
 *    voice, which is a property of the room -- speaker volume, mic distance, this
 *    platform's echo canceller -- so voice.json holds a shared default and a
 *    device may override it (hooks/useDeviceWakeSettings.ts, stored on the
 *    server's device registry beside the recorder's audio chain). Several
 *    devices may legitimately disagree.
 *  - The switch is a LEASE: `wake.listener` names the ONE device that listens
 *    (hooks/useWakeLease.ts). Exactly one may hold it, so the panel shows WHERE
 *    it is listening rather than a bare tick, and turning it on here takes it
 *    over from wherever it was.
 */

export interface VoiceSettingsPanelProps {
  isOpen: boolean;
  onClose: () => void;
  /** Speak a sample line. Omitted when the surface has no playback path. */
  onTestVoice?: (text: string) => void;
  /**
   * Fires after an output setting is saved, so a surface with a TTS session
   * already running can restart it on the new voice/speed. This is the side
   * effect that used to live in each TtsSettingsModal caller's onUpdate.
   */
  onOutputChange?: (partial: Partial<VoiceOutputSettings>) => void;
  /** The group the panel opens on (default Microphone). The Settings page's
   *  Voice section opens the panel on the group row that was tapped. */
  initialGroup?: VoiceGroupId;
  /** A setting id from voice/voiceSettingsIndex.ts to open on: its group and
   *  disclosure open and the row is outlined, exactly as a search result does.
   *  Used by the Settings page's search. Wins over `initialGroup`. */
  initialSetting?: string;
  /**
   * `dialog` (default): the modal the chat microphone's gear opens -- a rail of
   * the seven groups, its own search, Done.
   * `page`: ONE group drawn in place, for the Settings page's Voice section
   * (SET-06: the calm prototype pushes a group as a page, and a modal on a phone
   * covered the tab bar). No rail, search, scrim or Done: the page owns the
   * title, the way back and the search. Which group is `initialGroup` /
   * `initialSetting`; the page remounts the panel to change it.
   */
  variant?: 'dialog' | 'page';
  /** True while a block holds an unsaved edit (today: the desk shortcuts). */
  onDirtyChange?: (dirty: boolean) => void;
}

const TEST_VOICE_LINE = 'Hello! This is a test of the text to speech system.';

/**
 * End-of-turn patience, as three named choices rather than two millisecond
 * sliders: `silenceAfterSpeechMs` (how long a pause is tolerated before the app
 * asks whether you are done) and `endpoint.maxWaitMs` (the cap that always ends a
 * turn) only make sense together, and "how long should it wait" is a feel
 * judgment. Balanced is the shipped default pair. Raw values stay reachable under
 * the advanced disclosure for anyone tuning against measurements.
 */
const TURN_PRESETS = [
  { label: 'Quick', silenceAfterSpeechMs: 400, maxWaitMs: 4000 },
  { label: 'Balanced', silenceAfterSpeechMs: 600, maxWaitMs: 8000 },
  { label: 'Patient', silenceAfterSpeechMs: 800, maxWaitMs: 15000 },
] as const;

const GROUP_ICON: Record<VoiceGroupId, typeof Mic> = {
  mic: Mic, turn: Timer, wake: Radio, replies: Volume2, agents: Users, desk: Keyboard, rec: CircleDot,
};

/** The Diagnostics link, drawn as Button's secondary sm so it sits beside Reset. */
const FOOTER_LINK_CLASS =
  `${CONTROL_BASE} ${VARIANT_CLASS.secondary} h-7 px-2.5 text-body coarse:min-h-11 coarse:text-note`;

/** Two-column readout grid, used for the wake telemetry and the device check. */
const READOUT_GRID_CLASS = 'mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-micro text-[var(--text-tertiary)]';

// ---------------------------------------------------------------------------
// Field primitives
// ---------------------------------------------------------------------------

/** Marks a control whose value this DEVICE set, rather than inherited. Without
 *  it a user cannot tell a value they chose from a default that happens to
 *  match, which is the whole question when several devices are tuned. */
function tunedHere(
  settings: UseCaptureAudioSettings, key: Parameters<UseCaptureAudioSettings['isOverridden']>[0],
): string {
  return settings.isOverridden(key) ? '  (this device)' : '';
}

/**
 * A checkbox whose value may come from THIS DEVICE instead of the shared config,
 * and which says which. Without the scope shown, a user who set something on the
 * laptop has no way to tell whether the iPad is obeying it -- and these two
 * settings exist precisely because it should not be.
 */
function DeviceCheckboxField({
  label, checked, isDeviceValue, disabled, hint, onChange, onUseShared,
}: {
  label: string;
  checked: boolean;
  isDeviceValue: boolean;
  disabled?: boolean;
  hint?: React.ReactNode;
  onChange: (v: boolean) => void;
  onUseShared: () => void;
}) {
  return (
    <div>
      <div className="flex items-center gap-2 flex-wrap">
        <CheckboxField label={label} checked={checked} disabled={disabled} onChange={onChange} />
        <ScopeBadge scope={isDeviceValue ? 'device' : 'shared'} />
        {isDeviceValue && !disabled && (
          <Button variant="ghost" size="sm" onClick={onUseShared} className="underline">
            Use the shared default
          </Button>
        )}
      </div>
      {hint && <Hint>{hint}</Hint>}
    </div>
  );
}

function Readout({ label, value, bad }: { label: string; value: string; bad?: boolean }) {
  return (
    <div>
      {label}:{' '}
      <span className={`tabular-nums ${bad ? 'text-err' : 'text-fg-2'}`}>
        {value}
      </span>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Panel
// ---------------------------------------------------------------------------

export default function VoiceSettingsPanel({
  isOpen,
  onClose,
  onTestVoice,
  onOutputChange,
  initialGroup,
  initialSetting,
  variant = 'dialog',
  onDirtyChange,
}: VoiceSettingsPanelProps) {
  const asDialog = variant === 'dialog';
  const {
    language, model, input, endpoint, wake, output, capture, routing, desk, update, save, setLanguage,
  } = useVoiceConfig();
  const { data: rosterWorkspaces } = useWorkspaces();
  // The render truth for the cue editor: which lines have audio on disk, and
  // the note naming a disabled or failed render. Rendering runs server-side
  // AFTER a save (the voice route's onChange, deferred), so this refetches on
  // an interval while the panel is open rather than trying to race it.
  // Every server engine's label, capabilities and voices (GET /api/tts/engines):
  // the voice list and speed control are drawn from this, never from a copy.
  const { data: ttsEngines = [] } = useQuery({
    queryKey: ['tts-engines'],
    queryFn: getTtsEngines,
    enabled: isOpen,
  });
  const { data: cueManifest } = useQuery({
    queryKey: ['voice-cues'],
    queryFn: getCueManifest,
    enabled: isOpen,
    refetchInterval: isOpen ? 5000 : false,
  });
  const [phoenixSettings, updatePhoenixSettings] = usePhoenixSettings();
  // useVoiceConfig().save, not the fire-and-forget updater: the role row shows the
  // server's refusal beside itself. The one save path the spoken "bind" uses too.
  const saveWakeRole = async (id: string, role: WakeRole | null) => {
    await save({ wake: { words: { [id]: role } } });
  };
  const generalWakePhrases = Object.entries(phoenixSettings.wakeWords)
    .filter(([, role]) => role === 'general').map(([id]) => phraseOfHeadId(id));
  // The two settings that may differ per device; the same hook the live wake
  // session reads, so the panel cannot show one value while the agent obeys another.
  const wakeTuning = useWakeTuning();
  // WHO is listening, and the one way to move that -- shared with the header
  // pill and the agent, so no surface can write the lease its own way.
  const lease = useWakeLease();
  // The recorder's chain, also per device and for the same reason -- and stored
  // on the SERVER's device registry, as the two wake fields now are too.
  const captureAudio = useCaptureAudioSettings();
  // The WRITE half of those two fields. `wakeTuning` above shows what is in
  // force; this saves an override for this device, or clears one with `null`.
  const deviceWake = useDeviceWakeSettings();
  const { enabled: chimeEnabled, setEnabled: setChimeEnabled } = useChimeSetting();
  const wakeTelemetry = useWakeTelemetry();
  const phoenixDiagnostics = usePhoenixDiagnostics();

  const dialogRef = useRef<HTMLDivElement>(null);
  // The desk shortcuts block is the one with an explicit Save. Done, Escape,
  // the scrim and switching groups would unmount it and drop its edit, so they
  // ask first (SET-03); the Settings page hears of it to guard navigation.
  const confirm = useConfirm();
  const [shortcutsDirty, setShortcutsDirty] = useState(false);
  const dirtyCallback = useRef(onDirtyChange);
  useEffect(() => { dirtyCallback.current = onDirtyChange; });
  useEffect(() => { dirtyCallback.current?.(shortcutsDirty); }, [shortcutsDirty]);
  const unlessDiscardRefused = async (action: () => void) => {
    if (shortcutsDirty && !await confirm({
      title: 'Discard unsaved desk shortcuts?',
      message: 'The shortcut changes under Desk PC have not been saved.',
      confirmLabel: 'Discard',
      cancelLabel: 'Keep editing',
    })) return;
    action();
  };
  const requestClose = () => { void unlessDiscardRefused(onClose); };
  // ONE GROUP AT A TIME (2026-10-21). The panel was a single 12,400px column of
  // ten sections in storage order; it is now seven task groups behind a rail
  // (a "Section" list on a phone), with search over every setting's current
  // AND former names. The map of groups and settings lives in
  // voice/voiceSettingsIndex.ts and is held to the rendered rows by a test.
  // Read once, at mount: the props only say where the panel OPENS.
  const [opening] = useState(() => VOICE_SETTINGS.find((e) => e.id === initialSetting));
  const [group, setGroup] = useState<VoiceGroupId>(opening?.group ?? initialGroup ?? 'mic');
  const [query, setQuery] = useState('');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [disclosures, setDisclosures] = useState<Record<VoiceDisclosureId, boolean>>(() => ({
    micCleanup: opening?.disclosure === 'micCleanup',
    turnFine: opening?.disclosure === 'turnFine',
    wakeSensitivity: opening?.disclosure === 'wakeSensitivity',
    wakeDiag: opening?.disclosure === 'wakeDiag',
  }));
  const toggleDisclosure = (id: VoiceDisclosureId) =>
    setDisclosures((prev) => ({ ...prev, [id]: !prev[id] }));
  // The setting a search result jumped to: outlined briefly so the eye finds it.
  const [flash, setFlash] = useState<string | null>(opening?.id ?? null);
  const paneRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  // Page-lifetime capability, read once: a browser either has speechSynthesis or
  // it does not, and reading it during render is impure.
  const [browserSpeechAvailable] = useState(isBrowserSpeechAvailable);

  // "Time ago" needs a ticking clock rather than a Date.now() call during render
  // (react-hooks/purity flags that as impure) -- same pattern as Elapsed.tsx.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!isOpen) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [isOpen]);

  useFocusTrap(dialogRef, isOpen && asDialog);

  // Read through a ref so the listener is not re-added on every render.
  const requestCloseRef = useRef(requestClose);
  useEffect(() => { requestCloseRef.current = requestClose; });
  useEffect(() => {
    if (!isOpen || !asDialog) return;
    const handleKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      const typing = !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT');
      if (e.key === 'Escape') {
        // Escape in a non-empty search clears the search; otherwise it closes.
        if (t === searchRef.current && searchRef.current?.value) { setQuery(''); return; }
        requestCloseRef.current();
      } else if (e.key === '/' && !typing) {
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
  }, [isOpen, asDialog]);

  useEffect(() => {
    if (!flash) return;
    const el = paneRef.current?.querySelector(`[data-setting="${flash}"]`) as HTMLElement | null;
    el?.scrollIntoView?.({ block: 'center' });
    const t = setTimeout(() => setFlash(null), 1600);
    return () => clearTimeout(t);
  }, [flash]);

  const selectGroup = (id: VoiceGroupId) => unlessDiscardRefused(() => {
    setGroup(id);
    setQuery('');
    setPickerOpen(false);
    if (paneRef.current) paneRef.current.scrollTop = 0;
  });

  /** A search result: open its group, and its disclosure if it lives in one. */
  const jumpTo = (entry: VoiceSettingEntry) => unlessDiscardRefused(() => {
    setGroup(entry.group);
    setQuery('');
    setPickerOpen(false);
    if (entry.disclosure) setDisclosures((prev) => ({ ...prev, [entry.disclosure as VoiceDisclosureId]: true }));
    setFlash(entry.id);
  });

  const updateInput = useCallback(
    (partial: Partial<VoiceInputSettings>) => update({ input: partial }),
    [update],
  );

  const updateEndpoint = useCallback(
    (partial: Partial<VoiceEndpointSettings>) => update({ endpoint: partial }),
    [update],
  );

  /**
   * Editing the end phrases. Two refusals rather than validation messages,
   * because both would produce a list that cannot do its job:
   *
   * - THE LIST MAY NOT BECOME EMPTY. End phrase mode ignores silence entirely,
   *   so with no phrase left the only thing that can end a turn is the ceiling
   *   below -- minutes of dictation with no way out. The last chip's remove
   *   button is disabled rather than hidden, so the reason can be a tooltip.
   * - A DUPLICATE IS A NO-OP, not an error. The matcher de-duplicates by
   *   construction and a second copy would just sit there looking editable.
   *
   * Phrases are stored lowercased and trimmed because that is the form
   * `core/endword.js` matches against; storing "Send It" would look accepted and
   * never fire. ORDER IS NOT OUR PROBLEM: that matcher sorts longest-first
   * itself, so nothing here has to keep "over to you" ahead of "over".
   */
  const [phraseDraft, setPhraseDraft] = useState('');

  const addPhrase = useCallback(() => {
    const next = phraseDraft.trim().toLowerCase();
    if (!next || endpoint.phrases.includes(next)) return;
    updateEndpoint({ phrases: [...endpoint.phrases, next] });
    setPhraseDraft('');
  }, [phraseDraft, endpoint.phrases, updateEndpoint]);

  const removePhrase = useCallback((phrase: string) => {
    if (endpoint.phrases.length <= 1) return;
    updateEndpoint({ phrases: endpoint.phrases.filter((p) => p !== phrase) });
  }, [endpoint.phrases, updateEndpoint]);

  /**
   * Editing the sherpa WAKE phrases. Same two refusals as the end phrases (the
   * list may not become empty -- the server refuses that too -- and a duplicate
   * is a no-op), compared in the server's stored form (trimmed, lower-cased,
   * single-spaced) so "Hey  Jarvis" is recognised as the phrase already there.
   * Everything else -- the 10-phrase cap, letters/spaces/apostrophes only -- is
   * the server's to refuse, and its message reaches the user as the save toast.
   * A word the model's dictionary lacks is only discovered at the next arm, as
   * "Wake word unavailable: not in the wake-word dictionary: WORD".
   */
  const [wakePhraseDraft, setWakePhraseDraft] = useState('');
  const wakePhrases = phoenixSettings.wakePhrases;

  const addWakePhrase = useCallback(() => {
    const next = wakePhraseDraft.trim().toLowerCase().replace(/\s+/g, ' ');
    if (!next || wakePhrases.includes(next)) return;
    updatePhoenixSettings({ wakePhrases: [...wakePhrases, next] });
    setWakePhraseDraft('');
  }, [wakePhraseDraft, wakePhrases, updatePhoenixSettings]);

  const removeWakePhrase = useCallback((phrase: string) => {
    if (wakePhrases.length <= 1) return;
    updatePhoenixSettings({ wakePhrases: wakePhrases.filter((p) => p !== phrase) });
  }, [wakePhrases, updatePhoenixSettings]);

  /**
   * A preset moves BOTH knobs in one request, so they cannot land half-applied:
   * how long a pause is tolerated before we even ask (input.silenceAfterSpeechMs)
   * and the hard cap that always ends a turn (endpoint.maxWaitMs). Named rather
   * than numeric because "how long should it wait" is a feel judgment -- the same
   * reason OpenAI's Realtime API ships this as eagerness low|medium|high.
   */
  const applyTurnPreset = useCallback(
    (silenceAfterSpeechMs: number, maxWaitMs: number) =>
      update({ input: { silenceAfterSpeechMs }, endpoint: { maxWaitMs } }),
    [update],
  );

  const updateOutput = useCallback(
    (partial: Partial<VoiceOutputSettings>) => {
      update({ output: partial });
      onOutputChange?.(partial);
    },
    [update, onOutputChange],
  );

  // One request, so the two sections cannot land half-reset. Language and the
  // wake-word tuning are deliberately left alone: they are not "defaults" a user
  // wants swept away by a button labelled for the mic and the speaker.
  const handleReset = useCallback(() => {
    update({ input: { ...VOICE_INPUT_DEFAULTS }, output: { ...VOICE_OUTPUT_DEFAULTS } });
    setDisclosures((prev) => ({ ...prev, micCleanup: false }));
  }, [update]);

  if (!isOpen) return null;

  // The selected server engine (null on the browser backend), its voice field
  // in voice.json, and its catalogue from the server.
  const engineId = isServerEngine(output.backend) ? output.backend : null;
  const engineDef = engineId ? SERVER_TTS_ENGINES[engineId] : null;
  const engineVoices = ttsEngines.find((e) => e.id === engineId)?.voices ?? [];
  const voicesByGroup = engineVoices.reduce<Record<string, string[]>>((acc, v) => {
    (acc[v.group] ||= []).push(v.id);
    return acc;
  }, {});
  const selectedVoice = engineDef ? output[engineDef.voiceField] : '';
  // Without a catalog the Voice select offers only the saved voice, and says
  // so -- better than an empty dropdown (kokoro's arrives once it has loaded).
  const hasNoCatalog = engineVoices.length === 0;

  // One line per group in the rail: what it is doing NOW, so a user can see the
  // state of the whole panel without opening seven groups.
  const summaries = voiceGroupSummaries(
    { language, input, endpoint, wake, output, routing, desk, capture }, lease.description,
  );
  const current = VOICE_GROUPS.find((g) => g.id === group) ?? VOICE_GROUPS[0];
  const results = query.trim() ? searchVoiceSettings(query) : null;

  /** Wraps one setting so search can find it on screen and outline it. A plain
   *  function, not a component: a component defined here would remount its
   *  children (and lose their state) on every render. */
  const setting = (id: string, node: React.ReactNode) => (
    <div
      data-setting={id}
      className={`rounded-md transition-shadow ${flash === id ? 'ring-2 ring-accent ring-offset-4 ring-offset-bg' : ''}`}
    >
      {node}
    </div>
  );

  // ---------------------------------------------------------------------------
  // The seven groups. Only the open one renders.
  // ---------------------------------------------------------------------------
  const groupBody: Record<VoiceGroupId, () => React.ReactNode> = {
    mic: () => (
      <>
        {setting('listening', (
          <Field
            label="Listening"
            hint={<>
              Auto keeps listening and inserts each phrase when you pause.
              Push-to-talk records only while the mic is held.
            </>}
          >
            <ToggleGroup
              value={input.vadMode}
              options={[
                { value: 'auto', label: 'Auto' },
                { value: 'push-to-talk', label: 'Push-to-talk' },
              ]}
              onChange={(v) => updateInput({ vadMode: v })}
            />
          </Field>
        ))}

        {setting('transcript', (
          <Field
            label="Finished transcript"
            hint={<>
              Dictation types into the composer so you can edit first;
              auto-send sends it as soon as you stop speaking.
            </>}
          >
            <ToggleGroup
              value={input.defaultMode}
              options={[
                { value: 'dictation', label: 'Dictation' },
                { value: 'auto-send', label: 'Auto-send' },
              ]}
              onChange={(v) => updateInput({ defaultMode: v })}
            />
          </Field>
        ))}

        {setting('language', (
          <Field
            label="Language"
            hint={<>
              Speech is transcribed on the server. English uses the English
              model; any other language uses the multilingual one.
            </>}
          >
            <Select
              aria-label="Language"
              value={language}
              onChange={(e) => setLanguage(e.target.value)}
            >
              {LANGUAGE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>{opt.label}</option>
              ))}
            </Select>
            {/* WHICH MODEL IS ACTUALLY RUNNING -- shown, not chosen. There are
                exactly two (core/voice-config.js: parakeet for English,
                nemotron for everything else) and the language already picks
                between them, so a picker could only ever let someone select
                the wrong one. The CAPTURE transcription model is a DIFFERENT
                setting with five real options, under Recordings. */}
            <div className="mt-1.5 text-micro text-fg-muted">
              <Readout label="Transcribing with" value={model} />
            </div>
          </Field>
        ))}

        {setting('headsetWeb', <HeadsetButtonSettings />)}

        <div>
          <Disclosure
            label={VOICE_DISCLOSURES.micCleanup}
            open={disclosures.micCleanup}
            onToggle={() => toggleDisclosure('micCleanup')}
          />
          {disclosures.micCleanup && (
            <div className="mt-3 space-y-4">
              {setting('sttDevice', (
                <Field
                  label="Live transcription runs on"
                  hint={<>
                    CPU keeps the graphics card free for other work; GPU decodes
                    on the graphics card (Vulkan) when one is present. Applies at
                    the next spoken turn. Speech output has no such choice.
                  </>}
                >
                  <ToggleGroup
                    value={input.sttDevice}
                    options={[
                      { value: 'cpu', label: 'CPU' },
                      { value: 'gpu', label: 'GPU' },
                    ]}
                    onChange={(v) => updateInput({ sttDevice: v })}
                  />
                </Field>
              ))}
              {setting('prebuffer', (
                <SliderField
                  label="Audio kept from before you start"
                  value={input.preRecordingBufferMs}
                  min={0} max={2000} step={100} unit="ms"
                  onChange={(v) => updateInput({ preRecordingBufferMs: v })}
                />
              ))}
              {setting('vad', (
                <div>
                  <SliderField
                    label="Speech detection sensitivity"
                    value={input.vadSensitivity}
                    min={0} max={100} step={5} unit=""
                    onChange={(v) => updateInput({ vadSensitivity: v })}
                  />
                  <Hint>Higher picks up quieter speech, and more background noise.</Hint>
                </div>
              ))}
              {/* getUserMedia constraints -- these reach the microphone request
                  itself in useAudioSession. NOT the recorder's chain under
                  Recordings, which is per device and defaults differently. */}
              {setting('micProcessing', (
                <div className="space-y-2">
                  <CheckboxField
                    label="Noise suppression"
                    checked={input.noiseSuppression}
                    onChange={(v) => updateInput({ noiseSuppression: v })}
                  />
                  <CheckboxField
                    label="Echo cancellation"
                    checked={input.echoCancellation}
                    onChange={(v) => updateInput({ echoCancellation: v })}
                  />
                  <CheckboxField
                    label="Auto gain control"
                    checked={input.autoGainControl}
                    onChange={(v) => updateInput({ autoGainControl: v })}
                  />
                </div>
              ))}
            </div>
          )}
        </div>
      </>
    ),

    // END OF TURN -- the mic button's choice and the hands-free one side by side
    // over the ONE phrase list they share. They used to sit three sections apart,
    // each with a hint pointing "above" or "below" at the other.
    turn: () => (
      <>
        {setting('eotMic', (
          <Field
            label="Mic button"
            hint={<>
              Smart Turn listens to HOW you stopped -- a thinking pause and a
              finished sentence sound different -- so you can pause mid-sentence.
              The silence timer only counts quiet. End phrase ignores silence
              entirely: nothing is sent until you SAY one of{' '}
              {endpoint.phrases.map((p) => `"${p}"`).join(', ')} and then pause.
            </>}
          >
            <ToggleGroup
              groupLabel="End of turn"
              value={endpoint.mode}
              options={[
                { value: 'vad', label: 'Silence timer' },
                { value: 'smartturn', label: 'Smart Turn' },
                { value: 'endword', label: 'End phrase' },
              ]}
              onChange={(mode) => updateEndpoint({ mode })}
            />
          </Field>
        ))}

        {/* THE HANDS-FREE END OF TURN, its own field since 2026-08-28. A woken
            turn holds the wake detector OFF for its whole length, so there is no
            way out but the end of turn itself. Under End phrase nothing else ends
            it -- 20 turns in the owner's trace ran the full ceiling deaf. */}
        {setting('eotWake', (
          <Field
            label="Hands-free (wake word)"
            hint={<>
              There is no stop button in a hands-free turn: while one is open the
              wake word is switched off. Silence timer is the safe answer.{' '}
              <strong>End phrase means one missed
              &ldquo;{endpoint.phrases[0]}&rdquo; leaves the agent deaf for up
              to two minutes</strong>, and that turn is then dropped. Two minutes
              is also the hard cap here even when the phrase IS heard.
            </>}
          >
            <ToggleGroup
              groupLabel="Hands-free end of turn"
              value={wake.endpoint}
              options={[
                { value: 'vad', label: 'Silence timer' },
                { value: 'smartturn', label: 'Smart Turn' },
                { value: 'endword', label: 'End phrase' },
              ]}
              onChange={(mode) => update({ wake: { endpoint: mode } })}
            />
          </Field>
        ))}

        {/* The phrase list is shared by BOTH surfaces, so it shows when EITHER
            is on End phrase. The ceiling is the mic button's only: `maxTurn()`
            ignores `endwordMaxTurnMs` in wake mode, so showing it there would be
            a control that does nothing. */}
        {(endpoint.mode === 'endword' || wake.endpoint === 'endword') && setting('phrases', (
          <Field
            label="End phrases"
            hint={<>
              Say one of these and pause, and the turn is sent. NOTHING else ends
              it in this mode, so keep at least one you would never say by
              accident. Desk keys set to stop on an end phrase use the same list.
            </>}
          >
            <div className="flex flex-wrap gap-1.5">
              {endpoint.phrases.map((phrase) => (
                <Chip
                  key={phrase}
                  text={phrase}
                  onRemove={() => removePhrase(phrase)}
                  disabled={endpoint.phrases.length <= 1}
                  removeLabel={`Remove end phrase ${phrase}`}
                  title={endpoint.phrases.length <= 1
                    ? 'Keep at least one -- nothing else ends a turn in this mode'
                    : `Remove "${phrase}"`}
                />
              ))}
            </div>
            <div className="mt-2 flex gap-1.5">
              <div className="min-w-0 flex-1">
                <Input
                  aria-label="Add an end phrase"
                  value={phraseDraft}
                  placeholder="that is all"
                  onChange={(e) => setPhraseDraft(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') addPhrase(); }}
                />
              </div>
              <Button onClick={addPhrase} aria-label="Add end phrase" className="shrink-0">
                Add
              </Button>
            </div>
          </Field>
        ))}

        {endpoint.mode === 'endword' && setting('longform', (
          <div>
            <SliderField
              label="Longest turn without a phrase"
              value={Math.round(endpoint.maxTurnMs / 60000)}
              min={1}
              max={15}
              step={1}
              unit=" min"
              onChange={(v) => updateEndpoint({ maxTurnMs: v * 60000 })}
            />
            <Hint>
              Mic button only. The backstop when a phrase is missed: long enough
              to dictate through, short enough that a mis-heard phrase does not
              strand you.
            </Hint>
          </div>
        ))}

        {setting('patience', (
          <Field
            label="Patience"
            hint={<>
              How long a pause is tolerated before the app even asks whether you
              are done, and the pause that always ends a turn. Patient suits
              dictating long prompts; Quick suits short commands.
            </>}
          >
            <div className="flex flex-wrap gap-1">
              {TURN_PRESETS.map((preset) => {
                const on = input.silenceAfterSpeechMs === preset.silenceAfterSpeechMs
                  && endpoint.maxWaitMs === preset.maxWaitMs;
                return (
                  <Button
                    key={preset.label}
                    size="sm"
                    variant={on ? 'primary' : 'secondary'}
                    aria-pressed={on}
                    onClick={() => applyTurnPreset(preset.silenceAfterSpeechMs, preset.maxWaitMs)}
                    className="flex-1 whitespace-nowrap"
                  >
                    {preset.label}
                  </Button>
                );
              })}
            </div>
          </Field>
        ))}

        <div>
          <Disclosure
            label={VOICE_DISCLOSURES.turnFine}
            open={disclosures.turnFine}
            onToggle={() => toggleDisclosure('turnFine')}
            small
          />
          {disclosures.turnFine && (
            <div className="mt-2.5 space-y-2.5">
              {/* Moved here from the microphone's Advanced (2026-10-21): it is
                  half of the Patience pair, and was the one value of the two a
                  user could only find three sections away. */}
              {setting('silence', (
                <SliderField
                  label="Pause before checking if you are done"
                  value={input.silenceAfterSpeechMs}
                  min={200} max={3000} step={100} unit="ms"
                  onChange={(v) => updateInput({ silenceAfterSpeechMs: v })}
                />
              ))}
              {setting('maxWait', (
                <SliderField
                  label="Pause that always ends a turn"
                  value={endpoint.maxWaitMs}
                  min={1000}
                  max={30000}
                  step={500}
                  unit="ms"
                  onChange={(v) => updateEndpoint({ maxWaitMs: v })}
                />
              ))}
              {setting('threshold', (
                <SliderField
                  label="Smart Turn confidence"
                  value={endpoint.threshold}
                  min={0}
                  max={1}
                  step={0.05}
                  unit=""
                  onChange={(v) => updateEndpoint({ threshold: Math.round(v * 20) / 20 })}
                />
              ))}
              <Hint>
                The longest pause is the last thing that can cut you off, so
                raising it trades a longer wait on an abandoned turn for never
                sending half a sentence. Smart Turn confidence is how sure it must
                be before it ends a turn: lower ends turns sooner. Both apply at
                your next pause -- no restart.
              </Hint>
            </div>
          )}
        </div>
      </>
    ),

    wake: () => (
      <>
        {/* Both this switch and the header pill move the SAME lease through
            useWakeLease, so they cannot disagree -- and the lease names ONE
            device, so the panel says WHICH rather than showing a bare tick. */}
        {setting('lease', (
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <CheckboxField
                label="Listen for the wake word on this device"
                checked={lease.isThisDevice}
                disabled={!lease.thisDeviceIsNamed}
                onChange={(v) => lease.setListening(v)}
              />
              <ScopeBadge scope="lease" />
            </div>
            <Hint>
              <strong>{lease.description}.</strong>{' '}
              {lease.thisDeviceIsNamed ? (
                <>
                  Hands-free: say "{phoenixSettings.wakeEngine === 'sherpa' ? wakePhrases[0] : generalWakePhrases.join('" or "')}" and speak. Exactly one device
                  listens at a time -- turning it on here takes over from
                  whichever device had it, because two microphones answering one
                  wake word cancel each other's turns.
                </>
              ) : (
                <>
                  The lease holds a device NAME, so this browser has to have
                  one before it can listen: tap Hey Phoenix in the header once
                  and it names this device -- without recording anything -- and
                  this switch becomes available.
                </>
              )}
            </Hint>
          </div>
        ))}

        {/* WHICH DETECTOR LISTENS (2026-10-22, docs/plans/2026-10-22-sherpa-wake-engine.md).
            Shared, not per device. The change reaches a live agent at its next
            arm -- useWakeAgent re-arms while merely armed -- with no reload. */}
        {setting('wakeEngine', (
          <Field
            label="Wake engine"
            hint={<>
              Typed phrases listens for the words in the list below, matched by
              how they sound. The Hey Jarvis model is the older detector: one
              fixed phrase, with a sensitivity setting of its own.
            </>}
          >
            <ToggleGroup
              groupLabel="Wake engine"
              value={phoenixSettings.wakeEngine}
              options={[
                { value: 'sherpa', label: 'Typed phrases (sherpa)' },
                { value: 'openwakeword', label: 'Hey Jarvis model (openWakeWord)' },
              ]}
              onChange={(engine) => updatePhoenixSettings({ wakeEngine: engine })}
            />
          </Field>
        ))}

        {phoenixSettings.wakeEngine === 'sherpa' && setting('wakePhrases', (
          <Field
            label="Wake phrases"
            hint={<>
              Say any of these to start a turn. Letters, spaces and apostrophes
              only, up to ten. A word the speech dictionary does not know is
              reported when the agent next starts listening.
            </>}
          >
            <div className="flex flex-wrap gap-1.5">
              {wakePhrases.map((phrase) => (
                <Chip
                  key={phrase}
                  text={phrase}
                  onRemove={() => removeWakePhrase(phrase)}
                  disabled={wakePhrases.length <= 1}
                  removeLabel={`Remove wake phrase ${phrase}`}
                  title={wakePhrases.length <= 1
                    ? 'Keep at least one -- with none, nothing can wake the agent'
                    : `Remove "${phrase}"`}
                />
              ))}
            </div>
            <div className="mt-2 flex gap-1.5">
              <div className="min-w-0 flex-1">
                <Input
                  aria-label="Add a wake phrase"
                  value={wakePhraseDraft}
                  placeholder="hey phoenix"
                  onChange={(e) => setWakePhraseDraft(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') addWakePhrase(); }}
                />
              </div>
              <Button onClick={addWakePhrase} aria-label="Add wake phrase" className="shrink-0">
                Add
              </Button>
            </div>
          </Field>
        ))}

        {phoenixSettings.wakeEngine === 'openwakeword' && setting('wakeWords', (
          <Field label="Wake words">
            <WakeWordRolesLive
              words={phoenixSettings.wakeWords}
              agents={routing.agents}
              onSave={saveWakeRole}
            />
          </Field>
        ))}

        {/* PER-DEVICE (2026-07-26): both trade latency against the app waking on
            its own voice, which depends on the room. Keyed on the DECLARED
            device, so an unnamed browser inherits and the controls say so. */}
        <div className="space-y-2.5">
          {setting('bargeIn', (
            <DeviceCheckboxField
              label="Interrupt while speaking"
              checked={wakeTuning.bargeIn}
              isDeviceValue={wakeTuning.bargeInIsDeviceValue}
              disabled={!deviceWake.isDeclared}
              onChange={(v) => deviceWake.update({ bargeIn: v })}
              onUseShared={() => deviceWake.update({ bargeIn: null })}
              hint={
                <>
                  Say the wake word over a reply to stop it and start a new
                  turn. Only the wake word interrupts -- ordinary speech does
                  not. Turn this off if the app starts interrupting ITSELF.
                </>
              }
            />
          ))}
          {setting('rearm', (
            <DeviceCheckboxField
              label="Quick re-arm"
              checked={wakeTuning.quickRearm}
              isDeviceValue={wakeTuning.quickRearmIsDeviceValue}
              disabled={!deviceWake.isDeclared}
              onChange={(v) => deviceWake.update({ quickRearm: v })}
              onUseShared={() => deviceWake.update({ quickRearm: null })}
              hint={
                <>
                  Listen again about 2 seconds after a reply finishes instead of
                  about 5. Turn it off if the tail of a reply starts waking the
                  app.
                </>
              }
            />
          ))}
          {!deviceWake.isDeclared && (
            <Hint>
              These two are stored per device, and this browser has not been
              named yet -- it is using the shared values. Tap Hey Phoenix in
              the header once to name it (nothing is recorded) and they
              become adjustable here.
            </Hint>
          )}
        </div>

        {/* openWakeWord's score bar only: sherpa's tuning is fixed in code, so
            under sherpa this would be a control that does nothing. */}
        {phoenixSettings.wakeEngine === 'openwakeword' && <div>
          <Disclosure
            label={VOICE_DISCLOSURES.wakeSensitivity}
            open={disclosures.wakeSensitivity}
            onToggle={() => toggleDisclosure('wakeSensitivity')}
            small
          />
          {disclosures.wakeSensitivity && setting('wakeThreshold', (
            <div className="mt-2.5">
              <SliderField
                label="Wake sensitivity"
                value={phoenixSettings.wakeThreshold}
                min={PHOENIX_WAKE_THRESHOLD_MIN}
                max={PHOENIX_WAKE_THRESHOLD_MAX}
                step={0.05}
                unit=""
                onChange={(v) => updatePhoenixSettings({ wakeThreshold: Math.round(v * 20) / 20 })}
              />
              <Hint>
                A threshold: lower wakes more easily but false-accepts on ordinary
                speech; higher may miss a quiet "hey jarvis". Applies immediately
                while listening.
              </Hint>
              <div className={READOUT_GRID_CLASS}>
                <Readout label="Recent max score" value={formatWakeScore(wakeTelemetry.recentMaxScore)} />
                <Readout label="Last score" value={formatWakeScore(wakeTelemetry.lastScore)} />
                <div className="col-span-2">
                  Last fire:{' '}
                  <span className="tabular-nums text-fg-2">
                    {formatWakeScore(wakeTelemetry.lastFireScore)}
                  </span>{' '}
                  ({formatTimeAgo(wakeTelemetry.lastFireAt, now)})
                </div>
              </div>
            </div>
          ))}
        </div>}

        {/* The discriminator for "works on desktop, dead on iPhone": a phone
            gives no accessible console, so this is the only way to see why. */}
        <div>
          <Disclosure
            label={VOICE_DISCLOSURES.wakeDiag}
            open={disclosures.wakeDiag}
            onToggle={() => toggleDisclosure('wakeDiag')}
            small
          />
          {disclosures.wakeDiag && setting('audioCheck', (
            <div className={READOUT_GRID_CLASS}>
              <Readout
                label="Secure context"
                value={phoenixDiagnostics.secureContext ? 'yes' : 'no'}
                bad={!phoenixDiagnostics.secureContext}
              />
              <Readout
                label="mediaDevices"
                value={phoenixDiagnostics.hasMediaDevices ? 'yes' : 'no'}
                bad={!phoenixDiagnostics.hasMediaDevices}
              />
              <Readout
                label="Cross-origin isolated"
                value={phoenixDiagnostics.crossOriginIsolated ? 'yes' : 'no'}
              />
              <Readout label="AudioContext rate" value={String(phoenixDiagnostics.audioSampleRate ?? '--')} />
              <Readout label="AudioContext state" value={String(phoenixDiagnostics.audioState ?? '--')} />
              {phoenixDiagnostics.error && (
                <div className="col-span-2 text-err break-words">
                  Last error: {phoenixDiagnostics.error}
                </div>
              )}
            </div>
          ))}
        </div>
      </>
    ),

    replies: () => (
      <>
        {setting('outputEnabled', (
          <CheckboxField
            label="Enable speech output"
            checked={output.enabled}
            onChange={(v) => updateOutput({ enabled: v })}
          />
        ))}
        {/* PER DEVICE (speech.autoplay on the capture-device registry); the
            global output.autoplay is the desk PC's switch, in Desk PC. */}
        {setting('deviceSpeech', <DeviceSpeechSetting />)}
        {setting('readAloud', (
          <Field label="Read aloud">
            <ToggleGroup
              groupLabel="Read aloud"
              value={output.autoplayMode}
              options={[
                { value: 'live' as const, label: 'As it is written (notes + reply)' },
                { value: 'final' as const, label: 'Final reply only, when finished' },
              ]}
              onChange={(v) => updateOutput({ autoplayMode: v })}
            />
          </Field>
        ))}

        {/* WHO speaks: this device, or a server engine. Telegram voice notes
            and cues use the server engine (the default one when this is the
            device). The engine list is core/tts-engines.js, the server's own. */}
        {setting('engine', (
          <Field
            label="Speech engine"
            hint={<>
              This device uses the system voice for the Language. Pocket TTS
              starts speaking in about a tenth of a second (measured on this PC);
              Kokoro has to load and finishes each piece before playing, so its
              first words come about a second later.
              {!browserSpeechAvailable && (
                <> <span className="text-err">
                  This browser has no speech synthesis -- choose a server engine.
                </span></>
              )}
            </>}
          >
            <ToggleGroup<TtsBackend>
              value={output.backend}
              options={[
                { value: 'browser', label: 'This device' },
                ...Object.entries(SERVER_TTS_ENGINES).map(([id, e]) => ({ value: id as TtsBackend, label: e.label })),
              ]}
              onChange={(v) => updateOutput({ backend: v })}
            />
          </Field>
        ))}

        {setting('voice', (
          <Field
            label="Voice"
            hint={
              !engineDef
                ? <>This device speaks with its own voice for the selected Language.</>
                : hasNoCatalog && <>
                    The {engineDef.label} voice list arrives once it has loaded;
                    speak once, then reopen this panel to pick a different one.
                  </>
            }
          >
            {engineDef ? (
              <Select
                aria-label="Voice"
                value={selectedVoice}
                onChange={(e) => updateOutput({ [engineDef.voiceField]: e.target.value } as Partial<VoiceOutputSettings>)}
              >
                {Object.entries(voicesByGroup).map(([group, ids]) => (
                  <optgroup key={group} label={group}>
                    {ids.map((id) => (
                      <option key={id} value={id}>{id}</option>
                    ))}
                  </optgroup>
                ))}
                {hasNoCatalog && (
                  <option value={selectedVoice}>{selectedVoice} (not loaded)</option>
                )}
              </Select>
            ) : (
              <Select aria-label="Voice" value="system" disabled>
                <option value="system">System voice</option>
              </Select>
            )}
          </Field>
        ))}

        {setting('speed', engineDef && !engineDef.speed ? (
          <Field
            label="Speed"
            hint={<>{engineDef.label} has no speed control. It speaks at its
              natural pace, about Kokoro at 1.3x (measured).</>}
          >
            <span className="text-xs text-fg-2">Natural pace</span>
          </Field>
        ) : (
          <SliderField
            label="Speed"
            value={output.speed}
            min={0.5} max={2.0} step={0.1} unit="x"
            onChange={(v) => updateOutput({ speed: v })}
          />
        ))}
        {setting('volume', (
          <SliderField
            label="Volume"
            value={output.volume}
            min={0} max={100} step={5} unit="%"
            onChange={(v) => updateOutput({ volume: v })}
          />
        ))}

        {onTestVoice && setting('testVoice', (
          <Button fullWidth onClick={() => onTestVoice(TEST_VOICE_LINE)}>
            Test voice
          </Button>
        ))}

        {/* Not speech, but the other thing the app plays at you. Kept here so
            there is ONE audio place; the mechanism stays in advanced settings. */}
        {setting('chime', (
          <div>
            <CheckboxField
              label="Chime when a chat reply finishes"
              checked={chimeEnabled}
              onChange={setChimeEnabled}
            />
            <Hint>
              A short beep when the agent finishes replying, so you can look away.
            </Hint>
          </div>
        ))}

        {/* The spoken confirmations live here, not under Agents (2026-10-21):
            they are something you HEAR. Rendered whatever the routing mode:
            empty stages beep. Each stage's list is sent WHOLE; the server
            merges untouched stages through. */}
        {setting('cues', (
          <div className="border-t border-line pt-4 space-y-2">
            <SectionHeading>Spoken confirmations</SectionHeading>
            <VoiceCueEditor
              cues={routing.cues}
              manifest={cueManifest ?? null}
              onChange={(stage, lines) => update({ routing: { cues: { [stage]: lines } } })}
              wakePhrases={wakePhrasesOf({ wake })}
            />
          </div>
        ))}
      </>
    ),

    // AGENTS -- WHERE a turn goes; End of turn decides WHEN. They compose.
    agents: () => (
      <>
        {setting('routing', (
          <div>
            <Field
              label="Addressing"
              hint={routing.mode === 'multi'
                ? 'Say the wake word, then the agent name, then your prompt, then the end phrase.'
                : 'Every spoken turn goes to the main chat.'}
            >
              <ToggleGroup
                value={routing.mode}
                options={[
                  { value: 'single', label: 'One agent' },
                  { value: 'multi', label: 'Several agents' },
                ]}
                onChange={(v) => update({
                  routing: v === 'multi'
                    // Multi mode with an empty roster cancels every turn it
                    // hears and the server refuses to store it, so switching
                    // ON without a roster stays on single until one exists.
                    ? { mode: routing.agents.length > 0 ? 'multi' : 'single', agents: routing.agents }
                    : { mode: 'single', agents: routing.agents },
                })}
              />
            </Field>
            {routing.mode !== 'multi' && routing.agents.length === 0 && (
              <p className="mt-1 text-xs text-fg-muted">
                Add an agent below to enable addressing.
              </p>
            )}
          </div>
        ))}
        {/* The editor is drawn in BOTH modes, always as 'multi': in single mode
            it is how the first agent gets added (the line above points at it). */}
        {setting('roster', (
          <VoiceRosterEditor
            routing={{
              mode: 'multi',
              unaddressed: routing.unaddressed,
              systemPaste: routing.systemPaste,
              agents: routing.agents,
            }}
            workspaces={rosterWorkspaces ?? []}
            endPhrases={endpoint.phrases}
            wakePhrases={wakePhrasesOf({ wake })}
            onChange={(patch) => {
              // The two policies each arrive on their own, with no agents --
              // sending an undefined list would wipe the table the server
              // merges over. `JSON.stringify` drops the undefined one of the
              // pair, so exactly the changed key crosses the wire.
              if (patch.agents === undefined) {
                update({
                  routing: {
                    unaddressed: patch.unaddressed,
                    systemPaste: patch.systemPaste,
                  },
                });
                return;
              }
              update({
                routing: {
                  mode: (patch.mode ?? (patch.agents.length > 0 ? routing.mode : 'single')) as RoutingMode,
                  agents: patch.agents,
                },
              });
            }}
          />
        ))}
      </>
    ),

    // DESK PC -- everything that runs on the Windows PC hosting the dashboard,
    // in one place. The group title carries the one "Desk PC" badge.
    desk: () => (
      <>
        {setting('deskDictation', <DeskDictationSettings desk={desk} isOpen={isOpen} />)}
        <div className="border-t border-line pt-4">
          {setting('deskChat', <DeskChatSettings desk={desk} isOpen={isOpen} />)}
        </div>
        {/* output.autoplay: since 2026-10-27 ONLY the desk helper reads it --
            browsers have their own per-device switch in Spoken replies. */}
        {setting('deskSpeak', (
          <div>
            <CheckboxField
              label="Speak desk replies on this PC"
              checked={output.autoplay}
              onChange={(v) => updateOutput({ autoplay: v })}
            />
            <p className="text-cap text-fg-muted mt-1 leading-snug">
              A reply to desk dictation or a desk chat key is read aloud on this PC while
              speech output is on. Browser tabs never read those replies.
            </p>
          </div>
        ))}
        <div className="border-t border-line pt-4">
          {setting('deskShortcuts', <DeskShortcutsSettings isOpen={isOpen} onDirtyChange={setShortcutsDirty} />)}
        </div>
      </>
    ),

    // RECORDINGS -- the background capture recorder. The model is SHARED (the
    // transcription pool runs on the server), so it sits ABOVE the per-device
    // chain, which needs the device to have been named.
    rec: () => (
      <>
        {setting('recModel', (
          <Field
            label="Transcription model"
            hint={<>
              Which engine transcribes a recording afterwards -- not the live
              dictation model, which the Language picks. Turbo is the best
              accuracy per second measured here; Parakeet is the one to choose
              when the pool cannot keep up. Applies to the next pass.
            </>}
          >
            <Select
              aria-label="Transcription model"
              value={capture.model}
              onChange={(e) => update({ capture: { model: e.target.value as CaptureModel } })}
            >
              {CAPTURE_MODELS.map((id) => (
                <option key={id} value={id}>{CAPTURE_MODEL_LABELS[id]}</option>
              ))}
            </Select>
          </Field>
        ))}

        {!captureAudio.device || !captureAudio.audio ? (
          <Hint>
            Tap the Phoenix key in the header once to name this device (it
            records nothing), and its recording settings will appear here.
          </Hint>
        ) : setting('recChain', (
          <div className="space-y-3 border-t border-line pt-4">
            <div className="flex items-center gap-2 flex-wrap">
              <SectionHeading>Recorder on this device</SectionHeading>
              <ScopeBadge scope="device" />
            </div>
            <Hint>
              Tuning <strong>{captureAudio.device.name}</strong>. Every other
              device keeps its own values -- what suits a phone on a table is
              not what suits a desk microphone.
            </Hint>

            <CheckboxField
              label={`Auto gain control${tunedHere(captureAudio, 'autoGainControl')}`}
              checked={captureAudio.audio.autoGainControl}
              onChange={(v) => captureAudio.update({ autoGainControl: v })}
            />
            <CheckboxField
              label={`Echo cancellation${tunedHere(captureAudio, 'echoCancellation')}`}
              checked={captureAudio.audio.echoCancellation}
              onChange={(v) => captureAudio.update({ echoCancellation: v })}
            />
            <CheckboxField
              label={`Noise suppression${tunedHere(captureAudio, 'noiseSuppression')}`}
              checked={captureAudio.audio.noiseSuppression}
              onChange={(v) => captureAudio.update({ noiseSuppression: v })}
            />
            <Hint>
              Echo cancellation and noise suppression are built for a mouth
              close to a microphone. On a room recording they can remove
              whoever is furthest away, which is why both are off by default.
            </Hint>

            <SliderField
              label={`Input gain${tunedHere(captureAudio, 'gain')}`}
              value={Math.round(captureAudio.audio.gain * 100)}
              min={25}
              max={400}
              step={5}
              unit="%"
              onChange={(v) => captureAudio.update({ gain: v / 100 })}
            />
            <Hint>
              A software stage before recording -- turn it DOWN if the level
              meter shows clipping. Left at 1.00x nothing is inserted at all.
            </Hint>

            <Field
              label={`Recording quality${tunedHere(captureAudio, 'bitsPerSecond')}`}
              hint={<>
                Speech needs far less than the browser chooses on its own. At
                32 kbps an hour of recording is about 14 MB; left to itself a
                recent 84-minute capture came in at 127 MB.
              </>}
            >
              <Select
                aria-label="Recording quality"
                value={captureAudio.audio.bitsPerSecond}
                onChange={(e) =>
                  captureAudio.update({ bitsPerSecond: Number(e.target.value) })}
              >
                <option value={16000}>Smallest files (16 kbps)</option>
                <option value={32000}>Speech (32 kbps)</option>
                <option value={64000}>Higher quality (64 kbps)</option>
                <option value={128000}>Music or many voices (128 kbps)</option>
              </Select>
            </Field>

            <CheckboxField
              label={`Show the input level while recording${tunedHere(captureAudio, 'levelMeter')}`}
              checked={captureAudio.audio.levelMeter}
              onChange={(v) => captureAudio.update({ levelMeter: v })}
            />
            <Hint>
              Shows the level and a clip warning on the recording indicator, so
              a problem is visible while it is happening.
            </Hint>
          </div>
        ))}
      </>
    ),
  };

  const resetButton = (
    <Button
      size="sm"
      icon={RotateCcw}
      onClick={handleReset}
      title="Restores the Microphone and Spoken replies defaults. Language, end of turn, wake word, agents, desk PC and recordings are left alone."
    >
      {/* The whole name on every screen (SET-16): "Reset" alone hid that only
          the mic and replies are reset. */}
      Reset mic and replies
    </Button>
  );

  if (!asDialog) {
    return (
      <div ref={paneRef} className="space-y-5">
        <div className="flex flex-wrap items-center gap-2">
          {current.id === 'desk' && <ScopeBadge scope="desk" />}
          <p className="text-xs text-fg-muted">
            {current.blurb} Unmarked settings apply on every device.
          </p>
        </div>
        {groupBody[current.id]()}
        <div className="flex flex-wrap items-center gap-2 border-t border-line pt-4">
          {resetButton}
          <a href="/voice-diagnostics" className={FOOTER_LINK_CLASS} title="Run on a device where voice fails, then copy the output">
            Diagnostics
          </a>
        </div>
      </div>
    );
  }

  return createPortal(
    <div className="fixed inset-0 z-[9999] flex items-center justify-center p-2 sm:p-4">
      <div className="absolute inset-0 bg-scrim backdrop-blur-sm" onClick={requestClose} />

      {/* A FIXED height, not max-height: switching groups must not make the
          dialog jump. Nearly the whole screen on a phone (at 375x667, 85dvh
          left the open group about 270px); capped at 760px with a mouse. */}
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Voice settings"
        className="relative w-full max-w-4xl h-[calc(100dvh-1rem)] sm:h-[min(760px,85dvh)] bg-bg border border-line rounded-lg shadow-2xl flex flex-col"
      >
        {/* Header */}
        <div className="flex items-center gap-2 px-4 py-2 border-b border-line shrink-0">
          <Mic className="w-4 h-4 text-accent" />
          <span className="text-sm font-medium text-fg">Voice settings</span>
          <span className="flex-1" />
          {/* Said ONCE, so only the exceptions need a badge. */}
          <span className="hidden sm:inline text-micro text-fg-muted">
            Unmarked settings apply on every device
          </span>
          <IconButton icon={X} label="Close voice settings" onClick={requestClose} />
        </div>

        <div className="flex-1 min-h-0 flex flex-col sm:flex-row">
          {/* THE RAIL: search, then the seven groups with what each is doing.
              On a phone it folds into a "Section" button over the same list,
              so the group names stay buttons a finger (and the phone gate) can
              reach by name. */}
          <nav
            aria-label="Voice settings sections"
            className="shrink-0 max-h-[70%] overflow-y-auto sm:max-h-none sm:w-60 border-b sm:border-b-0 sm:border-r border-line bg-surface p-2 flex flex-col gap-1.5"
          >
            {/* One row on a phone (search beside the Section button), so the
                open group keeps the height; the button is absent with a mouse. */}
            <div className="flex gap-1.5">
              <div className="min-w-0 flex-1">
                {/* The "/" shortcut is shown only with a mouse: on a phone a
                    keyboard hint is noise (SET-16). */}
                <div className="relative">
                  <Input
                    ref={searchRef}
                    type="search"
                    aria-label="Search voice settings"
                    placeholder="Search settings"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                  />
                  {!query && (
                    <kbd aria-hidden="true" className="hidden fine:block absolute right-2 top-1/2 -translate-y-1/2 px-1.5 rounded border border-line text-mini font-mono text-fg-muted pointer-events-none">/</kbd>
                  )}
                </div>
              </div>
              <button
                type="button"
                aria-expanded={pickerOpen}
                aria-label={`Section: ${current.title}`}
                onClick={() => setPickerOpen((v) => !v)}
                className="sm:hidden shrink-0 max-w-[50%] flex items-center gap-1.5 rounded-md border border-line bg-bg px-3 min-h-11 text-left"
              >
                <span className="min-w-0 truncate text-sm font-medium text-fg">{current.title}</span>
                <ChevronDown className={`w-4 h-4 shrink-0 text-fg-muted transition-transform ${pickerOpen ? 'rotate-180' : ''}`} aria-hidden />
              </button>
            </div>
            {/* Two columns on a phone: one column of seven was taller than the
                whole dialog at 375x667, and Desk PC and Recordings fell below
                its edge where no finger could reach them (phone gate, 2026-10-21). */}
            <div className={`${pickerOpen ? 'grid' : 'hidden'} grid-cols-2 gap-1 sm:flex sm:flex-col sm:gap-0.5`}>
              {VOICE_GROUPS.map((g) => {
                const Icon = GROUP_ICON[g.id];
                const active = g.id === group && !results;
                return (
                  <button
                    key={g.id}
                    type="button"
                    aria-label={g.title}
                    aria-describedby={`voice-group-summary-${g.id}`}
                    aria-current={active ? 'true' : undefined}
                    onClick={() => selectGroup(g.id)}
                    className={`grid grid-cols-[16px_1fr] gap-x-2.5 items-start rounded-md px-2.5 py-2 coarse:min-h-11 text-left transition-colors ${
                      active ? 'bg-bg ring-1 ring-line' : 'hover:bg-surface-2'
                    }`}
                  >
                    <Icon className={`w-4 h-4 mt-0.5 ${active ? 'text-accent' : 'text-fg-muted'}`} aria-hidden />
                    <span className="text-sm font-medium text-fg">{g.title}</span>
                    <span
                      id={`voice-group-summary-${g.id}`}
                      className="col-start-2 text-micro text-fg-muted truncate"
                    >
                      {summaries[g.id]}
                    </span>
                  </button>
                );
              })}
            </div>
          </nav>

          {/* min-w-0: as a flex item this column's minimum width is its widest
              child's, and the agent table pushed it past the dialog edge. */}
          <div className="relative flex-1 min-h-0 min-w-0 flex flex-col">
            {/* THE ELEMENT FLEX SIZES IS THE ELEMENT THAT SCROLLS (2026-08-26):
                one box, sized by flex, scrolling its own in-flow content. A
                percentage-height child here once made the panel unscrollable. */}
            <div ref={paneRef} className="flex-1 min-h-0 overflow-y-auto p-4 sm:p-5">
              {results ? (
                <div className="space-y-3">
                  <h2 className="text-title text-fg">Results for &ldquo;{query.trim()}&rdquo;</h2>
                  {results.length === 0 ? (
                    <p className="text-xs text-fg-muted">
                      No setting matches. Try a word like mic, silence, voice or hotkey.
                    </p>
                  ) : (
                    <ul className="space-y-1.5">
                      {results.map((r) => {
                        const q = query.trim().toLowerCase();
                        const formerly = r.label.toLowerCase().includes(q)
                          ? undefined
                          : r.was?.find((w) => w.toLowerCase().includes(q));
                        return (
                          <li key={r.id}>
                            <button
                              type="button"
                              onClick={() => jumpTo(r)}
                              className="w-full text-left rounded-md border border-line px-3 py-2 coarse:min-h-11 hover:bg-surface-2 transition-colors"
                            >
                              <span className="block text-sm font-medium text-fg">{r.label}</span>
                              <span className="block text-micro text-fg-muted">
                                {VOICE_GROUPS.find((g) => g.id === r.group)?.title}
                                {formerly && <> -- includes &ldquo;{formerly}&rdquo;</>}
                                {r.when && <> -- {r.when}</>}
                              </span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              ) : (
                <section aria-labelledby="voice-group-title" className="space-y-5">
                  <header>
                    {/* The badge sits BESIDE the heading, not in it: inside, its
                        words became part of the group's accessible name. */}
                    <div className="flex items-center gap-2 flex-wrap">
                      <h2 id="voice-group-title" className="text-title text-fg">{current.title}</h2>
                      {current.id === 'desk' && <ScopeBadge scope="desk" />}
                    </div>
                    <p className="mt-0.5 text-xs text-fg-muted">{current.blurb}</p>
                  </header>
                  {groupBody[current.id]()}
                </section>
              )}
            </div>
            {/* The below-the-fold fade: a SIBLING of the scroller, because an
                overlay inside the scrolling box scrolls away with the content. */}
            <div
              aria-hidden
              className="pointer-events-none absolute inset-x-0 bottom-0 h-8 bg-gradient-to-t from-bg to-transparent"
            />
          </div>
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-t border-line shrink-0">
          {resetButton}
          <a
            href="/voice-diagnostics"
            className={FOOTER_LINK_CLASS}
            title="Run on a device where voice fails, then copy the output"
          >
            Diagnostics
          </a>
          {/* ml-auto: at 375 the footer wraps, and Done stays at the right. */}
          <Button size="sm" variant="primary" onClick={requestClose} className="ml-auto">
            Done
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

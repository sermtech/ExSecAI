/**
 * The Voice settings panel's map: its seven groups and every setting in them.
 *
 * ONE definition, read by three things: the group rail (titles and blurbs), the
 * search box (labels plus every name a setting used to have, so "VAD" or "hard
 * cap" still finds the renamed control), and `VoiceSettingsPanel.index.test.tsx`,
 * which renders each group and fails if a `data-setting` on screen is missing
 * here or an entry here has nothing on screen. That test is what keeps search
 * from drifting away from the panel.
 *
 * The groups follow what the user is DOING, not which config file stores the
 * value (the panel used to be ten sections in storage order; owner chose this
 * layout on 2026-10-21 from docs/design/mockups/voice-settings/).
 */

export type VoiceGroupId = 'mic' | 'turn' | 'wake' | 'replies' | 'agents' | 'desk' | 'rec';

/** A collapsed part of a group; search opens it before scrolling to a setting inside. */
export type VoiceDisclosureId = 'micCleanup' | 'turnFine' | 'wakeSensitivity' | 'wakeDiag';

/** The title each collapsed part is drawn with -- and searched by, so typing a
 *  fold's name ("sound cleanup") finds the settings inside it (SET-14). */
export const VOICE_DISCLOSURES: Record<VoiceDisclosureId, string> = {
  micCleanup: 'Sound cleanup and detection',
  turnFine: 'Fine tuning',
  wakeSensitivity: 'Sensitivity',
  wakeDiag: 'Device audio check',
};

export interface VoiceGroup {
  id: VoiceGroupId;
  title: string;
  blurb: string;
}

export interface VoiceSettingEntry {
  /** Matches the `data-setting` attribute on the rendered row. */
  id: string;
  label: string;
  group: VoiceGroupId;
  /** Names it used to carry, and names of the controls inside a block. Searchable. */
  was?: string[];
  disclosure?: VoiceDisclosureId;
  /** Shown in a search result when the setting is only drawn in some states. */
  when?: string;
}

export const VOICE_GROUPS: VoiceGroup[] = [
  { id: 'mic', title: 'Microphone', blurb: 'How the mic button in this browser listens.' },
  { id: 'turn', title: 'End of turn', blurb: 'How the app decides you have finished speaking.' },
  { id: 'wake', title: 'Wake word', blurb: 'Hands-free: say the wake word to start a turn.' },
  { id: 'replies', title: 'Spoken replies', blurb: 'What you hear back: replies, confirmations and the chime.' },
  { id: 'agents', title: 'Agents', blurb: 'Which agent a spoken turn goes to, by name.' },
  { id: 'desk', title: 'Desk PC', blurb: 'Keys and buttons that work in any Windows app on the PC running the dashboard.' },
  { id: 'rec', title: 'Recordings', blurb: 'Background recordings and how they are transcribed.' },
];

export const VOICE_SETTINGS: VoiceSettingEntry[] = [
  // Microphone
  { id: 'listening', label: 'Listening', group: 'mic', was: ['Auto', 'Push-to-talk', 'VAD mode'] },
  { id: 'transcript', label: 'Finished transcript', group: 'mic', was: ['Dictation', 'Auto-send'] },
  { id: 'language', label: 'Language', group: 'mic', was: ['Transcribing with', 'STT model'] },
  { id: 'headsetWeb', label: 'Headset button (this device)', group: 'mic', was: ['Arm', 'Last button events', 'When you stop'] },
  { id: 'sttDevice', label: 'Live transcription runs on', group: 'mic', disclosure: 'micCleanup', was: ['Transcription compute', 'CPU', 'GPU'] },
  { id: 'prebuffer', label: 'Audio kept from before you start', group: 'mic', disclosure: 'micCleanup', was: ['Pre-recording buffer'] },
  { id: 'vad', label: 'Speech detection sensitivity', group: 'mic', disclosure: 'micCleanup', was: ['VAD sensitivity'] },
  { id: 'micProcessing', label: 'Noise suppression, echo cancellation, auto gain', group: 'mic', disclosure: 'micCleanup', was: ['Noise suppression', 'Echo cancellation', 'Auto gain control'] },
  // End of turn
  { id: 'eotMic', label: 'Mic button', group: 'turn', was: ['Decide by', 'Silence timer', 'Smart Turn', 'End phrase'] },
  { id: 'eotWake', label: 'Hands-free (wake word)', group: 'turn', was: ['Hands-free end of turn'] },
  { id: 'phrases', label: 'End phrases', group: 'turn', when: 'Shown when a turn ends by End phrase.' },
  { id: 'longform', label: 'Longest turn without a phrase', group: 'turn', was: ['Long-form ceiling'], when: 'Shown when the mic button ends a turn by End phrase.' },
  { id: 'patience', label: 'Patience', group: 'turn', was: ['Quick', 'Balanced', 'Patient'] },
  { id: 'silence', label: 'Pause before checking if you are done', group: 'turn', disclosure: 'turnFine', was: ['Silence after speech'] },
  { id: 'maxWait', label: 'Pause that always ends a turn', group: 'turn', disclosure: 'turnFine', was: ['Hard cap'] },
  { id: 'threshold', label: 'Smart Turn confidence', group: 'turn', disclosure: 'turnFine', was: ['Decision threshold'] },
  // Wake word
  { id: 'lease', label: 'Listen for the wake word on this device', group: 'wake', was: ['Hey Phoenix'] },
  { id: 'wakeEngine', label: 'Wake engine', group: 'wake', was: ['Typed phrases', 'sherpa', 'Hey Jarvis model', 'openWakeWord'] },
  { id: 'wakePhrases', label: 'Wake phrases', group: 'wake', was: ['Wake word phrases'], when: 'Shown when the wake engine is Typed phrases.' },
  { id: 'wakeWords', label: 'Wake words', group: 'wake', was: ['Wake word roles', 'General', 'Main chat', 'Off', 'hey jarvis', 'Role for wake word'], when: 'Shown when the wake engine is the Hey Jarvis model.' },
  { id: 'bargeIn', label: 'Interrupt while speaking', group: 'wake', was: ['Barge-in'] },
  { id: 'rearm', label: 'Quick re-arm', group: 'wake' },
  { id: 'wakeThreshold', label: 'Wake sensitivity', group: 'wake', disclosure: 'wakeSensitivity', was: ['Wake threshold', 'Recent max score', 'Last score', 'Last fire'], when: 'Shown when the wake engine is the Hey Jarvis model.' },
  { id: 'audioCheck', label: 'Device audio check', group: 'wake', disclosure: 'wakeDiag', was: ['Secure context', 'mediaDevices', 'Cross-origin isolated', 'AudioContext'] },
  // Spoken replies
  { id: 'outputEnabled', label: 'Enable speech output', group: 'replies', was: ['TTS', 'Text to speech'] },
  { id: 'deviceSpeech', label: 'Speak replies on this device', group: 'replies', was: ['Auto-play agent replies', 'Auto-read replies', 'Autoplay'] },
  { id: 'readAloud', label: 'Read aloud', group: 'replies', was: ['As it is written', 'Final reply only'] },
  { id: 'engine', label: 'Speech engine', group: 'replies', was: ['Kokoro', 'This device'] },
  { id: 'voice', label: 'Voice', group: 'replies' },
  { id: 'speed', label: 'Speed', group: 'replies' },
  { id: 'volume', label: 'Volume', group: 'replies' },
  { id: 'testVoice', label: 'Test voice', group: 'replies', when: 'Shown when the panel is opened from a chat.' },
  { id: 'chime', label: 'Chime when a chat reply finishes', group: 'replies' },
  { id: 'cues', label: 'Spoken confirmations', group: 'replies', was: ['Spoken cues', 'Cue lines', 'Sent', 'Reply finished'] },
  // Agents
  { id: 'routing', label: 'Addressing', group: 'agents', was: ['One agent', 'Several agents'] },
  { id: 'roster', label: 'Agent phrases', group: 'agents', was: ['Roster', 'Switch-to rows', 'Dictate row', 'Terminal rows', 'When nothing matched', 'Where dictated text goes', 'Other spellings'] },
  // Desk PC
  { id: 'deskDictation', label: 'Desk dictation', group: 'desk', was: ['Hotkey', 'Hotkey stops', 'Text goes to', 'Headset button (EarPods)', 'Sounds', 'Lookback', 'Longest dictation', 'Silence that ends it'] },
  { id: 'deskChat', label: 'Desk chat', group: 'desk', was: ['Chat hotkey', 'Agent', 'Conversation'] },
  { id: 'deskSpeak', label: 'Speak desk replies on this PC', group: 'desk', was: ['Auto-play agent replies', 'Autoplay'] },
  { id: 'deskShortcuts', label: 'Terminal shortcuts', group: 'desk', was: ['Desk shortcuts', 'Chord', 'Folder'] },
  // Recordings
  { id: 'recModel', label: 'Transcription model', group: 'rec', was: ['Whisper', 'Parakeet', 'Canary', 'Turbo'] },
  { id: 'recChain', label: 'Recorder on this device', group: 'rec', was: ['Input gain', 'Recording quality', 'Show the input level', 'Auto gain control', 'Echo cancellation', 'Noise suppression'], when: 'Shown once this browser has been named.' },
];

/**
 * Settings whose label, old names, group title or fold title contain every word of the query.
 * Word-wise rather than one substring, so "echo recorder" finds the recorder's
 * echo cancellation and not the live mic's.
 */
export function searchVoiceSettings(query: string): VoiceSettingEntry[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const groupTitle = new Map(VOICE_GROUPS.map((g) => [g.id, g.title]));
  return VOICE_SETTINGS.filter((s) => {
    const fold = s.disclosure ? VOICE_DISCLOSURES[s.disclosure] : '';
    const hay = [s.label, ...(s.was ?? []), groupTitle.get(s.group) ?? '', fold].join(' ').toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

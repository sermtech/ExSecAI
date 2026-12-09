/**
 * The Voice section of the Settings page (`/settings?section=voice`).
 *
 * It lists the seven groups of the Voice settings, each with what it is doing
 * now (the panel's own summaries, voice/voiceSummaries.ts). Tapping one opens
 * that group IN PLACE, as a pushed page (SET-06, calm redesign 2026-10-27): the
 * SAME VoiceSettingsPanel the gear beside the chat microphone opens, drawn with
 * `variant="page"` -- one component, two entry points, so they can never drift
 * into offering different options. Only the chat gear keeps the modal.
 *
 * Which group is open lives in the URL (`&voice=<group or setting id>`,
 * voice/voiceGroupNav.ts), so the Settings search can open one setting, a link
 * can name a group, and Back leaves the group the way a pushed page is left.
 * On the desktop the section draws its own "< Voice" back button; on a phone
 * the page's back link says "Voice" and does the same.
 *
 * This section mounts only when the Voice section is shown, so visiting the
 * Settings page does not start a voice fetch by itself; opening the section
 * reads the config (shared with the header's Phoenix key by query key).
 *
 * KNOWN LIMIT, inherited from the panel and not new here: opened from a surface
 * with no live chat socket, the kokoro voice list is unavailable, so the Voice
 * select shows the saved voice and says where to change it. Fetching the catalog
 * would auto-START kokoro just for opening a settings page.
 */
import { useContext } from 'react';
import { Link } from 'react-router-dom';
import { Activity, ChevronLeft, ChevronRight, CircleDot, Keyboard, Mic, Radio, Timer, Users, Volume2 } from 'lucide-react';
import VoiceSettingsPanel from './VoiceSettingsPanel';
import { useVoiceConfig } from '../hooks/useVoiceConfig';
import { useWakeLease } from '../hooks/useWakeLease';
import { VOICE_GROUPS, VOICE_SETTINGS, type VoiceGroupId } from './voice/voiceSettingsIndex';
import { voiceGroupSummaries } from './voice/voiceSummaries';
import { useVoiceGroupNav } from './voice/voiceGroupNav';
import { SettingsSection } from './settings/SettingsBlock';
import { SectionTitleLevel } from './settings/settingsHeading';

const GROUP_ICON: Record<VoiceGroupId, typeof Mic> = {
  mic: Mic, turn: Timer, wake: Radio, replies: Volume2, agents: Users, desk: Keyboard, rec: CircleDot,
};

const ROW_CLASS =
  'w-full grid grid-cols-[20px_1fr_16px] items-center gap-x-3 px-3 py-2.5 min-h-11 text-left hover:bg-surface-2 transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent';

export default function VoiceSettingsCard({ onDirtyChange }: {
  /** True while the open group holds an unsaved edit (the desk shortcuts). */
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const config = useVoiceConfig();
  const lease = useWakeLease();
  const summaries = voiceGroupSummaries(config, lease.description);
  const { target, open, close } = useVoiceGroupNav();
  const asPage = useContext(SectionTitleLevel) === 'page';

  if (target) {
    const isGroup = VOICE_GROUPS.some((g) => g.id === target);
    const groupId = isGroup ? (target as VoiceGroupId) : VOICE_SETTINGS.find((e) => e.id === target)?.group ?? 'mic';
    const group = VOICE_GROUPS.find((g) => g.id === groupId) ?? VOICE_GROUPS[0];
    return (
      <>
        {/* On a phone the page's own back link says "Voice" (SettingsPage). */}
        {!asPage && (
          <button
            type="button"
            onClick={close}
            className="inline-flex items-center gap-1 -ml-1 mb-1 min-h-8 coarse:min-h-11 pr-2 text-body text-fg-2 hover:text-fg focus-visible:outline-2 focus-visible:outline-accent rounded-sm"
          >
            <ChevronLeft aria-hidden="true" className="w-4 h-4" />
            Voice
          </button>
        )}
        <SettingsSection id="voice" title={group.title}>
          <div className="py-3">
            <VoiceSettingsPanel
              key={target}
              isOpen
              variant="page"
              onClose={close}
              initialGroup={isGroup ? (target as VoiceGroupId) : undefined}
              initialSetting={isGroup ? undefined : target}
              onDirtyChange={onDirtyChange}
            />
          </div>
        </SettingsSection>
      </>
    );
  }

  return (
    <SettingsSection
      id="voice"
      title="Voice"
      description="Microphone, wake word, spoken replies and the desk PC. Unmarked settings apply on every device; the rest say which device they belong to."
    >
      <div className="py-3">
        <ul className="rounded-lg border border-line bg-surface divide-y divide-line overflow-hidden">
          {VOICE_GROUPS.map((g) => {
            const Icon = GROUP_ICON[g.id];
            return (
              <li key={g.id}>
                <button
                  type="button"
                  // Named by the group alone, the way the panel's own rail is,
                  // so a link, a test or the phone gate can open it by name.
                  aria-label={g.title}
                  aria-describedby={`settings-voice-summary-${g.id}`}
                  onClick={() => open(g.id)}
                  className={ROW_CLASS}
                >
                  <Icon aria-hidden="true" className="w-4 h-4 text-fg-muted" />
                  <span className="min-w-0">
                    <span className="block text-body font-medium text-fg">{g.title}</span>
                    <span id={`settings-voice-summary-${g.id}`} className="block text-xs text-fg-muted truncate">
                      {summaries[g.id]}
                    </span>
                  </span>
                  <ChevronRight aria-hidden="true" className="w-4 h-4 text-fg-muted" />
                </button>
              </li>
            );
          })}
        </ul>
        <Link
          to="/voice-diagnostics"
          className="mt-3 inline-flex items-center gap-2 coarse:min-h-11 px-1 text-body text-fg-2 hover:text-fg"
          title="Run on a device where voice fails, then copy the output"
        >
          <Activity aria-hidden="true" className="w-4 h-4" />
          Voice diagnostics
        </Link>
      </div>
    </SettingsSection>
  );
}

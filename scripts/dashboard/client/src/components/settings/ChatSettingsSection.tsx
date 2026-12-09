import { SettingsBlock, SettingsSection } from './SettingsBlock';
import { ChatVersesSettings } from './ChatVersesSettings';
import { FeatureToggle } from '../ui/FeatureToggle';
import { useTerminalAutoResumeSetting } from '../../hooks/useSettings';

/** Settings > Chat: what a new chat shows, and whether terminals come back by themselves. Saves itself, like every section. */
export function ChatSettingsSection() {
  const { value: autoResume, set: setAutoResume } = useTerminalAutoResumeSetting();
  return (
    <SettingsSection id="chat" title="Chat" description="What a new, empty chat shows, and how stopped terminals come back.">
      <SettingsBlock setting="chatVerses">
        <ChatVersesSettings />
      </SettingsBlock>
      <SettingsBlock setting="terminalAutoResume">
        <FeatureToggle
          label="Resume terminals after a restart"
          description="When the terminal host was lost (a reboot or a crash), a stopped terminal starts again by itself as soon as it is on screen, and re-opens the agent that was running. A shell you ended with exit stays stopped."
          enabled={autoResume === 'visible'}
          onToggle={() => setAutoResume(autoResume === 'visible' ? 'off' : 'visible')}
        />
      </SettingsBlock>
    </SettingsSection>
  );
}

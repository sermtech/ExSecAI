import { useChatActivitySave } from '../hooks/useSettings';
import type { ChatActivitySaveLevel } from '../lib/agent-activity-types';
import { CheckRow } from './settings/controls';
import { SettingsBlock } from './settings/SettingsBlock';

/**
 * "Save chat activity": what of an agent's activity (thinking, tool steps, tool
 * output) is written to disk with each reply. The live view always shows
 * everything; this governs disk only, applies to new replies, and never
 * rewrites saved ones. Default 'steps' -- tool output is never saved (owner
 * ruling 2026-09-28). Plan: docs/plans/2026-09-28-agent-activity.md section 6.
 */
const OPTIONS: ReadonlyArray<{ level: ChatActivitySaveLevel; label: string; detail: string }> = [
  {
    level: 'none',
    label: 'Nothing',
    detail: 'Activity is shown while the agent works and is not kept with the reply.',
  },
  {
    level: 'steps',
    label: 'Steps, not output (default)',
    detail: 'Keeps the thinking and each tool call with its input and status. Tool output is never written to disk.',
  },
  {
    level: 'full',
    label: 'Everything',
    detail: 'Also keeps tool output, within the size limits. A tool that reads a secret (a .env file) then has it saved in the chat.',
  },
];

export default function ChatActivitySaveCard() {
  const { level, setLevel } = useChatActivitySave();
  return (
    <SettingsBlock
      title="Save chat activity"
      setting="chatActivity"
      description="What of an agent's thinking and tool calls is saved with each reply. While the agent works you always see everything; this only decides what is kept for later. Changes apply to new replies and save at once."
    >
      <div role="radiogroup" aria-label="Save chat activity" className="space-y-1">
        {OPTIONS.map((o) => (
          <CheckRow
            key={o.level}
            type="radio"
            name="chat_activity_save"
            value={o.level}
            checked={level === o.level}
            onChange={() => setLevel(o.level)}
          >
            <span className="block text-body text-fg">{o.label}</span>
            <span className="block text-xs text-fg-muted">{o.detail}</span>
          </CheckRow>
        ))}
      </div>
    </SettingsBlock>
  );
}

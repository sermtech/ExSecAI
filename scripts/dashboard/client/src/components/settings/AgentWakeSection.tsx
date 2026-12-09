/**
 * Settings > Agents and tools > Agent wake-ups: pause every agent's automatic runs at once, or one at a
 * time, until Play. The state lives on the server (the wake task files), so every device sees the same
 * thing; a click refetches it. Play restores the wake-ups and never runs an agent now.
 */
import { Pause, Play } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useWakeState, useWakeChange } from '../../hooks/useAgentWake';
import { AgentWakeButton } from '../AgentWakeButton';
import { Button } from '../ui/Button';
import { SettingsBlock, SettingsSection } from './SettingsBlock';

export function AgentWakeSection() {
  const { data: agents, isLoading, isError, error } = useWakeState();
  const change = useWakeChange();
  const busy = change.isPending;
  // One button: pause everything while any agent still wakes, otherwise resume everything.
  const allPaused = !!agents && agents.length > 0 && agents.every(a => a.state === 'paused');
  const allAction = allPaused ? 'play' : 'pause';
  return (
    <SettingsSection
      id="agent-wake"
      title="Agent wake-ups"
      description="A paused agent does not wake on its schedule, on deadlines or on email. Chatting with it still works. Play puts the wake-ups back; it does not run the agent right away."
    >
      <SettingsBlock setting="agentWake">
        {isLoading && <div className="skeleton h-24 w-full rounded-lg" />}
        {isError && <p role="alert" className="text-body text-err">Could not read the wake-ups: {error instanceof Error ? error.message : 'unknown error'}</p>}
        {agents && agents.length === 0 && <p className="text-body text-fg-2">No agent has wake-ups. Add a wake_ key to an agent's pack to give it some.</p>}
        {agents && agents.length > 0 && (
          <div className="space-y-4">
            <Button
              variant={allPaused ? 'primary' : 'secondary'}
              size="lg"
              fullWidth
              icon={allPaused ? Play : Pause}
              loading={busy && change.variables?.slug === undefined}
              disabled={busy}
              className="min-h-12 text-title"
              onClick={() => change.mutate({ action: allAction })}
            >
              {allPaused ? 'Resume all agents' : 'Pause all agents'}
            </Button>
            <ul aria-label="Agent wake-ups" className="divide-y divide-line rounded-lg border border-line">
              {agents.map(a => (
                <li key={a.slug} className="flex flex-wrap items-center justify-between gap-2 px-3 py-1">
                  <Link to={`/agents/${encodeURIComponent(a.slug)}`} className="min-w-0 truncate font-mono text-body text-fg hover:underline">{a.slug}</Link>
                  <AgentWakeButton
                    slug={a.slug}
                    state={a.state}
                    pending={busy && change.variables?.slug === a.slug}
                    disabled={busy}
                    onToggle={(action) => change.mutate({ slug: a.slug, action })}
                  />
                </li>
              ))}
            </ul>
          </div>
        )}
      </SettingsBlock>
    </SettingsSection>
  );
}

import { Pause, Play } from 'lucide-react';
import type { WakeAgentState } from '../lib/types';
import { Button } from './ui/Button';
import { wakeActionFor } from '../hooks/useAgentWake';

const STATE_TEXT: Record<WakeAgentState['state'], string> = {
  running: 'Wakes on its own',
  paused: 'Paused',
  mixed: 'Partly paused',
};

/**
 * One agent's wake-up control: its state in words and ONE button. Pause while the agent is
 * running, Play when it is paused or only partly paused (Play finishes the job). Play puts the
 * wake-ups back; it never runs the agent now. The tap target is 44px on every pointer.
 */
export function AgentWakeButton({ slug, state, pending = false, disabled = false, onToggle }: {
  slug: string;
  state: WakeAgentState['state'];
  pending?: boolean;
  disabled?: boolean;
  onToggle: (action: 'pause' | 'play') => void;
}) {
  const action = wakeActionFor(state);
  const label = action === 'pause' ? 'Pause' : 'Play';
  return (
    <span className="inline-flex items-center gap-2">
      <span data-testid="wake-state" className="hidden sm:inline text-cap text-fg-2 whitespace-nowrap">{STATE_TEXT[state]}</span>
      <Button
        icon={action === 'pause' ? Pause : Play}
        loading={pending}
        disabled={disabled}
        aria-label={`${label} wake-ups for ${slug}`}
        title={action === 'pause' ? 'Stop this agent waking on its own until you press Play' : 'Let this agent wake on its own again'}
        className="min-h-11 min-w-11"
        onClick={() => onToggle(action)}
      >
        {label}
      </Button>
    </span>
  );
}

import { useState } from 'react';
import type { VoiceRoutingAgent } from '../../lib/voiceDefaults';
import type { WakeHeadInfo } from '../../lib/api/voice';
import type { WakeRole, WakeWords } from '../../lib/voiceWakeSet';
import { MAIN_CHAT_WORKSPACE_ID, MANAGER_WORKSPACE_ID, isReservedTarget } from '../../lib/voiceRouting';
import { useWakeHeads } from '../../hooks/useWakeHeads';
import { MANAGER_NAME } from '../chat/nav/nav-model';
import { Button } from '../ui/Button';
import { Select } from '../ui/Field';
import { Hint } from './settingsControls';

/**
 * Per installed wake-word head, what saying it does: General (wake, then say
 * where), Off, or straight to one target. Spec:
 * docs/plans/2026-10-25-rebindable-wake-words.md (Done-when 7).
 *
 * The dropdown is CONTROLLED by the stored `words`, so a refused save leaves it at
 * the stored value with no revert code: the row only shows the server's message.
 * `onSave` sends ONLY the changed key (the server merges per key, `null` = off) and
 * rejects with the server's message on a refusal.
 */
export interface WakeWordRolesProps {
  /** null while the first fetch is in flight. */
  heads: readonly WakeHeadInfo[] | null;
  error: string | null;
  onRetry: () => void;
  words: WakeWords;
  agents: readonly VoiceRoutingAgent[];
  onSave: (id: string, role: WakeRole | null) => Promise<void>;
}

const GENERAL = 'general';
const OFF = 'off';
const MAIN = 'main';
const MANAGER = 'manager';
const WS_PREFIX = 'ws:';

function selectValue(words: WakeWords, id: string): string {
  const role = (words as Record<string, unknown>)[id];
  if (role === undefined || role === null) return OFF;
  if (role === GENERAL) return GENERAL;
  const ws = (role as { workspaceId?: string }).workspaceId;
  if (!ws) return OFF;
  if (ws === MAIN_CHAT_WORKSPACE_ID) return MAIN;
  if (ws === MANAGER_WORKSPACE_ID) return MANAGER;
  return WS_PREFIX + ws;
}

function roleOf(value: string): WakeRole | null {
  if (value === OFF) return null;
  if (value === GENERAL) return GENERAL;
  if (value === MAIN) return { workspaceId: MAIN_CHAT_WORKSPACE_ID };
  if (value === MANAGER) return { workspaceId: MANAGER_WORKSPACE_ID };
  return { workspaceId: value.slice(WS_PREFIX.length) };
}

/** One entry per workspace a spoken phrase routes to, labelled by the first phrase. */
function targetsOf(agents: readonly VoiceRoutingAgent[]): { workspaceId: string; label: string }[] {
  const seen = new Set<string>();
  const out: { workspaceId: string; label: string }[] = [];
  for (const a of agents) {
    if ((a.action ?? 'route') !== 'route' || !a.workspaceId || isReservedTarget(a.workspaceId) || seen.has(a.workspaceId)) continue;
    seen.add(a.workspaceId);
    out.push({ workspaceId: a.workspaceId, label: a.phrase });
  }
  return out;
}

export default function WakeWordRoles({ heads, error, onRetry, words, agents, onSave }: WakeWordRolesProps) {
  const [busy, setBusy] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});

  if (heads === null) {
    return error ? (
      <div>
        <Hint bad>Could not load the installed wake words: {error}</Hint>
        <Button size="sm" variant="secondary" onClick={onRetry}>Retry</Button>
      </div>
    ) : (
      <Hint>Loading the installed wake words...</Hint>
    );
  }

  const targets = targetsOf(agents);

  const change = (id: string, value: string) => {
    setBusy(id);
    onSave(id, roleOf(value)).then(
      () => setErrors((e) => { const { [id]: _drop, ...rest } = e; return rest; }),
      (err: unknown) => setErrors((e) => ({ ...e, [id]: err instanceof Error ? err.message : String(err) })),
    ).finally(() => setBusy((b) => (b === id ? null : b)));
  };

  return (
    <div className="space-y-2.5">
      {heads.map((head) => {
        const value = selectValue(words, head.id);
        const known = value === OFF || value === GENERAL || value === MAIN || value === MANAGER
          || targets.some((t) => WS_PREFIX + t.workspaceId === value);
        const rowError = errors[head.id];
        return (
          <div key={head.id}>
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-sm text-fg min-w-0 flex-1 break-words">{head.phrase}</span>
              <div className="w-full sm:w-52">
                <Select
                  aria-label={`Role for ${head.phrase}`}
                  value={value}
                  disabled={busy === head.id}
                  invalid={!!rowError}
                  onChange={(e) => change(head.id, e.target.value)}
                >
                  <option value={GENERAL}>General</option>
                  <option value={OFF}>Off</option>
                  <option value={MAIN}>Main chat</option>
                  <option value={MANAGER}>{MANAGER_NAME}</option>
                  {targets.map((t) => (
                    <option key={t.workspaceId} value={WS_PREFIX + t.workspaceId}>{t.label}</option>
                  ))}
                  {!known && <option value={value}>{value.slice(WS_PREFIX.length)} (not in the roster)</option>}
                </Select>
              </div>
            </div>
            {rowError && <Hint bad><span role="alert">{rowError}</span></Hint>}
          </div>
        );
      })}
      <Hint>General: wake, then say where. A target: the wake word goes straight there.</Hint>
    </div>
  );
}

/** The roles bound to the installed-heads fetch. A component of its own so the fetch
 *  happens only while the openWakeWord engine is selected (sherpa never needs it). */
export function WakeWordRolesLive(props: Omit<WakeWordRolesProps, 'heads' | 'error' | 'onRetry'>) {
  const { heads, error, reload } = useWakeHeads();
  return <WakeWordRoles {...props} heads={heads} error={error} onRetry={reload} />;
}

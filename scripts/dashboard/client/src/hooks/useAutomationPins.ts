import { useQuery } from '@tanstack/react-query';

import { useDomainMutation } from './useDomainMutation';
import {
  deleteAutomationPin, fetchAutomationPins, putAutomationPin, type NodePin, type PinInput,
} from '../lib/api/automations.pins';
import { ApiError } from '../lib/api/base';

/** Exported so the canvas can share the cache (pinned glyph on a node card). */
export const AUTOMATION_PINS_KEY = ['automation-pins'] as const;

/** Show the server's own sentence for a refusal, not just "422". */
function withServerMessage(err: unknown): never {
  if (err instanceof ApiError && typeof err.body?.['error'] === 'string') err.message = err.body['error'];
  throw err;
}

/** The pinned outputs of one automation: `{<nodeId>: NodePin}`. */
export function useAutomationPins(name: string | null, enabled = true) {
  return useQuery({
    queryKey: [...AUTOMATION_PINS_KEY, name ?? ''],
    queryFn: async () => (await fetchAutomationPins(name as string)).pins,
    enabled: !!name && enabled,
  });
}

export function usePinNode() {
  return useDomainMutation<{ name: string; nodeId: string; input: PinInput }, NodePin>(
    ({ name, nodeId, input }) => putAutomationPin(name, nodeId, input).catch(withServerMessage),
    { invalidate: [AUTOMATION_PINS_KEY], successMsg: 'Pinned for previews', errorMsg: 'Could not pin the output' },
  );
}

export function useUnpinNode() {
  return useDomainMutation<{ name: string; nodeId: string }, { removed: string }>(
    ({ name, nodeId }) => deleteAutomationPin(name, nodeId).catch(withServerMessage),
    { invalidate: [AUTOMATION_PINS_KEY], successMsg: 'Unpinned', errorMsg: 'Could not unpin' },
  );
}

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  cancelCard, cardStarted, confirmCard, getCard, invokeCapability,
} from '../lib/api/capabilities';
import type { InvokeCapabilityInput } from '../lib/types';

/**
 * Chat capability cards over `/api/capabilities`
 * (docs/plans/2026-09-28-chat-capabilities.md 6.2-6.3). A card's state is
 * always RE-READ from the server after any change -- a card in a saved reply
 * holds ids and a title only -- so every mutation here invalidates the card's
 * query rather than trusting its own response body.
 */
export const capabilityCardKey = (cardId: string) => ['capability-card', cardId] as const;

export function useCapabilityCard(cardId: string) {
  return useQuery({
    queryKey: capabilityCardKey(cardId),
    queryFn: () => getCard(cardId),
    retry: false,
  });
}

/** Confirm / cancel a pending card; either way the card is re-read, including on a 409. */
export function useCardDecision(cardId: string) {
  const qc = useQueryClient();
  const settle = () => qc.invalidateQueries({ queryKey: capabilityCardKey(cardId) });
  const confirm = useMutation({ mutationFn: () => confirmCard(cardId), onSettled: settle });
  const cancel = useMutation({ mutationFn: () => cancelCard(cardId), onSettled: settle });
  return { confirm, cancel };
}

/** A client-action card records the job it started; used by the card (recording) and LiveAssistPage. */
export function useCardStarted() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ cardId, jobId }: { cardId: string; jobId: string }) => cardStarted(cardId, jobId),
    onSettled: (_data, _err, { cardId }) => qc.invalidateQueries({ queryKey: capabilityCardKey(cardId) }),
  });
}

/** A job card's control (`POST /invoke`); a spend control answers with a confirm card. */
export function useInvokeCapability() {
  return useMutation({ mutationFn: (input: InvokeCapabilityInput) => invokeCapability(input) });
}

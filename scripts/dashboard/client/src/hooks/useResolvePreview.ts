import { useEffect, useMemo, useState } from 'react';

import { resolveTemplateText, type ResolveAnswer, type ResolveRequest } from '../lib/api/automations.around';
import { ApiError } from '../lib/api/base';

/** How long typing must pause before the server is asked. */
export const RESOLVE_DEBOUNCE_MS = 400;

export type ResolvePreview =
  /** Nothing to ask: disabled, or the text holds no reference. */
  | { phase: 'idle' }
  /** Waiting for the pause or the answer; `previous` is the last answer, kept so the line does not flicker. */
  | { phase: 'loading'; previous: ResolveAnswer | null }
  | { phase: 'done'; answer: ResolveAnswer }
  /** The request itself failed (400/404/422/503, offline, a shape the server was not promised). */
  | { phase: 'failed'; message: string; status: number | null };

type Settled = { key: string; answer: ResolveAnswer } | { key: string; message: string; status: number | null };

/**
 * What `text` resolves to for one node against one recorded run -- ASKED OF THE
 * SERVER, never computed here (the resolver is `template.ts`; a client copy would
 * start disagreeing with it).
 *
 * Debounced, and every keystroke cancels the request before it: a superseded
 * request is aborted AND its answer discarded even if the transport ignores the
 * abort, so a slow answer for old text can never overwrite the answer for new
 * text. `graph` is the page's effective graph (the unsaved draft when there is
 * one) so a reference to a node that exists only in the draft resolves; null
 * asks about the saved graph. Deliberately not `useQuery`: the caller renders
 * beside every template box, and this must never need a provider to type in.
 */
export function useResolvePreview(
  automation: string,
  req: { runId: string | null; nodeId: string; text: string; graph: ResolveRequest['graph'] | null },
  enabled: boolean,
  debounceMs: number = RESOLVE_DEBOUNCE_MS,
): ResolvePreview {
  const { runId, nodeId, text, graph } = req;
  const graphKey = useMemo(() => (graph ? JSON.stringify(graph) : ''), [graph]);
  const active = enabled && runId !== null;
  const key = JSON.stringify([automation, runId, nodeId, text, graphKey]);
  const [settled, setSettled] = useState<Settled | null>(null);
  const [previous, setPrevious] = useState<ResolveAnswer | null>(null);

  useEffect(() => {
    if (!active) return;
    let stale = false;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      const body: ResolveRequest = { runId: runId as string, nodeId, text, ...(graph ? { graph } : {}) };
      resolveTemplateText(automation, body, controller.signal).then(
        (answer) => {
          if (stale) return;
          setSettled({ key, answer });
          setPrevious(answer);
        },
        (err: unknown) => {
          if (stale) return;
          setSettled({
            key,
            message: err instanceof Error ? err.message : String(err),
            status: err instanceof ApiError ? err.status : null,
          });
        },
      );
    }, debounceMs);
    return () => {
      stale = true;
      clearTimeout(timer);
      controller.abort();
    };
    // `graph` is covered by `graphKey` inside `key`; depending on the object would re-ask on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, key, debounceMs]);

  if (!active) return { phase: 'idle' };
  if (settled && settled.key === key) {
    return 'answer' in settled
      ? { phase: 'done', answer: settled.answer }
      : { phase: 'failed', message: settled.message, status: settled.status };
  }
  return { phase: 'loading', previous };
}

import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';

import { fetchReferences, type ReferenceResult } from '../lib/api/automations.references';
import type { FlowGraph } from '../lib/types';

/** Typing in a setting changes the draft on every key; the server call waits for a pause. */
export const REFERENCES_DEBOUNCE_MS = 400;

const REFERENCES_KEY = ['automation-references'] as const;

function useDebounced<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return settled;
}

/**
 * Every reference between nodes, for the canvas's reference lines.
 *
 * A clean page asks about the SAVED graph (no body); a dirty one sends the draft,
 * debounced, so the lines follow edits before they are saved (ONE DRAFT, ONE
 * SAVE: what the canvas draws is what a Save would write). `version` is the
 * saved file's mtime, so a change on disk refetches. The previous answer stays
 * on screen while the next one loads, so lines do not blink on every keystroke.
 */
export function useReferences(name: string | null, graph: FlowGraph | null, dirty: boolean, version: number | null) {
  const settled = useDebounced(graph, REFERENCES_DEBOUNCE_MS);
  const draft = dirty ? settled : null;
  return useQuery<ReferenceResult>({
    queryKey: [...REFERENCES_KEY, name ?? '', version, draft ? { nodes: draft.nodes, edges: draft.edges } : 'saved'],
    queryFn: () => fetchReferences(name as string, draft ?? undefined),
    enabled: !!name && graph !== null,
    placeholderData: keepPreviousData,
    staleTime: 0,
  });
}

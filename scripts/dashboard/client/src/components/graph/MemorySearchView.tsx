import { useEffect, useId, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Search, X, FileText, Shield, ChevronRight, Loader2, RotateCcw } from 'lucide-react';
import { useGraphSearch } from '../../hooks/useGraph';
import { useGlobalGuardrails } from '../../hooks/useSettings';
import { fetchMemoryFiles } from '../../lib/api';
import { Icon } from '../ui/Icon';
import { IconButton } from '../ui/IconButton';
import { Button } from '../ui/Button';
import type { GraphSearchEntity } from '../../lib/types/graph';
import { describeError } from './graph-view-state';
import { GLOBAL_GUARDRAILS_TAB, fileGroupOf, shortName } from './memory-files';

interface MemorySearchViewProps {
  /** Open an entity in the Graph view. */
  onOpenEntity: (entityId: string) => void;
  /** Open a file (or the guardrails tab key) in the Files view. */
  onOpenFile: (tabKey: string) => void;
}

const DEBOUNCE_MS = 250;

/**
 * The relevance cutoff for an entity's `score` (LIBB-14). The server's score is
 * the Reciprocal Rank Fusion of a meaning (vector) arm and a text (BM25) arm,
 * `sum of 1/(60 + rank)` (scripts/core/rrf.js, RRF_K = 60). The meaning arm
 * always returns the nearest entities, so one arm alone tops out at 1/61; a
 * score ABOVE that means both arms ranked the entity. Observed on the
 * test/graph-search-score corpus: both-arm hits 0.0300-0.0325, meaning-only
 * hits (including every result for "zzqx") 0.0145-0.0164 -- a clean gap.
 * Pinned to rrf.js by a drift test in MemorySearchView.test.tsx.
 */
export const RELEVANCE_CUTOFF = 1 / 61;

const ROW = 'active:opacity-70 w-full flex items-center gap-3 px-3 min-h-11 py-1.5 text-left hover:bg-surface-2 transition-colors';

/**
 * Memory > Search. Nothing new on the server: entities come from the same hybrid
 * graph search the graph toolbar uses (`GET /api/memory/graph/search`), files from
 * the list the Files view already loads, matched by name or text in the browser.
 */
export default function MemorySearchView({ onOpenEntity, onOpenFile }: MemorySearchViewProps) {
  const [input, setInput] = useState('');
  const [query, setQuery] = useState('');

  useEffect(() => {
    const t = setTimeout(() => setQuery(input.trim()), DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [input]);

  const entitySearch = useGraphSearch(query);
  const { data: entityResults, isFetching } = entitySearch;
  const { data: files } = useQuery({ queryKey: ['memory'], queryFn: fetchMemoryFiles });
  const { data: guardrails } = useGlobalGuardrails();

  const fileHits = useMemo(() => {
    if (query.length < 2) return [];
    const q = query.toLowerCase();
    const hits: { key: string; name: string; where: string; guardrails?: boolean }[] = [];
    for (const f of files ?? []) {
      if (f.name.toLowerCase().includes(q) || f.content.toLowerCase().includes(q)) {
        hits.push({ key: f.name, name: shortName(f.name), where: fileGroupOf(f.name) });
      }
    }
    if (guardrails?.content.toLowerCase().includes(q) || 'global guardrails'.includes(q)) {
      hits.push({ key: GLOBAL_GUARDRAILS_TAB, name: 'Global Guardrails', where: 'Every Ralph run', guardrails: true });
    }
    return hits;
  }, [query, files, guardrails]);

  const entities: GraphSearchEntity[] = query.length > 1 ? (entityResults?.entities ?? []) : [];
  const searching = isFetching && query.length > 1;
  const matchesId = useId();
  const relatedId = useId();
  // The graph search is semantic: it ALWAYS returns the nearest entities, so
  // "zzqx" came back as seven "matches" (LIBB-14). A match is an entity both
  // search arms ranked (score above RELEVANCE_CUTOFF) or whose name or
  // description contains the query; the rest are only near it in meaning.
  const needle = query.toLowerCase();
  const isMatch = (e: GraphSearchEntity) => (e.score != null && e.score > RELEVANCE_CUTOFF)
    || `${e.entity_name} ${e.description ?? ''}`.toLowerCase().includes(needle);
  const matches = entities.filter(isMatch);
  const related = entities.filter(e => !matches.includes(e));

  const entityList = (list: GraphSearchEntity[]) => (
    <ul className="rounded-lg border border-line bg-surface divide-y divide-line overflow-hidden">
      {list.map(e => (
        <li key={e.entity_id}>
          <button type="button" className={ROW} onClick={() => onOpenEntity(e.entity_id)}>
            <span className="grid place-items-center w-6 h-6 rounded-md bg-surface-2 text-cap font-mono uppercase text-fg-2 flex-shrink-0" aria-hidden="true">
              {(e.entity_type || '?')[0]}
            </span>
            <span className="flex-1 min-w-0">
              <span className="block text-body font-medium text-fg truncate">{e.entity_name}</span>
              <span className="block text-cap text-fg-muted">{e.entity_type}</span>
            </span>
            <Icon icon={ChevronRight} size="sm" className="text-fg-muted" />
          </button>
        </li>
      ))}
    </ul>
  );

  return (
    <div className="space-y-5">
      <div className="relative">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-fg-muted" aria-hidden="true" />
        <input
          type="search"
          aria-label="Search memory"
          placeholder="Search entities and memory files"
          value={input}
          onChange={e => setInput(e.target.value)}
          className="w-full h-9 coarse:min-h-11 rounded-lg border border-line bg-surface pl-9 pr-10 text-body coarse:text-lead text-fg placeholder-fg-muted focus:outline-none focus:border-line-strong [&::-webkit-search-cancel-button]:hidden"
        />
        {input && (
          <span className="absolute right-1 top-1/2 -translate-y-1/2">
            <IconButton icon={X} label="Clear search" size="sm" onClick={() => { setInput(''); setQuery(''); }} />
          </span>
        )}
      </div>

      {query.length < 2 ? (
        <p className="text-body text-fg-muted">
          Searches the knowledge-graph entities and the text of every memory file, including the Global Guardrails.
        </p>
      ) : (
        <>
          <section className="space-y-2" aria-busy={searching} aria-labelledby={matchesId}>
            <h2 id={matchesId} className="text-note font-semibold text-fg flex items-center gap-2">
              Entities
              <span className="text-cap font-normal font-mono tabular-nums text-fg-muted">{matches.length}</span>
              {searching && <Loader2 className="w-3.5 h-3.5 animate-spin text-fg-muted" aria-label="Searching" />}
            </h2>
            {entitySearch.isError ? (
              <div role="alert" className="flex items-start gap-2">
                <p className="flex-1 min-w-0 text-body text-err break-words">Entity search failed: {describeError(entitySearch.error)}</p>
                <Button variant="secondary" size="sm" icon={RotateCcw} onClick={() => { void entitySearch.refetch(); }}>Retry</Button>
              </div>
            ) : matches.length > 0 ? (
              entityList(matches)
            ) : !searching && (
              <p className="text-body text-fg-muted">No entity matches "{query}".</p>
            )}
          </section>

          {!entitySearch.isError && related.length > 0 && (
            <section className="space-y-2" aria-labelledby={relatedId}>
              <h2 id={relatedId} className="text-note font-semibold text-fg flex items-center gap-2">
                Related by meaning
                <span className="text-cap font-normal font-mono tabular-nums text-fg-muted">{related.length}</span>
              </h2>
              <p className="text-cap text-fg-muted">The nearest entities by meaning. They may not be about your search.</p>
              {entityList(related)}
            </section>
          )}

          <section className="space-y-2">
            <h2 className="text-note font-semibold text-fg flex items-center gap-2">
              Memory files
              <span className="text-cap font-normal font-mono tabular-nums text-fg-muted">{fileHits.length}</span>
            </h2>
            {fileHits.length > 0 ? (
              <ul className="rounded-lg border border-line bg-surface divide-y divide-line overflow-hidden">
                {fileHits.map(f => (
                  <li key={f.key}>
                    <button type="button" className={ROW} onClick={() => onOpenFile(f.key)}>
                      <Icon icon={f.guardrails ? Shield : FileText} size="sm" className="text-fg-muted" />
                      <span className={`flex-1 min-w-0 truncate text-body text-fg ${f.guardrails ? '' : 'font-mono'}`}>{f.name}</span>
                      <span className="text-cap text-fg-muted flex-shrink-0">{f.where}</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-body text-fg-muted">No memory file contains that text.</p>
            )}
          </section>
        </>
      )}
    </div>
  );
}

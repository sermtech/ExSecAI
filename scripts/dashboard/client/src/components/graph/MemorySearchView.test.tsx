// @vitest-environment jsdom
/**
 * Memory > Search: one field over the knowledge-graph entities (the same hybrid
 * search the graph toolbar uses) and the text of every memory file, with each hit
 * opening where it lives -- an entity in the Graph view, a file in the Files view.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const searchState = vi.hoisted(() => ({ fail: false, refetch: () => {} }));
// Scores are the server's RRF fused scores (MemoryIndex#graphSearch): one arm
// alone gives at most 1/61 = 0.01639; observed on the test/graph-search-score
// corpus, both-arm hits score 0.0300-0.0325 and meaning-only ones 0.0145-0.0164.
vi.mock('../../hooks/useGraph', () => ({
  useGraphSearch: (q: string) => searchState.fail ? ({ data: undefined, isFetching: false, isError: true, error: new Error('graph search exploded'), refetch: searchState.refetch }) : ({
    data: q.length < 2 ? undefined : q === 'zzqx' ? { entities: [
      { entity_id: 'e2', entity_name: 'ORG', entity_type: 'organization', degree: 9, score: 1 / 61 },
      { entity_id: 'e3', entity_name: 'Explorer Club', entity_type: 'organization', degree: 4, score: 0.0149 },
    ] } : { entities: [
      { entity_id: 'e1', entity_name: 'Weekend-Lesson-Prep', entity_type: 'topic', degree: 3, score: 0.0325 },
      { entity_id: 'e2', entity_name: 'ORG', entity_type: 'organization', degree: 9, score: 0.0158 },
      { entity_id: 'e3', entity_name: 'Explorer Club', entity_type: 'organization', degree: 4, score: 0.0303 },
      { entity_id: 'e4', entity_name: 'Elders Board', entity_type: 'organization', degree: 2, score: null },
    ] },
    isFetching: false,
    isError: false,
    error: null,
    refetch: () => {},
  }),
}));
vi.mock('../../lib/api', () => ({
  fetchMemoryFiles: () => Promise.resolve([
    { name: 'core.md', content: 'I preach on Weekend mornings.' },
    { name: 'SOUL.md', content: 'Be kind.' },
    { name: 'daily/2026-10-26.md', content: 'weekend lesson prep done' },
  ]),
}));
vi.mock('../../hooks/useSettings', () => ({
  useGlobalGuardrails: () => ({ data: { content: 'Never send mail on the Weekend.' } }),
}));

import MemorySearchView, { RELEVANCE_CUTOFF } from './MemorySearchView';

// The server's real fusion function, loaded through Vite: scripts/core/rrf.js is
// untyped server JS, so it is typed here at the one point of use.
type RrfFuse = <T>(lists: T[][], keyFn: (r: T) => string, maxResults: number) => Array<{ record: T; score: number }>;
const rrfFuse = Object.values(import.meta.glob('../../../../../core/rrf.js', {
  eager: true, import: 'rrfFuse',
}))[0] as RrfFuse;

beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true }); });
afterEach(() => { cleanup(); localStorage.clear(); vi.useRealTimers(); searchState.fail = false; });

function mount() {
  const onOpenEntity = vi.fn();
  const onOpenFile = vi.fn();
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <MemorySearchView onOpenEntity={onOpenEntity} onOpenFile={onOpenFile} />
    </QueryClientProvider>,
  );
  return { onOpenEntity, onOpenFile };
}

async function search(q: string) {
  fireEvent.change(screen.getByRole('searchbox', { name: 'Search memory' }), { target: { value: q } });
  await act(async () => { vi.advanceTimersByTime(400); });
}

describe('MemorySearchView', () => {
  it('says what it searches before anything is typed', () => {
    mount();
    expect(screen.getByText(/knowledge-graph entities and the text of every memory file/i)).toBeTruthy();
  });

  it('lists matching entities and opens one in the graph', async () => {
    const { onOpenEntity } = mount();
    await search('Weekend');
    expect(screen.getByRole('heading', { name: /Entities/ })).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: /ORG/ }));
    expect(onOpenEntity).toHaveBeenCalledWith('e2');
  });

  it('lists memory files whose name or text matches, case-insensitively, guardrails included', async () => {
    const { onOpenFile } = mount();
    await search('weekend');
    expect(await screen.findByRole('button', { name: /core\.md/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /2026-10-26\.md/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /SOUL\.md/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Global Guardrails/ }));
    expect(onOpenFile).toHaveBeenCalledWith('__global_guardrails__');
  });
});

describe('MemorySearchView -- honest entity results (LIBB-14)', () => {
  it('separates entities that contain the text from ones only near it in meaning', async () => {
    mount();
    await search('Weekend');
    expect(screen.getByRole('heading', { name: /^Entities/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Weekend-Lesson-Prep/ })).toBeTruthy();
    expect(screen.getByRole('heading', { name: /Related by meaning/ })).toBeTruthy();
  });

  it('never presents nearest neighbours as matches for nonsense', async () => {
    mount();
    await search('zzqx');
    expect(screen.getByText(/No entity matches "zzqx"/)).toBeTruthy();
    expect(screen.getByRole('heading', { name: /Related by meaning/ })).toBeTruthy();
  });

  it('lists an entity both search arms ranked as a match even when its name lacks the text', async () => {
    mount();
    await search('Weekend');
    const matches = screen.getByRole('region', { name: /^Entities/ });
    const related = screen.getByRole('region', { name: /Related by meaning/ });
    expect(matches.textContent).toContain('Weekend-Lesson-Prep');
    expect(matches.textContent).toContain('Explorer Club');
    expect(related.textContent).toContain('ORG');
    expect(related.textContent).toContain('Elders Board');
    expect(matches.textContent).not.toContain('ORG');
  });

  it('cuts off at the most one search arm can score alone (drift: scripts/core/rrf.js)', () => {
    expect(rrfFuse, 'scripts/core/rrf.js must be found').toBeTypeOf('function');
    const [single] = rrfFuse([[{ id: 'a' }]], (r) => r.id, 1);
    expect(RELEVANCE_CUTOFF).toBe(single.score);
  });

  it('shows a failed entity search as an error with Retry', async () => {
    searchState.fail = true;
    const refetch = vi.fn();
    searchState.refetch = refetch;
    mount();
    await search('Weekend');
    expect(screen.getByRole('alert').textContent).toMatch(/graph search exploded/);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(refetch).toHaveBeenCalled();
    expect(screen.queryByText(/No entities match/)).toBeNull();
  });
});

// @vitest-environment jsdom
/**
 * The entity panel (a side column on desktop, a bottom sheet on a phone) carries
 * the node menu's actions too -- including Copy name, which it lacked (C-318) --
 * so nothing on the graph needs a right-click or a long press to be reachable.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';

const mobile = vi.hoisted(() => ({ on: false }));
vi.mock('../../hooks/useIsMobile', () => ({ useIsMobile: () => mobile.on, useIsCompact: () => mobile.on }));

const entity = {
  entity_id: 'n1', entity_name: 'ORG', entity_type: 'organization', description: 'A church',
  mention_count: 7, sources: ['core.md'], neighbors: [], edges: [],
};
const idle = { mutate: vi.fn(), reset: vi.fn(), isPending: false, isError: false, error: null };
// What the entity and impact queries answer; a test overrides it to fail.
const q = vi.hoisted(() => ({
  entity: null as null | Record<string, unknown>,
  impact: null as null | Record<string, unknown>,
}));
vi.mock('../../hooks/useGraph', () => ({
  useGraphEntity: (id: string | null) => q.entity ?? ({ data: id ? entity : undefined, isLoading: false, isError: false, error: null, refetch: vi.fn() }),
  useGraphSearch: () => ({ data: undefined }),
  useUpdateGraphEntity: () => idle,
  useDeleteGraphEntity: () => idle,
  useSupersedeGraphEntity: () => idle,
  useCreateGraphRelationship: () => idle,
  useDeleteGraphRelationship: () => idle,
  useEntityImpact: () => q.impact ?? ({ data: undefined, isFetching: false, isError: false, error: null, refetch: vi.fn() }),
}));

import GraphSidebar from './GraphSidebar';
import { ApiError } from '../../lib/api/base';

afterEach(() => { cleanup(); mobile.on = false; q.entity = null; q.impact = null; entity.description = 'A church'; });

function setup() {
  const props = {
    selectedNodeId: 'n1',
    onClose: vi.fn(),
    onNodeClick: vi.fn(),
    pathFrom: null,
    onSetPathFrom: vi.fn(),
    onClearPath: vi.fn(),
    onFocusNode: vi.fn(),
    onFindSimilar: vi.fn(),
    onDocFilter: vi.fn(),
  };
  render(<GraphSidebar {...props} />);
  return props;
}

describe('GraphSidebar node actions', () => {
  it('copies the entity name', () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    setup();
    fireEvent.click(screen.getByRole('button', { name: 'Copy name' }));
    expect(writeText).toHaveBeenCalledWith('ORG');
  });

  it('keeps Focus here, Find similar and the path start', () => {
    const p = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Focus here' }));
    expect(p.onFocusNode).toHaveBeenCalledWith('n1');
    fireEvent.click(screen.getByRole('button', { name: 'Find similar' }));
    expect(p.onFindSimilar).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Set as path start' }));
    expect(p.onSetPathFrom).toHaveBeenCalledWith({ id: 'n1', name: 'ORG' });
  });

  it('on a phone it is a modal sheet that says how to reach the node menu', () => {
    mobile.on = true;
    setup();
    const dialog = screen.getByRole('dialog', { name: 'Entity details' });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(screen.getByText(/touch and hold a node/i)).toBeTruthy();
  });
});

describe('GraphSidebar tells a failure from an absence (LIBB-04)', () => {
  it('a server error is an error with Retry, never "Entity not found"', () => {
    const refetch = vi.fn();
    q.entity = { data: undefined, isLoading: false, isError: true, error: new ApiError(500, '{"error":"graph store offline"}'), refetch };
    setup();
    expect(screen.queryByText('Entity not found')).toBeNull();
    expect(screen.getByRole('alert').textContent).toMatch(/graph store offline/);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(refetch).toHaveBeenCalled();
  });

  it('a 404 still reads "Entity not found"', () => {
    q.entity = { data: undefined, isLoading: false, isError: true, error: new ApiError(404, '{"error":"Entity not found"}'), refetch: vi.fn() };
    setup();
    expect(screen.getByText('Entity not found')).toBeTruthy();
  });

  it('a failed impact analysis says so instead of dropping the Analyze button silently', () => {
    const refetch = vi.fn();
    q.impact = { data: undefined, isFetching: false, isError: true, error: new ApiError(500, '{"error":"impact failed"}'), refetch };
    setup();
    fireEvent.click(screen.getByRole('button', { name: 'Analyze' }));
    expect(screen.getByText(/Could not analyse impact/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(refetch).toHaveBeenCalled();
  });
});

describe('GraphSidebar provenance (LIBB-29)', () => {
  it('shows <SEP>-joined provenance as separate lines without the marker', () => {
    entity.description = 'Name extracted from a.md <SEP> Name extracted from CONTACTS/b.csv';
    setup();
    expect(screen.queryByText(/<SEP>/)).toBeNull();
    expect(screen.getByText('Name extracted from a.md')).toBeTruthy();
    expect(screen.getByText('Name extracted from CONTACTS/b.csv')).toBeTruthy();
  });
});

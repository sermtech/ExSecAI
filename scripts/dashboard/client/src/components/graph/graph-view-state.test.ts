import { describe, it, expect } from 'vitest';
import { ApiError } from '../../lib/api/base';
import { cameraStep, describeError, entityTypeOf, graphEmptyReason, isNotFound, splitProvenance } from './graph-view-state';

const cam = { x: 0.5, y: 0.5, ratio: 1 };
const base = { selectedNodeId: 'n1', lastTarget: null, layoutReady: true, node: { x: 0.2, y: 0.8 }, camera: cam };

describe('cameraStep (LIBB-03: an entity opened from Search left the canvas blank)', () => {
  it('waits for the layout before moving to a selected node', () => {
    expect(cameraStep({ ...base, layoutReady: false })).toEqual({ kind: 'none' });
    expect(cameraStep(base)).toEqual({ kind: 'goto' });
  });

  it('does not move twice to the same node', () => {
    expect(cameraStep({ ...base, lastTarget: 'n1' })).toEqual({ kind: 'none' });
  });

  it('never aims at a node that is not drawn or has no finite position', () => {
    expect(cameraStep({ ...base, node: undefined })).toEqual({ kind: 'none' });
    expect(cameraStep({ ...base, node: { x: NaN, y: 0 } })).toEqual({ kind: 'none' });
  });

  it('resets a camera that is no longer finite, whatever else is going on', () => {
    expect(cameraStep({ ...base, camera: { x: NaN, y: 0.5, ratio: 1 } })).toEqual({ kind: 'reset' });
    expect(cameraStep({ ...base, layoutReady: false, camera: { x: 0, y: 0, ratio: Infinity } })).toEqual({ kind: 'reset' });
  });

  it('does nothing with no selection', () => {
    expect(cameraStep({ ...base, selectedNodeId: null })).toEqual({ kind: 'none' });
  });
});

describe('graphEmptyReason (LIBB-15)', () => {
  it('blames the filters when nodes were loaded but none are shown', () => {
    expect(graphEmptyReason({ loaded: 7, shown: 0, minMentionCount: 2, total: 7 })).toBe('filters');
  });
  it('blames Min mentions when the server returned nothing above the threshold', () => {
    expect(graphEmptyReason({ loaded: 0, shown: 0, minMentionCount: 10, total: 7 })).toBe('min-mentions');
  });
  it('offers enrichment only when the graph really is empty', () => {
    expect(graphEmptyReason({ loaded: 0, shown: 0, minMentionCount: 0, total: 0 })).toBe('no-data');
    expect(graphEmptyReason({ loaded: 0, shown: 0, minMentionCount: 3, total: 0 })).toBe('no-data');
  });
  it('is none when something is drawn', () => {
    expect(graphEmptyReason({ loaded: 3, shown: 3, minMentionCount: 2, total: 9 })).toBe('none');
  });
});

describe('error wording (LIBB-04)', () => {
  it('tells a 404 from a server failure', () => {
    expect(isNotFound(new ApiError(404, '{"error":"Entity not found"}'))).toBe(true);
    expect(isNotFound(new ApiError(500, '{"error":"boom"}'))).toBe(false);
    expect(isNotFound(new Error('network'))).toBe(false);
  });
  it('prefers the server error field, then the status', () => {
    expect(describeError(new ApiError(500, '{"error":"analysis failed"}'))).toBe('analysis failed (HTTP 500)');
    expect(describeError(new ApiError(502, '<html>bad gateway</html>'))).toBe('The server answered HTTP 502.');
    expect(describeError(new Error('Failed to fetch'))).toBe('Failed to fetch');
  });
});

describe('entityTypeOf and splitProvenance', () => {
  it('maps a missing type to unknown (LIBB-16) and lowercases', () => {
    expect(entityTypeOf({ entity_type: '' })).toBe('unknown');
    expect(entityTypeOf({})).toBe('unknown');
    expect(entityTypeOf({ entity_type: 'Person' })).toBe('person');
  });
  it('splits <SEP>-joined provenance into lines (LIBB-29)', () => {
    expect(splitProvenance('Name from a.md <SEP> Name from b.csv<SEP>  ')).toEqual(['Name from a.md', 'Name from b.csv']);
    expect(splitProvenance('plain text')).toEqual(['plain text']);
  });
});

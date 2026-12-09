import { fetchJSON, idUrl, JSON_HEADERS } from './base';

/**
 * PINNED node outputs, used by PREVIEWS only (Slice F2). A pinned node is not run
 * in a preview; its successors read the pinned value. Stored beside the previews
 * on the server, never in `graph.json` and never seen by a live run -- so pinning
 * is not a graph edit and does not ride the page's Save.
 */
export interface NodePin {
  /** Any JSON value; it is the node's output in every preview until unpinned. */
  value: unknown;
  /** The recorded run it was copied from, or null when typed by hand. */
  source: { runId: string } | null;
  pinnedAt: string;
}

export type PinInput = { value: unknown } | { runId: string };

const pinsUrl = (name: string, suffix = '') => idUrl('automations', name, `/pins${suffix}`);

/** `{pins: {<nodeId>: NodePin}}`; empty when nothing is pinned. */
export const fetchAutomationPins = (name: string) =>
  fetchJSON<{ pins: Record<string, NodePin> }>(pinsUrl(name));

/**
 * Pin a node: either a value typed by hand (`{value}`) or a recorded run's
 * output (`{runId}`). 422 an unknown node, a branch/loop/subgraph (their output
 * is a port choice or a stream), a node that did not finish ok in that run, or an
 * output that was cut when it was recorded; 400 a malformed request.
 */
export const putAutomationPin = (name: string, nodeId: string, input: PinInput) =>
  fetchJSON<NodePin>(pinsUrl(name, `/${encodeURIComponent(nodeId)}`), {
    method: 'PUT',
    headers: JSON_HEADERS,
    body: JSON.stringify(input),
  });

/** Unpin. 404 when the node is not pinned. */
export const deleteAutomationPin = (name: string, nodeId: string) =>
  fetchJSON<{ removed: string }>(pinsUrl(name, `/${encodeURIComponent(nodeId)}`), { method: 'DELETE' });

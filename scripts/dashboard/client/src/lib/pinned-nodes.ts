/**
 * Which nodes have a PINNED output (previews read the pin instead of running the
 * node). Provided by `FlowCanvas` from the pins query so a card can say so.
 *
 * Like the run overlay and the stale set, this reaches the cards through context
 * and never through `graphToFlow`: pinning a node must not move one. Not a graph
 * edit either -- pins are stored beside the previews and never ride the Save.
 */
import { createContext, useContext } from 'react';

export const NO_PINS: ReadonlySet<string> = new Set<string>();

export const PinnedContext = createContext<ReadonlySet<string>>(NO_PINS);

/** Is this node pinned right now? */
export const useNodePinned = (nodeId: string): boolean => useContext(PinnedContext).has(nodeId);

import { createContext } from 'react';

import type { AutomationRun, FlowGraph } from '../../lib/types';

/**
 * What a template box needs to ask "what does this resolve to?": which node the
 * text belongs to, the run whose recorded data answers it, and the page's
 * EFFECTIVE graph (the unsaved draft when there is one -- a reference to a node
 * that exists only in the draft must resolve, and one to a node the draft
 * removed must not).
 *
 * The default is null: a form rendered outside a node's settings (or for a
 * workflow, which has no resolve route) shows no preview line.
 */
export interface ResolveScope {
  automation: string;
  nodeId: string;
  run: AutomationRun | null;
  graph: FlowGraph;
}

export const ResolveScopeContext = createContext<ResolveScope | null>(null);

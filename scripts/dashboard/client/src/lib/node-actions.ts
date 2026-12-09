/**
 * What a card's hover toolbar and its "+" can DO, provided by `FlowCanvas`.
 *
 * A context rather than fields on the node `data`: the callbacks belong to the page
 * (it owns the single draft) and change identity on every render, and putting them
 * in `data` would re-lay-out the canvas each time. The canvas hands cards a STABLE
 * object whose functions call the latest props, so a page render re-renders no card.
 */

import { createContext, useContext } from 'react';

import type { RemovableEdge, WireFrom } from './graph-edit';

export interface NodeActions {
  /** Edits are allowed: Duplicate, Delete and "+" exist only when true. */
  editable: boolean;
  /** Absent for a document that cannot be previewed (a workflow): no "Run up to here". */
  canRun: boolean;
  onRun: (nodeId: string) => void;
  onOpen: (nodeId: string) => void;
  onDuplicate: (nodeId: string) => void;
  onDelete: (nodeId: string) => void;
  /** Open the Add-node palette pre-wired from one output port, anchored at a screen point. */
  onAddFrom: (from: WireFrom, screen: { x: number; y: number }) => void;
  /** An edge's hover "+": open the Add-node palette to insert a node ON that edge. */
  onInsertOnEdge: (edge: RemovableEdge, screen: { x: number; y: number }) => void;
  /** An edge's hover trash: delete it by React Flow edge id, the same path as the Delete key. */
  onDeleteEdge: (edgeId: string) => void;
}

export const IDLE_ACTIONS: NodeActions = {
  editable: false,
  canRun: false,
  onRun: () => {},
  onOpen: () => {},
  onDuplicate: () => {},
  onDelete: () => {},
  onAddFrom: () => {},
  onInsertOnEdge: () => {},
  onDeleteEdge: () => {},
};

export const NodeActionsContext = createContext<NodeActions>(IDLE_ACTIONS);

export const useNodeActions = (): NodeActions => useContext(NodeActionsContext);

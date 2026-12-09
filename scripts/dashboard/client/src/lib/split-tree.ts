/**
 * A pure split tree: how a set of tabs is ARRANGED into resizable groups.
 *
 * One module, two consumers -- the IDE's editor groups and its terminal groups.
 * It deliberately stores tab IDENTIFIERS, not tab objects: the terminal
 * reducer's flat `tabs` array and the editor's path-keyed buffer store stay the
 * single source of truth for what a tab IS, and this tree only decides where it
 * sits. That is what lets the same file be open in two groups without two
 * divergent copies of its unsaved content.
 *
 * Invariants held by every operation, because a tree that breaks one produces a
 * page with nothing on it:
 * - there is always at least one leaf;
 * - a branch always has at least two children (a single child is collapsed into
 *   its parent);
 * - `focusedLeafId` always names a leaf that exists;
 * - a leaf's `activeTabId` is either null or one of its own tabs.
 */

export type SplitOrientation = 'row' | 'column';

export interface SplitLeaf<Id> {
  kind: 'leaf';
  id: string;
  tabIds: Id[];
  activeTabId: Id | null;
}

export interface SplitBranch<Id> {
  kind: 'split';
  id: string;
  orientation: SplitOrientation;
  children: SplitNode<Id>[];
}

export type SplitNode<Id> = SplitLeaf<Id> | SplitBranch<Id>;

export interface SplitState<Id> {
  root: SplitNode<Id>;
  focusedLeafId: string;
  /** Monotonic: a reused leaf id would resurrect another leaf's saved size. */
  nextLeafId: number;
}

// --- Reading ---

export function leaves<Id>(node: SplitNode<Id>): SplitLeaf<Id>[] {
  if (node.kind === 'leaf') return [node];
  return node.children.flatMap(leaves);
}

export function findLeaf<Id>(state: SplitState<Id>, leafId: string): SplitLeaf<Id> | null {
  return leaves(state.root).find(l => l.id === leafId) ?? null;
}

export function leafWithTab<Id>(state: SplitState<Id>, tabId: Id): SplitLeaf<Id> | null {
  return leaves(state.root).find(l => l.tabIds.includes(tabId)) ?? null;
}

export function allTabIds<Id>(state: SplitState<Id>): Id[] {
  const seen: Id[] = [];
  for (const leaf of leaves(state.root)) {
    for (const id of leaf.tabIds) if (!seen.includes(id)) seen.push(id);
  }
  return seen;
}

export function countLeaves<Id>(state: SplitState<Id>): number {
  return leaves(state.root).length;
}

// --- Building ---

export function freshSplitState<Id>(tabIds: Id[]): SplitState<Id> {
  return {
    root: { kind: 'leaf', id: 'L1', tabIds: [...tabIds], activeTabId: tabIds[0] ?? null },
    focusedLeafId: 'L1',
    nextLeafId: 2,
  };
}

/**
 * Put a new leaf beside `leafId` and focus it. Splitting the same way twice
 * widens the existing branch instead of nesting a new one, so a row of three
 * groups stays a row of three -- the shape VSCode produces and the one that
 * stays predictable to resize.
 */
export function splitLeaf<Id>(
  state: SplitState<Id>,
  leafId: string,
  orientation: SplitOrientation,
  tabIds: Id[],
): SplitState<Id> {
  if (!findLeaf(state, leafId)) return state;
  const newLeaf: SplitLeaf<Id> = {
    kind: 'leaf',
    id: `L${state.nextLeafId}`,
    tabIds: [...tabIds],
    activeTabId: tabIds[0] ?? null,
  };

  const insert = (node: SplitNode<Id>): SplitNode<Id> => {
    if (node.kind === 'leaf') {
      if (node.id !== leafId) return node;
      return {
        kind: 'split',
        id: `S${state.nextLeafId}`,
        orientation,
        children: [node, newLeaf],
      };
    }
    const at = node.children.findIndex(c => c.kind === 'leaf' && c.id === leafId);
    if (at !== -1 && node.orientation === orientation) {
      // Same direction as this branch: widen it rather than nest.
      const children = [...node.children];
      children.splice(at + 1, 0, newLeaf);
      return { ...node, children };
    }
    return { ...node, children: node.children.map(insert) };
  };

  return {
    root: insert(state.root),
    focusedLeafId: newLeaf.id,
    nextLeafId: state.nextLeafId + 1,
  };
}

/**
 * Rebuild the whole tree as a grid: `grid` is rows of cells, a cell is the tabs
 * of ONE leaf (first = active). A one-cell row is a bare leaf, a row of cells is
 * a 'row' split, and several rows are a 'column' split of them; a single row is
 * the root itself. Every leaf and split gets a NEW id from the monotonic
 * counter (a reused id would resurrect an old node's saved pane size), and the
 * first leaf is focused. Tabs are not deduplicated here: the caller owns that.
 */
export function arrangeInGrid<Id>(state: SplitState<Id>, grid: Id[][][]): SplitState<Id> {
  if (grid.length === 0) throw new Error('arrangeInGrid: a grid needs at least one row');
  let next = state.nextLeafId;
  const leafOf = (cell: Id[]): SplitLeaf<Id> => {
    if (cell.length === 0) throw new Error('arrangeInGrid: a cell needs at least one tab');
    return { kind: 'leaf', id: `L${next++}`, tabIds: [...cell], activeTabId: cell[0] };
  };
  const rowNodes = grid.map((cells): SplitNode<Id> => {
    if (cells.length === 0) throw new Error('arrangeInGrid: a row needs at least one cell');
    const children = cells.map(leafOf);
    return children.length === 1
      ? children[0]
      : { kind: 'split', id: `S${next++}`, orientation: 'row', children };
  });
  const root: SplitNode<Id> = rowNodes.length === 1
    ? rowNodes[0]
    : { kind: 'split', id: `S${next++}`, orientation: 'column', children: rowNodes };
  return { root, focusedLeafId: leaves(root)[0].id, nextLeafId: next };
}

export function addTab<Id>(state: SplitState<Id>, leafId: string, tabId: Id): SplitState<Id> {
  const leaf = findLeaf(state, leafId);
  if (!leaf) return state;
  const tabIds = leaf.tabIds.includes(tabId) ? leaf.tabIds : [...leaf.tabIds, tabId];
  return {
    ...state,
    root: replaceLeaf(state.root, leafId, { ...leaf, tabIds, activeTabId: tabId }),
    focusedLeafId: leafId,
  };
}

export function setActive<Id>(state: SplitState<Id>, leafId: string, tabId: Id): SplitState<Id> {
  const leaf = findLeaf(state, leafId);
  if (!leaf || !leaf.tabIds.includes(tabId)) return state;
  return {
    ...state,
    root: replaceLeaf(state.root, leafId, { ...leaf, activeTabId: tabId }),
    focusedLeafId: leafId,
  };
}

export function focusLeaf<Id>(state: SplitState<Id>, leafId: string): SplitState<Id> {
  if (!findLeaf(state, leafId) || state.focusedLeafId === leafId) return state;
  return { ...state, focusedLeafId: leafId };
}

/** Remove a tab from ONE leaf. Closing a file everywhere is removeTabEverywhere. */
export function removeTab<Id>(state: SplitState<Id>, leafId: string, tabId: Id): SplitState<Id> {
  const leaf = findLeaf(state, leafId);
  if (!leaf || !leaf.tabIds.includes(tabId)) return state;
  const at = leaf.tabIds.indexOf(tabId);
  const tabIds = leaf.tabIds.filter(id => id !== tabId);
  // Neighbour rule: whichever tab takes the closed one's index, else the new
  // last one, else nothing.
  const activeTabId = leaf.activeTabId === tabId
    ? (tabIds[Math.min(at, tabIds.length - 1)] ?? null)
    : leaf.activeTabId;
  return normalize({
    ...state,
    root: replaceLeaf(state.root, leafId, { ...leaf, tabIds, activeTabId }),
  });
}

export function removeTabEverywhere<Id>(state: SplitState<Id>, tabId: Id): SplitState<Id> {
  let next = state;
  for (const leaf of leaves(state.root)) {
    if (leaf.tabIds.includes(tabId)) next = removeTab(next, leaf.id, tabId);
  }
  return next;
}

export function moveTab<Id>(
  state: SplitState<Id>,
  tabId: Id,
  fromLeafId: string,
  toLeafId: string,
): SplitState<Id> {
  if (fromLeafId === toLeafId) return state;
  const from = findLeaf(state, fromLeafId);
  const to = findLeaf(state, toLeafId);
  if (!from || !to || !from.tabIds.includes(tabId)) return state;
  // Add first: removing can prune the source leaf, and the target must already
  // hold the tab by then or it would be lost with the leaf.
  return removeTab(addTab(state, toLeafId, tabId), fromLeafId, tabId);
}

/**
 * Reconcile against the tabs that actually exist -- terminals the server has
 * reaped, files that were closed elsewhere. Unknown ids are dropped, ids the
 * tree has never seen are adopted by the focused leaf.
 */
export function syncTabs<Id>(state: SplitState<Id>, validIds: Id[]): SplitState<Id> {
  const known = allTabIds(state);
  const dead = known.filter(id => !validIds.includes(id));
  const fresh = validIds.filter(id => !known.includes(id));
  if (dead.length === 0 && fresh.length === 0) return state;

  let next = state;
  for (const id of dead) next = removeTabEverywhere(next, id);
  for (const id of fresh) next = addTab(next, next.focusedLeafId, id);
  return next;
}

// --- Internals ---

function replaceLeaf<Id>(node: SplitNode<Id>, leafId: string, replacement: SplitLeaf<Id>): SplitNode<Id> {
  if (node.kind === 'leaf') return node.id === leafId ? replacement : node;
  return { ...node, children: node.children.map(c => replaceLeaf(c, leafId, replacement)) };
}

/** Drop empty leaves, collapse one-child branches, and repair focus. */
function normalize<Id>(state: SplitState<Id>): SplitState<Id> {
  const prune = (node: SplitNode<Id>): SplitNode<Id> | null => {
    if (node.kind === 'leaf') return node.tabIds.length === 0 ? null : node;
    const children = node.children.map(prune).filter((c): c is SplitNode<Id> => c !== null);
    if (children.length === 0) return null;
    if (children.length === 1) return children[0];
    return { ...node, children };
  };

  // An empty tree keeps ONE empty leaf: a page with no group at all has nothing
  // to render and nowhere to put the next tab.
  const pruned = prune(state.root);
  const root: SplitNode<Id> = pruned
    ?? { kind: 'leaf', id: `L${state.nextLeafId}`, tabIds: [], activeTabId: null };
  const nextLeafId = pruned ? state.nextLeafId : state.nextLeafId + 1;

  const focusedLeafId = leaves(root).some(l => l.id === state.focusedLeafId)
    ? state.focusedLeafId
    : leaves(root)[0].id;

  return { root, focusedLeafId, nextLeafId };
}

// --- Validation (for restoring from storage) ---

export function isValidSplitState(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const state = value as Record<string, unknown>;
  if (typeof state.focusedLeafId !== 'string') return false;
  if (typeof state.nextLeafId !== 'number') return false;
  if (!isValidNode(state.root)) return false;
  const found = leaves(state.root as SplitNode<unknown>);
  if (found.length === 0) return false;
  const idsSeen = new Set(found.map(l => l.id));
  if (idsSeen.size !== found.length) return false;
  return idsSeen.has(state.focusedLeafId);
}

function isValidNode(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const node = value as Record<string, unknown>;
  if (node.kind === 'leaf') {
    if (typeof node.id !== 'string') return false;
    if (!Array.isArray(node.tabIds)) return false;
    if (node.activeTabId !== null && !node.tabIds.includes(node.activeTabId)) return false;
    return true;
  }
  if (node.kind === 'split') {
    if (typeof node.id !== 'string') return false;
    if (node.orientation !== 'row' && node.orientation !== 'column') return false;
    if (!Array.isArray(node.children) || node.children.length < 2) return false;
    return node.children.every(isValidNode);
  }
  return false;
}

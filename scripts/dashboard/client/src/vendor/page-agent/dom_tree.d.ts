// Hand-written type declarations for the vendored dom_tree.js in this directory. Kept as a
// sidecar .d.ts (TS resolves it automatically for the `.js` import) rather than turning on
// `allowJs` for the whole client, so the vendored file stays untouched, unlinted (ESLint here
// only lints **/*.{ts,tsx}), and out of the "do not edit; re-vendor to update" contract's way.
//
// Shape verified by reading dom_tree.js directly (see its own header), not guessed:
//   - the map value is EITHER an element node (tagName/attributes/children/ref/...) OR a
//     `{ type: 'TEXT_NODE', text, isVisible }` leaf -- both appear as values of the same map.
//   - `ref` is a live DOM Element reference; the whole return value is NOT JSON-serializable.
//   - `highlightIndex` is only present once an element has been selected as interactive AND
//     assigned an index (see handleHighlighting in dom_tree.js); everything else it is absent.

export interface DomTreeAttributes {
  [name: string]: string | null;
}

export interface DomTreeElementNode {
  tagName: string;
  attributes: DomTreeAttributes;
  children: string[];
  isVisible?: boolean;
  isTopElement?: boolean;
  isInteractive?: boolean;
  isInViewport?: boolean;
  highlightIndex?: number;
  shadowRoot?: boolean;
  ref?: Element;
  extra?: Record<string, unknown> | null;
}

export interface DomTreeTextNode {
  type: 'TEXT_NODE';
  text: string;
  isVisible: boolean;
}

export type DomTreeNode = DomTreeElementNode | DomTreeTextNode;

export interface DomTreeMap {
  [id: string]: DomTreeNode;
}

export interface DomTreeResult {
  rootId: string;
  map: DomTreeMap;
}

/**
 * The COMPLETE args object dom_tree.js requires. Gotcha (verified by reading the source,
 * dom_tree.js line ~709): the default parameter value applies only when the whole argument is
 * omitted, so a partial call like `domTree({ doHighlightElements: false })` leaves
 * `interactiveBlacklist` undefined and crashes at `interactiveBlacklist.includes(element)`.
 * Every caller in this app must build the full object -- never a partial one.
 */
export interface DomTreeArgs {
  doHighlightElements: boolean;
  focusHighlightIndex: number;
  viewportExpansion: number;
  debugMode: boolean;
  interactiveBlacklist: Element[];
  interactiveWhitelist: Element[];
  highlightOpacity: number;
  highlightLabelOpacity: number;
}

declare const domTree: (args: DomTreeArgs) => DomTreeResult;
export default domTree;

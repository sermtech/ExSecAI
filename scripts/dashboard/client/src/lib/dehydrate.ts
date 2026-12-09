/**
 * `dehydratePage()` -- Phase 0 of docs/plans/2026-07-31-page-agent-adoption.md: a truthful,
 * cheap, text answer to "what does this page actually show and offer right now."
 *
 * Two pieces, kept separate on purpose:
 *   - the vendored `../vendor/page-agent/dom_tree.js` WALKS the live DOM and returns a tree of
 *     { rootId, map } where `map` values carry a LIVE element `ref` -- not JSON-serializable,
 *     not text. It requires real layout (getBoundingClientRect/getComputedStyle), so it only
 *     runs meaningfully in a real browser.
 *   - `serializeDomMap` (this file) is the PURE port of smart-crawler's `_injectedGetState`
 *     (background.js lines 761-879, read before porting): walk the map, keep nodes with
 *     `isInteractive && typeof highlightIndex === 'number'`, emit a numbered element list
 *     sorted by index and capped at `maxElements` (default 200, matching the bridge default).
 *     It needs only element attributes/text, not layout, so it is unit-tested directly
 *     (dehydrate.test.ts) against synthetic map fixtures built with jsdom `createElement` --
 *     the WALK itself is proven only by the browser measure harness
 *     (test/manual/page-dehydrate-measure.mjs), a deliberate, stated split.
 *
 * Two gotchas from reading dom_tree.js, both load-bearing here:
 *   1. Its default args apply only when the WHOLE argument is omitted -- a partial call like
 *      `domTree({ doHighlightElements: false })` leaves `interactiveBlacklist` undefined and
 *      crashes at `interactiveBlacklist.includes(element)`. `dehydratePage` therefore always
 *      builds the COMPLETE args object (see the gotcha-1 tests in dehydrate.test.ts).
 *   2. WE MUST HIGHLIGHT, AT ZERO OPACITY, AND THEN CLEAN UP -- exactly as the smart-crawler
 *      bridge does (background.js:791, `doHighlightElements: true, highlightOpacity: 0`).
 *      That is NOT ceremony, and reading it as ceremony cost a whole measurement pass.
 *      `highlightIndex` is indeed assigned before the `doHighlightElements` check, so running
 *      with highlighting OFF still yields indices and looks correct. But `handleHighlighting`
 *      returns `true` only from INSIDE `if (doHighlightElements)` (dom_tree.js:1450-1467); that
 *      return value becomes `isParentHighlighted` for every child. With highlighting off it is
 *      permanently false, so the rule "a child of an already-indexed parent must be a DISTINCT
 *      interaction" never runs. `cursor` is an inherited CSS property and interactivity keys on
 *      `cursor: pointer`, so every inner span and div of a button then becomes its own indexed
 *      element. Measured on the live dashboard: 107 elements versus 57 on `/` (88 percent
 *      inflation), 281 versus 236 on `/settings`. The index NUMBERING diverges from the
 *      bridge's too, so anything built on the un-deduped set -- a golden snapshot, a
 *      click-by-index call -- is baked wrong.
 */
import type {
  DomTreeArgs, DomTreeMap, DomTreeNode, DomTreeResult,
} from '../vendor/page-agent/dom_tree.js';

/**
 * What a control is currently SET TO. Populated only when `includeState` is on.
 *
 * It exists because a blind five-arm experiment measured the cost of leaving it out:
 * the stateless block answered 4 of 12 pre-registered questions about a live screen
 * and got 2 of them CONFIDENTLY WRONG on both models tested, because the serializer
 * promotes an input's PLACEHOLDER to `label` and the budget field's placeholder reads
 * "5.00" while its value is 10. Adding state took the same block to 11 of 12 with none
 * wrong, for six percent more text. See test/manual/_perf/pagectx/PREREGISTERED.md.
 */
export interface DehydratedElementState {
  /** Text/number/textarea value. Absent when `redacted`. */
  value?: string;
  /** Checkbox or radio. */
  checked?: boolean;
  /** The SELECTED option's text -- not the concatenation of every option, which is
   *  what an element's textContent gives you for a `<select>`. */
  selected?: string;
  pressed?: string;
  ariaChecked?: string;
  expanded?: string;
  disabled?: boolean;
  /** Editable=false rather than unusable -- a different answer from `disabled`. */
  readOnly?: boolean;
  /** The field holds a secret and its value was deliberately not read. */
  redacted?: boolean;
}

export interface DehydratedElement {
  index: number;
  tag: string;
  id?: string;
  label?: string;
  text?: string;
  selector?: string;
  state?: DehydratedElementState;
}

export interface SerializeResult {
  elements: DehydratedElement[];
  /** Total interactive-and-indexed nodes found, BEFORE the maxElements cap. */
  count: number;
  truncated: boolean;
  /** Numbered, one-line-per-element rendering of `elements`. */
  text: string;
}

export interface SerializeOptions {
  /** Default 200, mirroring the smart-crawler bridge's own default. */
  maxElements?: number;
  /**
   * Read each control's current state. OFF by default, and that default is
   * load-bearing: the five shipped audit gates call this without it and their golden
   * fixtures must stay byte-identical, so state can never appear underneath them.
   */
  includeState?: boolean;
  /**
   * Name each element the way HTML actually names it -- aria-labelledby, aria-label,
   * an associated or wrapping `<label>`, title, and a placeholder only as a last
   * resort. OFF by default for the same reason as `includeState`: the Phase 1 golden
   * fixtures key on tag + role + LABEL, and a better label must not move them without
   * a human looking at the diff.
   */
  accessibleNames?: boolean;
}

const DEFAULT_MAX_ELEMENTS = 200;

/**
 * Best-effort unique CSS selector for an element, ported from `cssPath` in
 * background.js's `_injectedGetState`. Falls back gracefully when `CSS.escape` is
 * unavailable (jsdom has no `CSS` global at all -- the try/catch here is the same
 * one the original carries, and it is what makes the fallback safe rather than a
 * silent swallow: the caught value is a ReferenceError, not a user-facing failure).
 */
function cssPath(el: Element): string {
  function esc(s: string): string {
    try {
      return CSS.escape(s);
    } catch {
      return s;
    }
  }
  if (el.id) return '#' + esc(el.id);
  const parts: string[] = [];
  let node: Element | null = el;
  while (node && node.nodeType === 1 && parts.length < 6) {
    if (node.id) {
      parts.unshift('#' + esc(node.id));
      break;
    }
    let seg = node.tagName.toLowerCase();
    const parent = node.parentElement;
    if (parent) {
      const sames: Element[] = [];
      for (let i = 0; i < parent.children.length; i++) {
        if (parent.children[i].tagName === node.tagName) sames.push(parent.children[i]);
      }
      if (sames.length > 1) seg += `:nth-of-type(${sames.indexOf(node) + 1})`;
    }
    parts.unshift(seg);
    node = node.parentElement;
  }
  return parts.join(' > ');
}

/**
 * Naming that says "this field holds a secret". Checked against the attributes an
 * author writes, not against the value.
 *
 * This app puts a Telegram bot token and provider API keys in `type="text"` inputs, so
 * `type="password"` alone would not have covered them. The heuristic errs toward
 * HIDING on purpose: a redacted value costs one answer, and a leaked one has already
 * left the browser for an agent that carries memory_write and create_task.
 */
const SECRET_NAMING = /pass(word|phrase)?|secret|token|api[-_ ]?key|credential|private[-_ ]?key|\bauth\b/i;

/**
 * Values that ARE credentials whatever the field around them is called.
 *
 * The naming check alone was not enough, and the app proved it: `SettingsPage.tsx:1435`
 * is `type={showToken ? 'text' : 'password'}`, so revealing the Telegram bot token
 * turns it into a text input that carries no name, no id, no aria-label, and a
 * `<label>Bot Token</label>` with no `for=`. The only string the naming check saw was
 * the placeholder -- a specimen token containing none of the words it looks for. A
 * leaked credential cannot be un-leaked, so the value is checked too.
 */
const SECRET_SHAPES = [
  /\bsk-[A-Za-z0-9_-]{16,}/,          // OpenAI / Anthropic
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/,   // Slack
  /\bgh[pousr]_[A-Za-z0-9]{20,}/,     // GitHub
  /\bAIza[A-Za-z0-9_-]{30,}/,         // Google
  /\b\d{6,}:[A-Za-z0-9_-]{30,}/,      // Telegram bot token
];

/**
 * A last-resort shape rule for credentials with no recognisable prefix.
 *
 * Deliberately conjunctive -- no whitespace, at least 32 characters, and all three of
 * upper, lower and digit -- so that the things this app really puts in text boxes stay
 * readable: a Windows path has no digits, a URL has no uppercase, a typed sentence has
 * spaces. It errs toward hiding, and hiding costs one answer.
 */
function looksLikeCredential(value: string): boolean {
  for (const re of SECRET_SHAPES) if (re.test(value)) return true;
  return value.length >= 32 && !/\s/.test(value)
    && /[a-z]/.test(value) && /[A-Z]/.test(value) && /\d/.test(value);
}

/** Names are page text, so they are bounded here rather than trusted to a caller. */
const MAX_NAME_CHARS = 120;

function flatten(s: string | null | undefined): string {
  return (s || '').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME_CHARS);
}

const FORM_TAGS = new Set(['input', 'select', 'textarea']);

/**
 * The text of a `<label>`, minus any control nested inside it.
 *
 * Load-bearing subtraction: `textContent` includes descendants, and a `<select>`'s
 * descendants are every one of its options -- so a wrapped select reads as
 * "SubagentFullLightNone" and the name is buried in the option list.
 */
function labelText(label: Element): string {
  const clone = label.cloneNode(true) as Element;
  clone.querySelectorAll('input, select, textarea, button').forEach((n) => n.remove());
  return flatten(clone.textContent);
}

/**
 * The name a screen reader would announce, in roughly the HTML-AAM order.
 *
 * PLACEHOLDER IS LAST, and that reordering is itself a bug fix. The old code read
 * `placeholder || aria-label || title`, so the Budget field -- placeholder "5.00",
 * value 10, wrapped in a label reading "Budget Amount (USD)" -- was reported to the
 * agent as a control called "5.00", and two models duly answered "5.00" when asked
 * what the budget was (test/manual/_perf/pagectx/).
 */
function accessibleName(el: Element): string {
  const doc = el.ownerDocument;

  const labelledBy = el.getAttribute('aria-labelledby');
  if (labelledBy) {
    const text = labelledBy.split(/\s+/)
      .map((id) => doc.getElementById(id)?.textContent || '')
      .join(' ');
    if (flatten(text)) return flatten(text);
  }

  const ariaLabel = flatten(el.getAttribute('aria-label'));
  if (ariaLabel) return ariaLabel;

  if (FORM_TAGS.has(el.tagName.toLowerCase())) {
    if (el.id) {
      // No CSS.escape in jsdom, and an id with a quote in it would break the
      // selector -- so the id is compared in JS rather than interpolated.
      for (const l of Array.from(doc.querySelectorAll('label[for]'))) {
        if (l.getAttribute('for') === el.id) {
          const text = labelText(l);
          if (text) return text;
        }
      }
    }
    const wrapping = el.closest('label');
    if (wrapping) {
      const text = labelText(wrapping);
      if (text) return text;
    }
  }

  const title = flatten(el.getAttribute('title'));
  if (title) return title;
  return flatten(el.getAttribute('placeholder'));
}

/**
 * @param name The name already computed for this element -- so a field whose LABEL
 *   says "Bot Token" is redacted even though none of its own attributes say anything.
 */
function readElementState(el: Element, name = ''): DehydratedElementState | undefined {
  const st: DehydratedElementState = {};
  const tag = el.tagName.toLowerCase();

  if (tag === 'input' || tag === 'textarea') {
    const field = el as HTMLInputElement | HTMLTextAreaElement;
    const type = (tag === 'input' ? (el.getAttribute('type') || 'text') : 'textarea').toLowerCase();
    if (type === 'checkbox' || type === 'radio') {
      st.checked = (field as HTMLInputElement).checked;
    } else {
      const naming = [el.getAttribute('name'), el.id, el.getAttribute('aria-label'),
        el.getAttribute('placeholder'), el.getAttribute('title'), name]
        .filter(Boolean).join(' ');
      const value = field.value ?? '';
      // Three ways to be a secret: the browser says so, the field is named like one,
      // or the value simply IS one. The last exists because the first two both miss a
      // revealed password toggle, which is how the real Bot Token field behaves.
      if (type === 'password' || SECRET_NAMING.test(naming) || looksLikeCredential(value)) {
        st.redacted = true;
      } else {
        st.value = value;
      }
    }
  } else if (tag === 'select') {
    const sel = el as HTMLSelectElement;
    const opt = sel.options[sel.selectedIndex];
    st.selected = opt ? (opt.text || '') : '';
  }

  const pressed = el.getAttribute('aria-pressed');
  if (pressed !== null) st.pressed = pressed;
  const ariaChecked = el.getAttribute('aria-checked');
  if (ariaChecked !== null) st.ariaChecked = ariaChecked;
  const expanded = el.getAttribute('aria-expanded');
  if (expanded !== null) st.expanded = expanded;
  if ((el as HTMLButtonElement).disabled === true) st.disabled = true;
  else if (el.getAttribute('aria-disabled') === 'true') st.disabled = true;
  if ((el as HTMLInputElement).readOnly === true) st.readOnly = true;

  return Object.keys(st).length ? st : undefined;
}

/** Bounded because the vendored walker scans the whitelist with `Array.includes` on
 *  EVERY node it visits, so the list is a per-node linear cost, not a one-off. */
const MAX_WHITELISTED = 120;

const DISABLEABLE = 'button, input, select, textarea, a, [role], [aria-disabled]';

/**
 * The controls the vendored walker refuses to call interactive.
 *
 * `dom_tree.js:840` is `if (element.disabled) return false`, with `readOnly` at :845,
 * an explicit `disabled`/`readonly` attribute check at :808 and a
 * `not-allowed`/`wait`/`progress` cursor rule at :758. That is correct for a walker
 * built to DRIVE a browser -- you cannot click a disabled thing -- and wrong for a
 * walker built to DESCRIBE one, because "why is this greyed out" is the question the
 * page-context block is most useful for. Measured before this existed: zero disabled
 * elements across six real routes, including /settings with 231 controls.
 *
 * `interactiveWhitelist` is consulted first (dom_tree.js:716, `return true`), ahead of
 * all of those checks, so listing these admits them.
 */
export function collectDisabledControls(doc: Document): Element[] {
  const found: Element[] = [];
  for (const el of Array.from(doc.querySelectorAll(DISABLEABLE))) {
    const off = (el as HTMLButtonElement).disabled === true
      || (el as HTMLInputElement).readOnly === true
      || el.getAttribute('aria-disabled') === 'true';
    if (!off) continue;
    found.push(el);
    if (found.length >= MAX_WHITELISTED) break;
  }
  return found;
}

function isIndexedElementNode(n: DomTreeNode): n is Extract<DomTreeNode, { tagName: string }> & { highlightIndex: number } {
  return 'tagName' in n && n.isInteractive === true && typeof n.highlightIndex === 'number';
}

function formatElementLine(el: DehydratedElement): string {
  const parts = [`[${el.index}] <${el.tag}>`];
  if (el.id) parts.push(`#${el.id}`);
  if (el.label) parts.push(`label="${el.label}"`);
  if (el.text) parts.push(`"${el.text}"`);
  if (el.selector) parts.push(`sel="${el.selector}"`);
  return parts.join(' ');
}

/**
 * Pure serializer: `DomTreeMap` (from the vendored dom_tree.js) -> a numbered,
 * bounded element list + text rendering. No layout reads; safe under jsdom.
 */
export function serializeDomMap(map: DomTreeMap, opts: SerializeOptions = {}): SerializeResult {
  const limit = opts.maxElements && opts.maxElements > 0 ? opts.maxElements : DEFAULT_MAX_ELEMENTS;
  const all: DehydratedElement[] = [];
  for (const id in map) {
    const n = map[id];
    if (!isIndexedElementNode(n)) continue;
    const el = n.ref;
    const rec: DehydratedElement = { index: n.highlightIndex, tag: el ? el.tagName.toLowerCase() : '?' };
    const elId = el ? el.id || '' : '';
    let label = '';
    if (el) {
      label = opts.accessibleNames
        ? accessibleName(el)
        : el.getAttribute('placeholder') || el.getAttribute('aria-label') || el.getAttribute('title') || '';
    }
    const txt = el && el.textContent ? el.textContent.replace(/\s+/g, ' ').trim().slice(0, 40) : '';
    const selector = el ? cssPath(el) : '';
    if (elId) rec.id = elId;
    if (label) rec.label = label;
    if (txt) rec.text = txt;
    if (selector) rec.selector = selector;
    if (opts.includeState && el) {
      const state = readElementState(el, label);
      if (state) rec.state = state;
    }
    all.push(rec);
  }
  all.sort((a, b) => a.index - b.index);
  const count = all.length;
  const elements = all.slice(0, limit);
  const truncated = count > elements.length;
  const text = elements.map(formatElementLine).join('\n');
  return { elements, count, truncated, text };
}

/** The overlay container dom_tree.js creates when highlighting (dom_tree.js:150). */
const HIGHLIGHT_CONTAINER_ID = 'playwright-highlight-container';

/**
 * Undo the invisible highlight pass, mirroring the bridge (background.js:862-865).
 *
 * dom_tree.js pushes one cleanup function per highlighted node onto
 * `window._highlightCleanupFunctions` (dom_tree.js:415); each removes that node's scroll
 * and resize listeners. Nothing in the vendored file ever DRAINS that array -- the code
 * that would is commented out at dom_tree.js:424-426 -- so the caller owns it, and a
 * caller that forgets leaks a listener pair per interactive element on every call.
 *
 * The per-node `try` is deliberate and is NOT a swallowed failure: a cleanup function
 * whose node has since been unmounted throws, and one such node must not strand the
 * remaining listeners. The container is removed last, as a belt.
 */
function cleanUpHighlights(): void {
  const w = window as Window & { _highlightCleanupFunctions?: Array<() => void> };
  const fns = w._highlightCleanupFunctions || [];
  for (const fn of fns) {
    try {
      fn();
    } catch {
      // This node is gone; the others still need their listeners removed.
    }
  }
  w._highlightCleanupFunctions = [];
  document.getElementById(HIGHLIGHT_CONTAINER_ID)?.remove();
}

export interface DehydrateOptions {
  /** true = viewportExpansion 0 (viewport only); false/default = -1 (whole page). */
  viewportOnly?: boolean;
  maxElements?: number;
  /** Read each control's current state. See SerializeOptions.includeState -- off by
   *  default so the audit harnesses keep getting exactly what they got before. */
  includeState?: boolean;
  /** Name elements the way a screen reader would. See SerializeOptions.accessibleNames. */
  accessibleNames?: boolean;
  /**
   * Admit greyed-out controls, which the vendored walker drops by design. Off by
   * default: it changes the element SET and therefore every index after the first
   * disabled control, so the audit gates must not see it without a human looking.
   */
  includeDisabled?: boolean;
  /** Injectable for tests; defaults to the real dynamic import of the vendored module. */
  importer?: () => Promise<{ default: (args: DomTreeArgs) => DomTreeResult }>;
}

export interface DehydratePageResult {
  url: string;
  title: string;
  count: number;
  elements: DehydratedElement[];
  text: string;
  truncated: boolean;
  ms: number;
}

/**
 * Dehydrate the current page: dynamic-import the vendored dom_tree.js (once per call site;
 * the browser caches the module after the first import), walk the live DOM, serialize.
 *
 * Always builds the COMPLETE args object (gotcha 1), and highlights at ZERO opacity then
 * cleans up (gotcha 2) -- the invisible highlight is what buys the parent/child
 * de-duplication, and the cleanup is what keeps it invisible.
 *
 * The clock starts AFTER the import so `ms` measures the WALK, not a one-off chunk fetch.
 */
export async function dehydratePage(opts: DehydrateOptions = {}): Promise<DehydratePageResult> {
  const importer = opts.importer ?? (() => import('../vendor/page-agent/dom_tree.js'));
  const mod = await importer();
  const domTree = mod.default;
  const args: DomTreeArgs = {
    // See gotcha 2 in the file header. Highlighting is ON so that handleHighlighting
    // returns true and children of an indexed element are de-duplicated; opacity 0 keeps
    // it from ever being seen. Changing either of these silently inflates the element set.
    doHighlightElements: true,
    highlightOpacity: 0,
    highlightLabelOpacity: 0,
    focusHighlightIndex: -1,
    viewportExpansion: opts.viewportOnly ? 0 : -1,
    debugMode: false,
    interactiveBlacklist: [],
    interactiveWhitelist: opts.includeDisabled ? collectDisabledControls(document) : [],
  };
  const start = performance.now();
  let tree: DomTreeResult;
  try {
    tree = domTree(args);
  } finally {
    // The overlay container and its scroll/resize listeners exist for as long as this
    // takes; the Gherkin requires none of it survives the call, so cleanup runs even if
    // the walk throws.
    cleanUpHighlights();
  }
  const { elements, count, truncated, text } = serializeDomMap(tree.map, { maxElements: opts.maxElements, includeState: opts.includeState, accessibleNames: opts.accessibleNames });
  const ms = performance.now() - start;
  return {
    url: window.location.href,
    title: document.title || '',
    count,
    elements,
    text,
    truncated,
    ms,
  };
}

declare global {
  interface Window {
    __exsecaiDehydrate?: (opts?: DehydrateOptions) => Promise<DehydratePageResult>;
  }
}

/**
 * Install the ONE in-app copy of the dehydrator on `window.__exsecaiDehydrate` so browser
 * harnesses reach it via `page.evaluate(() => window.__exsecaiDehydrate())` -- no second,
 * drifting copy under test/manual. Called once from main.tsx.
 */
export function installDehydrateGlobal(): void {
  window.__exsecaiDehydrate = (opts) => dehydratePage(opts);
}

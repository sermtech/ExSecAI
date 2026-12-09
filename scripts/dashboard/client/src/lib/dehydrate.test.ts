// @vitest-environment jsdom
/**
 * RED phase: `serializeDomMap` and `dehydratePage`, the Phase-0 dehydrator primitive
 * (docs/plans/2026-07-31-page-agent-adoption.md section 3).
 *
 * `serializeDomMap` is a pure port of `_injectedGetState` from smart-crawler's
 * background.js (lines 761-879, read before porting): walk the map produced by the
 * vendored dom_tree.js, keep nodes with `isInteractive && typeof highlightIndex ===
 * 'number'`, emit `{ index, tag, id?, label?, text?, selector? }` sorted by index and
 * capped at maxElements. The walk itself needs real layout (getBoundingClientRect,
 * getComputedStyle) that jsdom does not provide -- see AGENTS.md's stated split -- so
 * only the serializer is unit-tested here; the walk is proven by the browser measure
 * harness (test/manual/page-dehydrate-measure.mjs).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { serializeDomMap, dehydratePage, collectDisabledControls } from './dehydrate';
import type { SerializeOptions } from './dehydrate';
import type { DomTreeMap, DomTreeElementNode, DomTreeArgs } from '../vendor/page-agent/dom_tree.js';

// Each test builds its own DOM. Without this the fixtures accumulate across the file,
// and a bounded-collection test that appends 250 nodes silently starves every test
// after it -- which is how this was found.
beforeEach(() => { document.body.innerHTML = ''; });

function elNode(el: Element, over: Partial<DomTreeElementNode> = {}): DomTreeElementNode {
  return {
    tagName: el.tagName.toLowerCase(),
    attributes: {},
    children: [],
    isVisible: true,
    isTopElement: true,
    ref: el,
    ...over,
  };
}

describe('serializeDomMap', () => {
  it('keeps only nodes with isInteractive && typeof highlightIndex === "number"', () => {
    const interactive = document.createElement('button');
    const notInteractive = document.createElement('div');
    const noIndex = document.createElement('a');
    const map: DomTreeMap = {
      '0': elNode(interactive, { isInteractive: true, highlightIndex: 0 }),
      '1': elNode(notInteractive, { isInteractive: false }),
      '2': elNode(noIndex, { isInteractive: true }), // isInteractive but no highlightIndex
    };
    const { elements, count } = serializeDomMap(map);
    expect(count).toBe(1);
    expect(elements).toHaveLength(1);
    expect(elements[0].tag).toBe('button');
  });

  /**
   * The first version of this test used a TEXT_NODE carrying neither `isInteractive` nor
   * `highlightIndex`, so it passed with the `'tagName' in n` guard deleted -- true by
   * construction, and no test at all. This one gives the text node BOTH fields, so it is
   * excluded only if the guard genuinely discriminates on shape, and pairs it with a real
   * element to prove the serializer was working rather than returning nothing.
   */
  it('excludes TEXT_NODE entries even when they carry interactive fields', () => {
    const map: DomTreeMap = {
      '0': {
        type: 'TEXT_NODE', text: 'hello world', isVisible: true,
        isInteractive: true, highlightIndex: 0,
      } as unknown as DomTreeMap[string],
      '1': elNode(document.createElement('button'), { isInteractive: true, highlightIndex: 1 }),
    };
    const { elements, count } = serializeDomMap(map);
    expect(count).toBe(1);
    expect(elements[0].index).toBe(1);
    expect(elements[0].tag).toBe('button');
  });

  it('sorts output by highlightIndex regardless of map insertion order', () => {
    const a = document.createElement('button');
    const b = document.createElement('button');
    const c = document.createElement('button');
    const map: DomTreeMap = {
      '0': elNode(c, { isInteractive: true, highlightIndex: 2 }),
      '1': elNode(a, { isInteractive: true, highlightIndex: 0 }),
      '2': elNode(b, { isInteractive: true, highlightIndex: 1 }),
    };
    const { elements } = serializeDomMap(map);
    expect(elements.map((e) => e.index)).toEqual([0, 1, 2]);
  });

  it('caps at maxElements and reports truncated against the full count', () => {
    const map: DomTreeMap = {};
    for (let i = 0; i < 5; i++) {
      const el = document.createElement('button');
      map[String(i)] = elNode(el, { isInteractive: true, highlightIndex: i });
    }
    const capped = serializeDomMap(map, { maxElements: 3 });
    expect(capped.count).toBe(5);
    expect(capped.elements).toHaveLength(3);
    expect(capped.truncated).toBe(true);

    const uncapped = serializeDomMap(map, { maxElements: 3 + 2 });
    expect(uncapped.truncated).toBe(false);
  });

  it('defaults the cap to 200 when maxElements is not given', () => {
    const map: DomTreeMap = {};
    for (let i = 0; i < 210; i++) {
      const el = document.createElement('button');
      map[String(i)] = elNode(el, { isInteractive: true, highlightIndex: i });
    }
    const { elements, count, truncated } = serializeDomMap(map);
    expect(count).toBe(210);
    expect(elements).toHaveLength(200);
    expect(truncated).toBe(true);
  });

  it('reads id, label (placeholder/aria-label/title) and clipped text from the live ref', () => {
    const el = document.createElement('input');
    el.id = 'email';
    el.setAttribute('aria-label', 'Email address');
    el.textContent = 'x'.repeat(80);
    const map: DomTreeMap = {
      '0': elNode(el, { isInteractive: true, highlightIndex: 0 }),
    };
    const { elements } = serializeDomMap(map);
    expect(elements[0]).toMatchObject({ index: 0, tag: 'input', id: 'email', label: 'Email address' });
    expect(elements[0].text).toHaveLength(40);
  });

  it('omits optional fields entirely when the element has nothing to report', () => {
    const el = document.createElement('button');
    const map: DomTreeMap = {
      '0': elNode(el, { isInteractive: true, highlightIndex: 0 }),
    };
    const { elements } = serializeDomMap(map);
    expect(elements[0]).toEqual({ index: 0, tag: 'button', selector: expect.any(String) });
  });

  it('selects the id selector when the element has an id, else a nth-of-type path', () => {
    const withId = document.createElement('button');
    withId.id = 'save';
    const container = document.createElement('div');
    const plainA = document.createElement('span');
    const plainB = document.createElement('span');
    container.appendChild(plainA);
    container.appendChild(plainB);
    const map: DomTreeMap = {
      '0': elNode(withId, { isInteractive: true, highlightIndex: 0 }),
      '1': elNode(plainB, { isInteractive: true, highlightIndex: 1 }),
    };
    const { elements } = serializeDomMap(map);
    expect(elements[0].selector).toBe('#save');
    expect(elements[1].selector).toContain('nth-of-type(2)');
  });

  it('renders a numbered one-line-per-element text block matching the elements', () => {
    const el = document.createElement('button');
    el.id = 'go';
    const map: DomTreeMap = {
      '0': elNode(el, { isInteractive: true, highlightIndex: 0 }),
    };
    const { text } = serializeDomMap(map);
    expect(text).toContain('[0]');
    expect(text).toContain('button');
    expect(text.split('\n')).toHaveLength(1);
  });
});

describe('dehydratePage', () => {
  it('always calls the vendored dom_tree with a COMPLETE args object (gotcha 1)', async () => {
    let seenArgs: DomTreeArgs | null = null;
    const fakeDomTree = (args: DomTreeArgs) => { seenArgs = args; return { rootId: '0', map: {} }; };
    await dehydratePage({ importer: async () => ({ default: fakeDomTree }) });
    expect(seenArgs).not.toBeNull();
    expect(Object.keys(seenArgs!).sort()).toEqual([
      'debugMode', 'doHighlightElements', 'focusHighlightIndex', 'highlightLabelOpacity',
      'highlightOpacity', 'interactiveBlacklist', 'interactiveWhitelist', 'viewportExpansion',
    ]);
  });

  /**
   * THE REGRESSION THIS FILE EXISTS FOR. An earlier version passed
   * `doHighlightElements: false`, reasoning that indices are assigned before the
   * highlight check so the overlay was pure ceremony. Indices are indeed assigned -- but
   * `handleHighlighting` returns true only from INSIDE that check, and its return value
   * is what tells a child "your parent is already indexed, so only claim an index if you
   * are a DISTINCT interaction". With highlighting off that rule never fires, `cursor`
   * being inherited means every inner span of a button becomes its own element, and the
   * live dashboard measured 107 elements where the correct answer is 57.
   *
   * The walk itself needs real layout, so no jsdom test can catch the inflation directly.
   * What IS checkable here is the contract that produces it: highlight, at zero opacity.
   */
  it('highlights at ZERO opacity so the parent/child de-duplication runs (gotcha 2)', async () => {
    let seenArgs: DomTreeArgs | null = null;
    const fakeDomTree = (args: DomTreeArgs) => { seenArgs = args; return { rootId: '0', map: {} }; };
    await dehydratePage({ importer: async () => ({ default: fakeDomTree }) });
    expect(seenArgs!.doHighlightElements).toBe(true);
    expect(seenArgs!.highlightOpacity).toBe(0);
    expect(seenArgs!.highlightLabelOpacity).toBe(0);
  });

  it('drains the cleanup functions and removes the overlay container afterward', async () => {
    const w = window as Window & { _highlightCleanupFunctions?: Array<() => void> };
    let drained = 0;
    const container = document.createElement('div');
    container.id = 'playwright-highlight-container';
    document.body.appendChild(container);
    const fakeDomTree = (_args: DomTreeArgs) => {
      w._highlightCleanupFunctions = [
        () => { drained += 1; },
        () => { throw new Error('this node was unmounted'); },
        () => { drained += 1; },
      ];
      return { rootId: '0', map: {} };
    };
    await dehydratePage({ importer: async () => ({ default: fakeDomTree }) });
    // A throwing entry must not strand the ones after it.
    expect(drained).toBe(2);
    expect(w._highlightCleanupFunctions).toEqual([]);
    expect(document.getElementById('playwright-highlight-container')).toBeNull();
  });

  it('cleans up even when the walk throws', async () => {
    const w = window as Window & { _highlightCleanupFunctions?: Array<() => void> };
    let drained = 0;
    const fakeDomTree = (_args: DomTreeArgs) => {
      w._highlightCleanupFunctions = [() => { drained += 1; }];
      throw new Error('walk exploded');
    };
    await expect(dehydratePage({ importer: async () => ({ default: fakeDomTree }) }))
      .rejects.toThrow('walk exploded');
    expect(drained).toBe(1);
  });

  it('maps viewportOnly to viewportExpansion (0 = viewport, -1 = whole page)', async () => {
    let seenArgs: DomTreeArgs | null = null;
    const fakeDomTree = (args: DomTreeArgs) => { seenArgs = args; return { rootId: '0', map: {} }; };
    await dehydratePage({ viewportOnly: true, importer: async () => ({ default: fakeDomTree }) });
    expect(seenArgs!.viewportExpansion).toBe(0);
    await dehydratePage({ viewportOnly: false, importer: async () => ({ default: fakeDomTree }) });
    expect(seenArgs!.viewportExpansion).toBe(-1);
  });

  it('returns url, title, count/elements/text/truncated from the serializer, and a numeric ms', async () => {
    const btn = document.createElement('button');
    btn.id = 'ok';
    const fakeDomTree = () => ({
      rootId: '0',
      map: { '0': elNode(btn, { isInteractive: true, highlightIndex: 0 }) },
    });
    const result = await dehydratePage({ importer: async () => ({ default: fakeDomTree }) });
    expect(result.url).toBe(window.location.href);
    expect(typeof result.title).toBe('string');
    expect(result.count).toBe(1);
    expect(result.elements).toHaveLength(1);
    expect(result.text).toContain('[0]');
    expect(result.truncated).toBe(false);
    expect(typeof result.ms).toBe('number');
    expect(Number.isFinite(result.ms)).toBe(true);
  });

  /**
   * `ms` must time the WALK, not the one-off dynamic import of the vendored chunk. An
   * earlier version started the clock before `await importer()`, so every figure in the
   * measurement table carried a chunk fetch it did not label. A slow importer must not
   * show up in the number.
   */
  it('excludes the dynamic import from ms', async () => {
    const fakeDomTree = (_args: DomTreeArgs) => ({ rootId: '0', map: {} });
    const slowImporter = async () => {
      await new Promise((r) => setTimeout(r, 60));
      return { default: fakeDomTree };
    };
    const result = await dehydratePage({ importer: slowImporter });
    expect(result.ms).toBeLessThan(50);
  });
});

/**
 * Control STATE, added after a blind five-arm experiment showed the stateless block
 * answered 4 of 12 pre-registered questions about a live screen and got 2 of them
 * CONFIDENTLY WRONG, while the same block plus state answered 11 of 12 with none
 * wrong (test/manual/_perf/pagectx/PREREGISTERED.md).
 *
 * `includeState` is OPT-IN so that the five shipped audit gates and their golden
 * fixtures, which call the serializer without it, stay byte-identical.
 */
describe('serializeDomMap -- includeState', () => {
  it('emits no state at all by default, so the audit gates cannot shift under them', () => {
    const input = document.createElement('input');
    input.value = 'hello';
    const map: DomTreeMap = { '0': elNode(input, { isInteractive: true, highlightIndex: 0 }) };
    expect(serializeDomMap(map).elements[0].state).toBeUndefined();
  });

  it('reads a text input value', () => {
    const input = document.createElement('input');
    input.value = '10';
    const map: DomTreeMap = { '0': elNode(input, { isInteractive: true, highlightIndex: 0 }) };
    expect(serializeDomMap(map, { includeState: true }).elements[0].state)
      .toMatchObject({ value: '10' });
  });

  it('distinguishes a ticked checkbox from an unticked one', () => {
    const on = document.createElement('input');
    on.type = 'checkbox';
    on.checked = true;
    const off = document.createElement('input');
    off.type = 'checkbox';
    const map: DomTreeMap = {
      '0': elNode(on, { isInteractive: true, highlightIndex: 0 }),
      '1': elNode(off, { isInteractive: true, highlightIndex: 1 }),
    };
    const { elements } = serializeDomMap(map, { includeState: true });
    expect(elements[0].state).toMatchObject({ checked: true });
    expect(elements[1].state).toMatchObject({ checked: false });
  });

  it('reads the SELECTED option of a select, not the concatenation of all of them', () => {
    const select = document.createElement('select');
    for (const t of ['Off', 'Low', 'High']) {
      const o = document.createElement('option');
      o.textContent = t;
      select.appendChild(o);
    }
    select.selectedIndex = 2;
    const map: DomTreeMap = { '0': elNode(select, { isInteractive: true, highlightIndex: 0 }) };
    expect(serializeDomMap(map, { includeState: true }).elements[0].state)
      .toMatchObject({ selected: 'High' });
  });

  it('reads a textarea value', () => {
    const ta = document.createElement('textarea');
    ta.value = 'some notes';
    const map: DomTreeMap = { '0': elNode(ta, { isInteractive: true, highlightIndex: 0 }) };
    expect(serializeDomMap(map, { includeState: true }).elements[0].state)
      .toMatchObject({ value: 'some notes' });
  });

  it('reads aria-pressed, aria-checked, aria-expanded and disabled', () => {
    const btn = document.createElement('button');
    btn.setAttribute('aria-pressed', 'true');
    btn.setAttribute('aria-expanded', 'false');
    btn.disabled = true;
    const opt = document.createElement('div');
    opt.setAttribute('aria-checked', 'mixed');
    const map: DomTreeMap = {
      '0': elNode(btn, { isInteractive: true, highlightIndex: 0 }),
      '1': elNode(opt, { isInteractive: true, highlightIndex: 1 }),
    };
    const { elements } = serializeDomMap(map, { includeState: true });
    expect(elements[0].state).toMatchObject({ pressed: 'true', expanded: 'false', disabled: true });
    expect(elements[1].state).toMatchObject({ ariaChecked: 'mixed' });
  });

  it('NEVER reads the value of a password field', () => {
    // The block goes to an agent carrying memory_write and create_task. A secret that
    // reaches it has left the browser; there is no taking it back. Redaction is
    // therefore fail-SAFE and lives here, at the only point that can see the element.
    const pw = document.createElement('input');
    pw.type = 'password';
    pw.value = 'hunter2';
    const map: DomTreeMap = { '0': elNode(pw, { isInteractive: true, highlightIndex: 0 }) };
    const state = serializeDomMap(map, { includeState: true }).elements[0].state;
    expect(state).toMatchObject({ redacted: true });
    expect(state?.value).toBeUndefined();
    expect(JSON.stringify(state)).not.toContain('hunter2');
  });

  it('redacts a plain text field whose own naming says it holds a secret', () => {
    // A Telegram bot token and an API key are type="text" on this app's Channels tab.
    // The heuristic errs toward hiding: a redacted value costs an answer, a leaked one
    // costs the secret.
    for (const [attr, value] of [
      ['name', 'bot_token'], ['id', 'openai-api-key'],
      ['aria-label', 'Client secret'], ['placeholder', 'Your password'],
    ] as const) {
      const el = document.createElement('input');
      el.setAttribute(attr, value);
      el.value = 'SENSITIVE';
      const map: DomTreeMap = { '0': elNode(el, { isInteractive: true, highlightIndex: 0 }) };
      const state = serializeDomMap(map, { includeState: true }).elements[0].state;
      expect(state, `${attr}=${value} should be redacted`).toMatchObject({ redacted: true });
      expect(JSON.stringify(state)).not.toContain('SENSITIVE');
    }
  });

  it('leaves an innocuous field alone (the redaction heuristic is not a blanket)', () => {
    const el = document.createElement('input');
    el.setAttribute('aria-label', 'Budget Amount (USD)');
    el.value = '10';
    const map: DomTreeMap = { '0': elNode(el, { isInteractive: true, highlightIndex: 0 }) };
    const state = serializeDomMap(map, { includeState: true }).elements[0].state;
    expect(state).toMatchObject({ value: '10' });
    expect(state?.redacted).toBeUndefined();
  });

  it('emits no state object for an element that has none', () => {
    const div = document.createElement('div');
    const map: DomTreeMap = { '0': elNode(div, { isInteractive: true, highlightIndex: 0 }) };
    expect(serializeDomMap(map, { includeState: true }).elements[0].state).toBeUndefined();
  });
});

/**
 * ACCESSIBLE NAMES. The serializer read `placeholder || aria-label || title` and
 * nothing else, so a control named the way HTML actually names controls -- a
 * wrapping `<label>`, a `<label for>`, `aria-labelledby` -- came out anonymous.
 *
 * Measured on one real /settings capture: 43 of 59 form controls had no name, and
 * seven identical `<select>` elements under "Default Profile per Session Type"
 * appeared as seven anonymous dropdowns, so the only way to say which belonged to
 * "council" was to count. Same defect a screen reader hits.
 *
 * Opt-in for the same reason `includeState` is: the five audit gates key their
 * golden fixtures on tag + role + LABEL, and a better label must not move them
 * without a human looking.
 */
describe('serializeDomMap -- accessibleNames', () => {
  const wrap = (inner: Element, labelText: string) => {
    const l = document.createElement('label');
    l.appendChild(document.createTextNode(labelText));
    l.appendChild(inner);
    document.body.appendChild(l);
    return l;
  };
  const one = (el: Element, opts = {}) => serializeDomMap(
    { '0': elNode(el, { isInteractive: true, highlightIndex: 0 }) }, opts,
  ).elements[0];

  it('is off by default, so the audit gates cannot shift under them', () => {
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    wrap(cb, 'chat');
    expect(one(cb).label).toBeUndefined();
  });

  it('names a control from the label that wraps it', () => {
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    wrap(cb, 'chat');
    expect(one(cb, { accessibleNames: true }).label).toBe('chat');
  });

  it('names a control from a label that points at it with for=', () => {
    const sel = document.createElement('select');
    sel.id = 'profile-council';
    const l = document.createElement('label');
    l.setAttribute('for', 'profile-council');
    l.textContent = 'Council';
    document.body.append(l, sel);
    expect(one(sel, { accessibleNames: true }).label).toBe('Council');
  });

  it('does not swallow a wrapped select\'s own options into its name', () => {
    // A label's textContent includes its descendants, and a <select>'s descendants
    // are every option -- so the naive read names the control "FullLightNone".
    const sel = document.createElement('select');
    for (const t of ['Full', 'Light', 'None']) {
      const o = document.createElement('option');
      o.textContent = t;
      sel.appendChild(o);
    }
    wrap(sel, 'Subagent');
    expect(one(sel, { accessibleNames: true }).label).toBe('Subagent');
  });

  it('prefers aria-labelledby, then aria-label, over an associated label', () => {
    const src = document.createElement('span');
    src.id = 'nm';
    src.textContent = 'From labelledby';
    document.body.appendChild(src);
    const a = document.createElement('input');
    a.setAttribute('aria-labelledby', 'nm');
    a.setAttribute('aria-label', 'From aria-label');
    wrap(a, 'From wrapping label');
    expect(one(a, { accessibleNames: true }).label).toBe('From labelledby');

    const b = document.createElement('input');
    b.setAttribute('aria-label', 'From aria-label');
    wrap(b, 'From wrapping label');
    expect(one(b, { accessibleNames: true }).label).toBe('From aria-label');
  });

  it('uses a placeholder ONLY when nothing else names the control', () => {
    // This is the budget bug at its root: the field's placeholder reads "5.00"
    // while it holds 10, and placeholder-first made the block call it "5.00".
    const named = document.createElement('input');
    named.setAttribute('placeholder', '5.00');
    wrap(named, 'Budget Amount (USD)');
    expect(one(named, { accessibleNames: true }).label).toBe('Budget Amount (USD)');

    const anonymous = document.createElement('input');
    anonymous.setAttribute('placeholder', 'Add file path...');
    document.body.appendChild(anonymous);
    expect(one(anonymous, { accessibleNames: true }).label).toBe('Add file path...');
  });

  it('flattens and caps a name, which is page text like any other', () => {
    const el = document.createElement('input');
    wrap(el, 'a\n  b' + 'z'.repeat(400));
    const label = one(el, { accessibleNames: true }).label ?? '';
    expect(label.startsWith('a b')).toBe(true);
    expect(label.length).toBeLessThanOrEqual(120);
  });

  it('leaves a control with no name anywhere unnamed rather than inventing one', () => {
    const el = document.createElement('select');
    document.body.appendChild(el);
    expect(one(el, { accessibleNames: true }).label).toBeUndefined();
  });
});

/**
 * THE REVEALED-SECRET LEAK. `SettingsPage.tsx:1435` is
 * `type={showToken ? 'text' : 'password'}` -- click the eye and the Telegram bot token
 * field becomes `type="text"`. That input carries no name, no id and no aria-label,
 * and its `<label>Bot Token</label>` has no `for=` and does not wrap it, so the only
 * string SECRET_NAMING ever saw was the PLACEHOLDER, which is a specimen token and
 * contains none of the words it looks for. The guard passed its own tests because the
 * tests used a synthetic input carrying `name="bot_token"` -- a field shaped the way I
 * assumed rather than the way the app writes one.
 *
 * A leaked credential cannot be un-leaked, so this is defended twice: by the name a
 * screen reader would announce, and by the SHAPE of the value itself.
 */
describe('serializeDomMap -- secrets, defended twice', () => {
  /** The Bot Token field exactly as SettingsPage renders it, revealed. */
  function revealedBotTokenField() {
    const wrap = document.createElement('div');
    const label = document.createElement('label');
    label.textContent = 'Bot Token';
    const input = document.createElement('input');
    input.type = 'text';
    input.setAttribute('placeholder', '123456789:ABCdefGHIjklMNOpqrsTUVwxyz');
    input.value = '8012345678:AAHrEaLtOkEnVaLuEnOtApLaCeHoLdEr01';
    wrap.append(label, input);
    document.body.appendChild(wrap);
    return input;
  }
  const state = (el: Element, opts: SerializeOptions = { includeState: true }) => serializeDomMap(
    { '0': elNode(el, { isInteractive: true, highlightIndex: 0 }) }, opts,
  ).elements[0].state;

  it('never emits a revealed bot token, even with no naming and no label association', () => {
    const input = revealedBotTokenField();
    const s = state(input);
    expect(s).toMatchObject({ redacted: true });
    expect(JSON.stringify(s)).not.toContain('AAHrEaLtOkEnVaLuE');
  });

  it('redacts on the name a screen reader would announce, once the label is associated', () => {
    // The id deliberately says NOTHING secret: if it did, this would pass on the
    // attribute check and prove nothing about reading the label.
    const input = document.createElement('input');
    input.type = 'text';
    input.id = 'field-7';
    input.value = 'whatever';
    const label = document.createElement('label');
    label.setAttribute('for', 'field-7');
    label.textContent = 'Bot Token';
    document.body.append(label, input);
    expect(state(input, { includeState: true, accessibleNames: true })).toMatchObject({ redacted: true });
  });

  it('redacts values shaped like known credentials whatever the field is called', () => {
    for (const secret of [
      'sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789',
      'sk-proj-9aBcDeFgHiJkLmNoPqRsTuVwXyZ012345',
      'xoxb-1234567890-1234567890123-AbCdEfGhIjKlMnOpQrStUvWx',
      'ghp_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789',
      'AIzaSyA1bCdEfGhIjKlMnOpQrStUvWxYz0123456',
      '8012345678:AAHrEaLtOkEnVaLuEnOtApLaCeHoLdEr01',
    ]) {
      const el = document.createElement('input');
      el.value = secret;
      document.body.appendChild(el);
      expect(state(el), `should redact ${secret.slice(0, 12)}...`).toMatchObject({ redacted: true });
    }
  });

  it('redacts a SHORT lowercase key that only the prefix list can recognise', () => {
    // Every value in the test above also satisfies the generic length/case/digit rule,
    // so deleting the prefix list left that suite green -- caught by a mutation run,
    // not by reading. This one is 21 chars with no uppercase and no digit: the generic
    // rule cannot see it, and only the `sk-` prefix can.
    const el = document.createElement('input');
    el.value = 'sk-abcdefghijklmnopqr';
    document.body.appendChild(el);
    expect(state(el)).toMatchObject({ redacted: true });
  });

  it('redacts a credential with no recognisable prefix, on shape alone', () => {
    // The mirror of the test above: deleting the generic rule left the suite green
    // because every example carried a known prefix. This one carries none.
    const el = document.createElement('input');
    el.value = 'Zk3Qm9RtVbNx7LpWs2YdHc5FgJu8AeTi';
    document.body.appendChild(el);
    expect(state(el)).toMatchObject({ redacted: true });
  });

  it('leaves ordinary values alone -- the shape rule is not a blanket on long strings', () => {
    for (const ordinary of [
      '10',
      String.raw`E:\PROJECTS\exsecai\scripts\dashboard\client`,
      'https://api.example.com/v1/things/list',
      'a fairly long sentence typed into a free text box',
      'draft, test, demo',
      // Upper AND lower AND digit AND no whitespace, but only 20 characters -- a
      // filename, not a credential. Without this the 32-char floor is untested and
      // could be loosened to 8 without a single test noticing.
      'Report2024Final.docx',
      // 43 chars with upper, lower and digits -- everything a credential has EXCEPT
      // that it contains spaces. Without this the no-whitespace requirement is
      // untested and a sentence typed into any text box gets hidden as a secret.
      'Meeting notes for Q3 2026 with Alice and Bob',
    ]) {
      const el = document.createElement('input');
      el.value = ordinary;
      document.body.appendChild(el);
      expect(state(el), `should NOT redact ${ordinary}`).toMatchObject({ value: ordinary });
    }
  });
});

/**
 * ADMITTING DISABLED CONTROLS. `dom_tree.js:840` is `if (element.disabled) return false`
 * inside the interactivity check, with `readOnly` at :845, an explicit
 * `disabled`/`readonly` attribute check at :808 and a `not-allowed`/`wait` cursor rule
 * at :758. A greyed-out control is therefore never interactive, never gets a
 * highlightIndex, and never reaches the serializer -- so `state.disabled` was dead code
 * and "why is this button greyed out", the use case this block is most valuable for,
 * was structurally impossible. Measured across six real routes: ZERO disabled elements
 * in any capture, including /settings with 231 controls.
 *
 * `interactiveWhitelist` is consulted FIRST (dom_tree.js:716, `return true`), ahead of
 * every one of those checks, so handing it the disabled controls admits them.
 */
describe('collectDisabledControls', () => {
  function mk(tag: string, apply: (el: HTMLElement) => void) {
    const el = document.createElement(tag);
    apply(el);
    document.body.appendChild(el);
    return el;
  }

  it('collects disabled, readonly and aria-disabled controls', () => {
    const off = mk('button', (e) => { (e as HTMLButtonElement).disabled = true; });
    const ro = mk('input', (e) => { (e as HTMLInputElement).readOnly = true; });
    const aria = mk('div', (e) => { e.setAttribute('role', 'button'); e.setAttribute('aria-disabled', 'true'); });
    const found = collectDisabledControls(document);
    expect(found).toContain(off);
    expect(found).toContain(ro);
    expect(found).toContain(aria);
  });

  it('ignores controls that are usable', () => {
    const ok = mk('button', () => {});
    const ariaFalse = mk('button', (e) => e.setAttribute('aria-disabled', 'false'));
    const found = collectDisabledControls(document);
    expect(found).not.toContain(ok);
    expect(found).not.toContain(ariaFalse);
  });

  it('is bounded, because the whitelist is scanned with Array.includes per node', () => {
    for (let i = 0; i < 250; i++) mk('button', (e) => { (e as HTMLButtonElement).disabled = true; });
    expect(collectDisabledControls(document).length).toBeLessThanOrEqual(120);
  });
});

describe('dehydratePage -- includeDisabled', () => {
  it('hands the disabled controls to interactiveWhitelist only when asked', async () => {
    const off = document.createElement('button');
    off.disabled = true;
    document.body.appendChild(off);

    let seen: DomTreeArgs | null = null;
    const fake = (args: DomTreeArgs) => { seen = args; return { rootId: '0', map: {} }; };

    await dehydratePage({ importer: async () => ({ default: fake }) });
    expect(seen!.interactiveWhitelist).toEqual([]);

    await dehydratePage({ includeDisabled: true, importer: async () => ({ default: fake }) });
    expect(seen!.interactiveWhitelist).toContain(off);
  });
});

describe('serializeDomMap -- readonly', () => {
  it('reports a readonly field as readonly, which is a different answer from disabled', () => {
    const el = document.createElement('input');
    el.readOnly = true;
    el.value = 'locked';
    const s = serializeDomMap(
      { '0': elNode(el, { isInteractive: true, highlightIndex: 0 }) }, { includeState: true },
    ).elements[0].state;
    expect(s).toMatchObject({ readOnly: true, value: 'locked' });
    expect(s?.disabled).toBeUndefined();
  });
});

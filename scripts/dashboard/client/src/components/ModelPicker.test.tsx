// @vitest-environment jsdom
/**
 * The picker's "no pin" state has to say WHICH model that means.
 *
 * "Default" alone is unreadable in the one situation that matters: after a reset
 * that may or may not have worked, a successful reset and a silently failed one
 * look identical. The council already solved this in its own cascade
 * (CouncilDeliberation passes a resolved label); this is the same idea inside
 * ModelPicker so every caller that knows its default can name it.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import ModelPicker from './ModelPicker';
import { placeDropdown } from './modelPickerPlacement';
import type { ModelInfo } from '../lib/types';

const MODELS: ModelInfo[] = [
  { provider: 'zen_bridge', id: 'big-pickle', name: 'Big Pickle', api: 'openai', reasoning: false },
  { provider: 'llama-swap', id: 'ornith', name: 'Ornith 9B', api: 'openai', reasoning: false },
];

afterEach(cleanup);

describe('ModelPicker default labelling', () => {
  it('names the default model on the trigger when nothing is pinned', () => {
    render(
      <ModelPicker
        value={null}
        onChange={() => {}}
        models={MODELS}
        defaultSpec="zen_bridge/big-pickle"
      />,
    );

    expect(screen.getByRole('button').textContent).toContain('Big Pickle');
  });

  it('names it on the global-default row too', () => {
    render(
      <ModelPicker
        value={null}
        onChange={() => {}}
        models={MODELS}
        placeholder="Use global default"
        defaultSpec="zen_bridge/big-pickle"
      />,
    );
    fireEvent.click(screen.getByRole('button'));

    // Two now carry that name -- the closed-state trigger and the row inside the
    // open list -- and both should name the model, which is the point.
    const labelled = screen.getAllByRole('button', { name: /use global default/i });
    expect(labelled.length).toBeGreaterThanOrEqual(2);
    for (const el of labelled) expect(el.textContent).toContain('Big Pickle');
  });

  // A default the catalog does not carry still says something useful -- the raw
  // spec beats the word "Default", and inventing a name would be worse than both.
  it('falls back to the raw spec when the default is not in the catalog', () => {
    render(
      <ModelPicker value={null} onChange={() => {}} models={MODELS} defaultSpec="ghost/model" />,
    );

    expect(screen.getByRole('button').textContent).toContain('ghost/model');
  });

  it('says only the placeholder when the caller does not know its default', () => {
    render(
      <ModelPicker value={null} onChange={() => {}} models={MODELS} placeholder="Use global default" />,
    );

    expect(screen.getByRole('button').textContent).toContain('Use global default');
    expect(screen.getByRole('button').textContent).not.toContain('Big Pickle');
  });

  it('shows the pinned model, not the default, when one IS pinned', () => {
    render(
      <ModelPicker
        value="llama-swap/ornith"
        onChange={() => {}}
        models={MODELS}
        defaultSpec="zen_bridge/big-pickle"
      />,
    );

    const label = screen.getByRole('button').textContent || '';
    expect(label).toContain('Ornith 9B');
    expect(label).not.toContain('Big Pickle');
  });
});

/**
 * The list is `position: fixed`, so a placement that lands past the bottom edge
 * cannot be scrolled to -- it is simply gone. Measured on an iPhone 13 viewport
 * (390x664) before this existed: opening the picker from the chat's mobile
 * bottom sheet put the panel at y=636 with height 323, and ZERO of its 20 model
 * rows were on screen. Settings failed the same way whenever the trigger sat in
 * the lower half of the page.
 *
 * jsdom has no layout, so the arithmetic is a pure function and is tested as
 * one; the browser half is `test/manual/model-picker-mobile.mjs`.
 */
describe('placeDropdown', () => {
  const DESKTOP = { width: 1440, height: 900 };
  const PHONE = { width: 390, height: 664 };

  function fits(p: ReturnType<typeof placeDropdown>, vp: { width: number; height: number }) {
    const top = p.top ?? vp.height - (p.bottom ?? 0) - p.maxHeight;
    return top >= 0 && top + p.maxHeight <= vp.height && p.left >= 0 && p.left + p.width <= vp.width;
  }

  it('hangs below the trigger when there is room', () => {
    const p = placeDropdown({ top: 100, bottom: 132, left: 200 }, DESKTOP);

    expect(p.top).toBe(136);
    expect(p.bottom).toBeUndefined();
    expect(p.width).toBe(320);
    expect(p.left).toBe(200);
    expect(fits(p, DESKTOP)).toBe(true);
  });

  // The measured phone case: the bottom sheet puts the trigger 32px off the
  // bottom edge, so "below" is the one direction that cannot work.
  it('flips above the trigger when below is cramped', () => {
    const p = placeDropdown({ top: 600, bottom: 632, left: 16 }, PHONE);

    expect(p.top).toBeUndefined();
    expect(p.bottom).toBe(68); // viewport height - trigger top + gap
    expect(p.maxHeight).toBeGreaterThan(200);
    expect(fits(p, PHONE)).toBe(true);
  });

  it('never exceeds the space it was given, in either direction', () => {
    // Squeezed from both sides: 300px viewport, trigger dead centre.
    const vp = { width: 390, height: 300 };
    const below = placeDropdown({ top: 120, bottom: 152, left: 16 }, vp);
    expect(fits(below, vp)).toBe(true);

    const above = placeDropdown({ top: 180, bottom: 212, left: 16 }, vp);
    expect(fits(above, vp)).toBe(true);
  });

  it('clamps width and left edge to a narrow viewport', () => {
    const vp = { width: 320, height: 664 };
    const p = placeDropdown({ top: 100, bottom: 132, left: 300 }, vp);

    expect(p.width).toBe(304); // 320 - 8px margin a side
    expect(p.left).toBe(8);
    expect(fits(p, vp)).toBe(true);
  });

  // A trigger scrolled off the top still has to produce a drawable box rather
  // than a negative height, which renders as nothing at all.
  it('does not produce a negative height when the trigger is off-screen', () => {
    const p = placeDropdown({ top: -400, bottom: -368, left: 16 }, PHONE);

    expect(p.maxHeight).toBeGreaterThan(0);
    expect(fits(p, PHONE)).toBe(true);
  });
});

// Design system rule H2 (docs/design/DESIGN-SYSTEM.md section 8): every control
// is 44px on a finger; a mouse keeps today's density. The classes are the
// contract -- jsdom has no pointer media query, the touch gate measures pixels.
describe('ModelPicker touch targets', () => {
  const cls = (el: Element) => (el.getAttribute('class') ?? '').split(/\s+/);

  it('trigger keeps h-8 for a mouse and is 44px with a square hit layer on touch', () => {
    render(<ModelPicker value={null} onChange={() => {}} models={MODELS} />);
    expect(cls(screen.getByRole('button'))).toEqual(expect.arrayContaining([
      'h-8', 'coarse:min-h-11', 'relative', 'before:absolute', 'before:-inset-px',
    ]));
  });

  it('compact trigger keeps h-7 for a mouse and is 44px on touch', () => {
    render(<ModelPicker value={null} onChange={() => {}} models={MODELS} compact />);
    expect(cls(screen.getByRole('button'))).toEqual(expect.arrayContaining(['h-7', 'coarse:min-h-11']));
  });

  it('every row of the open list is 44px on touch and the search box is 16px', () => {
    const picks: (string | null)[] = [];
    render(<ModelPicker value="llama-swap/ornith" onChange={v => picks.push(v)} models={MODELS} />);
    fireEvent.click(screen.getByRole('button'));

    const search = screen.getByRole('textbox', { name: 'Search models' });
    expect(cls(search)).toEqual(expect.arrayContaining(['text-xs', 'coarse:text-lead']));

    const clear = screen.getByRole('button', { name: 'Clear selection' });
    expect(cls(clear)).toEqual(expect.arrayContaining(['coarse:min-w-11', 'coarse:min-h-11']));

    // The trigger reads "llama-swap/Ornith 9B", so match the list rows exactly.
    const rows = [
      screen.getByRole('button', { name: 'Use global default' }),
      screen.getByRole('button', { name: 'llama-swap (1)' }),
      screen.getByRole('button', { name: /^Ornith 9B/ }),
    ];
    for (const r of rows) expect(cls(r)).toContain('coarse:min-h-11');

    // Selecting still reports the same spec and closes.
    fireEvent.click(screen.getByRole('button', { name: /^Ornith 9B/ }));
    expect(picks).toEqual(['llama-swap/ornith']);
    expect(screen.queryByRole('textbox')).toBeNull();
  });
});

// CHAT-06 (calm fixes, 2026-10-27): Escape did nothing while the caret sat in the
// search box, and only an outside click closed the list.
describe('ModelPicker dismissal', () => {
  it('Escape in the search box closes the list and gives the caret back to the trigger', () => {
    render(<ModelPicker value={null} onChange={() => {}} models={MODELS} />);
    const trigger = screen.getByRole('button');
    fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    const search = screen.getByRole('textbox', { name: 'Search models' });
    fireEvent.keyDown(search, { key: 'Escape' });
    expect(screen.queryByRole('textbox', { name: 'Search models' })).toBeNull();
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(trigger);
  });

  it('an Escape it handled does not reach a window listener (a sheet or panel behind it stays open)', () => {
    let reached = 0;
    const onKey = () => { reached += 1; };
    window.addEventListener('keydown', onKey);
    try {
      render(<ModelPicker value={null} onChange={() => {}} models={MODELS} />);
      fireEvent.click(screen.getByRole('button'));
      fireEvent.keyDown(screen.getByRole('textbox', { name: 'Search models' }), { key: 'Escape' });
      expect(reached).toBe(0);
    } finally {
      window.removeEventListener('keydown', onKey);
    }
  });

  it('a second press on the trigger closes the list (the backdrop over it closes too)', () => {
    render(<ModelPicker value={null} onChange={() => {}} models={MODELS} />);
    const trigger = screen.getByRole('button');
    fireEvent.click(trigger);
    // In a browser the backdrop covers the trigger, so that is what the press lands on.
    const backdrop = document.querySelector('[data-model-picker-backdrop]') as HTMLElement;
    fireEvent.click(backdrop);
    expect(screen.queryByRole('textbox', { name: 'Search models' })).toBeNull();
    fireEvent.click(trigger);
    expect(screen.getByRole('textbox', { name: 'Search models' })).toBeTruthy();
    fireEvent.click(trigger);
    expect(screen.queryByRole('textbox', { name: 'Search models' })).toBeNull();
  });
});

// CHAT-13: inside a phone sheet the list is the sheet's content, not a popover
// floating over it.
describe('ModelPicker inline (in a sheet)', () => {
  it('draws the search and the rows with no trigger and no portal, and picking reports the spec', () => {
    const picks: (string | null)[] = [];
    const { container } = render(<ModelPicker value={null} onChange={(v) => picks.push(v)} models={MODELS} inline />);
    expect(container.querySelector('[aria-haspopup]')).toBeNull();
    expect(container.contains(screen.getByRole('textbox', { name: 'Search models' }))).toBe(true);
    // The first provider (sorted) is open; llama-swap sorts before zen_bridge.
    fireEvent.click(screen.getByRole('button', { name: /^Ornith 9B/ }));
    expect(picks).toEqual(['llama-swap/ornith']);
  });
});

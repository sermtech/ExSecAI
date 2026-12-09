// @vitest-environment jsdom
/**
 * Where a dictated payload lands.
 *
 * The destination is "whatever chat is on screen", which no surface can decide
 * for itself -- so surfaces OFFER their composer to ChatViewContext and the
 * context picks. The rule this suite exists to hold: a `view` action switches
 * the window and THEN seeds, so the payload must land in the chat being entered
 * rather than the one being left. That is a call-time read of the displayed
 * key, and a captured value would get it exactly backwards.
 *
 * A registration rather than a piece of state, for the same reason
 * `noteViewActivity` is one: state would need an effect to watch it and a
 * setState inside that effect, which is a real lint error in this tree.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react';
import { ChatViewProvider } from '../contexts/ChatViewContext';
import { useChatView } from './useChatView';
import { useComposerSeed, appendSpoken, spliceSpoken, useSpokenComposerInsert, useComposerPreview } from './useComposerSeed';
import { MAIN_CHAT_VIEW_KEY } from '../lib/chatViewModel';

afterEach(cleanup);

/** A stand-in chat surface that offers its composer under one view key. */
function Surface({ viewKey, label }: { viewKey: string; label: string }) {
  const [text, setText] = React.useState('');
  const append = React.useCallback((s: string) => setText((p) => appendSpoken(p, s)), []);
  useComposerSeed(viewKey, append);
  return <div data-testid={`composer-${label}`}>{text}</div>;
}

/** Drives the context the way the delivery layer does. */
function Driver() {
  const { setView, seedDisplayedComposer } = useChatView();
  return (
    <div>
      <button data-testid="to-agent" onClick={() => setView({ kind: 'agent', workspaceId: 'fw-work' })}>a</button>
      <button data-testid="to-main" onClick={() => setView({ kind: 'main' })}>m</button>
      <button data-testid="seed" onClick={() => seedDisplayedComposer('buy milk')}>s</button>
      {/* The view action's exact order: switch, then seed, in ONE handler. */}
      <button
        data-testid="switch-then-seed"
        onClick={() => {
          setView({ kind: 'agent', workspaceId: 'fw-work' });
          seedDisplayedComposer('check the deploy');
        }}
      >x</button>
    </div>
  );
}

import React from 'react';

function mount() {
  return render(
    <ChatViewProvider>
      <Driver />
      <Surface viewKey={MAIN_CHAT_VIEW_KEY} label="main" />
      <Surface viewKey="fw-work" label="work" />
    </ChatViewProvider>,
  );
}

describe('seeding the displayed composer', () => {
  it('lands in the MAIN composer while the main chat is displayed', () => {
    mount();
    fireEvent.click(screen.getByTestId('seed'));
    expect(screen.getByTestId('composer-main').textContent).toBe('buy milk');
    expect(screen.getByTestId('composer-work').textContent).toBe('');
  });

  it('lands in the AGENT composer once the view has moved there', () => {
    mount();
    fireEvent.click(screen.getByTestId('to-agent'));
    fireEvent.click(screen.getByTestId('seed'));
    expect(screen.getByTestId('composer-work').textContent).toBe('buy milk');
    expect(screen.getByTestId('composer-main').textContent).toBe('');
  });

  it('SWITCH THEN SEED in one tick lands in the view being ENTERED', () => {
    // The `view` action's whole shape. If the displayed key were captured
    // rather than read at call time, this would put the payload in the chat the
    // user just left -- silently, and in a composer they are no longer looking
    // at.
    mount();
    fireEvent.click(screen.getByTestId('switch-then-seed'));
    expect(screen.getByTestId('composer-work').textContent).toBe('check the deploy');
    expect(screen.getByTestId('composer-main').textContent).toBe('');
  });

  it('APPENDS rather than replaces, so a second dictation keeps the first', () => {
    mount();
    fireEvent.click(screen.getByTestId('seed'));
    fireEvent.click(screen.getByTestId('seed'));
    expect(screen.getByTestId('composer-main').textContent).toBe('buy milk buy milk');
  });

  it('ACCEPTS a seed for an unmounted view and holds it for the registration', () => {
    // The old contract returned false here and the caller could do nothing
    // with it -- which in the real app meant the words were simply gone (the
    // 2026-08-27 case D drop). Accepted-and-held is the contract now: true
    // means the words are SAFE, and the delivery-across-a-switch test above is
    // what proves "held" ends in "delivered".
    const seen: boolean[] = [];
    function Lonely() {
      const { setView, seedDisplayedComposer } = useChatView();
      return (
        <button
          data-testid="go"
          onClick={() => {
            setView({ kind: 'agent', workspaceId: 'fw-nobody' });
            seen.push(seedDisplayedComposer('hello'));
          }}
        >g</button>
      );
    }
    render(<ChatViewProvider><Lonely /></ChatViewProvider>);
    fireEvent.click(screen.getByTestId('go'));
    expect(seen).toEqual([true]);
  });

  it('still reports FALSE for empty text -- there is nothing to hold', () => {
    const seen: boolean[] = [];
    function Probe() {
      const { seedDisplayedComposer } = useChatView();
      return <button data-testid="go" onClick={() => seen.push(seedDisplayedComposer(''))}>g</button>;
    }
    render(<ChatViewProvider><Probe /></ChatViewProvider>);
    fireEvent.click(screen.getByTestId('go'));
    expect(seen).toEqual([false]);
  });

  it('DELIVERS ACROSS A VIEW SWITCH when only one composer exists at a time', () => {
    // THE REAL APP'S SHAPE, which the fixture above cannot represent: measured
    // live, document.querySelectorAll('textarea').length === 1 -- the entering
    // surface mounts only AFTER the switch commits, so its appender is NOT
    // registered when the delivery layer seeds in the same tick. The static
    // two-surface fixture above stays green through exactly the bug this
    // catches (case D, 2026-08-27: 19 chars reached no composer).
    function OneSurfaceApp() {
      const { view } = useChatView();
      return view.kind === 'agent'
        ? <Surface viewKey={view.workspaceId} label="work" />
        : <Surface viewKey={MAIN_CHAT_VIEW_KEY} label="main" />;
    }
    render(
      <ChatViewProvider>
        <Driver />
        <OneSurfaceApp />
      </ChatViewProvider>,
    );
    // The view action's exact order: switch, then seed, one handler, one tick.
    fireEvent.click(screen.getByTestId('switch-then-seed'));
    // The entering surface has now mounted and registered; the seed must be
    // waiting for it rather than gone.
    expect(screen.getByTestId('composer-work').textContent).toBe('check the deploy');
  });

  it('DROPS a stale pending seed instead of ambushing a much later mount', () => {
    // The pending seed exists to bridge ONE render gap (milliseconds). A seed
    // that sat for a minute belongs to a moment the user has moved on from, and
    // popping it into a composer they open later would read as haunted text.
    vi.useFakeTimers();
    try {
      function LateApp() {
        const { seedDisplayedComposer } = useChatView();
        const [mounted, setMounted] = React.useState(false);
        return (
          <div>
            <button data-testid="seed-unmounted" onClick={() => seedDisplayedComposer('old words')}>s</button>
            <button data-testid="mount-late" onClick={() => setMounted(true)}>m</button>
            {mounted ? <Surface viewKey={MAIN_CHAT_VIEW_KEY} label="main" /> : null}
          </div>
        );
      }
      render(<ChatViewProvider><LateApp /></ChatViewProvider>);
      fireEvent.click(screen.getByTestId('seed-unmounted'));
      // Long after any render gap a seed could honestly be bridging.
      act(() => { vi.advanceTimersByTime(60_000); });
      fireEvent.click(screen.getByTestId('mount-late'));
      expect(screen.getByTestId('composer-main').textContent).toBe('');
    } finally {
      vi.useRealTimers();
    }
  });

  it('an unmounted surface stops receiving, and a remount takes over cleanly', () => {
    function Toggling() {
      const [on, setOn] = React.useState(true);
      return (
        <>
          <button data-testid="toggle" onClick={() => setOn((v) => !v)}>t</button>
          {on ? <Surface viewKey={MAIN_CHAT_VIEW_KEY} label="main" /> : null}
        </>
      );
    }
    const seen: boolean[] = [];
    function Probe() {
      const { seedDisplayedComposer } = useChatView();
      return <button data-testid="seed" onClick={() => seen.push(seedDisplayedComposer('x'))}>s</button>;
    }
    render(<ChatViewProvider><Probe /><Toggling /></ChatViewProvider>);

    fireEvent.click(screen.getByTestId('seed'));
    act(() => { fireEvent.click(screen.getByTestId('toggle')); });
    // With the surface gone the seed is HELD rather than refused...
    fireEvent.click(screen.getByTestId('seed'));
    expect(seen).toEqual([true, true]);
    // ...and the remount collects it, so the words survive the gap. (The
    // remounted surface starts from fresh state, so only the held seed shows.)
    act(() => { fireEvent.click(screen.getByTestId('toggle')); });
    expect(screen.getByTestId('composer-main').textContent).toBe('x');
  });
});

describe('appendSpoken', () => {
  it('joins with exactly one space and leaves no trailing space', () => {
    // A trailing space is invisible and becomes a double on the next dictation.
    expect(appendSpoken('note:', 'buy milk')).toBe('note: buy milk');
    expect(appendSpoken('note: ', 'buy milk')).toBe('note: buy milk');
    expect(appendSpoken('', 'buy milk')).toBe('buy milk');
  });

  it('leaves the composer alone when the spoken text is blank', () => {
    expect(appendSpoken('note:', '   ')).toBe('note:');
  });
});

describe('spliceSpoken', () => {
  // Dictating into the MIDDLE of what you already typed. The join has to work on
  // BOTH sides of the caret, which is the whole difference from appendSpoken --
  // that one only ever had a left-hand neighbour.
  it('inserts at the caret and spaces both sides', () => {
    expect(spliceSpoken('shopping:and bread', 'buy milk', 9))
      .toEqual({ text: 'shopping: buy milk and bread', caret: 18 });
  });

  it('adds no second space when the caret already sits beside one', () => {
    // A double space is invisible on screen and survives into whatever the text
    // is eventually sent to.
    expect(spliceSpoken('shopping: and bread', 'buy milk', 10))
      .toEqual({ text: 'shopping: buy milk and bread', caret: 18 });
  });

  it('adds no leading space at position 0', () => {
    expect(spliceSpoken('and bread', 'buy milk', 0))
      .toEqual({ text: 'buy milk and bread', caret: 8 });
  });

  it('degenerates to an append at the end of the text', () => {
    // The caret at the end is the ordinary case, and it must produce EXACTLY
    // what appendSpoken produces -- otherwise the same dictation would join two
    // different ways depending on a focus state the user cannot see.
    const existing = 'shopping:';
    expect(spliceSpoken(existing, 'buy milk', existing.length).text)
      .toBe(appendSpoken(existing, 'buy milk'));
  });

  it('is a no-op on blank spoken text, and leaves the caret alone', () => {
    expect(spliceSpoken('note:', '   ', 3)).toEqual({ text: 'note:', caret: 3 });
  });

  it('reports the caret immediately after the words it inserted', () => {
    // So the next thing typed continues the dictated phrase rather than landing
    // at the end of a sentence the user was in the middle of.
    const { text, caret } = spliceSpoken('a c', 'b', 2);
    expect(text).toBe('a b c');
    expect(text.slice(0, caret)).toBe('a b');
  });

  it('clamps a caret outside the text rather than producing a hole', () => {
    // selectionStart cannot normally exceed the value length, but the composer
    // is controlled and a stale read is cheap to defend against.
    expect(spliceSpoken('abc', 'x', 99).text).toBe('abc x');
    expect(spliceSpoken('abc', 'x', -5).text).toBe('x abc');
  });
});

/**
 * A surface with a REAL textarea, unlike `Surface` above.
 *
 * That distinction is the point. The original fixture renders a `<div>` and has
 * no caret and no focus at all, so it can only ever exercise the append branch
 * -- it would stay green through a completely broken splice and prove nothing
 * about it.
 */
function TextSurface({ viewKey, initial = '' }: { viewKey: string; initial?: string }) {
  const [text, setText] = React.useState(initial);
  const ref = React.useRef<HTMLTextAreaElement>(null);
  const append = useSpokenComposerInsert(ref, setText);
  useComposerSeed(viewKey, append);
  return <textarea data-testid="ta" ref={ref} value={text} onChange={(e) => setText(e.target.value)} />;
}

describe('dictating into a focused composer', () => {
  const mountText = (initial: string) => render(
    <ChatViewProvider>
      <TextSurface viewKey={MAIN_CHAT_VIEW_KEY} initial={initial} />
      <Driver />
    </ChatViewProvider>,
  );

  it('SPLICES at the caret when the composer has focus', () => {
    mountText('shopping: and bread');
    const ta = screen.getByTestId('ta') as HTMLTextAreaElement;
    ta.focus();
    ta.setSelectionRange(10, 10);
    fireEvent.click(screen.getByTestId('seed'));
    expect(ta.value).toBe('shopping: buy milk and bread');
  });

  it('APPENDS when the composer does NOT have focus', () => {
    // Today's behaviour, byte for byte. Hands-free from across the room is the
    // ordinary case and nothing is focused then; a caret read in that state is
    // whatever position the field happens to hold, which is not a decision the
    // user made.
    mountText('shopping: and bread');
    const ta = screen.getByTestId('ta') as HTMLTextAreaElement;
    ta.setSelectionRange(10, 10);
    expect(document.activeElement).not.toBe(ta);
    fireEvent.click(screen.getByTestId('seed'));
    expect(ta.value).toBe('shopping: and bread buy milk');
  });

  it('leaves the DOM caret after the inserted words, not at the end', async () => {
    // Without this the caret jumps to the end of the field and the next thing
    // the user types lands somewhere they did not choose -- which would break
    // the exact workflow the splice exists to serve. Nothing in this client
    // called setSelectionRange before this change.
    mountText('shopping: and bread');
    const ta = screen.getByTestId('ta') as HTMLTextAreaElement;
    ta.focus();
    ta.setSelectionRange(10, 10);
    fireEvent.click(screen.getByTestId('seed'));
    // Awaited properly rather than chained off act(): a promise that settles
    // after the test returns lets cleanup race the next mount, which emptied
    // the document for the test below and looked like a product failure.
    await act(async () => {
      await new Promise((r) => { requestAnimationFrame(() => r(null)); });
    });
    expect(ta.value.slice(0, ta.selectionStart)).toBe('shopping: buy milk');
  });

  it('two dictations still never destroy each other', () => {
    // The anti-destruction rule survives the change: splicing INSERTS, so the
    // first dictation is still there afterwards. This is the property the
    // append rule was chosen for in the first place.
    mountText('');
    const ta = screen.getByTestId('ta') as HTMLTextAreaElement;
    ta.focus();
    fireEvent.click(screen.getByTestId('seed'));
    fireEvent.click(screen.getByTestId('seed'));
    expect(ta.value).toContain('buy milk');
    expect(ta.value.match(/buy milk/g)).toHaveLength(2);
  });
});

// Silence the unused-import warning for the vi import kept for symmetry.
void vi;

// The live preview from a wake turn or desk dictation, collected per surface
// (docs/plans/2026-10-29-live-preview-everywhere.md).
describe('useComposerPreview', () => {
  let drive!: ReturnType<typeof useChatView>;
  function Grab() {
    const value = useChatView();
    React.useEffect(() => { drive = value; });
    return null;
  }
  function PreviewSurface() {
    const ref = React.useRef<HTMLTextAreaElement>(null);
    const preview = useComposerPreview(MAIN_CHAT_VIEW_KEY, ref);
    return (
      <>
        <textarea ref={ref} data-testid="ta" defaultValue="shopping list: and bread" />
        <div data-testid="preview">{preview ? JSON.stringify(preview) : 'none'}</div>
      </>
    );
  }
  const shown = () => screen.getByTestId('preview').textContent;
  const mountIt = () => render(<ChatViewProvider><Grab /><PreviewSurface /></ChatViewProvider>);

  it('unfocused: the preview without a caret (appended)', () => {
    mountIt();
    act(() => drive.previewDisplayedComposer('wake', { text: 'milk', sends: false }));
    expect(JSON.parse(shown()!)).toEqual({ text: 'milk', sends: false, spoken: true });
  });

  it('focused: carries the caret the words will be spliced at', () => {
    mountIt();
    const ta = screen.getByTestId('ta') as HTMLTextAreaElement;
    ta.focus();
    ta.setSelectionRange(15, 15);
    act(() => drive.previewDisplayedComposer('desk', { text: 'milk', sends: false }));
    expect(JSON.parse(shown()!)).toEqual({ text: 'milk', sends: false, spoken: true, at: 15 });
  });

  it('desk wins over wake while both are live, and null clears', () => {
    mountIt();
    act(() => drive.previewDisplayedComposer('wake', { text: 'from wake', sends: true }));
    act(() => drive.previewDisplayedComposer('desk', { text: 'from desk', sends: false }));
    expect(JSON.parse(shown()!).text).toBe('from desk');
    act(() => drive.previewDisplayedComposer('desk', null));
    expect(JSON.parse(shown()!).text).toBe('from wake');
    act(() => drive.previewDisplayedComposer('wake', null));
    expect(shown()).toBe('none');
  });
});

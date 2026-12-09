// @vitest-environment jsdom
/**
 * WHERE A ROUTED WAKE TURN IS DELIVERED.
 *
 * `handleTurn` is the fork: a turn with no target goes to the shared chat
 * socket exactly as it always has, and a turn that ADDRESSED a workspace agent
 * goes to that agent instead. The seam is `deliverToAgent`, supplied by the
 * roster socket host, because the host is a later phase's job and this hook
 * must not mount workspace providers of its own.
 *
 * The rule that shapes the failure path: an addressed turn that cannot be
 * delivered is CANCELLED LOUDLY. It must never fall back to the main chat.
 * Sending a spoken coding instruction to an agent the user did not address --
 * with a different working directory and write powers -- is a worse outcome
 * than losing the turn, and the loss is recoverable because the text is handed
 * back to the composer (design decision 7.1).
 *
 * WHAT THE SECOND ARGUMENT IS: the resolved TABLE ROW, not a destination. The
 * table is one flat phrase -> action list, so the fork is on the TYPE -- a
 * `view` row names a workspace but must send nothing, and flattening it to a
 * target at this boundary would send a turn the user meant only to look with.
 * `'fallback'` is the one type no config row can declare: core emits it when
 * multi mode matched nothing and `routing.unaddressed` is 'current', because a
 * bare null ALSO means single mode and the delivery layer cannot tell those
 * apart -- one goes to chat as it always has, the other to the displayed agent.
 */
import { describe, it, expect, vi } from 'vitest';
import { deliverRoutedTurn, type ClipboardOutcome } from './wakeTurnDelivery';
import { MAIN_CHAT_WORKSPACE_ID } from '../lib/voiceRouting';

const TARGET = { workspaceId: 'fw-work', phrase: 'agent work' };
const MAIN_TARGET = { workspaceId: MAIN_CHAT_WORKSPACE_ID, phrase: 'agent chat' };
/** What the displayed chat resolves to when the fallback asks for it. */
const CURRENT_TARGET = { workspaceId: 'fw-current', phrase: 'agent current' };

// Rows, as the finalize helper hands them over. The callbacks are asserted
// against the bare TARGETs above rather than these, on purpose: the addressed
// path and the fallback path must hand a consumer ONE shape, because the cue
// renderer and the view move cannot branch on which path produced it -- and the
// fallback's shape is fixed by getFallbackTarget, which returns a target.
const ROUTE = { type: 'route', ...TARGET } as const;
const MAIN_ROUTE = { type: 'route', ...MAIN_TARGET } as const;
// No phrase matched, so a fallback carries none.
const FALLBACK = { type: 'fallback', phrase: '' } as const;
// A view row names a workspace and still sends NOTHING, so its target exists
// only to name the destination in the cue and the move -- never to address it.
const VIEW_TARGET = { workspaceId: 'fw-work', phrase: 'switch to work' };
const VIEW = { type: 'view', ...VIEW_TARGET } as const;
// The sentinel is a legal view destination: "go back to the shared chat".
const MAIN_VIEW_TARGET = { workspaceId: MAIN_CHAT_WORKSPACE_ID, phrase: 'switch to chat' };
const MAIN_VIEW = { type: 'view', ...MAIN_VIEW_TARGET } as const;
// A dictate row carries NO workspaceId -- it addresses nobody, which is why its
// delivery reports a null target.
const DICTATE = { type: 'dictate', phrase: 'dictate' } as const;

function makeDeps(overrides = {}) {
  return {
    sendToChat: vi.fn(() => true),
    // A General chat (not Chief) is on screen; the Chief case is wakeTurnDelivery.general.test.ts.
    isGeneralOnScreen: vi.fn(() => true),
    deliverToAgent: vi.fn(async () => true),
    // A ONE-SHOT snapshot of the displayed chat, injected at the Layout call
    // site. It is a function and not a value because routing must never
    // SUBSCRIBE to the view: the view is read once, at delivery, so a view
    // change can never re-run a routing decision.
    getFallbackTarget: vi.fn(() => CURRENT_TARGET),
    // The three send-nothing seams. They are injected for the same reason the
    // socket is: the value of a view or dictate turn is entirely in what it
    // did NOT do, and "nothing was sent" is only assertable against a double.
    switchView: vi.fn(),
    // True is the composer seam's success value: the words landed, or are held
    // for the entering view's composer to collect. The false cases have their
    // own tests, because false means THE WORDS ARE GONE and the fork must say
    // so rather than playing a success cue over a silent drop (case D,
    // 2026-08-27: 19 chars reached no composer and nothing anywhere reported it).
    insertAtComposer: vi.fn(() => true),
    // Three outcomes, not a boolean and not a throw: on the plain-HTTP LAN
    // origin the clipboard API is ABSENT rather than denied, and a user who is
    // told "refused" when the answer is "open the https address" is being sent
    // to debug the wrong thing.
    writeClipboard: vi.fn(async (): Promise<ClipboardOutcome> => 'ok'),
    onClipboard: vi.fn(),
    onCancelled: vi.fn(),
    onDelivered: vi.fn(),
    ...overrides,
  };
}

describe('deliverRoutedTurn', () => {
  it('sends an UNROUTED turn to the chat socket with the voice flag', async () => {
    const deps = makeDeps();
    await deliverRoutedTurn('refactor the parser', null, deps);

    expect(deps.sendToChat).toHaveBeenCalledWith('refactor the parser');
    expect(deps.deliverToAgent).not.toHaveBeenCalled();
    expect(deps.onCancelled).not.toHaveBeenCalled();
    // A null is SINGLE MODE, not an unaddressed multi turn -- core distinguishes
    // them by emitting 'fallback' for the second. Reading the view here would
    // hand a single-mode turn to whatever panel happens to be open.
    expect(deps.getFallbackTarget).not.toHaveBeenCalled();
  });

  it('sends a ROUTED turn to the addressed agent and NOT to chat', async () => {
    const deps = makeDeps();
    await deliverRoutedTurn('refactor the parser', ROUTE, deps);

    expect(deps.deliverToAgent).toHaveBeenCalledWith('fw-work', 'refactor the parser');
    expect(deps.sendToChat).not.toHaveBeenCalled();
    expect(deps.onCancelled).not.toHaveBeenCalled();
  });

  it('CANCELS LOUDLY when no host is mounted -- never falls back to chat', async () => {
    const deps = makeDeps({ deliverToAgent: undefined });
    await deliverRoutedTurn('rm the build dir', ROUTE, deps);

    expect(deps.sendToChat).not.toHaveBeenCalled();
    expect(deps.onCancelled).toHaveBeenCalledTimes(1);
    // The text comes back so the composer can hold it: fail fast, not destroy.
    expect(deps.onCancelled.mock.calls[0][0]).toBe('rm the build dir');
  });

  it('CANCELS LOUDLY when the agent socket refuses delivery', async () => {
    const deps = makeDeps({ deliverToAgent: vi.fn(async () => false) });
    await deliverRoutedTurn('rm the build dir', ROUTE, deps);

    expect(deps.sendToChat).not.toHaveBeenCalled();
    expect(deps.onCancelled).toHaveBeenCalledTimes(1);
    expect(deps.onCancelled.mock.calls[0][1]).toBe('undeliverable');
  });

  it('CANCELS LOUDLY when delivery throws', async () => {
    const deps = makeDeps({
      deliverToAgent: vi.fn(async () => { throw new Error('socket closed'); }),
    });
    await deliverRoutedTurn('rm the build dir', ROUTE, deps);

    expect(deps.sendToChat).not.toHaveBeenCalled();
    expect(deps.onCancelled).toHaveBeenCalledTimes(1);
  });

  it('names the addressed agent in the cancellation, so the user knows which one failed', async () => {
    const deps = makeDeps({ deliverToAgent: vi.fn(async () => false) });
    await deliverRoutedTurn('do the thing', ROUTE, deps);

    expect(deps.onCancelled.mock.calls[0][2]).toEqual(TARGET);
  });

  it('an empty transcript is not delivered anywhere and is not an error', async () => {
    const deps = makeDeps();
    await deliverRoutedTurn('   ', ROUTE, deps);

    expect(deps.deliverToAgent).not.toHaveBeenCalled();
    expect(deps.sendToChat).not.toHaveBeenCalled();
    expect(deps.onCancelled).not.toHaveBeenCalled();
  });

  // The chat window follows a successful delivery (design criterion 9: the
  // chat a voice turn was addressed to becomes the displayed chat). The signal
  // fires HERE, in the pure fork, so the view switch and the 'sent' cue both
  // hang off the same delivery fact and cannot disagree with it.
  it('reports a successful agent delivery through onDelivered', async () => {
    const deps = makeDeps({ onDelivered: vi.fn() });
    await deliverRoutedTurn('refactor the parser', ROUTE, deps);

    expect(deps.onDelivered).toHaveBeenCalledTimes(1);
    expect(deps.onDelivered).toHaveBeenCalledWith(TARGET, 'sent');
  });

  it('does NOT report onDelivered for an unrouted chat turn -- the view follows ADDRESSING', async () => {
    const deps = makeDeps({ onDelivered: vi.fn() });
    await deliverRoutedTurn('what time is it', null, deps);

    expect(deps.sendToChat).toHaveBeenCalled();
    expect(deps.onDelivered).not.toHaveBeenCalled();
    expect(deps.getFallbackTarget).not.toHaveBeenCalled();
  });

  it('does NOT report onDelivered on a failed delivery -- a view switch would claim it landed', async () => {
    const deps = makeDeps({ deliverToAgent: vi.fn(async () => false), onDelivered: vi.fn() });
    await deliverRoutedTurn('do the thing', ROUTE, deps);

    expect(deps.onDelivered).not.toHaveBeenCalled();
    expect(deps.onCancelled).toHaveBeenCalledTimes(1);
  });

  // The main-chat sentinel: an ADDRESSED turn whose destination is the shared
  // chat panel. It rides the chat-socket path (which carries the per-turn
  // phoenix flag at the call site) and never touches the workspace-agent seam
  // -- there is no workspace agent behind the id.
  describe('the main-chat sentinel', () => {
    it('sends a sentinel-addressed turn to the chat socket and NOT to deliverToAgent', async () => {
      const deps = makeDeps();
      await deliverRoutedTurn('what time is it', MAIN_ROUTE, deps);

      expect(deps.sendToChat).toHaveBeenCalledWith('what time is it');
      expect(deps.deliverToAgent).not.toHaveBeenCalled();
      expect(deps.onCancelled).not.toHaveBeenCalled();
    });

    it('reports the sentinel delivery through onDelivered -- the view follows the address home', async () => {
      const deps = makeDeps();
      await deliverRoutedTurn('what time is it', MAIN_ROUTE, deps);

      expect(deps.onDelivered).toHaveBeenCalledTimes(1);
      expect(deps.onDelivered).toHaveBeenCalledWith(MAIN_TARGET, 'sent');
    });

    it('does not cancel a sentinel turn when no roster host is mounted -- the chat socket is always there', async () => {
      // no_host means "the workspace-agent seam is absent"; the sentinel never
      // needed it, so the turn must still land in the chat.
      const deps = makeDeps({ deliverToAgent: undefined });
      await deliverRoutedTurn('what time is it', MAIN_ROUTE, deps);

      expect(deps.sendToChat).toHaveBeenCalledWith('what time is it');
      expect(deps.onCancelled).not.toHaveBeenCalled();
    });
  });

  // THE UNADDRESSED FALLBACK (design section 2A). A wake turn that named nobody
  // used to be lost. It now goes to the chat the user is looking at, which
  // inverts the standing "the view follows voice, never the reverse" contract
  // on purpose. What keeps the inversion from becoming a loop is that the view
  // arrives as a one-shot injected snapshot, and that the destination IS the
  // current view -- so the onDelivered view-move is a fixed point.
  //
  // What it costs, stated because it is a real loss: a MISHEARD head phrase no
  // longer cancels, the whole instruction lands on whoever was displayed, and
  // there is no undo. The only defence is that a fallback SOUNDS different, so
  // these tests treat the 'sentFallback' kind as load-bearing rather than
  // cosmetic -- it is the entire detection mechanism.
  describe('the unaddressed fallback', () => {
    it('delivers a fallback turn to the DISPLAYED agent', async () => {
      const deps = makeDeps();
      await deliverRoutedTurn('check the deploy', FALLBACK, deps);

      expect(deps.getFallbackTarget).toHaveBeenCalledTimes(1);
      expect(deps.deliverToAgent).toHaveBeenCalledWith('fw-current', 'check the deploy');
      expect(deps.sendToChat).not.toHaveBeenCalled();
      expect(deps.onCancelled).not.toHaveBeenCalled();
    });

    it('reports a fallback as sentFallback and NEVER as an addressed send', async () => {
      // The kind is the whole defence against the misheard-phrase hazard: the
      // user hears "No address -- sent to work" instead of a confirmation, and
      // that difference is what buys the seconds to open the panel and steer.
      // Reporting 'sent' here would make a misroute sound like an intention.
      const deps = makeDeps();
      await deliverRoutedTurn('check the deploy', FALLBACK, deps);

      expect(deps.onDelivered).toHaveBeenCalledTimes(1);
      expect(deps.onDelivered).toHaveBeenCalledWith(CURRENT_TARGET, 'sentFallback');
    });

    it('sends a fallback to the MAIN CHAT through the chat socket, never the agent seam', async () => {
      // The displayed view can be the shared chat, and there is no agent behind
      // the sentinel id -- handing it to deliverToAgent would cancel a turn
      // whose destination was mounted the whole time.
      const deps = makeDeps({ getFallbackTarget: vi.fn(() => MAIN_TARGET) });
      await deliverRoutedTurn('what time is it', FALLBACK, deps);

      expect(deps.sendToChat).toHaveBeenCalledWith('what time is it');
      expect(deps.deliverToAgent).not.toHaveBeenCalled();
      expect(deps.onCancelled).not.toHaveBeenCalled();
      expect(deps.onDelivered).toHaveBeenCalledWith(MAIN_TARGET, 'sentFallback');
    });

    it('CANCELS LOUDLY when the fallback agent refuses -- and does NOT retry the main chat', async () => {
      // No cascade. A second guess after a first guess failed would put a
      // spoken instruction somewhere the user neither addressed nor was
      // looking at, which is the exact harm the whole no-fallback rule for
      // ADDRESSED turns exists to prevent.
      const deps = makeDeps({ deliverToAgent: vi.fn(async () => false) });
      await deliverRoutedTurn('rm the build dir', FALLBACK, deps);

      expect(deps.sendToChat).not.toHaveBeenCalled();
      expect(deps.onDelivered).not.toHaveBeenCalled();
      expect(deps.onCancelled).toHaveBeenCalledTimes(1);
      expect(deps.onCancelled.mock.calls[0][0]).toBe('rm the build dir');
      expect(deps.onCancelled.mock.calls[0][1]).toBe('undeliverable');
      // Named, so the error says which chat could not take it -- a fallback
      // carries no phrase of its own, so the target is the only name there is.
      expect(deps.onCancelled.mock.calls[0][2]).toEqual(CURRENT_TARGET);
    });

    it('CANCELS LOUDLY when the fallback delivery throws, and does not retry the main chat', async () => {
      const deps = makeDeps({
        deliverToAgent: vi.fn(async () => { throw new Error('socket closed'); }),
      });
      await deliverRoutedTurn('rm the build dir', FALLBACK, deps);

      expect(deps.sendToChat).not.toHaveBeenCalled();
      expect(deps.onDelivered).not.toHaveBeenCalled();
      expect(deps.onCancelled).toHaveBeenCalledTimes(1);
      expect(deps.onCancelled.mock.calls[0][1]).toBe('undeliverable');
      expect(deps.onCancelled.mock.calls[0][2]).toEqual(CURRENT_TARGET);
    });

    it('CANCELS LOUDLY with no_host when the fallback lands on an unmounted roster', async () => {
      const deps = makeDeps({ deliverToAgent: undefined });
      await deliverRoutedTurn('rm the build dir', FALLBACK, deps);

      expect(deps.getFallbackTarget).toHaveBeenCalledTimes(1);
      expect(deps.sendToChat).not.toHaveBeenCalled();
      expect(deps.onDelivered).not.toHaveBeenCalled();
      expect(deps.onCancelled).toHaveBeenCalledTimes(1);
      expect(deps.onCancelled.mock.calls[0][1]).toBe('no_host');
      expect(deps.onCancelled.mock.calls[0][2]).toEqual(CURRENT_TARGET);
    });

    it('an ADDRESSED route never consults the displayed view', async () => {
      // The proof that the fallback is a NO-MATCH path and nothing else. If the
      // view were read on an addressed turn, a routing decision would depend on
      // what happened to be open, and the head phrase would stop being the one
      // thing that decides where a turn goes.
      const deps = makeDeps();
      await deliverRoutedTurn('refactor the parser', ROUTE, deps);

      expect(deps.getFallbackTarget).not.toHaveBeenCalled();
      expect(deps.deliverToAgent).toHaveBeenCalledWith('fw-work', 'refactor the parser');
      expect(deps.onDelivered).toHaveBeenCalledWith(TARGET, 'sent');
    });
  });

  // A VIEW ROW: look, do not speak. Its whole value is the send that does not
  // happen, so every test here asserts the absence as hard as the presence --
  // a view row names a workspace, and an implementation that quietly treated
  // that name as an address would deliver a spoken instruction to an agent
  // with a working directory and write powers, which is the exact harm the
  // addressed path already refuses.
  describe('a view row switches the chat and sends nothing', () => {
    it('switches the view and SENDS NOTHING -- the send that does not happen IS the feature', async () => {
      const deps = makeDeps();
      await deliverRoutedTurn('check the deploy', VIEW, deps);

      expect(deps.switchView).toHaveBeenCalledWith('fw-work');
      expect(deps.sendToChat).not.toHaveBeenCalled();
      expect(deps.deliverToAgent).not.toHaveBeenCalled();
      // Something matched, so there is nothing unaddressed to guess about.
      expect(deps.getFallbackTarget).not.toHaveBeenCalled();
      expect(deps.onCancelled).not.toHaveBeenCalled();
    });

    it('reports the switch through onDelivered so the switched cue can play', async () => {
      // Spoken, and that is not decoration: an action whose success is "nothing
      // was sent" is otherwise indistinguishable from a turn that died, and a
      // user who cannot tell those apart will repeat the command.
      const deps = makeDeps();
      await deliverRoutedTurn('check the deploy', VIEW, deps);

      expect(deps.onDelivered).toHaveBeenCalledTimes(1);
      expect(deps.onDelivered).toHaveBeenCalledWith(VIEW_TARGET, 'switched');
    });

    it('switches BEFORE seeding the composer, so a spoken payload lands in the view being entered', async () => {
      // "switch to anita check the deploy send it". The order is the whole
      // correctness of this scenario: seed first and the text appears in the
      // chat the user is LEAVING, where they will not see it and the next
      // person to type there inherits it.
      const order: string[] = [];
      const deps = makeDeps({
        switchView: vi.fn(() => { order.push('switchView'); }),
        insertAtComposer: vi.fn(() => { order.push('insertAtComposer'); return true; }),
      });
      await deliverRoutedTurn('check the deploy', VIEW, deps);

      expect(order).toEqual(['switchView', 'insertAtComposer']);
      expect(deps.switchView).toHaveBeenCalledWith('fw-work');
      expect(deps.insertAtComposer).toHaveBeenCalledWith('check the deploy');
      // Preserved, never sent. Discarding it would be silent data loss on a
      // turn the user did speak words into.
      expect(deps.sendToChat).not.toHaveBeenCalled();
      expect(deps.deliverToAgent).not.toHaveBeenCalled();
      expect(deps.onDelivered).toHaveBeenCalledWith(VIEW_TARGET, 'switched');
    });

    it('switches to the MAIN CHAT sentinel like any other destination', async () => {
      // "go back to the shared chat" is an ordinary row. The sentinel is only
      // special on the SENDING paths, where there is no agent behind the id;
      // a view row sends nothing, so there is nothing for it to be special to.
      const deps = makeDeps();
      await deliverRoutedTurn('what time is it', MAIN_VIEW, deps);

      expect(deps.switchView).toHaveBeenCalledWith(MAIN_CHAT_WORKSPACE_ID);
      expect(deps.sendToChat).not.toHaveBeenCalled();
      expect(deps.deliverToAgent).not.toHaveBeenCalled();
      expect(deps.onDelivered).toHaveBeenCalledWith(MAIN_VIEW_TARGET, 'switched');
    });

    it('CANCELS LOUDLY when the composer refuses the payload -- never a success cue over lost words', async () => {
      // The 2026-08-27 case D failure shape: the seed returned false, the
      // boolean was typed away, and the "switched" cue played over 19 silently
      // vanished characters. A false from the seam means THE WORDS ARE GONE,
      // and that must reach the same loud surface every other loss does --
      // which also hands the text back for the composer to hold.
      const deps = makeDeps({ insertAtComposer: vi.fn(() => false) });
      await deliverRoutedTurn('check the deploy', VIEW, deps);

      expect(deps.onCancelled).toHaveBeenCalledTimes(1);
      expect(deps.onCancelled.mock.calls[0][0]).toBe('check the deploy');
      expect(deps.onCancelled.mock.calls[0][1]).toBe('undeliverable');
      expect(deps.onDelivered).not.toHaveBeenCalled();
    });

    it('CANCELS a payload-carrying view turn when NO composer seam is mounted, before switching', async () => {
      // With a payload and nowhere to preserve it, switching first would strand
      // the words: the loud path must run instead, and the view must not move
      // on a turn that failed.
      const deps = makeDeps({ insertAtComposer: undefined });
      await deliverRoutedTurn('check the deploy', VIEW, deps);

      expect(deps.switchView).not.toHaveBeenCalled();
      expect(deps.onCancelled).toHaveBeenCalledTimes(1);
      expect(deps.onCancelled.mock.calls[0][0]).toBe('check the deploy');
      expect(deps.onDelivered).not.toHaveBeenCalled();
    });

    it('does NOT seed the composer when the payload is empty -- the normal case', async () => {
      // The commonest view turn is bare ("switch to anita send it"). Seeding
      // '' would either clear or churn a composer the user may have been
      // typing in, and an action that quietly edits text you did not dictate
      // is worse than one that does nothing.
      const deps = makeDeps();
      await deliverRoutedTurn('   ', VIEW, deps);

      expect(deps.insertAtComposer).not.toHaveBeenCalled();
      expect(deps.sendToChat).not.toHaveBeenCalled();
      expect(deps.deliverToAgent).not.toHaveBeenCalled();
    });
  });

  // A DICTATE ROW: capture, do not speak to anyone. No workspaceId, no
  // address, no send -- the payload becomes text the user owns, in the
  // composer and on the clipboard, and nothing else in the app hears about it.
  describe('a dictate row captures the payload and sends nothing', () => {
    it('inserts at the composer BEFORE attempting the clipboard', async () => {
      // Order is the safety property. The clipboard is the failure-prone half
      // (refused in an unfocused tab, absent on the plain-HTTP LAN origin), so
      // the durable half runs first: once the text is in the composer, a
      // refused write costs the user nothing at all.
      const order: string[] = [];
      const deps = makeDeps({
        insertAtComposer: vi.fn(() => { order.push('insertAtComposer'); return true; }),
        writeClipboard: vi.fn(async (): Promise<ClipboardOutcome> => { order.push('writeClipboard'); return 'ok'; }),
      });
      await deliverRoutedTurn('buy milk and eggs', DICTATE, deps);

      expect(order).toEqual(['insertAtComposer', 'writeClipboard']);
      expect(deps.insertAtComposer).toHaveBeenCalledWith('buy milk and eggs');
      expect(deps.writeClipboard).toHaveBeenCalledWith('buy milk and eggs');
    });

    it('sends nothing, moves no view, and reports a NULL target', async () => {
      // Null is load-bearing. onDelivered is what moves the chat window, and a
      // dictate turn addressed nobody -- handing it any target would yank the
      // user to a chat they never asked to see, on a command whose whole point
      // was to stay put and capture.
      const deps = makeDeps();
      await deliverRoutedTurn('buy milk and eggs', DICTATE, deps);

      expect(deps.sendToChat).not.toHaveBeenCalled();
      expect(deps.deliverToAgent).not.toHaveBeenCalled();
      expect(deps.switchView).not.toHaveBeenCalled();
      expect(deps.getFallbackTarget).not.toHaveBeenCalled();
      expect(deps.onCancelled).not.toHaveBeenCalled();
      expect(deps.onDelivered).toHaveBeenCalledTimes(1);
      expect(deps.onDelivered).toHaveBeenCalledWith(null, 'captured');
    });

    it('reports an ok clipboard write', async () => {
      const deps = makeDeps();
      await deliverRoutedTurn('buy milk and eggs', DICTATE, deps);

      expect(deps.onClipboard).toHaveBeenCalledWith('ok', 'buy milk and eggs');
    });

    it('still CAPTURES when the clipboard is refused, and says so', async () => {
      // The capture succeeded because the insert succeeded. Downgrading the
      // whole turn on a refused write would tell the user their dictation was
      // lost while it sits in the composer in front of them.
      const deps = makeDeps({ writeClipboard: vi.fn(async (): Promise<ClipboardOutcome> => 'refused') });
      await deliverRoutedTurn('buy milk and eggs', DICTATE, deps);

      expect(deps.insertAtComposer).toHaveBeenCalledWith('buy milk and eggs');
      expect(deps.onDelivered).toHaveBeenCalledWith(null, 'captured');
      expect(deps.onCancelled).not.toHaveBeenCalled();
      expect(deps.onClipboard).toHaveBeenCalledWith('refused', 'buy milk and eggs');
    });

    it('distinguishes an ABSENT clipboard from a refused one', async () => {
      // Different words because they need different fixes: refused means focus
      // the tab, absent means the page is on the plain-HTTP LAN origin and the
      // API does not exist there -- the same trap lib/geolocation.ts documents.
      // Reporting both as "refused" sends the user to debug the wrong thing.
      const deps = makeDeps({ writeClipboard: vi.fn(async (): Promise<ClipboardOutcome> => 'absent') });
      await deliverRoutedTurn('buy milk and eggs', DICTATE, deps);

      expect(deps.onDelivered).toHaveBeenCalledWith(null, 'captured');
      expect(deps.onClipboard).toHaveBeenCalledWith('absent', 'buy milk and eggs');
    });

    it('CANCELS LOUDLY when the composer refuses the dictation -- the durable half failed', async () => {
      // For dictate the composer IS the deliverable; a false from the seam is
      // the whole action failing, and playing "captured" over it claims words
      // the user cannot find anywhere. The clipboard is not attempted: its
      // whole safety argument is "the words are already in the composer".
      const deps = makeDeps({ insertAtComposer: vi.fn(() => false) });
      await deliverRoutedTurn('buy milk and eggs', DICTATE, deps);

      expect(deps.onCancelled).toHaveBeenCalledTimes(1);
      expect(deps.onCancelled.mock.calls[0][0]).toBe('buy milk and eggs');
      expect(deps.onCancelled.mock.calls[0][1]).toBe('undeliverable');
      expect(deps.writeClipboard).not.toHaveBeenCalled();
      expect(deps.onDelivered).not.toHaveBeenCalled();
    });

    it('survives a clipboard write that THROWS -- feedback must never break the turn', async () => {
      // A rejected promise is not a fourth outcome, it is a broken instrument.
      // The insert already happened, so the turn succeeded; letting the throw
      // escape would take down the voice path over the reporting half of an
      // action whose durable half was already done.
      const deps = makeDeps({
        writeClipboard: vi.fn(async () => { throw new Error('NotAllowedError'); }),
      });
      await deliverRoutedTurn('buy milk and eggs', DICTATE, deps);

      expect(deps.insertAtComposer).toHaveBeenCalledWith('buy milk and eggs');
      expect(deps.onDelivered).toHaveBeenCalledWith(null, 'captured');
      expect(deps.onCancelled).not.toHaveBeenCalled();
      // A throw is treated as a refusal: the user is told the same true thing.
      expect(deps.onClipboard).toHaveBeenCalledWith('refused', 'buy milk and eggs');
    });
  });

  it('an empty transcript stops before EVERY branch, the fallback included', async () => {
    // An abandoned press is SILENCE, not a cancellation -- the user said an
    // address and an end phrase and nothing else, and marking that an error
    // would make the commonest harmless mistake noisy. The fallback is the
    // branch that could break this quietly: reading the view first would
    // deliver an empty turn to whoever was displayed.
    // The send-nothing seams are held to the same rule: an abandoned press must
    // not move the view, must not touch a composer the user may be typing in,
    // and must not put an empty string on their clipboard over the top of
    // whatever they had copied.
    for (const action of [null, ROUTE, MAIN_ROUTE, FALLBACK, DICTATE]) {
      const label = action ? action.type : 'null';
      const deps = makeDeps();
      await deliverRoutedTurn('   ', action, deps);

      expect(deps.sendToChat, label).not.toHaveBeenCalled();
      expect(deps.deliverToAgent, label).not.toHaveBeenCalled();
      expect(deps.getFallbackTarget, label).not.toHaveBeenCalled();
      expect(deps.switchView, label).not.toHaveBeenCalled();
      expect(deps.insertAtComposer, label).not.toHaveBeenCalled();
      expect(deps.writeClipboard, label).not.toHaveBeenCalled();
      expect(deps.onDelivered, label).not.toHaveBeenCalled();
      expect(deps.onCancelled, label).not.toHaveBeenCalled();
    }
  });

  it('VIEW is the exception: a bare switch phrase still switches', async () => {
    // "switch to anita send it" carries no payload and is the ORDINARY way to
    // use a view row -- its whole effect is the move. Sharing the empty-payload
    // rule with the sending actions would make the common case do nothing at
    // all, which is why the guard skips this one type and only this one.
    for (const action of [VIEW, MAIN_VIEW]) {
      const deps = makeDeps();
      await deliverRoutedTurn('   ', action, deps);

      expect(deps.switchView).toHaveBeenCalledWith(action.workspaceId);
      expect(deps.onDelivered).toHaveBeenCalledWith(
        { workspaceId: action.workspaceId, phrase: action.phrase }, 'switched',
      );
      // Still sends nothing, and still does not touch a composer the user may
      // be typing in -- there was no payload to preserve.
      expect(deps.sendToChat).not.toHaveBeenCalled();
      expect(deps.deliverToAgent).not.toHaveBeenCalled();
      expect(deps.insertAtComposer).not.toHaveBeenCalled();
      expect(deps.writeClipboard).not.toHaveBeenCalled();
      expect(deps.onCancelled).not.toHaveBeenCalled();
    }
  });
});

// The main chat refused the turn (no chat shown yet, socket not open). It used
// to vanish while the "sent" cue played; it must cancel LOUDLY, keeping the
// words (2026-10-15, the chat-on-screen rule).
describe('deliverRoutedTurn: a refused main-chat send', () => {
  const MAIN_FALLBACK_DEPS = { getFallbackTarget: () => MAIN_TARGET };

  it('an unaddressed turn whose main-chat send was refused cancels, not delivers', async () => {
    const deps = makeDeps({ ...MAIN_FALLBACK_DEPS, sendToChat: vi.fn(() => false) });
    await deliverRoutedTurn('check my emails', FALLBACK, deps);
    expect(deps.onCancelled).toHaveBeenCalledWith('check my emails', 'undeliverable', MAIN_TARGET);
    expect(deps.onDelivered).not.toHaveBeenCalled();
  });

  it('a single-mode turn whose send was refused cancels too', async () => {
    const deps = makeDeps({ sendToChat: vi.fn(() => false) });
    await deliverRoutedTurn('check my emails', null, deps);
    expect(deps.onCancelled).toHaveBeenCalledWith('check my emails', 'undeliverable', expect.objectContaining({ workspaceId: MAIN_CHAT_WORKSPACE_ID }));
  });
});

/**
 * Writing to the system clipboard, and the honest reasons it might not happen.
 *
 * Kept apart from React for the same reason `lib/geolocation.ts` is, and it is
 * the SAME TRAP one API over: the Async Clipboard API is not merely refusable,
 * it is ABSENT outside a secure context. This app answers on four addresses and
 * one of them is a plain-http LAN address, where `navigator.clipboard` does not
 * exist at all -- so a caller that only handles "denied" reports nothing and
 * looks broken, when the truthful answer is "open the https address".
 *
 * FOUR OUTCOMES, not a boolean, for the reason `TurnLocation` has three:
 * collapsing "the browser will not let me" into "it failed" makes a device that
 * CANNOT do this indistinguishable from one that was told not to, and only the
 * first has advice worth giving. Each outcome earns its place by having
 * DIFFERENT advice -- open the https address, bring the tab forward, look at the
 * dashboard log.
 *
 * TWO CLIPBOARDS ARE REACHABLE FROM A DICTATE TURN: the browser's, and the
 * SERVER's Windows one via `routing.systemPaste` (which is the whole point --
 * the browser refuses a write from a backgrounded tab, and backgrounded is
 * exactly the state the owner dictates in). Their failures have nothing in
 * common: a server failure is a 409 from the mode gate, a PowerShell error or a
 * dashboard that is not answering, none of which is about the tab's focus, so
 * 'failed' must not fold into 'refused'.
 *
 * Never throws. The only caller is a voice feedback path, where the text has
 * already been placed somewhere the user can reach it, and an exception would
 * take the turn down over a convenience.
 */

import { systemPasteText } from './api/voice';

export type ClipboardOutcome = 'ok' | 'refused' | 'absent' | 'failed';

/** What to tell the user, in words they can act on. Empty for 'ok'. */
export const CLIPBOARD_OUTCOME_TEXT: Record<ClipboardOutcome, string> = {
  ok: '',
  refused:
    'The clipboard write was refused -- browsers block it while the tab is in '
    + 'the background. The text is in the composer.',
  absent:
    'The clipboard needs the secure (https) address -- browsers hide it on '
    + 'plain http. The text is in the composer.',
  failed:
    'The server could not reach the system clipboard. Check that Voice '
    + 'settings still allow it, and the dashboard log for the System paste '
    + 'error. The text is in the composer.',
};

/**
 * Is the API even reachable here?
 *
 * `isSecureContext` is true for https AND for localhost, which is exactly the
 * set of origins where the clipboard is exposed -- so this answers 'absent' on
 * the LAN http address and nowhere else it works.
 */
export function clipboardAvailable(): boolean {
  if (typeof navigator === 'undefined') return false;
  if (typeof window !== 'undefined' && window.isSecureContext === false) return false;
  return typeof navigator.clipboard?.writeText === 'function';
}

/**
 * Put `text` on the clipboard, reporting which of the three things happened.
 *
 * An empty string is 'refused' rather than a silent 'ok': clearing the user's
 * clipboard because a turn carried nothing is a small theft, and reporting it
 * is cheaper than explaining it later.
 */
export async function writeClipboardText(text: string): Promise<ClipboardOutcome> {
  if (!text) return 'refused';
  if (!clipboardAvailable()) return 'absent';
  try {
    await navigator.clipboard.writeText(text);
    return 'ok';
  } catch {
    // NotAllowedError is the documented one (an unfocused tab, no user
    // gesture), but the spec permits others and none of them are worth
    // distinguishing here: every one means the same thing to the person, and
    // the text is already in the composer either way.
    return 'refused';
  }
}

/**
 * Put `text` on the SERVER's clipboard instead of the browser's.
 *
 * The same shape as `writeClipboardText` on purpose: both are wired into the
 * wake agent's single `writeClipboard` dep, so the choice between them is ONE
 * branch at the Layout call site and nothing downstream knows which clipboard
 * it got. The gate itself is server-side (`routing.systemPaste`, read per
 * request and failing closed), so this never has to decide whether it is
 * allowed -- it only has to report honestly when the answer was no.
 *
 * Every rejection collapses to 'failed'. The three server refusals (409 off,
 * 400 empty, 500 the paste blew up) mean one thing to the person -- the text is
 * not on the system clipboard -- and the composer already holds it either way.
 * The server's own message is logged rather than shown, because
 * `CLIPBOARD_OUTCOME_TEXT` is a fixed map the toast reads; losing it entirely
 * would break this feature's "failure is loud" rule.
 */
export async function writeSystemClipboardText(text: string): Promise<ClipboardOutcome> {
  // Not a round trip to learn what we already know: an empty write would CLEAR
  // the owner's system clipboard. The server refuses it too.
  if (!text) return 'refused';
  try {
    await systemPasteText(text);
    return 'ok';
  } catch (err) {
    console.error('[Voice] system paste failed:', err instanceof Error ? err.message : err);
    return 'failed';
  }
}

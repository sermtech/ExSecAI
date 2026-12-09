import {
  useCallback, useEffect, useLayoutEffect, useRef, useState,
  type Dispatch, type RefObject, type SetStateAction,
} from 'react';
import { useChatView } from './useChatView';
import type { ComposerPreview, LivePreview, RemotePreviewSource } from '../lib/livePreview';

/**
 * Offer this surface's composer as the destination for spoken text.
 *
 * A `dictate` turn puts its payload in the composer of whatever chat is on
 * screen, and a `view` turn spoken WITH a payload preserves it into the chat it
 * just switched to. Both go through `ChatViewContext.seedDisplayedComposer`,
 * which looks up the offer registered for the displayed view.
 *
 * ONE hook rather than the same effect written in each surface: there are two
 * chat surfaces today and the next one would be a third copy of a rule about
 * where a person's dictated words end up.
 *
 * APPEND, never replace. Two dictations in a row must not destroy each other,
 * and the composer may already hold something typed by hand. That is also what
 * separates this from `openChatPanel(seed)`, which replaces the text and opens
 * the panel -- a different action that happens to touch the same field.
 *
 * @param viewKey this surface's `chatViewKey` (MAIN_CHAT_VIEW_KEY or a workspace id);
 *                null registers nothing -- the passive pane of a split, which
 *                may share its workspace key with the focused pane
 * @param append  receives the spoken text; the caller decides how to join it on
 */
export function useComposerSeed(viewKey: string | null, append: (text: string) => void): void {
  const { registerComposer } = useChatView();
  useEffect(
    () => (viewKey === null ? undefined : registerComposer(viewKey, append)),
    [registerComposer, viewKey, append],
  );
}

/**
 * The live preview a wake turn or desk dictation is drawing in THIS surface's
 * composer (docs/plans/2026-10-29-live-preview-everywhere.md); null when none.
 *
 * The caret is read when each update ARRIVES, by the rule
 * `useSpokenComposerInsert` lands the final with: focused, the words are
 * spliced at the caret, so the ghost is drawn there; unfocused, appended.
 * Desk wins while both are live -- a held key is the more deliberate act.
 */
export function useComposerPreview(
  viewKey: string | null,
  textareaRef: RefObject<HTMLTextAreaElement | null>,
): ComposerPreview | null {
  const { registerComposerPreview } = useChatView();
  const [bySource, setBySource] = useState<Partial<Record<RemotePreviewSource, ComposerPreview>>>({});
  const show = useCallback((source: RemotePreviewSource, preview: LivePreview | null) => {
    const node = textareaRef.current;
    const at = preview && node && document.activeElement === node ? node.selectionStart : undefined;
    setBySource((prev) => {
      const next = { ...prev };
      if (preview) next[source] = at === undefined ? { ...preview, spoken: true } : { ...preview, spoken: true, at };
      else delete next[source];
      return next;
    });
  }, [textareaRef]);
  useEffect(
    () => (viewKey === null ? undefined : registerComposerPreview(viewKey, show)),
    [registerComposerPreview, viewKey, show],
  );
  return bySource.desk ?? bySource.wake ?? null;
}

/**
 * Join spoken text onto whatever the composer already holds.
 *
 * Exported so both surfaces join it the same way and a test can assert the rule
 * without mounting anything: one space between, nothing added to an empty
 * composer, and no trailing space -- a trailing space is invisible and turns
 * into a double when the next dictation lands.
 */
export function appendSpoken(existing: string, spoken: string): string {
  const tail = spoken.trim();
  if (!tail) return existing;
  const head = existing.trimEnd();
  return head ? `${head} ${tail}` : tail;
}

/**
 * Put spoken text in at the CARET rather than at the end.
 *
 * The difference from `appendSpoken` is that the insertion has a neighbour on
 * BOTH sides, so the spacing rule has to run twice: a space is added before only
 * when the character to the left is not already one, and after only when the
 * character to the right is not. A double space is invisible on screen and
 * survives into whatever the text is eventually sent to.
 *
 * At the end of the text this produces EXACTLY what `appendSpoken` produces, and
 * a test pins that. It has to: the caret is something the user cannot see the
 * state of, and a dictation that joined two different ways depending on it would
 * read as random behaviour.
 *
 * The returned caret sits immediately after the inserted words, so the next
 * thing typed continues the dictated phrase instead of landing at the end of a
 * sentence the user was in the middle of.
 */
export function spliceSpoken(
  existing: string,
  spoken: string,
  caret: number,
): { text: string; caret: number } {
  const tail = spoken.trim();
  if (!tail) return { text: existing, caret };
  const at = Math.max(0, Math.min(caret, existing.length));
  const before = existing.slice(0, at);
  const after = existing.slice(at);
  const lead = before && !/\s$/.test(before) ? ' ' : '';
  const trail = after && !/^\s/.test(after) ? ' ' : '';
  return {
    text: `${before}${lead}${tail}${trail}${after}`,
    caret: before.length + lead.length + tail.length,
  };
}

/**
 * The appender a chat surface registers: splice when the composer has focus,
 * append when it does not.
 *
 * ONE hook rather than the same body in each surface. ChatPanel and
 * AgentChatView held byte-identical copies of the old append callback, and this
 * rule is longer and has a DOM write in it -- two copies would be two chances to
 * get the caret wrong.
 *
 * IT READS `selectionStart` FROM THE DOM, NOT THE `cursor` STATE BESIDE IT, and
 * that is the load-bearing decision. `useChatComposer` only ever writes `cursor`
 * from `onInputChange`'s requestAnimationFrame and from the slash-dropdown
 * handlers -- there is no `onSelect`, `onKeyUp` or `onClick` updating it -- so
 * after the user clicks into the middle of their text, or moves with an arrow
 * key or Home/End, that state still holds the position from the last KEYSTROKE.
 * Splicing there would silently insert in the wrong place in the first scenario
 * anyone tries. The frame lag that forced the rAF does not apply here: a voice
 * insert is not a keystroke, so nothing is mid-update and the DOM is the truth.
 *
 * FOCUS IS THE GATE because hands-free from across the room is the ordinary
 * case, and nothing is focused then. A caret read in that state is wherever the
 * field happens to be sitting, which is not a decision the user made -- so the
 * unfocused path stays exactly today's append, byte for byte.
 *
 * The caret is restored with `setSelectionRange` in a LAYOUT EFFECT, and the
 * timing there is not a detail. This is the first `setSelectionRange` in the
 * client; without one the caret collapses to the end of the field and the next
 * keystroke lands somewhere the user did not choose, which breaks the very
 * workflow the splice exists to serve.
 *
 * IT WAS A `requestAnimationFrame` FIRST, AND THAT WAS WRONG IN THE REAL
 * BROWSER while every jsdom test passed. This appender is called from the voice
 * delivery path, which is not a React event, so the `setInput` is scheduled
 * rather than flushed; the frame callback then ran against the OLD value, where
 * the intended offset was past the end and clamped, and React's later commit put
 * the caret at the end anyway. Measured acoustically: dictating into "shopping
 * list: |and bread" produced the right TEXT and a caret at 41 of 41 instead of
 * 31. A layout effect runs after the DOM holds the new value and before paint,
 * so there is no frame where the caret is visibly wrong.
 */
export function useSpokenComposerInsert(
  textareaRef: RefObject<HTMLTextAreaElement | null>,
  setInput: Dispatch<SetStateAction<string>>,
): (spoken: string) => void {
  const pendingCaret = useRef<number | null>(null);

  // No dependency array on purpose: the caret must be applied after WHICHEVER
  // commit carries the spliced value, and the ref makes every other commit a
  // read and an early return.
  useLayoutEffect(() => {
    const caret = pendingCaret.current;
    if (caret === null) return;
    pendingCaret.current = null;
    const node = textareaRef.current;
    // Still focused, still ours: between the splice and this commit the user may
    // have clicked elsewhere, and stealing the caret back would be worse than
    // leaving it.
    if (node && document.activeElement === node) node.setSelectionRange(caret, caret);
  });

  return useCallback((spoken: string) => {
    const node = textareaRef.current;
    if (!node || document.activeElement !== node) {
      setInput((prev) => appendSpoken(prev, spoken));
      return;
    }
    // `node.value` is the controlled value as of right now, so no functional
    // update is needed -- and using one would put this DOM read inside a
    // reducer React is free to call more than once.
    const { text, caret } = spliceSpoken(node.value, spoken, node.selectionStart);
    pendingCaret.current = caret;
    setInput(text);
  }, [textareaRef, setInput]);
}

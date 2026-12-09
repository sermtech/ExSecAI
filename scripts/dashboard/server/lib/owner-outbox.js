/**
 * owner-outbox.js -- the one gate between the machine and the owner's attention
 * (plan docs/plans/2026-11-02-gm-super-agent-router.md, P3).
 *
 * `tell({kind, text})`:
 *   decision | result  -> `deliver(text)`: the GM is PROMPTED, so it answers (and, from a
 *                         voice session, the answer is spoken). The reply trailer is
 *                         appended HERE, once, and is not counted in the cap.
 *   info               -> `append(text)`: the text lands in the GM chat transcript and
 *                         starts no turn, so it is never spoken.
 * Text over OWNER_WORD_CAP words (whitespace split) THROWS: a caller that cannot fit the
 * cap must cut its text, not ask the gate to. An unknown kind throws.
 *
 * One channel today -- the active General Manager chat (owner decision 4, 2026-11-03: no
 * Telegram or WhatsApp). No key store: dedupe stays with the one caller that needs it
 * (lib/fleet-updates.js).
 */
import { GENERAL_PROJECT_ID } from './chat-kinds.js';

export const OWNER_WORD_CAP = 100;
export const OWNER_KINDS = Object.freeze(['decision', 'result', 'info']);
export const OWNER_TRAILER = 'Reply to the owner in two sentences at most: what needs him, and what you suggest. '
  + 'Act on it only within the freedom he gave you in this conversation.';

export const wordCount = (text) => text.split(/\s+/).filter(Boolean).length;

/**
 * @param {object} deps
 * @param {(text: string) => Promise<unknown>} deps.deliver prompt the GM with `text`
 * @param {(text: string) => Promise<unknown>} deps.append add `text` to the GM chat, no turn
 */
export function createOwnerOutbox({ deliver, append } = {}) {
  if (typeof deliver !== 'function' || typeof append !== 'function') {
    throw new Error('createOwnerOutbox requires { deliver and append } (functions taking the text)');
  }
  return {
    /** @param {{kind: 'decision'|'result'|'info', text: string}} item */
    async tell({ kind, text } = {}) {
      if (!OWNER_KINDS.includes(kind)) throw new Error(`outbox kind must be one of ${OWNER_KINDS.join('|')}, got ${JSON.stringify(kind)}`);
      if (typeof text !== 'string' || !text.trim()) throw new Error('outbox needs non-empty text');
      const n = wordCount(text);
      if (n > OWNER_WORD_CAP) throw new Error(`outbox text is ${n} words, over the ${OWNER_WORD_CAP}-word cap; cut it`);
      if (kind === 'info') return append(text);
      return deliver(`${text}\n\n${OWNER_TRAILER}`);
    },
  };
}

/**
 * The outbox wired to the active General Manager chat through the general chat-kind
 * adapter (lib/chat-kinds.js `deliver` / `note`), both under `tag` (who is speaking).
 * @param {{ kinds: {general: {deliver: Function, note: Function}}, managerChatId: () => Promise<string|null>, tag: string }} deps
 */
export function createGmOutbox({ kinds, managerChatId, tag }) {
  if (!kinds?.general?.deliver || !kinds.general.note) throw new Error('createGmOutbox requires { kinds } with the general adapter (deliver and note)');
  if (typeof managerChatId !== 'function') throw new Error('createGmOutbox requires { managerChatId }');
  if (typeof tag !== 'string' || !tag.trim()) throw new Error('createGmOutbox requires { tag }');
  const ref = async () => {
    const chatId = await managerChatId();
    if (!chatId) throw new Error('no active General Manager chat to tell');
    return { projectId: GENERAL_PROJECT_ID, chatId };
  };
  return createOwnerOutbox({
    deliver: async (text) => kinds.general.deliver(await ref(), { text, tag }),
    append: async (text) => kinds.general.note(await ref(), { text, tag }),
  });
}

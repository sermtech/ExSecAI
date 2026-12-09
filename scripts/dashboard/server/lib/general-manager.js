/**
 * general-manager.js -- the ONE rule for "chat X is a General Manager chat" (plan
 * docs/plans/2026-10-21-general-manager.md).
 *
 * A General chat becomes the General Manager (GM) when its agent role is set to
 * `general-manager` (`set_agent` on the chat socket, routes/realtime/chat.js), which
 * persists `agent` on the chat record (lib/chat-store.js). Nothing else marks a GM:
 * not its title, not its history, not a pin.
 *
 * Several chats can carry the role (a double click on "Ask manager", a fork of the
 * GM), so there is ONE ACTIVE General Manager: the most recently updated
 * non-archived GM chat. Only it gets fleet update notes (lib/fleet-updates.js), so a
 * duplicate never doubles their cost whatever created it, and the client's "Ask
 * manager" button opens the same chat (mirror: nav-model.ts#managerChatOf, pinned
 * by nav-model.drift.test.ts).
 */
import fs from 'fs';
import path from 'path';
import * as chatStore from './chat-store.js';
import { GENERAL_PROJECT_ID } from './chat-kinds.js';
import { CHIEF_AGENT } from '../../../core/memory-scope.js';

/** The role name, = the role file `AGENTS/general-manager.md`. Defined once in core/memory-scope.js. */
export const GENERAL_MANAGER_AGENT = CHIEF_AGENT;

/** @param {{ agent?: string|null }|null|undefined} chat a chat-store record or summary */
export const isGeneralManagerChat = (chat) => chat?.agent === GENERAL_MANAGER_AGENT;

/**
 * Of these chats (chat-store order, newest first), the GENERAL ones: not archived and not
 * Chief. Chief shares General's storage but is never a General chat to a picker -- the
 * pool's default, fallback, channel and empty-chat reuse all read this
 * (main-chat-pool.js#_chats); the client mirror is nav-model.ts#generalChatOf, pinned by
 * nav-model.drift.test.ts (docs/plans/2026-11-09-chief-general-routing.md).
 * @template {{ agent?: string|null, archived?: boolean }} C
 * @param {C[]} chats
 * @returns {C[]}
 */
export const generalChatsOf = (chats) => chats.filter((c) => !c.archived && !isGeneralManagerChat(c));

/**
 * THE rule: of these chats, the ACTIVE General Manager -- the most recently updated
 * non-archived one whose role is the GM (an archived GM is put away and gets no
 * updates). Null when none. Pure, so the client mirror is checked against it.
 * @template {{ agent?: string|null, archived?: boolean, updatedAt: number }} C
 * @param {Iterable<C>} chats
 * @returns {C|null}
 */
export function activeGeneralManagerOf(chats) {
  let best = null;
  for (const c of chats) {
    if (!isGeneralManagerChat(c) || c.archived) continue;
    if (!best || c.updatedAt > best.updatedAt) best = c;
  }
  return best;
}

/**
 * The ACTIVE General Manager chat's id on this data root (activeGeneralManagerOf).
 * @param {string} dataRoot
 * @returns {Promise<string|null>}
 */
export async function activeGeneralManagerChatId(dataRoot) {
  return activeGeneralManagerOf(await chatStore.listChatsAsync(dataRoot))?.id ?? null;
}

/**
 * Whether a `spend` capability call from `caller` (a chat key `<projectId>/<chatId>`, or
 * null) needs a confirm card -- the capability registry's `confirmRequired` (index.js).
 * FALSE only for a General Manager chat while `gm_confirm_cards` is not `true` (default
 * off; owner decision 2026-11-03, docs/plans/2026-11-02-gm-super-agent-router.md). Every
 * other caller, a null one included, gets a card.
 * @param {string} dataRoot where the chats live
 * @param {string} configDir the data context's CONFIG (advanced-settings.json)
 * @param {string|null} caller
 * @returns {Promise<boolean>}
 */
export async function spendNeedsConfirmCard(dataRoot, configDir, caller) {
  const [projectId, chatId] = caller ? caller.split('/') : [];
  if (projectId !== GENERAL_PROJECT_ID) return true;
  const chat = (await chatStore.listChatsAsync(dataRoot)).find((c) => c.id === chatId);
  if (!isGeneralManagerChat(chat)) return true;
  const raw = await fs.promises.readFile(path.join(configDir, 'advanced-settings.json'), 'utf8');
  return JSON.parse(raw).gm_confirm_cards === true;
}

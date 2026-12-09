/**
 * Chat history / session websocket message handlers, extracted from chat.js.
 *
 * Each socket shows one chat (`views`), and every chat runs in its own runtime in
 * `mainChats` (lib/main-chat-pool.js). So open / new / fork move only the socket
 * that asked, and nothing here tears down a session another chat is using: New chat
 * no longer aborts a running turn. Deleting chats aborts only THOSE chats, moves the
 * tabs that showed them to the most recent remaining chat, and creates a blank chat
 * only when none remain. Spec: docs/plans/2026-10-01-main-chat-parallel-and-delete.md.
 */
import * as chatStore from '../../lib/chat-store.js';
import { broadcast, safeSend } from '../../lib/ws-helpers.js';

/**
 * The `requestId` of a request that MOVES the tab (open, new, fork, backend switch),
 * echoed on the chat_history -- or the error -- that answers it, so the client knows
 * the switch it asked for has landed (useChatSocket holds sends until then).
 */
export const echo = (msg) => (typeof msg.requestId === 'string' ? { requestId: msg.requestId } : {});

// Chat history / session-lifecycle message types routed to handleHistoryMessage.
export const HISTORY_MESSAGE_TYPES = new Set([
  'list_chats', 'open_chat', 'rewind_to_message', 'undo_rewind', 'fork_from_message',
  'rename_chat', 'pin_chat', 'archive_chat', 'delete_chat', 'new_session',
]);

/**
 * Handle a chat-history / session websocket message.
 * @param {any} msg - the parsed JSON message
 * @param {import('ws').WebSocket} ws
 * @param {{
 *   projectRoot: string,
 *   mainChats: import('../../lib/main-chat-pool.js').MainChatPool,
 *   clients: Set<import('ws').WebSocket>,
 *   views: Map<import('ws').WebSocket, string>,
 *   view: (ws: import('ws').WebSocket, chatId: string) => void,
 *   historyPayload: (chatId: string, extra?: object) => object,
 *   sendToChat: (chatId: string, event: object) => void,
 *   sendChatState: (extra?: object) => void,
 *   prepareManagerRoleCarry: (fromId: string) => ((toId: string) => void) | null,
 * }} deps
 */
export async function handleHistoryMessage(msg, ws, deps) {
  const { projectRoot, mainChats, clients, views, view, historyPayload, sendToChat, sendChatState, prepareManagerRoleCarry } = deps;
  const viewed = () => views.get(ws);
  /** Chats shown by sockets OTHER than this one (New chat must not hand this tab one of them). */
  const othersViewing = () => new Set([...views].filter(([other]) => other !== ws).map(([, id]) => id));

  switch (msg.type) {
    case 'list_chats': {
      try {
        safeSend(ws, { type: 'chat_list', chats: await chatStore.listChatsAsync(projectRoot) });
      } catch (err) {
        safeSend(ws, { type: 'error', error: 'Failed to list chats: ' + err.message });
      }
      return;
    }

    case 'open_chat': {
      try {
        const id = String(msg.id || '');
        if (!chatStore.loadChat(projectRoot, id)) throw new Error(`Chat not found: ${id}`);
        view(ws, id);
        sendChatState(echo(msg));
      } catch (err) {
        safeSend(ws, { type: 'error', error: 'Failed to open chat: ' + err.message, ...echo(msg) });
      }
      return;
    }

    case 'rewind_to_message': {
      try {
        const chatId = viewed();
        const result = await mainChats.runtime(chatId).manager.rewindAtMessage(String(msg.messageId || ''));
        // The rewound prompt goes back into THIS tab's composer; other tabs on the
        // chat just get its shorter transcript. Read AFTER the await: stopping the
        // live session takes seconds, and a tab that switched away meanwhile must
        // not be sent this chat's history -- that pulled the page back to it while
        // the server kept the socket on the other chat, and every prompt after was
        // refused as chat_mismatch (2026-10-19). Its words stay on the chat for Undo.
        for (const [other, id] of views) {
          if (id !== chatId || other === ws) continue;
          safeSend(other, historyPayload(chatId));
        }
        if (viewed() === chatId) sendChatState({ rewoundPrompt: result.rewoundPrompt });
        broadcast(clients, { type: 'chat_list_updated' });
      } catch (err) {
        safeSend(ws, { type: 'error', error: 'Failed to rewind: ' + err.message });
      }
      return;
    }

    case 'undo_rewind': {
      // Puts the rewound messages back in the SAME chat (chatStore.undoRewind);
      // every tab showing it gets the restored history.
      try {
        const chatId = viewed();
        await mainChats.runtime(chatId).manager.undoRewind();
        for (const [other, id] of views) {
          if (id === chatId) safeSend(other, historyPayload(chatId));
        }
        broadcast(clients, { type: 'chat_list_updated' });
      } catch (err) {
        safeSend(ws, { type: 'error', error: 'Failed to undo the rewind: ' + err.message });
      }
      return;
    }

    case 'fork_from_message': {
      try {
        // A new chat; the original keeps its session (and any turn it is running).
        const { fork } = chatStore.forkChat(projectRoot, viewed(), String(msg.messageId || ''));
        view(ws, fork.id);
        sendChatState({ forkedFromChatId: fork.parentChatId, ...echo(msg) });
        broadcast(clients, { type: 'chat_list_updated' });
      } catch (err) {
        safeSend(ws, { type: 'error', error: 'Failed to fork: ' + err.message, ...echo(msg) });
      }
      return;
    }

    case 'rename_chat': {
      try {
        const id = String(msg.id || '');
        const chat = chatStore.renameChat(projectRoot, id, String(msg.title || ''));
        mainChats.refreshMeta(id);
        broadcast(clients, { type: 'chat_list_updated' });
        sendToChat(id, { type: 'chat_title_updated', title: chat.title });
      } catch (err) {
        safeSend(ws, { type: 'error', error: 'Failed to rename chat: ' + err.message });
      }
      return;
    }

    case 'pin_chat': {
      try {
        const id = String(msg.id || '');
        chatStore.setPinned(projectRoot, id, !!msg.pinned);
        mainChats.refreshMeta(id);
        broadcast(clients, { type: 'chat_list_updated' });
      } catch (err) {
        safeSend(ws, { type: 'error', error: 'Failed to pin chat: ' + err.message });
      }
      return;
    }

    case 'archive_chat': {
      try {
        const id = String(msg.id || '');
        chatStore.setArchived(projectRoot, id, !!msg.archived);
        mainChats.refreshMeta(id);
        broadcast(clients, { type: 'chat_list_updated' });
      } catch (err) {
        safeSend(ws, { type: 'error', error: 'Failed to archive chat: ' + err.message });
      }
      return;
    }

    case 'delete_chat': {
      // One id (`id`) or several (`ids`). The result says which were deleted and
      // which failed, and why -- a failed delete is never silent.
      const ids = Array.isArray(msg.ids) ? msg.ids : [msg.id];
      const result = await mainChats.deleteChats(ids);
      const gone = new Set(result.deleted);
      const stranded = [...views].filter(([, id]) => gone.has(id)).map(([other]) => other);
      if (stranded.length > 0) {
        // Most recent remaining chat; a blank one only when nothing is left.
        const landing = mainChats.fallbackChatId();
        for (const other of stranded) {
          view(other, landing);
          safeSend(other, historyPayload(landing));
        }
      }
      safeSend(ws, { type: 'delete_result', deleted: result.deleted, failed: result.failed });
      for (const f of result.failed) {
        safeSend(ws, { type: 'error', error: `Failed to delete chat ${f.id}: ${f.error}` });
      }
      broadcast(clients, { type: 'chat_list_updated' });
      return;
    }

    case 'new_session': {
      try {
        // On `backend` when named (the "+" menu's harness pick; newChat refuses an
        // unknown name), else the same backend as the chat on screen. An empty chat
        // is reused rather than another blank created; nothing running anywhere is touched.
        const backend = msg.backend ?? mainChats.runtime(viewed()).manager.getActiveBackendName();
        // `keepRole` (the GM window's own New chat): a GM's new chat is a GM.
        // The navigator "+" sends none, so it never makes a second GM.
        const carryRole = msg.keepRole === true ? prepareManagerRoleCarry(viewed()) : null;
        const id = await mainChats.newChatAsync(backend, { avoid: othersViewing() });
        carryRole?.(id);
        view(ws, id);
        sendChatState(echo(msg));
        broadcast(clients, { type: 'chat_list_updated' });
      } catch (err) {
        safeSend(ws, { type: 'error', error: 'Failed to start a new chat: ' + err.message, ...echo(msg) });
      }
      return;
    }

    default:
      return;
  }
}

/**
 * GET /api/chat-search?q=<text>&limit=<n> -- full-text search over every chat's
 * messages (plan 2026-10-29-chat-ux-improvements.md, item K).
 *
 *   -> { results: [{ chatKey, projectId, projectName, chatId, title, harness,
 *                    snippet, matchedAt, archived }] }   newest match first
 *
 * `chatKey` is `<projectId>/<chatId>` (`general/<chatId>` for General), the key the
 * chat navigator and `openChatInPanel` use. The rules (AND of words, 2-character
 * minimum, snippet, which events are searched) are lib/chat-search.js's. A query
 * under 2 characters or a bad `limit` (1..100, default 30) is 400; an unreadable
 * chat store is 500, never an empty list. Archived chats are included, flagged.
 */
import { Router } from 'express';
import { withErrorHandler } from '../../lib/route-helpers.js';
import { searchChats, ChatSearchQueryError, SEARCH_DEFAULT_LIMIT } from '../../lib/chat-search.js';

/**
 * @param {object} deps
 * @param {string} deps.dataRoot
 * @param {{ list: () => Array<{ id: string, name: string, directory: string }> }} deps.wsManager the workspace registry
 */
export default function chatSearchRouter({ dataRoot, wsManager } = {}) {
  if (!dataRoot) throw new Error('chatSearchRouter requires { dataRoot }');
  if (!wsManager?.list) throw new Error('chatSearchRouter requires { wsManager }');
  const router = Router();

  router.get('/', withErrorHandler('search chats', async (req, res) => {
    const limit = req.query.limit === undefined ? SEARCH_DEFAULT_LIMIT : Number(req.query.limit);
    try {
      const results = await searchChats({ dataRoot, workspaces: wsManager.list(), q: req.query.q, limit });
      res.json({ results });
    } catch (err) {
      if (err instanceof ChatSearchQueryError || err instanceof RangeError) {
        res.status(400).json({ error: err.message });
        return;
      }
      throw err;
    }
  }));

  return router;
}

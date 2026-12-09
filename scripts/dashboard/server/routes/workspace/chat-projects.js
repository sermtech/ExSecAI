/**
 * GET /api/chat-projects -- the chat panel's left pane in one read.
 *
 * Every project the panel shows, General first, each with its chats and its
 * terminals:
 *
 *   { projects: [{ id, name, directory, kind: 'general'|'workspace'|'agent',
 *                  chats: [{ id, title, backend, updatedAt, pinned, archived,
 *                            preview, parentChatId, model, messageCount, costUsd }],
 *                  terminals: [{ id, name, alive, color, activity }],
 *                  error? }] }
 *
 *  - General (`id: 'general'`) is the data root: its chats are the main chat's
 *    CHAT-SESSIONS (`chat-store.js`), and it also holds every terminal with no
 *    workspace -- or whose workspace no longer exists, so a terminal is never
 *    silently dropped.
 *  - A workspace's chats are its agent chats (`agent-store.js`).
 *  - An AGENT project (`kind: 'agent'`, id = the pack slug) is one per non-Chief pack, its
 *    chats stored in the pack (`chat-store.js`) and run by the main chat pool: they open
 *    on the main chat socket by chat id, and their live state and cost are the GENERAL
 *    project's (`general/<chatId>`). `name` and `color` come from the pack's agent.md;
 *    `agentError` is set when the pack does not load (the panel marks it red). Chief has
 *    no project: its chats stay in General.
 *  - ARCHIVED chats are included; the client filters.
 *  - `updatedAt` is an ISO string for both kinds. The two stores disagree
 *    (chat-store keeps epoch ms, agent-store ISO), and a client comparing rows
 *    across projects must not have to know which store a row came from.
 *  - ONE BAD WORKSPACE DOES NOT BLANK THE LIST (the rule `listSpaces` follows):
 *    a workspace whose directory is missing or whose chats cannot be read is
 *    listed with `chats: []` and an `error` string saying why.
 *
 *  - `preview` (the first user message, by chat-store's `firstUserPreview` for
 *    BOTH stores -- a workspace chat's comes from its transcript) is what
 *    names an untitled chat, and `parentChatId` marks a branch -- the two
 *    things the retired history panel drew that a row needs.
 *
 *  - The projects and their chats are assembled by the chat-kind adapters
 *    (lib/chat-kinds.js `list`, one per kind); this route adds the terminals.
 *
 *  - DETAIL-LEVEL FIELDS (2026-09-27), for the navigator's 'detailed' rows:
 *    `model` (the chat record's own model: a workspace chat's, or a General
 *    chat's since 2026-10-21; null for a General chat that follows its lane's
 *    global default -- an exact answer, not "unknown"), `messageCount` (user +
 *    assistant only: a workspace's comes from the SAME transcript this route
 *    already builds for `preview`, built once per chat; General's from its
 *    stored messages), and `costUsd` (the sum of
 *    `core/cost-tracking.js#bankChatTurnCost` rows for `chat:<projectId>/<id>`
 *    -- read through the shared ledger projection, since both stores bank into
 *    the same DATA-root `MEMORY/events.jsonl`). `costUsd` is `null` for a chat with no
 *    banked rows, never `0` -- a known zero cost is a real banked row.
 *
 * Live state (running / unread) is NOT here; it rides the `chat-activity`
 * stream topic.
 *
 * WORKSPACE CHAT CRUD (2026-09-27), the navigator's row actions:
 *
 *   POST   /:projectId/chats            { backend }                 -> 201 { chat }
 *                                       (an agent's slug: a new chat in its pack)
 *   PATCH  /:projectId/chats/:chatId    { title?, pinned?, archived? } -> { ok }
 *   DELETE /:projectId/chats/:chatId                                -> { removed }
 *
 *   POST   /:projectId/chats/:chatId/move  { to: <workspace id> }  -> { projectId, chat }
 *                                       (a WORKSPACE chat to another workspace; General and agent chats: 400)
 *   POST   /:projectId/read             an AGENT's slug: mark every chat of it read -> { ok, cleared }
 *
 * Over REST, not the workspace socket, because a row action on a chat that is
 * NOT open has no socket, and opening one just to rename a chat builds that
 * chat's backend (an unbound one would also mark the workspace's DEFAULT chat
 * read on the way). The rules stay the manager's -- these call the same
 * createChat / updateChat / deleteChat the socket cases do. General (`id:
 * 'general'`) is refused with 400: its chats live on the main chat socket.
 */
import { Router } from 'express';
import { withErrorHandler, handleServiceError } from '../../lib/route-helpers.js';
import { GENERAL_PROJECT_ID, chatRow } from '../../lib/chat-kinds.js';

/** The patch keys a row action may set; everything else in a body is ignored. */
function chatPatchFrom(body) {
  const patch = {};
  if (body && Object.prototype.hasOwnProperty.call(body, 'title')) {
    const title = String(body.title ?? '').trim();
    if (!title) return { error: 'title must be a non-empty string' };
    patch.title = title;
  }
  if (body && typeof body.pinned === 'boolean') patch.pinned = body.pinned;
  if (body && typeof body.archived === 'boolean') patch.archived = body.archived;
  if (Object.keys(patch).length === 0) return { error: 'nothing to change: send title, pinned or archived' };
  return { patch };
}

// `t` is a TerminalRow (terminal-session-manager.js#list).
const terminalRow = (t) => ({ id: t.id, name: t.name, alive: t.alive, color: t.color, activity: t.activity });

/**
 * @param {object} deps
 * @param {{general: object, workspace: object, agent: object}} deps.kinds the chat-kind adapters
 *   (lib/chat-kinds.js): each kind's `list` assembles its projects and chats
 * @param {{list: () => Array<{id:string, name:string, workspaceId:string|null, alive:boolean, color:string|null, activity:object}>}} deps.terminals
 * @param {any} deps.agents the WorkspaceAgentManager (createChat / updateChat / deleteChat)
 * @param {{chatCostTotals: () => Promise<Map<string, number>>}} deps.ledger the ledger projection
 *   (`core/ledger-projection.js`), shared with the events routes
 */
export default function chatProjectsRouter({ kinds, terminals, agents, ledger, onChatMoved } = {}) {
  if (!kinds?.general || !kinds?.workspace || !kinds?.agent) throw new Error('chatProjectsRouter requires { kinds: { general, workspace, agent } } (lib/chat-kinds.js)');
  if (!terminals) throw new Error('chatProjectsRouter requires { terminals }');
  if (!agents) throw new Error('chatProjectsRouter requires { agents } (the WorkspaceAgentManager)');
  if (!ledger) throw new Error('chatProjectsRouter requires { ledger } (core/ledger-projection.js)');
  const router = Router();

  /** General's chats are the main chat socket's; answer 400 and say so. */
  const refuseGeneral = (req, res) => {
    if (req.params.projectId !== GENERAL_PROJECT_ID) return false;
    res.status(400).json({ error: 'General chats are managed over the main chat socket' });
    return true;
  };

  router.post('/:projectId/chats', withErrorHandler('create project chat', async (req, res) => {
    if (refuseGeneral(req, res)) return;
    if (await kinds.agent.has(req.params.projectId)) {
      // The harness belongs to the chat; the pool refuses an unknown one.
      const { chatId, harness, model } = await kinds.agent.newChat({ projectId: req.params.projectId }, { harness: req.body?.backend });
      res.status(201).json({ chat: chatRow(
        { id: chatId, title: null, backend: harness, model, agent: req.params.projectId, updatedAt: Date.now(), messageCount: 0 },
        { projectId: GENERAL_PROJECT_ID, costTotals: new Map() },
      ) });
      return;
    }
    const chat = await agents.createChat(req.params.projectId, { backend: req.body?.backend });
    // A chat this route just created has no banked ledger rows yet -- no read
    // needed, but chatRow's shape stays the one definition site.
    res.status(201).json({ chat: chatRow(chat, { projectId: req.params.projectId, costTotals: new Map() }) });
  }));

  // "Move to workspace": a workspace chat's folder moves to another workspace, id unchanged
  // (WorkspaceAgentManager#moveChat). General and agent chats are a different store with a
  // different id shape and record format, run by the main chat pool: they are refused, both ways.
  router.post('/:projectId/chats/:chatId/move', withErrorHandler('move project chat', async (req, res) => {
    const from = req.params.projectId;
    const to = req.body?.to;
    if (typeof to !== 'string' || !to.trim()) { res.status(400).json({ error: 'to (the target workspace id) is required' }); return; }
    for (const id of [from, to]) {
      if (id === GENERAL_PROJECT_ID || await kinds.agent.has(id)) {
        res.status(400).json({ error: 'Only a workspace chat can move, and only to another workspace (General and agent chats are stored differently)' });
        return;
      }
    }
    // `onChatMoved` (optional, async): the dashboard rewrites the trigger subscriptions that name
    // the chat (`workspace/<from>/<chatId>` -> `workspace/<to>/<chatId>`). It runs whenever the chat
    // HAS moved -- also after a half-done cross-drive move, whose error carries `moved: true`.
    const moved = { from, to, chatId: req.params.chatId };
    const follow = async () => {
      try {
        if (onChatMoved) await onChatMoved(moved);
        return null;
      } catch (err) {
        return `The chat moved, but the trigger subscriptions that name it could not be updated: ${err.message}`;
      }
    };
    let chat;
    try {
      chat = await agents.moveChat(from, req.params.chatId, to);
    } catch (err) {
      if (!err?.moved) return handleServiceError(res, err);
      const followError = await follow();
      res.status(err.status ?? 500).json({ error: followError ? `${err.message} ${followError}` : err.message, moved: true });
      return;
    }
    const followError = await follow();
    if (followError) { res.status(500).json({ error: followError, moved: true }); return; }
    res.json({ projectId: to, chat: chatRow(chat, { projectId: to, costTotals: new Map() }) });
  }));

  // An agent's "Mark all read": the unread and error marks of its chats clear, as opening each would.
  router.post('/:projectId/read', withErrorHandler('mark project chats read', async (req, res) => {
    if (refuseGeneral(req, res)) return;
    try {
      res.json({ ok: true, ...(await kinds.agent.markAllRead(req.params.projectId)) });
    } catch (err) {
      handleServiceError(res, err);
    }
  }));

  router.patch('/:projectId/chats/:chatId', withErrorHandler('update project chat', async (req, res) => {
    if (refuseGeneral(req, res)) return;
    const { patch, error } = chatPatchFrom(req.body);
    if (error) { res.status(400).json({ error }); return; }
    await agents.updateChat(req.params.projectId, req.params.chatId, patch);
    res.json({ ok: true });
  }));

  router.delete('/:projectId/chats/:chatId', withErrorHandler('delete project chat', async (req, res) => {
    if (refuseGeneral(req, res)) return;
    const { removed } = await agents.deleteChat(req.params.projectId, req.params.chatId);
    res.json({ removed });
  }));

  router.get('/', withErrorHandler('list chat projects', async (req, res) => {
    // Every chat's spend, both stores, is banked into this ONE ledger
    // (WorkspaceAgentManager and the main chat's lanes both take their
    // projectRoot/memoryDir from the DATA root). The projection has already
    // read it; this only catches up on rows appended since.
    const costTotals = await ledger.chatCostTotals();
    const projects = [
      ...await kinds.general.list({ costTotals }),
      ...await kinds.agent.list({ costTotals }),
      ...await kinds.workspace.list({ costTotals }),
    ];
    const known = new Set(projects.filter((p) => p.kind === 'workspace').map((p) => p.id));
    const terminalsBy = new Map();
    for (const t of terminals.list()) {
      const owner = t.workspaceId && known.has(t.workspaceId) ? t.workspaceId : GENERAL_PROJECT_ID;
      if (!terminalsBy.has(owner)) terminalsBy.set(owner, []);
      terminalsBy.get(owner).push(terminalRow(t));
    }
    res.json({ projects: projects.map((p) => ({ ...p, terminals: terminalsBy.get(p.id) || [] })) });
  }));

  return router;
}

/**
 * /api/fleet -- every chat across projects, for the General Manager (plan
 * docs/plans/2026-10-21-general-manager.md, step A3). Built on the chat-kind
 * adapters (lib/chat-kinds.js) and the fleet view (lib/fleet-view.js); nothing here
 * reads a store or names a harness.
 *
 *   GET  /?scope=active|all&project=&since=&tail=&exclude=
 *        -> { asOf, bootedAt, stateUnknown, rows, omitted, errors }   (fleet-view.js)
 *        `since` is an ISO time or epoch ms; `exclude` a row key `<projectId>/<chatId>`.
 *   GET  /:kind/:projectId/:chatId/tail?last=&maxChars=
 *        -> the adapter's tail (default 6 messages x 400 chars, last capped at 20)
 *   POST /:kind/:projectId/:chatId/message { text, from? }
 *        -> 202 { accepted, key, whenTurnEnds }
 *   POST /:kind/:projectId/:chatId/show { from }
 *        -> 202 { accepted, key, whenTurnEnds: true }
 *   POST /:kind/:projectId/new-chat { harness, model?, text? }
 *        -> 201 { chatId, harness, model, key, firstMessage }
 *   GET  /subscriptions                    -> { subscriptions: [{ task, worker, subscribedAt, expiresAt }] }
 *   POST /subscriptions { task, worker, hours } -> 201 the row
 *   DELETE /subscriptions/:task            -> { removed }
 *   POST /task-finished   (no body: a bell)
 *        -> 202 { accepted }
 *
 * MESSAGE: delivered through the adapter's `deliver`, tagged `[From Chief]`.
 * Refused: empty text (400), an unknown kind, project or chat (404), an archived chat
 * (409), and `from` naming the target itself (409 -- the manager's own chat).
 * The answer is 202, not the delivery: `deliver` waits for the target's running turn
 * to end (a General Pi chat's even awaits the turn it starts), which can take
 * minutes, and the manager messaging its OWN chat would wait on itself. A delivery
 * that fails after acceptance is logged, and the target chat shows nothing new.
 *
 * SHOW: the General Manager asks the tab that started its running turn to open the
 * target chat when that turn ends (`show`, routes/realtime/chat.js#requestShow).
 * `from` is REQUIRED and must be a General chat key (`general/<chatId>`): only a
 * General chat has a tab behind its turn. Refused: no or non-General `from` (400), an
 * unknown target (404), an archived target or the caller itself (409), and no owner
 * turn from an open tab running in the caller (409, from `show`) -- which is what
 * keeps a fleet-update turn from ever moving a screen.
 *
 * NEW CHAT: `harness` is REQUIRED -- the route has no source chat whose harness a
 * new one could stay on. It must be one of core/agent-harness.js#AGENT_HARNESSES,
 * and a `model` must pass the harness's catalog (core/model-catalog.js), the same
 * checks chat_control makes. `text`, when given, is delivered as the first message
 * the same way as MESSAGE (not awaited).
 *
 * SUBSCRIPTIONS: a trigger task's events go straight to a live worker instead of
 * starting a run (lib/trigger-subscriptions.js; the trigger daemon consults the table).
 * `worker` is a chat handle `<kind>/<projectId>/<chatId>` or `thread/<workspaceId>/<threadId>`,
 * `hours` a whole number 1..168. Refused: a bad handle or `hours`, a task that is not a
 * registered trigger task, or a General Manager chat as worker (400), and a worker that is
 * not live now (409).
 *
 * TASK-FINISHED: the supervisor writes every finished run's record to the run outbox
 * (supervisor/report-run.js -> core/run-outbox.js, `TASKS/.run-outbox/<id>.json`) and rings
 * this bell. The route answers 202 at once and delivers FROM THE OUTBOX; a body is ignored.
 * `router.drainRunOutbox()` is the same delivery, which index.js also runs once at boot, so
 * a run that finished while the dashboard was down is handed on when it starts.
 * A record is `{ id, name, status, summary, failureReason, costUsd, outputDir, agentName?,
 * agentAsk? }`, every field checked. Delivery, in this order:
 *   1. `agentAsk` { slug, question } (an agent wake-up's `ASK:` line, needs `agentName`): the
 *      question is put in that agent's own chat and the chat marked unread (chat-kinds.js
 *      agent kind `ask`);
 *   2. the record goes to `taskFinished` (lib/fleet-updates.js), which batches it into the
 *      General Manager's note; the outbox file is removed only when that note is out.
 * ONCE, NEVER RETRIED: the outbox claims a file before step 1. A bad record, an unknown
 * agent, an `ask` that fails halfway, a note that cannot be delivered or a dashboard that
 * stops in between leaves the file as `.claimed`, named in the log and by every later drain.
 */
import { Router } from 'express';
import { withErrorHandler, handleServiceError } from '../../lib/route-helpers.js';
import { chatKey } from '../../lib/chat-activity.js';
import { TAIL_DEFAULT_LAST, TAIL_DEFAULT_CHARS, GENERAL_PROJECT_ID } from '../../lib/chat-kinds.js';
import { fleetRows, OVERVIEW_TAIL_DEFAULT, FleetQueryError } from '../../lib/fleet-view.js';
import { AGENT_HARNESSES, legalHarnessesText } from '../../../../core/agent-harness.js';
import { harnessModelError } from '../../../../core/model-catalog.js';
import { parseWorkerHandle } from '../../lib/trigger-subscriptions.js';
import { isGeneralManagerChat } from '../../lib/general-manager.js';
import { ChatNotFoundError } from '../../lib/chat-kinds.js';
import { createRunInbox } from '../../../../core/run-outbox.js';

export const FLEET_MESSAGE_TAG = '[From Chief]';

/** A whole-number query param, or `fallback` when absent; anything else is a 400. */
function intParam(value, name, fallback) {
  if (value === undefined) return fallback;
  const n = Number(value);
  if (!Number.isInteger(n)) throw new FleetQueryError(`${name} must be a whole number, got ${JSON.stringify(value)}`, 400);
  return n;
}

/** `since` as epoch ms: a number, or an ISO time. */
function sinceParam(raw) {
  if (raw === undefined) return null;
  const value = String(raw);
  const n = /^\d+$/.test(value) ? Number(value) : Date.parse(value);
  if (!Number.isFinite(n)) throw new FleetQueryError(`since must be an ISO time or epoch ms, got ${JSON.stringify(value)}`, 400);
  return n;
}

/** A finished-run record from the run outbox, every field checked; a bad one throws naming the field. */
function runRecord({ id, name, status, summary, failureReason, costUsd, outputDir, agentName, agentAsk }) {
  const bad = (field, want) => new FleetQueryError(`task-finished: ${field} must be ${want}`, 400);
  if (typeof id !== 'string' || !/^[A-Za-z0-9._-]+$/.test(id)) throw bad('id', 'the run id (letters, digits, . _ -)');
  if (typeof name !== 'string' || !name.trim()) throw bad('name', 'a non-empty string');
  if (status !== 'Completed' && status !== 'Failed') throw bad('status', '"Completed" or "Failed"');
  if (!Array.isArray(summary) || !summary.every((l) => typeof l === 'string')) throw bad('summary', 'an array of strings');
  if (failureReason !== null && typeof failureReason !== 'string') throw bad('failureReason', 'a string or null');
  if (typeof costUsd !== 'number' || !Number.isFinite(costUsd)) throw bad('costUsd', 'a number');
  if (typeof outputDir !== 'string' || !outputDir) throw bad('outputDir', 'a non-empty string');
  if (agentName !== undefined && (typeof agentName !== 'string' || !agentName.trim())) throw bad('agentName', 'a non-empty string when present');
  if (agentAsk !== undefined) {
    const text = (v) => typeof v === 'string' && v.trim();
    if (!agentAsk || typeof agentAsk !== 'object' || !text(agentAsk.slug) || !text(agentAsk.question)) throw bad('agentAsk', 'an object { slug, question } of non-empty strings');
    if (agentName === undefined) throw bad('agentName', 'present when agentAsk is (it titles the chat)');
  }
  return { id, name, status, summary, failureReason, costUsd, outputDir, ...(agentName === undefined ? {} : { agentName }), ...(agentAsk === undefined ? {} : { agentAsk }) };
}

/** A tail bound out of range is the adapter's RangeError: the caller's mistake, 400. */
function sendError(res, err) {
  if (err instanceof RangeError) { res.status(400).json({ error: err.message }); return; }
  handleServiceError(res, err);
}

/**
 * @param {object} deps
 * @param {Record<string, object>} deps.kinds the chat-kind adapters by kind (lib/chat-kinds.js)
 * @param {() => {chats: Record<string, object>}} deps.activity the live chat-activity snapshot
 * @param {{chatCostTotals: () => Promise<Map<string, number>>}} deps.ledger the ledger projection
 * @param {number} deps.bootedAt epoch ms the server started
 * @param {(run: object) => Promise<string> | void} deps.taskFinished a finished background run
 *   (lib/fleet-updates.js#taskFinished); its answer says what became of the Chief note
 * @param {{subscribe: Function, unsubscribe: Function, list: Function}} deps.subscriptions
 *   the table (lib/trigger-subscriptions.js#createSubscriptionStore)
 * @param {{isLive: (worker: string) => boolean}} deps.delivery lib/trigger-subscriptions.js#createWorkerDelivery
 * @param {(task: string) => boolean} deps.hasTrigger whether a task is a registered trigger
 *   task (lib/trigger-daemon.js)
 * @param {(callerChatId: string, key: string) => void} deps.show ask the caller's tab to
 *   open chat `key` when its turn ends; throws a 409 ServiceError when it cannot
 *   (routes/realtime/chat.js#requestShow)
 * @param {string} deps.runOutboxDir where the supervisor writes every run report
 *   (core/run-outbox.js#runOutboxDir)
 * @param {(line: string) => void} [deps.runOutboxLog]
 * @param {() => number} [deps.now]
 * @returns {import('express').Router & { drainRunOutbox: () => Promise<{ delivered: number, stranded: string[] }> }}
 */
export default function fleetRouter({ kinds, activity, ledger, bootedAt, taskFinished, show, subscriptions, delivery, hasTrigger, runOutboxDir, runOutboxLog = console.error, now = Date.now } = {}) {
  if (!kinds?.general || !kinds?.workspace) throw new Error('fleetRouter requires { kinds: { general, workspace } } (lib/chat-kinds.js)');
  if (typeof activity !== 'function') throw new Error('fleetRouter requires { activity } (a chat-activity snapshot function)');
  if (!ledger) throw new Error('fleetRouter requires { ledger } (core/ledger-projection.js)');
  if (!Number.isFinite(bootedAt)) throw new Error('fleetRouter requires { bootedAt } (epoch ms)');
  if (typeof taskFinished !== 'function') throw new Error('fleetRouter requires { taskFinished } (lib/fleet-updates.js)');
  if (typeof show !== 'function') throw new Error('fleetRouter requires { show } (routes/realtime/chat.js#requestShow)');
  if (!subscriptions) throw new Error('fleetRouter requires { subscriptions } (lib/trigger-subscriptions.js)');
  if (!delivery) throw new Error('fleetRouter requires { delivery } (lib/trigger-subscriptions.js)');
  if (typeof hasTrigger !== 'function') throw new Error('fleetRouter requires { hasTrigger } (lib/trigger-daemon.js)');
  if (typeof runOutboxDir !== 'string' || !runOutboxDir) throw new Error('fleetRouter requires { runOutboxDir } (core/run-outbox.js#runOutboxDir)');
  const router = Router();

  /**
   * Check a finished-run record and hand it on: the ONE delivery, fed only by the run outbox.
   * The question first -- it is the step that can be refused -- so nothing reaches Chief for
   * a record whose question had nowhere to go.
   */
  const runs = createRunInbox({
    dir: runOutboxDir,
    log: runOutboxLog,
    deliver: async (body) => {
      const { agentAsk, ...run } = runRecord(body ?? {});
      // An agent wake-up that asked the owner: the question goes into that agent's own chat.
      if (agentAsk) {
        if (!kinds.agent) throw new Error('task-finished: this server has no agent chat kind to put the question in');
        await kinds.agent.ask(agentAsk.slug, { name: run.agentName, question: agentAsk.question });
      }
      // The outbox keeps the file until the Chief note is out (fleet-updates batches for a minute).
      const settled = Promise.resolve(taskFinished(run)).then((how) => {
        if (how === 'failed') throw new Error('the Chief note was not delivered (see the [FleetUpdates] line above)');
      });
      return { settled };
    },
  });
  const drainRunOutbox = () => runs.drain();
  router.drainRunOutbox = drainRunOutbox;

  /** The adapter for :kind, else a 404. */
  const kindOf = (name) => {
    if (!Object.prototype.hasOwnProperty.call(kinds, name)) {
      throw new FleetQueryError(`unknown chat kind ${JSON.stringify(name)} (known: ${Object.keys(kinds).join(', ')})`, 404);
    }
    return kinds[name];
  };

  /** Deliver without awaiting (see the module comment); a later failure is logged. */
  const deliverLater = (adapter, ref, text) => {
    adapter.deliver(ref, { text, tag: FLEET_MESSAGE_TAG }).catch((err) => {
      console.error(`[Fleet] delivery to ${chatKey(ref.projectId, ref.chatId)} failed:`, err.message);
    });
  };

  const requireText = (text, name) => {
    if (typeof text !== 'string' || !text.trim()) throw new FleetQueryError(`${name} must be non-empty text`, 400);
    return text.trim();
  };

  router.get('/', withErrorHandler('read the fleet', async (req, res) => {
    try {
      const q = req.query;
      res.json(await fleetRows({
        kinds,
        activity: activity(),
        costTotals: await ledger.chatCostTotals(),
        now: now(),
        bootedAt,
        scope: q.scope === undefined ? 'active' : String(q.scope),
        project: q.project === undefined ? null : String(q.project),
        since: sinceParam(q.since),
        exclude: q.exclude === undefined ? null : String(q.exclude),
        tail: intParam(q.tail, 'tail', OVERVIEW_TAIL_DEFAULT),
      }));
    } catch (err) { sendError(res, err); }
  }));

  router.get('/:kind/:projectId/:chatId/tail', withErrorHandler('read a chat tail', async (req, res) => {
    try {
      const { kind, projectId, chatId } = req.params;
      res.json(kindOf(kind).tail({ projectId, chatId }, {
        last: intParam(req.query.last, 'last', TAIL_DEFAULT_LAST),
        maxChars: intParam(req.query.maxChars, 'maxChars', TAIL_DEFAULT_CHARS),
      }));
    } catch (err) { sendError(res, err); }
  }));

  router.post('/:kind/:projectId/new-chat', withErrorHandler('start a fleet chat', async (req, res) => {
    try {
      const adapter = kindOf(req.params.kind);
      const { harness, model, text } = req.body || {};
      if (!AGENT_HARNESSES.includes(harness)) {
        throw new FleetQueryError(`harness must be one of ${legalHarnessesText()}, got ${JSON.stringify(harness)}`, 400);
      }
      let spec;
      if (model !== undefined && model !== null) {
        spec = requireText(model, 'model');
        const problem = harnessModelError(harness, spec);
        if (problem) throw new FleetQueryError(problem, 400);
      }
      const first = text === undefined ? null : requireText(text, 'text');
      const made = await adapter.newChat({ projectId: req.params.projectId }, { harness, model: spec });
      const ref = { projectId: req.params.projectId, chatId: made.chatId };
      if (first) deliverLater(adapter, ref, first);
      res.status(201).json({ ...made, key: chatKey(adapter.activityProjectId ?? ref.projectId, ref.chatId), firstMessage: !!first });
    } catch (err) { sendError(res, err); }
  }));

  /** A chat handle's adapter info, or null when no adapter finds the chat. */
  function chatInfoOrNull({ kind, projectId, chatId }) {
    if (!Object.prototype.hasOwnProperty.call(kinds, kind)) return null;
    try {
      return kinds[kind].info({ projectId, chatId });
    } catch (err) {
      if (err instanceof ChatNotFoundError) return null;
      throw err;
    }
  }

  router.get('/subscriptions', withErrorHandler('list trigger subscriptions', (req, res) => {
    res.json({ subscriptions: subscriptions.list(now()) });
  }));

  router.post('/subscriptions', withErrorHandler('subscribe a worker to a trigger task', async (req, res) => {
    try {
      const { task, worker, hours } = req.body ?? {};
      const target = requireText(task, 'task');
      const w = parseWorkerHandle(worker);
      // Event payloads go to WORKERS; the General Manager hears of them only as fleet
      // notes (plan 2026-11-02-gm-super-agent-router.md, Risks and guards).
      if (w.type !== 'thread' && isGeneralManagerChat(chatInfoOrNull(w))) {
        throw new FleetQueryError(`worker ${worker} is a General Manager chat; subscribe a project's chat or thread instead`, 400);
      }
      if (!hasTrigger(target)) throw new FleetQueryError(`task ${JSON.stringify(target)} is not a registered trigger task (unknown, or it has no valid Trigger:)`, 400);
      if (!delivery.isLive(worker)) throw new FleetQueryError(`worker ${worker} is not live; nothing was subscribed`, 409);
      res.status(201).json(await subscriptions.subscribe({ task: target, worker, hours }, now()));
    } catch (err) { sendError(res, err); }
  }));

  router.delete('/subscriptions/:task', withErrorHandler('unsubscribe a trigger task', async (req, res) => {
    try {
      res.json({ removed: await subscriptions.unsubscribe(req.params.task, now()) });
    } catch (err) { sendError(res, err); }
  }));

  router.post('/task-finished', withErrorHandler('hear of a finished background run', (req, res) => {
    res.status(202).json({ accepted: true });
    // Not awaited: an ASK can wait minutes behind a running agent turn, and the supervisor only rings.
    drainRunOutbox().catch((err) => runOutboxLog(`[RunOutbox] drain failed; the reports are still on disk: ${err.message}`));
  }));

  router.post('/:kind/:projectId/:chatId/message', withErrorHandler('message a fleet chat', async (req, res) => {
    try {
      const { kind, projectId, chatId } = req.params;
      const adapter = kindOf(kind);
      const text = requireText(req.body?.text, 'text');
      const key = chatKey(adapter.activityProjectId ?? projectId, chatId);
      const chat = adapter.info({ projectId, chatId });
      if (chat.archived) throw new FleetQueryError(`chat ${key} is archived; unarchive it first`, 409);
      if (req.body?.from === key) throw new FleetQueryError(`chat ${key} is the sender's own chat`, 409);
      const live = activity().chats[key];
      deliverLater(adapter, { projectId, chatId }, text);
      res.status(202).json({ accepted: true, key, whenTurnEnds: !!live && (live.state === 'running' || live.state === 'queued') });
    } catch (err) { sendError(res, err); }
  }));

  router.post('/:kind/:projectId/:chatId/show', withErrorHandler('show a fleet chat', async (req, res) => {
    try {
      const { kind, projectId, chatId } = req.params;
      const from = req.body?.from;
      const generalPrefix = `${GENERAL_PROJECT_ID}/`;
      if (typeof from !== 'string' || !from.startsWith(generalPrefix) || from.length === generalPrefix.length) {
        throw new FleetQueryError(`from must be the calling General chat's key "${generalPrefix}<chatId>", got ${JSON.stringify(from)}`, 400);
      }
      const adapter = kindOf(kind);
      const key = chatKey(adapter.activityProjectId ?? projectId, chatId);
      const chat = adapter.info({ projectId, chatId });
      if (chat.archived) throw new FleetQueryError(`chat ${key} is archived; unarchive it first`, 409);
      if (from === key) throw new FleetQueryError(`chat ${key} is the caller's own chat, already on screen`, 409);
      show(from.slice(generalPrefix.length), key);
      res.status(202).json({ accepted: true, key, whenTurnEnds: true });
    } catch (err) { sendError(res, err); }
  }));

  return router;
}

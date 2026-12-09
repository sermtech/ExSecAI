/**
 * chat_control's shared rules -- "start a fresh chat" / "rewind to my last message" /
 * "fork this", ASKED OF THE AGENT. Both chat surfaces use this one copy: the General
 * chat (routes/realtime/chat.js) and workspace agent chats
 * (workspace-agent-manager.js#requestControl). Each surface supplies its own moves;
 * what is shared is how a request is validated and that it runs only once THAT chat's
 * turn has ended -- a rewind run mid-turn would tear down the very turn that asked, and
 * the agent's one-line reply must land in the chat it was said in.
 *
 * HARNESS AND MODEL (plan docs/plans/2026-10-21-general-manager.md, B3): `new_chat` and
 * `fork` take an optional `harness` (one of core/agent-harness.js#AGENT_HARNESSES) and
 * `model`; `set_model` changes this chat's model. Omitted = the source chat's (the
 * chat-kind adapter's `newChat` fills the defaults, lib/chat-kinds.js). Nothing here
 * names a harness: the list and the catalog answer.
 */
import { AGENT_HARNESSES, legalHarnessesText } from '../../../core/agent-harness.js';
import { harnessModelError } from '../../../core/model-catalog.js';

export const CHAT_CONTROL_ACTIONS = Object.freeze(['new_chat', 'rewind', 'fork', 'set_model']);
export const MAX_CARRY_SUMMARY = 4000;
const CONTROL_POLL_MS = 200;

/** @param {number} status @param {string} error */
export const refuse = (status, error) => ({ status, body: { error } });

/** Refusal text for a carry summary that is not non-empty text within the cap, else null. */
function carrySummaryError(carrySummary) {
  return (typeof carrySummary !== 'string' || !carrySummary.trim() || carrySummary.length > MAX_CARRY_SUMMARY)
    ? `carrySummary must be non-empty text of at most ${MAX_CARRY_SUMMARY} characters`
    : null;
}

/**
 * Validate one request against the chat's messages and describe it.
 * `anchorId` is the user message that started the running turn (null: the newest user
 * message); a rewind counts `count` user messages back from it, so the request goes too.
 * `harness` is the SOURCE chat's harness: a requested model is checked against the
 * catalog of the harness the result will run on, and a fork onto ANOTHER harness
 * cannot copy the transcript (each chat is single-harness for life), so it becomes a
 * new chat there carrying a summary -- `carrySummary` is then required.
 * @param {{ action?: any, count?: any, carrySummary?: any, harness?: any, model?: any }} req
 * @param {{ messages: Array<{id?: string, role?: string, content?: any}>, anchorId?: string|null, harness: string }} chat
 * @returns {{ job: object } | { status: number, body: { error: string } }}
 */
export function planChatControl({ action, count, carrySummary, harness, model } = {}, { messages, anchorId = null, harness: sourceHarness }) {
  if (!CHAT_CONTROL_ACTIONS.includes(action)) return refuse(400, `action must be one of ${CHAT_CONTROL_ACTIONS.join(', ')}`);
  const startsChat = action === 'new_chat' || action === 'fork';
  if (harness !== undefined && !startsChat) {
    return refuse(400, `harness applies to new_chat and fork only: a chat keeps its harness for life (start a new chat or fork onto another)`);
  }
  if (model !== undefined && !startsChat && action !== 'set_model') {
    return refuse(400, 'model applies to new_chat, fork and set_model only');
  }
  if (harness !== undefined && !AGENT_HARNESSES.includes(harness)) {
    return refuse(400, `harness must be one of ${legalHarnessesText()}, got ${JSON.stringify(harness)}`);
  }
  if (action === 'set_model' && model === undefined) return refuse(400, 'set_model needs model: the model to switch this chat to');
  const job = { action };
  if (harness !== undefined) job.harness = harness;
  if (model !== undefined) {
    if (typeof model !== 'string' || !model.trim()) return refuse(400, 'model must be a non-empty model name');
    const problem = harnessModelError(harness ?? sourceHarness, model.trim());
    if (problem) return refuse(400, problem);
    job.model = model.trim();
  }
  const onto = [job.harness ? ` on ${job.harness}` : '', job.model ? ` with ${job.model}` : ''].join('');
  if (action === 'rewind') {
    const n = count === undefined ? 1 : count;
    if (!Number.isInteger(n) || n < 1) return refuse(400, 'count must be a whole number of 1 or more');
    const users = messages.filter((m) => m && m.role === 'user');
    const anchor = users.findIndex((m) => m.id === (anchorId ?? users.at(-1)?.id));
    const target = anchor >= n ? users[anchor - n] : null;
    if (!target) return refuse(400, `nothing to rewind: only ${Math.max(anchor, 0)} earlier message(s) from the user in this chat`);
    job.targetMessageId = target.id;
    const words = String(target.content || '').replace(/\s+/g, ' ').trim();
    job.description = `rewind to before "${words.length > 60 ? words.slice(0, 57) + '...' : words}"`;
  } else if (action === 'new_chat') {
    if (carrySummary !== undefined) {
      const problem = carrySummaryError(carrySummary);
      if (problem) return refuse(400, problem);
      job.carrySummary = carrySummary.trim();
    }
    job.description = `start a fresh chat${onto}${job.carrySummary ? ' carrying a summary' : ''}`;
  } else if (action === 'set_model') {
    job.description = `switch this chat to ${job.model}`;
  } else if (job.harness !== undefined && job.harness !== sourceHarness) {
    if (carrySummary === undefined) {
      return refuse(400, `a fork onto ${job.harness} cannot copy this ${sourceHarness} transcript (a chat is single-harness): `
        + 'pass carrySummary, a short summary written for the new chat');
    }
    const problem = carrySummaryError(carrySummary);
    if (problem) return refuse(400, problem);
    job.crossHarness = true;
    job.carrySummary = carrySummary.trim();
    job.description = `fork this chat${onto} carrying a summary`;
  } else {
    job.description = `fork this chat${onto}`;
  }
  return { job };
}

/**
 * Resolve once `isRunning()` reads false, polled every `pollMs` -- how this queue waits
 * for a chat's turn to end (MainChatPool#deliver used it too until 2026-10-29; a note
 * now waits in the chat's prompt queue). Checked at once: an idle chat resolves on
 * the next tick.
 * @param {() => boolean} isRunning
 * @param {number} [pollMs]
 * @returns {Promise<void>}
 */
export function whenIdle(isRunning, pollMs = CONTROL_POLL_MS) {
  return new Promise((resolve) => {
    const check = () => (isRunning() ? setTimeout(check, pollMs) : resolve());
    check();
  });
}

/**
 * One queued action per chat, run once that chat stops answering. Polled on the
 * surface's own `isRunning(key)` rather than driven by activity rows: an interjection
 * turn never reports `running`, so a row-driven queue waited for a LATER turn (review
 * 2026-10-18).
 * @param {{ isRunning: (key: string) => boolean, run: (job: object) => Promise<void>,
 *   onError: (job: object, err: Error) => void, label: string, pollMs?: number }} deps
 */
export function createChatControlQueue({ isRunning, run, onError, label, pollMs = CONTROL_POLL_MS }) {
  /** key -> the queued job, until that chat's turn ends. */
  const pending = new Map();

  /** @param {string} key */
  async function runWhenIdle(key) {
    await whenIdle(() => isRunning(key), pollMs);
    const job = pending.get(key);
    if (!job) return;
    pending.delete(key);
    console.log(`${label} control run chat=${key} action=${job.action}`);
    Promise.resolve().then(() => run(job)).catch((err) => {
      console.error(`${label} control failed chat=${key} action=${job.action}:`, err.message);
      onError(job, err);
    });
  }

  /**
   * Queue `job` for `key`; 409 while one is already queued. Returns {status, body}.
   * @param {string} key @param {{action: string, description: string}} job
   */
  function enqueue(key, job) {
    const queued = pending.get(key);
    if (queued) return refuse(409, `already queued for this chat: ${queued.description}`);
    pending.set(key, job);
    console.log(`${label} control queued chat=${key} action=${job.action}`);
    setImmediate(() => runWhenIdle(key));
    return { status: 200, body: { queued: true, action: job.action, description: job.description } };
  }

  return { enqueue };
}

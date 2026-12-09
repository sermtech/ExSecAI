/**
 * capabilities/index.js -- the capability registry (docs/plans/2026-09-28-chat-capabilities.md,
 * section 6, step 2).
 *
 * One module per feature declares its actions, their risk tier and params schema, and a
 * job adapter. From that ONE declaration come the HTTP surface (routes/system/capabilities.js),
 * the chat agent tools, the cards and the single `capability-job` stream topic.
 *
 * Rules held here, not in the modules:
 *   - `spend` NEVER runs from invoke. It becomes a pending confirmation card; only
 *     `confirm(cardId)` runs it, and only once (the card is claimed synchronously).
 *   - `irreversible` actions are refused at registration in v1: nothing is exposed that
 *     cannot be undone, confirm tap or not.
 *   - A capability with `clientAction` answers `start` / `open` with a client-action card:
 *     the browser starts the thing (a mic, a screen share), then reports `started`.
 *   - Cards carry ids, a title and the approved params. Never output.
 *
 * The registry is a FACTORY (createCapabilityRegistry) rather than the module-level
 * CAPABILITIES list sketched in 6.1: the modules list, the loopback base URL and the data
 * root are only known at server boot, where index.js wires them.
 */
import { ServiceError } from '../../../../core/service-error.js';
import { compileParamsSchema, validateParams } from './validate.js';

export const RISKS = Object.freeze(['read', 'write', 'spend', 'irreversible']);
export const CLIENT_ACTION_TYPES = Object.freeze(['start_recording', 'open_live_assist']);
/** Action names that, on a capability with `clientAction`, produce a client-action card. */
export const CLIENT_ACTION_NAMES = Object.freeze(['start', 'open']);
export const JOB_TOPIC = 'capability-job';

/**
 * A capability job's live state -- what `job.snapshot(id)` returns and the
 * `capability-job:<capability>/<id>` topic carries (plan 6.6).
 * @typedef {Object} JobSnapshot
 * @property {string} capability
 * @property {string} id
 * @property {string} title
 * @property {'submitted'|'working'|'input_required'|'completed'|'failed'|'canceled'} status
 * @property {number} [startedAt]
 * @property {number} [endedAt]
 * @property {{done:number, total?:number, label?:string}} [progress]
 * @property {Array<{ts?:number|string, who?:string, text:string}>} feed  last 50, each <= 2000 chars
 * @property {{text:string}} [result]
 * @property {string} page
 * @property {Array<{action:string, label:string, risk:string}>} controls
 */

const NAME_RE = /^[a-z][a-z0-9_]*$/;

export class CapabilityError extends ServiceError {}

function fail(message, status) {
  return new CapabilityError(message, status);
}

function requireString(value, where) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`${where} must be a non-empty string`);
  }
}

function requireFunction(value, where) {
  if (typeof value !== 'function') throw new Error(`${where} must be a function`);
}

/** Validate one module's declaration. THROWS naming the module and the field. */
function checkModule(mod) {
  if (!mod || typeof mod !== 'object') throw new Error('capability module must be an object');
  if (typeof mod.id !== 'string' || !NAME_RE.test(mod.id)) {
    throw new Error(`capability id ${JSON.stringify(mod.id)} must match ${NAME_RE}`);
  }
  const at = `capability "${mod.id}"`;
  requireString(mod.title, `${at}.title`);
  requireString(mod.description, `${at}.description`);
  if (mod.page !== undefined) requireFunction(mod.page, `${at}.page`);

  if (!mod.actions || typeof mod.actions !== 'object' || Object.keys(mod.actions).length === 0) {
    throw new Error(`${at} must declare at least one action`);
  }
  for (const [name, action] of Object.entries(mod.actions)) {
    const where = `${at}.actions.${name}`;
    if (!NAME_RE.test(name)) throw new Error(`${where}: action name must match ${NAME_RE}`);
    if (!action || typeof action !== 'object') throw new Error(`${where} must be an object`);
    if (!RISKS.includes(action.risk)) {
      throw new Error(`${where}.risk must be one of ${RISKS.join(' | ')}, got ${JSON.stringify(action.risk)}`);
    }
    if (action.risk === 'irreversible') {
      throw new Error(`${where}: irreversible actions are not exposed in v1 (plan 2026-09-28 section 4.3)`);
    }
    requireString(action.summary, `${where}.summary`);
    compileParamsSchema(action.params, `${where}.params`);
    requireFunction(action.run, `${where}.run`);
    if (action.risk === 'spend') requireFunction(action.describe, `${where}.describe`);
    if (action.title !== undefined) requireFunction(action.title, `${where}.title`);
  }

  if (!mod.job || typeof mod.job !== 'object') throw new Error(`${at}.job (the job adapter) is required`);
  requireFunction(mod.job.snapshot, `${at}.job.snapshot`);
  requireFunction(mod.job.watch, `${at}.job.watch`);

  if (mod.clientAction !== undefined) {
    if (!mod.clientAction || !CLIENT_ACTION_TYPES.includes(mod.clientAction.type)) {
      throw new Error(`${at}.clientAction.type must be one of ${CLIENT_ACTION_TYPES.join(' | ')}`);
    }
    requireString(mod.clientAction.label, `${at}.clientAction.label`);
    if (!CLIENT_ACTION_NAMES.some((n) => n in mod.actions)) {
      throw new Error(`${at} declares clientAction but no "${CLIENT_ACTION_NAMES.join('" or "')}" action`);
    }
  }
}

/**
 * The exact 6.4 envelope line. `<` is written as \u003c inside the JSON so a title can
 * never close the tag early; JSON.parse restores it.
 */
export function cardEnvelope(card) {
  const ref = { v: 1, id: card.id, capability: card.capability, kind: card.kind, title: card.title };
  return `<exsecai-card>${JSON.stringify(ref).replace(/</g, '\\u003c')}</exsecai-card>`;
}

/** Tool result text: the human line for the model, plus the envelope when there is a card. */
export function toolResultText({ text, card }) {
  return card ? `${text}\n${cardEnvelope(card)}` : text;
}

/** Split a job topic param `<capability>/<id>` on the FIRST slash. */
export function parseJobParam(param) {
  const i = typeof param === 'string' ? param.indexOf('/') : -1;
  if (i <= 0 || i === param.length - 1) {
    throw new Error(`${JOB_TOPIC} needs a "<capability>/<id>" parameter, got ${JSON.stringify(param)}`);
  }
  return { capability: param.slice(0, i), id: param.slice(i + 1) };
}

/**
 * @param {object} deps
 * @param {object[]} deps.modules
 * @param {Function} deps.api - createLoopbackApi(...)
 * @param {object} deps.cardStore - createCardStore(...)
 * @param {string} deps.projectRoot
 * @param {string} deps.dataRoot
 * @param {() => number} [deps.now]
 * @param {(caller: string|null) => Promise<boolean>} [deps.confirmRequired] - whether a
 *   spend from this caller needs a confirm card. Default: always. index.js exempts the
 *   General Manager while `gm_confirm_cards` is off (owner decision 2026-11-03,
 *   docs/plans/2026-11-02-gm-super-agent-router.md); an exempt spend runs at once.
 */
export function createCapabilityRegistry({
  modules, api, cardStore, projectRoot, dataRoot, now = Date.now, confirmRequired = async () => true,
} = {}) {
  if (!Array.isArray(modules)) throw new Error('createCapabilityRegistry requires a modules array');
  requireFunction(api, 'api');
  if (!cardStore) throw new Error('createCapabilityRegistry requires a cardStore');
  requireFunction(now, 'now');
  requireFunction(confirmRequired, 'confirmRequired');

  const byId = new Map();
  for (const mod of modules) {
    checkModule(mod);
    if (byId.has(mod.id)) throw new Error(`capability "${mod.id}" is registered twice`);
    byId.set(mod.id, mod);
  }
  // `caller`: the chat key (`<projectId>/<chatId>`, chat-activity.js#chatKey) of the
  // chat whose agent invoked the action, else null. Set per invoke from the tool
  // (tools.js); a job adapter and a confirmed card run with null.
  const ctx = Object.freeze({ api, projectRoot, dataRoot, caller: null });

  function requireCapability(id) {
    const cap = typeof id === 'string' ? byId.get(id) : undefined;
    if (!cap) throw fail(`unknown capability ${JSON.stringify(id)} (known: ${[...byId.keys()].join(', ')})`, 400);
    return cap;
  }

  function requireAction(cap, name) {
    const action = typeof name === 'string' && Object.prototype.hasOwnProperty.call(cap.actions, name)
      ? cap.actions[name] : undefined;
    if (!action) {
      throw fail(`unknown action ${JSON.stringify(name)} for capability "${cap.id}" `
        + `(known: ${Object.keys(cap.actions).join(', ')})`, 400);
    }
    return action;
  }

  function requireValidParams(cap, name, action, params) {
    const err = validateParams(action.params, params);
    if (err) throw fail(`${cap.id}.${name}: ${err}`, 400);
  }

  function requireCard(id) {
    const card = cardStore.get(id, now());
    if (!card) throw fail(`card ${JSON.stringify(id)} not found`, 404);
    return card;
  }

  /** Run a module action. Its result must be `{ text, job? }`. */
  async function runAction(cap, name, action, params, runCtx = ctx) {
    let result;
    try {
      result = await action.run(params, runCtx);
    } catch (err) {
      // An upstream route's 4xx is the owner's (or the model's) problem and keeps its
      // status and text; anything else is a failure of the action itself.
      const status = err && err.status >= 400 && err.status < 500 ? err.status : 502;
      throw fail(`${cap.id}.${name} failed: ${(err && err.message) || err}`, status);
    }
    if (!result || typeof result.text !== 'string') {
      throw new Error(`${cap.id}.${name} returned no { text }`);
    }
    if (result.job !== undefined) {
      const jobId = result.job && result.job.id;
      if (!((typeof jobId === 'string' && jobId.length > 0) || Number.isFinite(jobId))) {
        throw new Error(`${cap.id}.${name} returned a job without an id`);
      }
    }
    return result;
  }

  function list() {
    return {
      capabilities: [...byId.values()].map((cap) => ({
        id: cap.id,
        title: cap.title,
        description: cap.description,
        actions: Object.entries(cap.actions).map(([name, a]) => ({
          name, risk: a.risk, summary: a.summary, params: a.params,
        })),
      })),
    };
  }

  /** A card's title: the action's own title(params) when it has one ("Move to HQ?"), capped. */
  function cardTitle(cap, actionName, action, p) {
    const t = action.title ? String(action.title(p)) : `${cap.title}: ${actionName}`;
    return t.slice(0, 120);
  }

  async function invoke({ capability, action: actionName, params, origin, caller } = {}) {
    const cap = requireCapability(capability);
    const action = requireAction(cap, actionName);
    const p = params === undefined ? {} : params;
    requireValidParams(cap, actionName, action, p);
    if (origin !== undefined && typeof origin !== 'string') throw fail('origin: expected string', 400);
    if (caller !== undefined && caller !== null && (typeof caller !== 'string' || !/^[^/]+\/[^/]+$/.test(caller))) {
      throw fail(`caller: expected a chat key "<projectId>/<chatId>", got ${JSON.stringify(caller)}`, 400);
    }

    if (cap.clientAction && CLIENT_ACTION_NAMES.includes(actionName)) {
      const card = cardStore.create({
        capability: cap.id, action: actionName, kind: 'client_action', state: 'pending',
        title: cap.clientAction.label, params: p,
        ...(action.describe ? { describe: String(action.describe(p)) } : {}),
        // WHICH client action -- so the browser never keeps its own capability->action map.
        clientAction: { type: cap.clientAction.type, label: cap.clientAction.label },
      }, now());
      return { text: `${cap.title}: a "${cap.clientAction.label}" card is shown to the user; `
        + 'it starts when they tap it.', card };
    }

    const exempt = action.risk === 'spend' && !(await confirmRequired(caller ?? null));
    if (action.risk === 'spend' && !exempt) {
      const describe = String(action.describe(p));
      const card = cardStore.create({
        capability: cap.id, action: actionName, kind: 'confirm', state: 'pending',
        title: cardTitle(cap, actionName, action, p), describe, params: p,
      }, now());
      return { text: `${cap.title} ${actionName} is ready to run (${describe}); a confirm card is `
        + 'shown to the user. Nothing has run yet.', card };
    }

    const result = await runAction(cap, actionName, action, p, caller ? Object.freeze({ ...ctx, caller }) : ctx);
    const text = exempt ? `${result.text}
(Ran without a confirm card: gm_confirm_cards is off.)` : result.text;
    if (!result.job) return { text };
    const card = cardStore.create({
      capability: cap.id, action: actionName, kind: 'job', state: 'running',
      title: cardTitle(cap, actionName, action, p), params: p, jobId: String(result.job.id),
    }, now());
    return { text, card };
  }

  function getCard(id) {
    return requireCard(id);
  }

  async function confirm(id) {
    const card = requireCard(id);
    if (card.kind !== 'confirm' || card.state !== 'pending') {
      throw fail(`card ${id} is not a pending confirmation (kind ${card.kind}, state ${card.state})`, 409);
    }
    // Claimed BEFORE the first await: a second confirm in the same tick sees 'running'
    // and gets a 409, so a tap cannot spend twice.
    cardStore.update(id, { state: 'running' }, now());

    const cap = byId.get(card.capability);
    try {
      if (!cap) throw new Error(`capability "${card.capability}" is no longer registered`);
      const action = requireAction(cap, card.action);
      requireValidParams(cap, card.action, action, card.params);
      const result = await runAction(cap, card.action, action, card.params);
      const updated = result.job
        ? cardStore.update(id, { kind: 'job', state: 'running', jobId: String(result.job.id) }, now())
        : cardStore.update(id, { state: 'done' }, now());
      return { text: result.text, card: updated };
    } catch (err) {
      const message = (err && err.message) || String(err);
      const updated = cardStore.update(id, { state: 'failed', error: message }, now());
      return { text: message, card: updated };
    }
  }

  function cancel(id) {
    const card = requireCard(id);
    if (card.kind === 'job' || card.state !== 'pending') {
      throw fail(`card ${id} is not pending (kind ${card.kind}, state ${card.state})`, 409);
    }
    return cardStore.update(id, { state: 'canceled' }, now());
  }

  function started(id, jobId) {
    if (typeof jobId !== 'string' || jobId.trim().length === 0) throw fail('jobId: expected a non-empty string', 400);
    const card = requireCard(id);
    if (card.kind !== 'client_action' || card.state !== 'pending') {
      throw fail(`card ${id} is not a pending client action (kind ${card.kind}, state ${card.state})`, 409);
    }
    return cardStore.update(id, { kind: 'job', state: 'running', jobId }, now());
  }

  /** The ONE hub descriptor for every capability's live job card (6.6). */
  function jobTopicDescriptor() {
    const resolve = (param) => {
      const { capability, id } = parseJobParam(param);
      const cap = byId.get(capability);
      if (!cap) throw new Error(`${JOB_TOPIC}: unknown capability ${JSON.stringify(capability)}`);
      return { cap, id };
    };
    return {
      name: JOB_TOPIC,
      compute(param) {
        const { cap, id } = resolve(param);
        return cap.job.snapshot(id, ctx);
      },
      watch(param) {
        const { cap, id } = resolve(param);
        const paths = cap.job.watch(id, ctx);
        if (!Array.isArray(paths)) throw new Error(`${cap.id}.job.watch must return an array of paths`);
        return paths;
      },
    };
  }

  return {
    list,
    invoke,
    getCard,
    confirm,
    cancel,
    started,
    jobTopicDescriptor,
    getCapability: (id) => byId.get(id) ?? null,
  };
}

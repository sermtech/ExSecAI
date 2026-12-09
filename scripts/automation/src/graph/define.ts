/**
 * The module contract a hand-authored automation exports.
 *
 * An automation lives at `DATA_ROOT/AUTOMATIONS/<name>.ts` and default-exports
 * `defineAutomation({ id, label, build })`. The host loads the module, calls
 * `build` ONCE PER RUN, and executes the graph it returns.
 *
 * ---------------------------------------------------------------------------
 * WHY `build(caps)` AND NOT MODULE-LEVEL `bind*` FUNCTIONS
 * ---------------------------------------------------------------------------
 *
 * The first automation (`morning-readiness.declared.ts`) reached its capabilities
 * through module-level `let google` / `let account` / `let sink` plus `bindGoogle`
 * and friends. That works for one test file driving one run at a time, and breaks
 * the moment anything else runs:
 *
 *   - TWO CONCURRENT RUNS SHARE THE MODULE. A second automation binding its own
 *     Google client overwrites the first one's mid-run. Node caches a module per
 *     URL, so there is exactly one `let` for the whole process.
 *   - AN UNBOUND CAPABILITY FAILS AS A DEGRADED SUCCESS. `google` is `undefined`
 *     until something binds it, so calling it throws INSIDE a step body -- and a
 *     step body's throw is routed down its `error` edge, which is what that edge
 *     is for. The run then completes and reports "calendar UNAVAILABLE", which is
 *     confident and wrong: the calendar was never asked. A forgotten wiring bug
 *     would read as an outage.
 *
 * Capabilities as arguments make both impossible: each run gets its own closure,
 * and a missing capability is a `TypeError` at build time, before any node runs.
 */

import { attachment, ctxOf, step } from './authoring.ts';
import type { Decl, Options, Workflow } from './authoring.ts';
import type { NodeId } from './schema.ts';
import type { Ctx, TriggerEvent } from './contracts.ts';

/** Re-exported so an automation module needs one import, not three. */
export type { Ctx, TriggerEvent };

/**
 * The `google-all` skill CLI. Injected rather than imported: this subtree may not
 * import from the rest of `scripts/`, and a test must be able to run a graph
 * without a Google account.
 */
export interface GoogleCli {
  (command: string, args: readonly string[]): Promise<unknown>;
}

/**
 * A durable write that HONOURS THE IDEMPOTENCY KEY: the same key never writes
 * twice. The key comes from `Ctx.key(stepId)`, which is derived from the trigger
 * identity, so a re-run of the same event is refused rather than duplicated.
 */
export interface Sink {
  (key: string, summary: string): Promise<void>;
}

/** What `notify` reports back. Never a throw -- a dead channel is not a dead run. */
export interface NotifyResult {
  readonly sent: boolean;
  /**
   * Why nothing was sent. `already-notified` means this key has been used and the
   * message was suppressed on purpose; anything else means the channel refused or
   * failed, and THE KEY IS STILL FREE for a later run to spend.
   */
  readonly reason?: string;
}

/**
 * Push one message to the owner, AT MOST ONCE PER KEY.
 *
 * The key is the whole point. `prompt-daily-briefing.md` says "Call `notify` AT
 * MOST ONCE per run" in English, and an English sentence is a request. Keyed on
 * `Ctx.key(stepId)` -- which carries the TRIGGER's identity -- it is a property of
 * the machine instead.
 *
 * ONLY A SEND SPENDS THE KEY. A channel that is switched off returns
 * `{sent:false, reason:'telegram-disabled'}` and leaves the key unclaimed, so
 * turning Telegram on later still gets the message. Recording it either way would
 * suppress the real notification permanently, and silently -- indistinguishable
 * from having notified.
 */
export interface Notify {
  (key: string, text: string): Promise<NotifyResult>;
}

/** One button of an `ask`: what the owner sees, and what the step gets back. */
export interface AskChoice {
  readonly label: string; // 1..40 characters
  readonly value: string; // /^[a-z0-9_-]{1,32}$/, unique within the ask
}

/** What `ask` reports back. Never a throw for a channel condition -- branch on it. */
export interface AskResult {
  readonly answered: boolean;
  /** The tapped choice's VALUE, or null. Anything but an answer means NOT approved. */
  readonly choice: string | null;
  readonly askId?: string;
  readonly reason?: 'expired' | 'cancelled' | 'telegram-disabled' | 'blocked'
    | 'dashboard-unreachable' | 'dashboard-connection-lost' | 'preview' | string;
}

/**
 * Message the owner on Telegram with buttons (default Approve/Deny) and WAIT for
 * his tap, at most `timeoutMinutes` (default 60, max 1440). One message per key:
 * the host sends `<automationId>:<key>` and the dashboard returns the stored ask
 * (and its answer) for a key it has seen, so a re-fire never asks twice. Throws
 * only on bad arguments. Plan: docs/plans/2026-10-02-telegram-approval-buttons.md.
 */
export interface Ask {
  (key: string, question: string,
   opts?: { choices?: readonly AskChoice[]; timeoutMinutes?: number }): Promise<AskResult>;
}

/**
 * The automation's own memory across runs.
 *
 * `ambient-watch`, `commitment-scan`, `wl2-summarize-next` and
 * `pinterest-pin-from-queue` each hand-roll a prose `_output/STATE.md` and ask a
 * model to keep it accurate. This is that, as data: JSON, one file, atomic.
 *
 * `read` answers `{}` on the first run -- an absent cursor is the beginning, not
 * an error. An UNPARSEABLE one throws, because silently starting over is how a
 * dedup ledger re-notifies everything it has ever seen.
 */
export interface State {
  read(): Promise<Record<string, unknown>>;
  write(value: Record<string, unknown>): Promise<void>;
}

/**
 * Read, write and list files under the owner's DATA ROOT.
 *
 * Every path is RELATIVE to that root and resolved against it: there is no way to
 * name an absolute path and no way to escape, because the host resolves each one
 * through the same containment rule its own file routes use. The bound is the
 * data root and NOT a code repository -- reaching one of those is what an agent
 * step's `cwd` is for.
 *
 * TWO PERMISSIONS, NOT ONE. `file:read` and `file:write` are declared separately
 * because they do not cost the world the same thing; `list` answers to
 * `file:read`, since looking is reading. That is the whole reason `file` is
 * namespaced while `state` -- whose read and write are the same permission over
 * the automation's own cursor -- is not.
 *
 * `read` THROWS on a missing file rather than answering `''`. An empty string is
 * what a drained queue looks like, and a cursor that reads as absent is how a
 * dedup ledger re-surfaces everything it has ever seen. Ask `list` first if the
 * file may legitimately not be there.
 */
export interface FileStore {
  read(relPath: string): Promise<string>;
  write(relPath: string, content: string): Promise<void>;
  /** The NAMES in a directory, not paths -- each is usable as a `read` argument. */
  list(relDir: string): Promise<string[]>;
}

/**
 * How much a step's agent session may do. TWO tiers, by owner ruling.
 *
 * AN UNAVOIDABLE MIRROR of `scripts/core/agent-access.js#AGENT_ACCESS`. This
 * subtree may not import from the rest of `scripts/`, and the host cannot import
 * a TypeScript union, so the vocabulary exists twice on purpose -- exactly as
 * `CAPABILITY_NAMES` does. `test/automation-agent.test.js` compares the two and
 * fails if they diverge, which is what the root rail requires of any mirror.
 */
export const AGENT_ACCESS_TIERS = ['read-only', 'full'] as const;
export type AgentAccess = (typeof AGENT_ACCESS_TIERS)[number];

/** What the host is asked to run. `cwd: null` means the task's own run directory. */
export interface AgentSpec {
  readonly harness: string;
  readonly access: AgentAccess;
  readonly cwd: string | null;
  readonly model: string | null;
  readonly timeoutMs?: number;
}

/** What one agent session produced. */
export interface AgentRun {
  readonly text: string;
  readonly costUsd: number;
  readonly turns: number;
}

/**
 * Run a full agent session -- pi, claude-code, or another harness later.
 *
 * THE ONE CAPABILITY `uses` CANNOT BOUND. Every other capability is a named
 * action the host refuses outside the declaration; an agent does whatever its
 * harness permits inside its working directory, and this host cannot see in. So
 * the declaration says WHICH HARNESS may be reached (`agent:claude-code`), the
 * node says at WHICH TIER, and the plan prints both plus the working directory --
 * because visibility is the only control left once the session starts.
 */
export interface AgentRunner {
  (spec: AgentSpec, prompt: string, signal: AbortSignal): Promise<AgentRun>;
}

export interface LlmOptions {
  /** `provider/id`. Absent means the app's own default model. */
  readonly model?: string;
  /** Absent means the host's default, which is SHORT -- see `automation-llm.js`. */
  readonly timeoutMs?: number;
}

/**
 * ONE MODEL TURN. Not an agent session.
 *
 * `agent` runs a whole pi or claude-code session at an access tier, with a
 * working directory and a harness, because sometimes that is what the work is.
 * This is the other instrument: no tools, no filesystem, no session to steer --
 * ask once, get the answer, account the cost.
 *
 * `choose` EXISTS BECAUSE ONE CALLER PICKS A GRAPH EDGE FROM THE ANSWER.
 * A branch body that got prose back would have to parse an enum out of it, in
 * every automation that wants the pattern, and a parse miss silently takes a
 * branch nobody chose. So the closed set is the capability's problem, not the
 * template's: `choice` is drawn from `choices` or the call throws. It never
 * returns the model's raw text as a choice.
 */
export interface Llm {
  ask(prompt: string, opts?: LlmOptions): Promise<string>;
  choose<T extends string>(
    prompt: string,
    choices: readonly T[],
    opts?: LlmOptions,
  ): Promise<{ choice: T; why: string }>;
}

/** One table row: column name -> cell text. Every value is a string; structures are JSON-encoded on write. */
export type TableRow = Readonly<Record<string, string>>;

/**
 * CSV tables in the automation's own `data/` folder (`data/<table>.csv`), for data
 * the OWNER keeps: a client list, a communications log. Not `state`, which is the
 * engine's own memory and nobody opens.
 *
 * Declared `table:<name>`, one entry per table; read and write share it. A
 * missing table THROWS from `read` and `lookup` (a typo must not read as an empty
 * table); `append` and `upsert` create it. Writes are serialized per table and
 * locked across processes, and the file is replaced atomically.
 *
 * `lookup` compares text exactly. `upsert` REFUSES a row whose key column differs
 * from the value matched on, because that row could never be found again.
 */
export interface TableStore {
  read(table: string): Promise<TableRow[]>;
  lookup(table: string, key: string, match: string | number): Promise<TableRow | null>;
  append(table: string, row: Readonly<Record<string, unknown>>): Promise<TableRow>;
  upsert(
    table: string,
    key: string,
    match: string | number,
    row: Readonly<Record<string, unknown>>,
  ): Promise<{ row: TableRow; created: boolean }>;
}

/** What `publish` is asked to host: a data-root-relative path inside the automation's folder, and a slug. */
export interface PublishRequest {
  readonly path: string;
  readonly name: string;
}

/** Where the site is reachable: localhost first, then each LAN address, then Tailscale when the hub reports one. */
export interface PublishResult {
  readonly name: string;
  readonly urls: readonly string[];
}

/**
 * Host a local HTML file or folder on the owner's local-sites hub (localhost,
 * LAN and Tailscale) and return its URLs. Declared by bare name: reaching the
 * network at all is the whole decision, and the hub has NO AUTH, so anything
 * published is readable by every device that can reach this machine.
 */
export interface Publish {
  (request: PublishRequest): Promise<PublishResult>;
}

/** The methods `http:<host>` covers (reads) and `http-write:<host>` covers (writes). */
export const HTTP_READ_METHODS = ['GET', 'HEAD'] as const;
export const HTTP_WRITE_METHODS = ['POST', 'PUT', 'PATCH', 'DELETE'] as const;
export type HttpMethod = (typeof HTTP_READ_METHODS)[number] | (typeof HTTP_WRITE_METHODS)[number];

/**
 * A host as `uses` names it: lower case letters, digits, "." and "-", labels that do not
 * start or end with "-", and an optional `:port`. Written the way `URL#host` prints it
 * (lower case, the scheme's default port dropped), so the declaration and the call are
 * compared as the same string. IPv6 literals are not supported.
 */
export const HTTP_HOST_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*(:[0-9]{1,5})?$/;

/**
 * The NAME of a secret (`EXSECAI_CRED_<NAME>` in the environment). Upper case letters,
 * digits and "_": it becomes part of an environment variable name.
 */
export const CREDENTIAL_NAME_RE = /^[A-Z0-9_]+$/;
export const CREDENTIAL_ENV_PREFIX = 'EXSECAI_CRED_';

/** How a request authenticates. The host reads the secret; it never reaches the node. */
export interface HttpAuth {
  readonly kind: 'bearer' | 'header';
  /** The secret's NAME, e.g. `GITHUB_TOKEN` for `EXSECAI_CRED_GITHUB_TOKEN`. */
  readonly credential: string;
  /** The header that carries it when `kind` is `header`. */
  readonly header?: string;
}

export interface HttpRequest {
  readonly method: HttpMethod;
  readonly url: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string;
  readonly timeoutMs?: number;
  readonly auth?: HttpAuth;
  /** `auto` (the default) parses JSON when the response says it is JSON. */
  readonly response?: 'auto' | 'json' | 'text';
}

/** A non-2xx status is a RESPONSE here, not an error: `failOnStatus` on the node decides. */
export interface HttpResponse {
  readonly status: number;
  readonly ok: boolean;
  /** The final address, after any same-host redirects. */
  readonly url: string;
  readonly contentType: string | null;
  readonly body: unknown;
}

/**
 * Call a web address. TWO permissions, ONE object: `http:<host>` covers GET and HEAD to
 * that host, `http-write:<host>` covers POST, PUT, PATCH and DELETE, and the host
 * (`scripts/supervisor/automation-http.js`) picks which one a call needs from its method.
 *
 * The HOST is what `uses` bounds, so a redirect to another host THROWS instead of being
 * followed: following it would reach a host nobody granted. The credential is resolved
 * inside the host and scrubbed from anything that comes back, so it cannot reach a node
 * body, an output, a run record or a preview journal.
 */
export interface Http {
  request(request: HttpRequest): Promise<HttpResponse>;
}

export interface AutomationCapabilities {
  readonly google: GoogleCli;
  readonly sink: Sink;
  readonly notify: Notify;
  readonly state: State;
  readonly file: FileStore;
  readonly agent: AgentRunner;
  readonly llm: Llm;
  readonly table: TableStore;
  readonly publish: Publish;
  readonly http: Http;
  readonly ask: Ask;
  /**
   * The task's `Automation Account:` field, or `null` when it has none.
   *
   * Configuration rather than a capability, carried here for the same reason the
   * capabilities are: it belongs to ONE RUN, so it must not be a module-level
   * `let`. Nullable because most automations will not want one, and an automation
   * that DOES must refuse in `build` -- which runs before any node, so a missing
   * account stops the run instead of degrading it.
   */
  readonly account: string | null;
}

/**
 * The capability names the host supplies, as data.
 *
 * The host's builder (`scripts/supervisor/automation-capabilities.js`) is an
 * unavoidable mirror of the interface above -- it is JavaScript and cannot
 * implement a TypeScript type. This is the drift guard:
 * `test/automation-module-loader.test.js` asserts the built object's keys are
 * exactly this list.
 */
export const CAPABILITY_NAMES = ['google', 'sink', 'notify', 'state', 'file', 'agent', 'llm', 'table', 'publish', 'http', 'ask', 'account'] as const;

/**
 * A table name is a FILENAME (`data/<name>.csv`), so it is whitelisted. A mirror of
 * `TABLE_NAME_RE` in `scripts/core/automation-paths.js`, which this subtree may not
 * import; `test/automation-table.test.js` compares the two.
 */
export const TABLE_NAME_RE = /^[a-z0-9][a-z0-9-]*$/;

/**
 * Capabilities whose actions are declared `<capability>:<action>`, because the
 * capability offers many and they differ in what they cost the world.
 *
 * `agent:<harness>` names the HARNESS, not the tier. The tier is a per-node fact
 * -- two agent steps in one automation may legitimately differ -- so it lives on
 * the node, where the graph carries it exactly and cannot drift. What `uses`
 * decides is the coarser and more dangerous question: may this automation start
 * an agent session at all, and on what.
 *
 * `file:read` and `file:write` are two permissions for the same reason: reading
 * the owner's notes and rewriting one of his documents are not the same act, and
 * an approver must be able to grant the first without the second.
 *
 * `llm:<backend>` names the BACKEND for the same reason `agent` does, and the
 * bound is honest rather than decorative: a call to a model running on this
 * machine and a call to a cloud provider do not cost the world the same thing,
 * because one of them ships the owner's email subjects and task logs off the
 * box. It bounds the backend and NOTHING else -- not the model, which is a
 * per-call detail, and not the spend, which `updateDailyCost` and the daily
 * budget gate already own. A second cost cap here would be a second cursor.
 *
 * `table:<name>` names ONE TABLE, so an approver reads which of the owner's data
 * files the automation may open, and read and write share the entry. The name is
 * checked at define time (`TABLE_NAME_RE`), not left to fail at the call.
 *
 * `http:<host>` and `http-write:<host>` name ONE HOST each, as two entries because a GET
 * and a POST to the same host do not cost the world the same thing. Both are served by
 * the one `http` capability object. The host is checked at define time (`HTTP_HOST_RE`).
 */
export const NAMESPACED_CAPABILITIES = ['google', 'agent', 'file', 'llm', 'table', 'http', 'http-write'] as const;

/**
 * Namespaced capabilities whose action set is CLOSED, and what it is.
 *
 * `google:<command>` cannot be validated here -- the command list belongs to a
 * skill this subtree may not read -- but `file`'s is two words long and known at
 * compile time. Leaving it open would let `uses: ['file:delete']` define cleanly
 * and then appear on an approved plan as a capability the runtime does not have:
 * a control that exists and is wrong, which reads as safety. So it is refused at
 * DEFINE time, exactly as a misspelt `googl:` is.
 */
export const CLOSED_ACTIONS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  file: ['read', 'write'],
});

/**
 * Capabilities declared by BARE NAME, because reaching them at all is the whole
 * decision. `notify` sends to the owner; `ask` sends to the owner with buttons and
 * waits for his tap; `state` remembers across runs; `publish` puts a page on the
 * local hub, where every device on the LAN and tailnet can read it. None has a
 * sub-action an approver would want listed separately.
 */
export const BARE_CAPABILITIES = ['notify', 'state', 'publish', 'ask'] as const;

/** `notify`, `state`, `publish`, `ask`, `google:<command>`, `agent:<harness>`, `file:read|write`, `llm:<backend>`, `table:<name>`, `http:<host>`, `http-write:<host>`. */
export function malformedAction(action: string): string | null {
  if ((BARE_CAPABILITIES as readonly string[]).includes(action)) return null;
  const colon = action.indexOf(':');
  if (colon < 0) {
    return `"${action}" names no capability. Expected one of ${BARE_CAPABILITIES.join(', ')}, ` +
      `or "<capability>:<action>" for ${NAMESPACED_CAPABILITIES.join(', ')}`;
  }
  const capability = action.slice(0, colon);
  if (!(NAMESPACED_CAPABILITIES as readonly string[]).includes(capability)) {
    return `"${action}" names capability "${capability}", which does not take a namespaced action`;
  }
  if (action.length === colon + 1) return `"${action}" names no action after the colon`;
  if (capability === 'table' && !TABLE_NAME_RE.test(action.slice(colon + 1))) {
    return `"${action}" names no usable table: a table name is lower case letters, digits and "-", starting with a letter or digit`;
  }
  if ((capability === 'http' || capability === 'http-write') && !HTTP_HOST_RE.test(action.slice(colon + 1))) {
    return `"${action}" names no usable host: write the lower case host name with an optional :port (api.github.com, localhost:8080), without a scheme or a path`;
  }
  const closed = CLOSED_ACTIONS[capability];
  if (closed !== undefined && !closed.includes(action.slice(colon + 1))) {
    return `"${action}" names no action "${capability}" has. It offers ` +
      `${closed.map((a) => `${capability}:${a}`).join(', ')}`;
  }
  return null;
}

export interface AutomationModule {
  readonly id: string;
  readonly label: string;
  /**
   * Every OUTWARD ACTION this automation may perform, declared up front.
   *
   * One list, one rule: declare everything that reaches outside the app. That is
   * what lets the plan's "WILL NOT" block be a single sentence rather than a
   * paragraph per capability.
   *
   *     uses: ['google:auth-status', 'google:calendar-list', 'notify', 'state']
   *
   * NAMESPACED RATHER THAN A FIELD PER CAPABILITY. A second field would need a
   * third for the next capability, and the plan renderer would grow a branch for
   * each. The prefix says which capability enforces the entry, and each
   * capability's wrapper checks only its own.
   *
   * THE POINT IS THAT IT IS ENFORCED, NOT DESCRIPTIVE. The host's capability
   * wrappers refuse any action not on this list, live and in preview alike, so
   * the declaration cannot drift from the behaviour: an automation that grows a
   * new call and does not declare it FAILS on that call rather than quietly
   * doing something its plan never mentioned.
   *
   * That enforcement is what makes a plan derived from this list trustworthy
   * without parsing the source. `docs/plans/2026-09-03-automation-authoring-walkthrough.md`
   * section 2.3 gets the same guarantee by AST-extracting every call site; this
   * reaches it from the other side, and needs no parser in a repo that has none.
   *
   * FAIL-CLOSED: omitted means the EMPTY list, which refuses every action. An
   * automation that calls Google must say so. The failure mode of forgetting is
   * a loud refusal naming the action, never a silent extra one.
   */
  readonly uses?: readonly string[];
  /** Called once per run. Must be pure apart from closing over `caps`. */
  build(caps: AutomationCapabilities): Workflow;
}

/**
 * Declare an automation. Checks the shape at MODULE LOAD, so a malformed file is
 * refused when the loader imports it rather than when the first node runs.
 *
 * The runtime checks are not redundant with the types: this is a trust boundary.
 * The file is hand-authored in the DATA root and reaches the host through a
 * dynamic `import()`, where nothing has typechecked it.
 */
export function defineAutomation(module: AutomationModule): AutomationModule {
  if (typeof module?.id !== 'string' || module.id.length === 0) {
    throw new Error('defineAutomation requires a non-empty string "id"');
  }
  if (typeof module.label !== 'string' || module.label.length === 0) {
    throw new Error(`automation "${module.id}" requires a non-empty string "label"`);
  }
  if (typeof module.build !== 'function') {
    throw new Error(
      `automation "${module.id}" has no build(caps) function; capabilities arrive per run ` +
        'as its argument, never as module-level state',
    );
  }
  if (module.uses !== undefined) {
    if (!Array.isArray(module.uses) || module.uses.some((u) => typeof u !== 'string' || u.length === 0)) {
      throw new Error(
        `automation "${module.id}" has a malformed "uses": expected an array of action names, ` +
          'e.g. ["google:calendar-list", "notify", "state"]',
      );
    }
    // A TYPO IS REFUSED HERE, not at the call site. `googl:auth-status` would
    // otherwise define cleanly, declare nothing the google wrapper recognises, and
    // fail only when the automation ran -- and the plan the owner approved would
    // have listed an action no capability enforces.
    for (const action of module.uses) {
      const problem = malformedAction(action);
      if (problem !== null) {
        throw new Error(`automation "${module.id}" has a malformed "uses": ${problem}`);
      }
    }
  }
  return module;
}

/**
 * The actions an automation declared, as a set. Absent means NONE -- see `uses`.
 *
 * One reader for the rule, used by the host's capability wrappers and by the plan
 * renderer alike, so what the plan promises and what the runtime permits cannot
 * be two different answers.
 */
export function declaredActions(module: AutomationModule): ReadonlySet<string> {
  return new Set(module.uses ?? []);
}

/** Where a step's agent settings live in its `config`, for the plan to read. */
export const AGENT_CONFIG_KEY = 'agent';

/** The attachment id an agent step's model gets. Derived, never authored. */
export const agentModelId = (id: NodeId): NodeId => `${id}.model`;

export interface AgentStepOptions extends Options {
  /** REQUIRED. `pi`, `claude-code`, ... -- validated by the host, not here. */
  readonly harness: string;
  /** REQUIRED. There is no default: the safe one and the useful one differ. */
  readonly access: AgentAccess;
  readonly model?: string;
  /** Absent means the task's own dated `_output/` run directory. */
  readonly cwd?: string;
  readonly timeoutMinutes?: number;
}

/**
 * Bind the `agent` capability once per run, and get an authoring helper.
 *
 *     build({ agent }) {
 *       const ai = makeAgent(agent);
 *       return workflow(ID, 'X', [
 *         trigger('wake'),
 *         ...ai('review', { after: ['wake'], harness: 'claude-code', access: 'read-only' },
 *              async (ctx) => `Review: ${requireInput(ctx, 'wake')}`),
 *       ]);
 *     }
 *
 * IT RETURNS TWO DECLS, hence the spread: the step, and a `model` ATTACHMENT
 * carrying the harness and model. The attachment is not ceremony -- it is how the
 * GRAPH carries which model a node runs on, joined by a `model` edge, which is
 * exactly what that role was imported for and what a canvas or a round trip
 * would read. The step's own `config` carries only what the attachment does not
 * (tier, cwd, timeout), so no fact is stored twice.
 *
 * The body closes over the resolved settings, so it never has to read the graph
 * back -- the two-tier shape the whole design rests on: wiring is declared data,
 * bodies are opaque code, and each has the values it needs in scope.
 */
export function makeAgent(run: AgentRunner) {
  return (
    id: NodeId,
    options: AgentStepOptions,
    prompt: (ctx: Record<string, unknown>) => string | Promise<string>,
  ): Decl[] => {
    const { harness, access, model, cwd, timeoutMinutes, using, ...rest } = options;

    if (typeof harness !== 'string' || harness.length === 0) {
      throw new Error(
        `agent step "${id}" declares no harness. Name one (e.g. "pi", "claude-code") -- ` +
        'there is no default, because which agent runs your work is not a detail.',
      );
    }
    // NO DEFAULT, DELIBERATELY. Defaulting to `full` is unsafe and defaulting to
    // `read-only` silently produces an agent that cannot do the job it was added
    // for. The root rail's rule for a new field a predicate keys on is to decide
    // what ABSENCE means; here absence means the author has not decided yet.
    if (!(AGENT_ACCESS_TIERS as readonly string[]).includes(access)) {
      throw new Error(
        `agent step "${id}" declares access "${access}". It must be one of ` +
        `${AGENT_ACCESS_TIERS.join(', ')} -- an agent step must state how much it may do.`,
      );
    }
    // V1: THE TIER OWNS THE TOOL SET. Accepting tool attachments here would let an
    // author widen a "read-only" node one tool at a time while the plan still
    // printed the tier's name, which is the tier being wrong rather than absent.
    if (using?.tool !== undefined) {
      throw new Error(
        `agent step "${id}" declares tool attachments, which the access tier owns today. ` +
        'Use access: "full" if the node needs to write, or say so and a narrower tier can be added.',
      );
    }
    if (typeof prompt !== 'function') {
      throw new Error(`agent step "${id}" needs a prompt function; it receives Ctx and returns a string`);
    }

    const modelId = agentModelId(id);
    const spec: AgentSpec = {
      harness,
      access,
      cwd: cwd ?? null,
      model: model ?? null,
      ...(timeoutMinutes !== undefined ? { timeoutMs: timeoutMinutes * 60_000 } : {}),
    };

    return [
      attachment(modelId, 'model', { harness, model: model ?? null }),
      step(id, {
        ...rest,
        using: { ...using, model: [modelId] },
        config: {
          ...rest.config,
          [AGENT_CONFIG_KEY]: {
            access,
            cwd: cwd ?? null,
            ...(timeoutMinutes !== undefined ? { timeoutMinutes } : {}),
          },
        },
      }, async (ctx) => run(spec, await prompt(ctx), ctxOf(ctx).signal)),
    ];
  };
}

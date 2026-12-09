/**
 * The capabilities an automation's `build(caps)` receives, built PER RUN.
 *
 * Per run, not per process: `graph/define.ts` records why. Two concurrent
 * automations sharing a module-level client overwrite each other's, and an
 * unwired capability throws inside a step body, rides the `error` edge, and
 * reports a degraded but SUCCESSFUL run.
 *
 * This is an unavoidable mirror of `AutomationCapabilities` in
 * `scripts/automation/src/graph/define.ts` -- JavaScript cannot implement a
 * TypeScript interface. `CAPABILITY_NAMES` in that file is the drift guard, and
 * `test/automation-module-loader.test.js` compares this object's keys against it.
 */

import { spawn } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

import { createAgentRunner } from './automation-agent.js';
import { createAsk } from './automation-ask.js';
import { createFileStore } from './automation-file.js';
import { createHttp, httpAction } from './automation-http.js';
import { DEFAULT_LLM_BACKEND, createLlmRunner } from './automation-llm.js';
import { createNotify } from './automation-notify.js';
import { createPublisher } from './automation-publish.js';
import { STATE_FILE, createState } from './automation-state.js';
import { createTableStore } from './automation-table.js';
import { withLocalAuth } from '../core/local-token.js';

/** Directory name under the task's output dir where at-most-once writes land. */
export const WRITES_DIR = 'automation-writes';

/**
 * Where `notify` records the keys it has spent. A SIBLING of `WRITES_DIR`, not a
 * shared directory: a step that both writes and notifies would otherwise hash the
 * same `Ctx.key` twice and silently suppress one of the two. At-most-once is
 * per capability, which is what an author means by it.
 */
export const NOTIFIES_DIR = 'automation-notifies';

/**
 * The `google-all` skill CLI, spawned exactly as `trigger-daemon.js:110-118`
 * spawns it: `uv --directory <skill> run python -X utf8 google_cli.py <cmd> ...`.
 *
 * Anchored on CODE_ROOT, not the data root. `.pi/skills` is code -- that is what
 * `workspace-context.js#skillsDirs` says by resolving it against `codeRoot` --
 * and the trigger daemon's use of its own `projectRoot` there is only correct
 * because the dashboard passes the data root for both.
 *
 * READ-ONLY IS THE STANDING SCOPE FOR GOOGLE (`AUTOMATION/AGENTS.md`). Nothing
 * here enforces it -- the DECLARATION does, one automation at a time, and
 * `automation-plan.js` renders any declared write in capitals for that reason.
 * Every shipped template declares reads only; adding a write command to one is a
 * decision to be taken deliberately, not by omission. (`notify` is the one
 * capability that acts on the outside world, and it is not Google.)
 *
 * Fail fast: a non-zero exit is an error even with partial stdout, so a crashed
 * call can never look like a successful empty one.
 */
export function createGoogleCli({ codeRoot, spawnFn = spawn }) {
  const skillDir = path.join(codeRoot, '.pi', 'skills', 'google-all');
  return (command, args) => new Promise((resolve, reject) => {
    const argv = ['--directory', skillDir, 'run', 'python', '-X', 'utf8', 'google_cli.py', command, ...args];
    const child = spawnFn('uv', argv, { cwd: skillDir, windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(`google-all ${command} exited ${code}: ${(stderr || stdout).slice(0, 300)}`));
        return;
      }
      try {
        resolve(JSON.parse(stdout));
      } catch {
        reject(new Error(`google-all ${command} returned non-JSON: ${stdout.slice(0, 200)}`));
      }
    });
  });
}

/**
 * A sink that HONOURS THE IDEMPOTENCY KEY, durably.
 *
 * `Ctx.key(stepId)` is `${automationId}|${event.id}|${stepId}` -- derived from the
 * trigger identity, never from the run. One file per key, created with the `wx`
 * flag so the exclusive create IS the check: two processes racing the same key
 * cannot both win, which an `existsSync` test followed by a write would allow.
 *
 * The key is hashed into the filename because it contains `|`, which Windows
 * forbids in a path, and because a hashed name is bounded. The key itself is
 * stored INSIDE the file, so a human can still see what was written for what.
 *
 * WRITES LAND IN THE TASK'S STABLE FLAT OUTPUT DIR, not this run's dated
 * subdirectory. At-most-once must hold across days: an email whose id fires again
 * next week is the same event, and a per-day directory would forget that.
 */
export function createSink({ writesDir, now = () => new Date().toISOString() }) {
  return async (key, summary) => {
    assertKey(key, 'a sink write');
    claimKey({ dir: writesDir, key, record: { summary }, now });
  };
}

/**
 * The name a key takes on disk.
 *
 * Hashed because the key contains `|`, which Windows forbids in a path, and
 * because a hashed name is bounded. The key itself is stored INSIDE the file.
 */
export function keyFile(dir, key) {
  return path.join(dir, `${crypto.createHash('sha256').update(key, 'utf8').digest('hex').slice(0, 32)}.json`);
}

/**
 * Take a key, exclusively. Returns true if THIS caller took it.
 *
 * The `wx` flag IS the check: two processes racing the same key cannot both win,
 * which an `existsSync` test followed by a write would allow. One definition of
 * that rule, shared by the sink (which takes the key and ignores the answer,
 * because writing the record IS its action) and by `notify` (which must know,
 * because its action happens outside this machine).
 *
 * @returns {boolean} true when the key was free and is now taken
 */
export function claimKey({ dir, key, record = {}, now = () => new Date().toISOString() }) {
  fs.mkdirSync(dir, { recursive: true });
  try {
    fs.writeFileSync(
      keyFile(dir, key),
      `${JSON.stringify({ key, ...record, at: now() }, null, 2)}\n`,
      { flag: 'wx' },
    );
    return true;
  } catch (err) {
    // ALREADY TAKEN is not an error: that is what at-most-once means. Anything
    // else is a real failure and must surface.
    if (err.code === 'EEXIST') return false;
    throw err;
  }
}

/** Give a claimed key back, so a later run may spend it. */
export function releaseKey(dir, key) {
  try {
    fs.unlinkSync(keyFile(dir, key));
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
}

/**
 * Every keyed capability refuses the same thing in the same words.
 *
 * Exported because PREVIEW has its own sink and its own notify -- they capture
 * instead of acting -- and a preview that accepted a key the live run rejects
 * would show the operator a run that cannot happen.
 *
 * @param {unknown} key
 * @param {string} what - names the action, so the message says which one
 */
export function assertKey(key, what) {
  if (typeof key !== 'string' || key.length === 0) {
    throw new Error(`${what} needs an idempotency key; pass Ctx.key(stepId)`);
  }
}

/**
 * Refuse any action the automation did not DECLARE in its `uses`.
 *
 * This is what turns `uses` from a comment into a contract. Without it the
 * declaration is a description, and a description drifts: an automation grows a
 * new call, nobody updates the list, and the plan the owner approved quietly
 * stops describing what runs. With it, the drift is a loud refusal naming the
 * action.
 *
 * ONE ENFORCER FOR EVERY CAPABILITY. `actionFor` turns a call's arguments into
 * the declared name -- `google:calendar-list` for the CLI, the bare `notify` or
 * `state` for the others -- so a new capability adds a wrapper, never a second
 * copy of this rule.
 *
 * FAIL-CLOSED, like the preview allowlist and for the same reason: an automation
 * that declares nothing may do nothing.
 *
 * @param {Function} impl - the underlying capability
 * @param {ReadonlySet<string>} declared
 * @param {string} automationId
 * @param {(...args: any[]) => string} actionFor
 */
export function enforceDeclaredActions(impl, declared, automationId, actionFor) {
  return async (...args) => {
    const action = actionFor(...args);
    if (!declared.has(action)) {
      throw new Error(
        `automation "${automationId}" performed "${action}", which it does not declare. ` +
        `Add it to \`uses\` in defineAutomation({...}) -- declared: ` +
        `${declared.size === 0 ? '(none)' : [...declared].sort().join(', ')}.`,
      );
    }
    return impl(...args);
  };
}

/** The declared name of a `google-all` call. */
export const googleAction = (command) => `google:${command}`;

/**
 * The declared name of an agent session: the HARNESS, not the tier.
 *
 * `uses` answers "may this automation start a claude-code session at all"; the
 * node answers "at which tier", because two agent steps in one automation may
 * legitimately differ and the graph carries a per-node fact exactly.
 */
export const agentAction = (spec) => `agent:${spec?.harness}`;

/**
 * The declared name of a file operation.
 *
 * A CONSTANT PER METHOD rather than a function of the arguments, because the
 * action is decided by WHICH METHOD was called and never by the path. `list`
 * answers to `file:read`: looking is reading, and a separate permission for it
 * would be a third entry an approver has to reason about for no extra safety.
 *
 * The PATH is deliberately not part of the declared name. It is a runtime value,
 * so a per-path declaration could not be checked before the run -- which is
 * exactly why `automation-plan.js` bounds the ROOT and says so plainly instead of
 * implying it knows the filenames.
 */
/**
 * The declared name of a table call: `table:<name>`, ONE ENTRY PER TABLE, shared by
 * read and write. Every method takes the table name first, so one namer serves them
 * all; a name that is not a string names no declared action and is refused by the
 * wrapper before the store ever sees it.
 */
export const tableAction = (table) => `table:${table}`;

export const fileReadAction = () => 'file:read';
export const fileWriteAction = () => 'file:write';

/**
 * The declared name of a model turn: the BACKEND, not the model.
 *
 * A CONSTANT PER RUN rather than a function of the call's arguments, because
 * `ask(prompt, opts)` and `choose(prompt, choices, opts)` carry no backend --
 * which backend answers is host configuration, exactly as `agent:<harness>` is
 * the coarse question and the tier is the per-node one.
 *
 * It bounds the backend and NOTHING else, and that is the honest bound: a call
 * to a model on this machine and a call to a cloud provider do not cost the
 * world the same thing, because one of them ships the owner's email subjects and
 * task logs off the box. Not the MODEL, which is a per-call detail; not the
 * SPEND, which `updateDailyCost` and the daily budget gate already own -- a
 * second cap here would be a second cursor.
 *
 * Exported because `automation-preview.js` needs the same name: a preview that
 * accepted an action the live run refuses would show the operator a run that
 * cannot happen.
 */
export const llmAction = (backend) => `llm:${backend}`;

/**
 * Every capability one run's `build(caps)` receives.
 *
 * `stableDir` rather than three paths: `automation-writes/`,
 * `automation-notifies/` and `automation-state.json` are siblings in the task's
 * STABLE flat output dir, and deriving them here keeps that layout in one place
 * instead of at every call site.
 *
 * @param {object} args
 * @param {string} args.codeRoot
 * @param {string} args.dataRoot - the bound on the `file` capability
 * @param {string} args.configDir - the DATA root's CONFIG/, for the notify channel
 * @param {string} args.stableDir - the task's stable flat output dir
 * @param {string} [args.runDir] - THIS run's dated dir; an agent step's default cwd
 * @param {string} [args.memoryDir] - the daily cost ledger, for agent spend
 * @param {string|null} args.account - the task's `Automation Account:` field
 * @param {ReadonlySet<string>} args.declared - the automation's `uses`
 * @param {string} args.automationId
 * @param {Function} [args.spawnFn]
 * @param {Function} [args.sendImpl] - test seam for the notify channel
 * @param {Function} [args.makeBackend] - test seam for agent sessions
 * @param {string} [args.llmBackend] - which backend answers an `llm` call
 * @param {Function} [args.makeLlmBackend] - test seam for llm turns
 * @param {string} [args.localSitesCli] - the `local-sites` skill's cli.mjs; default is the canonical skills folder
 * @param {string} [args.homedir] - test seam for where that default is
 * @param {Function} [args.publishSpawnFn] - test seam for the local-sites CLI. SEPARATE from `spawnFn` on
 *   purpose: a test that fakes the google CLI must not, by that alone, let a publish reach the real hub.
 * @param {typeof fetch} [args.fetchImpl] - test seam for the `http` and `ask` capabilities; the default is the global fetch
 * @param {string} [args.dashboardBaseUrl] - where `ask` reaches the dashboard (default loopback on PORT or 3001)
 * @param {Function} [args.log]
 */
export function createAutomationCapabilities({
  codeRoot, dataRoot, configDir, stableDir, runDir, memoryDir, account, declared, automationId,
  spawnFn = spawn, sendImpl, makeBackend, llmBackend = DEFAULT_LLM_BACKEND, makeLlmBackend, log,
  localSitesCli, homedir, publishSpawnFn = spawn, fetchImpl,
  dashboardBaseUrl = `http://127.0.0.1:${process.env.PORT || 3001}`,
}) {
  const state = createState({ stateFile: path.join(stableDir, STATE_FILE) });
  // FAIL FAST AND BY NAME. Without a data root the file capability would resolve
  // every path against `undefined`, and `path.resolve(undefined, x)` throws a
  // TypeError from deep inside a step body -- which the graph routes down an error
  // edge and reports as a degraded but successful run. The same defect
  // `automation-task.js#bankCost` records from the day it was written.
  if (typeof dataRoot !== 'string' || dataRoot.length === 0) {
    throw new Error(
      'createAutomationCapabilities needs a dataRoot: it is the bound on the `file` capability, ' +
      'and a capability with no bound is not a capability.',
    );
  }
  const files = createFileStore({ dataRoot });
  const llm = createLlmRunner({
    backend: llmBackend,
    // The DATA root, because that is where the model cascade reads from:
    // `resolveDefaultModel`'s Tier 2 is `<root>/CONFIG/advanced-settings.json`,
    // and the repo's copy of that file has genuinely disagreed with the live one.
    dataRoot,
    memoryDir,
    ...(makeLlmBackend ? { makeBackend: makeLlmBackend } : {}),
    log,
  });
  const declare = (impl, actionFor) => enforceDeclaredActions(impl, declared, automationId, actionFor);
  const tables = createTableStore({ dataRoot, automation: automationId });
  const publish = createPublisher({ dataRoot, automation: automationId, localSitesCli, spawnFn: publishSpawnFn, homedir });
  const http = createHttp({ fetchImpl });

  return {
    google: declare(createGoogleCli({ codeRoot, spawnFn }), googleAction),
    // The sink is NOT declared and needs no permission: it writes the run's own
    // at-most-once record into the task's output directory. `uses` is about
    // reaching OUTSIDE the app, which is where an undeclared action can surprise
    // somebody.
    sink: createSink({ writesDir: path.join(stableDir, WRITES_DIR) }),
    // DECLARED, because it messages a person. The plan's "sends" block is built
    // from the same entry, so an automation that can reach the owner says so
    // where the owner can read it before arming.
    notify: declare(
      createNotify({ configDir, notifiesDir: path.join(stableDir, NOTIFIES_DIR), sendImpl }),
      () => 'notify',
    ),
    // DECLARED, though it reaches nothing outside the app: an automation that
    // REMEMBERS behaves differently on its second run than its first, and an
    // approver reading a plan should be told that before arming it. Both methods
    // answer to the one `state` entry -- a read and a write of the automation's
    // own cursor are not two permissions.
    state: {
      read: declare(state.read, () => 'state'),
      write: declare(state.write, () => 'state'),
    },
    // DECLARED PER ACTION, because reading the owner's notes and rewriting one of
    // his documents are not the same permission. `list` answers to `file:read`:
    // looking is reading. The PATH is never part of the declared name -- it is a
    // runtime value, which is why the plan bounds the root and says out loud that
    // it cannot bound the filename.
    file: {
      read: declare(files.read, fileReadAction),
      write: declare(files.write, fileWriteAction),
      list: declare(files.list, fileReadAction),
    },
    // DECLARED BY HARNESS. This is the one capability `uses` cannot bound once it
    // starts -- an agent does whatever its harness permits inside its cwd -- so
    // the declaration answers the coarser question, "may this automation start a
    // claude-code session at all", and the plan carries the tier and the cwd.
    agent: declare(
      createAgentRunner({ runDir: runDir ?? stableDir, dataRoot, memoryDir, makeBackend, log }),
      agentAction,
    ),
    // DECLARED BY BACKEND, and it is the one action here that can send the
    // owner's own words to a third party. `notify` reaches a person he chose;
    // this reaches whoever runs the model, and a prompt built from his email
    // subjects or his task log goes with it. Both methods answer to the SAME
    // entry -- asking a question and asking a multiple-choice question are not
    // two permissions -- and the backend is a per-run constant, so the namer
    // ignores the call's arguments.
    llm: {
      ask: declare(llm.ask, () => llmAction(llm.backend)),
      choose: declare(llm.choose, () => llmAction(llm.backend)),
    },
    // DECLARED PER TABLE (`table:clients`), read and write sharing the entry: the
    // plan then says which of the owner's data files this automation may open.
    table: {
      read: declare(tables.read, tableAction),
      lookup: declare(tables.lookup, tableAction),
      append: declare(tables.append, tableAction),
      upsert: declare(tables.upsert, tableAction),
    },
    // DECLARED BY BARE NAME: it puts a page on a hub with no authentication, where
    // every device on the LAN and tailnet can read it. The plan says so.
    publish: declare(publish, () => 'publish'),
    // DECLARED PER HOST AND PER METHOD CLASS: `http:<host>` covers GET and HEAD,
    // `http-write:<host>` covers POST, PUT, PATCH and DELETE, and `httpAction` picks
    // which one a call needs from its method. The host, not the path, is what an
    // approver can read before arming, which is why a redirect to another host throws.
    http: { request: declare(http.request, httpAction) },
    // DECLARED BY BARE NAME: it messages the owner, like `notify`, and then the run
    // WAITS for his tap. Through the dashboard, the only process that receives taps.
    ask: declare(
      createAsk({ dashboardBaseUrl, fetchImpl: withLocalAuth(fetchImpl ?? globalThis.fetch, { dataRoot }), automationId }),
      () => 'ask',
    ),
    account: account ?? null,
  };
}

/**
 * automation-service.js -- reads the automations in a data root, in BOTH forms,
 * and hands the client a `Graph`.
 *
 * ---------------------------------------------------------------------------
 * WHY THIS EXISTS
 * ---------------------------------------------------------------------------
 *
 * The automation engine runs real work -- Google, Telegram, a cross-run cursor,
 * files, and full agent sessions on pi or claude-code -- and until now it was
 * authored in a text editor and reached by three CLIs. Nothing at `/workflows`
 * listed one, and `D:\ExSecAI-Data\AUTOMATIONS` was empty: zero authored on the
 * live root. That is this codebase's most-repeated defect at its largest scale --
 * a fully-built capability behind a missing control.
 *
 * ---------------------------------------------------------------------------
 * READING A GRAPH IS NOT RUNNING ONE, AND THE DIFFERENCE IS ENFORCED
 * ---------------------------------------------------------------------------
 *
 * A SPLIT automation's graph is a file, so reading it is a `JSON.parse`. A
 * MODULE automation's graph only exists once `build(caps)` has been called -- so
 * to render one, this must call it. It does so with `planningCapabilities`,
 * whose every capability THROWS: a module that tries to act while its shape is
 * being read fails loudly instead of sending the owner a Telegram message
 * because somebody opened a page.
 *
 * That is the same machinery `scripts/plan-automation.js` uses and it is the
 * reason no second "read without acting" rule is written here.
 *
 * ---------------------------------------------------------------------------
 * BODIES ARE NOT LOADED
 * ---------------------------------------------------------------------------
 *
 * `list` and `graph` read WIRING. For the split form that means `graph.json`
 * alone -- `bodies.ts` is never imported, so opening the page cannot execute a
 * line of the author's code, and a body with a syntax error still renders on the
 * canvas where it can be seen and fixed. The loader is what imports bodies, and
 * only a RUN (or a module automation, which has no other shape) calls it.
 *
 * ---------------------------------------------------------------------------
 * THE ENGINE IS IMPORTED ON DEMAND
 * ---------------------------------------------------------------------------
 *
 * Same rule and same reason as `workflow-service.js#loadGraphRunner`: the
 * automation subtree is TypeScript, and a static import here would put it in the
 * SERVER'S BOOT PATH, so every test suite that spawns
 * `node scripts/dashboard/server/index.js` without `--import tsx/esm` would die
 * at boot with a raw `ERR_UNKNOWN_FILE_EXTENSION ".ts"`. Deferred, a server
 * without the loader boots and serves everything else, and only this feature
 * reports the problem -- in one sentence naming the flag.
 *
 * The PATHS are exempt and are imported normally, because they moved into
 * `core/automation-paths.js` precisely so they could be: deciding where a name
 * points is path arithmetic and must not need a loader.
 */

import { spawn, spawnSync } from 'child_process';
import { EventEmitter } from 'events';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { atomicWrite } from '../../../core/file-ops.js';
import { parseTaskField } from '../../../core/parse-task.js';
import {
  AUTOMATION_EXT,
  AUTOMATION_LAYOUT_FILE,
  ENGINE_SHIM,
  assertAutomationName,
  resolveAutomationForms,
  resolveAutomationIndexFile,
  resolveAutomationPreviewsDir,
  resolveAutomationRunsDir,
  resolveAutomationsDir,
} from '../../../core/automation-paths.js';
import { createWorkspaceContext } from './workspace-context.js';
import {
  PinError, assertPinsApply, readPins, removePin, setPin,
} from '../../../supervisor/automation-pins.js';
import { outlineBodies } from './automation-bodies.js';
import { AutomationError } from './automation-error.js';
import { settleStoppedPreview } from './automation-preview-settle.js';
import { MAX_RESOLVE_TEXT, resolveInRun } from './automation-resolve.js';
import { referencesOf } from './automation-references.js';
import { automationTasks, ownTask, readArming, writeArming } from './automation-arming.js';
import {
  listAutomationFiles, listRunFiles, readAutomationFile, resolveRunFile, writeAutomationFile,
} from './automation-files.js';

/** A run id names a directory, so it gets the same allow-list an automation name does. */
const RUN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * A NEW node id's allow-list. The run record keys nested nodes with `/` and
 * refuses it in an id, but only when a run STARTS; a canvas save must not be
 * able to create one. Existing ids are not re-judged.
 */
const NODE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** Previews started from the dashboard, by `<dataRoot>|<name>`. In memory only. */
const PREVIEW_JOBS = new Map();
/** The running child of each job in PREVIEW_JOBS (same key), so Stop can reach it. */
const PREVIEW_CHILDREN = new Map();
/**
 * Fires `preview-job` when a job ends or is stopped. That writes no file, so the
 * run stream (`automation-run-stream.js`) listens here to stop showing `running`.
 */
const PREVIEW_JOB_EVENTS = new EventEmitter();
/** A preview with real model calls measured ~3.5 minutes; fifteen is a hang. */
const PREVIEW_TIMEOUT_MS = 15 * 60_000;
/** How much of a preview's console the job keeps, for a failed run's reason. */
const PREVIEW_LOG_TAIL = 8000;

// Re-exported: the routes and the tests import it from here.
export { AutomationError };

/**
 * The TypeScript half of the engine, and the loader that needs it.
 *
 * @returns {Promise<{parseGraphFile: Function, serialiseGraphFile: Function, findUnreachable: Function, loadAutomation: Function, ensureAutomationScaffold: Function, planHash: Function, effectiveUses: Function, planningCapabilities: Function, planningNodeEnv: Function}>}
 */
async function loadEngine() {
  try {
    const [graphFile, schema, loader, plan, nodeEnv, planHashModule, llm] = await Promise.all([
      import('../../../automation/src/graph/graph-file.ts'),
      import('../../../automation/src/graph/schema.ts'),
      import('../../../supervisor/automation-module.js'),
      import('../../../supervisor/automation-plan.js'),
      import('../../../supervisor/automation-node-env.js'),
      import('../../../supervisor/automation-plan-hash.js'),
      import('../../../supervisor/automation-llm.js'),
    ]);
    return {
      parseGraphFile: graphFile.parseGraphFile,
      serialiseGraphFile: graphFile.serialiseGraphFile,
      findUnreachable: schema.findUnreachable,
      loadAutomation: loader.loadAutomation,
      ensureAutomationScaffold: loader.ensureAutomationScaffold,
      planHash: planHashModule.planHash,
      // The list the loader enforces and the plan hash covers: declared `uses` plus what the
      // typed nodes derive. Bound to the backend `planHash` defaults to, so all three agree.
      effectiveUses: (parsed) => loader.effectiveUses(parsed, llm.DEFAULT_LLM_BACKEND),
      planningCapabilities: plan.planningCapabilities,
      planningNodeEnv: () => nodeEnv.createNodeEnv({ runDir: nodeEnv.PLANNING_RUN_DIR }).nodeEnv,
    };
  } catch (err) {
    throw new AutomationError(
      'Reading or writing an automation needs the automation engine (TypeScript). Start the server with ' +
      '`node --import tsx/esm scripts/dashboard/server/index.js`, as run_dashboard.bat does. ' +
      `Underlying error: ${err.message}`, 503);
  }
}

/** Files the scaffold generates, which are not automations. */
const GENERATED = new Set([`${ENGINE_SHIM}${AUTOMATION_EXT}`, 'package.json', 'automation-graph.schema.json']);

export class AutomationService {
  /**
   * @param {string} dataRoot where AUTOMATIONS/ lives
   * @param {string} codeRoot the repo, for the generated engine shim
   * @param {{onTaskWritten?: (taskName: string) => void}} [options] `onTaskWritten` is
   *   called after an arming task is created or edited, so the host can tell the
   *   scheduler (`scheduler.reloadTask`); the trigger daemon already watches TASKS/.
   */
  constructor(dataRoot, codeRoot, { onTaskWritten, draftScript } = {}) {
    this.dataRoot = dataRoot;
    this.codeRoot = codeRoot;
    // TEST SEAM, not a setting: the drafter runs as a child process, so a fake
    // model can only reach it by a different script. Production passes nothing.
    this.draftScript = draftScript ?? path.join(codeRoot, 'scripts', 'draft-automation.js');
    this.onTaskWritten = onTaskWritten ?? (() => {});
  }

  /** The AUTOMATIONS directory. Created on demand so the watcher has a path. */
  dir() {
    const dir = resolveAutomationsDir(this.dataRoot);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  /**
   * Every automation in the data root, in either form.
   *
   * CHEAP BY CONSTRUCTION: no module is imported and no graph is built. A list
   * that had to run nine `build(caps)` calls to render a page would put an
   * author's code on the path to a page load, which is exactly what the
   * bodies-are-not-loaded rule above refuses.
   */
  async list() {
    const dir = this.dir();
    const names = new Set();
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (GENERATED.has(entry.name)) continue;
      if (entry.isDirectory()) names.add(entry.name);
      else if (entry.name.endsWith(AUTOMATION_EXT)) names.add(entry.name.slice(0, -AUTOMATION_EXT.length));
    }

    // AN EMPTY DIRECTORY MUST NOT NEED THE LOADER. A fresh data root has no
    // automations, and answering that with a 503 about a TypeScript flag would
    // make an honest empty state look like a broken server.
    if (names.size === 0) return [];

    const engine = await loadEngine();
    return [...names].sort().map((name) => this._summary(name, engine)).filter(Boolean);
  }

  _summary(name, { parseGraphFile, effectiveUses }) {
    let forms;
    try {
      forms = resolveAutomationForms(this.dataRoot, name);
    } catch {
      // A directory whose name could never be an automation (a leading dot, a
      // space) is not an error to report -- it is not an automation at all.
      return null;
    }
    if (!forms.hasModule && !forms.hasSplit) return null;

    const form = forms.hasSplit && forms.hasModule ? 'conflict' : forms.hasSplit ? 'split' : 'module';
    const file = forms.hasSplit ? forms.graphFile : forms.modulePath;
    // NULL MEANS "NOT KNOWN FROM THE FILE", NEVER "NONE". An empty `uses` array
    // is a real and meaningful value -- it is what a fail-closed automation that
    // reaches nothing outside the app declares -- so reporting `[]` for a module
    // whose declaration has not been read would tell an owner that an automation
    // which sends him Telegram messages performs no outward action. That is the
    // "control that exists and is wrong" defect in its list-rendering form.
    // `graph()` fills both in, by building the module.
    // `effectiveUses` follows the same rule and is what a card says the automation MAY do: the
    // declaration plus what its typed nodes derive (see `_splitGraph`).
    const summary = { name, form, file, label: null, uses: null, effectiveUses: null, nodeCount: null, mtimeMs: mtimeOf(file), problem: null };

    if (form === 'conflict') {
      // REPORTED, NOT THROWN. One broken automation must not blank the list --
      // and the list is exactly where an owner would find out that a name now
      // holds two definitions.
      summary.problem = `both ${forms.modulePath} and ${forms.graphFile} exist; delete or rename one`;
      return summary;
    }

    // The label and `uses` come from the FILE for a split automation, because
    // they are in it. A module's are not knowable without building it, so they
    // are left at their defaults here and filled in by `graph()`.
    if (form === 'split') {
      try {
        const parsed = parseGraphFile(JSON.parse(fs.readFileSync(forms.graphFile, 'utf8')), forms.graphFile);
        summary.label = parsed.label;
        summary.uses = [...parsed.uses];
        summary.effectiveUses = [...(effectiveUses(parsed) ?? [])];
        summary.nodeCount = parsed.graph.nodes.length;
      } catch (err) {
        summary.problem = err.message;
      }
    }
    return summary;
  }

  /**
   * One automation's `Graph`, plus what an approver needs beside it.
   *
   * @param {string} name
   * @returns {Promise<object>} the graph and its metadata
   */
  async graph(name) {
    assertName(name);
    const forms = resolveAutomationForms(this.dataRoot, name);

    if (forms.hasModule && forms.hasSplit) {
      throw new AutomationError(
        `automation "${name}" exists in BOTH forms: ${forms.modulePath} and ${forms.graphFile}. ` +
        'Refusing rather than picking one -- delete or rename one.', 409);
    }
    if (!forms.hasModule && !forms.hasSplit) {
      throw new AutomationError(`automation "${name}" not found`, 404);
    }

    const engine = await loadEngine();
    return forms.hasSplit
      ? this._splitGraph(name, forms, engine)
      : this._moduleGraph(name, engine);
  }

  _splitGraph(name, forms, { parseGraphFile, effectiveUses }) {
    let parsed;
    try {
      parsed = parseGraphFile(JSON.parse(fs.readFileSync(forms.graphFile, 'utf8')), forms.graphFile);
    } catch (err) {
      throw new AutomationError(err.message, 422);
    }
    if (parsed.id !== name) {
      throw new AutomationError(
        `${forms.graphFile} declares id "${parsed.id}" but sits in a directory named "${name}"`, 422);
    }
    return {
      name,
      // EDITABLE, and that is the whole point of the split form. The client uses
      // this to decide whether to offer the inspector's controls at all: a
      // module's graph is a function's return value and cannot be written back.
      form: 'split',
      editable: true,
      file: forms.graphFile,
      bodiesFile: fs.existsSync(forms.bodiesFile) ? forms.bodiesFile : null,
      // OPTIMISTIC CONCURRENCY. A write carries this back and is refused if the
      // file has moved on -- never merged. See the stage 3 write path.
      mtimeMs: mtimeOf(forms.graphFile),
      label: parsed.label,
      // What the file DECLARES, and nothing else: the canvas writes it back verbatim.
      uses: [...parsed.uses],
      // What the automation MAY DO: `uses` plus what its typed nodes derive -- the list the
      // loader enforces, the plan prints and the plan hash covers. Every surface that says what
      // an automation may do reads THIS, never `uses`.
      effectiveUses: [...(effectiveUses(parsed) ?? [])],
      graph: parsed.graph,
      // Saved canvas positions by node id, or NULL when none were saved -- the
      // canvas then lays the graph out itself. Not part of the graph.
      // `direction` is the last Tidy's flow direction (which sides the cards'
      // ports sit on), or NULL for the default top to bottom.
      ...readLayout(path.join(forms.splitDir, AUTOMATION_LAYOUT_FILE)),
      problem: null,
    };
  }

  /**
   * Save canvas node POSITIONS to `layout.json` beside `graph.json`.
   *
   * Presentation only: the engine never reads it, so no load check runs and
   * `graph.json` is not touched -- a drag must not churn the wiring file or wait
   * two seconds on a child process. A position for a node the graph does not
   * have is refused (422): it would be a silent leftover. Module automations have
   * no directory of their own to hold one (409).
   *
   * @param {string} name
   * `direction` ('DOWN' | 'RIGHT') is sent by a Tidy. A drag sends positions
   * only and KEEPS the saved direction -- otherwise the cards' ports would flip
   * back to top/bottom under a left-to-right arrangement.
   *
   * @param {string} name
   * @param {{positions?: unknown, direction?: unknown}} input
   */
  async writeLayout(name, input) {
    assertName(name);
    const forms = resolveAutomationForms(this.dataRoot, name);
    if (forms.hasModule) {
      throw new AutomationError(`"${name}" is a module automation; its layout is computed, not saved`, 409);
    }
    if (!forms.hasSplit) throw new AutomationError(`automation "${name}" not found`, 404);
    const positions = input?.positions;
    if (!isPlainObject(positions)) throw new AutomationError('body must be {positions: {<nodeId>: {x, y}}}', 400);
    for (const [id, p] of Object.entries(positions)) {
      if (!isPlainObject(p) || !Number.isFinite(p.x) || !Number.isFinite(p.y)) {
        throw new AutomationError(`position for "${id}" must be {x: number, y: number}`, 400);
      }
    }
    const doc = await this.graph(name);
    const unknown = Object.keys(positions).filter((id) => !doc.graph.nodes.some((n) => n.id === id));
    if (unknown.length > 0) {
      throw new AutomationError(`no node ${unknown.map((id) => `"${id}"`).join(', ')} in "${name}"`, 422);
    }
    if (input.direction !== undefined && (typeof input.direction !== 'string' || !LAYOUT_DIRECTIONS.has(input.direction))) {
      throw new AutomationError(`direction must be one of ${[...LAYOUT_DIRECTIONS].join(', ')}`, 400);
    }
    const clean = Object.fromEntries(Object.entries(positions).map(([id, p]) => [id, { x: p.x, y: p.y }]));
    const direction = input.direction ?? doc.direction;
    const file = { version: 2, ...(direction ? { direction } : {}), positions: clean };
    atomicWrite(path.join(forms.splitDir, AUTOMATION_LAYOUT_FILE), `${JSON.stringify(file, null, 2)}\n`);
    return this.graph(name);
  }

  /**
   * A module automation's graph, by BUILDING it with refusing capabilities.
   *
   * This is the one read that DOES import the author's code, and it has no
   * alternative: a module's wiring only exists once `build(caps)` has run. The
   * capabilities are what make that safe -- every one of them throws.
   */
  async _moduleGraph(name, { loadAutomation, planningCapabilities, planningNodeEnv }) {
    let loaded;
    try {
      loaded = await loadAutomation({
        dataRoot: this.dataRoot,
        codeRoot: this.codeRoot,
        name,
        // EVERY CAPABILITY THROWS. Rendering a page must not be able to send a
        // message, spend a key or start an agent session.
        makeCaps: () => planningCapabilities({ account: null }),
        // No body runs while a page is rendered, so no callback is ever run.
        nodeEnv: planningNodeEnv(),
      });
    } catch (err) {
      throw new AutomationError(err.message, 422);
    }
    return {
      name,
      form: 'module',
      // NOT EDITABLE ON THE CANVAS, and the client is told so rather than left to
      // infer it. A module's wiring is TypeScript; writing it back would need a
      // parser, source spans and a splice -- which is the thing the split form
      // exists so nobody has to build.
      editable: false,
      file: loaded.file,
      bodiesFile: null,
      positions: null,
      mtimeMs: mtimeOf(loaded.file),
      label: loaded.workflow.label,
      uses: [...(loaded.definition.uses ?? [])],
      // A module declares everything in TypeScript; its loaded `uses` is already the whole list.
      effectiveUses: [...(loaded.definition.uses ?? [])],
      graph: loaded.workflow.graph,
      problem: null,
    };
  }

  /**
   * A split automation's `bodies.ts`: its text, its mtime, and its PARSED outline.
   * The one definition of this shape, for the GET and for the answer to a save.
   *
   * @param {string} name
   */
  bodies(name) {
    assertName(name);
    const forms = resolveAutomationForms(this.dataRoot, name);
    if (!forms.hasSplit || !fs.existsSync(forms.bodiesFile)) {
      throw new AutomationError(
        forms.hasModule
          ? `"${name}" is a module automation: its bodies live in ${path.basename(forms.modulePath)} beside its wiring`
          : `"${name}" has no ${path.basename(forms.bodiesFile)}`,
        404,
      );
    }
    const content = fs.readFileSync(forms.bodiesFile, 'utf8');
    return {
      name,
      file: forms.bodiesFile,
      content,
      mtimeMs: fs.statSync(forms.bodiesFile).mtimeMs,
      outline: outlineBodies(content, forms.bodiesFile),
    };
  }

  /**
   * Save a split automation's `bodies.ts` -- ONLY after it typechecks and loads.
   *
   * The candidate is written to a temp file and handed to
   * `scripts/check-automation-bodies.js` in a CHILD process, which checks it
   * against a throwaway copy of the automation: a strict typecheck, then the real
   * loader with capabilities that all throw. The child is the isolation: loading
   * imports the author's module, and a hang or a crash there must not take the
   * dashboard with it. Nothing is written to the data root unless both pass, and
   * then it is written with `atomicWrite`, so a run starting mid-save reads the
   * old file or the new one, never half of each.
   *
   * Refusals: 400 malformed, 404 no bodies file, 409 module, 409 stale mtime
   * (carrying the current file as `current`), 422 the check found problems
   * (carrying them as `problems`), 500 the check itself could not run.
   *
   * @param {string} name
   * @param {{content?: unknown, expectedMtimeMs?: unknown}} input
   */
  async writeBodies(name, input) {
    assertName(name);
    if (!isPlainObject(input) || typeof input.content !== 'string') {
      throw new AutomationError('body must be {content: string, expectedMtimeMs: number}', 400);
    }
    if (typeof input.expectedMtimeMs !== 'number' || !Number.isFinite(input.expectedMtimeMs)) {
      throw new AutomationError('expectedMtimeMs (a number, from the read you edited) is required', 400);
    }
    const forms = resolveAutomationForms(this.dataRoot, name);
    if (forms.hasModule) {
      throw new AutomationError(
        `"${name}" is a module automation: its bodies are its wiring, one TypeScript file. Edit it in an editor.`, 409);
    }
    const current = this.bodies(name);
    if (current.mtimeMs !== input.expectedMtimeMs) {
      const err = new AutomationError(
        `${path.basename(current.file)} changed on disk since you opened it. Nothing was written.`, 409);
      err.current = current;
      throw err;
    }

    const candidateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-bodies-candidate-'));
    let result;
    try {
      const candidate = path.join(candidateDir, 'bodies.ts');
      fs.writeFileSync(candidate, input.content, 'utf8');
      result = await runBodiesCheck({ codeRoot: this.codeRoot, dataRoot: this.dataRoot, name, candidate });
    } finally {
      fs.rmSync(candidateDir, { recursive: true, force: true });
    }
    if (!result.ok) {
      const first = result.problems[0];
      const err = new AutomationError(
        `bodies.ts was NOT saved: ${result.problems.length} problem(s), first: ` +
        `${first.line ? `line ${first.line}: ` : ''}${first.message}`, 422);
      err.problems = result.problems;
      throw err;
    }

    // RE-CHECKED AFTER THE CHECK. The comparison above ran seconds ago, before
    // the child process; an edit that landed in that window must not be
    // silently replaced by a file that was never checked against it.
    const now = this.bodies(name);
    if (now.mtimeMs !== input.expectedMtimeMs) {
      const err = new AutomationError(
        `${path.basename(now.file)} changed on disk while your edit was being checked. Nothing was written.`, 409);
      err.current = now;
      throw err;
    }
    atomicWrite(forms.bodiesFile, input.content);
    return this.bodies(name);
  }

  /**
   * The nodes whose output is PINNED for previews: `{pins: {<nodeId>: {value, source, pinnedAt}}}`.
   * Stored beside the previews (`AUTOMATIONS/.previews/<name>/pins.json`), never in
   * `graph.json` and never read by a live run (`supervisor/automation-pins.js`).
   */
  async pins(name) {
    assertName(name);
    return { pins: asAutomationError(() => readPins(this.dataRoot, name)) };
  }

  /**
   * Pin a node's output for previews. `input` holds EXACTLY ONE of `{value}` (any JSON,
   * typed by hand) or `{runId}` (that recorded run's output for the node). 422 for an
   * unknown node, a branch/loop/subgraph, a run whose node did not finish ok, or a
   * recorded output that was cut when it was recorded (pinning it would preview data
   * that never existed); 400 for a malformed request.
   */
  async setPin(name, nodeId, input) {
    assertName(name);
    const hasValue = input !== null && typeof input === 'object' && 'value' in input;
    const hasRun = input !== null && typeof input === 'object' && input.runId !== undefined;
    if (hasValue === hasRun) {
      throw new AutomationError('send exactly one of {value} or {runId}', 400);
    }
    const doc = await this.graph(name);
    const node = doc.graph.nodes.find((n) => n.id === nodeId);
    if (!node) throw new AutomationError(`cannot pin: "${name}" has no node "${nodeId}"`, 422);

    let value;
    let source = null;
    if (hasRun) {
      const run = await this.run(name, input.runId);
      const entry = run.outputs?.nodes?.[nodeId];
      if (!entry || entry.outcome !== 'ok' || !('output' in entry)) {
        throw new AutomationError(
          `node "${nodeId}" did not finish ok in run "${input.runId}", so it has no output to pin`, 422);
      }
      const cut = snapshotLoss(entry.output, 'output');
      if (cut) {
        throw new AutomationError(
          `the output recorded for "${nodeId}" in run "${input.runId}" was cut when it was recorded (${cut}), ` +
          'so pinning it would preview data that never existed. Pin a value by hand instead.', 422);
      }
      value = entry.output;
      source = { runId: input.runId };
    } else {
      value = input.value;
    }
    return asAutomationError(() => setPin(this.dataRoot, name, node, value, source));
  }

  /** Unpin. 404 when the node is not pinned. */
  async removePin(name, nodeId) {
    assertName(name);
    asAutomationError(() => removePin(this.dataRoot, name, nodeId));
    return { removed: nodeId };
  }

  /**
   * Start a PREVIEW in the background -- the dashboard's "Run up to here".
   *
   * Spawns `scripts/preview-automation.js` (reads real, every write captured)
   * with `--until` when a target is named, so only that node and what it depends
   * on run. `payloadRunId` reuses the EVENT a recorded run's trigger emitted --
   * n8n's pinned data -- read from that run's `node-outputs.json`; a run that
   * recorded none is refused rather than previewed with no event. `llm: true`
   * makes model calls real, and they cost money. `agents: true` (`--agents`) RUNS
   * agent steps for real -- a whole session each, also money, and a `full`-access one
   * can change real files, which a preview cannot capture. Off by default.
   *
   * PINNED OUTPUTS (`pins()`) are applied by default: a pinned node's body is not called
   * and its successors read the pin. `pins: false` runs everything. Live runs never see them.
   *
   * ONE PREVIEW PER AUTOMATION at a time (409): two would race on the same
   * previews directory and the page could show either. The job's state is kept
   * in memory; a server restart forgets it, and the run record on disk remains.
   *
   * @param {string} name
   * @param {{until?: string, account?: string, payloadRunId?: string, llm?: boolean, agents?: boolean, pins?: boolean}} opts
   * @returns {Promise<{runId: string}>}
   */
  async startPreview(name, opts = {}) {
    assertName(name);
    const key = `${this.dataRoot}|${name}`;
    const previous = PREVIEW_JOBS.get(key);
    if (previous?.state === 'running') {
      throw new AutomationError(`a preview of "${name}" is already running; wait for it to finish`, 409);
    }
    // THE SLOT IS CLAIMED SYNCHRONOUSLY, before the first await. The check above
    // and this set sit in one tick, so two requests arriving together cannot
    // both pass it -- which they could when the job was only recorded after the
    // graph and the reused run had been read. Any refusal below puts back the
    // previous job, so a bad request never locks the next one out.
    const job = { runId: `preview-${Date.now()}`, state: 'running', startedAt: new Date().toISOString(), exitCode: null, logTail: '' };
    PREVIEW_JOBS.set(key, job);
    let payloadDir = null;
    try {
      const doc = await this.graph(name);
      if (opts.until !== undefined && !doc.graph.nodes.some((n) => n.id === opts.until)) {
        throw new AutomationError(`cannot preview up to "${opts.until}": "${name}" has no node by that id`, 422);
      }
      if (opts.account !== undefined
        && (typeof opts.account !== 'string' || opts.account.trim() === '' || /[\u0000-\u001f\u007f]/.test(opts.account))) {
        throw new AutomationError('account must be a non-empty string with no control characters', 400);
      }

      let payload;
      if (opts.payloadRunId !== undefined) {
        const source = await this.run(name, opts.payloadRunId);
        const triggers = doc.graph.nodes.filter((n) => n.kind === 'trigger').map((n) => n.id);
        const entry = triggers.map((id) => source.outputs?.nodes?.[id]).find((e) => e && 'output' in e);
        if (!entry) {
          throw new AutomationError(
            `run "${opts.payloadRunId}" recorded no event for its trigger, so there is nothing to reuse. ` +
            'Start without it, or pick a run recorded after node outputs were captured.', 422);
        }
        // THE RECORD IS A SNAPSHOT, NOT THE EVENT. `node-outputs.ts` cuts long
        // strings, caps long arrays and wraps non-JSON values, marking each. A
        // value carrying any mark is not the event that arrived, so reusing it
        // would preview mail that never came -- refused, not approximated.
        const cut = snapshotLoss(entry.output);
        if (cut) {
          throw new AutomationError(
            `the event recorded for run "${opts.payloadRunId}" was cut when it was recorded (${cut}), so reusing ` +
            'it would preview a different event. Start without reusing it.', 422);
        }
        payload = entry.output;
      }

      let payloadFile;
      if (payload !== undefined) {
        payloadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-preview-payload-'));
        payloadFile = path.join(payloadDir, 'event.json');
        fs.writeFileSync(payloadFile, JSON.stringify(payload), 'utf8');
      }
      // STORED PINS APPLY BY DEFAULT (`pins: false` opts out), and are checked HERE, before
      // anything is spawned: a pin whose node was renamed or became a branch would
      // otherwise stop the child, or worse be skipped.
      const usePins = opts.pins !== false && Object.keys(readPins(this.dataRoot, name)).length > 0;
      if (usePins) asAutomationError(() => assertPinsApply(readPins(this.dataRoot, name), doc.graph.nodes));
      const args = previewArgv(this.codeRoot, name, job.runId, { ...opts, pins: usePins }, payloadFile);

      let child;
      try {
        child = spawnDataRootScript(this.codeRoot, this.dataRoot, args);
      } catch (err) {
        // `spawn` can throw SYNCHRONOUSLY (a bad argument), before any 'error'
        // or 'close' event could settle the job -- which would leave it
        // "running" and every later preview refused until a restart.
        throw new AutomationError(`the preview could not start: ${err.message}`, 500);
      }
      const keep = (d) => { job.logTail = (job.logTail + d).slice(-PREVIEW_LOG_TAIL); };
      child.stdout.on('data', keep);
      child.stderr.on('data', keep);
      const timer = setTimeout(() => {
        keep(`\n[preview killed after ${PREVIEW_TIMEOUT_MS / 60_000} minutes]\n`);
        child.kill();
      }, PREVIEW_TIMEOUT_MS);
      const ownedPayloadDir = payloadDir;
      payloadDir = null; // the child now owns it; `finish` removes it
      const finish = (code) => {
        clearTimeout(timer);
        if (ownedPayloadDir) fs.rmSync(ownedPayloadDir, { recursive: true, force: true });
        job.exitCode = code;
        if (PREVIEW_CHILDREN.get(key) === child) PREVIEW_CHILDREN.delete(key);
        // An operator's Stop already named the state; a kill's exit code must not
        // rewrite it. Otherwise a failed run is a result (it is where the
        // automation would have failed live) but not a success, so it reads as failed.
        if (job.state !== 'stopped') job.state = code === 0 ? 'done' : 'failed';
        PREVIEW_JOB_EVENTS.emit('preview-job', name);
      };
      PREVIEW_CHILDREN.set(key, child);
      child.on('error', (err) => { keep(`\n${err.message}\n`); finish(null); });
      child.on('close', (code) => finish(code));
      return { runId: job.runId };
    } catch (err) {
      if (payloadDir) fs.rmSync(payloadDir, { recursive: true, force: true });
      if (PREVIEW_JOBS.get(key) === job) {
        if (previous) PREVIEW_JOBS.set(key, previous);
        else PREVIEW_JOBS.delete(key);
      }
      throw err;
    }
  }

  /**
   * Stop the running preview of `<name>`: kill its child process BY PID and mark the
   * job `stopped`. 404 when none is running. On Windows the whole process TREE is
   * killed (`taskkill /T`), because `child.kill()` ends only the node process and
   * would leave an agent session it started running -- and spending.
   *
   * THE RUN RECORD IS SETTLED BEFORE THE ANSWER: the child was its only writer, so
   * after the kill nothing else would ever leave `running`. The run goes `halted`
   * and each running node `failed` ("stopped by the owner"), through the engine's
   * own transition functions (`automation-preview-settle.js`), so every reader --
   * a reloaded page included -- sees the truth from the disk, not from this
   * in-memory job.
   *
   * @param {string} name
   * @returns {Promise<{runId: string, state: 'stopped'}>}
   */
  async stopPreview(name) {
    assertName(name);
    const key = `${this.dataRoot}|${name}`;
    const job = PREVIEW_JOBS.get(key);
    const child = PREVIEW_CHILDREN.get(key);
    if (!job || job.state !== 'running' || !child) {
      throw new AutomationError(`no preview of "${name}" is running`, 404);
    }
    job.state = 'stopped';
    job.logTail = (job.logTail + '\n[preview stopped by the operator]\n').slice(-PREVIEW_LOG_TAIL);
    if (process.platform === 'win32' && child.pid) {
      spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    } else {
      child.kill();
    }
    try {
      await settleStoppedPreview(path.join(resolveAutomationPreviewsDir(this.dataRoot, name), job.runId));
    } finally {
      // The job is stopped whether or not the record could be settled; a failed
      // settle still surfaces to the caller (fail fast), after the stream is told.
      PREVIEW_JOB_EVENTS.emit('preview-job', name);
    }
    return { runId: job.runId, state: 'stopped' };
  }

  /** Emits `preview-job` (with the automation name) when a preview job ends or is stopped. */
  get jobEvents() {
    return PREVIEW_JOB_EVENTS;
  }

  /** The current or most recent preview of `<name>` started from here, or null. */
  previewJob(name) {
    assertName(name);
    const job = PREVIEW_JOBS.get(`${this.dataRoot}|${name}`);
    return job ? { ...job } : null;
  }

  /**
   * Every recorded run of `<name>`, newest first: LIVE runs from each task whose
   * `Type: automation` + `Automation: <name>` points here, and PREVIEWS from
   * `AUTOMATIONS/.previews/<name>/`.
   *
   * THE TWO SOURCES STAY LABELLED. A preview reads real data but captures every
   * write, so presenting one as a live run would show a draft being "created"
   * that never was. That is why preview-automation.js records somewhere else in
   * the first place.
   *
   * Found by reading the task files rather than by globbing for run ids,
   * because a run id is `<name>-<ms>` and a name may be the prefix of another
   * name -- `desk` would claim every `desk-check` run.
   *
   * @param {string} name
   * @returns {Promise<object[]>} `{runId, source, task, status, startedAt, updatedAt}`
   */
  async runs(name) {
    assertName(name);
    const index = readRunsIndex(resolveAutomationIndexFile(this.dataRoot, name));
    return this._runDirs(name)
      .map(({ dir, source, task, legacy = false, account = null }) => {
        const record = readJson(path.join(dir, 'run-record.json'));
        const runFile = path.join(dir, 'run.json');
        const runJson = fs.existsSync(runFile) ? readJson(runFile) : null;
        return {
          runId: record.runId,
          source,
          // TRUE for a run recorded before the folder layout, under a task's own
          // `_output/`. Kept in the list, labelled, so history does not vanish.
          legacy,
          // The run's folder under `runs/` (folder layout only), else null.
          folder: source === 'live' && !legacy ? path.basename(dir) : null,
          // `run.json`'s own account of the run (folder layout only): ok | failed,
          // the trigger event, when it ended, and which failures an edge caught.
          outcome: runJson?.status ?? null,
          slot: runJson?.slot ?? null,
          event: runJson?.event ?? null,
          endedAt: runJson?.endedAt ?? null,
          routedFailures: runJson?.routedFailures ?? null,
          // The `runs/INDEX.md` row for this run, or null (no row, or not folder layout).
          index: source === 'live' && !legacy ? (index.get(path.basename(dir)) ?? null) : null,
          // That row's summary text ("3 nodes"), or null when the run has no row.
          summary: source === 'live' && !legacy ? (index.get(path.basename(dir))?.summary ?? null) : null,
          task,
          // The mailbox a LIVE run ran as (its task's `Automation Account:`), so the
          // page can offer it to a preview. Null for a preview or a task without one.
          account,
          status: record.status,
          startedAt: record.startedAt,
          updatedAt: record.updatedAt,
        };
      })
      .sort((a, b) => String(b.startedAt ?? b.updatedAt).localeCompare(String(a.startedAt ?? a.updatedAt)));
  }

  /**
   * One run: its record, and what each node emitted.
   *
   * `outputs` IS NULL, NOT `{nodes: {}}`, when the run has no `node-outputs.json`
   * -- every run recorded before the executor began writing one. An empty map
   * would render as a run in which nothing emitted anything.
   *
   * @param {string} name
   * @param {string} runId
   */
  async run(name, runId) {
    assertName(name);
    if (typeof runId !== 'string' || !RUN_ID_RE.test(runId)) {
      throw new AutomationError(`"${runId}" is not a run id`, 400);
    }
    const hit = this._runDirs(name).find(({ dir, id }) => (id ?? path.basename(dir)) === runId);
    if (!hit) throw new AutomationError(`no run "${runId}" of automation "${name}"`, 404);
    const outputsFile = path.join(hit.dir, 'node-outputs.json');
    const runFile = path.join(hit.dir, 'run.json');
    const journalFile = path.join(hit.dir, 'journal.json');
    return {
      runId,
      source: hit.source,
      legacy: hit.legacy ?? false,
      folder: hit.source === 'live' && !hit.legacy ? path.basename(hit.dir) : null,
      hasWork: fs.existsSync(path.join(hit.dir, 'work')),
      runJson: fs.existsSync(runFile) ? readJson(runFile) : null,
      task: hit.task,
      record: readJson(path.join(hit.dir, 'run-record.json')),
      outputs: fs.existsSync(outputsFile) ? readJson(outputsFile) : null,
      // What a PREVIEW would have sent (rendered prompts, tagged by node), or null:
      // live runs are not captured, and older previews predate the file.
      journal: hit.source === 'preview' && fs.existsSync(journalFile) ? readJson(journalFile).journal : null,
    };
  }

  /** Every directory holding a `run-record.json` for `<name>`, with where it came from. */
  _runDirs(name) {
    const found = [];
    const previews = resolveAutomationPreviewsDir(this.dataRoot, name);
    for (const dir of childDirs(previews)) {
      if (fs.existsSync(path.join(dir, 'run-record.json'))) found.push({ dir, source: 'preview', task: null });
    }

    const tasksDir = createWorkspaceContext(this.dataRoot).tasksDir;
    // Task name (forward slashes) -> its mailbox, for the runs the folder layout records.
    const accounts = new Map();
    for (const { task, file: taskFile, content } of automationTasks(tasksDir, name)) {
      accounts.set(task, parseTaskField(content, 'Automation Account'));
      // `<base>_output/runs/*` for an unscheduled task, `<base>_output/<date>/runs/*`
      // for a scheduled one -- `supervisor.js` picks between the two. These are the
      // LEGACY location: runs recorded before the folder layout.
      const flat = taskFile.replace(/\.md$/, '_output');
      for (const runsDir of [path.join(flat, 'runs'), ...childDirs(flat).map((d) => path.join(d, 'runs'))]) {
        for (const dir of childDirs(runsDir)) {
          if (fs.existsSync(path.join(dir, 'run-record.json'))) {
            found.push({ dir, source: 'live', legacy: true, task, account: parseTaskField(content, 'Automation Account') });
          }
        }
      }
    }

    // THE FOLDER LAYOUT: `AUTOMATIONS/<name>/runs/<stamp>_<runId>/`. The folder name
    // is not the run id, so the entry carries the id from the record itself. The old
    // task-output scan above stays for runs recorded before the move.
    for (const dir of childDirs(resolveAutomationRunsDir(this.dataRoot, name))) {
      const recordFile = path.join(dir, 'run-record.json');
      if (!fs.existsSync(recordFile)) continue;
      const runFile = path.join(dir, 'run.json');
      const task = fs.existsSync(runFile) ? readJson(runFile).task : null;
      found.push({ dir, source: 'live', task, id: readJson(recordFile).runId, account: accounts.get(task) ?? null });
    }
    return found;
  }

  /**
   * Write a SPLIT automation's `graph.json`.
   *
   * -------------------------------------------------------------------------
   * THE WHOLE DOCUMENT, NEVER A PICKED FIELD LIST
   * -------------------------------------------------------------------------
   *
   * `client/src/AGENTS.md` records the `flowToWorkflow` trap: a field missing
   * from a pick-list is silently never sent, and nobody finds out. Taking the
   * whole document makes that unrepresentable. `id` comes from the URL and is
   * never accepted here -- the loader refuses a mismatch anyway, so accepting it
   * would only create a second place for it to be wrong -- and `$schema` is
   * carried forward from the file rather than taken from the client, because a
   * client-supplied one could point the author's editor at a file that does not
   * exist.
   *
   * -------------------------------------------------------------------------
   * `editable: false` IS ENFORCED HERE, NOT ONLY IN THE CLIENT
   * -------------------------------------------------------------------------
   *
   * The read path decides whether an automation may be edited. A module's wiring
   * is TypeScript, so honouring that decision only in the client would be a
   * guarantee the runtime does not keep.
   *
   * -------------------------------------------------------------------------
   * WHAT THIS DOES NOT PROMISE
   * -------------------------------------------------------------------------
   *
   * `parseGraphFile` runs `validateGraph` but not `findUnreachable`, so that is
   * added below. It still does NOT verify that every body-required node has a
   * body, and that gap is deliberate: importing `bodies.ts` to check would put
   * the author's code on the SAVE path, which is exactly what the read path
   * refuses and for the same reason. THE LOADER STAYS THE THING THAT DECIDES.
   *
   * @param {string} name from the URL
   * @param {{label?: string, uses?: string[], nodes?: object[], edges?: object[], expectedMtimeMs?: number}} input
   * @returns {Promise<object>} the same shape `graph()` returns, re-read after the write
   */
  async writeGraph(name, input) {
    assertName(name);

    if (!isPlainObject(input)) {
      throw new AutomationError('the request body must be a JSON object holding the whole graph document', 400);
    }
    if (!Array.isArray(input.nodes)) throw new AutomationError('"nodes" must be an array', 400);
    if (!Array.isArray(input.edges)) throw new AutomationError('"edges" must be an array', 400);
    // REQUIRED, unlike `FileService`'s optional `expectedModified`. That one is
    // optional because most of its callers write text they did not read from
    // there; every caller of this one is a canvas that just read the graph, so an
    // omitted token can only be a bug. Accepting it would be a control that
    // exists and is wrong.
    if (typeof input.expectedMtimeMs !== 'number' || !Number.isFinite(input.expectedMtimeMs)) {
      throw new AutomationError(
        '"expectedMtimeMs" is required and must be the number this graph was read with. ' +
        'It is how a save that would overwrite somebody else\'s edit is refused.', 400);
    }

    const engine = await loadEngine();
    const forms = resolveAutomationForms(this.dataRoot, name);

    if (!forms.hasModule && !forms.hasSplit) {
      throw new AutomationError(`automation "${name}" not found`, 404);
    }
    if (forms.hasModule && forms.hasSplit) {
      throw new AutomationError(
        `automation "${name}" exists in BOTH forms: ${forms.modulePath} and ${forms.graphFile}. ` +
        'Refusing rather than picking one -- delete or rename one.', 409);
    }
    if (forms.hasModule) {
      throw new AutomationError(
        `"${name}" is a module automation: its wiring is TypeScript in ${forms.modulePath} and ` +
        'cannot be written back as a graph. Convert it to the split form ' +
        '(graph.json + bodies.ts) to make it editable.', 409);
    }

    const actual = fs.statSync(forms.graphFile).mtimeMs;
    if (actual !== input.expectedMtimeMs) {
      // Granularity note, the same one `FileService.writeFile` carries: this
      // compares mtime, so two writes inside one filesystem tick are
      // indistinguishable. A far smaller window than the minutes an editor sits
      // open, which is the window that matters.
      const err = new AutomationError('graph.json changed on disk since it was loaded', 409);
      err.current = await this.graph(name);
      throw err;
    }

    const disk = readDiskDocument(forms.graphFile);

    // `uses` MAY NOT CHANGE THROUGH THIS ENDPOINT, in either direction.
    //
    // It is the automation's trustworthiness claim: what makes the plan
    // renderer's output believable without reading the source, because behaviour
    // outside the declaration does not run. Stage 3a edits an agent step's
    // configuration and CANNOT add or remove a node, so there is no legitimate
    // way for a `uses` to change here -- any difference is a client bug or a
    // crafted request, and a fail-closed refusal costs a real user nothing.
    //
    // Widening is the dangerous direction: it grants real outward power through
    // a canvas save. But refusing ONLY that would leave the endpoint quietly
    // accepting a value it does not honour, which is the "control that exists and
    // is wrong" shape this repo names as its most-repeated defect. Refuse both
    // and the field has one meaning.
    //
    // Compared against what the FILE SAYS NOW, not against what the client last
    // read, and as a SET -- `declaredActions()` makes it one. This sits AFTER the
    // stale-mtime check on purpose: a stale client's `uses` is stale for the same
    // reason its mtime is, so it must hear "the file moved" rather than be sent
    // chasing its declaration.
    const diskUses = new Set(Array.isArray(disk?.uses) ? disk.uses : []);
    const sentUses = new Set(Array.isArray(input.uses) ? input.uses : []);
    if (diskUses.size !== sentUses.size || [...sentUses].some((action) => !diskUses.has(action))) {
      throw new AutomationError(
        `"uses" may not be changed through this endpoint. ${forms.graphFile} declares ` +
        `[${[...diskUses].join(', ')}] and the request sent ${JSON.stringify(input.uses ?? null)}. ` +
        'It is the declaration the host enforces fail-closed at every outward call, so editing it ' +
        'belongs behind its own explicit gate, never a canvas save.', 409);
    }

    // A NODE'S CONFIG KEY SET IS STRUCTURE, AND STRUCTURE IS NOT EDITABLE HERE.
    //
    // `bodies.ts` reads a node's settings as `ctx.config.<key>`, exactly as a
    // node id keys the bodies map, the `ctx.inputs` map and the idempotency key.
    // So a RENAMED key passes every check this endpoint already runs -- it
    // parses, the node stays reachable, `uses` is untouched -- and the run reads
    // `undefined` at 04:00, which is the failure the write path was designed to
    // make impossible.
    //
    // The canvas gained generic configuration editing on 2026-09-19 because the
    // owner's only deployed automation has no agent step, so the one editable
    // shape did not exist on any of its fourteen nodes. That editor offers the
    // keys the file already has and can express nothing else -- but a rule only
    // the client enforces is an affordance, not a guarantee, and this rail says
    // so about `editable` in the same breath. Hence here too.
    //
    // KEYS, NEVER VALUES OR THEIR TYPES. An agent step legitimately moves `cwd`
    // between a string and null through the stage-3a editor, so a rule comparing
    // value types would refuse a save the canvas is supposed to make.
    //
    // NODES PRESENT IN BOTH ONLY. A node the request ADDS has no key set on disk
    // to disagree with, so it is unconstrained -- otherwise this guard would be
    // the thing that blocks stage 3b's topology editing.
    //
    // `agent` IS EXEMPT, and it is the one key that can be. Every other key is
    // read by the AUTHOR'S code; `agent` is read by the HOST -- `agentBody`
    // builds the step from it, which is why a node carrying one needs no body at
    // all. Attaching or detaching one is therefore a host-level shape change,
    // not a rename the author's code would silently miss, and dropping one from
    // a step with no body is refused LOUDLY by the loader instead.
    //
    // A TYPED NODE IS EXEMPT FOR THE SAME REASON, and it is the stronger case: its keys
    // are fixed by its TYPE (`nodes/registry.ts#settingsProblems` refuses an unknown or
    // missing one at load), not by the file, so a save that adds or drops one is a form
    // edit. It is not free, though -- a save that changes a typed node's config or
    // outputs takes the child-process load check below, which is what refuses the key
    // set the type does not allow. An UNTYPED node keeps the rule exactly as it was.
    const HOST_OWNED = 'agent';
    const configKeys = (node) =>
      Object.keys(isPlainObject(node?.config) ? node.config : {}).filter((k) => k !== HOST_OWNED);

    const diskNodes = new Map(
      (Array.isArray(disk?.nodes) ? disk.nodes : [])
        .filter((n) => isPlainObject(n) && typeof n.id === 'string')
        .map((n) => [n.id, n]),
    );
    for (const sent of input.nodes) {
      if (!isPlainObject(sent) || typeof sent.id !== 'string') continue;
      const onDisk = diskNodes.get(sent.id);
      if (onDisk === undefined) continue;
      if (typeof onDisk.type === 'string') continue;
      // A NOTE IS EXEMPT TOO: nothing reads a note's config at run time (it has no body, no
      // edges, no execution), so a key added to it (color, width) cannot be missed by the
      // author's code. Only `kind: 'note'` -- a step keeps the rule.
      if (onDisk.kind === 'note' && sent.kind === 'note') continue;
      const before = configKeys(onDisk);
      const after = configKeys(sent);
      const added = after.filter((k) => !before.includes(k));
      const removed = before.filter((k) => !after.includes(k));
      if (added.length > 0 || removed.length > 0) {
        const parts = [];
        if (added.length > 0) parts.push(`adds [${added.join(', ')}]`);
        if (removed.length > 0) parts.push(`drops [${removed.join(', ')}]`);
        throw new AutomationError(
          `node "${sent.id}" ${parts.join(' and ')}. A canvas save may change what a setting IS, ` +
          'never which settings exist: `bodies.ts` reads them by name as `ctx.config.<key>`, so a ' +
          'renamed or missing key parses, stays reachable, and fails at run time reading undefined. ' +
          `${forms.graphFile} declares [${before.join(', ')}] for that node. Edit the file itself to ` +
          'change the key set.', 409);
      }
    }

    // `$schema` is a path the SCAFFOLD controls, carried forward verbatim. A file
    // that is not parseable JSON has none to recover, and the repaired document
    // is written without one rather than with an invented path -- the author's
    // editor loses completion for that file until the line is put back.
    const schema = typeof disk?.$schema === 'string' ? disk.$schema : undefined;
    const doc = {
      ...(schema === undefined ? {} : { $schema: schema }),
      id: name,
      label: input.label,
      uses: input.uses,
      nodes: input.nodes,
      edges: input.edges,
    };

    let parsed;
    try {
      parsed = engine.parseGraphFile(doc, forms.graphFile);
    } catch (err) {
      throw new AutomationError(err.message, 422);
    }

    // THE CHECK `parseGraphFile` DOES NOT RUN. It is what caught the defect in
    // the owner's most-executed workflow: a node with no inbound edge, so the
    // work was done and never saved. A node nothing reaches never runs, and
    // nothing would report it.
    const unreachable = engine.findUnreachable(parsed.graph);
    if (unreachable.length > 0) {
      throw new AutomationError(
        `${forms.graphFile} would leave ${unreachable.length === 1 ? 'a node' : 'nodes'} nothing reaches: ` +
        `${unreachable.join(', ')}. A node no trigger reaches never runs.`, 422);
    }

    // (There is no "agent harness must be declared" check here any more: the loader
    // DERIVES `agent:<harness>` from each agent step's model attachment
    // (`nodes/registry.ts#derivedActions`), so the effective `uses` always covers it and
    // the plan hash makes the owner re-approve the change. A step with no harness is
    // refused by the load check below.)

    // --- E2: TOPOLOGY (2026-09-26, docs/plans/2026-09-26-automation-topology-editing.md)
    const diskNodeList = Array.isArray(disk?.nodes) ? disk.nodes.filter(isPlainObject) : [];
    const diskKinds = new Map(diskNodeList.map((n) => [n.id, n.kind]));

    // A KEPT ID MAY NOT CHANGE ITS KIND. A body, a `ctx.inputs` key and an
    // idempotency key are all keyed on the id, so a node deleted and re-added
    // under the same id as a different kind would inherit spent keys.
    for (const node of parsed.graph.nodes) {
      const was = diskKinds.get(node.id);
      if (was !== undefined && was !== node.kind) {
        throw new AutomationError(
          `node "${node.id}" would change from ${was} to ${node.kind}. An id keys its body, its inputs ` +
          'and its idempotency keys, so a new kind needs a new id.', 409);
      }
    }

    // NOR ITS `type`, for the same reason: a type IS the node's behaviour, and the
    // same id with a different behaviour would inherit the old one's spent keys.
    // Adding or dropping one on a kept id is a change of behaviour too.
    const diskTypes = new Map(diskNodeList.map((n) => [n.id, n.type]));
    for (const node of parsed.graph.nodes) {
      if (!diskTypes.has(node.id)) continue;
      const was = diskTypes.get(node.id);
      if (was !== node.type) {
        throw new AutomationError(
          `node "${node.id}" would change type from ${was === undefined ? 'none' : `"${was}"`} to ` +
          `${node.type === undefined ? 'none' : `"${node.type}"`}. An id keys its inputs and its idempotency ` +
          'keys, so a different behaviour needs a new id.', 409);
      }
    }

    // A NEW ID the run record would refuse is refused NOW, not when a run starts.
    const badIds = parsed.graph.nodes.filter((n) => !diskKinds.has(n.id) && !NODE_ID_RE.test(n.id));
    if (badIds.length > 0) {
      throw new AutomationError(
        `new node id ${badIds.map((n) => `"${n.id}"`).join(', ')} is not usable: an id must start with a ` +
        'letter or digit and contain only letters, digits, ".", "_" and "-".', 422);
    }

    const text = engine.serialiseGraphFile(parsed, { schema });

    // A CHANGED NODE SET OR EDGE SET MUST STILL LOAD. The candidate is checked in
    // a child process exactly as a code save is (typecheck + the real loader,
    // throwaway copy), which is what refuses a step left without a body. A
    // config-only save skips it: config values are read by bodies at run time,
    // not by the loader.
    let warnings = [];
    // A TYPED node's config or outputs changing takes it too: the host reads those at load.
    // A changed `retry` takes it as well: the host's repeat-safety refusal (a retry on a node
    // that is not safe to repeat) is a LOAD rule, and no other trigger here would see it.
    // Attaching or detaching `config.agent` changes whether a node needs a BODY
    // -- the loader's question -- even though no node or edge moved, so it
    // takes the same check. (`agent` is exempt from the key-set guard above.)
    if (topologyChanged(diskNodeList, disk?.edges, parsed.graph) || agentShapeChanged(diskNodeList, parsed.graph)
      || typedNodesChanged(diskNodeList, input.nodes) || retryChanged(diskNodeList, parsed.graph)) {
      const candidateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-graph-candidate-'));
      let result;
      try {
        const candidate = path.join(candidateDir, 'graph.json');
        fs.writeFileSync(candidate, text, 'utf8');
        result = await runBodiesCheck({ codeRoot: this.codeRoot, dataRoot: this.dataRoot, name, graph: candidate });
      } finally {
        fs.rmSync(candidateDir, { recursive: true, force: true });
      }
      if (!result.ok) {
        const first = result.problems[0];
        const err = new AutomationError(
          `graph.json was NOT saved: the result would not load. ${first.line ? `line ${first.line}: ` : ''}${first.message}`, 422);
        err.problems = result.problems;
        throw err;
      }
      warnings = orphanedBodies(forms.bodiesFile, diskNodeList, parsed.graph);
    }

    // ATOMIC, not `fs.writeFileSync`. The `automation-graph` SSE topic watches
    // this exact file with a 250ms debounce, so a torn read from a non-atomic
    // write would push a parse error to every open canvas -- and a torn
    // `graph.json` is an automation that will not load at all.
    // RE-STATTED BEFORE THE WRITE: a topology save spends seconds in the check,
    // and an edit that landed meanwhile must not be replaced unseen.
    if (fs.statSync(forms.graphFile).mtimeMs !== input.expectedMtimeMs) {
      const err = new AutomationError('graph.json changed on disk while this save was being checked. Nothing was written.', 409);
      err.current = await this.graph(name);
      throw err;
    }
    atomicWrite(forms.graphFile, text);

    // RE-READ, never echoed. The new mtime must come back or the next save is
    // guaranteed stale, and re-reading proves what landed actually parses.
    const saved = await this.graph(name);
    return warnings.length > 0 ? { ...saved, warnings } : saved;
  }

  // ---------------------------------------------------------------------------
  // Phase 3 (docs/plans/2026-09-28-visual-automation-builder-phase3-spec.md, A.3):
  // everything the canvas needs to CREATE, ARM, APPROVE and FEED an automation.
  // ---------------------------------------------------------------------------

  /**
   * `GET /templates`: the shipped templates the New automation dialog offers, from
   * the SAME `listTemplates` the CLI and `create()` use. The label is read from the
   * template itself (`graph.json`'s `label`, or a module's `label:` literal); one it
   * cannot read is a 500 naming the template, because a template without a label is a
   * template this list cannot describe.
   */
  async templates() {
    const { listTemplates, templateForm, templatePath } = await loadNewAutomation();
    return {
      templates: listTemplates().map((name) => {
        const form = templateForm(name);
        const file = form === 'split' ? path.join(templatePath(name), 'graph.json') : templatePath(name);
        const text = fs.readFileSync(file, 'utf8');
        let label;
        if (form === 'split') {
          try { label = JSON.parse(text).label; } catch (err) { throw new AutomationError(`template "${name}": ${file} is not JSON: ${err.message}`, 500); }
        } else {
          label = /^\s*label:\s*(['"])(.*?)\1,?\s*$/m.exec(text)?.[2];
        }
        if (typeof label !== 'string' || label.trim() === '') {
          throw new AutomationError(`template "${name}" (${file}) has no readable label`, 500);
        }
        return { name, label, form };
      }),
    };
  }

  /**
   * The node catalog: `scripts/automation/schema/node-catalog.json`, generated by
   * `scripts/gen-node-catalog.js` and drift-tested against the registry. Served as a
   * FILE because the server may not import the registry's TypeScript at boot.
   */
  nodeCatalog() {
    const file = path.join(this.codeRoot, 'scripts', 'automation', 'schema', 'node-catalog.json');
    if (!fs.existsSync(file)) {
      throw new AutomationError(
        `${file} is missing. Generate it: node --import tsx/esm scripts/gen-node-catalog.js`, 500);
    }
    return readJson(file);
  }

  /**
   * Create an automation: blank (one `start` trigger node, `uses: []`) or a copy of
   * shipped template `from`, through `scripts/new-automation.js#createAutomation` --
   * the same copier the CLI uses, never a second one.
   *
   * 422 for a bad name, label or template; 409 when the name is taken in EITHER form
   * (a name holds one automation, so `demo.ts` and `demo/` may not coexist).
   *
   * The blank trigger's id is `start`, not `trigger`: `trigger` is a reserved
   * reference root, and a node with that id would make every `{{ trigger }}` in the
   * graph ambiguous.
   *
   * @param {{name?: unknown, label?: unknown, from?: unknown}} input
   * @returns {Promise<{name: string}>}
   */
  async create(input) {
    if (!isPlainObject(input)) throw new AutomationError('the request body must be {name, label, from?}', 400);
    let name;
    try {
      name = assertAutomationName(input.name);
    } catch (err) {
      throw new AutomationError(err.message, 422);
    }
    const label = input.label;
    // eslint-disable-next-line no-control-regex
    if (typeof label !== 'string' || label.trim() === '' || label.length > 120 || /[\u0000-\u001f\u007f]/.test(label)) {
      throw new AutomationError('"label" must be a non-empty single-line string of at most 120 characters', 400);
    }
    if (input.from !== undefined && input.from !== null && typeof input.from !== 'string') {
      throw new AutomationError('"from" must be a template name', 400);
    }
    const from = typeof input.from === 'string' && input.from !== '' ? input.from : null;

    const forms = resolveAutomationForms(this.dataRoot, name);
    if (forms.hasModule || forms.hasSplit || fs.existsSync(forms.splitDir)) {
      throw new AutomationError(`automation "${name}" already exists`, 409);
    }

    const engine = await loadEngine();
    if (from === null) {
      this._createBlank(name, label.trim(), forms, engine);
    } else {
      const { createAutomation, listTemplates, templateForm } = await loadNewAutomation();
      // AN ALLOW-LIST, not `templateForm(from) !== null`: that joins `from` onto the
      // templates folder, so "../../AUTOMATIONS/x" would pass it and copy a folder that
      // is not a template.
      const known = listTemplates();
      if (!known.includes(from)) {
        throw new AutomationError(`no template named "${from}". Available: ${known.join(', ')}`, 422);
      }
      try {
        createAutomation({ dataRoot: this.dataRoot, codeRoot: this.codeRoot, template: from, name });
      } catch (err) {
        throw new AutomationError(`could not copy template "${from}": ${err.message}`, 500);
      }
      // A SPLIT copy takes the label the owner typed; a module's label is source
      // text (`defineAutomation({ label })`) that a copy cannot rewrite safely.
      if (templateForm(from) === 'split') this._relabel(name, label.trim(), forms, engine);
    }
    return { name };
  }

  _createBlank(name, label, forms, engine) {
    engine.ensureAutomationScaffold(this.dir(), this.codeRoot);
    // CLAIMED with a non-recursive mkdir: two creates of one name race here, and the
    // loser gets EEXIST instead of overwriting the winner's graph.
    try {
      fs.mkdirSync(forms.splitDir);
    } catch (err) {
      if (err.code === 'EEXIST') throw new AutomationError(`automation "${name}" already exists`, 409);
      throw err;
    }
    try {
      const doc = { id: name, label, uses: [], nodes: [{ id: 'start', kind: 'trigger', label: 'Start' }], edges: [] };
      const parsed = engine.parseGraphFile(doc, forms.graphFile);
      atomicWrite(forms.graphFile, engine.serialiseGraphFile(parsed, { schema: '../automation-graph.schema.json' }));
    } catch (err) {
      // Nothing of this existed a moment ago (the mkdir above claimed the name).
      fs.rmSync(forms.splitDir, { recursive: true, force: true });
      throw err;
    }
  }

  _relabel(name, label, forms, engine) {
    const disk = readDiskDocument(forms.graphFile);
    const parsed = engine.parseGraphFile(disk, forms.graphFile);
    const schema = typeof disk?.$schema === 'string' ? disk.$schema : undefined;
    atomicWrite(forms.graphFile, engine.serialiseGraphFile({ ...parsed, label }, { schema }));
  }

  /** The plan hash of `<name>` (`automation-plan-hash.js`, imported on demand). */
  async _planHash(name) {
    assertName(name);
    const forms = resolveAutomationForms(this.dataRoot, name);
    if (!forms.hasModule && !forms.hasSplit) throw new AutomationError(`automation "${name}" not found`, 404);
    const { planHash } = await loadEngine();
    try {
      return planHash({ dataRoot: this.dataRoot, name });
    } catch (err) {
      throw new AutomationError(err.message, 422);
    }
  }

  _tasksDir() {
    return createWorkspaceContext(this.dataRoot).tasksDir;
  }

  /**
   * `GET /:name/arming`: the current plan hash and every task whose `Automation:`
   * names `<name>`, with the fields the When panel edits and whether each one's
   * `Approved Plan` equals that hash.
   */
  async arming(name) {
    const planHash = await this._planHash(name);
    const ctx = createWorkspaceContext(this.dataRoot);
    return readArming({ tasksDir: ctx.tasksDir, configDir: ctx.configDir, name, planHash });
  }

  /**
   * `PUT /:name/arming`: edit one arming task's fields (`task`) or create one
   * (`slug`). Never writes `Approved Plan`; refuses a task that names another
   * automation. See `automation-arming.js`.
   *
   * @param {string} name
   * @param {object} input `{task?, slug?, fields}`
   */
  async putArming(name, input) {
    const planHash = await this._planHash(name);
    const ctx = createWorkspaceContext(this.dataRoot);
    const { created, entry } = writeArming({
      tasksDir: ctx.tasksDir, configDir: ctx.configDir, name, planHash, input,
      onWritten: (task) => this.onTaskWritten(task),
    });
    return { ...entry, created, planHash };
  }

  /**
   * `GET /:name/plan`: what the automation WILL do -- the plan text, its hash, the
   * effective `uses`, and every CHANGE-ME `placeholders` still in a node's settings. A CHILD PROCESS (`plan-automation.js --json`), because
   * planning loads the author's `bodies.ts`, exactly as the bodies check does.
   */
  async plan(name) {
    assertName(name);
    const forms = resolveAutomationForms(this.dataRoot, name);
    if (!forms.hasModule && !forms.hasSplit) throw new AutomationError(`automation "${name}" not found`, 404);
    const verdict = await runPlanScript({ codeRoot: this.codeRoot, dataRoot: this.dataRoot, args: [name, '--json'] });
    if (!verdict.ok) throw new AutomationError(`the plan could not be produced: ${verdict.error}`, 422);
    return { text: verdict.text, hash: verdict.hash, uses: verdict.uses, placeholders: verdict.placeholders };
  }

  /**
   * `POST /:name/draft {description, model?}`: ask the model for a DRAFT graph. A
   * child process (`draft-automation.js --json`) because drafting imports the
   * TypeScript engine and runs the load check. NEVER WRITES: the client loads the
   * answer into its unsaved topology draft, and Save is the only write.
   * One draft per automation at a time (409): a draft is real model spend.
   *
   * @returns {Promise<{graph: object|null, problems: object[], costUsd: number, valid: boolean, effectiveUses: string[]|null, when: object|null, whenProblem: string|null}>}
   *   `graph` is the compiled flow-shaped graph (as `graph()` returns); null only when not valid.
   *   `effectiveUses` is what the candidate may do (the loader's own rule; null when it cannot be
   *   derived), `when` a validated start suggestion for an arming task (never armed here).
   */
  async draft(name, input) {
    assertName(name);
    if (!isPlainObject(input)) throw new AutomationError('the request body must be {description, model?}', 400);
    if (typeof input.description !== 'string' || input.description.trim() === '') {
      throw new AutomationError('"description" is required: say what the automation should do', 422);
    }
    if (input.description.length > DRAFT_DESCRIPTION_MAX) {
      throw new AutomationError(`"description" is ${input.description.length} characters; the limit is ${DRAFT_DESCRIPTION_MAX}`, 422);
    }
    if (input.model !== undefined && (typeof input.model !== 'string' || input.model.trim() === '')) {
      throw new AutomationError('"model" must be a non-empty string when given', 422);
    }
    const forms = resolveAutomationForms(this.dataRoot, name);
    if (!forms.hasModule && !forms.hasSplit) throw new AutomationError(`automation "${name}" not found`, 404);
    if (forms.hasModule) {
      throw new AutomationError(`"${name}" is a module automation (TypeScript); only a split automation can be drafted`, 422);
    }

    const key = `${this.dataRoot}|${name}`;
    if (DRAFT_JOBS.has(key)) throw new AutomationError(`a draft for "${name}" is already running`, 409);
    DRAFT_JOBS.add(key);
    try {
      const args = ['--import', 'tsx/esm', this.draftScript, name, input.description, '--json',
        ...(input.model ? [`--model=${input.model}`] : [])];
      const verdict = await runDraftScript({ codeRoot: this.codeRoot, dataRoot: this.dataRoot, args });
      if (verdict.ok === false) throw new AutomationError(`the draft could not be produced: ${verdict.error}`, 502);
      // COMPILED by the parser `GET /:name/graph` uses (`_splitGraph`), so the canvas gets the
      // same flow-shaped graph (edges with kind/port/inputPort) whether it read the file or
      // this draft. The child returns the raw document; it was parsed there already.
      const { parseGraphFile } = await loadEngine();
      const graph = verdict.document === null ? null : parseGraphFile(verdict.document, 'the drafted graph').graph;
      return {
        graph,
        problems: verdict.problems,
        costUsd: verdict.costUsd,
        valid: verdict.valid,
        effectiveUses: verdict.effectiveUses,
        when: verdict.when,
        whenProblem: verdict.whenProblem,
      };
    } finally {
      DRAFT_JOBS.delete(key);
    }
  }

  /**
   * `POST /:name/approve {task, hash?}`: write `Approved Plan: <current hash>` into
   * that arming task, through `plan-automation.js --approve` (the same code the CLI
   * runs). `hash`, when sent, is the hash the owner was SHOWN: a plan that changed
   * since is refused (409) rather than approved unread. A task that does not name
   * this automation is refused before anything runs.
   */
  async approve(name, input) {
    assertName(name);
    if (!isPlainObject(input)) throw new AutomationError('the request body must be {task, hash?}', 400);
    if (input.hash !== undefined && (typeof input.hash !== 'string' || !/^[0-9a-f]{64}$/.test(input.hash))) {
      throw new AutomationError('"hash" must be the 64-character plan hash you were shown', 400);
    }
    const forms = resolveAutomationForms(this.dataRoot, name);
    if (!forms.hasModule && !forms.hasSplit) throw new AutomationError(`automation "${name}" not found`, 404);
    const own = ownTask({ tasksDir: this._tasksDir(), name, taskName: input.task });
    const args = [name, '--json', `--approve=${own.task}`, ...(input.hash ? [`--expect-hash=${input.hash}`] : [])];
    const verdict = await runPlanScript({ codeRoot: this.codeRoot, dataRoot: this.dataRoot, args });
    if (!verdict.ok) {
      throw new AutomationError(verdict.error, verdict.code === 'PLAN_CHANGED' ? 409 : 422);
    }
    return { task: own.task, hash: verdict.approved.hash, changed: verdict.approved.changed, uses: verdict.uses };
  }

  /** `GET /:name/files?dir=` -- authored text files (see `automation-files.js`). */
  files(name, dir) {
    assertName(name);
    return listAutomationFiles({ forms: resolveAutomationForms(this.dataRoot, name), name, dir });
  }

  /** `GET /:name/file?path=` */
  file(name, rel) {
    assertName(name);
    return readAutomationFile({ forms: resolveAutomationForms(this.dataRoot, name), name, path: rel });
  }

  /** `PUT /:name/file {path, content, expectedMtimeMs?}` */
  writeFile(name, input) {
    assertName(name);
    return writeAutomationFile({ forms: resolveAutomationForms(this.dataRoot, name), name, input });
  }

  /** One run's directory, or a 400/404. */
  _runDir(name, runId) {
    assertName(name);
    if (typeof runId !== 'string' || !RUN_ID_RE.test(runId)) {
      throw new AutomationError(`"${runId}" is not a run id`, 400);
    }
    const hit = this._runDirs(name).find(({ dir, id }) => (id ?? path.basename(dir)) === runId);
    if (!hit) throw new AutomationError(`no run "${runId}" of automation "${name}"`, 404);
    return hit.dir;
  }

  /** `GET /:name/runs/:runId/files` -- every file in the run's folder, paths relative to it. */
  runFiles(name, runId) {
    return listRunFiles({ runDir: this._runDir(name, runId) });
  }

  /** `GET /:name/runs/:runId/file?path=` (and `work/*`) -- one of those files, ready to send. */
  runFile(name, runId, rel) {
    return resolveRunFile({ runDir: this._runDir(name, runId), rel });
  }

  /**
   * The graph a builder request asks about: the client's unsaved draft when it sent
   * one, else the saved graph. A draft goes through the SAME parser a save does, so
   * the engine only ever sees a well-formed `Graph`. Never written.
   */
  async _graphFor(name, draft) {
    if (draft === undefined || draft === null) return (await this.graph(name)).graph;
    if (!isPlainObject(draft) || !Array.isArray(draft.nodes) || !Array.isArray(draft.edges)) {
      throw new AutomationError('graph must be {nodes: [...], edges: [...]}', 400);
    }
    const { parseGraphFile } = await loadEngine();
    try {
      return parseGraphFile({
        id: name,
        label: typeof draft.label === 'string' && draft.label !== '' ? draft.label : name,
        uses: [],
        nodes: draft.nodes,
        edges: draft.edges,
      }, 'the draft graph').graph;
    } catch (err) {
      throw new AutomationError(err.message, 422);
    }
  }

  /**
   * `POST /:name/resolve {runId, nodeId, text, graph?}` -- what `text` would print for
   * node `nodeId`, against one recorded run's data (`automation-resolve.js`). An
   * unresolvable template is a normal `{ok: false}` answer; only a request that cannot
   * be answered at all is an error. Reads only.
   */
  async resolve(name, body) {
    assertName(name);
    if (!isPlainObject(body)) throw new AutomationError('the body must be a JSON object', 400);
    const { runId, nodeId, text } = body;
    if (typeof runId !== 'string' || !RUN_ID_RE.test(runId)) throw new AutomationError('runId must be a run id', 400);
    if (typeof nodeId !== 'string' || nodeId === '') throw new AutomationError('nodeId must be a node id', 400);
    if (typeof text !== 'string') throw new AutomationError('text must be a string', 400);
    if (text.length > MAX_RESOLVE_TEXT) {
      throw new AutomationError(`text is ${text.length} characters; the limit is ${MAX_RESOLVE_TEXT}`, 400);
    }
    // Only THIS automation's runs are searched, so another automation's run is a 404.
    const hit = this._runDirs(name).find(({ dir, id }) => (id ?? path.basename(dir)) === runId);
    if (!hit) throw new AutomationError(`no run "${runId}" of automation "${name}"`, 404);
    const graph = await this._graphFor(name, body.graph);
    return resolveInRun({ dataRoot: this.dataRoot, name, graph, runId, nodeId, text, hit, snapshotLoss });
  }

  /**
   * `POST /:name/references {graph?}` -- every `{{ }}` reference to another node's data,
   * located by the setting that holds it (`automation-references.js`). `problems` lists
   * templates with a syntax error, in which case `references` is partial.
   */
  async references(name, body) {
    assertName(name);
    if (body !== undefined && body !== null && !isPlainObject(body)) {
      throw new AutomationError('the body must be a JSON object', 400);
    }
    const graph = await this._graphFor(name, body?.graph);
    const { references, problems } = await referencesOf(name, graph);
    return { references, problems, partial: problems.length > 0 };
  }
}

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The document currently on disk, as raw JSON, or null when it is not parseable.
 *
 * RAW ON PURPOSE. The two things read off it -- `$schema` and `uses` -- are both
 * "what does the file say now" questions, and running them through
 * `parseGraphFile` would answer a different one: the parser DROPS a malformed
 * action into its problem list, so a broken declaration would come back looking
 * narrower than it is. A file that is not JSON at all declares nothing
 * recoverable, which is the fail-closed answer.
 */
function readDiskDocument(file) {
  let doc;
  try {
    doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
  return isPlainObject(doc) ? doc : null;
}

/** Run a supervisor-side pin call and re-throw its `PinError` as the service's own error. */
function asAutomationError(fn) {
  try {
    return fn();
  } catch (err) {
    if (err instanceof PinError) throw new AutomationError(err.message, err.status);
    throw err;
  }
}

function assertName(name) {
  try {
    return assertAutomationName(name);
  } catch (err) {
    throw new AutomationError(err.message, 400);
  }
}

function mtimeOf(file) {
  try {
    return fs.statSync(file).mtimeMs;
  } catch {
    return 0;
  }
}

/** A run's JSON file. An unparseable one is a 422 naming it, never a skipped run. */
function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    throw new AutomationError(`${file} could not be read: ${err.message}`, 422);
  }
}

/** Immediate subdirectories, or none when `dir` does not exist. */
function childDirs(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => path.join(dir, e.name));
}

/**
 * Spawn a repo script that needs the automation engine (TypeScript), pointed
 * at this data root. The one place that builds this exact process shape --
 * `scripts/<x>.js` run under `tsx/esm` from `codeRoot`, with `EXSECAI_DATA_DIR`
 * set so it resolves the same paths this service does -- shared by the
 * bodies/topology check and by a background preview, which is otherwise how
 * the two spawn calls would drift on an option neither reader would notice.
 */
function spawnDataRootScript(codeRoot, dataRoot, args) {
  return spawn(process.execPath, args, {
    cwd: codeRoot,
    env: { ...process.env, EXSECAI_DATA_DIR: dataRoot },
    windowsHide: true,
  });
}

/** How long the bodies check may take. Measured ~2s; a hang is a refusal, not a wait. */
const BODIES_CHECK_TIMEOUT_MS = 120_000;

/**
 * Run `scripts/check-automation-bodies.js` on a candidate file in a child
 * process and return its verdict. A child that cannot produce one -- it
 * crashed, timed out, or printed nothing parseable -- is a 500 naming why:
 * "could not check" must never read as "passed".
 */
function runBodiesCheck({ codeRoot, dataRoot, name, candidate, graph }) {
  const script = path.join(codeRoot, 'scripts', 'check-automation-bodies.js');
  const args = ['--import', 'tsx/esm', script, name];
  if (candidate) args.push(`--bodies=${candidate}`);
  if (graph) args.push(`--graph=${graph}`);
  return new Promise((resolve, reject) => {
    const child = spawnDataRootScript(codeRoot, dataRoot, args);
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    const timer = setTimeout(() => {
      child.kill();
      reject(new AutomationError(`the bodies check did not finish in ${BODIES_CHECK_TIMEOUT_MS / 1000}s. Nothing was written.`, 500));
    }, BODIES_CHECK_TIMEOUT_MS);
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(new AutomationError(`the bodies check could not start: ${err.message}. Nothing was written.`, 500));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      const line = stdout.trim().split('\n').pop() ?? '';
      let verdict;
      try {
        verdict = JSON.parse(line);
      } catch {
        return reject(new AutomationError(
          `the bodies check exited ${code} without a verdict. Nothing was written. ${stderr.slice(-400)}`, 500));
      }
      if (typeof verdict.error === 'string') {
        return reject(new AutomationError(`the bodies check could not run: ${verdict.error}. Nothing was written.`, 500));
      }
      if (typeof verdict.ok !== 'boolean' || !Array.isArray(verdict.problems)) {
        return reject(new AutomationError(`the bodies check answered an unknown shape. Nothing was written.`, 500));
      }
      resolve(verdict);
    });
  });
}

/**
 * Did the node SET or the EDGES change? Node kinds are guarded separately, and
 * config is not topology. Edges are compared with the parser's defaults applied,
 * so a terse `{from, to}` on disk equals its materialised form.
 */
function topologyChanged(diskNodes, diskEdges, graph) {
  const ids = (list) => list.map((n) => n.id).sort().join('\n');
  if (ids(diskNodes) !== ids(graph.nodes)) return true;
  const edgeKey = (e) => `${e.from}>${e.to}|${e.kind ?? 'main'}|${e.port ?? 0}|${e.inputPort ?? 0}`;
  const before = (Array.isArray(diskEdges) ? diskEdges.filter(isPlainObject) : []).map(edgeKey).sort().join('\n');
  return before !== graph.edges.map(edgeKey).sort().join('\n');
}

/**
 * Bodies whose node THIS save removed. Not an error -- the code is the author's
 * and the loader ignores it -- but a leftover the author should hear about once.
 */
function orphanedBodies(bodiesFile, diskNodes, graph) {
  if (!fs.existsSync(bodiesFile)) return [];
  const kept = new Set(graph.nodes.map((n) => n.id));
  const removed = new Set(diskNodes.map((n) => n.id).filter((id) => !kept.has(id)));
  return outlineBodies(fs.readFileSync(bodiesFile, 'utf8'), bodiesFile).bodies
    .filter((b) => removed.has(b.id))
    .map((b) => `bodies.ts still exports "${b.id}", whose node was removed. It no longer runs; delete it from the Code tab when you are sure.`);
}

const LAYOUT_DIRECTIONS = new Set(['DOWN', 'RIGHT']);

/**
 * Saved positions and direction, each null when not saved. A corrupt file is a 422, never ignored.
 *
 * Two shapes: `{version: 2, direction?, positions}`, and the original flat map of
 * positions. They cannot be confused: in the flat map every value is an `{x, y}`
 * object, so a numeric `version` is never a node.
 */
function readLayout(file) {
  if (!fs.existsSync(file)) return { positions: null, direction: null };
  const parsed = readJson(file);
  if (!isPlainObject(parsed)) throw new AutomationError(`${file} is not an object of positions`, 422);
  if (parsed.version !== 2) return { positions: parsed, direction: null };
  if (!isPlainObject(parsed.positions)) throw new AutomationError(`${file} has no positions object`, 422);
  if (parsed.direction !== undefined && !LAYOUT_DIRECTIONS.has(parsed.direction)) {
    throw new AutomationError(`${file} has an unknown direction ${JSON.stringify(parsed.direction)}`, 422);
  }
  return { positions: parsed.positions, direction: parsed.direction ?? null };
}

/** The ids whose node carries `config.agent`. */
function agentIds(nodes) {
  return nodes.filter((n) => isPlainObject(n?.config?.agent)).map((n) => n.id).sort().join('\n');
}

/** Did any node gain or lose `config.agent`? That changes which nodes need a body. */
function agentShapeChanged(diskNodes, graph) {
  return agentIds(diskNodes) !== agentIds(graph.nodes);
}

/**
 * Where a `node-outputs.json` snapshot is NOT the original value, or null. The
 * marks are `node-outputs.ts#snapshotValue`'s: a `[truncated N chars]` suffix,
 * a `$truncated` / `$truncatedKeys` count, a `$type` wrapper. A real payload
 * that happened to carry a `$type` key is refused too -- loudly, never wrongly.
 */
function snapshotLoss(value, at = 'event') {
  if (typeof value === 'string') {
    return /\n\[truncated \d+ chars\]$/.test(value) ? `${at} is a truncated string` : null;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      const found = snapshotLoss(value[i], `${at}[${i}]`);
      if (found) return found;
    }
    return null;
  }
  if (isPlainObject(value)) {
    if ('$truncated' in value) return `${at} is a truncation marker`;
    if ('$truncatedKeys' in value) return `${at} had keys dropped`;
    if ('$type' in value) return `${at} was a ${String(value.$type)}, recorded as a description`;
    for (const [k, v] of Object.entries(value)) {
      const found = snapshotLoss(v, `${at}.${k}`);
      if (found) return found;
    }
  }
  return null;
}

/**
 * `scripts/new-automation.js`, imported on demand: it imports the TypeScript graph
 * parser (and the loader), so a static import would put the automation subtree in
 * the server's boot path -- the same rule as `loadEngine`.
 */
async function loadNewAutomation() {
  try {
    return await import('../../../new-automation.js');
  } catch (err) {
    throw new AutomationError(
      'Creating an automation needs the automation engine (TypeScript). Start the server with ' +
      '`node --import tsx/esm scripts/dashboard/server/index.js`, as run_dashboard.bat does. ' +
      `Underlying error: ${err.message}`, 503);
  }
}

/** Drafts in flight, by `<dataRoot>|<name>`. In memory only. */
const DRAFT_JOBS = new Set();
/** A description travels as one argv element; Windows caps a command line near 32k. */
const DRAFT_DESCRIPTION_MAX = 8000;
/** Up to three model turns, each bounded at ten minutes by the llm runner, plus two load checks. */
const DRAFT_SCRIPT_TIMEOUT_MS = 35 * 60_000;

/**
 * Run `scripts/draft-automation.js --json` and return its ONE JSON line. A child
 * with no verdict is a 500 naming why; exit code 1 (a draft WITH problems) is a
 * verdict, not a failure.
 */
function runDraftScript({ codeRoot, dataRoot, args }) {
  return new Promise((resolve, reject) => {
    const child = spawnDataRootScript(codeRoot, dataRoot, args);
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    const timer = setTimeout(() => {
      child.kill();
      reject(new AutomationError(`the draft did not finish in ${DRAFT_SCRIPT_TIMEOUT_MS / 60_000} minutes`, 500));
    }, DRAFT_SCRIPT_TIMEOUT_MS);
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(new AutomationError(`the draft could not start: ${err.message}`, 500));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      let verdict;
      try {
        verdict = JSON.parse(stdout.trim().split('\n').pop() ?? '');
      } catch {
        return reject(new AutomationError(`the draft script exited ${code} without a verdict. ${stderr.slice(-400)}`, 500));
      }
      const usable = verdict?.ok === false ? typeof verdict.error === 'string'
        : Array.isArray(verdict?.problems) && 'document' in verdict && typeof verdict.valid === 'boolean' && Number.isFinite(verdict.costUsd)
          && (verdict.effectiveUses === null || (Array.isArray(verdict.effectiveUses) && verdict.effectiveUses.every((u) => typeof u === 'string')))
          && (verdict.when === null || (typeof verdict.when === 'object' && typeof verdict.when.kind === 'string'))
          && (verdict.whenProblem === null || typeof verdict.whenProblem === 'string');
      if (!usable) return reject(new AutomationError('the draft script answered an unknown shape', 500));
      resolve(verdict);
    });
  });
}

/** How long the plan script may take. Planning loads the author's module; a hang is a refusal. */
const PLAN_SCRIPT_TIMEOUT_MS = 120_000;

/**
 * Run `scripts/plan-automation.js` with `args` in a child process and return its
 * ONE JSON line. A child that cannot produce a verdict (crashed, timed out, printed
 * nothing parseable) is a 500 naming why: "could not plan" must never read as a plan.
 * An `{ok: false}` verdict is the CALLER's to map (it carries `error` and `code`).
 */
function runPlanScript({ codeRoot, dataRoot, args }) {
  const script = path.join(codeRoot, 'scripts', 'plan-automation.js');
  return new Promise((resolve, reject) => {
    const child = spawnDataRootScript(codeRoot, dataRoot, ['--import', 'tsx/esm', script, ...args]);
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    const timer = setTimeout(() => {
      child.kill();
      reject(new AutomationError(`the plan did not finish in ${PLAN_SCRIPT_TIMEOUT_MS / 1000}s`, 500));
    }, PLAN_SCRIPT_TIMEOUT_MS);
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(new AutomationError(`the plan could not start: ${err.message}`, 500));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      const line = stdout.trim().split('\n').pop() ?? '';
      let verdict;
      try {
        verdict = JSON.parse(line);
      } catch {
        return reject(new AutomationError(`the plan script exited ${code} without a verdict. ${stderr.slice(-400)}`, 500));
      }
      if (typeof verdict?.ok !== 'boolean') {
        return reject(new AutomationError('the plan script answered an unknown shape', 500));
      }
      resolve(verdict);
    });
  });
}

/** JSON with sorted keys, so two documents compare by content and not by key order. */
function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (isPlainObject(value)) {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${stableJson(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/**
 * Did the config or the `outputs` of any TYPED node that exists on disk change?
 * A typed node's settings are read by the HOST at load (`graphProblems`), so such a
 * save takes the same child-process load check a topology save takes -- which is
 * what refuses an unknown or missing setting and a wrong port list. Compared on the
 * RAW sent nodes against the raw disk nodes.
 */
function typedNodesChanged(diskNodes, sentNodes) {
  const disk = new Map(diskNodes.map((n) => [n.id, n]));
  return sentNodes.some((sent) => {
    if (!isPlainObject(sent) || typeof sent.type !== 'string') return false;
    const was = disk.get(sent.id);
    if (was === undefined) return false; // a NEW node is topology, checked already
    return stableJson({ config: was.config ?? null, outputs: was.outputs ?? null })
      !== stableJson({ config: sent.config ?? null, outputs: sent.outputs ?? null });
  });
}

/**
 * Whether any node's `retry` differs from the file's. Compared on the PARSED graph, so an
 * absent field and a cleared one are the same and only a real change takes the load check.
 */
function retryChanged(diskNodes, graph) {
  const disk = new Map(diskNodes.map((n) => [n.id, n]));
  return graph.nodes.some((n) => stableJson(disk.get(n.id)?.retry ?? null) !== stableJson(n.retry ?? null));
}

/** `- 2026-10-02 07:00 | Personal/priority-inbox.md | ok | 3 nodes | runs/<folder>/` */
const INDEX_LINE = /^- (\d{4}-\d{2}-\d{2} \d{2}:\d{2}) \| (.+?) \| (\S+) \| (.+?) \| runs\/([^/]+)\/$/;

/**
 * `runs/INDEX.md` as a map of run FOLDER name -> `{at, task, outcome, summary, nodes}`
 * (`summary` is the line's fourth column, "3 nodes"; `nodes` its count when that is
 * the form, else null). A line
 * that is not in the writer's format is a 422 naming it: the index is written by
 * `automation-run-folder.js#appendIndexLine`, so a line that does not parse means
 * that format changed or the file was hand-edited, and skipping it would make a run
 * quietly vanish from the panel.
 */
function readRunsIndex(file) {
  const rows = new Map();
  if (!fs.existsSync(file)) return rows;
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
  lines.forEach((line, i) => {
    if (line.trim() === '') return;
    const m = INDEX_LINE.exec(line);
    if (!m) throw new AutomationError(`${file} line ${i + 1} is not a run index line: ${line.slice(0, 120)}`, 422);
    rows.set(m[5], { at: m[1], task: m[2], outcome: m[3], summary: m[4], nodes: /^\d+ nodes$/.test(m[4]) ? Number(m[4].split(' ')[0]) : null });
  });
  return rows;
}

/**
 * The argv of `scripts/preview-automation.js` for one dashboard-started preview.
 * `--llm` and `--agents` each opt into spending money and are independent: a
 * preview that asked for model calls must not also start whole agent sessions.
 */
export function previewArgv(codeRoot, name, runId, opts, payloadFile) {
  // `--disable-warning`: the job log merges stdout and stderr, and Node's own
  // "SQLite is an experimental feature" notice otherwise lands in the owner's form.
  const args = ['--disable-warning=ExperimentalWarning', '--import', 'tsx/esm',
    path.join(codeRoot, 'scripts', 'preview-automation.js'), name, `--run-id=${runId}`];
  if (opts.until !== undefined) args.push(`--until=${opts.until}`);
  if (opts.account !== undefined) args.push(`--account=${opts.account}`);
  if (opts.llm === true) args.push('--llm');
  if (opts.agents === true) args.push('--agents');
  if (opts.pins === true) args.push('--pins');
  if (payloadFile !== undefined) args.push(`--payload=${payloadFile}`);
  return args;
}

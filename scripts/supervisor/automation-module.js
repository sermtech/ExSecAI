/**
 * The loader for a HAND-AUTHORED automation, in either of its two forms.
 *
 * ---------------------------------------------------------------------------
 * TWO FORMS, ONE ENGINE
 * ---------------------------------------------------------------------------
 *
 *   AUTOMATIONS/<name>.ts          the MODULE form. One TypeScript file holding
 *                                  the wiring and the bodies; the wiring is
 *                                  recovered by calling `build(caps)`.
 *   AUTOMATIONS/<name>/graph.json  the SPLIT form. Wiring and configuration as
 *   AUTOMATIONS/<name>/bodies.ts   data, bodies as real TypeScript beside it.
 *
 * Both compile to the same `Graph` and both are run by the same
 * `execute(workflow, bodies, ...)`, which has always taken the graph and the
 * bodies as two arguments. The split form exists so a CANVAS can edit an
 * automation: changing which model a node runs on is then a write to a JSON
 * file, where in the module form it would need a TypeScript parser, source spans
 * and a splice -- a parser, to change a setting.
 *
 * BOTH KEEP WORKING. The module form is not deprecated by the split one; an
 * automation whose wiring is genuinely computed cannot be expressed as finite
 * JSON, and saying so is more honest than a lint that refuses the common case.
 * Naming BOTH is refused, by the same rule and for the same reason the
 * `WORKFLOWS`/`AUTOMATIONS` collision is: a precedence rule would mean the file
 * you just edited is silently not the one that ran.
 *
 * Until this file existed, nothing in the repo could reach a declared automation.
 * `Type: automation` resolved `WORKFLOWS/<name>/workflow.json` and nothing else,
 * and the only entry into a `defineAutomation` module anywhere was a static
 * import from a test -- this codebase's most-repeated defect, a fully-built
 * capability sitting behind a missing control.
 *
 * ---------------------------------------------------------------------------
 * WHY HOST-SIDE
 * ---------------------------------------------------------------------------
 *
 * `scripts/automation/AGENTS.md` forbids that subtree importing from the rest of
 * `scripts/`, and a loader needs the data root, which only the host knows. So the
 * engine stays a library and the host does the reaching, exactly as
 * `workflow-graph-runner.js` does.
 *
 * ---------------------------------------------------------------------------
 * THE TWO SCAFFOLDING FILES, AND WHY THEY ARE GENERATED
 * ---------------------------------------------------------------------------
 *
 * A hand-authored `.ts` file in a SEPARATE data root cannot import the engine on
 * its own: there is no `node_modules` beside it to resolve a bare specifier, and
 * a relative path back to CODE_ROOT is wrong the moment the two roots differ (the
 * owner's do -- `D:\ExSecAI-Data` against the repo). Two generated files close
 * that, and both are rewritten on every load so neither can go stale:
 *
 *   AUTOMATIONS/package.json  `{"type":"module"}`. Measured: without it, tsx
 *                             treats a data-root `.ts` as CommonJS, `require()`s
 *                             the ESM engine and dies with ERR_REQUIRE_CYCLE_MODULE
 *                             -- an error naming a cycle that does not exist.
 *   AUTOMATIONS/engine.ts     re-exports the engine by ABSOLUTE file:// URL, which
 *                             is the one specifier form node accepts from anywhere.
 *
 * So an automation begins:
 *
 *   import { defineAutomation, workflow, step, trigger } from './engine.ts';
 *
 * The cost, stated plainly: a data-root automation is not covered by any
 * `tsconfig.json`, so it is transpiled but never typechecked. Errors surface as
 * runtime throws from `build`, before any node runs.
 */

import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';

import { agentBody, isAgentStep } from '../automation/src/host/agent-body.ts';
import { GRAPH_SCHEMA_FILE, parseGraphFile } from '../automation/src/graph/graph-file.ts';
import { findUnreachable, validateGraph } from '../automation/src/graph/schema.ts';
import { buildTypedBody, derivedActions, graphProblems } from '../automation/src/nodes/registry.ts';
import {
  AUTOMATION_EXT,
  ENGINE_SHIM,
  resolveAutomationForms,
  resolveAutomationSplitDir,
  resolveAutomationsDir,
} from '../core/automation-paths.js';
import { resolveWithin } from '../core/safe-path.js';
import { makeUpdateState } from './automation-node-env.js';
import { retryRefusals } from './automation-retry.js';

/**
 * WHERE AN AUTOMATION LIVES is `core/automation-paths.js` and re-exported here.
 *
 * It moved out on 2026-09-11 because the DASHBOARD needs it: this file
 * statically imports TypeScript, so importing it from a dashboard service would
 * put the automation subtree in the server's boot path -- the regression
 * `workflow-service.js#loadGraphRunner` exists to undo. Path arithmetic over two
 * strings has no business depending on a graph schema.
 *
 * Re-exported rather than moved-and-updated at 30 call sites: this is still the
 * name every importer knows, and the drift test that compares
 * `resolveAutomationsDir` against the DataContext keeps reading it from here.
 */
export {
  AUTOMATION_BODIES_FILE,
  AUTOMATION_EXT,
  AUTOMATION_GRAPH_FILE,
  ENGINE_SHIM,
  assertAutomationName,
  resolveAutomationForms,
  resolveAutomationModule,
  resolveAutomationSplitDir,
  resolveAutomationsDir,
} from '../core/automation-paths.js';

/**
 * Write the two generated files, unless their content already matches.
 *
 * Rewritten rather than seeded-once: they encode where CODE_ROOT is, so a
 * never-overwrite seeder would leave a moved installation with a shim pointing at
 * a directory that no longer exists. Content-compared first so an ordinary run
 * does no writes.
 *
 * @param {string} automationsDir
 * @param {string} codeRoot
 */
export function ensureAutomationScaffold(automationsDir, codeRoot) {
  fs.mkdirSync(automationsDir, { recursive: true });

  const graphDir = path.join(codeRoot, 'scripts', 'automation', 'src', 'graph');
  const url = (file) => JSON.stringify(pathToFileURL(path.join(graphDir, file)).href);
  const shim = [
    '// GENERATED by scripts/supervisor/automation-module.js on every automation run.',
    '// Edits are overwritten. It re-exports the graph engine by absolute file URL',
    '// because a data root has no node_modules to resolve a bare specifier from.',
    `export * from ${url('authoring.ts')};`,
    `export * from ${url('define.ts')};`,
    `export * from ${url('library.ts')};`,
    '',
  ].join('\n');

  writeIfChanged(path.join(automationsDir, `${ENGINE_SHIM}${AUTOMATION_EXT}`), shim);
  // Without this, tsx loads a data-root .ts as CommonJS and the ESM engine import
  // dies with ERR_REQUIRE_CYCLE_MODULE.
  writeIfChanged(path.join(automationsDir, 'package.json'), `${JSON.stringify({ type: 'module' }, null, 2)}\n`);

  // THE JSON SCHEMA, COPIED rather than referenced by URL. It is what a split
  // automation's `graph.json` points `$schema` at, and it is the whole answer to
  // "the wiring loses TypeScript's types": VS Code and the dashboard's Monaco
  // both give completion, enum validation and inline errors from it. A copy,
  // because a data root may be on another drive and a relative path back to
  // CODE_ROOT would be wrong the moment the two roots differ -- the same reason
  // `engine.ts` is generated rather than imported.
  //
  // Its source is resolved from THIS FILE, not from `codeRoot`. The schema ships
  // beside the engine, so "where is the schema" has one answer and this function
  // cannot be handed a root that makes it throw -- unlike the shim, whose whole
  // job is to encode the caller's `codeRoot`.
  writeIfChanged(path.join(automationsDir, GRAPH_SCHEMA_FILE), fs.readFileSync(SHIPPED_GRAPH_SCHEMA, 'utf8'));
}

/** The JSON Schema as shipped, beside the engine it describes. */
const SHIPPED_GRAPH_SCHEMA = path.resolve(
  import.meta.dirname, '..', 'automation', 'schema', GRAPH_SCHEMA_FILE,
);

function writeIfChanged(file, content) {
  if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === content) return;
  fs.writeFileSync(file, content, 'utf8');
}

/**
 * A live ES module import that HONOURS AN EDIT.
 *
 * Node caches a module per URL, for the life of the process. That is invisible to
 * `supervisor.js`, which is spawned per task and exits -- and fatal to the
 * dashboard, which is long-lived: once it has loaded `bodies.ts`, every later
 * run of that automation would get the bytes from whenever it first looked,
 * silently, so an author would edit a body, save, re-run and watch the old one
 * execute. Keying the query on the file's mtime makes an edit a different URL
 * and leaves an untouched file on its cached copy.
 *
 * @param {string} file
 */
async function importFresh(file) {
  // `pathToFileURL` is REQUIRED, not tidiness: node reads a bare Windows path as
  // a specifier with a "c:" scheme. Same call as `graph/roundtrip.ts:41`.
  const url = pathToFileURL(file);
  url.searchParams.set('v', String(fs.statSync(file).mtimeMs));
  return import(url.href);
}

/**
 * Load an automation in whichever form it exists, and REFUSE a graph that could
 * not run.
 *
 * Reachability is checked here and nowhere else in production. `findUnreachable`
 * has been test-only since it was written, so a graph with no trigger at all --
 * or with a node nothing feeds, the real defect it was built to catch in the
 * owner's most-executed workflow -- passes `validateGraph` clean and executes as
 * a long list of `blocked`. A loader is exactly where an unrunnable automation
 * should be refused, because it is the last moment before anything happens.
 *
 * `makeCaps` is a FUNCTION of the definition, not a ready-made object, because
 * the capabilities depend on what the automation declares: `uses` is only
 * knowable after the file has been read, and the host's wrapper refuses any
 * command outside it. A caps object built beforehand could not be held to the
 * automation's own declaration.
 *
 * `bodies` is returned SEPARATELY from `workflow` because that is the argument
 * `execute` already takes. The module form returns an empty map -- its bodies
 * ride inside `workflow.decls` -- and the split form returns the factory's
 * result plus any host-built agent bodies.
 *
 * @param {object} args
 * @param {string} args.dataRoot
 * @param {string} args.codeRoot
 * @param {string} args.name
 * @param {(definition: object) => object} args.makeCaps - built once the automation is known
 * @param {object} args.nodeEnv - REQUIRED: `{ runDir, timeZone, now, previous?, onRunSuccess, llmBackend }`,
 *   what a typed node's body needs at run time (see `automation-node-env.js`). Required rather
 *   than defaulted because each caller decides what `onRunSuccess` means: a live run executes
 *   the callbacks after success, a preview never does. A default would pick one for them.
 * @returns {Promise<{ workflow: object, bodies: object, definition: object, file: string }>}
 */
export async function loadAutomation({ dataRoot, codeRoot, name, makeCaps, nodeEnv }) {
  assertNodeEnv(nodeEnv);
  const forms = resolveAutomationForms(dataRoot, name);

  if (forms.hasModule && forms.hasSplit) {
    throw new Error(
      `automation "${name}" exists in BOTH forms: ${forms.modulePath} and ${forms.graphFile}. ` +
      'Refusing rather than picking one -- a precedence rule would mean the file you just ' +
      'edited is silently not the one that ran. Delete or rename one.',
    );
  }
  if (!forms.hasModule && !forms.hasSplit) {
    throw new Error(
      `automation "${name}" has no definition: neither ${forms.modulePath} nor ${forms.graphFile} exists.`,
    );
  }

  ensureAutomationScaffold(resolveAutomationsDir(dataRoot), codeRoot);

  const loaded = forms.hasSplit
    ? await loadSplitAutomation(name, forms, makeCaps, nodeEnv, dataRoot)
    : await loadModuleAutomation(name, forms.modulePath, makeCaps);

  assertRunnable(name, loaded.workflow.graph);
  return loaded;
}

/** The caller's half of the node environment, checked at the door so a typed node never meets a missing clock mid-run. */
function assertNodeEnv(nodeEnv) {
  const need = (ok, what) => {
    if (!ok) throw new Error(`loadAutomation needs nodeEnv.${what} (see scripts/supervisor/automation-node-env.js#createNodeEnv)`);
  };
  need(nodeEnv && typeof nodeEnv === 'object', '{ runDir, timeZone, now, onRunSuccess, llmBackend }');
  need(typeof nodeEnv.runDir === 'string' && nodeEnv.runDir.length > 0, 'runDir (a data-root-relative folder)');
  need(typeof nodeEnv.timeZone === 'string' && nodeEnv.timeZone.length > 0, 'timeZone (an IANA zone)');
  need(typeof nodeEnv.now === 'function', 'now (a function returning a Date)');
  need(typeof nodeEnv.onRunSuccess === 'function', 'onRunSuccess (a function taking a callback)');
  need(typeof nodeEnv.llmBackend === 'string' && nodeEnv.llmBackend.length > 0, 'llmBackend (the backend caps.llm runs on)');
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: nodeEnv.timeZone });
  } catch {
    throw new Error(`loadAutomation: nodeEnv.timeZone "${nodeEnv.timeZone}" is not a valid IANA time zone`);
  }
}

/** `AUTOMATIONS/<name>.ts` -- wiring and bodies in one file, recovered by `build(caps)`. */
async function loadModuleAutomation(name, file, makeCaps) {
  const module = await importFresh(file);
  const definition = module.default;
  if (!definition || typeof definition.build !== 'function') {
    throw new Error(
      `${file} does not default-export an automation. Expected ` +
      '`export default defineAutomation({ id, label, build })`.',
    );
  }
  if (definition.id !== name) {
    throw new Error(
      `${file} declares id "${definition.id}" but is named "${name}". The file name is how a ` +
      'task reaches it, so the two must agree.',
    );
  }

  // CAPS AFTER THE IMPORT, built from what this module declares.
  const workflow = definition.build(makeCaps(definition));
  if (!workflow || !workflow.graph) {
    throw new Error(`automation "${name}" build() did not return a workflow(...) result.`);
  }
  return { workflow, bodies: {}, definition, file };
}

/**
 * A split automation's EFFECTIVE `uses`: what the file declares plus what its typed
 * nodes perform. ONE definition, because the loader enforces it and the plan hash
 * (`automation-plan-hash.js`) approves it -- two computations would let the hash
 * cover a list the capability wrappers do not enforce.
 *
 * @param {{ uses: readonly string[], graph: object }} parsed - a `parseGraphFile` result
 * @param {string} llmBackend
 */
export function effectiveUses(parsed, llmBackend) {
  const derived = derivedActions(parsed.graph, llmBackend);
  return derived.length === 0 ? parsed.uses : [...new Set([...(parsed.uses ?? []), ...derived])];
}

/**
 * `AUTOMATIONS/<name>/` -- `graph.json` plus `bodies.ts`.
 *
 * THE GRAPH IS READ FIRST AND `bodies.ts` IS NEVER CONSULTED ABOUT WIRING. That
 * asymmetry is the format: the canvas owns `graph.json` and may rewrite it, the
 * author owns `bodies.ts` and nothing rewrites it, and a body that disagrees with
 * the graph loses.
 */
async function loadSplitAutomation(name, forms, makeCaps, nodeEnv, dataRoot) {
  let doc;
  try {
    doc = JSON.parse(fs.readFileSync(forms.graphFile, 'utf8'));
  } catch (err) {
    throw new Error(`automation "${name}": ${forms.graphFile} is not readable JSON -- ${err.message}`);
  }

  const parsed = parseGraphFile(doc, forms.graphFile);
  if (parsed.id !== name) {
    throw new Error(
      `${forms.graphFile} declares id "${parsed.id}" but sits in a directory named "${name}". ` +
      'The directory name is how a task reaches it, so the two must agree.',
    );
  }

  // TYPED NODES ARE CHECKED BEFORE ANYTHING IS BUILT: unknown type, bad settings,
  // a reference to a node that does not exist or has not run yet. Every one of
  // these is knowable from the file, and each would otherwise surface mid-run.
  const problems = graphProblems(name, parsed.graph, nodeEnv.llmBackend);
  if (problems.length > 0) {
    throw new Error(
      `automation "${name}" has ${problems.length} problem(s) in its typed nodes:\n  ${problems.join('\n  ')}`,
    );
  }

  // EFFECTIVE `uses` = what the file declares + what its typed nodes perform,
  // computed BEFORE `makeCaps` so the capability wrappers enforce it and the plan
  // prints it. Computing it after would let a canvas-added node act outside the
  // declaration the plan showed. With no typed node nothing is added, so an
  // existing automation's `uses` (including its absence) is untouched.
  const uses = effectiveUses(parsed, nodeEnv.llmBackend);

  // The same shape `defineAutomation` produces, minus `build` -- `declaredActions`
  // and the plan renderer read `uses` and `id`, and neither cares which form the
  // automation came in.
  const definition = { id: parsed.id, label: parsed.label, uses };
  const caps = makeCaps(definition);
  const env = {
    ...nodeEnv,
    caps,
    automationDir: path.relative(dataRoot, resolveAutomationSplitDir(dataRoot, name)).replaceAll('\\', '/'),
    // One serialized state queue per run (this function runs once per run), and the
    // data-root containment rule handed in as a function because the automation
    // subtree may not import `scripts/core`.
    updateState: makeUpdateState(caps.state),
    resolveDataPath: (relPath) => resolveWithin(dataRoot, relPath),
  };

  const bodies = {};
  if (fs.existsSync(forms.bodiesFile)) {
    const module = await importFresh(forms.bodiesFile);
    const factory = module.default;
    if (typeof factory !== 'function') {
      throw new Error(
        `${forms.bodiesFile} does not default-export a factory. Expected ` +
        '`export default (caps) => ({ <nodeId>: async (ctx) => ... })`.',
      );
    }
    // CALLED ONCE PER RUN with this run's capabilities, exactly as `build(caps)`
    // is and for exactly the same reason: node caches a module per URL, so a
    // capability held in module state would be shared by two concurrent runs.
    const produced = factory(caps);
    if (!produced || typeof produced !== 'object') {
      throw new Error(`${forms.bodiesFile} factory returned ${typeof produced}; expected an object of bodies.`);
    }
    for (const [id, body] of Object.entries(produced)) {
      if (typeof body !== 'function') {
        throw new Error(`${forms.bodiesFile} exports a non-function body for "${id}".`);
      }
      bodies[id] = body;
    }
  }

  attachConfigBodies(name, parsed.graph, bodies, caps, forms, env);

  return {
    workflow: { id: parsed.id, label: parsed.label, decls: [], graph: parsed.graph },
    bodies,
    definition,
    file: forms.graphFile,
  };
}

/**
 * Give every node that needs a body one, and refuse the two ways it can go wrong.
 *
 * A TYPED NODE (`node.type`, see `automation/src/nodes/registry.ts`) is built the
 * same way from the same source of truth, its own config.
 *
 * A CONFIG-DECLARED AGENT STEP gets its body from the host, built from the node's
 * own settings -- which is what makes the model, the harness and the access tier
 * editable without touching code. This is the same arrangement
 * `workflow-graph-runner.js` has used for a workflow branch since the fold:
 * `ralphBody(branch, ...)` is built from `workflow.json`, not written by hand.
 *
 * A STEP WITH NO BODY AT ALL IS REFUSED. `execute` runs a body-less `step` as a
 * pass-through, so a graph that named five steps and shipped no `bodies.ts`
 * would complete, report every node `ok`, and have done nothing -- the
 * silent-green failure this codebase keeps rediscovering. `branch` and `loop`
 * already throw at runtime; refusing them here moves that from mid-run to load.
 *
 * `merge`, `trigger`, `wait`, `note`, `attachment` and `subgraph` are exempt
 * because a body-less one is meaningful: a merge fans in, a subgraph runs its
 * nested graph, and the rest carry no work.
 */
const BODY_REQUIRED_KINDS = new Set(['step', 'branch', 'loop']);

function attachConfigBodies(name, graph, bodies, caps, forms, env) {
  // REPEAT-SAFETY, FIRST: `bodies` still holds only what `bodies.ts` supplied, which
  // is exactly what "its code is invisible to the host" needs to see. A `retry` on a
  // node that writes, sends or runs unknown code is refused here at load, by name,
  // so the plan command, the bodies check and the dashboard all stop on it too.
  const unsafeRetries = retryRefusals(graph, { llmBackend: env.llmBackend, hasBody: (id) => Boolean(bodies[id]) });
  if (unsafeRetries.length > 0) {
    throw new Error(`automation "${name}" has ${unsafeRetries.length} retry refusal(s):\n  ${unsafeRetries.join('\n  ')}`);
  }
  const missing = [];
  for (const node of graph.nodes) {
    // A TYPED NODE gets its body from the registry, built from its settings --
    // the agent-step arrangement below, generalised. Refused when `bodies.ts`
    // also has one, for the same reason: which would run is ambiguous.
    if (node.type !== undefined) {
      if (bodies[node.id]) {
        throw new Error(
          `automation "${name}": node "${node.id}" has type "${node.type}" AND a body in ` +
          `${forms.bodiesFile}. Which one runs would be ambiguous -- a node is either typed ` +
          'and configured on the graph, or untyped and written in code, never both.',
        );
      }
      bodies[node.id] = buildTypedBody(node, graph, env);
      continue;
    }
    if (isAgentStep(node)) {
      if (bodies[node.id]) {
        throw new Error(
          `automation "${name}": node "${node.id}" declares config.agent AND has a body in ` +
          `${forms.bodiesFile}. Which one runs would be ambiguous -- an agent step is either ` +
          'configured on the graph or written in code, never both.',
        );
      }
      // THROWS BY NAME on a missing harness, an unknown access tier or an absent
      // prompt, here rather than at 04:00 down an error edge.
      bodies[node.id] = agentBody(node, graph, caps.agent, env);
      continue;
    }
    if (!bodies[node.id] && BODY_REQUIRED_KINDS.has(node.kind)) missing.push(`"${node.id}" (${node.kind})`);
  }
  if (missing.length > 0) {
    throw new Error(
      `automation "${name}" has ${missing.length} node(s) with no body: ${missing.join(', ')}. ` +
      `Export one per node id from ${forms.bodiesFile}, or give the node a config.agent block. ` +
      'A step with no body runs as a pass-through and reports success, which is worse than stopping.',
    );
  }
}

function assertRunnable(name, graph) {
  const problems = validateGraph(graph);
  if (problems.length > 0) {
    throw new Error(`automation "${name}" is not well formed:\n  ${problems.join('\n  ')}`);
  }
  const unreachable = findUnreachable(graph);
  if (unreachable.length > 0) {
    throw new Error(
      `automation "${name}" has ${unreachable.length} node(s) no trigger can reach: ` +
      `${unreachable.map((id) => `"${id}"`).join(', ')}. ` +
      'A graph with nothing to start it would run as a list of blocked nodes and report success.',
    );
  }
}

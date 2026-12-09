/**
 * automation-resolve.js -- `POST /api/automations/:name/resolve`: what a template
 * would print for one node, against the data one recorded run really produced.
 *
 * ---------------------------------------------------------------------------
 * ONE RESOLVER
 * ---------------------------------------------------------------------------
 *
 * The answer comes from the engine's own `resolveTemplate` (`nodes/template.ts`),
 * imported on demand like `loadEngine` in `automation-service.js` (a static import
 * would put TypeScript in the server's boot path). This file builds the SCOPE the
 * executor would have built -- `scopeFor`'s rule: `nodes` holds the recorded
 * outputs of the node's ANCESTORS only -- and nothing else. It never runs a body,
 * calls a capability or writes: the only I/O is reading the run's two JSON files
 * and any `file "x"` the template names.
 *
 * An unresolvable template is a NORMAL answer (`ok: false`), because a half-typed
 * `{{ triage.sum` is the ordinary state of a text box. HTTP errors are for a
 * request that cannot be answered at all (bad body, unknown node or run, a run
 * recorded before outputs were captured).
 *
 * ---------------------------------------------------------------------------
 * WHY THE PRE-CHECKS
 * ---------------------------------------------------------------------------
 *
 * The resolver's own message for a node that was blocked in the run would be
 * "no output from node X", which is true and useless. Each reference is looked at
 * first, so the caller hears "`triage` was blocked in this run" (`no-data`), or
 * that the value cannot exist in any recording (`unavailable`: `item`, a
 * `previous` with no earlier run). Errors of the TEMPLATE itself -- syntax, a
 * missing key, a node that does not exist or is not upstream, a refused file
 * path -- keep the resolver's own words (`template`).
 *
 * A recorded output is a SNAPSHOT (`run/node-outputs.ts#snapshotValue`): long
 * strings, long arrays and non-JSON values are cut and marked. A resolution that
 * touched a marked value is flagged `approximate` so a truncated email body never
 * masquerades as the real thing. `previous` outputs are snapshots too.
 */

import fs from 'fs';
import path from 'path';

import { PathEscapeError, resolveWithin } from '../../../core/safe-path.js';
import { resolveAutomationSplitDir } from '../../../core/automation-paths.js';
import { dataRootRelative, systemTimeZone } from '../../../supervisor/automation-node-env.js';
import { readPreviousOutputs } from '../../../supervisor/automation-run-folder.js';
import { AutomationError } from './automation-error.js';

/** The longest template text accepted. */
export const MAX_RESOLVE_TEXT = 20_000;
/** How much of a resolved value is printed in `rendered`. */
const RENDER_CAP = 4000;
/** A resolved value bigger than this (as JSON) is not sent back in `value`. */
const VALUE_CAP = 200_000;
/** The biggest `file "x"` that is read for a resolution (the authored-file cap). */
const FILE_CAP = 1024 * 1024;

async function loadEngine() {
  try {
    const [template, paths, execute] = await Promise.all([
      import('../../../automation/src/nodes/template.ts'),
      import('../../../automation/src/nodes/paths.ts'),
      import('../../../automation/src/run/execute.ts'),
    ]);
    return {
      resolveTemplate: template.resolveTemplate,
      referencesIn: template.referencesIn,
      TemplateError: template.TemplateError,
      formatReference: (await import('../../../automation/src/nodes/registry.ts')).formatReference,
      readPath: paths.readPath,
      graphAncestry: execute.graphAncestry,
    };
  } catch (err) {
    throw new AutomationError(
      'Resolving a template needs the automation engine (TypeScript). Start the server with ' +
      '`node --import tsx/esm scripts/dashboard/server/index.js`, as run_dashboard.bat does. ' +
      `(${err.message})`, 503);
  }
}

const isPlain = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

/** The value at `segments` inside `value`, or `undefined` when the path does not walk. */
function walk(value, segments) {
  let at = value;
  for (const seg of segments) {
    if (Array.isArray(at) && typeof seg === 'number') at = at[seg];
    else if (isPlain(at) && Object.hasOwn(at, seg)) at = at[seg];
    else return undefined;
  }
  return at;
}

/**
 * @param {object} args
 * @param {string} args.dataRoot
 * @param {string} args.name - the automation
 * @param {object} args.graph - engine Graph (saved or the client's draft)
 * @param {string} args.runId
 * @param {string} args.nodeId - the node whose setting holds `text`
 * @param {string} args.text
 * @param {{dir: string, source: 'live'|'preview', account?: string|null}} args.hit - a run of THIS automation
 * @param {(value: unknown) => string|null} args.snapshotLoss
 */
export async function resolveInRun({ dataRoot, name, graph, runId, nodeId, text, hit, snapshotLoss }) {
  const engine = await loadEngine();
  const node = graph.nodes.find((n) => n.id === nodeId);
  if (!node) throw new AutomationError(`automation "${name}" has no node "${nodeId}"`, 404);

  const outputsFile = path.join(hit.dir, 'node-outputs.json');
  if (!fs.existsSync(outputsFile)) {
    throw new AutomationError(
      'this run recorded no node outputs (it predates them), so there is nothing to resolve against. ' +
      'Pick a newer run.', 422);
  }
  const recorded = readJson(outputsFile).nodes ?? {};
  const record = readJson(path.join(hit.dir, 'run-record.json'));
  const now = new Date(record.startedAt);
  if (Number.isNaN(now.getTime())) {
    throw new AutomationError('this run\'s record has no usable startedAt, so "now" cannot be fixed', 422);
  }

  let ancestry;
  try {
    ancestry = engine.graphAncestry(name, graph);
  } catch (err) {
    throw new AutomationError(err.message, 422);
  }
  const ancestors = ancestry.ancestors.get(nodeId) ?? [];
  const loopOf = ancestry.loopOf.get(nodeId) ?? null;

  const base = { source: hit.source, runId };
  const source = hit.source;
  const triggerNodeId = graph.nodes.find((n) => n.kind === 'trigger')?.id ?? null;

  let refs;
  try {
    refs = engine.referencesIn(text);
  } catch (err) {
    if (err instanceof engine.TemplateError) {
      return { ok: false, error: { kind: 'template', message: err.message }, refs: [], ...base };
    }
    throw err;
  }
  const refsOut = refs.map((r) => ({
    expr: engine.formatReference(r),
    from: r.root === 'node' || r.root === 'previous' ? r.nodeId
      : r.root === 'trigger' ? triggerNodeId
        : r.root === 'item' ? loopOf : null,
    root: r.root,
  }));
  const fail = (kind, message, extra = {}) => ({ ok: false, error: { kind, message, ...extra }, refs: refsOut, ...base });

  // ---- the scope the executor would have built ---------------------------------
  const outputOf = (id) => {
    const entry = recorded[id];
    return entry && entry.outcome === 'ok' && Object.hasOwn(entry, 'output') ? { output: entry.output } : null;
  };
  const nodes = {};
  for (const id of ancestors) {
    const got = outputOf(id);
    if (got) nodes[id] = got.output;
  }
  const triggerIds = graph.nodes.filter((n) => n.kind === 'trigger').map((n) => n.id);
  const trigger = triggerIds.map(outputOf).find((got) => got !== null);

  const automationDir = path.relative(dataRoot, resolveAutomationSplitDir(dataRoot, name)).replaceAll('\\', '/');
  const runDir = dataRootRelative(dataRoot, hit.dir);
  let previous;
  let previousLoaded = false;
  const files = {};
  /** The snapshot values the references touched, for `approximate`. */
  const touched = [];

  for (const ref of refs) {
    const expr = engine.formatReference(ref);
    if (ref.root === 'node') {
      const id = ref.nodeId;
      if (!graph.nodes.some((n) => n.id === id)) {
        return fail('template', `${expr}: node "${id}" does not exist (nodes: ${graph.nodes.map((n) => n.id).join(', ')})`, { node: id });
      }
      if (!ancestors.includes(id)) {
        return fail('template', `${expr}: "${id}" is not upstream of "${nodeId}", so its output is not available there`, { node: id });
      }
      const got = outputOf(id);
      if (!got) {
        const status = recorded[id]?.outcome ?? null;
        const why = status === null ? 'has no recorded output in this run (it did not run, or the run predates its recording)'
          : `was ${status} in this run`;
        return fail('no-data', `${expr}: "${id}" ${why}`, { node: id, ...(status ? { status } : {}) });
      }
      touched.push(walk(got.output, ref.path) ?? got.output);
    } else if (ref.root === 'trigger') {
      if (!trigger) return fail('no-data', `${expr}: the trigger recorded no event in this run`, triggerNodeId ? { node: triggerNodeId } : {});
      touched.push(walk(trigger.output, ref.path) ?? trigger.output);
    } else if (ref.root === 'item') {
      return fail('unavailable', `${expr}: {{ item }} exists only while a loop runs, and the current item is not recorded`);
    } else if (ref.root === 'previous') {
      if (!previousLoaded) {
        previousLoaded = true;
        if (source === 'live') {
          const slot = fs.existsSync(path.join(hit.dir, 'run.json')) ? readJson(path.join(hit.dir, 'run.json')).slot : null;
          previous = slot ? readPreviousOutputs({ dataRoot, name, slot }) : undefined;
        }
      }
      if (previous === undefined) {
        return fail('unavailable', source === 'preview'
          ? `${expr}: a preview has no previous run`
          : `${expr}: there is no earlier successful run in this slot to read`);
      }
      if (Object.hasOwn(previous, ref.nodeId)) touched.push(walk(previous[ref.nodeId], ref.path) ?? previous[ref.nodeId]);
    } else if (ref.root === 'file') {
      if (Object.hasOwn(files, ref.file)) continue;
      let target;
      try {
        // The engine's own path rule: automation-relative, or "/x" data-root read-only, with
        // dot segments and ssl/ refused as SECRETS.
        target = engine.readPath({ runDir, automationDir }, ref.file, `file "${ref.file}"`);
      } catch (err) {
        return fail('template', err.message);
      }
      let abs;
      try {
        abs = resolveWithin(dataRoot, target);
      } catch (err) {
        if (err instanceof PathEscapeError) return fail('template', `file "${ref.file}": ${err.message}`);
        throw err;
      }
      let stat;
      try {
        stat = fs.statSync(abs);
      } catch (err) {
        return fail('no-data', `file "${ref.file}" could not be read: ${err.code === 'ENOENT' ? 'no such file' : err.code ?? err.message}`);
      }
      if (!stat.isFile() || stat.size > FILE_CAP) {
        return fail('no-data', `file "${ref.file}" ${stat.isFile() ? `is ${stat.size} bytes, over the ${FILE_CAP} byte limit` : 'is not a file'}`);
      }
      files[ref.file] = fs.readFileSync(abs, 'utf8');
    }
  }

  const scope = {
    trigger: trigger?.output,
    nodes,
    ...(previous ? { previous } : {}),
    now,
    timeZone: systemTimeZone(),
    files,
    account: hit.account ?? null,
    paths: { run: runDir, automation: automationDir },
  };

  let value;
  try {
    value = engine.resolveTemplate(text, scope);
  } catch (err) {
    if (err instanceof engine.TemplateError) return fail('template', err.message);
    throw err;
  }

  const approximate = touched.some((v) => snapshotLoss(v) !== null);
  const json = value === undefined ? undefined : JSON.stringify(value, null, 2);
  const full = typeof value === 'string' ? value : (json ?? 'undefined');
  const cutNotes = [];
  let rendered = full;
  if (full.length > RENDER_CAP) {
    rendered = full.slice(0, RENDER_CAP);
    cutNotes.push(`showing ${RENDER_CAP} of ${full.length} characters`);
  }
  let sent = value === undefined ? null : value;
  if (json !== undefined && json.length > VALUE_CAP) {
    sent = null;
    cutNotes.push(`the value (${json.length} characters as JSON) is too large to send`);
  }
  return {
    ok: true,
    value: sent,
    rendered,
    approximate,
    ...(cutNotes.length > 0 ? { cut: cutNotes.join('; ') } : {}),
    refs: refsOut,
    ...base,
  };
}

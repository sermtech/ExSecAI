/**
 * PINNED NODE OUTPUTS, FOR PREVIEWS ONLY (n8n's "pin data", Slice F2).
 *
 * A pin says: "in a PREVIEW, do not run this node; hand its successors this
 * value instead." It exists so a slow or costly node (a Gmail search, a model
 * call) is paid for once while a later node is being tested.
 *
 * WHERE IT LIVES, AND WHY THERE. `AUTOMATIONS/.previews/<name>/pins.json`, beside
 * the preview run folders. NOT `graph.json`: n8n keeps pinData in the workflow,
 * so a pin rides every Save, and a pinned value would then be part of what the
 * owner approves. NOT the plan hash's inputs: the hash covers the automation's
 * own definition, and this file is outside it, so pinning never invalidates an
 * approval. NOT the state folder: a pin is not a cursor.
 *
 * WHO READS IT: `scripts/preview-automation.js` (only with `--pins`) and the
 * dashboard's pin endpoints (so it imports no TypeScript: the dashboard server
 * loads it statically under plain node). The live run path (`automation-task.js`, the
 * executor) does not import this module, and `test/automation-pins.test.js`
 * proves a live run with a `pins.json` beside it still calls every body.
 *
 * FILE SHAPE: `{"pins": {"<nodeId>": {"value": <json>, "source": {"runId": "..."} | null,
 * "pinnedAt": "<iso>"}}}`. `source` is where the value came from (a recorded
 * run) or null when it was typed by hand.
 */

import fs from 'node:fs';
import path from 'node:path';

import { resolveAutomationPreviewsDir } from '../core/automation-paths.js';
import { atomicWrite } from '../core/file-ops.js';

export const PINS_FILE = 'pins.json';

/**
 * Kinds whose output is not one value. A branch's output is a PORT choice plus a
 * payload, a loop's is a stream of items, a subgraph's is a nested run; a single
 * pinned value cannot say which port fires or what each iteration saw. n8n
 * restricts pinning to a single main output for the same reason.
 */
export const UNPINNABLE_KINDS = Object.freeze(['branch', 'loop', 'subgraph']);

/** A pinned value is read whole into the preview process; bound it. */
export const MAX_PIN_BYTES = 1_000_000;

export class PinError extends Error {
  constructor(message, status = 422) {
    super(message);
    this.name = 'PinError';
    this.status = status;
  }
}

export function pinsFile(dataRoot, name) {
  return path.join(resolveAutomationPreviewsDir(dataRoot, name), PINS_FILE);
}

/** `{nodeId: {value, source, pinnedAt}}`; `{}` when nothing is pinned. Malformed throws. */
export function readPins(dataRoot, name) {
  const file = pinsFile(dataRoot, name);
  if (!fs.existsSync(file)) return {};
  let doc;
  try {
    doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    throw new PinError(`${file} is not valid JSON (${err.message}); fix or delete it`, 500);
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc) || !doc.pins
    || typeof doc.pins !== 'object' || Array.isArray(doc.pins)) {
    throw new PinError(`${file} must hold {"pins": {<nodeId>: {value, source, pinnedAt}}}`, 500);
  }
  return doc.pins;
}

function writePins(dataRoot, name, pins) {
  const file = pinsFile(dataRoot, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  atomicWrite(file, `${JSON.stringify({ pins }, null, 2)}\n`);
}

/** The value must be JSON: `undefined` and functions would be stored as something else. */
function assertJsonValue(value) {
  if (value === undefined) throw new PinError('a pinned value is required (use null to pin "nothing")', 400);
  let text;
  try {
    text = JSON.stringify(value);
  } catch (err) {
    throw new PinError(`the value is not JSON-serialisable: ${err.message}`, 400);
  }
  if (text === undefined) throw new PinError('the value is not JSON-serialisable', 400);
  if (Buffer.byteLength(text) > MAX_PIN_BYTES) {
    throw new PinError(`the value is ${Buffer.byteLength(text)} bytes; a pin is capped at ${MAX_PIN_BYTES}`, 413);
  }
}

/** Refuse a node that cannot carry a pin, by name. */
export function assertPinnable(node) {
  if (UNPINNABLE_KINDS.includes(node.kind)) {
    throw new PinError(
      `node "${node.id}" is a ${node.kind}, which does not emit a single value (its output is a port choice ` +
      'or a stream), so it cannot be pinned. Pin a step beside it instead.',
    );
  }
}

/**
 * Every stored pin must still name a node that can carry one. ONE definition,
 * used by the dashboard before it spawns and by the CLI before it runs, so a
 * stale pin (its node was renamed or deleted, or became a branch) stops the
 * preview by name instead of silently not applying.
 *
 * @param {Record<string, object>} pins
 * @param {ReadonlyArray<{id: string, kind: string}>} nodes
 */
export function assertPinsApply(pins, nodes) {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  for (const id of Object.keys(pins)) {
    const node = byId.get(id);
    if (!node) throw new PinError(`node "${id}" is pinned but no longer exists in the graph; unpin it`);
    assertPinnable(node);
  }
}

/** Pin `value` to `node`. `source` is `{runId}` or null. Returns the stored entry. */
export function setPin(dataRoot, name, node, value, source = null) {
  assertPinnable(node);
  assertJsonValue(value);
  const pins = readPins(dataRoot, name);
  const entry = { value, source, pinnedAt: new Date().toISOString() };
  writePins(dataRoot, name, { ...pins, [node.id]: entry });
  return entry;
}

/** Remove a pin; throws 404 when the node is not pinned. */
export function removePin(dataRoot, name, nodeId) {
  const pins = readPins(dataRoot, name);
  if (!Object.hasOwn(pins, nodeId)) throw new PinError(`node "${nodeId}" is not pinned`, 404);
  const { [nodeId]: _gone, ...rest } = pins;
  writePins(dataRoot, name, rest);
}

/**
 * Replace the bodies of pinned nodes. The pinned body NEVER calls the original,
 * hands out a fresh copy each time (a body downstream may mutate what it got),
 * and records itself in `journal.pinned` WHEN IT RUNS -- so a pinned node that
 * was never reached (blocked branch) is not reported as used.
 *
 * @param {Record<string, Function>} bodies
 * @param {Record<string, {value: unknown, source: object|null}>} pins
 * @param {{pinned: object[]}} journal
 * @returns {Record<string, Function>} a new bodies map
 */
export function applyPins(bodies, pins, journal) {
  const pinned = { ...bodies };
  for (const [id, pin] of Object.entries(pins)) {
    pinned[id] = async () => {
      journal.pinned.push({ node: id, source: pin.source ?? null, pinnedAt: pin.pinnedAt ?? null });
      return structuredClone(pin.value);
    };
  }
  return pinned;
}

/**
 * Stamp `pinned: true` on the `node-outputs.json` entry of each node whose output
 * came from a pin, so the run itself says so (a pinned node's run record shows only
 * `attempts: 0`, which reads like a node that never ran). A reader -- the run stream,
 * the node view -- then needs no second lookup against `pins.json`, which may have
 * changed since.
 *
 * Runs AFTER `execute()` returns or throws, never during it: the executor keeps the
 * outputs in memory and rewrites the whole file on every settle, so a stamp written
 * mid-run would be overwritten by the next node. Only nodes that settled `ok` are
 * stamped -- a pinned node that was skipped or blocked produced no output to mark.
 * Uses the engine's own loader/writer so the file format stays theirs.
 *
 * @param {string} recordDir the preview's run folder
 * @param {string} runId
 * @param {{pinned: Array<{node: string}>}} journal
 * @returns {Promise<string[]>} the node ids stamped
 */
export async function markPinnedOutputs(recordDir, runId, journal) {
  const ids = [...new Set(journal.pinned.map((p) => p.node))];
  if (ids.length === 0) return [];
  const outputsModule = await import('../automation/src/run/node-outputs.ts');
  const outputs = outputsModule.loadOrCreateNodeOutputs(recordDir, runId);
  const stamped = [];
  for (const id of ids) {
    const entry = outputs.nodes[id];
    if (entry?.outcome !== 'ok') continue;
    entry.pinned = true;
    stamped.push(id);
  }
  if (stamped.length > 0) outputsModule.writeNodeOutputs(recordDir, outputs);
  return stamped;
}

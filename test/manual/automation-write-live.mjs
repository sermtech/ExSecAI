/**
 * LIVE end-to-end proof of the automation write path, against the REAL dashboard
 * server on a spare port and a THROWAWAY data root.
 *
 * What this proves that no unit test can: the route is MOUNTED, the TypeScript
 * loader is actually present in the server's boot path, the serialiser's output
 * survives a real `parseGraphFile` on the next read, and the bytes that land on
 * disk are the bytes a human would have typed.
 *
 * NEVER points at D:\ExSecAI-Data. It mints its own root under the OS temp dir
 * and removes it on the way out -- the 2026-07-27 record is what that rule is
 * made of.
 *
 *   node test/manual/automation-write-live.mjs [--port 3993] [--keep]
 *
 * `--keep` leaves the data root behind and prints its path, for when a failure
 * needs the file inspected by hand.
 */
import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const portArg = process.argv.indexOf('--port');
const PORT = portArg > -1 ? Number(process.argv[portArg + 1]) : 3993;
const KEEP = process.argv.includes('--keep');
const BASE = `http://127.0.0.1:${PORT}`;
const NAME = 'write-path-canary';

let failures = 0;
function check(cond, msg) {
  console.log(`  ${cond ? 'ok  ' : 'FAIL'} ${msg}`);
  if (!cond) failures += 1;
}

/**
 * A minimal SPLIT automation whose only step is a CONFIG-DECLARED agent step --
 * which is the whole point of the form: it needs no body at all, so this seeds
 * a `bodies.ts` exporting an empty factory rather than a body per node.
 *
 * Written TERSE on purpose: no node `label`, no edge `kind` on the main edge, no
 * `port`. Those are exactly the defaults `parseGraphFile` materialises, so this
 * file is the fixture that proves the serialiser omits them again on the way out.
 *
 * It is also written in the serialiser's CANONICAL layout -- one node per line
 * unless it carries nested data, which expands to a block. That distinction is
 * real and worth stating: the no-op-diff guarantee holds for a document already
 * in canonical form, which every shipped template is. A HAND-AUTHORED file using
 * different whitespace is reformatted ONCE, on its first canvas save. A canvas
 * cannot preserve arbitrary human whitespace without keeping a concrete syntax
 * tree, so the honest promise is not "never reformats" but "reformats at most
 * once and never churns" -- which is what the idempotence check below proves.
 */
const SEED_GRAPH = `{
  "$schema": "../automation-graph.schema.json",
  "id": "${NAME}",
  "label": "Write path canary",
  "uses": ["agent:pi"],
  "nodes": [
    { "id": "wake", "kind": "trigger" },
    {
      "id": "brain",
      "kind": "attachment",
      "config": {
        "harness": "pi"
      }
    },
    {
      "id": "think",
      "kind": "step",
      "config": {
        "agent": {
          "access": "read-only",
          "prompt": "Say hello."
        }
      }
    }
  ],
  "edges": [
    { "from": "wake", "to": "think" },
    { "from": "brain", "to": "think", "kind": "model" }
  ]
}
`;

const SEED_BODIES = `import type { StepBody } from '../engine.ts';

/**
 * Every step here is configured on the graph, so there is no body to write.
 * The factory still has to exist and return an object.
 */
export default (): Record<string, StepBody> => ({});
`;

function seedDataRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-autowrite-'));
  const dir = path.join(root, 'AUTOMATIONS', NAME);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'graph.json'), SEED_GRAPH);
  fs.writeFileSync(path.join(dir, 'bodies.ts'), SEED_BODIES);
  return root;
}

async function waitForServer(timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${BASE}/api/automations`);
      if (res.ok) return true;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

async function main() {
  const dataRoot = seedDataRoot();
  const graphFile = path.join(dataRoot, 'AUTOMATIONS', NAME, 'graph.json');
  const before = fs.readFileSync(graphFile, 'utf8');

  // The loader is REQUIRED here, unlike stream-hub-server.mjs: reading or writing
  // an automation reaches the TypeScript engine, and a server booted without it
  // answers 503 by design rather than failing at boot.
  const child = spawn(
    process.execPath,
    ['--import', 'tsx/esm', path.join(CODE_ROOT, 'scripts', 'dashboard', 'server', 'index.js')],
    {
      cwd: CODE_ROOT,
      env: { ...process.env, EXSECAI_DATA_DIR: dataRoot, PORT: String(PORT), NODE_ENV: 'test' },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  const serverLog = [];
  child.stdout.on('data', (b) => serverLog.push(String(b)));
  child.stderr.on('data', (b) => serverLog.push(String(b)));

  const cleanup = () => {
    try { child.kill(); } catch { /* already gone */ }
    if (KEEP) console.log(`\n[kept] data root: ${dataRoot}`);
    else fs.rmSync(dataRoot, { recursive: true, force: true });
  };

  try {
    if (!await waitForServer()) {
      console.log(serverLog.join(''));
      throw new Error(`server never answered on ${BASE}`);
    }

    console.log('the seeded automation is readable:');
    const doc = await (await fetch(`${BASE}/api/automations/${NAME}/graph`)).json();
    check(doc.form === 'split', 'it is reported as a split automation');
    check(doc.editable === true, 'it is reported editable');
    check(typeof doc.mtimeMs === 'number' && doc.mtimeMs > 0, 'it carries an mtimeMs to write against');
    check(Array.isArray(doc.uses) && doc.uses.includes('agent:pi'), 'its declared actions name the harness');
    const step = doc.graph.nodes.find((n) => n.id === 'think');
    check(step?.config?.agent?.access === 'read-only', 'the agent step carries its access tier');

    // AN UNMODIFIED SAVE MUST BE A NO-OP DIFF. This is the serialiser's real
    // acceptance test: `graph.json` is a file a person owns and edits in a real
    // editor, and a canvas that reformats the whole document on every save buries
    // the one line that changed in a 200-line diff.
    console.log('\nan unmodified save does not touch the file:');
    const noop = await fetch(`${BASE}/api/automations/${NAME}/graph`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        label: doc.label, uses: doc.uses,
        nodes: doc.graph.nodes, edges: doc.graph.edges,
        expectedMtimeMs: doc.mtimeMs,
      }),
    });
    check(noop.ok, `an unmodified save is accepted (got ${noop.status})`);
    const afterNoop = fs.readFileSync(graphFile, 'utf8');
    if (afterNoop !== before) {
      console.log('--- expected ---\n' + before + '--- actual ---\n' + afterNoop);
    }
    check(afterNoop === before, 'the bytes on disk are unchanged -- defaults were not materialised');

    console.log('\na real edit lands on disk and reads back:');
    const reread = await (await fetch(`${BASE}/api/automations/${NAME}/graph`)).json();
    const edited = structuredClone(reread.graph);
    edited.nodes.find((n) => n.id === 'brain').config.model = 'anthropic/claude-sonnet-5';
    edited.nodes.find((n) => n.id === 'think').config.agent.prompt = 'Say goodbye.';
    const saved = await fetch(`${BASE}/api/automations/${NAME}/graph`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        label: reread.label, uses: reread.uses,
        nodes: edited.nodes, edges: edited.edges,
        expectedMtimeMs: reread.mtimeMs,
      }),
    });
    check(saved.ok, `the edit is accepted (got ${saved.status})`);
    const savedDoc = await saved.json();
    check(savedDoc.mtimeMs !== reread.mtimeMs, 'the response carries a NEW mtimeMs -- the next save is not born stale');

    const onDisk = JSON.parse(fs.readFileSync(graphFile, 'utf8'));
    check(onDisk.nodes.find((n) => n.id === 'brain').config.model === 'anthropic/claude-sonnet-5',
      'the model landed on the attachment node in the file itself');
    check(onDisk.nodes.find((n) => n.id === 'think').config.agent.prompt === 'Say goodbye.',
      'the prompt landed on config.agent in the file itself');
    check(onDisk.$schema === '../automation-graph.schema.json',
      'the $schema pointer survived the write -- the author keeps editor validation');
    check(onDisk.nodes.every((n) => !('label' in n)),
      'no node gained a label equal to its id');

    // REFORMATTING IS IDEMPOTENT. A canvas that re-normalised a little more on
    // every save would churn the author's file forever and make every real diff
    // unreadable. Saving the just-saved document again must move no bytes.
    console.log('\nsaving again unchanged moves no bytes:');
    const settled = fs.readFileSync(graphFile, 'utf8');
    const again = await fetch(`${BASE}/api/automations/${NAME}/graph`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        label: savedDoc.label, uses: savedDoc.uses,
        nodes: savedDoc.graph.nodes, edges: savedDoc.graph.edges,
        expectedMtimeMs: savedDoc.mtimeMs,
      }),
    });
    check(again.ok, `the second unchanged save is accepted (got ${again.status})`);
    check(fs.readFileSync(graphFile, 'utf8') === settled, 'the bytes are identical -- normalisation is a fixed point');

    // A stale write must be REFUSED and must write NOTHING. Checking the file
    // afterwards is the half that matters: a 409 that still wrote would be a
    // control that exists and is wrong.
    console.log('\na stale save is refused and writes nothing:');
    const beforeStale = fs.readFileSync(graphFile, 'utf8');
    const stale = await fetch(`${BASE}/api/automations/${NAME}/graph`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        label: reread.label, uses: reread.uses,
        nodes: edited.nodes, edges: edited.edges,
        expectedMtimeMs: reread.mtimeMs,
      }),
    });
    check(stale.status === 409, `a stale expectedMtimeMs is refused 409 (got ${stale.status})`);
    const staleBody = await stale.json();
    check(typeof staleBody.error === 'string' && staleBody.error.length > 0, 'the refusal says why in words');
    check(!!staleBody.current, 'the refusal carries the current document, so the canvas need not re-fetch');
    check(fs.readFileSync(graphFile, 'utf8') === beforeStale, 'the file is untouched by the refused write');

    // `uses` IS THE TRUST BOUNDARY. It is what makes the plan renderer's output
    // believable without reading the source, because the host refuses any action
    // outside it. A canvas save must not be able to widen it -- so the endpoint
    // refuses any change at all, and proving that against a REAL server is worth
    // more than proving it against a mock.
    console.log('\nthe declaration cannot be widened through a save:');
    const current = await (await fetch(`${BASE}/api/automations/${NAME}/graph`)).json();
    const beforeTamper = fs.readFileSync(graphFile, 'utf8');
    const widened = await fetch(`${BASE}/api/automations/${NAME}/graph`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        label: current.label,
        uses: [...current.uses, 'file:write'],
        nodes: current.graph.nodes, edges: current.graph.edges,
        expectedMtimeMs: current.mtimeMs,
      }),
    });
    check(widened.status === 409, `widening uses is refused 409 (got ${widened.status})`);
    check(fs.readFileSync(graphFile, 'utf8') === beforeTamper, 'the refused widening wrote nothing');

    const narrowed = await fetch(`${BASE}/api/automations/${NAME}/graph`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        label: current.label, uses: [],
        nodes: current.graph.nodes, edges: current.graph.edges,
        expectedMtimeMs: current.mtimeMs,
      }),
    });
    check(narrowed.status === 409, `narrowing uses is refused 409 too (got ${narrowed.status})`);

    console.log('\nthe automation still LOADS after being written by the canvas:');
    const finalDoc = await (await fetch(`${BASE}/api/automations/${NAME}/graph`)).json();
    check(!finalDoc.error, `it parses (${finalDoc.error ?? 'no error'})`);
    check(finalDoc.graph?.nodes?.length === 3, 'all three nodes survived the round trip');
  } finally {
    cleanup();
  }

  console.log(`\n${failures === 0 ? 'PASS' : `FAIL (${failures})`}`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

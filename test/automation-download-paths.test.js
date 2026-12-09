/**
 * `google drive-download` writes a LOCAL file, and google-all runs with its own skill folder as the
 * working directory. The node therefore resolves the destination flags (`output-dir`, `output-path`)
 * to absolute paths inside the run folder, exactly as it does an attachment. This proves it through
 * the real loader and the real PREVIEW capabilities, with a fake google CLI that writes the bytes
 * where it is told (as the real one does): a preview download lands inside the preview's own record
 * folder and nowhere else, and a live run's lands in its run folder.
 *
 * Never the real google CLI, never the live data root.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadAutomation } from '../scripts/supervisor/automation-module.js';
import { createNodeEnv, dataRootRelative } from '../scripts/supervisor/automation-node-env.js';
import { createPreviewCapabilities } from '../scripts/supervisor/automation-preview.js';
import { createAutomationCapabilities } from '../scripts/supervisor/automation-capabilities.js';
import { resolveAutomationPreviewsDir } from '../scripts/core/automation-paths.js';
import { declaredActions } from '../scripts/automation/src/graph/define.ts';
import { execute } from '../scripts/automation/src/run/execute.ts';

const CODE_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const NAME = 'dl';

const GRAPH = {
  id: NAME,
  label: 'Download',
  uses: [],
  nodes: [
    { id: 'wake', kind: 'trigger', label: 'go' },
    {
      id: 'get', kind: 'step', type: 'google', label: 'Fetch the product file',
      config: { command: 'drive-download', args: { 'file-id': 'F1', 'output-path': '{{ run.folder }}/guide.pdf' } },
    },
    {
      id: 'get-dir', kind: 'step', type: 'google', label: 'Fetch into the folder',
      config: { command: 'drive-download', args: { 'file-id': 'F2', 'output-dir': '{{ run.folder }}/more' } },
    },
  ],
  edges: [{ from: 'wake', to: 'get' }, { from: 'get', to: 'get-dir' }],
};

function seed(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dl-paths-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'AUTOMATIONS', NAME);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'graph.json'), JSON.stringify(GRAPH, null, 2));
  return root;
}

/** A fake google CLI that writes the file where the argv says, like the real download does. */
function fakeSpawn(spawned) {
  return (_cmd, argv) => {
    const i = argv.indexOf('google_cli.py');
    const args = argv.slice(i + 2);
    spawned.push(args);
    const flag = (name) => args[args.indexOf(name) + 1];
    const target = args.includes('--output-path') ? flag('--output-path') : path.join(flag('--output-dir'), 'Guide.pdf');
    assert.ok(path.isAbsolute(target), `the CLI must be handed an absolute destination, got ${target}`);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, 'PDF-BYTES');
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    setImmediate(() => {
      child.stdout.emit('data', JSON.stringify({ status: 'success', data: { saved_path: target, name: 'Guide.pdf', size_bytes: 9 } }));
      child.emit('close', 0);
    });
    return child;
  };
}

/** Every file under `dir`, relative and forward-slashed. */
function filesUnder(dir) {
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p); else out.push(path.relative(dir, p).split(path.sep).join('/'));
    }
  };
  walk(dir);
  return out.sort();
}

test('a PREVIEW download lands inside the preview record folder and nowhere else in the data root, the code root or the cwd', async (t) => {
  const root = seed(t);
  const spawned = [];
  const previewsDir = resolveAutomationPreviewsDir(root, NAME);
  // Exactly what scripts/preview-automation.js builds.
  const { nodeEnv } = createNodeEnv({ runDir: dataRootRelative(root, previewsDir) });
  assert.equal(nodeEnv.runDir, `AUTOMATIONS/.previews/${NAME}`);
  const skillDir = path.join(CODE_ROOT, '.pi', 'skills', 'google-all');
  const skillBefore = fs.existsSync(skillDir) ? filesUnder(skillDir).length : 0;

  const { workflow, bodies } = await loadAutomation({
    dataRoot: root, codeRoot: CODE_ROOT, name: NAME, nodeEnv,
    makeCaps: (definition) => createPreviewCapabilities({
      codeRoot: CODE_ROOT, account: 'me@example.invalid', declared: declaredActions(definition),
      automationId: definition.id, dataRoot: root, spawnFn: fakeSpawn(spawned),
    }).caps,
  });
  const before = new Set(filesUnder(root)); // the loader's own scaffold is already there
  await execute(workflow, bodies, { id: 'preview:e', at: '2026-09-28T12:00:00.000Z', payload: null }, 'r-1');

  assert.equal(spawned.length, 2, 'both downloads ran for real (a read), not captured');
  const written = filesUnder(root).filter((f) => !before.has(f));
  assert.deepEqual(written, [
    `AUTOMATIONS/.previews/${NAME}/guide.pdf`,
    `AUTOMATIONS/.previews/${NAME}/more/Guide.pdf`,
  ]);
  assert.equal(fs.existsSync(skillDir) ? filesUnder(skillDir).length : 0, skillBefore, 'nothing landed in the google-all skill folder (the CLI cwd)');
});

test('a LIVE run download lands in that run folder', async (t) => {
  const root = seed(t);
  const spawned = [];
  const stableDir = path.join(root, 'stable');
  fs.mkdirSync(stableDir, { recursive: true });
  const runFolder = path.join(root, 'AUTOMATIONS', NAME, 'runs', 'r1', 'work');
  const { nodeEnv } = createNodeEnv({ runDir: dataRootRelative(root, runFolder) });
  const { workflow, bodies } = await loadAutomation({
    dataRoot: root, codeRoot: CODE_ROOT, name: NAME, nodeEnv,
    makeCaps: (definition) => createAutomationCapabilities({
      codeRoot: CODE_ROOT, dataRoot: root, configDir: path.join(root, 'CONFIG'), stableDir,
      runDir: path.join(root, 'runs', 'r1'), memoryDir: path.join(root, 'MEMORY'), account: 'me@example.invalid',
      declared: declaredActions(definition), automationId: definition.id, spawnFn: fakeSpawn(spawned),
    }),
  });
  await execute(workflow, bodies, { id: 'e-1', at: '2026-09-28T12:00:00.000Z', payload: null }, 'r-1');
  assert.deepEqual(filesUnder(runFolder), ['guide.pdf', 'more/Guide.pdf']);
});

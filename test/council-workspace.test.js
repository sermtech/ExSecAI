/**
 * council-workspace.test.js -- OPTIONAL workspace attachment on a council.
 *
 * The binding constraint: a council with NO workspaceDir must behave exactly as
 * it did before this feature existed -- same stored JSON (byte for byte), same
 * tool roots, same brief handed to the engine. Every test here either proves the
 * new behaviour when a workspace IS attached, or pins the unattached behaviour.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import * as store from '../scripts/dashboard/server/lib/council/council-store.js';
import { CouncilService } from '../scripts/dashboard/server/lib/council-service.js';
// Namespace import so a not-yet-existing export fails the TEST that uses it,
// rather than the whole file at load time.
import * as sessions from '../scripts/dashboard/server/lib/council/council-sessions.js';

const { createSeatBackend } = sessions;

function tmpRoot(prefix = 'council-ws-') { return fs.mkdtempSync(path.join(os.tmpdir(), prefix)); }
const flush = () => new Promise((r) => setImmediate(r));

// Fake deps: runCouncil stays pending (the council "runs") and captures its ctx.
function fakeDeps(extra = {}) {
  const captured = {};
  return {
    captured,
    deps: {
      initSdk: async () => ({}),
      createSeatBackend: async () => ({ dispose() {} }),
      synthesizeVerdict: async () => ({ markdown: 'verdict' }),
      runCouncil: (ctx) => { captured.ctx = ctx; ctx.emit('council_start', {}); return new Promise(() => {}); },
      ...extra,
    },
  };
}

// --- 1. store -------------------------------------------------------------

// The exact bytes council.json held BEFORE workspace attachment existed, for a
// council with every field pinned so nothing in it is random. If this string
// ever has to change, a council with no workspace has changed shape -- which is
// precisely what must not happen.
const LEGACY_COUNCIL_JSON = `{
  "id": "council_fixed",
  "name": "Career change",
  "question": "Q?",
  "brief": null,
  "panel": [
    {
      "id": "seat-fixed",
      "label": "Analyst",
      "persona": "You are Analyst.",
      "instructions": "",
      "backend": "pi",
      "model": null,
      "tools": "none",
      "context": "none",
      "skills": [],
      "canEnd": true,
      "temperature": 0.7
    }
  ],
  "backend": null,
  "model": null,
  "workflow": "full",
  "rounds": 3,
  "defaultMode": "transcript",
  "status": "idle",
  "currentRound": 0,
  "createdAt": "2026-07-29T00:00:00.000Z",
  "verdict": null,
  "schedule": null,
  "cost": null,
  "costLogged": null
}`;

const fixedCouncil = (over = {}) => ({
  id: 'council_fixed', name: 'Career change', question: 'Q?',
  createdAt: '2026-07-29T00:00:00.000Z',
  panel: [{ id: 'seat-fixed', label: 'Analyst' }],
  ...over,
});

test('store: a council with NO workspace serializes byte-identically to today', () => {
  const root = tmpRoot();
  store.createCouncil(root, fixedCouncil());
  const raw = fs.readFileSync(path.join(root, 'COUNCILS', 'career-change', 'council.json'), 'utf8');
  assert.equal(raw, LEGACY_COUNCIL_JSON);
});

test('store: workspaceDir defaults to null and is NOT written when absent', () => {
  const root = tmpRoot();
  const c = store.createCouncil(root, fixedCouncil());
  assert.equal(c.workspaceDir, null, 'in-memory default is null');
  const raw = fs.readFileSync(path.join(root, 'COUNCILS', 'career-change', 'council.json'), 'utf8');
  assert.ok(!raw.includes('workspaceDir'), 'the key is omitted entirely');
  assert.equal(store.loadCouncil(root, 'career-change').workspaceDir, null);
});

test('store: workspaceDir round-trips through create/load/save', () => {
  const root = tmpRoot();
  const ws = tmpRoot('council-wsdir-');
  const c = store.createCouncil(root, fixedCouncil({ workspaceDir: ws }));
  assert.equal(c.workspaceDir, ws);
  assert.equal(store.loadCouncil(root, 'career-change').workspaceDir, ws);
  const raw = JSON.parse(fs.readFileSync(path.join(root, 'COUNCILS', 'career-change', 'council.json'), 'utf8'));
  assert.equal(raw.workspaceDir, ws);
  // and it can be cleared back to null, which removes the key again
  const loaded = store.loadCouncil(root, 'career-change');
  loaded.workspaceDir = null;
  store.saveCouncil(root, 'career-change', loaded);
  assert.equal(
    fs.readFileSync(path.join(root, 'COUNCILS', 'career-change', 'council.json'), 'utf8'),
    LEGACY_COUNCIL_JSON,
  );
});

test('store: listCouncils exposes workspaceDir (null when unattached)', () => {
  const root = tmpRoot();
  const ws = tmpRoot('council-wsdir-');
  store.createCouncil(root, { name: 'Attached', panel: [{ label: 'A' }], workspaceDir: ws });
  store.createCouncil(root, { name: 'Personal', panel: [{ label: 'A' }] });
  const byName = Object.fromEntries(store.listCouncils(root).map((c) => [c.name, c]));
  assert.equal(byName.Attached.workspaceDir, ws);
  assert.equal(byName.Personal.workspaceDir, null);
});

// --- 2. service: fail-fast validation ------------------------------------

test('service: start with a MISSING workspaceDir is 400, before any backend is built', () => {
  const root = tmpRoot();
  let sdkInits = 0;
  let backendsBuilt = 0;
  const { deps } = fakeDeps({
    initSdk: async () => { sdkInits++; return {}; },
    createSeatBackend: async () => { backendsBuilt++; return { dispose() {} }; },
  });
  const svc = new CouncilService(root, deps);
  const missing = path.join(os.tmpdir(), 'council-no-such-workspace-xyz');
  const c = svc.create({ name: 'X', panel: [{ label: 'A' }], workspaceDir: missing });
  assert.throws(
    () => svc.start(c.id),
    (e) => e.status === 400 && e.message.includes(missing),
    'names the path it could not find',
  );
  assert.equal(sdkInits, 0, 'no SDK init');
  assert.equal(backendsBuilt, 0, 'no seat backend');
  assert.equal(svc.get(c.id).status, 'idle', 'the council was not flipped to running');
});

test('service: start with an EXISTING workspaceDir proceeds', () => {
  const root = tmpRoot();
  const ws = tmpRoot('council-wsdir-');
  const { deps } = fakeDeps();
  const svc = new CouncilService(root, deps);
  const c = svc.create({ name: 'X', panel: [{ label: 'A' }], workspaceDir: ws });
  assert.equal(svc.start(c.id).status, 'running');
});

// --- 3. service: the brief handed to the engine ---------------------------

test('service: NO workspace -> the engine gets the stored brief, byte-equal', async () => {
  const root = tmpRoot();
  const { captured, deps } = fakeDeps({
    buildContextPrefix: async () => { throw new Error('context must not be built without a workspace'); },
  });
  const svc = new CouncilService(root, deps);
  const c = svc.create({ name: 'X', panel: [{ label: 'A' }], brief: 'Stored brief.' });
  svc.start(c.id);
  await flush();
  assert.equal(captured.ctx.council.brief, 'Stored brief.');
});

test('service: workspace attached -> the engine brief is context-prefixed, disk is not', async () => {
  const root = tmpRoot();
  const ws = tmpRoot('council-wsdir-');
  const seen = [];
  const { captured, deps } = fakeDeps({
    buildContextPrefix: async (dir, level, query) => { seen.push({ dir, level, query }); return '[Workspace Context]\nrepo notes\n\n[Task]\n'; },
  });
  const svc = new CouncilService(root, deps);
  const c = svc.create({ name: 'X', question: 'Ship it?', panel: [{ label: 'A' }], brief: 'Stored brief.', workspaceDir: ws });
  svc.start(c.id);
  await flush();
  assert.equal(captured.ctx.council.brief, '[Workspace Context]\nrepo notes\n\n[Task]\nStored brief.');
  assert.deepEqual(seen, [{ dir: ws, level: 'minimal', query: 'Ship it?' }]);
  // The prefix is a RUN-TIME injection: the persisted brief is untouched, even
  // after the engine's saves flow back through the service.
  captured.ctx.saveCouncil(captured.ctx.council);
  assert.equal(svc.get(c.id).brief, 'Stored brief.');
});

test('service: engine mutations still reach disk when the brief was prefixed', async () => {
  const root = tmpRoot();
  const ws = tmpRoot('council-wsdir-');
  const { captured, deps } = fakeDeps({
    buildContextPrefix: async () => 'PREFIX\n',
  });
  const svc = new CouncilService(root, deps);
  const c = svc.create({ name: 'X', panel: [{ label: 'A' }], brief: 'B', workspaceDir: ws });
  svc.start(c.id);
  await flush();
  captured.ctx.council.currentRound = 2;
  captured.ctx.council.status = 'complete';
  captured.ctx.saveCouncil(captured.ctx.council);
  const saved = svc.get(c.id);
  assert.equal(saved.currentRound, 2);
  assert.equal(saved.status, 'complete');
  assert.equal(saved.brief, 'B');
});

test('service: update can set and clear workspaceDir', () => {
  const root = tmpRoot();
  const ws = tmpRoot('council-wsdir-');
  const svc = new CouncilService(root, fakeDeps().deps);
  const c = svc.create({ name: 'X', panel: [{ label: 'A' }] });
  assert.equal(svc.update(c.id, { workspaceDir: ws }).workspaceDir, ws);
  assert.equal(svc.update(c.id, { workspaceDir: null }).workspaceDir, null);
});

// --- 4. sessions: tool rooting -------------------------------------------

test('sessions: seatToolRoot is the workspace when set, the project root otherwise', () => {
  assert.equal(sessions.seatToolRoot('/p', null), '/p');
  assert.equal(sessions.seatToolRoot('/p', { workspaceDir: null }), '/p');
  assert.equal(sessions.seatToolRoot('/p', { workspaceDir: '/ws' }), '/ws');
});

test('sessions: a pi seat is handed the workspace tool root when one is attached', async () => {
  let madePi = null;
  await createSeatBackend(
    { id: 's1', backend: 'pi', tools: 'full', model: null },
    { projectRoot: '/p', sdk: {}, council: { workspaceDir: '/ws' }, _makePiSeat: (args) => { madePi = args; return { name: 'pi' }; } },
  );
  assert.equal(madePi.toolRoot, '/ws');
});

test('sessions: with NO workspace a pi seat keeps the project root', async () => {
  let madePi = null;
  await createSeatBackend(
    { id: 's1', backend: 'pi', tools: 'full', model: null },
    { projectRoot: '/p', sdk: {}, council: { workspaceDir: null }, _makePiSeat: (args) => { madePi = args; return { name: 'pi' }; } },
  );
  assert.equal(madePi.toolRoot, '/p');
});

test('sessions: a claude seat bridges Pi tools rooted at the workspace', async () => {
  let mcpArgs = null;
  let claudeArgs = null;
  await createSeatBackend(
    { id: 'c1', backend: 'claude', tools: 'full', context: 'standard', skills: [], model: null },
    {
      projectRoot: '/p', sdk: {}, council: { workspaceDir: '/ws' },
      _writeMcpConfig: (args) => { mcpArgs = args; return '/cfg'; },
      _makeClaude: (args) => { claudeArgs = args; return { name: 'claude-code' }; },
      _buildExtras: () => [], _neutralCwd: () => '/n',
    },
  );
  assert.equal(mcpArgs.projectRoot, '/ws', 'the MCP bridge is rooted at the workspace');
  assert.equal(claudeArgs.cwd, '/ws', 'claude runs in the workspace');
});

test('sessions: with NO workspace a claude seat is rooted exactly as before', async () => {
  let mcpArgs = null;
  let claudeArgs = null;
  await createSeatBackend(
    { id: 'c1', backend: 'claude', tools: 'full', context: 'standard', skills: [], model: null },
    {
      projectRoot: '/p', sdk: {}, council: { workspaceDir: null },
      _writeMcpConfig: (args) => { mcpArgs = args; return '/cfg'; },
      _makeClaude: (args) => { claudeArgs = args; return { name: 'claude-code' }; },
      _buildExtras: () => [], _neutralCwd: () => '/n',
    },
  );
  assert.equal(mcpArgs.projectRoot, '/p');
  assert.equal(claudeArgs.cwd, '/p');
});

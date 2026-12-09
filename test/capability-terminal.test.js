/**
 * capabilities/terminal.js. Actions run through a REAL registry against the REAL terminal
 * router over loopback HTTP, with a REAL TerminalSessionManager (REAL PTYs, powershell on
 * win32) over a temp root in os.tmpdir() -- never the live data root. Every test closes
 * its harness in finally, which ends the host and its shells.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import express from 'express';
import { TerminalSessionManager } from '../scripts/dashboard/server/lib/terminal-session-manager.js';
import { setupTerminal } from '../scripts/dashboard/server/routes/realtime/terminal.js';
import terminal from '../scripts/dashboard/server/lib/capabilities/terminal.js';
import { createCapabilityRegistry } from '../scripts/dashboard/server/lib/capabilities/index.js';
import { createCardStore } from '../scripts/dashboard/server/lib/capabilities/card-store.js';
import { makeApi } from './fixtures/capabilities/make-api.js';
import { computedProduct } from './fixtures/shell-commands.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** A just-killed shell holds its cwd open for a moment (EBUSY on rmdir). */
const RM = { recursive: true, force: true, maxRetries: 50, retryDelay: 100 };
const A = 'general/chat-a';
const B = 'general/chat-b';

const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), `cap-terminal-${prefix}-`));

async function waitFor(pred, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await pred()) return true;
    await sleep(200);
  }
  return pred();
}

/** Manager + terminal router + http server + real registry over a fresh temp root. */
async function harness() {
  const root = tmp('root');
  const dir = path.join(root, 'TERMINALS');
  fs.mkdirSync(dir);
  const wsDir = tmp('ws');
  const mgr = new TerminalSessionManager();
  const wsManager = { get: (id) => (id === 'ws-a' ? { directory: wsDir } : null) };
  const { router, ready } = setupTerminal(root, { wsManager, terminalsDir: dir, manager: mgr });
  await ready;
  const app = express();
  app.use(express.json({ limit: '5mb' }));
  app.use('/api/terminal', router);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.on('listening', r));
  const realApi = makeApi(`http://127.0.0.1:${server.address().port}`);
  const calls = [];
  const api = (method, p, body) => { calls.push(`${method} ${p}`); return realApi(method, p, body); };
  const registry = createCapabilityRegistry({
    modules: [terminal],
    api,
    cardStore: createCardStore({ dir: path.join(root, 'CAPABILITIES') }),
    projectRoot: root,
    dataRoot: root,
  });
  const invoke = (action, params, caller) => registry.invoke({ capability: 'terminal', action, params, ...(caller === undefined ? {} : { caller }) });
  async function close() {
    server.close();
    await mgr.shutdownHost();
    await mgr.shutdownAll();
    await fs.promises.rm(root, RM);
    await fs.promises.rm(wsDir, RM);
  }
  return { registry, invoke, calls, close };
}

const withHarness = (fn) => async () => {
  const h = await harness();
  try { await fn(h); } finally { await h.close(); }
};

const idOf = (text) => text.match(/terminal\/ws-a\/([\w-]+)/)[1];

test('registers list and read as reads, create, send, restart and close as writes', withHarness(({ registry }) => {
  const mod = registry.list().capabilities.find((m) => m.id === 'terminal');
  assert.deepEqual(Object.fromEntries(mod.actions.map((a) => [a.name, a.risk])),
    { list: 'read', create: 'write', send: 'write', read: 'read', restart: 'write', close: 'write' });
}));

test('create stamps createdBy and list shows "opened by you" only to that caller', withHarness(async ({ invoke }) => {
  assert.equal((await invoke('list', { workspace: 'ws-a' }, A)).text, 'No terminals in ws-a.');
  const { text } = await invoke('create', { workspace: 'ws-a', name: 'build' }, A);
  const id = idOf(text);
  assert.match(text, new RegExp(`^Opened terminal/ws-a/${id} "build" in `));
  const mine = (await invoke('list', { workspace: 'ws-a' }, A)).text.split('\n');
  assert.equal(mine[0], 'Terminals in ws-a: 1');
  assert.match(mine[1], new RegExp(`^- build \\| (running|stopped) \\| .* \\| opened by you \\[terminal/ws-a/${id}\\]$`));
  const theirs = (await invoke('list', { workspace: 'ws-a' }, B)).text;
  assert.doesNotMatch(theirs, /opened by you/);
}));

test('send from the creator has no notice and the command output shows up in read', withHarness(async ({ invoke }) => {
  const id = idOf((await invoke('create', { workspace: 'ws-a', name: 'build' }, A)).text);
  // The sum is computed by the shell, so the typed command line itself never contains the output.
  const line = computedProduct('cap', 6, 7, 'ok');
  const sent = await invoke('send', { terminal: id, text: line, key: 'enter' }, A);
  assert.doesNotMatch(sent.text, /NOTICE/);
  assert.match(sent.text, new RegExp(`^Sent to ${id}: text "${line.split(' ')[0]} .*" \\+ key enter$`));
  let screen = '';
  const seen = await waitFor(async () => {
    screen = (await invoke('read', { terminal: id }, A)).text;
    return screen.includes('cap42ok');
  });
  assert.ok(seen, `cap42ok never reached the screen:\n${screen}`);
  assert.match(screen, /^build \(last \d+ lines\):\n/);
}));

test('send from a different caller starts with the NOTICE line', withHarness(async ({ invoke }) => {
  const id = idOf((await invoke('create', { workspace: 'ws-a', name: 'build' }, A)).text);
  const { text } = await invoke('send', { terminal: id, text: 'echo hi' }, B);
  assert.match(text, /^NOTICE \(repeat this to the owner\): .+\nSent to /);
}));

test('invoke without a caller is rejected with 403', withHarness(async ({ invoke }) => {
  const id = idOf((await invoke('create', { workspace: 'ws-a' }, A)).text);
  await assert.rejects(invoke('send', { terminal: id, text: 'echo hi' }), (err) => err.status === 403);
}));

test('send with neither text nor key is rejected before any call', withHarness(async ({ invoke, calls }) => {
  await assert.rejects(invoke('send', { terminal: 'whatever' }, A), /text, key, or both/);
  assert.deepEqual(calls, []);
}));

test('read refuses lines out of range by schema', withHarness(async ({ invoke, calls }) => {
  for (const lines of [0, 401, 1.5]) {
    await assert.rejects(invoke('read', { terminal: 'x', lines }, A), (err) => err.status === 400);
  }
  assert.deepEqual(calls, []);
}));

test('restart keeps the terminal and close removes it', withHarness(async ({ invoke }) => {
  const id = idOf((await invoke('create', { workspace: 'ws-a', name: 'srv' }, A)).text);
  const restarted = await invoke('restart', { terminal: id }, A);
  assert.equal(restarted.text, `Restarted srv [terminal/ws-a/${id}].`);
  assert.equal((await invoke('close', { terminal: id }, A)).text, `Closed terminal ${id}.`);
  assert.equal((await invoke('list', { workspace: 'ws-a' }, A)).text, 'No terminals in ws-a.');
  await assert.rejects(invoke('close', { terminal: id }, A), (err) => err.status === 404);
}));

test('list on an unknown workspace is a 404', withHarness(async ({ invoke }) => {
  await assert.rejects(invoke('list', { workspace: 'nope' }, A), (err) => err.status === 404);
}));

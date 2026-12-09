// ATDD (RED): the security-critical host runtime bridge. Trust is
// server-authoritative; files.* are confined to the workspace. Target:
// scripts/dashboard/server/lib/sandbox-runtime.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createRuntimeHost } from '../scripts/dashboard/server/lib/sandbox-runtime.js';

function tmpWs() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'space-runtime-'));
}
const req = (method, params = {}) => ({ id: 'r1', method, params });

test('untrusted widget is denied every method', async () => {
  const host = createRuntimeHost({ workspaceDir: tmpWs() });
  for (const m of ['context.workspace', 'files.read', 'files.write', 'files.list', 'memory.query', 'state.get', 'state.set']) {
    const res = await host.handle(req(m, { path: 'x', dir: '.', q: 'x', state: {} }), { trust: 'untrusted', widget: { id: 'w-1', state: {} } });
    assert.equal(res.ok, false, `method ${m} should be denied`);
    assert.match(res.error, /untrust/i);
  }
});

test('context.workspace returns the dir basename for a trusted widget', async () => {
  const ws = tmpWs();
  const host = createRuntimeHost({ workspaceDir: ws });
  const res = await host.handle(req('context.workspace'), { trust: 'trusted', widget: { id: 'w-1', state: {} } });
  assert.equal(res.ok, true);
  assert.equal(res.result.name, path.basename(ws));
});

test('files.write then files.read round-trips inside the workspace', async () => {
  const ws = tmpWs();
  const host = createRuntimeHost({ workspaceDir: ws });
  const w = { id: 'w-1', state: {} };
  const wr = await host.handle(req('files.write', { path: 'out.txt', content: 'data' }), { trust: 'trusted', widget: w });
  assert.equal(wr.ok, true);
  const rd = await host.handle(req('files.read', { path: 'out.txt' }), { trust: 'trusted', widget: w });
  assert.equal(rd.ok, true);
  assert.equal(rd.result.content, 'data');
});

test('files.read denies path traversal outside the workspace', async () => {
  const host = createRuntimeHost({ workspaceDir: tmpWs() });
  const res = await host.handle(req('files.read', { path: '../../secret' }), { trust: 'trusted', widget: { id: 'w-1', state: {} } });
  assert.equal(res.ok, false);
  assert.match(res.error, /workspace/i);
});

test('files.list denies a dir outside the workspace', async () => {
  const host = createRuntimeHost({ workspaceDir: tmpWs() });
  const res = await host.handle(req('files.list', { dir: '../..' }), { trust: 'trusted', widget: { id: 'w-1', state: {} } });
  assert.equal(res.ok, false);
  assert.match(res.error, /workspace/i);
});

test('files.write denies an absolute path outside the workspace', async () => {
  const host = createRuntimeHost({ workspaceDir: tmpWs() });
  const outside = path.join(os.tmpdir(), 'evil-' + Math.random().toString(36).slice(2) + '.txt');
  const res = await host.handle(req('files.write', { path: outside, content: 'x' }), { trust: 'trusted', widget: { id: 'w-1', state: {} } });
  assert.equal(res.ok, false);
  assert.equal(fs.existsSync(outside), false);
});

test('files.write is size-capped', async () => {
  const host = createRuntimeHost({ workspaceDir: tmpWs() });
  const res = await host.handle(req('files.write', { path: 'big.txt', content: 'a'.repeat(1024 * 1024 + 1) }), { trust: 'trusted', widget: { id: 'w-1', state: {} } });
  assert.equal(res.ok, false);
});

test('state.get returns the widget state; state.set persists via the injected writer', async () => {
  const writes = [];
  const host = createRuntimeHost({
    workspaceDir: tmpWs(),
    readState: (widget) => widget.state,
    writeState: (widget, state) => writes.push({ id: widget.id, state }),
  });
  const w = { id: 'w-1', state: { count: 1 } };
  const g = await host.handle(req('state.get'), { trust: 'trusted', widget: w });
  assert.deepEqual(g.result, { count: 1 });
  const s = await host.handle(req('state.set', { state: { count: 3 } }), { trust: 'trusted', widget: w });
  assert.equal(s.ok, true);
  assert.deepEqual(writes, [{ id: 'w-1', state: { count: 3 } }]);
});

test('memory.query is read-only and uses the injected query fn', async () => {
  const host = createRuntimeHost({ workspaceDir: tmpWs(), memoryQuery: async (q) => [{ text: 'hit for ' + q }] });
  const res = await host.handle(req('memory.query', { q: 'immunity' }), { trust: 'trusted', widget: { id: 'w-1', state: {} } });
  assert.equal(res.ok, true);
  assert.match(res.result[0].text, /immunity/);
});

test('memory.query errors when memory is not configured', async () => {
  const host = createRuntimeHost({ workspaceDir: tmpWs() });
  const res = await host.handle(req('memory.query', { q: 'x' }), { trust: 'trusted', widget: { id: 'w-1', state: {} } });
  assert.equal(res.ok, false);
});

test('unknown methods are rejected', async () => {
  const host = createRuntimeHost({ workspaceDir: tmpWs() });
  const res = await host.handle(req('files.delete', { path: 'x' }), { trust: 'trusted', widget: { id: 'w-1', state: {} } });
  assert.equal(res.ok, false);
  assert.match(res.error, /unknown method/i);
});

test('the response echoes the request id', async () => {
  const host = createRuntimeHost({ workspaceDir: tmpWs() });
  const res = await host.handle({ id: 'abc-123', method: 'context.workspace', params: {} }, { trust: 'trusted', widget: { id: 'w-1', state: {} } });
  assert.equal(res.id, 'abc-123');
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { writePiMcpConfig } from '../scripts/dashboard/server/lib/backends/pi-mcp-config.js';
import { parsePiMcpServerArgs } from '../scripts/dashboard/server/lib/backends/pi-mcp-server.js';

test('writes a valid mcp-config json with an absolute, on-disk server path', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pimcp-'));
  const p = writePiMcpConfig({ projectRoot: dir });
  assert.ok(fs.existsSync(p));
  const cfg = JSON.parse(fs.readFileSync(p, 'utf8'));
  assert.equal(cfg.mcpServers.pi.command, 'node');
  const serverPath = cfg.mcpServers.pi.args[0];
  assert.ok(path.isAbsolute(serverPath), 'server path is absolute');
  assert.ok(fs.existsSync(serverPath), 'pi-mcp-server.js exists on disk');
  assert.equal(cfg.mcpServers.pi.args[1], dir, 'projectRoot passed as argv');
});

test('honors destDir and creates it', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'pimcp2-'));
  const dest = path.join(base, 'sub', 'dir');
  const p = writePiMcpConfig({ projectRoot: base, destDir: dest });
  assert.equal(path.dirname(p), dest);
  assert.ok(fs.existsSync(dest));
});

test('projectDir rides --project-dir in a per-chat file, parses back, and is refused without a chat', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pimcp3-'));
  const p = writePiMcpConfig({ projectRoot: dir, capabilityTools: true, chatId: 'chat-1700000000000-abc123', projectDir: 'C:/work/proj' });
  const args = JSON.parse(fs.readFileSync(p, 'utf8')).mcpServers.pi.args;
  const at = args.indexOf('--project-dir');
  assert.equal(args[at + 1], 'C:/work/proj');
  assert.deepEqual(parsePiMcpServerArgs(['node', 'srv.js', ...args.slice(1)]).projectDir, 'C:/work/proj');
  assert.equal(parsePiMcpServerArgs(['node', 'srv.js', ...args.slice(1)]).projectRoot, dir, 'the flag value is not the root');
  assert.throws(() => writePiMcpConfig({ projectRoot: dir, projectDir: 'C:/work/proj' }), /projectDir needs a chatId/);
});

test('fail-fast without projectRoot', () => {
  assert.throws(() => writePiMcpConfig({}), /projectRoot/);
});

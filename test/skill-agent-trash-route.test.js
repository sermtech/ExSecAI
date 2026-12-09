import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

// Non-destructive route wiring checks only: trash listing (read-only) and the
// read-only 403 guard. The actual quarantine/restore behavior is covered by
// test/skill-agent-trash.test.js against temp fixtures -- we must NOT delete a
// real skill here.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_SCRIPT = path.join(__dirname, '..', 'scripts', 'dashboard', 'server', 'index.js');
const PORT = 3141;
const BASE = `http://127.0.0.1:${PORT}`;

describe('Skill/Agent trash routes (non-destructive)', () => {
  let server;
  let dataRoot;

  before(async () => {
    // Own temp data root: never the machine's EXSECAI_DATA_DIR (live data), never shared with another test file.
    dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-agent-trash-'));
    server = spawn('node', [SERVER_SCRIPT], {
      env: { ...process.env, EXSECAI_DATA_DIR: dataRoot, PORT: String(PORT), HOST: '127.0.0.1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Server startup timeout')), 20000);
      let out = '';
      const onData = (d) => { out += d.toString(); if (out.includes('running at')) { clearTimeout(timeout); resolve(); } };
      server.stdout.on('data', onData);
      server.stderr.on('data', (d) => { out += d.toString(); });
      server.on('error', (e) => { clearTimeout(timeout); reject(e); });
      server.on('close', (c) => { if (c) { clearTimeout(timeout); reject(new Error(`exited ${c}: ${out}`)); } });
    });
  });

  after(async () => {
    if (server && server.exitCode === null) {
      const exited = new Promise((r) => server.once('exit', r));
      server.kill();
      await exited;
    }
    if (dataRoot) fs.rmSync(dataRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });

  it('GET /api/skills/trash returns an items array', async () => {
    const res = await fetch(`${BASE}/api/skills/trash`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.ok(Array.isArray(body.items));
  });

  it('GET /api/agents/trash returns an items array', async () => {
    const res = await fetch(`${BASE}/api/agents/trash`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.ok(Array.isArray(body.items));
  });

  it('DELETE on a global (read-only) skill returns 403 and moves nothing', async () => {
    const { skills } = await (await fetch(`${BASE}/api/skills`)).json();
    const global = skills.find(s => s.editable === false);
    assert.ok(global, 'has a global skill');
    const res = await fetch(`${BASE}/api/skills/${encodeURIComponent(global.name)}`, { method: 'DELETE' });
    assert.equal(res.status, 403);
    // still listed (nothing moved)
    const after = await (await fetch(`${BASE}/api/skills`)).json();
    assert.ok(after.skills.some(s => s.name === global.name));
  });

  it('DELETE on a global (read-only) agent returns 403', async () => {
    const agents = await (await fetch(`${BASE}/api/agents`)).json();
    const global = agents.find(a => a.editable === false);
    if (!global) return; // no plugin agents on this machine
    const res = await fetch(`${BASE}/api/agents/${encodeURIComponent(global.id)}`, { method: 'DELETE' });
    assert.equal(res.status, 403);
  });
});

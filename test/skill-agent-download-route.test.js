import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { writePack } from './helpers/agent-pack-fixture.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_SCRIPT = path.join(__dirname, '..', 'scripts', 'dashboard', 'server', 'index.js');
const PORT = 3123;
const BASE = `http://127.0.0.1:${PORT}`;

describe('Skill & Agent download routes', () => {
  let server;
  let dataRoot;

  before(async () => {
    // Own temp data root: never the machine's EXSECAI_DATA_DIR (live data), never shared with another test file.
    dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-agent-dl-'));
    // Seed one app agent: the test must not depend on what the machine's data root holds.
    fs.mkdirSync(path.join(dataRoot, 'AGENTS'), { recursive: true });
    writePack(path.join(dataRoot, 'AGENTS'), 'demo-agent', { description: 'Demo agent for the download test' });
    // a flat file is not an agent and must not be listed or zipped
    fs.writeFileSync(path.join(dataRoot, 'AGENTS', 'old-flat.md'), '# old flat\n');
    server = spawn('node', [SERVER_SCRIPT], {
      env: { ...process.env, EXSECAI_DATA_DIR: dataRoot, PORT: String(PORT), HOST: '127.0.0.1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Server startup timeout')), 20000);
      let output = '';
      const onData = (d) => { output += d.toString(); if (output.includes('running at')) { clearTimeout(timeout); resolve(); } };
      server.stdout.on('data', onData);
      server.stderr.on('data', (d) => { output += d.toString(); });
      server.on('error', (err) => { clearTimeout(timeout); reject(err); });
      server.on('close', (code) => {
        if (code !== null && code !== 0) { clearTimeout(timeout); reject(new Error(`Server exited ${code}: ${output}`)); }
      });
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

  it('lists skills with source and editable fields', async () => {
    const res = await fetch(`${BASE}/api/skills`);
    assert.equal(res.status, 200);
    const { skills } = await res.json();
    assert.ok(Array.isArray(skills) && skills.length > 0);
    for (const s of skills.slice(0, 5)) {
      assert.equal(typeof s.source, 'string');
      assert.equal(typeof s.editable, 'boolean');
    }
  });

  it('downloads a skill as a zip whose filenames include SKILL.md and exclude node_modules', async () => {
    const { skills } = await (await fetch(`${BASE}/api/skills`)).json();
    const name = skills[0].name;
    const res = await fetch(`${BASE}/api/skills/${encodeURIComponent(name)}/download`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') || '', /zip/i);
    assert.match(res.headers.get('content-disposition') || '', /attachment/i);
    assert.match(res.headers.get('content-disposition') || '', new RegExp(`${name}\\.zip`));
    const buf = Buffer.from(await res.arrayBuffer());
    assert.equal(buf.slice(0, 2).toString(), 'PK', 'is a zip');
    // Local file headers store filenames as plain bytes.
    assert.ok(buf.includes(Buffer.from('SKILL.md')), 'zip lists SKILL.md');
    assert.ok(!buf.includes(Buffer.from('node_modules/')), 'node_modules excluded');
  });

  it('returns 404 for an unknown skill download (no path traversal)', async () => {
    const res = await fetch(`${BASE}/api/skills/${encodeURIComponent('../../etc/passwd')}/download`);
    assert.equal(res.status, 404);
  });

  it('lists agents with id/source/editable and downloads an app agent as raw .md', async () => {
    const agents = await (await fetch(`${BASE}/api/agents`)).json();
    assert.ok(Array.isArray(agents) && agents.length > 0);
    const app = agents.find(a => a.editable);
    assert.ok(app, 'has at least one editable app agent');
    const res = await fetch(`${BASE}/api/agents/${encodeURIComponent(app.id)}/download`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-disposition') || '', /attachment/i);
    assert.match(res.headers.get('content-disposition') || '', new RegExp(`${app.name}\\.md`));
    assert.match(res.headers.get('content-disposition') || '', /demo-agent\.md/);
    assert.equal(app.external, false);
    assert.equal(app.name, 'demo-agent');
    assert.ok(!agents.some(a => a.name === 'old-flat'), 'a flat file is not listed');
    const body = await res.text();
    assert.match(body, /description: Demo agent for the download test/, 'the download is the pack agent.md');
  });

  it('rejects PUT on a global (read-only) agent with 403 when one exists', async () => {
    const agents = await (await fetch(`${BASE}/api/agents`)).json();
    const global = agents.find(a => a.editable === false);
    if (!global) return; // no plugin agents on this machine; nothing to assert
    const res = await fetch(`${BASE}/api/agents/${encodeURIComponent(global.id)}`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ role: 'x' }),
    });
    assert.equal(res.status, 403);
  });

  it('download-all agents returns a single zip', async () => {
    const res = await fetch(`${BASE}/api/agents/download-all`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') || '', /zip/i);
    const buf = Buffer.from(await res.arrayBuffer());
    assert.equal(buf.slice(0, 2).toString(), 'PK');
    // zip entry names are stored uncompressed: App packs are zipped as App__<slug>.md
    assert.ok(buf.includes(Buffer.from('App__demo-agent.md')));
    assert.ok(!buf.includes(Buffer.from('old-flat')));
  });

  it('download-all skills responds with a zip stream', async () => {
    const res = await fetch(`${BASE}/api/skills/download-all`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') || '', /zip/i);
    await res.body.cancel(); // avoid pulling the full (possibly large) archive
  });
});

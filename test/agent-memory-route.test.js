/**
 * GET /api/agents/:name/memory -- the read-only "Open memory" view: the pack's MEMORY.md text and
 * the list of its MEMORY/ topic files. Read only (no write route exists); a private agent is
 * served too (the owner's own app) and marked `private`. Temp root only.
 */
import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import express from 'express';
import agentsRouter from '../scripts/dashboard/server/routes/agent/agents.js';

const servers = [];
after(() => { for (const s of servers) s.close(); });

const agent = (isPrivate) => `---\ndescription: d\nkind: owner\nprivate: ${isPrivate}\nbudget_runs_per_week: 0\nwake_schedule:\nwake_email:\nwake_email_account:\nwake_deadline_within:\nskills:\ncolor: #22c55e\n---\n# Agent: A\n`;

async function seed() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-memory-route-'));
  const agentsDir = path.join(root, 'AGENTS');
  for (const d of ['MEMORY', 'CONFIG']) fs.mkdirSync(path.join(root, d), { recursive: true });
  const pack = (slug, isPrivate, memory) => {
    fs.mkdirSync(path.join(agentsDir, slug), { recursive: true });
    fs.writeFileSync(path.join(agentsDir, slug, 'agent.md'), agent(isPrivate));
    if (memory !== null) fs.writeFileSync(path.join(agentsDir, slug, 'MEMORY.md'), memory);
  };
  pack('open', false, '# Memory\n\n## 1. State\nall good\n');
  pack('secret', true, '# Memory\n\n## 1. State\nprivate facts\n');
  pack('empty', false, null);
  const topics = path.join(agentsDir, 'open', 'MEMORY');
  fs.mkdirSync(path.join(topics, 'journal'), { recursive: true });
  fs.writeFileSync(path.join(topics, 'taxes.md'), 'x');
  fs.writeFileSync(path.join(topics, 'journal', '2026-11.md'), 'y');
  fs.writeFileSync(path.join(topics, 'notes.txt'), 'z');
  const app = express();
  app.use(express.json());
  app.use('/api/agents', agentsRouter(agentsDir, {
    homedir: root, configDir: path.join(root, 'CONFIG'), memoryDir: path.join(root, 'MEMORY'), projectRoot: root, skillsDirs: [],
  }));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  servers.push(server);
  const call = async (method, p) => {
    const r = await fetch(`http://127.0.0.1:${server.address().port}/api/agents${p}`, { method });
    return { status: r.status, body: await r.json().catch(() => null), cache: r.headers.get('cache-control') };
  };
  return { call, agentsDir };
}

test('the memory text and the topic files, as paths under MEMORY/, sorted', async () => {
  const s = await seed();
  const r = await s.call('GET', '/open/memory');
  assert.equal(r.status, 200);
  // L4: memory text is never stored by a browser or a proxy.
  assert.equal(r.cache, 'no-store');
  assert.deepEqual(r.body, {
    agent: 'open', private: false, memory: '# Memory\n\n## 1. State\nall good\n',
    topics: ['journal/2026-11.md', 'notes.txt', 'taxes.md'],
  });
});

test('a private agent is served to the owner and marked private; no MEMORY/ folder is an empty list', async () => {
  const s = await seed();
  const r = await s.call('GET', '/secret/memory');
  assert.equal(r.status, 200);
  assert.equal(r.cache, 'no-store');
  assert.equal(r.body.private, true);
  assert.match(r.body.memory, /private facts/);
  assert.deepEqual(r.body.topics, []);
});

test('an unknown agent is 404; a pack with no MEMORY.md is 404 naming the file', async () => {
  const s = await seed();
  assert.equal((await s.call('GET', '/nobody/memory')).status, 404);
  const r = await s.call('GET', '/empty/memory');
  assert.equal(r.status, 404);
  assert.match(r.body.error, /MEMORY\.md/);
});

test('the view is read only: no write method is routed', async () => {
  const s = await seed();
  const before = fs.readFileSync(path.join(s.agentsDir, 'open', 'MEMORY.md'), 'utf8');
  for (const method of ['PUT', 'POST', 'DELETE', 'PATCH']) {
    const r = await s.call(method, '/open/memory');
    assert.ok(r.status === 404 || r.status === 405, `${method} answered ${r.status}`);
  }
  assert.equal(fs.readFileSync(path.join(s.agentsDir, 'open', 'MEMORY.md'), 'utf8'), before);
  assert.ok(fs.existsSync(path.join(s.agentsDir, 'open', 'agent.md')));
});

import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import express from 'express';
import { createCatalogCache } from '../scripts/core/skill-agent-catalog.js';
import skillsRouter from '../scripts/dashboard/server/routes/agent/skills.js';
import { agentText, writePack } from './helpers/agent-pack-fixture.js';
import agentsRouter from '../scripts/dashboard/server/routes/agent/agents.js';

// ---------------------------------------------------------------------------
// createCatalogCache -- pure unit tests with an injectable clock
// ---------------------------------------------------------------------------

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function harness(maxAgeMs = 1000) {
  const clock = { t: 0 };
  const calls = [];
  const pending = [];
  const cache = createCatalogCache({
    maxAgeMs,
    now: () => clock.t,
    load: () => { const d = deferred(); calls.push(d); pending.push(d); return d.promise; },
  });
  return { cache, clock, calls };
}

const tick = () => new Promise(r => setImmediate(r));

describe('createCatalogCache', () => {
  it('first get() awaits load once; concurrent get()s share that one call', async () => {
    const { cache, calls } = harness();
    const a = cache.get();
    const b = cache.get();
    await tick();
    assert.equal(calls.length, 1);
    calls[0].resolve(['v1']);
    assert.deepEqual(await a, ['v1']);
    assert.deepEqual(await b, ['v1']);
  });

  it('a get() within maxAgeMs does not call load', async () => {
    const { cache, clock, calls } = harness(1000);
    const first = cache.get();
    await tick();
    calls[0].resolve('v1');
    await first;
    clock.t = 999;
    assert.equal(await cache.get(), 'v1');
    assert.equal(calls.length, 1);
  });

  it('past maxAgeMs returns the stale value at once and starts ONE background reload', async () => {
    const { cache, clock, calls } = harness(1000);
    const first = cache.get();
    await tick();
    calls[0].resolve('v1');
    await first;
    clock.t = 1000;
    assert.equal(await cache.get(), 'v1', 'stale value returned without waiting');
    assert.equal(await cache.get(), 'v1', 'second stale read does not start a second reload');
    assert.equal(calls.length, 2);
    calls[1].resolve('v2');
    await tick();
    assert.equal(await cache.get(), 'v2', 'next get() sees the new value');
    assert.equal(calls.length, 2, 'new value is fresh: no further load');
  });

  it('invalidate() makes the next get() await a fresh load', async () => {
    const { cache, calls } = harness(1000);
    const first = cache.get();
    await tick();
    calls[0].resolve('v1');
    await first;
    cache.invalidate();
    const next = cache.get();
    await tick();
    assert.equal(calls.length, 2);
    let settled = false;
    next.then(() => { settled = true; });
    await tick();
    assert.equal(settled, false, 'get() waits for the fresh load, not the old value');
    calls[1].resolve('v2');
    assert.equal(await next, 'v2');
  });

  it('a load that was in flight when invalidate() ran is not cached', async () => {
    const { cache, calls } = harness(1000);
    const stale = cache.get();
    await tick();
    cache.invalidate();
    const fresh = cache.get();
    await tick();
    assert.equal(calls.length, 2, 'invalidate starts a new flight instead of joining the old one');
    calls[0].resolve('read-before-write');
    await stale;
    calls[1].resolve('read-after-write');
    assert.equal(await fresh, 'read-after-write');
    assert.equal(await cache.get(), 'read-after-write');
  });

  it('a failed FIRST load rejects that get() and the next get() retries', async () => {
    const { cache, calls } = harness();
    const a = cache.get();
    await tick();
    calls[0].reject(new Error('boom'));
    await assert.rejects(a, /boom/);
    const b = cache.get();
    await tick();
    assert.equal(calls.length, 2);
    calls[1].resolve('ok');
    assert.equal(await b, 'ok');
  });

  it('a failed BACKGROUND reload is logged, keeps the stale value, and the next get() retries', async () => {
    const { cache, clock, calls } = harness(1000);
    const first = cache.get();
    await tick();
    calls[0].resolve('v1');
    await first;
    clock.t = 5000;

    const logged = [];
    const origError = console.error;
    console.error = (...args) => { logged.push(args.join(' ')); };
    try {
      assert.equal(await cache.get(), 'v1');
      calls[1].reject(new Error('disk gone'));
      await tick();
      assert.equal(logged.length, 1);
      assert.match(logged[0], /disk gone/);
      assert.equal(await cache.get(), 'v1', 'stale value still served');
      assert.equal(calls.length, 3, 'the next get() started another attempt');
      calls[2].resolve('v2');
      await tick();
      assert.equal(await cache.get(), 'v2');
    } finally {
      console.error = origError;
    }
  });
});

// ---------------------------------------------------------------------------
// Routes -- in-process, over temp dirs and a temp homedir
// ---------------------------------------------------------------------------

const servers = [];
const tmpDirs = [];
afterEach(() => {
  while (servers.length) servers.pop().close();
  while (tmpDirs.length) fs.rmSync(tmpDirs.pop(), { recursive: true, force: true });
});

function write(p, c) { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, c); }

function seed() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'catalog-cache-routes-'));
  tmpDirs.push(root);
  const skillsDir = path.join(root, 'app', '.pi', 'skills');
  const agentsDir = path.join(root, 'AGENTS');
  const configDir = path.join(root, 'CONFIG');
  const memoryDir = path.join(root, 'MEMORY');
  const home = path.join(root, 'home');
  fs.mkdirSync(configDir, { recursive: true });
  fs.mkdirSync(memoryDir, { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  write(path.join(skillsDir, 'alpha', 'SKILL.md'), '---\ndescription: Alpha does things\n---\nbody');
  write(path.join(skillsDir, 'beta', 'SKILL.md'), '---\ndescription: Beta does things\n---\nbody');
  writePack(agentsDir, 'reviewer', { description: 'Reviews things' });

  const app = express();
  app.use(express.json());
  app.use('/api/skills', skillsRouter([skillsDir], { homedir: home, configDir }));
  app.use('/api/agents', agentsRouter(agentsDir, {
    homedir: home, configDir, memoryDir, projectRoot: root,
    skillsDirs: [skillsDir],
  }));
  const server = app.listen(0);
  servers.push(server);
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (method, p, body) => fetch(base + p, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const skillNames = async () => (await (await call('GET', '/api/skills')).json()).skills.map(s => s.name).sort();
  const agentNames = async () => (await (await call('GET', '/api/agents')).json()).map(a => a.name).sort();
  return { root, skillsDir, agentsDir, call, skillNames, agentNames };
}

describe('skills routes keep the cached list honest', () => {
  it('delete then list omits the skill; restore then list includes it again', async () => {
    const s = seed();
    assert.deepEqual(await s.skillNames(), ['alpha', 'beta']);
    assert.equal((await s.call('DELETE', '/api/skills/alpha')).status, 200);
    assert.deepEqual(await s.skillNames(), ['beta']);
    assert.equal((await s.call('POST', '/api/skills/alpha/restore')).status, 200);
    assert.deepEqual(await s.skillNames(), ['alpha', 'beta']);
  });

  it('PUT that changes a description shows in the list at once', async () => {
    const s = seed();
    await s.skillNames();
    const res = await s.call('PUT', '/api/skills/alpha', { content: '---\ndescription: Alpha was rewritten\n---\nbody' });
    assert.equal(res.status, 200);
    const { skills } = await (await s.call('GET', '/api/skills')).json();
    assert.equal(skills.find(x => x.name === 'alpha').instructions, 'Alpha was rewritten');
  });

  it('GET /:name and download resolve through the cache', async () => {
    const s = seed();
    const one = await s.call('GET', '/api/skills/beta');
    assert.equal(one.status, 200);
    assert.equal((await one.json()).name, 'beta');
    assert.equal((await s.call('GET', '/api/skills/nope')).status, 404);
    const zip = await s.call('GET', '/api/skills/beta/download');
    assert.equal(zip.status, 200);
    assert.equal(Buffer.from(await zip.arrayBuffer()).subarray(0, 2).toString(), 'PK');
  });
});

describe('agents routes keep the cached list honest', () => {
  it('create then list includes it; update shows; delete omits; restore includes; permanent delete removes', async () => {
    const s = seed();
    assert.deepEqual(await s.agentNames(), ['reviewer']);

    const created = await s.call('POST', '/api/agents', { name: 'planner', content: agentText({ description: 'Plans the work' }) });
    assert.equal(created.status, 201);
    assert.deepEqual(await s.agentNames(), ['planner', 'reviewer']);

    const put = await s.call('PUT', '/api/agents/planner', { content: agentText({ description: 'Plans differently' }) });
    assert.equal(put.status, 200);
    const list = await (await s.call('GET', '/api/agents')).json();
    assert.equal(list.find(a => a.name === 'planner').role, 'Plans differently');

    assert.equal((await s.call('DELETE', '/api/agents/planner')).status, 200);
    assert.deepEqual(await s.agentNames(), ['reviewer']);
    assert.equal((await s.call('POST', '/api/agents/planner/restore')).status, 200);
    assert.deepEqual(await s.agentNames(), ['planner', 'reviewer']);

    assert.equal((await s.call('DELETE', '/api/agents/planner')).status, 200);
    assert.equal((await s.call('DELETE', '/api/agents/planner/delete-permanent')).status, 200);
    assert.deepEqual(await s.agentNames(), ['reviewer']);
  });

  it('GET /:name and download resolve through the cache', async () => {
    const s = seed();
    const one = await s.call('GET', '/api/agents/reviewer');
    assert.equal(one.status, 200);
    const body = await one.json();
    assert.match(body.content, /description: Reviews things/);
    assert.deepEqual(body.findings, []);
    assert.equal((await s.call('GET', '/api/agents/nope')).status, 404);
    assert.equal((await s.call('GET', '/api/agents/reviewer/download')).status, 200);
  });
});

describe('the list path does no synchronous filesystem work', () => {
  const NAMES = ['readFileSync', 'readdirSync', 'realpathSync', 'existsSync'];

  async function withSyncFsForbidden(fn) {
    const saved = {};
    for (const n of NAMES) {
      saved[n] = fs[n];
      fs[n] = () => { throw new Error(`sync fs call on the request path: ${n}`); };
    }
    try { return await fn(); } finally { for (const n of NAMES) fs[n] = saved[n]; }
  }

  it('GET /api/skills and /api/agents: cold build, then warm cache, with sync fs stubbed to throw', async () => {
    const s = seed();
    await withSyncFsForbidden(async () => {
      for (let i = 0; i < 2; i++) {
        const sk = await s.call('GET', '/api/skills');
        assert.equal(sk.status, 200, `skills pass ${i}`);
        assert.equal((await sk.json()).skills.length, 2);
        const ag = await s.call('GET', '/api/agents');
        assert.equal(ag.status, 200, `agents pass ${i}`);
        assert.equal((await ag.json()).length, 1);
      }
    });
  });
});

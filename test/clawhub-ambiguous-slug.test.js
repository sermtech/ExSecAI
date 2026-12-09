// LIBA-02: ClawHub answers 409 AMBIGUOUS_SKILL_SLUG for a bare slug several
// owners publish (`sonoscli`), so preview/detail/versions were a generic 500.
// Browse and search items carry `ownerHandle`; the owner-qualified request is
// `/skills/<slug>?owner=<handle>` (probed live 2026-10-27, GET only). Upstream
// is MOCKED here: nothing is fetched and nothing is installed outside a temp dir.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import express from 'express';
import { ClawHubService, parseSkillRef } from '../scripts/dashboard/server/lib/clawhub-service.js';
import registryRouter from '../scripts/dashboard/server/routes/agent/registry.js';

const realFetch = globalThis.fetch;
let calls;

const AMBIGUOUS = {
  code: 'AMBIGUOUS_SKILL_SLUG',
  message: 'Found multiple skills with the slug "sonoscli"; specify which one you want to install:',
  slug: 'sonoscli',
  matches: [
    { ownerHandle: 'steipete', slug: 'sonoscli', ref: '@steipete/sonoscli', url: 'https://clawhub.ai/steipete/skills/sonoscli' },
    { ownerHandle: 'aperdigaokbk', slug: 'sonoscli', ref: '@aperdigaokbk/sonoscli', url: 'https://clawhub.ai/aperdigaokbk/skills/sonoscli' },
  ],
};
const DETAIL = {
  skill: { slug: 'sonoscli', displayName: 'Sonoscli', summary: 'Control Sonos', stats: { downloads: 5, stars: 2 } },
  owner: { handle: 'steipete' },
  latestVersion: { version: '1.0.0' },
};
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function upstream(url) {
  const u = new URL(url);
  const owner = u.searchParams.get('owner');
  if (u.pathname === '/api/v1/skills' ) {
    return json(200, { items: [{ ownerHandle: 'steipete', slug: 'sonoscli', displayName: 'Sonoscli', stats: {} }], nextCursor: null });
  }
  if (u.pathname === '/api/v1/search') {
    return json(200, { results: [{ ownerHandle: 'aperdigaokbk', slug: 'sonoscli', displayName: 'Sonoscli', score: 3 }] });
  }
  if (!u.pathname.startsWith('/api/v1/skills/sonoscli')) return json(404, { message: 'Skill not found' });
  if (!owner) return json(409, AMBIGUOUS);
  if (owner !== 'steipete') return json(404, { message: 'Skill not found' });
  if (u.pathname.endsWith('/file')) return new Response('# Sonoscli\n', { status: 200 });
  if (u.pathname.endsWith('/versions')) return json(200, { items: [{ version: '1.0.0' }] });
  return json(200, DETAIL);
}

beforeEach(() => {
  calls = [];
  globalThis.fetch = async (url, opts) => {
    const s = String(url);
    if (s.startsWith('http://127.0.0.1')) return realFetch(url, opts); // the test's own server
    calls.push(s);
    return upstream(s);
  };
});
afterEach(() => { globalThis.fetch = realFetch; });

function makeService() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clawhub-'));
  const skillsDir = path.join(root, 'skills');
  const configDir = path.join(root, 'CONFIG');
  return { svc: new ClawHubService(root, skillsDir, configDir), root, skillsDir, configDir };
}

test('parseSkillRef reads a bare slug and an owner-qualified ref, and refuses junk', () => {
  assert.deepEqual(parseSkillRef('sonoscli'), { slug: 'sonoscli', owner: null, ref: 'sonoscli' });
  assert.deepEqual(parseSkillRef('@steipete/sonoscli'), { slug: 'sonoscli', owner: 'steipete', ref: '@steipete/sonoscli' });
  for (const bad of ['', '@steipete', '@/x', '@a/b/c', '../x', 'a/b', '@a/../b']) {
    assert.throws(() => parseSkillRef(bad), (e) => e.status === 400, bad);
  }
});

test('browse and search items carry the owner and an owner-qualified ref', async () => {
  const { svc } = makeService();
  const b = await svc.browse({});
  assert.equal(b.skills[0].owner, 'steipete');
  assert.equal(b.skills[0].ref, '@steipete/sonoscli');
  const s = await svc.search('sonos');
  assert.equal(s.skills[0].owner, 'aperdigaokbk');
  assert.equal(s.skills[0].ref, '@aperdigaokbk/sonoscli');
});

test('detail, preview and versions by ref ask upstream for that owner', async () => {
  const { svc } = makeService();
  const d = await svc.getSkillDetails('@steipete/sonoscli');
  assert.equal(d.author, 'steipete');
  assert.equal(d.ref, '@steipete/sonoscli');
  assert.equal((await svc.previewSkillContent('@steipete/sonoscli')).content, '# Sonoscli\n');
  assert.deepEqual(await svc.getVersionHistory('@steipete/sonoscli'), [{ version: '1.0.0' }]);
  assert.ok(calls.every(u => new URL(u).searchParams.get('owner') === 'steipete'), calls.join('\n'));
});

test('an ambiguous bare slug is a 409 naming every owner-qualified match', async () => {
  const { svc } = makeService();
  await assert.rejects(svc.getSkillDetails('sonoscli'), (e) => {
    assert.equal(e.status, 409);
    assert.equal(e.code, 'AMBIGUOUS_SKILL_SLUG');
    assert.deepEqual(e.matches.map(m => m.ref), ['@steipete/sonoscli', '@aperdigaokbk/sonoscli']);
    assert.match(e.message, /@steipete\/sonoscli/);
    return true;
  });
});

test('routes answer 409 with the matches, 404 for an unknown owner, 400 for a bad ref -- never a bare 500', async () => {
  const { root, skillsDir, configDir } = makeService();
  const app = express();
  app.use(express.json());
  app.use('/api/registry', registryRouter(root, skillsDir, configDir));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(r => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}/api/registry`;
  try {
    for (const p of ['/skills/sonoscli', '/skills/sonoscli/preview', '/skills/sonoscli/versions']) {
      const r = await fetch(base + p);
      assert.equal(r.status, 409, p);
      const body = await r.json();
      assert.equal(body.code, 'AMBIGUOUS_SKILL_SLUG');
      assert.equal(body.matches[0].ref, '@steipete/sonoscli');
      assert.match(body.error, /sonoscli/);
    }
    const ok = await fetch(`${base}/skills/${encodeURIComponent('@steipete/sonoscli')}`);
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).ref, '@steipete/sonoscli');
    const missing = await fetch(`${base}/skills/${encodeURIComponent('@nobody/sonoscli')}`);
    assert.equal(missing.status, 404);
    const bad = await fetch(`${base}/skills/${encodeURIComponent('@a/b/c')}`);
    assert.equal(bad.status, 400);
    const inst = await fetch(`${base}/install`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ slug: 'sonoscli' }),
    });
    assert.equal(inst.status, 409);
    assert.ok(!fs.existsSync(path.join(skillsDir, 'sonoscli')), 'nothing installed on an ambiguous slug');
  } finally {
    server.close();
  }
});

test('install by ref fetches that owner\'s SKILL.md and records the ref (temp dir only)', async () => {
  const { svc, skillsDir } = makeService();
  const out = await svc.installSkill('@steipete/sonoscli');
  assert.equal(fs.readFileSync(path.join(skillsDir, 'sonoscli', 'SKILL.md'), 'utf8'), '# Sonoscli\n');
  assert.equal(out.skill.ref, '@steipete/sonoscli');
  assert.equal(out.skill.owner, 'steipete');
  assert.ok(calls.every(u => new URL(u).searchParams.get('owner') === 'steipete'), calls.join('\n'));
});

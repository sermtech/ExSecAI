/**
 * Expert Page server surface over agent PACKS (AGENTS/<slug>/agent.md):
 *   GET  /api/agents, GET /api/agents/:name -- raw text, findings, resolved profile
 *   POST /api/agents, PUT /api/agents/:name -- raw agent.md text, validated, all or nothing
 *   GET  /api/agents/:name/insights         -- that expert's attributed insights, plus an
 *                                              honest count of the ones that predate
 *                                              attribution.
 *
 * The router factory is exercised directly with injected deps rather than by
 * spawning index.js: these endpoints touch only dirs the factory is handed, so a
 * real server would add a 15s boot and a port for nothing.
 */
import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import express from 'express';
import agentsRouter from '../scripts/dashboard/server/routes/agent/agents.js';
import { agentText, writePack } from './helpers/agent-pack-fixture.js';

const servers = [];
after(() => { for (const s of servers) s.close(); });

/**
 * Seed a throwaway DATA_ROOT: AGENTS/<slug>/agent.md packs (each value is full text or
 * agentText options), MEMORY/evolution/insights.md, CONFIG/advanced-settings.json and
 * SKILLS/<name>/SKILL.md. `homedir` is pinned at the temp root so the catalog cannot
 * reach this machine's global Pi / Claude plugin agents or skills.
 */
function seed({ agents = {}, insights = null, settings = {}, skills = [], onAgentsChanged } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'expert-routes-'));
  const agentsDir = path.join(root, 'AGENTS');
  const memoryDir = path.join(root, 'MEMORY');
  const configDir = path.join(root, 'CONFIG');
  const skillsDir = path.join(root, 'SKILLS');
  fs.mkdirSync(agentsDir, { recursive: true });
  fs.mkdirSync(memoryDir, { recursive: true });
  fs.mkdirSync(configDir, { recursive: true });
  for (const [name, content] of Object.entries(agents)) writePack(agentsDir, name, content);
  for (const sk of skills) {
    fs.mkdirSync(path.join(skillsDir, sk), { recursive: true });
    fs.writeFileSync(path.join(skillsDir, sk, 'SKILL.md'), `# ${sk}\n`);
  }
  if (insights !== null) {
    fs.mkdirSync(path.join(memoryDir, 'evolution'), { recursive: true });
    fs.writeFileSync(path.join(memoryDir, 'evolution', 'insights.md'), insights);
  }
  fs.writeFileSync(path.join(configDir, 'advanced-settings.json'), JSON.stringify(settings));

  const app = express();
  app.use(express.json());
  app.use('/api/agents', agentsRouter(agentsDir, {
    homedir: root,
    configDir,
    memoryDir,
    projectRoot: root,
    skillsDirs: [skillsDir],
    onAgentsChanged,
  }));
  const server = app.listen(0);
  servers.push(server);
  const base = `http://127.0.0.1:${server.address().port}`;
  const send = (method) => (p, body) => fetch(base + p, {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return {
    root, agentsDir, memoryDir, configDir,
    get: (p) => fetch(base + p), put: send('PUT'), post: send('POST'), del: send('DELETE'),
  };
}

/** One insight section in the real on-disk format. */
function insight(id, { type = 'Pattern', title = 'T', date = '2026-08-01', agent = null } = {}) {
  return `## ${type}: ${title}
- ID: ${id}
- Date: ${date}
- Context: chat-session
${agent ? `- Agent: ${agent}\n` : ''}- Score: 0
- Uses: 0

Body text.
`;
}

// ---------------------------------------------------------------------------
// GET /api/agents/:name -- content, findings, profile
// ---------------------------------------------------------------------------

test('GET returns the raw agent.md text, the profile and no findings for a clean pack', async () => {
  const text = agentText({ persona: 'Plans things.', skills: 'smart-crawler' });
  const s = seed({ agents: { planner: text }, skills: ['smart-crawler'] });
  const res = await s.get('/api/agents/planner');
  assert.equal(res.status, 200);
  const body = await res.json();

  assert.equal(body.name, 'planner');
  assert.equal(body.content, text, 'raw text, byte for byte');
  assert.equal(body.source, 'App');
  assert.equal(body.editable, true);
  assert.equal(body.external, false);
  assert.deepEqual(body.findings, []);
  assert.equal(body.profileError, null);
  assert.equal(body.profile.name, 'planner');
  assert.match(body.profile.body, /Plans things\./);
  assert.equal(body.profile.frontmatter.kind, 'specialist');
  assert.deepEqual(body.profile.skills, ['smart-crawler']);
  assert.equal('role' in body, false, 'the section fields are gone');
  assert.equal('workspaceId' in body, false);
});

test('a listed skill that is not installed is a warning finding, not an error', async () => {
  const s = seed({ agents: { a: { skills: 'ghost-skill' } } });
  const body = await (await s.get('/api/agents/a')).json();
  assert.equal(body.findings.length, 1);
  assert.equal(body.findings[0].level, 'warning');
  assert.match(body.findings[0].message, /ghost-skill/);
  assert.equal(body.profileError, null, 'a warning does not stop the profile');
});

test('an invalid pack answers 200 with error findings and a profileError, not a 500', async () => {
  const s = seed({ agents: { bad: '---\nharness: crush\n---\n# Bad\n' } });
  const res = await s.get('/api/agents/bad');
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.ok(body.findings.some(f => f.level === 'error'));
  assert.equal(body.profile, null);
  assert.equal(body.profileError.field, null);
  assert.ok(body.profileError.message.length > 0);
  assert.match(body.content, /harness: crush/, 'the text is still there to fix');
});

test('the list carries external and findings per agent; a flat file in AGENTS/ is not listed', async () => {
  const s = seed({ agents: { good: {}, bad: '# Bad\n' } });
  const globalDir = path.join(s.root, '.pi', 'agent', 'agents');
  fs.mkdirSync(globalDir, { recursive: true });
  fs.writeFileSync(path.join(globalDir, 'scout.md'), '---\ndescription: Scouts.\n---\n# Scout\n');
  fs.writeFileSync(path.join(s.agentsDir, 'old-flat.md'), '# Old flat role\n');

  const list = await (await s.get('/api/agents')).json();
  const by = Object.fromEntries(list.map(a => [a.id, a]));
  assert.deepEqual(Object.keys(by).sort(), ['Global Pi:scout', 'bad', 'good']);
  assert.equal(by.good.external, false);
  assert.deepEqual(by.good.findings, []);
  assert.equal(by.good.fileName, 'agent.md');
  assert.ok(by.bad.findings.some(f => f.level === 'error'));
  assert.equal(by['Global Pi:scout'].external, true);
  assert.deepEqual(by['Global Pi:scout'].findings, []);
});

test('an external agent is read-only and has no profile', async () => {
  const s = seed({ agents: {} });
  const globalDir = path.join(s.root, '.pi', 'agent', 'agents');
  fs.mkdirSync(globalDir, { recursive: true });
  fs.writeFileSync(path.join(globalDir, 'scout.md'), '---\nharness: claude-code\n---\n# Scout\n');

  const body = await (await s.get('/api/agents/Global%20Pi:scout')).json();
  assert.equal(body.editable, false);
  assert.equal(body.external, true);
  assert.equal(body.profile, null);
  assert.equal(body.profileError, null);
  assert.deepEqual(body.findings, []);

  const put = await s.put('/api/agents/Global%20Pi:scout', { content: agentText() });
  assert.equal(put.status, 403);
  assert.match(fs.readFileSync(path.join(globalDir, 'scout.md'), 'utf8'), /harness: claude-code/, 'untouched');
});

test('an unknown agent is still a 404', async () => {
  const s = seed({ agents: {} });
  const res = await s.get('/api/agents/nobody');
  assert.equal(res.status, 404);
});

test('the body cap and the installed skills are read per request, not captured at mount', async () => {
  // A cap pinned at mount time would let a write through that the next chat turn
  // refuses to load -- the exact drift this endpoint exists to prevent.
  const s = seed({ agents: { p: { persona: 'x'.repeat(200) } }, settings: { agent_role_max_chars: 100000 } });
  assert.deepEqual((await (await s.get('/api/agents/p')).json()).findings, []);

  fs.writeFileSync(path.join(s.configDir, 'advanced-settings.json'), JSON.stringify({ agent_role_max_chars: 100 }));
  const body = await (await s.get('/api/agents/p')).json();
  assert.ok(body.findings.some(f => f.level === 'error' && f.where === 'body'));
});

// ---------------------------------------------------------------------------
// POST / and PUT /:name -- raw text, validated, all or nothing
// ---------------------------------------------------------------------------

test('POST creates the pack folder and agent.md; findings may hold warnings', async () => {
  const s = seed({ agents: {} });
  const text = agentText({ skills: 'ghost-skill' });
  const res = await s.post('/api/agents', { name: 'fresh', content: text });
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.equal(body.name, 'fresh');
  assert.equal(body.findings.length, 1);
  assert.equal(body.findings[0].level, 'warning');
  assert.equal(fs.readFileSync(path.join(s.agentsDir, 'fresh', 'agent.md'), 'utf8'), text);
  assert.ok((await (await s.get('/api/agents')).json()).some(a => a.id === 'fresh'), 'the list cache was invalidated');
});

test('POST also writes a valid MEMORY.md whose section 1 holds the description', async () => {
  const s = seed({ agents: {} });
  const res = await s.post('/api/agents', { name: 'withmem', content: agentText({ description: 'Owns the MEM-JOB line.' }) });
  assert.equal(res.status, 201);
  const memory = fs.readFileSync(path.join(s.agentsDir, 'withmem', 'MEMORY.md'), 'utf8');
  assert.match(memory, /^# MEMORY -- withmem\n/);
  assert.match(memory, /## 1\. What this is[^\n]*\n- Owns the MEM-JOB line\.\n/);
  const listed = (await (await s.get('/api/agents')).json()).find(a => a.id === 'withmem');
  assert.deepEqual(listed.findings.filter(f => f.level === 'error'), []);
});

test('POST refuses a name that is not a pack name, naming it', async () => {
  const s = seed({ agents: {} });
  for (const name of ['../evil', '_hidden', 'a b', '..', undefined]) {
    const res = await s.post('/api/agents', { name, content: agentText() });
    assert.equal(res.status, 400, String(name));
    assert.match((await res.json()).error, /not a pack name/);
  }
  assert.deepEqual(fs.readdirSync(s.agentsDir), []);
});

test('POST answers 409 for an existing pack and for an old flat file of that name', async () => {
  const s = seed({ agents: { taken: {} } });
  fs.writeFileSync(path.join(s.agentsDir, 'flat.md'), '# old\n');
  assert.equal((await s.post('/api/agents', { name: 'taken', content: agentText() })).status, 409);
  assert.equal((await s.post('/api/agents', { name: 'flat', content: agentText() })).status, 409);
  assert.equal(fs.existsSync(path.join(s.agentsDir, 'flat')), false);
});

test('POST with an error finding is 400 with the findings and writes nothing', async () => {
  const s = seed({ agents: {} });
  const res = await s.post('/api/agents', { name: 'broken', content: '# no frontmatter\n' });
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.ok(body.error);
  assert.ok(body.findings.some(f => f.level === 'error'));
  assert.equal(fs.existsSync(path.join(s.agentsDir, 'broken')), false, 'no folder left behind');
  assert.equal((await s.post('/api/agents', { name: 'nocontent' })).status, 400);
});

test('PUT replaces agent.md with the raw text and answers the findings', async () => {
  const s = seed({ agents: { p: { persona: 'Old.' } } });
  const next = agentText({ persona: 'New persona.' });
  const res = await s.put('/api/agents/p', { content: next });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { name: 'p', findings: [] });
  assert.equal(fs.readFileSync(path.join(s.agentsDir, 'p', 'agent.md'), 'utf8'), next);
  assert.equal((await (await s.get('/api/agents/p')).json()).content, next, 'the read sees the write');
});

test('PUT with an error finding is 400 and the file is untouched', async () => {
  const old = agentText({ persona: 'Keep me.' });
  const s = seed({ agents: { p: old } });
  const res = await s.put('/api/agents/p', { content: old.replace('kind: specialist', 'kind: wizard') });
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.ok(body.findings.some(f => f.level === 'error'), JSON.stringify(body.findings));
  assert.equal(fs.readFileSync(path.join(s.agentsDir, 'p', 'agent.md'), 'utf8'), old);
  assert.equal((await s.put('/api/agents/p', {})).status, 400, 'content is required');
  assert.equal((await s.put('/api/agents/nobody', { content: old })).status, 404);
});

// ---------------------------------------------------------------------------
// GET /api/agents/:name/insights
// ---------------------------------------------------------------------------

test('against the REAL current format (no Agent: line anywhere) every insight is unattributed', async () => {
  // Day one on the live root: 334 insights, none attributed. An endpoint that
  // reported an empty list with no count would ship fully built and permanently
  // empty-looking.
  const s = seed({
    agents: { doc: {} },
    insights: insight('ins_1') + '\n' + insight('ins_2') + '\n' + insight('ins_3'),
  });
  const res = await s.get('/api/agents/doc/insights');
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.agent, 'doc');
  assert.deepEqual(body.insights, []);
  assert.equal(body.unattributedCount, 3);
  assert.equal(body.totalCount, 3);
});

test('once the Agent: line appears, only that experts insights come back', async () => {
  const s = seed({
    agents: { doc: {}, other: {} },
    insights: [
      insight('ins_mine', { title: 'Mine', agent: 'doc' }),
      insight('ins_theirs', { title: 'Theirs', agent: 'other' }),
      insight('ins_legacy', { title: 'Legacy' }),
    ].join('\n'),
  });
  const body = await (await s.get('/api/agents/doc/insights')).json();
  assert.equal(body.insights.length, 1);
  assert.equal(body.insights[0].id, 'ins_mine');
  assert.equal(body.insights[0].agent, 'doc');
  assert.equal(body.insights[0].type, 'Pattern');
  assert.equal(body.insights[0].title, 'Mine');
  assert.equal(body.unattributedCount, 1, 'only ins_legacy predates attribution');
  assert.equal(body.totalCount, 3);
});

test('no insights file at all is an empty answer, not a crash', async () => {
  const s = seed({ agents: { doc: {} } });
  const res = await s.get('/api/agents/doc/insights');
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(body.insights, []);
  assert.equal(body.unattributedCount, 0);
  assert.equal(body.totalCount, 0);
});

test('insights for an unknown agent is a 404', async () => {
  const s = seed({ agents: {}, insights: insight('ins_1') });
  const res = await s.get('/api/agents/nobody/insights');
  assert.equal(res.status, 404);
});

test('an invalid expert still serves its insights', async () => {
  // The profile is broken, the attribution is not; one bad field must not take
  // the whole page down.
  const s = seed({
    agents: { bad: '---\nharness: crush\n---\n# Bad\n' },
    insights: insight('ins_1', { agent: 'bad' }),
  });
  const body = await (await s.get('/api/agents/bad/insights')).json();
  assert.equal(body.insights.length, 1);
  assert.equal(body.unattributedCount, 0);
});

// ---------------------------------------------------------------------------
// Wake-up tasks follow the pack (scripts/core/agent-wake-sync.js)

test('onAgentsChanged runs after a successful create, update, delete and restore, and not after a refused write', async () => {
  let calls = 0;
  const s = seed({ agents: { doc: {} }, onAgentsChanged: async () => { calls++; } });
  assert.equal((await s.post('/api/agents', { name: 'fresh', content: agentText() })).status, 201);
  assert.equal(calls, 1);
  assert.equal((await s.put('/api/agents/fresh', { content: agentText({ description: 'Changed.' }) })).status, 200);
  assert.equal(calls, 2);
  assert.equal((await s.put('/api/agents/fresh', { content: 'no frontmatter' })).status, 400);
  assert.equal((await s.post('/api/agents', { name: 'doc', content: agentText() })).status, 409);
  assert.equal(calls, 2, 'a refused write must not sync');
  assert.equal((await s.del('/api/agents/fresh')).status, 200);
  assert.equal(calls, 3);
  assert.equal((await s.post('/api/agents/fresh/restore', {})).status, 200);
  assert.equal(calls, 4);
});

test('a failing onAgentsChanged is a 500, not a swallowed error', async () => {
  const s = seed({ agents: {}, onAgentsChanged: async () => { throw new Error('sync boom'); } });
  const res = await s.post('/api/agents', { name: 'fresh', content: agentText() });
  assert.equal(res.status, 500);
});

// ---------------------------------------------------------------------------
// Construction
// ---------------------------------------------------------------------------

test('the router refuses to construct without the dirs its endpoints need', () => {
  // A router built without memoryDir would serve every route and fail the first
  // time someone opened an expert page -- a misconfiguration found by a person
  // instead of by the process that made it.
  const ok = { configDir: 'E:/tmp/CONFIG', memoryDir: 'E:/tmp/MEMORY', projectRoot: 'E:/tmp', skillsDirs: [] };
  assert.throws(() => agentsRouter('E:/tmp/AGENTS', { ...ok, memoryDir: undefined }), /memoryDir/);
  assert.throws(() => agentsRouter('E:/tmp/AGENTS', { ...ok, projectRoot: undefined }), /projectRoot/);
  assert.throws(() => agentsRouter('E:/tmp/AGENTS', { ...ok, skillsDirs: undefined }), /skillsDirs/);
});

// ---------------------------------------------------------------------------
// own skills: GET /:name/skills, POST /:name/skills/:skill/approve|reject
// ---------------------------------------------------------------------------

function seedSkill(s, slug, name, { status = 'proposed', body = 'Steps.' } = {}) {
  const dir = path.join(s.agentsDir, slug, 'skills', name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'SKILL.md'), [
    '---', `name: ${name}`, `description: Does ${name}.`, `status: ${status}`, 'proposed: 2026-11-10',
    ...(status === 'approved' ? ['approved: 2026-11-11'] : []), '---', '', body, '',
  ].join('\n'));
  return dir;
}
const skillText = (s, slug, name) => fs.readFileSync(path.join(s.agentsDir, slug, 'skills', name, 'SKILL.md'), 'utf8');

test('GET /:name/skills lists the agent own skills with status and dates; none when it has none', async () => {
  const s = seed({ agents: { planner: agentText(), other: agentText() } });
  assert.deepEqual(await (await s.get('/api/agents/planner/skills')).json(), { agent: 'planner', skills: [] });
  seedSkill(s, 'planner', 'zeta', { status: 'approved' });
  seedSkill(s, 'planner', 'alpha');
  seedSkill(s, 'other', 'not-mine');
  const body = await (await s.get('/api/agents/planner/skills')).json();
  assert.deepEqual(body.skills.map((k) => [k.name, k.status, k.proposed, k.approved, k.description, k.problems]), [
    ['alpha', 'proposed', '2026-11-10', '', 'Does alpha.', []],
    ['zeta', 'approved', '2026-11-10', '2026-11-11', 'Does zeta.', []],
  ]);
});

test('GET /:name/skills reports a broken skill folder with its problems', async () => {
  const s = seed({ agents: { planner: agentText() } });
  fs.mkdirSync(path.join(s.agentsDir, 'planner', 'skills', 'empty'), { recursive: true });
  const [k] = (await (await s.get('/api/agents/planner/skills')).json()).skills;
  assert.equal(k.name, 'empty');
  assert.match(k.problems.join('|'), /no SKILL\.md/);
});

test('skills routes: an unknown agent or skill is a 404, and so is a name that is not a plain segment', async () => {
  const s = seed({ agents: { planner: agentText() } });
  assert.equal((await s.get('/api/agents/nobody/skills')).status, 404);
  assert.equal((await s.post('/api/agents/nobody/skills/x/approve')).status, 404);
  assert.equal((await s.post('/api/agents/planner/skills/missing/approve')).status, 404);
  assert.equal((await s.post('/api/agents/planner/skills/missing/reject')).status, 404);
  assert.equal((await s.post('/api/agents/planner/skills/..%2Fplanner/reject')).status, 404);
  assert.equal((await s.post('/api/agents/planner/skills/%2E%2E/reject')).status, 404);
  assert.ok(fs.existsSync(path.join(s.agentsDir, 'planner', 'agent.md')), 'the pack is untouched');
});

test('approve: sets status approved and today date, keeps the rest of the file; the agent then lists it', async () => {
  const s = seed({ agents: { planner: agentText() } });
  seedSkill(s, 'planner', 'digest', { body: 'Step one.' });
  const res = await s.post('/api/agents/planner/skills/digest/approve');
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.match(body.approved, /^\d{4}-\d{2}-\d{2}$/);
  const text = skillText(s, 'planner', 'digest');
  assert.match(text, /status: approved\napproved: \d{4}-\d{2}-\d{2}\n---\n\nStep one\.\n/);
  assert.match(text, /description: Does digest\./);
  const [k] = (await (await s.get('/api/agents/planner/skills')).json()).skills;
  assert.deepEqual([k.status, k.approved], ['approved', body.approved]);
});

test('approve: an already approved skill is a 409 and the file is untouched', async () => {
  const s = seed({ agents: { planner: agentText() } });
  seedSkill(s, 'planner', 'digest', { status: 'approved' });
  const before = skillText(s, 'planner', 'digest');
  const res = await s.post('/api/agents/planner/skills/digest/approve');
  assert.equal(res.status, 409);
  assert.match((await res.json()).error, /already approved/);
  assert.equal(skillText(s, 'planner', 'digest'), before);
});

test('approve: a skill with a broken SKILL.md is a 400 and is not approved', async () => {
  const s = seed({ agents: { planner: agentText() } });
  const dir = path.join(s.agentsDir, 'planner', 'skills', 'bad');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'SKILL.md'), '---\nname: bad\nstatus: proposed\n---\n');
  const res = await s.post('/api/agents/planner/skills/bad/approve');
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /description is empty/);
  assert.doesNotMatch(skillText(s, 'planner', 'bad'), /approved/);
});

test('reject: removes only that skill folder', async () => {
  const s = seed({ agents: { planner: agentText(), other: agentText() } });
  const gone = seedSkill(s, 'planner', 'digest');
  fs.writeFileSync(path.join(gone, 'notes.txt'), 'extra file in the proposal folder');
  seedSkill(s, 'planner', 'keep');
  seedSkill(s, 'other', 'digest');
  const res = await s.post('/api/agents/planner/skills/digest/reject');
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, rejected: 'digest' });
  assert.ok(!fs.existsSync(gone), 'the proposal folder is gone');
  assert.ok(fs.existsSync(path.join(s.agentsDir, 'planner', 'skills', 'keep', 'SKILL.md')), 'a sibling skill stays');
  assert.ok(fs.existsSync(path.join(s.agentsDir, 'other', 'skills', 'digest', 'SKILL.md')), 'another agent skill stays');
  assert.ok(fs.existsSync(path.join(s.agentsDir, 'planner', 'agent.md')) && fs.existsSync(path.join(s.agentsDir, 'planner', 'MEMORY.md')), 'the pack stays');
});

test('reject: an approved skill is a 409 and stays', async () => {
  const s = seed({ agents: { planner: agentText() } });
  seedSkill(s, 'planner', 'digest', { status: 'approved' });
  assert.equal((await s.post('/api/agents/planner/skills/digest/reject')).status, 409);
  assert.ok(fs.existsSync(path.join(s.agentsDir, 'planner', 'skills', 'digest', 'SKILL.md')));
});

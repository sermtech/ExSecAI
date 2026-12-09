/**
 * Agent memory in the search index (plan 2026-11-17-agents-as-individuals, step 10;
 * interviews/agents-phase0-decisions.md "Q3 search index"). Privacy by absence: a second
 * scan root AGENTS/<slug>/MEMORY.md + MEMORY/**, private agents skipped, chunks only (never
 * the graph), and one `scope` argument applied INSIDE the query. Every index here lives in
 * a temp data root; the live root is never touched.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MemoryIndex } from '../scripts/core/memory-index.js';
import { MemoryIndexProxy } from '../scripts/core/memory-index-proxy.js';
import { collectAgentFiles, makeAgentsWatcherIgnore } from '../scripts/core/memory-file-scanner.js';
import { searchScope, scopeWhere, isAgentSource, CHIEF_AGENT } from '../scripts/core/memory-scope.js';
import { GENERAL_MANAGER_AGENT } from '../scripts/dashboard/server/lib/general-manager.js';
import { createSharedAgentTools } from '../scripts/supervisor/shared-agent-tools.js';
import { buildMemoryContext } from '../scripts/dashboard/server/lib/agent-bootstrap.js';
import { writePack, agentText } from './helpers/agent-pack-fixture.js';
import { terminateMemoryIndexWorker } from '../scripts/core/embed-worker-client.js';

after(async () => { try { await terminateMemoryIndexWorker(); } catch { /* */ } });

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FAKE = path.join(HERE, 'helpers', 'fake-memory-host.js');

const roots = [];
function makeRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-agent-scope-'));
  roots.push(root);
  fs.mkdirSync(path.join(root, 'MEMORY'), { recursive: true });
  return { root, memDir: path.join(root, 'MEMORY'), agentsDir: path.join(root, 'AGENTS') };
}
after(() => { for (const r of roots) fs.rmSync(r, { recursive: true, force: true }); });

/** A pack with a MEMORY.md body and optional topic notes under MEMORY/. */
function pack(agentsDir, slug, { memory, notes = {}, privateAgent = false } = {}) {
  const text = agentText({}).replace('private: false', `private: ${privateAgent}`);
  writePack(agentsDir, slug, text, { memory: memory ?? `# MEMORY -- ${slug}\n\nNothing notable.\n` });
  for (const [name, body] of Object.entries(notes)) {
    const f = path.join(agentsDir, slug, 'MEMORY', name);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, body);
  }
}

const sourcesOf = (hits) => hits.map((h) => h.source);
const rowsFor = async (idx, prefix) => idx.table.countRows(`starts_with(source, '${prefix}')`);

test('scope helpers: default is non-agent only, an agent adds its own folder, allAgents lifts the filter', () => {
  assert.deepEqual(searchScope(null), { agent: null, allAgents: false });
  assert.deepEqual(searchScope('boss'), { agent: 'boss', allAgents: false });
  assert.deepEqual(searchScope('boss', { allAgents: true }), { agent: 'boss', allAgents: true });
  assert.equal(scopeWhere(undefined), "NOT starts_with(source, 'AGENTS/')");
  assert.equal(scopeWhere(searchScope(null)), "NOT starts_with(source, 'AGENTS/')");
  assert.equal(scopeWhere(searchScope('boss')),
    "(NOT starts_with(source, 'AGENTS/') OR starts_with(source, 'AGENTS/boss/'))");
  assert.equal(scopeWhere(searchScope('boss', { allAgents: true })), null);
  assert.throws(() => scopeWhere({ agent: "x' OR '1'='1", allAgents: false }), /not a pack name/);
  assert.equal(isAgentSource('AGENTS/boss/MEMORY.md'), true);
  assert.equal(isAgentSource('knowledge/AGENTS-notes.md'), false);
});

test('Chief (general-manager) defaults to allAgents, and the name is the one general-manager.js owns', () => {
  assert.equal(CHIEF_AGENT, GENERAL_MANAGER_AGENT);
  assert.deepEqual(searchScope(GENERAL_MANAGER_AGENT), { agent: GENERAL_MANAGER_AGENT, allAgents: true });
});

test('collectAgentFiles: MEMORY.md and MEMORY/** only; private, underscore and agent-less folders are skipped', async () => {
  const { agentsDir } = makeRoot();
  pack(agentsDir, 'boss', { notes: { 'topic.md': 'a', 'journal/2026-11-17.md': 'b', 'skip.txt': 'c' } });
  pack(agentsDir, 'secret', { privateAgent: true, notes: { 'topic.md': 'hidden' } });
  pack(agentsDir, '_archive', { notes: { 'topic.md': 'old' } });
  fs.mkdirSync(path.join(agentsDir, 'noagentmd', 'MEMORY'), { recursive: true });
  fs.writeFileSync(path.join(agentsDir, 'noagentmd', 'MEMORY', 'x.md'), 'x');
  fs.mkdirSync(path.join(agentsDir, 'boss', 'runs'), { recursive: true });
  fs.writeFileSync(path.join(agentsDir, 'boss', 'runs', 'r.md'), 'run log');
  const files = await collectAgentFiles(agentsDir);
  assert.deepEqual(files.map((f) => f.relPath).sort(), [
    'AGENTS/boss/MEMORY.md', 'AGENTS/boss/MEMORY/journal/2026-11-17.md', 'AGENTS/boss/MEMORY/topic.md',
  ].sort());
  assert.ok(files.every((f) => path.isAbsolute(f.absPath) && fs.existsSync(f.absPath)));
  assert.deepEqual(await collectAgentFiles(path.join(agentsDir, 'nope')), [], 'a root with no AGENTS/ has no agent files');
});

test('agents watcher ignore: only agent.md, MEMORY.md and MEMORY/** of a pack are watched', () => {
  const dir = path.resolve('/data/AGENTS');
  const ignore = makeAgentsWatcherIgnore(dir);
  const p = (...s) => path.join(dir, ...s);
  assert.equal(ignore(dir), false, 'the root itself is never ignored');
  assert.equal(ignore(p('boss')), false);
  assert.equal(ignore(p('boss', 'agent.md')), false, 'agent.md flips private, so it must trigger a sync');
  assert.equal(ignore(p('boss', 'MEMORY.md')), false);
  assert.equal(ignore(p('boss', 'MEMORY')), false);
  assert.equal(ignore(p('boss', 'MEMORY', 'journal', 'x.md')), false);
  assert.equal(ignore(p('boss', 'runs')), true);
  assert.equal(ignore(p('boss', 'chats', 'c.json')), true);
  assert.equal(ignore(p('boss', 'skills')), true);
  assert.equal(ignore(p('_archive')), true);
  assert.equal(ignore(p('.obsidian')), true, 'a dot folder is not a pack, so it is never descended into');
  assert.equal(ignore(p('flat.md')), true);
  assert.equal(ignore(path.resolve('/elsewhere/x')), false, 'outside the root is not ours to ignore');
});

test('an agent finds its own memory; another agent does not by default, and does with allAgents', async () => {
  const { memDir, agentsDir } = makeRoot();
  fs.writeFileSync(path.join(memDir, 'lib.md'), '# Library\n\nGeneral notes about gardening and soil.\n');
  pack(agentsDir, 'alpha', { notes: { 'topic.md': '# Alpha topic\n\nThe quokka migration plan is due in spring.\n' } });
  pack(agentsDir, 'beta', { notes: { 'topic.md': '# Beta topic\n\nThe narwhal budget review happens monthly.\n' } });
  const idx = new MemoryIndex(memDir);
  try {
    await idx.sync();
    const own = await idx.search('quokka migration plan', 5, searchScope('alpha'));
    assert.ok(sourcesOf(own).includes('AGENTS/alpha/MEMORY/topic.md'), JSON.stringify(sourcesOf(own)));

    const other = await idx.search('narwhal budget review', 10, searchScope('alpha'));
    assert.ok(!sourcesOf(other).some((s) => s.startsWith('AGENTS/beta/')), `beta leaked: ${JSON.stringify(sourcesOf(other))}`);

    const wide = await idx.search('narwhal budget review', 5, searchScope('alpha', { allAgents: true }));
    assert.ok(sourcesOf(wide).includes('AGENTS/beta/MEMORY/topic.md'), JSON.stringify(sourcesOf(wide)));

    const chief = await idx.search('narwhal budget review', 5, searchScope(CHIEF_AGENT));
    assert.ok(sourcesOf(chief).includes('AGENTS/beta/MEMORY/topic.md'), 'Chief sees every agent by default');

    const lib = await idx.search('gardening and soil', 5, searchScope('alpha'));
    assert.ok(sourcesOf(lib).includes('lib.md'), 'library sources stay visible to an agent');
  } finally { idx.close(); }
});

test('a search with no scope and a search with no agent see only non-agent sources', async () => {
  const { memDir, agentsDir } = makeRoot();
  fs.writeFileSync(path.join(memDir, 'lib.md'), '# Library\n\nThe quokka migration plan is also written down in the library.\n');
  pack(agentsDir, 'alpha', { notes: { 'topic.md': '# Alpha\n\nThe quokka migration plan is due in spring.\n' } });
  const idx = new MemoryIndex(memDir);
  try {
    await idx.sync();
    for (const scope of [undefined, null, searchScope(null)]) {
      const hits = await idx.search('quokka migration plan', 10, scope);
      assert.ok(hits.length > 0);
      assert.ok(sourcesOf(hits).every((s) => !isAgentSource(s)), JSON.stringify(sourcesOf(hits)));
    }
  } finally { idx.close(); }
});

test('the scope filter runs inside the query: crowding from sources the scope excludes cannot push the answer out', async () => {
  const { memDir, agentsDir } = makeRoot();
  const phrase = 'quokka migration plan';
  // Twelve other-agent notes that match the query word for word...
  for (let i = 0; i < 12; i++) {
    pack(agentsDir, `crowd${String(i).padStart(2, '0')}`, {
      notes: { 'topic.md': `# Crowd ${i}\n\n${phrase}. ${phrase}. The ${phrase} again, in full.\n` },
    });
  }
  // ...one own note that matches weakly, and one library note that matches weakly.
  pack(agentsDir, 'mine', { notes: { 'topic.md': '# Mine\n\nA small note: we should look at the quokka sometime.\n' } });
  fs.writeFileSync(path.join(memDir, 'lib.md'), '# Library\n\nA small note: a quokka lives in the zoo.\n');
  const idx = new MemoryIndex(memDir);
  try {
    await idx.sync();
    // maxResults 2 -> k = 6: a post-filter would see only crowders and return nothing.
    const mine = await idx.search(phrase, 2, searchScope('mine'));
    assert.ok(mine.length > 0, 'own scope must return something');
    assert.ok(sourcesOf(mine).every((s) => !s.startsWith('AGENTS/crowd')), JSON.stringify(sourcesOf(mine)));
    assert.ok(sourcesOf(mine).some((s) => s === 'AGENTS/mine/MEMORY/topic.md' || s === 'lib.md'), JSON.stringify(sourcesOf(mine)));

    const nobody = await idx.search(phrase, 2, searchScope(null));
    assert.deepEqual(sourcesOf(nobody), ['lib.md'], 'a no-agent search still finds the library note under heavy agent crowding');
  } finally { idx.close(); }
});

test('a private agent is never indexed, and flipping an agent to private purges its rows on the next scan', async () => {
  const { memDir, agentsDir } = makeRoot();
  pack(agentsDir, 'diary', {
    memory: '# MEMORY -- diary\n\nThe axolotl password hint lives here.\n',
    notes: { 'topic.md': '# Diary topic\n\nThe axolotl secret garden.\n' },
    privateAgent: true,
  });
  pack(agentsDir, 'open', { notes: { 'topic.md': '# Open topic\n\nThe ocelot garden is public to the team.\n' } });
  const idx = new MemoryIndex(memDir);
  try {
    await idx.sync();
    assert.equal(await rowsFor(idx, 'AGENTS/diary/'), 0, 'private from the start: zero rows');
    assert.ok(await rowsFor(idx, 'AGENTS/open/') > 0);
    const hits = await idx.search('axolotl secret garden', 10, searchScope('diary', { allAgents: true }));
    assert.ok(!sourcesOf(hits).some((s) => s.startsWith('AGENTS/diary/')));

    // Flip open -> private: its rows go on the next scan.
    fs.writeFileSync(path.join(agentsDir, 'open', 'agent.md'), agentText({}).replace('private: false', 'private: true'));
    await idx.sync();
    assert.equal(await rowsFor(idx, 'AGENTS/open/'), 0, 'rows purged after flipping to private');
    const after = await idx.search('ocelot garden', 10, searchScope(null, { allAgents: true }));
    assert.ok(!sourcesOf(after).some((s) => s.startsWith('AGENTS/open/')));

    // And back: the memory returns.
    fs.writeFileSync(path.join(agentsDir, 'open', 'agent.md'), agentText({}));
    await idx.sync();
    assert.ok(await rowsFor(idx, 'AGENTS/open/') > 0, 'rows return after flipping to public');
  } finally { idx.close(); }
});

test('agent memory makes no graph entities; the same sentence in the library does', async () => {
  const { memDir, agentsDir } = makeRoot();
  fs.writeFileSync(path.join(memDir, 'team.md'), '## Team Roster\n\nAlice Johnson reports to Bob Smith on the platform team.\n');
  pack(agentsDir, 'alpha', {
    memory: '# MEMORY -- alpha\n\nCarol Danvers reports to Dave Rogers on the avionics team.\n',
    notes: { 'topic.md': '## Roster\n\nCarol Danvers reports to Dave Rogers on the avionics team.\n' },
  });
  const idx = new MemoryIndex(memDir);
  try {
    await idx.sync();
    const entities = await idx.getAllEntities();
    assert.ok(entities.length > 0, 'control: the library file produced entities');
    const sources = entities.flatMap((e) => (Array.isArray(e.sources) ? e.sources : JSON.parse(e.sources || '[]')));
    assert.ok(sources.every((s) => !isAgentSource(s)), `agent source in the graph: ${JSON.stringify(sources)}`);
    const names = entities.map((e) => String(e.entity_name || e.name || '').toLowerCase());
    assert.ok(!names.some((n) => n.includes('carol') || n.includes('dave')), JSON.stringify(names));
    const rels = await idx.getFullGraph();
    assert.ok(!JSON.stringify(rels).includes('AGENTS/'), 'no agent source anywhere in the graph');
  } finally { idx.close(); }
});

test('the proxy carries the scope argument to the host unchanged', async () => {
  const proxy = new MemoryIndexProxy('unused', { hostPath: FAKE, log: () => {} });
  try {
    const scope = searchScope('alpha', { allAgents: false });
    const r = await proxy.search('ok', 3, scope);
    assert.deepEqual(r.args, ['ok', 3, { agent: 'alpha', allAgents: false }]);
  } finally { await proxy.close(); }
});

test('memory_search passes the caller agent and all_agents; Chief widens by default', async () => {
  const calls = [];
  const memoryIndex = { search: async (...a) => { calls.push(a); return []; }, markDirty() {} };
  const find = (opts) => createSharedAgentTools(os.tmpdir(), { logFn: () => {}, memoryIndex, ...opts })
    .find((t) => t.name === 'memory_search');

  await find({ agentName: 'alpha' }).execute('t', { query: 'q', max_results: 4 });
  assert.deepEqual(calls.at(-1), ['q', 4, { agent: 'alpha', allAgents: false }]);

  await find({ agentName: () => 'alpha' }).execute('t', { query: 'q', all_agents: true });
  assert.deepEqual(calls.at(-1), ['q', 6, { agent: 'alpha', allAgents: true }]);

  await find({}).execute('t', { query: 'q' });
  assert.deepEqual(calls.at(-1), ['q', 6, { agent: null, allAgents: false }]);

  await find({ agentName: GENERAL_MANAGER_AGENT }).execute('t', { query: 'q' });
  assert.deepEqual(calls.at(-1), ['q', 6, { agent: GENERAL_MANAGER_AGENT, allAgents: true }]);
});

test('buildMemoryContext searches with the session agent scope', async () => {
  const calls = [];
  const memIdx = {
    graphSearch: async () => ({ entities: [], relationships: [] }),
    search: async (...a) => { calls.push(a); return []; },
  };
  const { root } = makeRoot();
  await buildMemoryContext(root, 'council_full', { memIdx, agent: 'alpha' });
  assert.deepEqual(calls.at(-1)[2], { agent: 'alpha', allAgents: false });
  await buildMemoryContext(root, 'council_full', { memIdx, agent: () => 'alpha' });
  assert.deepEqual(calls.at(-1)[2], { agent: 'alpha', allAgents: false }, 'a function agent is read per call');
  await buildMemoryContext(root, 'council_full', { memIdx });
  assert.deepEqual(calls.at(-1)[2], { agent: null, allAgents: false });
});

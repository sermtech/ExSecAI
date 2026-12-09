/**
 * workspace-map.test.js -- the workspace map every agent gets (docs/plans/2026-12-07-workspace-map.md).
 * Registry fields (description, related) checked on write; the [Workspaces] block; the app_index card.
 * Every fixture lives under a throwaway temp root, never the live data root.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { buildWorkspaceMap, WORKSPACE_WRITE_RULE, WORKSPACE_MAP_MAX_CHARS } from '../scripts/core/workspace-map.js';
import { WorkspaceManager } from '../scripts/dashboard/server/lib/workspace-manager.js';
import { getEntity, listEntities } from '../scripts/supervisor/app-index.js';

const tmp = (p = 'ws-map-') => fs.mkdtempSync(path.join(os.tmpdir(), p));
const fwd = (p) => p.replace(/\\/g, '/');

/** A registry in the file shape. Directories are real folders under `base`. */
function fixture(base = tmp()) {
  const dir = (...p) => { const d = path.join(base, ...p); fs.mkdirSync(d, { recursive: true }); return fwd(d); };
  const ws = {
    fam: { id: 'fam', name: 'FAMILY', directory: dir('FAMILY'), description: 'family root; filing rules' },
    me: { id: 'me', name: 'Me - ALL', directory: dir('FAMILY', 'me'), description: 'profile and letters' },
    health: { id: 'health', name: 'HEALTH', directory: dir('FAMILY', 'me', 'health'), private: true, description: 'medical notes' },
    study: {
      id: 'study', name: 'study', directory: dir('FAMILY', 'me', 'study'), description: 'school applications',
      related: [{ id: 'move', why: 'move dates' }, { id: 'gone', why: 'deleted workspace' }],
    },
    move: { id: 'move', name: 'Moving', directory: dir('Move'), description: 'older move research' },
    // Stored with a lowercase drive-style prefix and backslashes: nesting must still match.
    anita: { id: 'anita', name: 'Anita', directory: dir('Anita').toLowerCase().replace(/\//g, '\\'), private: true, related: [{ id: 'study', why: 'nursing license' }] },
    church: { id: 'church', name: 'CHURCH', directory: dir('Church') },
  };
  // Real records always carry createdAt (WorkspaceManager.list sorts on it).
  for (const w of Object.values(ws)) w.createdAt = '2026-12-01T00:00:00.000Z';
  return { base, registry: { workspaces: ws } };
}

// --- the block ---------------------------------------------------------------

test('map: current workspace starred with its path and description', () => {
  const { registry } = fixture();
  const out = buildWorkspaceMap(registry, 'study');
  assert.match(out, /^\[Workspaces\]/);
  assert.ok(out.includes(`* study (study) ${registry.workspaces.study.directory} -- school applications`), out);
});

test('map: related shown both ways with why; a deleted target is skipped', () => {
  const { registry } = fixture();
  const out = buildWorkspaceMap(registry, 'study');
  assert.ok(out.includes('Moving (move)') && out.includes('move dates'), 'outgoing link');
  assert.ok(out.includes('Anita (anita)') && out.includes('nursing license'), 'incoming link');
  assert.ok(!out.includes('gone'), 'dangling link skipped');
  const back = buildWorkspaceMap(registry, 'move');
  assert.ok(back.includes('study (study)') && back.includes('move dates'), 'shown from the other side');
});

test('map: a private workspace that is not current shows name and id only', () => {
  const { registry } = fixture();
  const out = buildWorkspaceMap(registry, 'study');
  const line = out.split('\n').find((l) => l.includes('(anita)'));
  assert.ok(line, out);
  assert.ok(!line.toLowerCase().includes('anita'.toLowerCase() + '/') && !line.includes(registry.workspaces.anita.directory), line);
  assert.ok(line.includes('private'), line);
});

test('map: parent and child workspaces come from folder nesting; private children are left out', () => {
  const { registry } = fixture();
  const out = buildWorkspaceMap(registry, 'me');
  assert.ok(out.includes('FAMILY (fam)'), 'parent');
  assert.ok(out.includes('study (study)'), 'child');
  assert.ok(!out.includes('(health)'), 'private child absent');
  assert.ok(!out.includes('(church)'), 'unrelated workspace not listed');
  assert.match(out, /\d+ other workspaces?: call app_index kind=workspace/);
});

test('map: a private CURRENT workspace shows itself in full', () => {
  const { registry } = fixture();
  const out = buildWorkspaceMap(registry, 'health');
  assert.ok(out.includes(registry.workspaces.health.directory) && out.includes('medical notes'));
  assert.ok(out.includes('Me - ALL (me)'), 'its public parent');
});

test('map: carries the write rule verbatim, and a missing description is never invented', () => {
  const { registry } = fixture();
  const out = buildWorkspaceMap(registry, 'church');
  assert.ok(out.includes(WORKSPACE_WRITE_RULE));
  assert.ok(out.includes('(no description)'));
});

test('map: an unknown current id throws', () => {
  const { registry } = fixture();
  assert.throws(() => buildWorkspaceMap(registry, 'nope'), /nope/);
});

test('map: stays under the cap with 40 workspaces and long descriptions, current and related whole', () => {
  const base = tmp();
  const ws = {};
  const long = 'x'.repeat(160);
  for (let i = 0; i < 40; i++) {
    const d = fwd(path.join(base, 'p', `w${i}`, `n${i}`));
    fs.mkdirSync(d, { recursive: true });
    ws[`w${i}`] = { id: `w${i}`, name: `W${i}`, directory: d, description: long };
  }
  // w0 is the parent folder of everything: make it a real parent of the current one.
  ws.w0.directory = fwd(path.join(base, 'p'));
  ws.w1.related = Array.from({ length: 8 }, (_, i) => ({ id: `w${i + 2}`, why: 'y'.repeat(80) }));
  const registry = { workspaces: ws };
  const out = buildWorkspaceMap(registry, 'w1');
  assert.ok(out.length <= WORKSPACE_MAP_MAX_CHARS, `length ${out.length}`);
  assert.ok(out.includes(`* W1 (w1) ${ws.w1.directory} -- ${long}`), 'current whole');
  for (let i = 2; i < 10; i++) assert.ok(out.includes(`W${i} (w${i})`), `related w${i}`);
  assert.match(out, /other workspaces?: call app_index kind=workspace/);
});

// --- writes ------------------------------------------------------------------

function manager() {
  const root = tmp('ws-map-reg-');
  const { registry } = fixture(root);
  const cfg = path.join(root, 'workspaces.json');
  fs.writeFileSync(cfg, JSON.stringify(registry));
  return new WorkspaceManager(cfg);
}

test('write: description and related are saved and cleared with null', async () => {
  const m = manager();
  await m.update('church', { description: 'ministry work', related: [{ id: 'move', why: 'church search in the HQ area' }] });
  assert.equal(m.get('church').description, 'ministry work');
  assert.deepEqual(m.get('church').related, [{ id: 'move', why: 'church search in the HQ area' }]);
  await m.update('church', { description: null, related: null });
  assert.equal('description' in m.get('church'), false);
  assert.equal('related' in m.get('church'), false);
});

test('write: refuses a long description, a long why, an unknown id, a self-link and a duplicate', async () => {
  const m = manager();
  await assert.rejects(m.update('church', { description: 'd'.repeat(161) }), /description/);
  await assert.rejects(m.update('church', { related: [{ id: 'move', why: 'w'.repeat(81) }] }), /why/);
  await assert.rejects(m.update('church', { related: [{ id: 'nope', why: 'x' }] }), /nope/);
  await assert.rejects(m.update('church', { related: [{ id: 'church', why: 'x' }] }), /itself/);
  await assert.rejects(m.update('church', { related: [{ id: 'move', why: 'a' }, { id: 'move', why: 'b' }] }), /twice/);
  await assert.rejects(m.update('church', { related: 'move' }), /related/);
  assert.equal('description' in m.get('church'), false, 'nothing written');
});

// --- app_index ---------------------------------------------------------------

function dataRoot() {
  const root = tmp('ws-map-root-');
  fs.mkdirSync(path.join(root, 'CONFIG'), { recursive: true });
  const { registry } = fixture(path.join(root, 'projects'));
  fs.writeFileSync(path.join(root, 'CONFIG', 'workspaces.json'), JSON.stringify(registry));
  return { root, registry };
}

test('app_index card: related both ways, entry files that exist, context head, rules chain broad to specific', () => {
  const { root, registry } = dataRoot();
  const w = registry.workspaces;
  fs.writeFileSync(path.join(w.fam.directory, 'AGENTS.md'), 'family rules');
  fs.writeFileSync(path.join(w.me.directory, 'CLAUDE.md'), 'me rules');
  fs.writeFileSync(path.join(w.study.directory, 'AGENTS.md'), 'study rules');
  fs.writeFileSync(path.join(w.study.directory, 'MEMORY.md'), 'mem');
  fs.mkdirSync(path.join(w.study.directory, '.exsecai'), { recursive: true });
  fs.writeFileSync(path.join(w.study.directory, '.exsecai', 'context.md'), Array.from({ length: 50 }, (_, i) => `line ${i}`).join('\n'));
  const card = getEntity(root, 'workspace', 'study');
  assert.equal(card.description, 'school applications');
  assert.deepEqual(card.related.map((r) => [r.id, r.direction]).sort(), [['anita', 'in'], ['move', 'out']]);
  assert.deepEqual(card.parents.map((p) => p.id), ['fam', 'me']);
  assert.deepEqual(card.entryFiles.map((f) => f.name).sort(), ['.exsecai/context.md', 'AGENTS.md', 'MEMORY.md']);
  assert.equal(card.contextHead.split('\n').length, 40);
  const chain = card.rules.map((r) => fwd(r.path));
  assert.deepEqual(chain, [fwd(path.join(w.fam.directory, 'AGENTS.md')), fwd(path.join(w.me.directory, 'CLAUDE.md')), fwd(path.join(w.study.directory, 'AGENTS.md'))]);
  assert.equal(card.directoryExists, true);
});

test('app_index card: a workspace whose folder is gone says so', () => {
  const { root, registry } = dataRoot();
  fs.rmSync(registry.workspaces.church.directory, { recursive: true });
  const card = getEntity(root, 'workspace', 'church');
  assert.equal(card.directoryExists, false);
  assert.deepEqual(card.entryFiles, []);
});

test('app_index list: shows description and finds a workspace by it', () => {
  const { root } = dataRoot();
  const r = listEntities(root, 'workspace', { query: 'school' });
  assert.deepEqual(r.rows.map((x) => x.id), ['study']);
  assert.ok(r.rows[0].signal.includes('school applications'));
});

// --- where the block is injected --------------------------------------------

import { makeFakeBackend } from '../scripts/core/agent-backend.js';
import { WorkspaceAgentManager } from '../scripts/dashboard/server/lib/workspace-agent-manager.js';
import { ThreadManager } from '../scripts/dashboard/server/lib/thread-manager.js';
import { CouncilService } from '../scripts/dashboard/server/lib/council-service.js';
import { seatCustomTools } from '../scripts/dashboard/server/lib/council/council-sessions.js';

/** A data root whose registry holds the fixture, plus the manager fakes a turn needs. */
function agentSetup() {
  const { root, registry } = dataRoot();
  const backends = [];
  const wsManager = new WorkspaceManager(path.join(root, 'CONFIG', 'workspaces.json'));
  const mgr = new WorkspaceAgentManager({
    projectRoot: root,
    wsManager,
    // Both real backends end a response with agent_end; the manager ends the turn there.
    backendFactory: () => {
      const b = makeFakeBackend({ script: () => [{ type: 'text_delta', delta: 'ok' }, { type: 'turn_end', text: 'ok' }, { type: 'agent_end' }] });
      backends.push(b);
      return b;
    },
    threadManager: { async delegate() { return { id: 'th' }; } },
    memorySearch: async () => [],
  });
  return { root, registry, mgr, backends, wsManager };
}
const sent = (b) => b.prompts.map((p) => p.text);
/** A turn is started off a queue: wait until the backend has seen it. */
async function until(done, ms = 3000) {
  const end = Date.now() + ms;
  while (!done() && Date.now() < end) await new Promise((r) => setTimeout(r, 5));
}
const promptAndWait = async (mgr, backends, ws, chatId, text) => {
  const before = backends.reduce((n, b) => n + b.prompts.length, 0);
  await mgr.prompt(ws, chatId, { text });
  await until(() => backends.reduce((n, b) => n + b.prompts.length, 0) > before);
  await until(() => !mgr.isBusy?.(ws));
};

test('workspace chat: the block rides the first turn only, and again after the registry changes', async () => {
  const { mgr, backends, wsManager } = agentSetup();
  await promptAndWait(mgr, backends, 'study', null, 'one');
  await promptAndWait(mgr, backends, 'study', null, 'two');
  let texts = sent(backends[0]);
  assert.equal(texts.length, 2);
  assert.ok(texts[0].includes('[Workspaces]') && texts[0].includes('* study (study)'), texts[0]);
  assert.ok(!texts[1].includes('[Workspaces]'), 'not repeated');
  await wsManager.update('study', { description: 'nursing school applications' });
  await promptAndWait(mgr, backends, 'study', null, 'three');
  texts = sent(backends[0]);
  assert.ok(texts[2].includes('[Workspaces]') && texts[2].includes('nursing school applications'), 'sent again after a change');
});

test('workspace chat: a rebuilt chat gets the block again; level none never does', async () => {
  const { mgr, backends } = agentSetup();
  await promptAndWait(mgr, backends, 'study', null, 'one');
  const entry = await mgr.getOrCreateAgent('study');
  await mgr.dispose('study', entry.chatId);
  await promptAndWait(mgr, backends, 'study', entry.chatId, 'after restart');
  assert.ok(sent(backends[1])[0].includes('[Workspaces]'), 'new live entry');
  await mgr.setContextLevel('study', entry.chatId, 'none');
  const fresh = await mgr.createChat('study', { backend: 'pi' });
  await mgr.setContextLevel('study', fresh.id, 'none');
  await promptAndWait(mgr, backends, 'study', fresh.id, 'quiet');
  assert.ok(!sent(backends.at(-1)).some((t) => t.includes('[Workspaces]')));
});

class FakeSession {
  constructor() { this.subs = []; this.prompts = []; this.isStreaming = false; }
  subscribe(cb) { this.subs.push(cb); return () => { this.subs = this.subs.filter((s) => s !== cb); }; }
  prompt(text) { this.prompts.push(text); return new Promise(() => {}); }
  abort() {}
  getActiveToolNames() { return []; }
  setActiveToolsByName() {}
}
class FakeChatManager {
  constructor() { this.session = new FakeSession(); }
  async getOrCreateSession() { return this.session; }
  getSession() { return this.session; }
  async disposePiSession() {}
  async reloadModel() { return { changed: false }; }
  seedPiTranscript() {}
  appendToHistory() {}
  getMessageHistory() { return []; }
  getCurrentStreamText() { return ''; }
  setCurrentStreamText() {}
  clearCurrentStreamText() {}
  async resetSession() {}
}

test('thread: its first prompt carries the same block a workspace chat gets', async () => {
  const { root, registry } = dataRoot();
  fs.mkdirSync(path.join(registry.workspaces.study.directory, '.exsecai'), { recursive: true });
  fs.writeFileSync(path.join(registry.workspaces.study.directory, '.exsecai', 'context.md'), 'study context');
  const fakes = [];
  const tm = new ThreadManager({
    wsManager: new WorkspaceManager(path.join(root, 'CONFIG', 'workspaces.json')),
    projectRoot: root,
    sessionFactory: () => { const f = new FakeChatManager(); fakes.push(f); return f; },
    settingsOverride: { max_parallel_threads: 2, chat_prompt_timeout_minutes: 0 },
  });
  await tm.delegate('study', { prompt: 'do it', mode: 'local', planFirst: false });
  for (let i = 0; i < 50 && !fakes[0]?.session.prompts.length; i++) await new Promise((r) => setTimeout(r, 10));
  const text = fakes[0].session.prompts[0];
  assert.ok(text.startsWith(buildWorkspaceMap(registry, 'study')), text);
  assert.ok(text.includes('[Workspace Context]\nstudy context') && text.endsWith('do it'));
});

test('council: an attached, registered workspace puts the block in the brief; an unregistered folder does not', async () => {
  const { root, registry } = dataRoot();
  const svc = new CouncilService(root, { buildContextPrefix: async () => '' });
  const brief = (await svc._engineCouncil({ workspaceDir: registry.workspaces.study.directory.toUpperCase(), brief: 'B' })).brief;
  assert.ok(brief.startsWith(buildWorkspaceMap(registry, 'study')) && brief.endsWith('B'), brief);
  const other = await svc._engineCouncil({ workspaceDir: tmp(), brief: 'B' });
  assert.equal(other.brief, 'B');
});

test('council: a pi seat with tools gets app_index rooted at the data root; a no-tools seat gets none', async () => {
  const { root } = dataRoot();
  const tools = seatCustomTools({ tools: 'read-only' }, root);
  assert.deepEqual(tools.map((t) => t.name), ['app_index']);
  const res = await tools[0].execute('t1', { kind: 'workspace', query: 'school' });
  assert.ok(res.content[0].text.includes('study'), res.content[0].text);
  assert.deepEqual(seatCustomTools({ tools: 'none' }, root), []);
});

// --- the second registry writer ---------------------------------------------

import { execFileSync } from 'node:child_process';

test('workspace-owner CLI: changing an owner keeps description and related', () => {
  const { root, registry } = dataRoot();
  const cfg = path.join(root, 'CONFIG', 'workspaces.json');
  execFileSync(process.execPath, [path.resolve('scripts/workspace-owner.js'), 'study', 'none', '--private=true', `--data-root=${root}`], { encoding: 'utf8' });
  const after = JSON.parse(fs.readFileSync(cfg, 'utf8')).workspaces.study;
  assert.equal(after.private, true, 'the CLI write happened');
  assert.equal(after.description, registry.workspaces.study.description);
  assert.deepEqual(after.related, registry.workspaces.study.related);
});

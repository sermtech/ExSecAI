import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import {
  createCouncil, loadCouncil, saveCouncil, listCouncils, deleteCouncil,
  resolveFolder, appendMessage, readMessages, clearMessages, migrateLegacyCouncil, normalizeSeat,
} from '../scripts/dashboard/server/lib/council/council-store.js';

function tmpRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'council-store-'));
}

function writeLegacy(root, folder) {
  const dir = path.join(root, 'COUNCILS', folder);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'brief.md'), '# Background\nThis is the brief.');
  const legacy = {
    id: 'council_legacy123',
    name: 'Psychological wellbeing',
    version: 25,
    topic: 'What moves the needle on wellbeing?',
    briefPath: 'brief.md',
    userMode: 'observer',
    contextProfile: 'none',
    communication: { mode: 'continuous', maxRounds: 20, turnTimeout: 120000 },
    topology: {
      type: 'mesh',
      nodes: [
        { id: 'agent-creative', label: 'Creative', personaOverride: 'A creative lateral thinker.', capabilities: 'read-only', temperature: 0.8, instructions: 'Stay playful.' },
        { id: 'agent-analyst', label: 'Analyst', personaOverride: 'A rigorous analyst.', capabilities: 'full', temperature: 0.2 },
        { id: 'agent-contrarian', label: 'Contrarian', personaOverride: 'A disagreeable contrarian.', capabilities: 'none' },
      ],
      edges: [{ from: 'agent-creative', to: 'agent-analyst' }],
    },
    memory: { shared: {}, private: {} },
  };
  fs.writeFileSync(path.join(dir, 'council.json'), JSON.stringify(legacy, null, 2));
  return dir;
}

test('normalizeSeat fills defaults and clamps the tools enum', () => {
  const s = normalizeSeat({ label: 'Skeptic' }, 0);
  assert.equal(s.label, 'Skeptic');
  assert.equal(s.backend, 'pi', 'defaults to pi backend');
  assert.equal(s.tools, 'none', 'defaults to no tools');
  assert.equal(s.temperature, 0.7);
  assert.equal(s.instructions, '');
  assert.ok(s.id, 'gets an id');
  assert.equal(normalizeSeat({ tools: 'garbage' }, 0).tools, 'none', 'invalid tools -> none');
  assert.equal(normalizeSeat({ backend: 'claude', tools: 'full' }, 0).backend, 'claude');
});

test('an empty model string normalizes to null, at both tiers', () => {
  // NOT cosmetic, and it is the one shape where the two implementations of the
  // cascade disagree. The client mirror (council-cascade.ts) tests truthiness,
  // so '' falls through to the council tier. The server (council-sessions.js
  // resolveModel) uses `seat?.model ?? council?.model`, and '' is NOT nullish --
  // so '' wins the ??, then fails its own `if (spec)`, and the council tier is
  // SKIPPED entirely in favour of the settings default. The dashboard would name
  // a model the run does not use. An empty string is never a valid model spec,
  // so it is normalized away at the point of write instead.
  assert.equal(normalizeSeat({ label: 'S', model: '' }, 0).model, null);
  assert.equal(normalizeSeat({ label: 'S', model: '   ' }, 0).model, null);
  assert.equal(normalizeSeat({ label: 'S', model: 'a/b' }, 0).model, 'a/b');
  assert.equal(normalizeSeat({ label: 'S' }, 0).model, null, 'absent stays inheriting');
});

test('normalizeSeat defaults + coerces context and skills', () => {
  const s = normalizeSeat({ label: 'Analyst' }, 0);
  assert.equal(s.context, 'none', 'context defaults to none');
  assert.deepEqual(s.skills, [], 'skills default to []');
  assert.equal(normalizeSeat({ context: 'standard' }, 0).context, 'standard');
  assert.equal(normalizeSeat({ context: 'full' }, 0).context, 'full');
  assert.equal(normalizeSeat({ context: 'garbage' }, 0).context, 'none', 'invalid context -> none');
  assert.deepEqual(normalizeSeat({ skills: ['excel-master', 'pdf-master'] }, 0).skills, ['excel-master', 'pdf-master']);
  assert.deepEqual(normalizeSeat({ skills: 'notarray' }, 0).skills, [], 'non-array skills -> []');
  assert.deepEqual(normalizeSeat({ skills: ['ok', '', '  ', 'two'] }, 0).skills, ['ok', 'two'], 'blank skills dropped');
});

test('normalizeSeat defaults canEnd to true and respects an explicit false', () => {
  assert.equal(normalizeSeat({ label: 'A' }, 0).canEnd, true, 'canEnd defaults to true');
  assert.equal(normalizeSeat({ canEnd: false }, 0).canEnd, false, 'explicit false honored');
  assert.equal(normalizeSeat({ canEnd: true }, 0).canEnd, true);
});

test('createCouncil writes council.json with new-schema defaults', () => {
  const root = tmpRoot();
  const c = createCouncil(root, { name: 'Trade call', question: 'Scale in?', panel: [{ label: 'Analyst' }] });
  assert.match(c.id, /^council_/);
  assert.equal(c.question, 'Scale in?');
  assert.equal(c.workflow, 'full');
  assert.equal(c.rounds, 3);
  assert.equal(c.defaultMode, 'transcript');
  assert.equal(c.status, 'idle');
  assert.equal(c.panel[0].label, 'Analyst');
  const onDisk = JSON.parse(fs.readFileSync(path.join(root, 'COUNCILS', c.folder, 'council.json'), 'utf8'));
  assert.equal(onDisk.id, c.id);
  assert.equal(onDisk.panel[0].backend, 'pi');
});

test('createCouncil defaults question to name when omitted', () => {
  const root = tmpRoot();
  const c = createCouncil(root, { name: 'Just a name' });
  assert.equal(c.question, 'Just a name');
});

test('loadCouncil round-trips a created council and carries messages', () => {
  const root = tmpRoot();
  const c = createCouncil(root, { name: 'X', panel: [{ label: 'A' }] });
  appendMessage(root, c.folder, { speaker: 'a', label: 'A', round: 1, content: 'hello' });
  const loaded = loadCouncil(root, c.folder);
  assert.equal(loaded.id, c.id);
  assert.equal(loaded.messages.length, 1);
  assert.equal(loaded.messages[0].content, 'hello');
});

test('appendMessage + readMessages round-trip in order with ids and ts', () => {
  const root = tmpRoot();
  const c = createCouncil(root, { name: 'X', panel: [{ label: 'A' }] });
  appendMessage(root, c.folder, { speaker: 'a', label: 'A', round: 1, content: 'one' });
  appendMessage(root, c.folder, { speaker: 'b', label: 'B', round: 1, content: 'two' });
  const msgs = readMessages(root, c.folder);
  assert.equal(msgs.length, 2);
  assert.equal(msgs[0].content, 'one');
  assert.ok(msgs[0].id && msgs[0].ts, 'message stamped with id + ts');
});

test('migrateLegacyCouncil maps topology.nodes -> panel with persona/tools/instructions', () => {
  const root = tmpRoot();
  const dir = writeLegacy(root, 'wellbeing');
  const raw = JSON.parse(fs.readFileSync(path.join(dir, 'council.json'), 'utf8'));
  const m = migrateLegacyCouncil(raw, dir);
  assert.equal(m.panel.length, 3);
  assert.equal(m.panel[0].persona, 'A creative lateral thinker.', 'personaOverride -> persona');
  assert.equal(m.panel[0].tools, 'read-only', 'capabilities -> tools');
  assert.equal(m.panel[0].temperature, 0.8, 'temperature preserved');
  assert.equal(m.panel[0].instructions, 'Stay playful.', 'instructions carried');
  assert.equal(m.panel[1].tools, 'full');
  assert.equal(m.panel[2].tools, 'none');
  assert.equal(m.panel[0].backend, 'pi', 'legacy seats default to pi');
  assert.equal(m.panel[0].context, 'none', 'migrated seats default to none context');
  assert.deepEqual(m.panel[0].skills, [], 'migrated seats default to no skills');
});

test('migrateLegacyCouncil maps topic->question, maxRounds->rounds, inlines brief.md', () => {
  const root = tmpRoot();
  const dir = writeLegacy(root, 'wellbeing');
  const raw = JSON.parse(fs.readFileSync(path.join(dir, 'council.json'), 'utf8'));
  const m = migrateLegacyCouncil(raw, dir);
  assert.equal(m.question, 'What moves the needle on wellbeing?');
  assert.equal(m.rounds, 20, 'legacy round count preserved');
  assert.match(m.brief, /This is the brief/);
  assert.equal(m.workflow, 'full');
  assert.equal(m.defaultMode, 'transcript');
});

test('migrateLegacyCouncil is idempotent on an already-new council', () => {
  const root = tmpRoot();
  const c = createCouncil(root, { name: 'New', panel: [{ label: 'A' }] });
  const again = migrateLegacyCouncil(c, path.join(root, 'COUNCILS', c.folder));
  assert.deepEqual(again.panel, c.panel, 'new-schema council passes through unchanged');
});

test('loadCouncil on a legacy folder rewrites council.json and backs up the legacy', () => {
  const root = tmpRoot();
  writeLegacy(root, 'wellbeing');
  const loaded = loadCouncil(root, 'wellbeing');
  assert.ok(loaded.panel, 'returns migrated council with panel');
  const onDisk = JSON.parse(fs.readFileSync(path.join(root, 'COUNCILS', 'wellbeing', 'council.json'), 'utf8'));
  assert.ok(!onDisk.topology, 'topology stripped from disk');
  assert.ok(onDisk.panel, 'panel written to disk');
  assert.ok(fs.existsSync(path.join(root, 'COUNCILS', 'wellbeing', 'council.json.legacy')), 'legacy backed up');
});

test('listCouncils returns summaries; resolveFolder maps id->folder; delete removes it', () => {
  const root = tmpRoot();
  const c = createCouncil(root, { name: 'Alpha', panel: [{ label: 'A' }, { label: 'B' }] });
  const list = listCouncils(root);
  assert.equal(list.length, 1);
  assert.equal(list[0].id, c.id);
  assert.equal(list[0].panelCount, 2);
  assert.equal(resolveFolder(root, c.id), c.folder);
  assert.equal(resolveFolder(root, 'council_nope'), null);
  deleteCouncil(root, c.folder);
  assert.equal(listCouncils(root).length, 0);
});

test('clearMessages removes the transcript and is idempotent', () => {
  const root = tmpRoot();
  const c = createCouncil(root, { name: 'X', panel: [{ label: 'A' }] });
  appendMessage(root, c.folder, { speaker: 'a', label: 'A', round: 1, content: 'gone' });
  assert.equal(readMessages(root, c.folder).length, 1);
  clearMessages(root, c.folder);
  assert.equal(readMessages(root, c.folder).length, 0, 'transcript cleared');
  assert.doesNotThrow(() => clearMessages(root, c.folder), 'no-op when already absent');
});

test('normalizeSeat keeps an explicit null backend (inherit) and never rewrites claude-code', () => {
  assert.equal(normalizeSeat({ label: 'A', backend: null }, 0).backend, null, 'explicit null = inherit from the council');
  assert.equal(normalizeSeat({ label: 'A', backend: 'claude-code' }, 0).backend, 'claude-code', 'stored claude-code survives');
  assert.equal(normalizeSeat({ label: 'A', backend: 'claude' }, 0).backend, 'claude', 'stored claude survives');
  assert.equal(normalizeSeat({ label: 'A' }, 0).backend, 'pi', 'absent backend still defaults to pi');
});

test('a council defaults backend/model to null (inherit) and round-trips them', () => {
  const root = tmpRoot();
  const c = createCouncil(root, { name: 'Cascade', panel: [{ label: 'A' }] });
  assert.equal(c.backend, null, 'council backend defaults to null (inherit)');
  assert.equal(c.model, null, 'council model defaults to null (inherit)');
  const onDisk = JSON.parse(fs.readFileSync(path.join(root, 'COUNCILS', c.folder, 'council.json'), 'utf8'));
  assert.equal(onDisk.backend, null);
  assert.equal(onDisk.model, null);

  const loaded = loadCouncil(root, c.folder);
  loaded.backend = 'claude-code';
  loaded.model = 'opus';
  saveCouncil(root, c.folder, loaded);
  const again = loadCouncil(root, c.folder);
  assert.equal(again.backend, 'claude-code', 'council backend round-trips');
  assert.equal(again.model, 'opus', 'council model round-trips');

  again.backend = 'garbage';
  saveCouncil(root, c.folder, again);
  assert.equal(loadCouncil(root, c.folder).backend, null, 'unknown council backend coerces to null (inherit)');
});

test('setting the council-level backend/model leaves every seat stored field byte-identical', () => {
  const root = tmpRoot();
  const c = createCouncil(root, {
    name: 'Pinned',
    panel: [
      { label: 'Pinned seat', backend: 'claude', model: 'sonnet' },
      { label: 'Inheriting seat', backend: null, model: null },
    ],
  });
  const file = path.join(root, 'COUNCILS', c.folder, 'council.json');
  const before = JSON.parse(fs.readFileSync(file, 'utf8')).panel;

  const loaded = loadCouncil(root, c.folder);
  loaded.backend = 'claude-code';
  loaded.model = 'opus';
  saveCouncil(root, c.folder, loaded);

  const after = JSON.parse(fs.readFileSync(file, 'utf8')).panel;
  assert.deepEqual(after, before, 'no seat field is touched by a council-level change');
  assert.equal(after[0].backend, 'claude', 'pinned seat keeps its harness');
  assert.equal(after[0].model, 'sonnet', 'pinned seat keeps its model');
  assert.equal(after[1].backend, null, 'inheriting seat stays null');
  assert.equal(after[1].model, null, 'inheriting seat stays null');
});

test('saveCouncil persists status/verdict without clobbering messages.jsonl', () => {
  const root = tmpRoot();
  const c = createCouncil(root, { name: 'X', panel: [{ label: 'A' }] });
  appendMessage(root, c.folder, { speaker: 'a', label: 'A', round: 1, content: 'kept' });
  c.status = 'complete';
  c.verdict = { call: 'do it' };
  saveCouncil(root, c.folder, c);
  const loaded = loadCouncil(root, c.folder);
  assert.equal(loaded.status, 'complete');
  assert.deepEqual(loaded.verdict, { call: 'do it' });
  assert.equal(loaded.messages.length, 1, 'messages survive a save');
});

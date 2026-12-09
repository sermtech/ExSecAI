import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  quarantineSkill,
  restoreSkill,
  quarantineAgent,
  restoreAgent,
  permanentlyDeleteAgent,
  listTrash,
  removeLink,
} from '../scripts/core/skill-agent-trash.js';

import { writePack } from './helpers/agent-pack-fixture.js';

function mkdir(p) { fs.mkdirSync(p, { recursive: true }); }
function write(p, c) { mkdir(path.dirname(p)); fs.writeFileSync(p, c); }
function skillReachable(dir, name) { return fs.existsSync(path.join(dir, name, 'SKILL.md')); }

let tmp, rootA, rootB, gpi, gcl, agentsDir, trashLog, roots;

function buildFixture() {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'trash-'));
  rootA = path.join(tmp, 'app', '.pi', 'skills');
  rootB = path.join(tmp, 'app', '.claude', 'skills');
  gpi = path.join(tmp, 'gpi', 'skills');
  gcl = path.join(tmp, 'gcl', 'skills');
  agentsDir = path.join(tmp, 'AGENTS');
  trashLog = path.join(tmp, 'CONFIG', 'skill-trash.jsonl');
  mkdir(rootA); mkdir(rootB); mkdir(gpi); mkdir(gcl); mkdir(agentsDir);

  // ev: real in rootA, reverse junctions from gpi + gcl -> rootA/ev
  write(path.join(rootA, 'ev', 'SKILL.md'), 'EV skill');
  write(path.join(rootA, 'ev', 'notes.txt'), 'companion');
  fs.symlinkSync(path.join(rootA, 'ev'), path.join(gpi, 'ev'), 'junction');
  fs.symlinkSync(path.join(rootA, 'ev'), path.join(gcl, 'ev'), 'junction');

  // ds: independent real copies in rootA AND gpi, junction in gcl -> gpi/ds
  write(path.join(rootA, 'ds', 'SKILL.md'), 'DS repo copy');
  write(path.join(gpi, 'ds', 'SKILL.md'), 'DS global copy');
  fs.symlinkSync(path.join(gpi, 'ds'), path.join(gcl, 'ds'), 'junction');

  // app agent
  writePack(agentsDir, 'foo', { persona: 'foo' });
  write(path.join(agentsDir, 'foo', 'MEMORY.md'), 'remembered\n');

  roots = [{ dir: rootA }, { dir: rootB }, { dir: gpi }, { dir: gcl }];
}

before(buildFixture);
after(() => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ } });

describe('removeLink safety', () => {
  it('removes a junction without deleting its target', () => {
    const target = path.join(tmp, 'lt-target');
    write(path.join(target, 'SKILL.md'), 'keep me');
    const link = path.join(tmp, 'lt-link');
    fs.symlinkSync(target, link, 'junction');
    removeLink(link);
    assert.ok(!fs.existsSync(link), 'link removed');
    assert.ok(fs.existsSync(path.join(target, 'SKILL.md')), 'target survives');
  });
});

describe('quarantineSkill (reverse-junction: ev)', () => {
  it('moves the real folder and removes junctions so ev is gone from every root', () => {
    const rec = quarantineSkill({ roots, name: 'ev', trashLog, stamp: 'S1' });
    // gone everywhere
    for (const r of roots) assert.ok(!skillReachable(r.dir, 'ev'), `ev gone from ${r.dir}`);
    assert.ok(!fs.existsSync(path.join(gpi, 'ev')), 'gpi junction removed');
    assert.ok(!fs.existsSync(path.join(gcl, 'ev')), 'gcl junction removed');
    // real folder preserved in rootA's trash with companion file
    const trashEv = path.join(path.dirname(rootA), 'skills_DELETED', 'ev__S1');
    assert.ok(fs.existsSync(path.join(trashEv, 'SKILL.md')), 'moved SKILL.md present');
    assert.ok(fs.existsSync(path.join(trashEv, 'notes.txt')), 'companion preserved');
    assert.equal(fs.readFileSync(path.join(trashEv, 'SKILL.md'), 'utf8'), 'EV skill');
    // manifest
    assert.equal(rec.actions.filter(a => a.type === 'moved').length, 1);
    assert.equal(rec.actions.filter(a => a.type === 'link').length, 2);
    const log = listTrash(trashLog);
    assert.ok(log.some(r => r.kind === 'skill' && r.name === 'ev'));
  });
});

describe('quarantineSkill (independent copies: ds)', () => {
  it('quarantines BOTH real copies and removes the junction', () => {
    const rec = quarantineSkill({ roots, name: 'ds', trashLog, stamp: 'S2' });
    for (const r of roots) assert.ok(!skillReachable(r.dir, 'ds'), `ds gone from ${r.dir}`);
    assert.ok(fs.existsSync(path.join(path.dirname(rootA), 'skills_DELETED', 'ds__S2', 'SKILL.md')));
    assert.ok(fs.existsSync(path.join(path.dirname(gpi), 'skills_DELETED', 'ds__S2', 'SKILL.md')));
    assert.equal(rec.actions.filter(a => a.type === 'moved').length, 2);
    assert.equal(rec.actions.filter(a => a.type === 'link').length, 1);
  });
});

describe('restoreSkill (ev round-trip)', () => {
  it('moves the folder back and recreates the junctions', () => {
    restoreSkill({ roots, name: 'ev', trashLog });
    assert.ok(skillReachable(rootA, 'ev'), 'real folder restored');
    assert.ok(skillReachable(gpi, 'ev'), 'gpi junction recreated');
    assert.ok(skillReachable(gcl, 'ev'), 'gcl junction recreated');
    // no longer in trash listing
    assert.ok(!listTrash(trashLog).some(r => r.kind === 'skill' && r.name === 'ev'));
  });
});

describe('agent quarantine + restore', () => {
  it('moves the whole pack folder to AGENTS_DELETED and restores it', () => {
    const trashed = path.join(path.dirname(agentsDir), 'AGENTS_DELETED', 'foo__A1');
    quarantineAgent({ agentsDir, name: 'foo', trashLog, stamp: 'A1' });
    assert.ok(!fs.existsSync(path.join(agentsDir, 'foo')), 'pack folder moved out');
    assert.ok(fs.existsSync(path.join(trashed, 'agent.md')), 'agent.md in the trash folder');
    assert.equal(fs.readFileSync(path.join(trashed, 'MEMORY.md'), 'utf8'), 'remembered\n', 'the whole pack travels');
    assert.ok(listTrash(trashLog).some(r => r.kind === 'agent' && r.name === 'foo'));
    restoreAgent({ agentsDir, name: 'foo', trashLog });
    assert.ok(fs.existsSync(path.join(agentsDir, 'foo', 'agent.md')), 'agent.md restored');
    assert.equal(fs.readFileSync(path.join(agentsDir, 'foo', 'MEMORY.md'), 'utf8'), 'remembered\n');
    assert.ok(!fs.existsSync(trashed), 'trash folder emptied');
    assert.ok(!listTrash(trashLog).some(r => r.kind === 'agent' && r.name === 'foo'));
  });

  it('restore refuses when a pack of that name exists, and keeps the trashed copy', () => {
    quarantineAgent({ agentsDir, name: 'foo', trashLog, stamp: 'A2' });
    writePack(agentsDir, 'foo', { persona: 'new foo' });
    assert.throws(() => restoreAgent({ agentsDir, name: 'foo', trashLog }), /already exists/);
    assert.ok(fs.existsSync(path.join(path.dirname(agentsDir), 'AGENTS_DELETED', 'foo__A2', 'agent.md')));
    assert.match(fs.readFileSync(path.join(agentsDir, 'foo', 'agent.md'), 'utf8'), /new foo/);
    assert.ok(listTrash(trashLog).some(r => r.kind === 'agent' && r.name === 'foo'), 'still in the trash');
  });

  it('permanent delete removes the trashed folder, or an active pack', () => {
    const trashed = path.join(path.dirname(agentsDir), 'AGENTS_DELETED', 'foo__A2');
    permanentlyDeleteAgent({ agentsDir, name: 'foo', trashLog });
    assert.ok(!fs.existsSync(trashed), 'trashed folder gone');
    assert.ok(fs.existsSync(path.join(agentsDir, 'foo', 'agent.md')), 'the live pack is untouched');
    // no trash record for 'bar': the active pack folder is removed
    writePack(agentsDir, 'bar', {});
    permanentlyDeleteAgent({ agentsDir, name: 'bar', trashLog });
    assert.ok(!fs.existsSync(path.join(agentsDir, 'bar')));
    assert.throws(() => permanentlyDeleteAgent({ agentsDir, name: 'bar', trashLog }), /not found/);
  });

  it('refuses a name that is not a pack name before touching any path', () => {
    assert.throws(() => quarantineAgent({ agentsDir, name: '../x', trashLog }), /not a pack name/);
  });
});

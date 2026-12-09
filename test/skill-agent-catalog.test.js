import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  listSkillsFromRoots,
  findSkillInRoots,
  listAgentsFromRoots,
  findAgentInRoots,
  resolveAgentRoots,
  collectFolderEntries,
  listSkillsFromRootsAsync,
  listAgentsFromRootsAsync,
  resolveAgentRootsAsync,
} from '../scripts/core/skill-agent-catalog.js';

import { agentText, writePack } from './helpers/agent-pack-fixture.js';

function mkdir(p) { fs.mkdirSync(p, { recursive: true }); }
function write(p, c) { mkdir(path.dirname(p)); fs.writeFileSync(p, c); }

let tmp;
let appPi, globalPi, globalClaude, agentsDir, pluginsRoot;

before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skcat-'));
  appPi = path.join(tmp, 'app', '.pi', 'skills');
  globalPi = path.join(tmp, 'gpi', 'skills');
  globalClaude = path.join(tmp, 'gclaude', 'skills');
  agentsDir = path.join(tmp, 'AGENTS');

  // Global Pi: real skills beta, gamma
  write(path.join(globalPi, 'beta', 'SKILL.md'), '---\nname: beta\ndescription: Beta does things\n---\nbody');
  write(path.join(globalPi, 'beta', 'extra.txt'), 'companion');
  write(path.join(globalPi, 'beta', 'node_modules', 'junk.js'), 'junk');
  write(path.join(globalPi, 'gamma', 'SKILL.md'), '## Instructions\nGamma one-liner\nmore');
  // CRLF frontmatter must still yield the description (Windows files).
  write(path.join(globalPi, 'crlfskill', 'SKILL.md'), '---\r\nname: crlfskill\r\ndescription: CRLF described\r\n---\r\nbody');
  // YAML block-scalar description must fold into a one-liner, not surface ">".
  write(path.join(globalPi, 'blockskill', 'SKILL.md'), '---\nname: blockskill\ndescription: >\n  Folded line one\n  and line two\ntools: x\n---\nbody');

  // Global Claude: delta, and a name-collision alpha (different real dir)
  write(path.join(globalClaude, 'delta', 'SKILL.md'), '---\ndescription: Delta skill\n---\n');
  write(path.join(globalClaude, 'alpha', 'SKILL.md'), 'GLOBAL ALPHA (should be hidden by app alpha)');

  // App .pi: real skill alpha; junction beta -> globalPi/beta
  write(path.join(appPi, 'alpha', 'SKILL.md'), '## Instructions\nApp alpha one-liner\n');
  fs.symlinkSync(path.join(globalPi, 'beta'), path.join(appPi, 'beta'), 'junction');

  // App agents are pack folders; a flat .md, a `_` folder and a folder with no agent.md are not agents
  writePack(agentsDir, 'legal-reviewer', { description: 'Contract specialist' });
  writePack(agentsDir, 'no-description', '# Agent: No Description\n\nFirst body line\nline2\n');
  // a Windows editor's byte-order mark, CRLF, and a description holding a colon and a #
  writePack(agentsDir, 'bom-pack', '\uFEFF' + agentText({ description: 'Owns money: budgets #1' }).replace(/\n/g, '\r\n'));
  write(path.join(agentsDir, 'old-flat.md'), '# Agent: Old flat\n');
  writePack(agentsDir, '_archive', {});
  mkdir(path.join(agentsDir, 'empty-folder'));

  // Plugin marketplace tree: <root>/marketplaces/<mp>/plugins/<plugin>/agents/*.md
  pluginsRoot = path.join(tmp, 'plugins');
  write(
    path.join(pluginsRoot, 'marketplaces', 'mp1', 'plugins', 'feature-dev', 'agents', 'code-reviewer.md'),
    '---\nname: code-reviewer\ndescription: Reviews code\n---\nbody'
  );
  // duplicate of the same plugin agent in a second marketplace -> must dedupe
  write(
    path.join(pluginsRoot, 'marketplaces', 'mp2', 'plugins', 'feature-dev', 'agents', 'code-reviewer.md'),
    '---\nname: code-reviewer\ndescription: dup\n---\nbody'
  );
});

after(() => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ } });

describe('listSkillsFromRoots', () => {
  const roots = () => ([
    { dir: appPi, source: 'App (.pi)', editable: true },
    { dir: globalPi, source: 'Global Pi', editable: false },
    { dir: globalClaude, source: 'Global Claude', editable: false },
  ]);

  it('enumerates skills across roots, deduped by name (first root wins)', () => {
    const skills = listSkillsFromRoots(roots());
    const byName = Object.fromEntries(skills.map(s => [s.name, s]));
    assert.deepEqual(new Set(skills.map(s => s.name)), new Set(['alpha', 'beta', 'gamma', 'delta', 'crlfskill', 'blockskill']));
    // app alpha wins over global-claude alpha
    assert.equal(byName.alpha.source, 'App (.pi)');
    assert.equal(byName.alpha.editable, true);
    // global-only skills are read-only
    assert.equal(byName.gamma.source, 'Global Pi');
    assert.equal(byName.gamma.editable, false);
    assert.equal(byName.delta.source, 'Global Claude');
  });

  it('follows a junction to the real target dir (absDir is dereferenced)', () => {
    const beta = listSkillsFromRoots(roots()).find(s => s.name === 'beta');
    // beta is reachable via the app junction first, so it is editable there,
    // but absDir must point at the REAL folder (globalPi/beta) so the zip works
    assert.equal(beta.absDir, fs.realpathSync(path.join(globalPi, 'beta')));
    assert.ok(fs.existsSync(path.join(beta.absDir, 'SKILL.md')));
  });

  it('derives a one-liner from frontmatter description or ## Instructions', () => {
    const skills = listSkillsFromRoots(roots());
    const byName = Object.fromEntries(skills.map(s => [s.name, s]));
    assert.equal(byName.gamma.oneLiner, 'Gamma one-liner');
    assert.equal(byName.delta.oneLiner, 'Delta skill');
    assert.equal(byName.crlfskill.oneLiner, 'CRLF described');
    assert.equal(byName.blockskill.oneLiner, 'Folded line one and line two');
  });

  it('findSkillInRoots resolves by name and returns null for unknown', () => {
    assert.equal(findSkillInRoots(roots(), 'gamma').name, 'gamma');
    assert.equal(findSkillInRoots(roots(), 'does-not-exist'), null);
    // path-traversal name never matches a catalog entry
    assert.equal(findSkillInRoots(roots(), '../../etc'), null);
  });
});

describe('agents', () => {
  it('resolveAgentRoots expands plugin marketplaces into per-plugin roots', () => {
    const roots = resolveAgentRoots({ agentsDir, homedir: tmp, claudePluginsRoot: pluginsRoot });
    const app = roots.find(r => r.editable);
    assert.ok(app && app.dir === agentsDir);
    const fd = roots.filter(r => r.source === 'feature-dev');
    assert.ok(fd.length >= 1, 'feature-dev plugin agents dir resolved');
  });

  it('listAgentsFromRoots merges app + plugin agents, deduped, with ids', () => {
    const roots = [
      { dir: agentsDir, source: 'App', editable: true },
      { dir: path.join(pluginsRoot, 'marketplaces', 'mp1', 'plugins', 'feature-dev', 'agents'), source: 'feature-dev', editable: false },
      { dir: path.join(pluginsRoot, 'marketplaces', 'mp2', 'plugins', 'feature-dev', 'agents'), source: 'feature-dev', editable: false },
    ];
    const agents = listAgentsFromRoots(roots);
    const ids = agents.map(a => a.id);
    assert.ok(ids.includes('legal-reviewer'));
    assert.ok(!ids.includes('old-flat') && !ids.includes('_archive') && !ids.includes('empty-folder'), `got: ${ids.join(', ')}`);
    assert.ok(ids.includes('feature-dev:code-reviewer'));
    // dedupe the duplicated plugin agent across marketplaces
    assert.equal(ids.filter(id => id === 'feature-dev:code-reviewer').length, 1);
    const app = agents.find(a => a.id === 'legal-reviewer');
    assert.equal(app.editable, true);
    assert.equal(app.oneLiner, 'Contract specialist', 'the frontmatter description');
    assert.equal(app.external, false);
    assert.equal(app.fileName, 'agent.md');
    assert.equal(app.absFile, path.join(agentsDir, 'legal-reviewer', 'agent.md'));
    assert.equal(agents.find(a => a.id === 'no-description').oneLiner, 'First body line', 'no description: first body line');
    assert.equal(agents.find(a => a.id === 'bom-pack').oneLiner, 'Owns money: budgets #1', 'a pack is read by the one agent.md parser');
    const plug = agents.find(a => a.id === 'feature-dev:code-reviewer');
    assert.equal(plug.editable, false);
    assert.equal(plug.external, true);
    assert.equal(plug.oneLiner, 'Reviews code');
  });

  // Item I (P-2): plugin agents carry a description like `Use this agent ...\n\n<example>...`
  // in a double-quoted YAML scalar. The literal backslash-n and the example block are not
  // part of a one-line description.
  it('cuts a description at a literal backslash-n, a real newline or <example>', () => {
    const dir = path.join(tmp, 'cut-agents');
    write(path.join(dir, 'lit.md'), '---\nname: lit\ndescription: "Reviews the plan.\\n\\n<example>\\nuser: hi"\n---\nbody');
    write(path.join(dir, 'tag.md'), '---\nname: tag\ndescription: Reviews the diff. <example>user: hi</example>\n---\nbody');
    write(path.join(dir, 'real.md'), '---\nname: real\ndescription: "First line\n  second line"\n---\nbody');
    write(path.join(dir, 'plain.md'), '---\nname: plain\ndescription: Only a plain one-liner\n---\nbody');
    const byName = Object.fromEntries(
      listAgentsFromRoots([{ dir, source: 'cut', editable: false }]).map(a => [a.name, a.oneLiner]),
    );
    assert.equal(byName.lit, 'Reviews the plan.');
    assert.equal(byName.tag, 'Reviews the diff.');
    assert.equal(byName.plain, 'Only a plain one-liner');
    assert.equal(byName.real, 'First line second line');
    assert.ok(!/\\n|<example>/.test(byName.lit + byName.real));
  });

  it('findAgentInRoots resolves app by name and plugin by composite id', () => {
    const roots = [
      { dir: agentsDir, source: 'App', editable: true },
      { dir: path.join(pluginsRoot, 'marketplaces', 'mp1', 'plugins', 'feature-dev', 'agents'), source: 'feature-dev', editable: false },
    ];
    assert.equal(findAgentInRoots(roots, 'legal-reviewer').id, 'legal-reviewer');
    assert.equal(findAgentInRoots(roots, 'feature-dev:code-reviewer').id, 'feature-dev:code-reviewer');
    assert.equal(findAgentInRoots(roots, 'nope'), null);
  });
});

describe('collectFolderEntries (zip file selection)', () => {
  it('includes companion files under the prefix and excludes node_modules', () => {
    const absDir = fs.realpathSync(path.join(globalPi, 'beta'));
    const names = collectFolderEntries(absDir, 'beta').map(e => e.name.replace(/\\/g, '/'));
    assert.ok(names.includes('beta/SKILL.md'), `got: ${names.join(', ')}`);
    assert.ok(names.includes('beta/extra.txt'));
    assert.ok(!names.some(n => n.includes('node_modules')), 'node_modules must be excluded');
    // every returned entry points at a real file
    for (const e of collectFolderEntries(absDir, 'beta')) assert.ok(fs.existsSync(e.abs));
  });
});

// ---------------------------------------------------------------------------
// Drift guard: the async scanners must return exactly what the sync ones do.
// ---------------------------------------------------------------------------

describe('async scanners deep-equal the sync ones', () => {
  let dtmp;
  let skillRoots, agentRoots, resolveOpts;

  before(() => {
    dtmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skcat-drift-'));
    const real = path.join(dtmp, 'real');
    const rootA = path.join(dtmp, 'a', 'skills');
    const rootB = path.join(dtmp, 'b', 'skills');
    write(path.join(real, 'junc', 'SKILL.md'), '---\ndescription: via junction\n---\n');
    mkdir(rootA);
    fs.symlinkSync(path.join(real, 'junc'), path.join(rootA, 'junc'), 'junction');
    write(path.join(rootA, 'dup', 'SKILL.md'), '## Instructions\nfrom A\n');
    write(path.join(rootB, 'dup', 'SKILL.md'), 'from B');
    write(path.join(rootB, 'only-b', 'SKILL.md'), 'plain first line');
    write(path.join(rootB, 'no-skill-md', 'notes.txt'), 'not a skill');
    write(path.join(rootB, 'loose-file.txt'), 'not a dir');
    skillRoots = [
      { dir: rootA, source: 'A', editable: true },
      { dir: rootB, source: 'B', editable: false },
      { dir: path.join(dtmp, 'missing-root'), source: 'Missing', editable: false },
    ];

    const agentsA = path.join(dtmp, 'AGENTS');
    writePack(agentsA, 'alpha', { description: 'Alpha role' });
    write(path.join(agentsA, 'README.md'), '# readme');
    writePack(agentsA, '_hidden', {});
    write(path.join(agentsA, 'notes.txt'), 'ignored');
    mkdir(path.join(agentsA, 'dir.md'));
    const plugins = path.join(dtmp, 'plugins');
    for (const mp of ['mp1', 'mp2']) {
      write(path.join(plugins, 'marketplaces', mp, 'plugins', 'p1', 'agents', 'rev.md'), `---\ndescription: ${mp}\n---\n`);
    }
    mkdir(path.join(plugins, 'marketplaces', 'mp3', 'plugins', 'p-noagents'));
    write(path.join(dtmp, 'home', '.pi', 'agent', 'agents', 'pi-agent.md'), 'pi agent line');
    resolveOpts = { agentsDir: agentsA, homedir: path.join(dtmp, 'home'), claudePluginsRoot: plugins };
    agentRoots = resolveAgentRoots(resolveOpts);
  });

  after(() => { try { fs.rmSync(dtmp, { recursive: true, force: true }); } catch { /* ignore */ } });

  it('skills: same entries, same order, junction dereferenced, dup first-wins', async () => {
    const sync = listSkillsFromRoots(skillRoots);
    const asyncList = await listSkillsFromRootsAsync(skillRoots);
    assert.deepEqual(asyncList, sync);
    assert.deepEqual(sync.map(s => s.name), ['dup', 'junc', 'only-b']);
    assert.equal(sync.find(s => s.name === 'dup').source, 'A');
  });

  it('agents: same entries, README, flat files and _ folders skipped, duplicate ids first-wins', async () => {
    const sync = listAgentsFromRoots(agentRoots);
    const asyncList = await listAgentsFromRootsAsync(agentRoots);
    assert.deepEqual(asyncList, sync);
    const ids = sync.map(a => a.id);
    assert.ok(ids.includes('alpha') && ids.includes('Global Pi:pi-agent') && ids.includes('p1:rev'));
    assert.ok(!ids.some(id => id.toUpperCase().includes('README') || id.includes('_hidden') || id.includes('dir.md')), ids.join(', '));
    assert.equal(ids.filter(id => id === 'p1:rev').length, 1);
  });

  it('agent roots: resolveAgentRootsAsync deep-equals resolveAgentRoots', async () => {
    assert.deepEqual(await resolveAgentRootsAsync(resolveOpts), agentRoots);
    const none = { homedir: path.join(dtmp, 'nowhere') };
    assert.deepEqual(await resolveAgentRootsAsync(none), resolveAgentRoots(none));
  });
});

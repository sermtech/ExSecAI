import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { parseAgentFile } from '../scripts/core/agent-file.js';
import {
  loadAgentRole,
  renderAgentRoleBlock,
  DEFAULT_AGENT_ROLE_MAX_CHARS,
} from '../scripts/core/agent-role.js';
import { agentText, writePack } from './helpers/agent-pack-fixture.js';
import { newAgentMemoryText, REMEMBER_INSTRUCTION, RATING_INSTRUCTION } from '../scripts/core/agent-memory.js';
import { SKILL_INSTRUCTION } from '../scripts/core/agent-skill-file.js';

function tmpdir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

const NO_SKILLS = { own: [], shared: [] };

test('renderAgentRoleBlock: refuses a call without the loaded skills (fail fast, no silent empty default)', () => {
  assert.throws(() => renderAgentRoleBlock('secretary', 'BODY', 'MEM'), /skills/);
});

test('parseAgentFile: no frontmatter -> empty map, body untouched', () => {
  const raw = '# Agent: Test\n\n## Role\nDo the thing.\n';
  const { frontmatter, body } = parseAgentFile(raw);
  assert.deepEqual(frontmatter, {});
  assert.equal(body, raw);
});

test('parseAgentFile: CRLF frontmatter parses (files on this repo are CRLF)', () => {
  const { frontmatter, body } = parseAgentFile('---\r\nkind: owner\r\n---\r\n# Agent: X\r\n');
  assert.deepEqual(frontmatter, { kind: 'owner' });
  assert.equal(body, '# Agent: X');
});

test('parseAgentFile: values keep internal colons, comments and blanks are skipped', () => {
  const { frontmatter } = parseAgentFile('---\n# a comment\n\ndescription: a: b: c\n---\nx');
  assert.deepEqual(frontmatter, { description: 'a: b: c' });
});

test('loadAgentRole: empty name is not an error -- it means no persona', () => {
  const dir = tmpdir('role-');
  assert.deepEqual(loadAgentRole(dir, ''), { frontmatter: {}, body: '', memory: '', skills: { own: [], shared: [] } });
  assert.deepEqual(loadAgentRole(dir, null), { frontmatter: {}, body: '', memory: '', skills: { own: [], shared: [] } });
});

test('loadAgentRole: reads AGENTS/<slug>/agent.md, frontmatter stripped from the body', () => {
  const dir = tmpdir('role-');
  writePack(dir, 'helper', { persona: 'ROLE-MARKER' });
  const { frontmatter, body } = loadAgentRole(dir, 'helper');
  assert.equal(frontmatter.kind, 'specialist');
  assert.match(body, /^# Agent: Test/);
  assert.match(body, /ROLE-MARKER/);
  assert.doesNotMatch(body, /budget_runs_per_week/);
});

test('loadAgentRole: a missing pack throws, naming the folder file and the field to fix', () => {
  assert.throws(() => loadAgentRole(tmpdir('role-'), 'nonexistent'),
    /Agent not found: AGENTS\/nonexistent\/agent\.md -- check the Agent: field/);
});

test('loadAgentRole: an old flat AGENTS/<name>.md is refused, saying agents are folders now', () => {
  const dir = tmpdir('role-');
  fs.writeFileSync(path.join(dir, 'old.md'), agentText());
  assert.throws(() => loadAgentRole(dir, 'old'), /AGENTS\/old\.md is an old flat role file; agents are folders now/);
});

test('loadAgentRole: an invalid pack throws, naming every error and the check command', () => {
  const dir = tmpdir('role-');
  writePack(dir, 'bad', agentText().replace('color: #64748b\n', '').replace('kind: specialist', 'kind: boss'));
  assert.throws(() => loadAgentRole(dir, 'bad'), (err) => {
    assert.match(err.message, /AGENTS\/bad\/agent\.md is not a valid agent/);
    assert.match(err.message, /color: missing key/);
    assert.match(err.message, /kind: kind "boss"/);
    assert.match(err.message, /node scripts\/agent-check\.js bad/);
    return true;
  });
});

test('loadAgentRole: a path-like name is refused before any file is read', () => {
  assert.throws(() => loadAgentRole(tmpdir('role-'), '../secret'), /not a pack name/);
});

test('loadAgentRole: a missing skill does NOT stop the agent (it is a warning elsewhere)', () => {
  const dir = tmpdir('role-');
  writePack(dir, 'skilled', { skills: 'no-such-skill' });
  assert.match(loadAgentRole(dir, 'skilled').body, /# Agent: Test/);
});

test('loadAgentRole: a long body is returned WHOLE; over the cap throws instead of cutting', () => {
  const dir = tmpdir('role-');
  const long = 'x'.repeat(DEFAULT_AGENT_ROLE_MAX_CHARS - 1000);
  writePack(dir, 'big', { persona: long });
  assert.ok(loadAgentRole(dir, 'big').body.includes(long));
  writePack(dir, 'huge', { persona: 'y'.repeat(500) });
  assert.throws(() => loadAgentRole(dir, 'huge', { maxChars: 100 }), /agent_role_max_chars/);
});

test('renderAgentRoleBlock: names the real pack file', () => {
  assert.match(renderAgentRoleBlock('secretary', 'BODY', 'MEM', NO_SKILLS), /Your agent role \(AGENTS\/secretary\/agent\.md\)/);
});

test('renderAgentRoleBlock: the memory block follows the role block', () => {
  const text = renderAgentRoleBlock('secretary', 'BODY', 'MEM-TEXT', NO_SKILLS);
  assert.equal(text, `\n--- Your agent role (AGENTS/secretary/agent.md) ---\nBODY\n--- End agent role ---\n\n--- Your memory (AGENTS/secretary/MEMORY.md) ---\nMEM-TEXT\n${REMEMBER_INSTRUCTION}\n${RATING_INSTRUCTION}\n--- End memory ---\n\n--- Your skills ---\n${SKILL_INSTRUCTION}\n--- End skills ---\n`);
});

test('loadAgentRole: returns the pack MEMORY.md text as memory', () => {
  const dir = tmpdir('role-');
  writePack(dir, 'helper', {}, { memory: newAgentMemoryText('helper', 'MEM-JOB-LINE', '2026-11-17') });
  assert.match(loadAgentRole(dir, 'helper').memory, /- MEM-JOB-LINE/);
});

test('loadAgentRole: a missing MEMORY.md throws, naming the file', () => {
  const dir = tmpdir('role-');
  writePack(dir, 'nomem', {}, { memory: false });
  assert.throws(() => loadAgentRole(dir, 'nomem'), (err) => {
    assert.match(err.message, /AGENTS\/nomem\/MEMORY\.md/);
    assert.match(err.message, /missing MEMORY\.md/);
    assert.match(err.message, /node scripts\/agent-check\.js nomem/);
    return true;
  });
});

test('loadAgentRole: a MEMORY.md missing a section throws, and agent.md errors are named in the same message', () => {
  const dir = tmpdir('role-');
  writePack(dir, 'bad', agentText().replace('color: #64748b\n', ''),
    { memory: newAgentMemoryText('bad', 'j', '2026-11-17').replace(/^## 6\. .*$/m, '') });
  assert.throws(() => loadAgentRole(dir, 'bad'), (err) => {
    assert.match(err.message, /color: missing key/);
    assert.match(err.message, /MEMORY\.md section 6: missing section "## 6\. Remembered"/);
    return true;
  });
});

test('loadAgentRole: an over-cap MEMORY.md still loads whole', () => {
  const dir = tmpdir('role-');
  const big = newAgentMemoryText('big', 'j', '2026-11-17') + 'm'.repeat(20000);
  writePack(dir, 'big', {}, { memory: big });
  assert.equal(loadAgentRole(dir, 'big').memory, big);
});

// ---------------------------------------------------------------------------
// the skills block: approved own skills, shared skills named in agent.md, the propose instruction
// ---------------------------------------------------------------------------

function ownSkill(dir, slug, name, { status = 'approved', description = `Does ${name}.` } = {}) {
  const folder = path.join(dir, slug, 'skills', name);
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'SKILL.md'), [
    '---', `name: ${name}`, `description: ${description}`, `status: ${status}`, 'proposed: 2026-11-10',
    ...(status === 'approved' ? ['approved: 2026-11-11'] : []), '---', '', 'Steps.', '',
  ].join('\n'));
}
function sharedRoot(names) {
  const dir = tmpdir('shared-skills-');
  for (const [name, description] of Object.entries(names)) {
    fs.mkdirSync(path.join(dir, name), { recursive: true });
    fs.writeFileSync(path.join(dir, name, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n---\n# ${name}\n`);
  }
  return [{ dir, source: 'App', editable: true }];
}
const skillsBlockOf = (dir, slug, roots) => {
  const { body, memory, skills } = loadAgentRole(dir, slug, { skillRoots: roots });
  return renderAgentRoleBlock(slug, body, memory, skills);
};

test('skills block: an approved own skill is listed with its read-first path; a proposed one is not', () => {
  const dir = tmpdir('role-');
  writePack(dir, 'helper', {});
  ownSkill(dir, 'helper', 'weekly-digest', { description: 'Build the weekly digest.' });
  ownSkill(dir, 'helper', 'half-baked', { status: 'proposed' });
  const text = skillsBlockOf(dir, 'helper', []);
  assert.match(text, /^- weekly-digest: Build the weekly digest\. \(read AGENTS\/helper\/skills\/weekly-digest\/SKILL\.md before using it\)$/m);
  assert.doesNotMatch(text, /half-baked/);
});

test('skills block: the shared skills agent.md names are listed, with the catalog description when there is one', () => {
  const dir = tmpdir('role-');
  writePack(dir, 'helper', { skills: 'course-reader, ghost-skill' });
  const text = skillsBlockOf(dir, 'helper', sharedRoot({ 'course-reader': 'Archive course lessons.', unlisted: 'Not named by the agent.' }));
  assert.match(text, /^- course-reader: Archive course lessons\.$/m);
  assert.match(text, /^- ghost-skill$/m, 'not installed: listed by name only');
  assert.doesNotMatch(text, /unlisted/);
});

test('skills block: the propose instruction is always there; with nothing to list the block is that line alone', () => {
  const dir = tmpdir('role-');
  writePack(dir, 'helper', {});
  const text = skillsBlockOf(dir, 'helper', []);
  assert.ok(text.endsWith(`\n--- Your skills ---\n${SKILL_INSTRUCTION}\n--- End skills ---\n`));
  assert.match(SKILL_INSTRUCTION, /propose_skill/);
  assert.match(SKILL_INSTRUCTION, /ask the owner in this chat/);
  assert.match(SKILL_INSTRUCTION, /Never use a skill that is only proposed/);
});

test('skills block: an approved skill whose frontmatter is broken is not listed', () => {
  const dir = tmpdir('role-');
  writePack(dir, 'helper', {});
  const folder = path.join(dir, 'helper', 'skills', 'broken');
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'SKILL.md'), '---\nname: broken\nstatus: approved\n---\n');
  assert.doesNotMatch(skillsBlockOf(dir, 'helper', []), /broken/);
});

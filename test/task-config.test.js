import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { fileURLToPath } from 'url';
import {
  taskUsesSkill, getTaskTimeout, getSkillDocs,
  getDomainPlaybookSection, appendContextBlocks,
} from '../scripts/supervisor/task-config.js';
import { fastBlockOrEmpty } from '../scripts/core/fast-mode.js';

function tmpdir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

const baseline = JSON.parse(fs.readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'p6-baseline.json'), 'utf8'
));

/** Seed a MEMORY dir with `knowledge/<domain>/playbook.md` for each entry. */
function seedMemory(playbooks) {
  const memoryDir = tmpdir('p6-memory-');
  for (const [domain, text] of Object.entries(playbooks)) {
    const dir = path.join(memoryDir, 'knowledge', domain);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'playbook.md'), text);
  }
  return memoryDir;
}

test('taskUsesSkill: comma-separated, case-insensitive match', () => {
  const task = { content: 'Skills: Agent-Browser, smart-crawler\n' };
  assert.equal(taskUsesSkill(task, 'agent-browser'), true);
  assert.equal(taskUsesSkill(task, 'SMART-CRAWLER'), true);
  assert.equal(taskUsesSkill(task, 'word-master'), false);
  assert.equal(taskUsesSkill({ content: 'no skills field' }, 'agent-browser'), false);
});

test('getTaskTimeout: per-task override, browser-skill default, global default', () => {
  const getAdv = (key, def) => {
    if (key === 'browser_task_timeout_minutes') return 20;
    if (key === 'default_task_timeout_minutes') return 30;
    return def;
  };
  // per-task Timeout wins
  assert.equal(getTaskTimeout({ content: 'Timeout: 5\n' }, getAdv), 5);
  // invalid per-task value falls through; browser skill default
  assert.equal(getTaskTimeout({ content: 'Skills: agent-browser\n' }, getAdv), 20);
  // no skill, no override -> global default
  assert.equal(getTaskTimeout({ content: 'nothing here' }, getAdv), 30);
});

// Agent role loading moved to `scripts/core/agent-role.js` (one reader for the
// supervisor and Live Assist, which used to disagree); its tests live in
// test/agent-role.test.js.

test('getSkillDocs: empty string when no skills; throws when skill dir missing', () => {
  const cwd = tmpdir('cwd-');
  fs.mkdirSync(path.join(cwd, '.pi', 'skills'), { recursive: true });
  assert.equal(getSkillDocs('', cwd), '');
  assert.throws(() => getSkillDocs('does-not-exist', cwd), /Skill directory not found/);
});

// --- P6, half B: task `Domain:` -> playbook injection ----------------------
// Spec: docs/plans/2026-08-18-expert-page-design.md. The field is `Domain:` and
// deliberately NOT `Context:`, which supervisor.js already parses as the
// bootstrap context profile (full/light/none).

test('getDomainPlaybookSection: no Domain is the empty string', () => {
  const memoryDir = seedMemory({ health: '# Health playbook\n' });
  assert.equal(getDomainPlaybookSection('Status: Pending\n', memoryDir), '');
});

test('getDomainPlaybookSection: the task Domain: picks the playbook (agents carry no domain since packs, 2026-11-17)', () => {
  const memoryDir = seedMemory({ health: 'HEALTH PLAYBOOK', finance: 'FINANCE PLAYBOOK' });
  const section = getDomainPlaybookSection('Status: Pending\nDomain: finance\n', memoryDir);
  assert.match(section, /FINANCE PLAYBOOK/);
  assert.ok(!section.includes('HEALTH PLAYBOOK'));
});

test('getDomainPlaybookSection takes (taskContent, memoryDir): a third argument is a caller bug', () => {
  assert.equal(getDomainPlaybookSection.length, 2);
});

test('getDomainPlaybookSection: a resolved domain with no playbook.md injects nothing', () => {
  // Not an error: zero of the eleven live domains have a playbook today.
  const memoryDir = seedMemory({});
  fs.mkdirSync(path.join(memoryDir, 'knowledge', 'health'), { recursive: true });
  assert.equal(getDomainPlaybookSection('Domain: health\n', memoryDir), '');
});

test('getDomainPlaybookSection: a domain whose folder does not exist injects nothing', () => {
  const memoryDir = seedMemory({});
  assert.equal(getDomainPlaybookSection('Domain: nowhere\n', memoryDir), '');
});

test('getDomainPlaybookSection: a Domain that is a path or a stream name is refused, loudly', () => {
  const memoryDir = seedMemory({ health: 'HEALTH PLAYBOOK' });
  // One rule, `isPlainSegment` from core/safe-path.js -- the same one the
  // memory-knowledge endpoint uses, not a second copy.
  for (const bad of ['../SECRET', 'a/b', 'a\\b', 'health:Zone.Identifier', '..']) {
    assert.throws(
      () => getDomainPlaybookSection(`Domain: ${bad}\n`, {}, memoryDir),
      /Domain/,
      `"${bad}" must be refused`
    );
  }
});

// --- P6, half B: THE CRITICAL TEST ----------------------------------------
// With neither Domain: nor an agent, the assembled system prompt must be
// BYTE-IDENTICAL to what supervisor.js produced before P6. The reference in
// fixtures/p6-baseline.json was captured by running the PRE-P6 supervisor.js
// source (fixtures/p6-capture-baseline.mjs), not by restating its formula.

test('appendContextBlocks: an empty playbook block leaves every pre-P6 assembly byte-identical', () => {
  const cases = {
    bare: ['', '', ''],
    bootstrapOnly: ['BOOT', '', ''],
    agentOnly: ['', '\nAgent Role:\nROLE', ''],
    all: ['BOOT', '\nAgent Role:\nROLE', '\nSkills Reference:\nSKILLS'],
  };
  for (const [name, [bootstrap, agentSection, skillsSection]] of Object.entries(cases)) {
    for (const fast of [false, true]) {
      const actual = appendContextBlocks(['BASE'], [
        bootstrap, agentSection, skillsSection, '', fastBlockOrEmpty(fast),
      ]);
      assert.deepEqual(actual, baseline.systemPromptExtra[`${name}${fast ? '+fast' : ''}`],
        `${name}${fast ? '+fast' : ''} drifted from the pre-P6 prompt`);
    }
  }
});

test('appendContextBlocks: a playbook block lands after skills, inside the same joined block', () => {
  const out = appendContextBlocks(['BASE'], [
    'BOOT', '\nAgent Role:\nROLE', '\nSkills Reference:\nSKILLS', '\nDomain Playbook (health):\nPLAY', '',
  ]);
  assert.equal(out.length, 2);
  assert.ok(out[1].indexOf('PLAY') > out[1].indexOf('SKILLS'));
});

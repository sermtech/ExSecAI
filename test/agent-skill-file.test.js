/**
 * The pure rules for an agent's own skills (scripts/core/agent-skill-file.js) and the paths helpers
 * for them (scripts/core/agent-pack.js#skillsDir/skillFile).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {
  skillFileProblems, skillSummary, proposedSkillText, approvedSkillText, renderSkillsBlock, SKILL_INSTRUCTION,
} from '../scripts/core/agent-skill-file.js';
import { skillsDir, skillFile, skillDir } from '../scripts/core/agent-pack.js';

const good = (over = '') => `---\nname: digest\ndescription: Builds it.\nstatus: proposed\nproposed: 2026-11-10\n${over}---\n\nSteps.\n`;

test('skillFileProblems: a valid proposed and a valid approved skill have none', () => {
  assert.deepEqual(skillFileProblems('digest', good()), []);
  assert.deepEqual(skillFileProblems('digest', good('approved: 2026-11-11\n').replace('proposed\n', 'approved\n')), []);
});

test('skillFileProblems: each broken field is named', () => {
  const cases = [
    [null, /no SKILL\.md/],
    ['# just a heading\n', /no frontmatter/],
    [good().replace('name: digest', 'name: other'), /name "other" must equal the folder name "digest"/],
    [good().replace('description: Builds it.', 'description:'), /description is empty/],
    [good().replace('status: proposed', 'status: maybe'), /status "maybe"/],
    [good().replace('status: proposed\n', ''), /status ""/],
    [good().replace('proposed: 2026-11-10', 'proposed: 2026-13-40'), /proposed "2026-13-40"/],
    [good().replace('status: proposed', 'status: approved'), /approved "" is not a date/],
  ];
  for (const [text, re] of cases) assert.match(skillFileProblems('digest', text).join('|'), re, String(text).slice(0, 60));
  assert.match(skillFileProblems('a b', good()).join('|'), /not a skill name/);
});

test('proposedSkillText: round-trips through skillSummary as a valid proposal; refuses bad input', () => {
  const text = proposedSkillText({ name: 'digest', description: ' Builds it. ', body: '\nSteps.\n', date: '2026-11-18' });
  assert.deepEqual(skillSummary('digest', text), { name: 'digest', description: 'Builds it.', status: 'proposed', proposed: '2026-11-18', approved: '', problems: [] });
  assert.throws(() => proposedSkillText({ name: '..', description: 'd', body: 'b', date: '2026-11-18' }), /not a skill name/);
  assert.throws(() => proposedSkillText({ name: 'x', description: 'a\nb', body: 'b', date: '2026-11-18' }), /one line/);
  assert.throws(() => proposedSkillText({ name: 'x', description: 'd', body: '  ', date: '2026-11-18' }), /body is empty/);
});

test('approvedSkillText: sets status and approved inside the frontmatter, touches nothing else, keeps CRLF', () => {
  const out = approvedSkillText(good(), '2026-11-19');
  assert.deepEqual(skillSummary('digest', out), { name: 'digest', description: 'Builds it.', status: 'approved', proposed: '2026-11-10', approved: '2026-11-19', problems: [] });
  assert.ok(out.endsWith('---\n\nSteps.\n'), 'body untouched');
  const crlf = approvedSkillText(good().replace(/\n/g, '\r\n'), '2026-11-19');
  assert.ok(!/[^\r]\n/.test(crlf), 'every newline is still CRLF');
  assert.equal(skillSummary('digest', crlf).status, 'approved');
  assert.equal(skillSummary('digest', approvedSkillText(out, '2026-11-20')).approved, '2026-11-20', 'no duplicate approved line');
  assert.throws(() => approvedSkillText('no frontmatter', '2026-11-19'), /no frontmatter/);
});

test('renderSkillsBlock: own and shared lines in the documented form, then the instruction', () => {
  const text = renderSkillsBlock('boss', [{ name: 'digest', description: 'Builds it.' }], [{ name: 'a', description: 'Does a.' }, { name: 'b' }]);
  assert.equal(text, [
    '', '--- Your skills ---',
    'Your own skills (the owner approved them):',
    '- digest: Builds it. (read AGENTS/boss/skills/digest/SKILL.md before using it)',
    'Shared skills you may use:', '- a: Does a.', '- b',
    SKILL_INSTRUCTION, '--- End skills ---', '',
  ].join('\n'));
});

test('skill paths: built from the pack folder; a name that is not a plain segment is refused before a path exists', () => {
  assert.equal(skillsDir('/d', 'boss'), path.join('/d', 'boss', 'skills'));
  assert.equal(skillFile('/d', 'boss', 'digest'), path.join('/d', 'boss', 'skills', 'digest', 'SKILL.md'));
  for (const bad of ['..', '.', 'a/b', 'a\b', '', 'x y']) assert.throws(() => skillDir('/d', 'boss', bad), /not a skill name/, bad);
  assert.throws(() => skillDir('/d', '../x', 'digest'), /not a pack name/);
});

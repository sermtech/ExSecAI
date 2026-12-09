// The pure agent pack validator (scripts/core/agent-pack-validate.js): one broken
// variant per rule, each built from the valid fixture by ONE edit, so each case
// differs from the others only in the rule it breaks.
// Spec: docs/plans/2026-11-17-agents-step6-spec.md (6a); decisions: interviews/agents-fail-fast.md.
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { validatePack, PACK_KEYS, isPackFolderName } from '../scripts/core/agent-pack-validate.js';
import { parseAgentFile, listFrontmatterEntries } from '../scripts/core/agent-file.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VALID = fs.readFileSync(path.join(ROOT, 'test/fixtures/agent-packs/studies-career/agent.md'), 'utf8')
  .replace(/\r\n/g, '\n');
const SKILLS = ['google-all', 'course-reader', 'smart-crawler'];

const check = (agentText, opts = {}) =>
  validatePack({ slug: 'studies-career', agentText, availableSkills: SKILLS, maxBodyChars: 24000, ...opts });
const errors = (f) => f.filter((x) => x.level === 'error');

function edit(from, to) {
  assert.ok(VALID.includes(from), `fixture has no "${from}"`);
  return VALID.replace(from, to);
}

function expectError(findings, where, pattern) {
  const hit = errors(findings).find((f) => f.where === where);
  assert.ok(hit, `expected an error at "${where}", got ${JSON.stringify(findings)}`);
  if (pattern) assert.match(hit.message, pattern);
}

const NO_WAKE = VALID
  .replace(/^wake_schedule: .*$/m, 'wake_schedule:')
  .replace(/^wake_email: .*$/m, 'wake_email:')
  .replace(/^wake_email_account: .*$/m, 'wake_email_account:')
  .replace(/^wake_deadline_within: .*$/m, 'wake_deadline_within:');

test('validatePack: the fixture has no findings', () => {
  assert.deepEqual(check(VALID), []);
});

test('validatePack: PACK_KEYS is the ten documented keys; harness and model are not among them', () => {
  assert.equal(PACK_KEYS.length, 10);
  assert.ok(!PACK_KEYS.includes('harness') && !PACK_KEYS.includes('model'));
});

test('keys: harness and model belong to the chat, so in agent.md they are unknown keys', () => {
  expectError(check(edit('kind: owner\n', 'kind: owner\nharness: pi\n')), 'harness', /unknown/);
  expectError(check(edit('kind: owner\n', 'kind: owner\nmodel:\n')), 'model', /unknown/);
});

test('CRLF: the fixture saved with CRLF line ends has no findings', () => {
  assert.deepEqual(check(VALID.replace(/\n/g, '\r\n')), []);
});

test('slug: must be a plain segment that does not start with _ or a dot', () => {
  expectError(check(VALID, { slug: '../x' }), 'slug');
  expectError(check(VALID, { slug: '_archive' }), 'slug');
  expectError(check(VALID, { slug: '...' }), 'slug');
  expectError(check(VALID, { slug: '.obsidian' }), 'slug');
  assert.deepEqual(check(VALID, { slug: 'a.b' }), [], 'a dot inside the name is fine');
});

test('isPackFolderName: _ and dot folders in AGENTS/ are not packs', () => {
  assert.deepEqual(['_archive', '.obsidian', '.git', 'chief', 'a.b', 'a_b'].map(isPackFolderName), [false, false, false, true, true, true]);
});

test('frontmatter: a missing block and a stray line without a colon are errors', () => {
  expectError(check(VALID.replace(/^---\n[\s\S]*?\n---\n/, '')), 'frontmatter', /no frontmatter/);
  expectError(check(edit('kind: owner\n', 'kind: owner\noops\n')), 'frontmatter', /oops/);
});

test('BOM: a byte-order mark before the frontmatter (a Windows editor adds one) is not part of the file', () => {
  const bom = String.fromCharCode(0xfeff);
  assert.deepEqual(check(bom + VALID), []);
  assert.deepEqual(parseAgentFile(bom + VALID), parseAgentFile(VALID));
  assert.deepEqual(listFrontmatterEntries(bom + VALID), listFrontmatterEntries(VALID));
  // only ONE, only at the very start: anything else is still not frontmatter
  expectError(check(bom + bom + VALID), 'frontmatter', /no frontmatter/);
  expectError(check(`\n${bom}${VALID}`), 'frontmatter', /no frontmatter/);
});

test('keys: a missing key is an error naming it', () => {
  expectError(check(edit('color: #22c55e\n', '')), 'color', /missing/);
});

test('keys: an unknown key is an error naming it', () => {
  expectError(check(edit('color: #22c55e\n', 'color: #22c55e\ndomain: health\n')), 'domain', /unknown/);
});

test('keys: a repeated key is an error', () => {
  expectError(check(edit('private: false\n', 'private: false\nprivate: true\n')), 'private', /more than once/);
});

test('keys: a value-required key left blank is an error', () => {
  expectError(check(edit('kind: owner\n', 'kind:\n')), 'kind', /needs a value/);
});

test('values: kind, private, color, budget formats', () => {
  expectError(check(edit('kind: owner', 'kind: boss')), 'kind');
  expectError(check(edit('private: false', 'private: no')), 'private');
  expectError(check(edit('color: #22c55e', 'color: green')), 'color');
  expectError(check(edit('budget_runs_per_week: 10', 'budget_runs_per_week: ten')), 'budget_runs_per_week');
});

test('values: budget 0 with a wake_ key set is an error; 0 with no wake keys is fine', () => {
  expectError(check(edit('budget_runs_per_week: 10', 'budget_runs_per_week: 0')), 'budget_runs_per_week', /above 0/);
  assert.deepEqual(errors(check(NO_WAKE.replace('budget_runs_per_week: 10', 'budget_runs_per_week: 0'))), []);
});

test('values: ANY single wake_ key counts as waking (the budget rule applies)', () => {
  const zero = (t) => t.replace('budget_runs_per_week: 10', 'budget_runs_per_week: 0');
  expectError(check(zero(NO_WAKE.replace(/^wake_email:$/m, 'wake_email: from:(examplecollege.edu)'))), 'budget_runs_per_week', /above 0/);
  expectError(check(zero(NO_WAKE.replace(/^wake_deadline_within:$/m, 'wake_deadline_within: 3d'))), 'budget_runs_per_week', /above 0/);
  expectError(check(zero(NO_WAKE.replace(/^wake_schedule:$/m, 'wake_schedule: daily 07:00'))), 'budget_runs_per_week', /above 0/);
});

test('values: wake_schedule entries must parse and must not be RRULE', () => {
  expectError(check(edit('weekly sunday 18:00', 'fortnightly 18:00')), 'wake_schedule', /fortnightly/);
  expectError(check(edit('weekly sunday 18:00', 'RRULE:FREQ=DAILY')), 'wake_schedule', /RRULE/);
});

test('values: wake_schedule holding only separators is an error, not "set"', () => {
  expectError(check(NO_WAKE.replace(/^wake_schedule:$/m, 'wake_schedule: ;')), 'wake_schedule', /no schedule/);
});

test('values: wake_email must be an arrival-time query; deadline must be <n>d', () => {
  expectError(check(edit('wake_email: from:(examplecollege.edu) OR subject:(CRS201 OR CRS202)', 'wake_email: label:school')), 'wake_email');
  expectError(check(edit('wake_deadline_within: 3d', 'wake_deadline_within: 3 days')), 'wake_deadline_within');
});

test('values: wake_email_account is required with wake_email, blank without it, and looks like an address', () => {
  expectError(check(edit('wake_email_account: owner@example.com', 'wake_email_account:')), 'wake_email_account', /needs|required/);
  expectError(check(edit('wake_email_account: owner@example.com', 'wake_email_account: not-an-address')), 'wake_email_account', /address/);
  expectError(check(NO_WAKE.replace(/^wake_email_account:$/m, 'wake_email_account: owner@example.com')), 'wake_email_account', /blank/);
});

test('skills: a missing skill is a WARNING, not an error', () => {
  const f = check(edit('skills: google-all, course-reader, smart-crawler', 'skills: google-all, no-such-skill'));
  assert.deepEqual(errors(f), []);
  const w = f.find((x) => x.level === 'warning' && x.where === 'skills');
  assert.ok(w, JSON.stringify(f));
  assert.match(w.message, /no-such-skill/);
});

test('body: must start with "# Agent: <Name>"', () => {
  expectError(check(edit('# Agent: Studies & Career', '# Studies & Career')), 'body', /# Agent:/);
});

test('body: the five sections in order, no others, none empty', () => {
  expectError(check(edit('## Rules\n', '## Rulez\n')), 'sections');
  expectError(check(edit('## Ask me first\n', '## Extra\nx\n\n## Ask me first\n')), 'sections');
  const swapped = VALID.replace('## Persona\n', '## TMP\n').replace('## Rules\n', '## Persona\n').replace('## TMP\n', '## Rules\n');
  expectError(check(swapped), 'sections');
  const empty = VALID.replace(/## Persona\n[^\n]+\n/, '## Persona\n');
  expectError(check(empty), 'section:Persona', /empty/);
});

test('body: an owner\'s Goals needs at least one REAL ISO date', () => {
  const noDate = VALID.replace(/## Goals\n[\s\S]*?\n\n## Do without asking/, '## Goals\n- CRS201: get an A.\n\n## Do without asking');
  expectError(check(noDate), 'section:Goals', /date/);
  expectError(check(noDate.replace('get an A.', 'get an A by 2026-13-45.')), 'section:Goals', /date/);
  assert.deepEqual(errors(check(noDate.replace('kind: owner', 'kind: specialist'))), []);
});

test('body: over maxBodyChars is an error naming the setting', () => {
  expectError(check(VALID, { maxBodyChars: 100 }), 'body', /agent_role_max_chars/);
});

test('validatePack: availableSkills and maxBodyChars are required (programmer error, throws)', () => {
  assert.throws(() => validatePack({ slug: 'x', agentText: VALID, maxBodyChars: 1 }), /availableSkills/);
  assert.throws(() => validatePack({ slug: 'x', agentText: VALID, availableSkills: [] }), /maxBodyChars/);
});

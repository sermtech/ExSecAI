// scripts/agent-check.js: the command-line face of the agent pack validator.
// Runs against a throwaway data root only.
import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawnSync } from 'child_process';
import { fileURLToPath } from 'url';
import { newAgentMemoryText } from '../scripts/core/agent-memory.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(ROOT, 'scripts', 'agent-check.js');
const VALID = fs.readFileSync(path.join(ROOT, 'test/fixtures/agent-packs/studies-career/agent.md'), 'utf8')
  .replace(/\r\n/g, '\n')
  .replace(/^skills: .*$/m, 'skills:'); // no dependency on the machine's installed skills

const made = [];
after(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });

function dataRoot(packs, noMemory = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-check-'));
  made.push(dir);
  for (const [slug, text] of Object.entries(packs)) {
    fs.mkdirSync(path.join(dir, 'AGENTS', slug), { recursive: true });
    if (text !== null) fs.writeFileSync(path.join(dir, 'AGENTS', slug, 'agent.md'), text);
    if (text !== null && !noMemory.includes(slug)) {
      fs.writeFileSync(path.join(dir, 'AGENTS', slug, 'MEMORY.md'), newAgentMemoryText(slug, 'A test agent.', '2026-11-17'));
    }
  }
  fs.mkdirSync(path.join(dir, 'AGENTS', '_archive'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'AGENTS', '.obsidian'), { recursive: true }); // a tool's folder, not a pack
  return dir;
}

const run = (args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });

test('agent-check: all packs valid -> one ok line each, exit 0', () => {
  const r = run([`--data-root=${dataRoot({ 'studies-career': VALID })}`]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^studies-career\s+ok$/m);
  assert.doesNotMatch(r.stdout, /_archive|\.obsidian/);
});

test('agent-check: a broken pack -> one line per finding, exit 1', () => {
  const r = run([`--data-root=${dataRoot({ 'studies-career': VALID, broken: VALID.replace('color: #22c55e\n', '') })}`]);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /^broken\s+ERROR\s+agent\.md\s+color: .*missing/m);
  assert.match(r.stdout, /^studies-career\s+ok$/m);
});

test('agent-check: a folder without agent.md is an error', () => {
  const r = run([`--data-root=${dataRoot({ empty: null })}`]);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /^empty\s+ERROR\s+agent\.md\s+file: /m);
});

test('agent-check: one slug checks only that pack; an unknown slug is an error', () => {
  const root = dataRoot({ 'studies-career': VALID, broken: 'x' });
  const one = run(['studies-career', `--data-root=${root}`]);
  assert.equal(one.status, 0, one.stdout);
  assert.doesNotMatch(one.stdout, /broken/);
  const none = run(['nope', `--data-root=${root}`]);
  assert.equal(none.status, 1);
  assert.match(none.stdout, /^nope\s+ERROR\s+agent\.md\s+file: /m);
});

test('agent-check: a missing skill warns but exits 0', () => {
  const r = run([`--data-root=${dataRoot({ s: VALID.replace(/^skills:$/m, 'skills: no-such-skill-xyz') })}`]);
  assert.equal(r.status, 0, r.stdout);
  assert.match(r.stdout, /^s\s+WARN\s+agent\.md\s+skills: .*no-such-skill-xyz/m);
});

test('agent-check: a path-like slug is refused before any file is read', () => {
  const root = dataRoot({});
  fs.mkdirSync(path.join(root, 'outside'));
  fs.writeFileSync(path.join(root, 'outside', 'agent.md'), '---\nkind: SECRET-VALUE\n---\n');
  const r = run(['../outside', `--data-root=${root}`]);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /^\.\.\/outside\s+ERROR\s+agent\.md\s+slug: /m);
  assert.doesNotMatch(r.stdout, /SECRET-VALUE/);
});

test('agent-check: no AGENTS folder exits 1; an empty one says 0 packs', () => {
  const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-check-'));
  made.push(bare);
  const r = run([`--data-root=${bare}`]);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /no AGENTS folder/);
  const empty = run([`--data-root=${dataRoot({})}`]);
  assert.equal(empty.status, 0);
  assert.match(empty.stdout, /^0 packs in /m);
});

test('agent-check: a --data-root that does not exist is a usage error (exit 2, stderr)', () => {
  const r = run([`--data-root=${path.join(os.tmpdir(), 'no-such-root-agent-check-xyz')}`]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /usage:/);
});

test('agent-check: usage mistakes go to stderr with exit 2', () => {
  const r = run(['a', 'b']);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /^usage:/m);
  const f = run(['--bogus']);
  assert.equal(f.status, 2);
});

test('agent-check: a pack without MEMORY.md is an ERROR line naming MEMORY.md, exit 1', () => {
  const r = run([`--data-root=${dataRoot({ nomem: VALID, fine: VALID }, ['nomem'])}`]);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /^nomem\s+ERROR\s+MEMORY\.md\s+file: missing MEMORY\.md/m);
  assert.match(r.stdout, /^fine\s+ok$/m);
});

test('agent-check: a MEMORY.md missing a section is an ERROR line naming the section', () => {
  const root = dataRoot({ short: VALID });
  const f = path.join(root, 'AGENTS', 'short', 'MEMORY.md');
  fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(/^## 8\. .*$/m, ''));
  const r = run([`--data-root=${root}`]);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /^short\s+ERROR\s+MEMORY\.md\s+section 8: missing section "## 8\. Deadlines"/m);
});

test('agent-check: an own skill folder without a valid SKILL.md is a warning, the pack still passes (exit 0)', () => {
  const dir = dataRoot({ 'studies-career': VALID });
  const skills = path.join(dir, 'AGENTS', 'studies-career', 'skills');
  fs.mkdirSync(path.join(skills, 'empty'), { recursive: true });
  fs.mkdirSync(path.join(skills, 'nofm'), { recursive: true });
  fs.writeFileSync(path.join(skills, 'nofm', 'SKILL.md'), '# no frontmatter\n');
  fs.mkdirSync(path.join(skills, 'fine'), { recursive: true });
  fs.writeFileSync(path.join(skills, 'fine', 'SKILL.md'), '---\nname: fine\ndescription: Ok.\nstatus: proposed\nproposed: 2026-11-10\n---\n\nSteps.\n');
  const r = run([`--data-root=${dir}`]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^studies-career\s+WARN\s+skills\/empty\s+SKILL\.md: no SKILL\.md in the folder$/m);
  assert.match(r.stdout, /^studies-career\s+WARN\s+skills\/nofm\s+SKILL\.md: SKILL\.md has no frontmatter/m);
  assert.doesNotMatch(r.stdout, /skills\/fine/);
});

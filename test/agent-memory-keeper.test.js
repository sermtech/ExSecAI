// The memory keeper (plan step 34): scripts/core/agent-memory-keeper.js and the command
// scripts/agent-memory-keeper.js. Throwaway data roots only; no model anywhere.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { keepAgentMemory } from '../scripts/core/agent-memory-keeper.js';
import { writeScopedMemory } from '../scripts/core/memory-scoped-write.js';
import { newAgentMemoryText, validateAgentMemory, MEMORY_CAP_BYTES } from '../scripts/core/agent-memory.js';
import { writePack } from './helpers/agent-pack-fixture.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(ROOT, 'scripts', 'agent-memory-keeper.js');

const made = [];
after(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-keeper-')); made.push(d); return d; };

/** Insert `lines` right under the heading of section `n`. */
function withLines(memory, n, lines) {
  return memory.replace(new RegExp(`(## ${n}\\. [^\\n]*\\n)`), (m) => `${m}${lines.join('\n')}\n`);
}
const pad = (n) => String(n).padStart(2, '0');
/** `count` lessons, newest first, the newest on 2026-12-31 and one per day back. */
function lessons(count) {
  return Array.from({ length: count }, (_, i) => {
    const d = new Date(Date.UTC(2026, 11, 31 - i));
    return `- ${d.toISOString().slice(0, 10)}: lesson ${count - i}`;
  });
}
/** `count` journal lines, newest first, one per day back from 2026-11-17. */
function journal(count) {
  return Array.from({ length: count }, (_, i) => {
    const d = new Date(Date.UTC(2026, 10, 17 - i));
    return `- ${d.toISOString().slice(0, 10)} 08:00: run ${count - i} -- ok`;
  });
}
function section(text, n) {
  const ls = text.split(/\r?\n/);
  const at = ls.findIndex((l) => l.startsWith(`## ${n}. `));
  const rest = ls.slice(at + 1);
  const end = rest.findIndex((l) => l.startsWith('## '));
  return (end === -1 ? rest : rest.slice(0, end)).filter(Boolean);
}
function setup(memoryEdit) {
  const root = tmp();
  const agentsDir = path.join(root, 'AGENTS');
  writePack(agentsDir, 'boss', {}, { memory: memoryEdit(newAgentMemoryText('boss', 'A test agent.', '2026-11-17')) });
  const memFile = path.join(agentsDir, 'boss', 'MEMORY.md');
  return { root, agentsDir, memFile, read: () => fs.readFileSync(memFile, 'utf8') };
}
const fat = (m) => withLines(withLines(m, 3, lessons(25)), 7, journal(13));

test('keeper: a dry run reports what it would move and changes nothing', async () => {
  const s = setup(fat);
  const before = s.read();
  const r = await keepAgentMemory({ agentsDir: s.agentsDir, slug: 'boss', apply: false });
  assert.equal(r.applied, false);
  assert.equal(r.lessonsMoved, 5);
  assert.equal(r.journalMoved, 3);
  assert.equal(s.read(), before);
  assert.ok(!fs.existsSync(path.join(s.agentsDir, 'boss', 'MEMORY')), 'no archive or journal folder created');
  assert.deepEqual(fs.readdirSync(path.join(s.agentsDir, 'boss')).filter((f) => f.endsWith('.lock')), []);
});

test('keeper: --apply keeps the 20 newest lessons and files the rest by the year of each entry date', async () => {
  const s = setup((m) => withLines(m, 3, [...lessons(25), '- 2025-03-01: very old A', '- 2024-12-31: very old B']));
  const all = section(s.read(), 3);
  assert.equal(all.length, 27);
  const r = await keepAgentMemory({ agentsDir: s.agentsDir, slug: 'boss', apply: true });
  assert.equal(r.applied, true);
  assert.equal(r.lessonsMoved, 7);
  assert.deepEqual(section(s.read(), 3), all.slice(0, 20));
  assert.deepEqual(validateAgentMemory(s.read()), []);
  const archive = (y) => fs.readFileSync(path.join(s.agentsDir, 'boss', 'MEMORY', 'archive', `lessons-${y}.md`), 'utf8');
  const moved = all.slice(20);
  for (const y of [2026, 2025, 2024]) {
    assert.deepEqual(archive(y).split('\n').filter((l) => l.startsWith('- ')), moved.filter((l) => l.startsWith(`- ${y}`)), `lessons-${y}.md`);
  }
  assert.equal(moved.filter((l) => l.startsWith('- 2026')).length, 5);
  assert.match(archive(2026), /^# Lessons -- 2026/);
});

test('keeper: --apply rolls section 7 past 10 into MEMORY/journal/<YYYY-MM>.md, newest first, and is idempotent', async () => {
  const s = setup((m) => withLines(m, 7, [...journal(13), '- 2026-10-02 09:30: first']));
  const all = section(s.read(), 7);
  const r = await keepAgentMemory({ agentsDir: s.agentsDir, slug: 'boss', apply: true });
  assert.equal(r.journalMoved, 4);
  assert.deepEqual(section(s.read(), 7), all.slice(0, 10));
  const oct = fs.readFileSync(path.join(s.agentsDir, 'boss', 'MEMORY', 'journal', '2026-10.md'), 'utf8');
  assert.deepEqual(oct.split('\n').filter((l) => l.startsWith('- ')), all.slice(10).filter((l) => l.startsWith('- 2026-10')));
  assert.ok(oct.includes('- 2026-10-02 09:30: first'));
  assert.deepEqual(validateAgentMemory(s.read()), []);
  const after1 = s.read();
  const again = await keepAgentMemory({ agentsDir: s.agentsDir, slug: 'boss', apply: true });
  assert.equal(again.lessonsMoved + again.journalMoved, 0);
  assert.equal(s.read(), after1);
});

test('keeper: moved lines go on top of an archive file that already exists', async () => {
  const s = setup((m) => withLines(m, 3, lessons(22)));
  const archiveDir = path.join(s.agentsDir, 'boss', 'MEMORY', 'archive');
  fs.mkdirSync(archiveDir, { recursive: true });
  fs.writeFileSync(path.join(archiveDir, 'lessons-2026.md'), '# Lessons -- 2026\n\n- 2026-01-05: older already filed\n');
  await keepAgentMemory({ agentsDir: s.agentsDir, slug: 'boss', apply: true });
  const lines = fs.readFileSync(path.join(archiveDir, 'lessons-2026.md'), 'utf8').split('\n').filter((l) => l.startsWith('- '));
  assert.equal(lines.length, 3);
  assert.equal(lines[2], '- 2026-01-05: older already filed');
  assert.ok(lines[0] > lines[1], 'the two moved lines are newest first above it');
});

test('keeper: section 5 over 10 active topics and MEMORY.md over 16 KB are reported, never changed', async () => {
  const topics = Array.from({ length: 12 }, (_, i) => `- 2026-11-0${(i % 9) + 1}: \`MEMORY/t${i}.md\` -- ${i < 11 ? 'active' : 'closed'} -- topic ${i}`);
  const filler = Array.from({ length: 200 }, (_, i) => `- 2026-01-01: filler ${i} ${'x'.repeat(90)}`);
  const s = setup((m) => withLines(withLines(m, 5, topics), 4, filler));
  const before = s.read();
  assert.ok(Buffer.byteLength(before) > MEMORY_CAP_BYTES);
  const r = await keepAgentMemory({ agentsDir: s.agentsDir, slug: 'boss', apply: true });
  assert.equal(r.activeTopics, 11, 'closed topics are not active');
  assert.equal(s.read(), before, 'nothing to move, nothing changed');
  assert.ok(r.reports.some((x) => /section 5.*11 active topics/.test(x)), r.reports.join('|'));
  assert.ok(r.reports.some((x) => /over 16 KB/.test(x)), r.reports.join('|'));
  const quiet = setup((m) => m);
  assert.deepEqual((await keepAgentMemory({ agentsDir: quiet.agentsDir, slug: 'boss', apply: true })).reports, []);
});

test('keeper: a MEMORY.md that is already invalid, or a lesson without a date, is an error and is left alone', async () => {
  const s = setup(() => '# MEMORY -- boss\n\nno sections\n');
  const before = s.read();
  await assert.rejects(keepAgentMemory({ agentsDir: s.agentsDir, slug: 'boss', apply: true }), /invalid|missing section/);
  assert.equal(s.read(), before);
  const d = setup((m) => withLines(m, 3, [...lessons(21), '- no date here']));
  const dBefore = d.read();
  await assert.rejects(keepAgentMemory({ agentsDir: d.agentsDir, slug: 'boss', apply: true }), /cannot be filed by year/);
  assert.equal(d.read(), dBefore);
  assert.ok(!fs.existsSync(path.join(d.agentsDir, 'boss', 'MEMORY')));
});

test('keeper: it takes the memory lock, so an agent writing at the same time loses no line', async () => {
  const s = setup((m) => withLines(m, 3, lessons(22)));
  const agentWrites = Array.from({ length: 6 }, (_, i) => writeScopedMemory({
    scope: 'self', op: 'append_entry', params: { section: 3, text: `fresh ${i}` }, agentsDir: s.agentsDir, agentName: 'boss', projectDir: null, now: new Date('2026-11-18T10:00:00'),
  }));
  const keeper = keepAgentMemory({ agentsDir: s.agentsDir, slug: 'boss', apply: true });
  await Promise.all([...agentWrites, keeper]);
  const kept = section(s.read(), 3);
  const filed = fs.readFileSync(path.join(s.agentsDir, 'boss', 'MEMORY', 'archive', 'lessons-2026.md'), 'utf8').split('\n').filter((l) => l.startsWith('- '));
  assert.ok(filed.length > 0, 'the keeper filed something');
  const everything = [...kept, ...filed];
  assert.equal(everything.length, 22 + 6, 'every old lesson and every fresh one is somewhere');
  for (let i = 0; i < 6; i++) assert.ok(everything.some((l) => l.endsWith(`fresh ${i}`)), `fresh ${i} lost`);
  assert.deepEqual(validateAgentMemory(s.read()), []);
});

// ---- the command ----

const run = (args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });

function twoPackRoot() {
  const root = tmp();
  const agentsDir = path.join(root, 'AGENTS');
  writePack(agentsDir, 'fat', {}, { memory: fat(newAgentMemoryText('fat', 'A test agent.', '2026-11-17')) });
  writePack(agentsDir, 'lean', {});
  return { root, fat: path.join(agentsDir, 'fat', 'MEMORY.md') };
}

test('command: dry run by default prints per pack and changes nothing; --apply fixes and says so', () => {
  const t = twoPackRoot();
  const before = fs.readFileSync(t.fat, 'utf8');
  let r = run([`--data-root=${t.root}`]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^fat\s+would move 5 lessons .*lessons-2026\.md/m);
  assert.match(r.stdout, /^fat\s+would move 3 journal entries .*journal\/2026-11\.md/m);
  assert.match(r.stdout, /^lean\s+ok$/m);
  assert.match(r.stdout, /dry run/i);
  assert.equal(fs.readFileSync(t.fat, 'utf8'), before);
  r = run(['--apply', `--data-root=${t.root}`]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^fat\s+moved 5 lessons/m);
  assert.notEqual(fs.readFileSync(t.fat, 'utf8'), before);
  assert.deepEqual(validateAgentMemory(fs.readFileSync(t.fat, 'utf8')), []);
  r = run(['--apply', `--data-root=${t.root}`]);
  assert.match(r.stdout, /^fat\s+ok$/m, 'a second run has nothing to do');
});

test('command: an agent it cannot fix is an ERROR line and exit 1; the others are still done', () => {
  const t = twoPackRoot();
  writePack(path.join(t.root, 'AGENTS'), 'broken', {}, { memory: '# MEMORY\nnothing\n' });
  const r = run(['--apply', `--data-root=${t.root}`]);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /^broken\s+ERROR\b/m);
  assert.match(r.stdout, /^fat\s+moved 5 lessons/m);
});

test('command: usage errors exit 2 on stderr', () => {
  const t = twoPackRoot();
  for (const args of [['--nope'], ['fat'], ['--apply=yes']]) {
    const r = run([...args, `--data-root=${t.root}`]);
    assert.equal(r.status, 2, args.join(' '));
    assert.match(r.stderr, /usage:/);
    assert.equal(r.stdout, '');
  }
});

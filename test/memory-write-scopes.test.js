/**
 * memory_write scopes: 'library' (the old behaviour), 'self' (the calling agent's own
 * AGENTS/<slug>/MEMORY.md and MEMORY/) and 'project' (the session's project folder).
 * Everything runs in a temp data root; the live root is never touched.
 */
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSharedAgentTools } from '../scripts/supervisor/shared-agent-tools.js';
import { writePack } from './helpers/agent-pack-fixture.js';
import { validateAgentMemory, MEMORY_CAP_BYTES } from '../scripts/core/agent-memory.js';
import { writeScopedMemory, MEMORY_OPS } from '../scripts/core/memory-scoped-write.js';

let root;
let projectDir;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-memscope-'));
  fs.mkdirSync(path.join(root, 'MEMORY'), { recursive: true });
  writePack(path.join(root, 'AGENTS'), 'boss');
  writePack(path.join(root, 'AGENTS'), 'other');
  projectDir = path.join(root, 'proj');
  fs.mkdirSync(projectDir);
  fs.writeFileSync(path.join(projectDir, 'MEMORY.md'), [
    '# MEMORY -- proj', '', 'Last refreshed: 2026-11-17.', '',
    '## 1. What this is (durable)', '- A project.', '',
    '## 2. Current state (volatile -- rewrite, do not append)', '', '',
    '## 3. Decisions and lessons (dated, newest first, at most ~20)', '',
    '## 4. Open threads (dated)', '',
    '## 5. Topic files (index of MEMORY/, at most ~10 active)', '',
  ].join('\n'));
});
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

const toolFor = (opts = {}) => createSharedAgentTools(root, { logFn: () => {}, ...opts }).find((t) => t.name === 'memory_write');
const run = async (tool, params) => (await tool.execute('t', params)).content[0].text;
const bossMemory = () => fs.readFileSync(path.join(root, 'AGENTS', 'boss', 'MEMORY.md'), 'utf8');
const sectionLines = (text, n) => {
  const ls = text.split(/\r?\n/);
  const at = ls.findIndex((l) => l.startsWith(`## ${n}. `));
  const rest = ls.slice(at + 1);
  const end = rest.findIndex((l) => l.startsWith('## '));
  return (end === -1 ? rest : rest.slice(0, end)).filter(Boolean);
};

test('self: ops land in the calling agent\'s MEMORY.md, and only there', async () => {
  const tool = toolFor({ agentName: 'boss' });
  const otherBefore = fs.readFileSync(path.join(root, 'AGENTS', 'other', 'MEMORY.md'), 'utf8');
  let reply = await run(tool, { scope: 'self', op: 'append_entry', section: 3, text: 'use short replies -- owner asked' });
  assert.match(reply, /AGENTS\/boss\/MEMORY\.md/);
  await run(tool, { scope: 'self', op: 'rewrite_state', text: 'Goal A on track.' });
  await run(tool, { scope: 'self', op: 'remember', text: 'call me Owner' });
  await run(tool, { scope: 'self', op: 'add_deadline', date: '2026-12-15', what: 'final exam', source: 'CourseSite' });
  await run(tool, { scope: 'self', op: 'add_deadline', date: '2026-11-20', what: 'essay', source: 'owner said' });
  const t = bossMemory();
  assert.match(sectionLines(t, 3)[0], /^- \d{4}-\d{2}-\d{2}: use short replies -- owner asked$/);
  assert.deepEqual(sectionLines(t, 2), ['Goal A on track.']);
  assert.match(sectionLines(t, 6)[0], /^- \d{4}-\d{2}-\d{2}: "call me Owner"$/);
  assert.deepEqual(sectionLines(t, 8), ['- 2026-11-20: essay -- owner said', '- 2026-12-15: final exam -- CourseSite']);
  assert.deepEqual(validateAgentMemory(t), []);
  assert.equal(fs.readFileSync(path.join(root, 'AGENTS', 'other', 'MEMORY.md'), 'utf8'), otherBefore);
  reply = await run(tool, { scope: 'self', op: 'remove_deadline', date: '2026-11-20', what: 'essay' });
  assert.match(reply, /Memory written/);
  assert.deepEqual(sectionLines(bossMemory(), 8), ['- 2026-12-15: final exam -- CourseSite']);
  assert.deepEqual(fs.readdirSync(path.join(root, 'AGENTS', 'boss')).filter((f) => f.endsWith('.lock')), [], 'lock released');
});

test('self: the agent cannot choose the folder (no path parameter, bad names refused)', async () => {
  const tool = toolFor({ agentName: 'boss' });
  assert.ok(!('path' in tool.parameters.properties) && !('agent' in tool.parameters.properties));
  const before = bossMemory();
  const reply = await run(tool, { scope: 'self', agent: 'other', op: 'remember', text: 'x' });
  assert.match(sectionLines(bossMemory(), 6)[0], /"x"/, 'an extra agent parameter is ignored: it still writes boss');
  assert.notEqual(bossMemory(), before);
  assert.match(reply, /boss/);
  const bad = await run(tool, { scope: 'self', op: 'open_topic', topic: '../evil', title: 'T', summary: 's' });
  assert.match(bad, /^Error:.*topic/);
  assert.ok(!fs.existsSync(path.join(root, 'AGENTS', 'evil.md')));
});

test('self: a session without an agent refuses, naming why', async () => {
  const reply = await run(toolFor(), { scope: 'self', op: 'remember', text: 'x' });
  assert.match(reply, /^Error:.*needs an agent/);
  assert.equal(sectionLines(bossMemory(), 6).length, 0);
});

test('self: an agent whose MEMORY.md is missing is an error, not a created file', async () => {
  writePack(path.join(root, 'AGENTS'), 'bare', {}, { memory: false });
  const reply = await run(toolFor({ agentName: 'bare' }), { scope: 'self', op: 'remember', text: 'x' });
  assert.match(reply, /^Error:.*does not exist/);
  assert.ok(!fs.existsSync(path.join(root, 'AGENTS', 'bare', 'MEMORY.md')));
});

test('self: an edit that would leave MEMORY.md invalid is refused and writes nothing', async () => {
  const pack = path.join(root, 'AGENTS', 'boss', 'MEMORY.md');
  fs.writeFileSync(pack, bossMemory().replace(/## 8\. [^\n]*\n/, ''));
  const before = bossMemory();
  const reply = await run(toolFor({ agentName: 'boss' }), { scope: 'self', op: 'append_entry', section: 3, text: 'x' });
  assert.match(reply, /^Error:.*(invalid|section 8)/);
  assert.equal(bossMemory(), before);
});

test('self: a function agentName is read at call time', async () => {
  let who = 'boss';
  const tool = toolFor({ agentName: () => who });
  who = 'other';
  await run(tool, { scope: 'self', op: 'remember', text: 'for other' });
  assert.match(fs.readFileSync(path.join(root, 'AGENTS', 'other', 'MEMORY.md'), 'utf8'), /for other/);
  assert.doesNotMatch(bossMemory(), /for other/);
});

test('self: topic lifecycle through the tool (open, append, close, archive)', async () => {
  const tool = toolFor({ agentName: 'boss' });
  await run(tool, { scope: 'self', op: 'open_topic', topic: 'crs102', title: 'CRS201 fall', summary: 'Course notes.', closes: '2026-12-15' });
  const topicFile = path.join(root, 'AGENTS', 'boss', 'MEMORY', 'crs102.md');
  assert.match(fs.readFileSync(topicFile, 'utf8'), /status: active/);
  assert.match(sectionLines(bossMemory(), 5)[0], /`MEMORY\/crs102\.md` -- active -- CRS201 fall$/);
  assert.match(await run(tool, { scope: 'self', op: 'open_topic', topic: 'crs102', title: 'T', summary: 's' }), /^Error:.*already exists/);
  await run(tool, { scope: 'self', op: 'append_topic', topic: 'crs102', text: 'read chapter 1' });
  assert.match(fs.readFileSync(topicFile, 'utf8'), /- \d{4}-\d{2}-\d{2}: read chapter 1/);
  await run(tool, { scope: 'self', op: 'close_topic', topic: 'crs102', outcome: 'Passed.' });
  assert.match(fs.readFileSync(topicFile, 'utf8'), /status: closed/);
  assert.match(sectionLines(bossMemory(), 5)[0], /-- closed -- CRS201 fall$/);
  await run(tool, { scope: 'self', op: 'archive_topic', topic: 'crs102' });
  assert.ok(!fs.existsSync(topicFile));
  assert.ok(fs.existsSync(path.join(root, 'AGENTS', 'boss', 'MEMORY', 'archive', 'crs102.md')));
  assert.deepEqual(sectionLines(bossMemory(), 5), []);
  assert.match(await run(tool, { scope: 'self', op: 'append_topic', topic: 'crs102', text: 'x' }), /^Error:.*no topic/);
});

test('two concurrent append_entry calls both land', async () => {
  const tool = toolFor({ agentName: 'boss' });
  const calls = Array.from({ length: 8 }, (_, i) => run(tool, { scope: 'self', op: 'append_entry', section: 3, text: `lesson ${i}` }));
  const replies = await Promise.all(calls);
  for (const r of replies) assert.match(r, /Memory written/);
  const lines = sectionLines(bossMemory(), 3);
  assert.equal(lines.length, 8);
  for (let i = 0; i < 8; i++) assert.ok(lines.some((l) => l.endsWith(`lesson ${i}`)), `lesson ${i} lost`);
});

test('two tool instances (two processes in effect) also do not lose a line', async () => {
  const a = toolFor({ agentName: 'boss' });
  const b = toolFor({ agentName: 'boss' });
  await Promise.all([
    run(a, { scope: 'self', op: 'append_entry', section: 4, text: 'from a' }),
    run(b, { scope: 'self', op: 'append_entry', section: 4, text: 'from b' }),
  ]);
  assert.equal(sectionLines(bossMemory(), 4).length, 2);
});

test('journal rollover: the 11th entry moves the oldest into MEMORY/journal/<month>.md', async () => {
  const tool = toolFor({ agentName: 'boss' });
  const old = Array.from({ length: 10 }, (_, i) => `- 2026-10-${String(i + 1).padStart(2, '0')} 08:00: run ${i + 1}`).reverse();
  fs.writeFileSync(path.join(root, 'AGENTS', 'boss', 'MEMORY.md'),
    bossMemory().replace(/(## 7\. [^\n]*\n)/, `$1${old.join('\n')}\n`));
  const reply = await run(tool, { scope: 'self', op: 'append_entry', section: 7, text: 'newest run -- ok' });
  assert.match(reply, /moved to MEMORY\/journal\/2026-10\.md/);
  const lines = sectionLines(bossMemory(), 7);
  assert.equal(lines.length, 10);
  assert.match(lines[0], /^- \d{4}-\d{2}-\d{2} \d{2}:\d{2}: newest run -- ok$/);
  assert.equal(lines[9], '- 2026-10-02 08:00: run 2');
  const journal = fs.readFileSync(path.join(root, 'AGENTS', 'boss', 'MEMORY', 'journal', '2026-10.md'), 'utf8');
  assert.match(journal, /- 2026-10-01 08:00: run 1/);
});

test('over-cap: the reply carries the note when MEMORY.md is over 16 KB', async () => {
  const tool = toolFor({ agentName: 'boss' });
  assert.doesNotMatch(await run(tool, { scope: 'self', op: 'append_entry', section: 3, text: 'small' }), /over the 16 KB cap/);
  const filler = Array.from({ length: 200 }, (_, i) => `- 2026-01-01: filler ${i} ${'x'.repeat(90)}`).join('\n');
  fs.writeFileSync(path.join(root, 'AGENTS', 'boss', 'MEMORY.md'),
    bossMemory().replace(/(## 3\. [^\n]*\n)/, `$1${filler}\n`));
  assert.ok(Buffer.byteLength(bossMemory()) > MEMORY_CAP_BYTES);
  assert.match(await run(tool, { scope: 'self', op: 'append_entry', section: 3, text: 'more' }), /NOTE: this MEMORY\.md is \d+ KB, over the 16 KB cap/);
});

test('project: edits <projectDir>/MEMORY.md and MEMORY/, and refuses agent-only ops', async () => {
  const tool = toolFor({ projectDir });
  const reply = await run(tool, { scope: 'project', op: 'append_entry', section: 3, text: 'use pnpm -- faster' });
  assert.match(reply, /proj\/MEMORY\.md/);
  const text = fs.readFileSync(path.join(projectDir, 'MEMORY.md'), 'utf8');
  assert.match(sectionLines(text, 3)[0], /^- \d{4}-\d{2}-\d{2}: use pnpm -- faster$/);
  await run(tool, { scope: 'project', op: 'open_topic', topic: 'migration', title: 'DB migration', summary: 'Moving to pg.' });
  assert.ok(fs.existsSync(path.join(projectDir, 'MEMORY', 'migration.md')));
  assert.match(sectionLines(fs.readFileSync(path.join(projectDir, 'MEMORY.md'), 'utf8'), 5)[0], /`MEMORY\/migration\.md` -- active/);
  const before = fs.readFileSync(path.join(projectDir, 'MEMORY.md'), 'utf8');
  for (const params of [
    { op: 'remember', text: 'x' },
    { op: 'add_deadline', date: '2026-12-01', what: 'x', source: 'y' },
    { op: 'remove_deadline', date: '2026-12-01', what: 'x' },
    { op: 'append_entry', section: 7, text: 'x' },
  ]) {
    assert.match(await run(tool, { scope: 'project', ...params }), /^Error:/, params.op);
  }
  assert.equal(fs.readFileSync(path.join(projectDir, 'MEMORY.md'), 'utf8'), before);
  assert.deepEqual(fs.readdirSync(projectDir).filter((f) => f.endsWith('.lock')), []);
});

test('project: no projectDir, or no MEMORY.md there, is a clear error', async () => {
  assert.match(await run(toolFor(), { scope: 'project', op: 'append_entry', section: 3, text: 'x' }), /^Error:.*needs a project folder/);
  fs.rmSync(path.join(projectDir, 'MEMORY.md'));
  assert.match(await run(toolFor({ projectDir }), { scope: 'project', op: 'append_entry', section: 3, text: 'x' }), /^Error:.*does not exist/);
});

test('an unknown scope or op, and a missing op, are errors', async () => {
  const tool = toolFor({ agentName: 'boss' });
  assert.match(await run(tool, { scope: 'world', op: 'remember', text: 'x' }), /^Error:.*scope/);
  assert.match(await run(tool, { scope: 'self', op: 'nope' }), /^Error:.*op must be one of/);
  assert.match(await run(tool, { scope: 'self' }), /^Error:.*op must be one of/);
  assert.match(await run(tool, { scope: 'self', op: 'append_entry', section: 3 }), /^Error:.*needs "text"/);
});

test('library scope is unchanged, and is the default for a call with no scope', async () => {
  const tool = toolFor({ agentName: 'boss' });
  assert.match(await run(tool, { file_path: 'knowledge/a.md', content: 'hello' }), /Memory written: knowledge\/a\.md \(append\)/);
  assert.match(await run(tool, { scope: 'library', file_path: 'daily/d.md', content: 'x', mode: 'overwrite' }), /Memory written: daily\/d\.md \(overwrite\)/);
  assert.equal(fs.readFileSync(path.join(root, 'MEMORY', 'knowledge', 'a.md'), 'utf8'), '\nhello');
  assert.match(await run(tool, { file_path: 'AGENTS/boss/MEMORY.md', content: 'x' }), /^Error: File must be in knowledge/);
  assert.match(await run(tool, { file_path: '../x.md', content: 'x' }), /^Error:/);
  assert.match(await run(tool, { content: 'x' }), /^Error:.*file_path/);
  assert.match(tool.description, /library.*default.*existing/is);
});

// ---- record_rating: the owner's weekly 1-5 rating and used/total (plan step 23) ----

const ratingsPath = () => path.join(root, 'AGENTS', 'boss', 'runs', 'ratings.md');
const rate = (tool, over = {}) => run(tool, { scope: 'self', op: 'record_rating', week: '2026-W47', rating: 4, used: 2, total: 3, note: 'good picks', ...over });

test('record_rating: creates runs/ratings.md with a header, then appends one line per call', async () => {
  const tool = toolFor({ agentName: 'boss' });
  const memBefore = bossMemory();
  const reply = await rate(tool);
  assert.match(reply, /Memory written: AGENTS\/boss\/MEMORY\.md \(record_rating\)/);
  assert.match(reply, /runs\/ratings\.md/);
  let lines = fs.readFileSync(ratingsPath(), 'utf8').split('\n').filter(Boolean);
  assert.equal(lines.length, 2, 'one header line and one rating line');
  assert.match(lines[0], /^# /);
  assert.equal(lines[1], '- 2026-W47 | rating 4 | used 2/3 | good picks');
  await rate(tool, { week: '2026-W48', rating: 1, used: 0, total: 0, note: undefined });
  lines = fs.readFileSync(ratingsPath(), 'utf8').split('\n').filter(Boolean);
  assert.equal(lines.length, 3);
  assert.equal(lines[2], '- 2026-W48 | rating 1 | used 0/0 | -');
  assert.equal(bossMemory(), memBefore, 'MEMORY.md itself is not touched');
  assert.deepEqual(fs.readdirSync(path.join(root, 'AGENTS', 'boss')).filter((f) => f.endsWith('.lock')), [], 'lock released');
});

test('record_rating: every invalid field is refused and nothing is written', async () => {
  const tool = toolFor({ agentName: 'boss' });
  const bad = [
    [{ week: '2026-47' }, /week/],
    [{ week: '2026-W54' }, /week/],
    [{ week: '2026-W00' }, /week/],
    [{ week: undefined }, /needs "week"/],
    [{ rating: 0 }, /rating/],
    [{ rating: 6 }, /rating/],
    [{ rating: 3.5 }, /rating/],
    [{ rating: 'high' }, /rating/],
    [{ rating: undefined }, /needs "rating"/],
    [{ used: -1 }, /used/],
    [{ used: 1.5 }, /used/],
    [{ used: undefined }, /needs "used"/],
    [{ total: -1 }, /total/],
    [{ total: undefined }, /needs "total"/],
    [{ used: 4, total: 3 }, /used.*total|total.*used/],
    [{ note: 'two\nlines' }, /note/],
  ];
  for (const [over, re] of bad) {
    const reply = await rate(tool, over);
    assert.match(reply, /^Error:/, JSON.stringify(over));
    assert.match(reply, re, JSON.stringify(over));
  }
  assert.ok(!fs.existsSync(ratingsPath()), 'nothing written');
});

test('record_rating: scope project refuses it (an agent-only op)', async () => {
  const tool = toolFor({ agentName: 'boss', projectDir });
  assert.match(await run(tool, { scope: 'project', op: 'record_rating', week: '2026-W47', rating: 4, used: 1, total: 1 }), /^Error:.*scope self/);
});

test('record_rating: concurrent calls all append, none lost', async () => {
  const tool = toolFor({ agentName: 'boss' });
  const other = toolFor({ agentName: 'boss' });
  await Promise.all(Array.from({ length: 8 }, (_, i) => rate(i % 2 ? tool : other, { week: `2026-W${String(10 + i)}`, note: `n${i}` })));
  const lines = fs.readFileSync(ratingsPath(), 'utf8').split('\n').filter((l) => l.startsWith('- '));
  assert.equal(lines.length, 8);
  for (let i = 0; i < 8; i++) assert.ok(lines.some((l) => l.startsWith(`- 2026-W${10 + i} `)), `rating ${i} lost`);
});

// ---------------------------------------------------------------------------
// propose_skill: an agent drafts AGENTS/<slug>/skills/<name>/SKILL.md as a proposal
// ---------------------------------------------------------------------------

const skillPath = (slug, name) => path.join(root, 'AGENTS', slug, 'skills', name, 'SKILL.md');
const propose = (tool, over = {}) => run(tool, { scope: 'self', op: 'propose_skill', name: 'weekly-digest', description: 'Build the weekly digest.', body: '1. Read the inbox.\n2. Write the digest.', ...over });
/** direct call with an injected clock and shared-skill roots */
const proposeAt = (now, skillRoots, over = {}) => writeScopedMemory({
  scope: 'self', op: 'propose_skill', agentsDir: path.join(root, 'AGENTS'), agentName: 'boss', projectDir: null, now, skillRoots,
  params: { name: 'weekly-digest', description: 'Build the weekly digest.', body: 'Step one.', ...over },
});

test('propose_skill: writes the SKILL.md with status proposed, and the reply says to ask the owner in this chat now', async () => {
  const reply = await propose(toolFor({ agentName: 'boss' }));
  assert.match(reply, /^Skill proposed: AGENTS\/boss\/skills\/weekly-digest\/SKILL\.md/);
  assert.match(reply, /Ask the owner in this chat now/);
  const text = fs.readFileSync(skillPath('boss', 'weekly-digest'), 'utf8');
  assert.match(text, /^---\nname: weekly-digest\ndescription: Build the weekly digest\.\nstatus: proposed\nproposed: \d{4}-\d{2}-\d{2}\n---\n/);
  assert.match(text, /1\. Read the inbox\./);
  assert.ok(!/approved:/.test(text), 'a proposal carries no approved date');
  assert.ok(!fs.existsSync(skillPath('other', 'weekly-digest')), 'only the calling agent');
});

test('propose_skill: scope project refuses it (an agent-only op)', async () => {
  assert.match(await run(toolFor({ agentName: 'boss', projectDir }), { scope: 'project', op: 'propose_skill', name: 'x', description: 'd', body: 'b' }), /^Error:.*scope self/);
});

test('propose_skill: a bad name, an empty field or a two-line description is refused and writes nothing', async () => {
  const tool = toolFor({ agentName: 'boss' });
  const bad = [
    [{ name: '../escape' }, /not a skill name/],
    [{ name: 'a/b' }, /not a skill name/],
    [{ name: '..' }, /not a skill name/],
    [{ name: '...' }, /not a skill name/],
    [{ name: undefined }, /needs "name"/],
    [{ description: undefined }, /needs "description"/],
    [{ body: undefined }, /needs "body"/],
    [{ description: 'two\nlines' }, /description must be one line/],
  ];
  for (const [over, re] of bad) {
    const reply = await propose(tool, over);
    assert.match(reply, /^Error:/, JSON.stringify(over));
    assert.match(reply, re, JSON.stringify(over));
  }
  assert.ok(!fs.existsSync(path.join(root, 'AGENTS', 'boss', 'skills')), 'nothing written');
  assert.ok(!fs.existsSync(path.join(root, 'AGENTS', 'escape')));
});

test('propose_skill: a name a shared skill already has is refused, naming the clash (roots injected)', async () => {
  const shared = path.join(root, 'shared-skills');
  fs.mkdirSync(path.join(shared, 'weekly-digest'), { recursive: true });
  fs.writeFileSync(path.join(shared, 'weekly-digest', 'SKILL.md'), '# shared\n');
  await assert.rejects(proposeAt(new Date(2026, 10, 18), [{ dir: shared }]), /"weekly-digest" is already the name of a shared skill/);
  assert.ok(!fs.existsSync(skillPath('boss', 'weekly-digest')));
  await proposeAt(new Date(2026, 10, 18), [{ dir: shared }], { name: 'other-name' });
  assert.ok(fs.existsSync(skillPath('boss', 'other-name')), 'a free name goes through');
});

test('propose_skill: the default shared roots are the app\'s own .pi/skills (smart-crawler is one)', async () => {
  const reply = await propose(toolFor({ agentName: 'boss' }), { name: 'smart-crawler' });
  assert.match(reply, /^Error:.*shared skill/);
});

test('propose_skill: an approved skill is never overwritten; a proposed one is, and its date is bumped', async () => {
  await proposeAt(new Date(2026, 10, 1), [], { body: 'v1' });
  assert.match(fs.readFileSync(skillPath('boss', 'weekly-digest'), 'utf8'), /proposed: 2026-11-01\n---\n\nv1/);
  await proposeAt(new Date(2026, 10, 18), [], { body: 'v2', description: 'Second try.' });
  const again = fs.readFileSync(skillPath('boss', 'weekly-digest'), 'utf8');
  assert.match(again, /description: Second try\.\nstatus: proposed\nproposed: 2026-11-18\n---\n\nv2/);

  fs.writeFileSync(skillPath('boss', 'weekly-digest'), again.replace('status: proposed', 'status: approved').replace('---\n\nv2', 'approved: 2026-11-19\n---\n\nv2'));
  const approved = fs.readFileSync(skillPath('boss', 'weekly-digest'), 'utf8');
  await assert.rejects(proposeAt(new Date(2026, 10, 20), [], { body: 'v3' }), /already approved by the owner/);
  assert.equal(fs.readFileSync(skillPath('boss', 'weekly-digest'), 'utf8'), approved, 'the approved file is untouched');
});

test('propose_skill: leaves MEMORY.md alone, and concurrent proposals all land', async () => {
  const before = bossMemory();
  const tool = toolFor({ agentName: 'boss' });
  const other = toolFor({ agentName: 'boss' });
  await Promise.all(Array.from({ length: 6 }, (_, i) => propose(i % 2 ? tool : other, { name: `skill-${i}` })));
  for (let i = 0; i < 6; i++) assert.ok(fs.existsSync(skillPath('boss', `skill-${i}`)), `skill-${i} lost`);
  assert.equal(bossMemory(), before);
  assert.ok(!fs.readdirSync(path.join(root, 'AGENTS', 'boss', 'skills', 'skill-0')).some((f) => f.includes('tmp')), 'no temp file left');
});

test('propose_skill: the tool offers no way to approve (no op, no status parameter)', () => {
  const tool = toolFor({ agentName: 'boss' });
  assert.ok(!/approve/i.test(Object.keys(tool.parameters.properties).join(' ')));
  assert.ok(!MEMORY_OPS.some((o) => /approve/.test(o)));
});

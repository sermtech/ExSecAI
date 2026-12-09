// scripts/migrate-agent-packs.js: the one-time cutover from flat AGENTS/<name>.md roles to
// pack folders (plan step 6d). Throwaway data roots only.
import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import os from 'os';
import net from 'net';
import path from 'path';
import { spawnSync, spawn } from 'child_process';
import { fileURLToPath } from 'url';
import { writePack } from './helpers/agent-pack-fixture.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(ROOT, 'scripts', 'migrate-agent-packs.js');
const made = [];
after(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });

/** A data root on a free port number nobody listens on. */
function root({ tasks = {}, prompts = {}, flat = ['admin-assistant.md', 'README.md', 'general-manager.md.bak-2026-11-03'] } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'migrate-packs-'));
  made.push(dir);
  const agents = path.join(dir, 'AGENTS');
  for (const slug of ['secretary', 'researcher', 'designer', 'general-manager', 'SELF', 'live-assistant']) writePack(agents, slug);
  for (const f of flat) fs.writeFileSync(path.join(agents, f), '# Agent: Old\n');
  fs.mkdirSync(path.join(dir, 'TASKS', 'PROMPTS'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'CONFIG'), { recursive: true });
  for (const [f, text] of Object.entries(tasks)) fs.writeFileSync(path.join(dir, 'TASKS', f), text);
  for (const [f, text] of Object.entries(prompts)) fs.writeFileSync(path.join(dir, 'TASKS', 'PROMPTS', f), text);
  return dir;
}

const task = (agent) => `Status: Pending\nPriority: Medium\nAgent: ${agent}\n\n# Task: t\nBody.\n`;
const run = (args) => spawnSync(process.execPath, [CLI, ...args, '--port=1'], { encoding: 'utf8' });
const read = (dir, rel) => fs.readFileSync(path.join(dir, rel), 'utf8');

test('dry run (the default) prints every change and changes nothing', () => {
  const dir = root({ tasks: { 'a.md': task('admin-assistant'), 'b.md': task('research-analyst') } });
  const r = run([`--data-root=${dir}`]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^TASK\s+TASKS[\\/]a\.md\s+Agent: admin-assistant -> secretary$/m);
  assert.match(r.stdout, /^TASK\s+TASKS[\\/]b\.md\s+Agent: research-analyst -> researcher$/m);
  assert.match(r.stdout, /^ARCHIVE\s+AGENTS[\\/]admin-assistant\.md -> AGENTS[\\/]_archive[\\/]admin-assistant\.md$/m);
  assert.match(r.stdout, /^ARCHIVE\s+AGENTS[\\/]general-manager\.md\.bak-2026-11-03/m);
  assert.match(r.stdout, /DRY RUN/);
  assert.equal(read(dir, 'TASKS/a.md'), task('admin-assistant'));
  assert.ok(fs.existsSync(path.join(dir, 'AGENTS', 'admin-assistant.md')));
});

test('--execute rewrites only the header Agent line, keeps CRLF, archives flat files, and every pack checks clean', () => {
  const crlf = task('email-specialist').replace(/\n/g, '\r\n');
  const dir = root({ tasks: { 'a.md': task('Admin Assistant'), 'c.md': crlf, 'k.md': task('secretary'), 's.md': task('SELF') } });
  const r = run([`--data-root=${dir}`, '--execute']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(read(dir, 'TASKS/a.md'), task('secretary'));
  assert.equal(read(dir, 'TASKS/c.md'), task('secretary').replace(/\n/g, '\r\n'));
  assert.equal(read(dir, 'TASKS/k.md'), task('secretary'), 'already a pack: untouched');
  assert.equal(read(dir, 'TASKS/s.md'), task('SELF'));
  assert.ok(!fs.existsSync(path.join(dir, 'AGENTS', 'admin-assistant.md')));
  assert.ok(fs.existsSync(path.join(dir, 'AGENTS', '_archive', 'admin-assistant.md')));
  assert.ok(fs.existsSync(path.join(dir, 'AGENTS', '_archive', 'README.md')));
  assert.match(r.stdout, /^CHECK\s+6 packs, 0 with errors$/m);
});

test('fields AFTER a "# Task:" title are read like parseTaskField reads them: SELF stays, an old role is rewritten', () => {
  const titled = (agent) => `# Task: Heartbeat\n\nStatus: Pending\nAgent: ${agent}\nSchedule: every 30 minutes\n\nBody.\n`;
  const dir = root({ tasks: { 'h.md': titled('SELF'), 'o.md': titled('admin-assistant') } });
  const r = run([`--data-root=${dir}`, '--execute']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(read(dir, 'TASKS/h.md'), titled('SELF'), 'a pack name is never touched, wherever its line sits');
  assert.equal(read(dir, 'TASKS/o.md'), titled('secretary'));
  assert.doesNotMatch(r.stdout, /INSERT/);
});

test('a prompt with no header Agent but an Agent: line in its body gets a header line (the body is left alone)', () => {
  const body = 'Status: Pending\nType: prompt\n\n# Prompt-Create\n\nWrite:\nAgent: [appropriate-agent-role]\n';
  const dir = root({ prompts: { 'p.md': body } });
  const r = run([`--data-root=${dir}`, '--execute']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(read(dir, 'TASKS/PROMPTS/p.md'), body.replace('Type: prompt\n', 'Type: prompt\nAgent: secretary\n'));
  assert.match(r.stdout, /^INSERT\s+TASKS[\\/]PROMPTS[\\/]p\.md\s+Agent: secretary/m);
});

test('an unmapped name refuses --execute and changes nothing', () => {
  const dir = root({ tasks: { 'a.md': task('admin-assistant'), 'u.md': task('technical-writer') } });
  const r = run([`--data-root=${dir}`, '--execute']);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /^UNMAPPED\s+TASKS[\\/]u\.md\s+Agent: technical-writer/m);
  assert.equal(read(dir, 'TASKS/a.md'), task('admin-assistant'));
  assert.ok(fs.existsSync(path.join(dir, 'AGENTS', 'admin-assistant.md')));
});

test('a mapping target that is not a pack refuses before anything moves', () => {
  const dir = root({ tasks: { 'a.md': task('admin-assistant') } });
  fs.rmSync(path.join(dir, 'AGENTS', 'secretary'), { recursive: true });
  const r = run([`--data-root=${dir}`, '--execute']);
  assert.equal(r.status, 1);
  assert.match(r.stdout + r.stderr, /secretary.*not a pack/);
  assert.equal(read(dir, 'TASKS/a.md'), task('admin-assistant'));
});

test('--execute refuses while the dashboard port answers', async () => {
  const dir = root({ tasks: { 'a.md': task('admin-assistant') } });
  const server = net.createServer().listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const port = server.address().port;
  const child = spawn(process.execPath, [CLI, `--data-root=${dir}`, '--execute', `--port=${port}`], { encoding: 'utf8' });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  const code = await new Promise((r) => child.on('close', r));
  server.close();
  assert.equal(code, 1);
  assert.match(out, /dashboard is running/);
  assert.equal(read(dir, 'TASKS/a.md'), task('admin-assistant'));
});

test('usage mistakes go to stderr with exit 2', () => {
  const r = spawnSync(process.execPath, [CLI, '--bogus'], { encoding: 'utf8' });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /^usage:/m);
});

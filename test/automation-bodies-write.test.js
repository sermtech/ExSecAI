/**
 * `PUT /api/automations/:name/bodies` -- saving a node's code from the canvas.
 *
 * WHAT IS AT STAKE: a saved `bodies.ts` is what the next live run imports. A save
 * that let a type error or a missing body through would fail at 04:00 in the
 * middle of the owner's mail, so the save is the gate: the candidate is
 * typechecked and LOADED in a child process against a throwaway copy, and only
 * then written. Every refusal must leave the file byte-for-byte as it was.
 *
 * These spawn the real check (`scripts/check-automation-bodies.js`), about two
 * seconds each, against templates copied into a temp root. NEVER the live root.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import express from 'express';

import automationsRouter from '../scripts/dashboard/server/routes/orchestration/automations.js';
import { AutomationService } from '../scripts/dashboard/server/lib/automation-service.js';
import { createAutomation } from '../scripts/new-automation.js';
import { resolveAutomationForms, resolveAutomationModule, resolveAutomationsDir } from '../scripts/core/automation-paths.js';
import { outlineBodies } from '../scripts/dashboard/server/lib/automation-bodies.js';

const CODE_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

const servers = [];
after(() => { for (const s of servers) s.close(); });

function tempRoot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bodies-write-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(resolveAutomationsDir(root), { recursive: true });
  return root;
}

/** A temp root holding a copy of the shipped priority-inbox template. */
function withInbox(t) {
  const root = tempRoot(t);
  createAutomation({ dataRoot: root, codeRoot: CODE_ROOT, template: 'priority-inbox' });
  const file = resolveAutomationForms(root, 'priority-inbox').bodiesFile;
  return { root, file, svc: new AutomationService(root, CODE_ROOT), original: fs.readFileSync(file, 'utf8') };
}

const mtime = (file) => fs.statSync(file).mtimeMs;

test('a valid edit is checked, then written, and the answer carries the new mtime', async (t) => {
  const { file, svc, original } = withInbox(t);
  const edited = original.replace('    compose: async', '    // a harmless edit\n    compose: async');
  assert.notEqual(edited, original, 'the edit landed in the fixture');

  const saved = await svc.writeBodies('priority-inbox', { content: edited, expectedMtimeMs: mtime(file) });
  assert.equal(fs.readFileSync(file, 'utf8'), edited);
  assert.equal(saved.content, edited);
  assert.equal(saved.mtimeMs, mtime(file));
  assert.ok(saved.outline.bodies.some((b) => b.id === 'compose'), 'and the outline is re-read from what was written');
});

test('a TYPE ERROR is refused with its line, and the file is untouched', async (t) => {
  const { file, svc, original } = withInbox(t);
  const lines = original.split('\n');
  const at = lines.findIndex((l) => l.includes("requireNumber(c.config, 'maxMessages', 'read')"));
  assert.ok(at >= 0, 'the fixture line exists');
  lines[at] = lines[at].replace('const cap =', 'const cap: string =');

  await assert.rejects(
    svc.writeBodies('priority-inbox', { content: lines.join('\n'), expectedMtimeMs: mtime(file) }),
    (err) => err.status === 422
      && err.problems.some((p) => p.kind === 'type' && p.line === at + 1 && /not assignable/.test(p.message)),
  );
  assert.equal(fs.readFileSync(file, 'utf8'), original);
});

test('a SYNTAX error is refused, and the file is untouched', async (t) => {
  const { file, svc, original } = withInbox(t);
  await assert.rejects(
    svc.writeBodies('priority-inbox', { content: `${original}\nexport const broken = {;\n`, expectedMtimeMs: mtime(file) }),
    (err) => err.status === 422 && err.problems.length > 0,
  );
  assert.equal(fs.readFileSync(file, 'utf8'), original);
});

test('removing a body a step needs is refused BY THE LOADER, naming the node', async (t) => {
  // Typechecks fine -- the bodies map is just smaller -- which is exactly why the
  // load check exists: only the loader knows `deliver` is a step with no body.
  const { file, svc, original } = withInbox(t);
  // Cut by the PARSED span, not a regex over the text: the template's line
  // endings depend on the checkout, and a regex that silently misses would make
  // this test pass for the wrong reason.
  const span = outlineBodies(original, file).bodies.find((b) => b.id === 'deliver');
  assert.ok(span, 'the fixture has a deliver body');
  const lines = original.split(/\r?\n/);
  const without = [...lines.slice(0, span.startLine - 1), ...lines.slice(span.endLine)].join('\n');
  assert.ok(!/deliver: async/.test(without), 'the fixture edit removed the deliver body');

  await assert.rejects(
    svc.writeBodies('priority-inbox', { content: without, expectedMtimeMs: mtime(file) }),
    (err) => err.status === 422 && err.problems.some((p) => p.kind === 'load' && /deliver/.test(p.message)),
  );
  assert.equal(fs.readFileSync(file, 'utf8'), original);
});

test('a STALE mtime is 409 carrying the current file, and nothing is written', async (t) => {
  const { file, svc, original } = withInbox(t);
  await assert.rejects(
    svc.writeBodies('priority-inbox', { content: `// mine\n${original}`, expectedMtimeMs: mtime(file) - 1000 }),
    (err) => err.status === 409 && err.current?.content === original,
  );
  assert.equal(fs.readFileSync(file, 'utf8'), original);
});

test('a MODULE automation is 409 -- its bodies are its wiring', async (t) => {
  const root = tempRoot(t);
  createAutomation({ dataRoot: root, codeRoot: CODE_ROOT, template: 'daily-brief' });
  assert.ok(fs.existsSync(resolveAutomationModule(root, 'daily-brief')));
  await assert.rejects(
    new AutomationService(root, CODE_ROOT).writeBodies('daily-brief', { content: 'x', expectedMtimeMs: 0 }),
    (err) => err.status === 409,
  );
});

test('a malformed request is 400', async (t) => {
  const { svc } = withInbox(t);
  await assert.rejects(svc.writeBodies('priority-inbox', { content: 42, expectedMtimeMs: 1 }), (err) => err.status === 400);
  await assert.rejects(svc.writeBodies('priority-inbox', { content: 'x' }), (err) => err.status === 400);
});

test('the check writes NOTHING into the data root, pass or fail', async (t) => {
  const { root, file, svc, original } = withInbox(t);
  const listing = () => fs.readdirSync(resolveAutomationsDir(root)).sort().join(',')
    + '|' + fs.readdirSync(path.dirname(file)).sort().join(',');
  const before = listing();
  await assert.rejects(svc.writeBodies('priority-inbox', { content: `${original}\n{;`, expectedMtimeMs: mtime(file) }));
  assert.equal(listing(), before);
});

test('PUT /:name/bodies answers 422 with the problems in the body', async (t) => {
  const { root, file, original } = withInbox(t);
  const app = express();
  app.use(express.json({ limit: '5mb' }));
  app.use('/api/automations', automationsRouter(root, CODE_ROOT));
  const server = app.listen(0);
  servers.push(server);
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/automations/priority-inbox/bodies`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ content: `${original}\n{;`, expectedMtimeMs: mtime(file) }),
  });
  assert.equal(res.status, 422);
  const body = await res.json();
  assert.ok(Array.isArray(body.problems) && body.problems.length > 0);
  assert.equal(typeof body.error, 'string');
});

test('every shipped split template passes the check UNMODIFIED -- the gate does not refuse good code', async (t) => {
  // A gate that refused the owner's own working files would be switched off by
  // the first person it annoyed. Every split template, saved as-is, must pass.
  // A TYPED-ONLY template (`inbox-triage`) ships no bodies.ts, so there is no
  // code for this gate to refuse; its load is covered by automation-templates.
  const templatesDir = path.join(CODE_ROOT, 'scripts', 'automation', 'src', 'automations');
  const templates = fs.readdirSync(templatesDir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && fs.existsSync(path.join(templatesDir, e.name, 'bodies.ts')))
    .map((e) => e.name);
  assert.ok(templates.length >= 3, `found ${templates.join(', ')}`);
  for (const template of templates) {
    const root = tempRoot(t);
    createAutomation({ dataRoot: root, codeRoot: CODE_ROOT, template });
    const file = resolveAutomationForms(root, template).bodiesFile;
    const saved = await new AutomationService(root, CODE_ROOT)
      .writeBodies(template, { content: fs.readFileSync(file, 'utf8'), expectedMtimeMs: mtime(file) });
    assert.equal(saved.name, template);
  }
});

test('a file changed DURING the check is not overwritten -- 409, and the other edit survives', async (t) => {
  // The mtime was compared before the ~2s child check and never again, so an
  // edit landing inside that window was silently replaced.
  const { file, svc, original } = withInbox(t);
  const saving = svc.writeBodies('priority-inbox', { content: `// mine\n${original}`, expectedMtimeMs: mtime(file) });
  await new Promise((r) => setTimeout(r, 300));
  fs.writeFileSync(file, `// theirs\n${original}`, 'utf8');
  await assert.rejects(saving, (err) => err.status === 409);
  assert.match(fs.readFileSync(file, 'utf8'), /^\/\/ theirs/);
});

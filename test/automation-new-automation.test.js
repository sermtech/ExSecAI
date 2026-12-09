/**
 * `scripts/new-automation.js` copying a SPLIT template WITH its support files
 * (`rules/`, `templates/`, `data/`, anything that is not code beside graph.json).
 *
 * The copier used to write graph.json and bodies.ts and nothing else, so a
 * template that read `{{ file "rules/important.md" }}` copied into a data root
 * that could not run. The server's future "create from template" reuses these
 * functions, so they are asserted as functions, not through the CLI.
 *
 * Throwaway templates and data roots only, never the live one.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  TEMPLATES_DIR,
  createAutomation,
  copyTemplateSupportFiles,
  listTemplateSupportFiles,
  verifyTemplateCopy,
} from '../scripts/new-automation.js';
import { resolveAutomationSplitDir } from '../scripts/core/automation-paths.js';

const CODE_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

const GRAPH = (id) => `{
  "$schema": "../../../schema/automation-graph.schema.json",
  "id": "${id}",
  "label": "Demo",
  "uses": [],
  "nodes": [{ "id": "wake", "kind": "trigger" }],
  "edges": []
}
`;
const BODIES = "import { defineAutomation } from '../../graph/authoring.ts';\nexport default () => ({});\n";

function tmp(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** A template directory with the given files (relative posix path -> text or Buffer). */
function makeTemplates(t, files, { bodies = true } = {}) {
  const dir = tmp(t, 'copier-tpl-');
  const root = path.join(dir, 'demo');
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, 'graph.json'), GRAPH('demo'));
  if (bodies) fs.writeFileSync(path.join(root, 'bodies.ts'), BODIES);
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), content);
  }
  return dir;
}

const SUPPORT = {
  'rules/important.md': 'Important means a direct question.\n',
  'templates/reply.txt': 'Hello {{ name }}\n',
  'data/list.json': '{"a":[1,2,3]}',
  'data/deep/er/still.md': 'deep\n',
  'data/binary.bin': Buffer.from([0, 255, 1, 254, 13, 10, 0]),
};

const copy = (t, templatesDir, extra = {}) => {
  const dataRoot = tmp(t, 'copier-data-');
  const created = createAutomation({ dataRoot, codeRoot: CODE_ROOT, template: 'demo', name: 'mine', templatesDir, ...extra });
  return { dataRoot, created, dir: resolveAutomationSplitDir(dataRoot, 'mine') };
};

test('a split template copies rules/, templates/ and data/ byte for byte, nested folders included', (t) => {
  const templatesDir = makeTemplates(t, SUPPORT);
  const { dir, created } = copy(t, templatesDir);
  for (const [rel, content] of Object.entries(SUPPORT)) {
    assert.ok(Buffer.from(content).equals(fs.readFileSync(path.join(dir, rel))), `${rel} must be identical`);
  }
  assert.deepEqual([...created.files].sort(), Object.keys(SUPPORT).sort());
});

test('the existing rewrites still hold: id, $schema and the bodies import are rewritten in the copy', (t) => {
  const { dir } = copy(t, makeTemplates(t, SUPPORT));
  const graph = JSON.parse(fs.readFileSync(path.join(dir, 'graph.json'), 'utf8'));
  assert.equal(graph.id, 'mine');
  assert.equal(graph.$schema, '../automation-graph.schema.json');
  assert.match(fs.readFileSync(path.join(dir, 'bodies.ts'), 'utf8'), /from '\.\.\/engine\.ts'/);
});

test('a template with nothing but graph.json (no bodies, no support files) still copies', (t) => {
  const { dir, created } = copy(t, makeTemplates(t, {}, { bodies: false }));
  assert.deepEqual(fs.readdirSync(dir).sort(), ['graph.json']);
  assert.deepEqual(created.files, []);
});

test('layout.json and other non-code files beside graph.json copy too', (t) => {
  const { dir } = copy(t, makeTemplates(t, { 'layout.json': '{"x":1}', 'NOTES.md': 'n' }));
  assert.equal(fs.readFileSync(path.join(dir, 'layout.json'), 'utf8'), '{"x":1}');
  assert.equal(fs.readFileSync(path.join(dir, 'NOTES.md'), 'utf8'), 'n');
});

test('an existing automation of that name is never overwritten: the copy refuses and its files stay as they were', (t) => {
  const templatesDir = makeTemplates(t, SUPPORT);
  const { dataRoot, dir } = copy(t, templatesDir);
  fs.writeFileSync(path.join(dir, 'rules', 'important.md'), 'MY EDITS');
  assert.throws(() => createAutomation({ dataRoot, codeRoot: CODE_ROOT, template: 'demo', name: 'mine', templatesDir }), /already exists/);
  assert.equal(fs.readFileSync(path.join(dir, 'rules', 'important.md'), 'utf8'), 'MY EDITS');
});

test('copyTemplateSupportFiles itself never overwrites a file that is already there', (t) => {
  const templatesDir = makeTemplates(t, SUPPORT);
  const from = path.join(templatesDir, 'demo');
  const to = tmp(t, 'copier-to-');
  fs.mkdirSync(path.join(to, 'rules'), { recursive: true });
  fs.writeFileSync(path.join(to, 'rules', 'important.md'), 'KEEP ME');
  assert.throws(() => copyTemplateSupportFiles(from, to, listTemplateSupportFiles(from)), /EEXIST|already exists/);
  assert.equal(fs.readFileSync(path.join(to, 'rules', 'important.md'), 'utf8'), 'KEEP ME');
});

test('verifyTemplateCopy names a file that is missing and one that differs', (t) => {
  const templatesDir = makeTemplates(t, SUPPORT);
  const from = path.join(templatesDir, 'demo');
  const to = tmp(t, 'copier-to-');
  const files = listTemplateSupportFiles(from);
  copyTemplateSupportFiles(from, to, files);
  assert.doesNotThrow(() => verifyTemplateCopy(from, to, files));

  fs.writeFileSync(path.join(to, 'data', 'list.json'), '{"a":[1,2]}');
  assert.throws(() => verifyTemplateCopy(from, to, files), /data\/list\.json.*differs/);
  fs.writeFileSync(path.join(to, 'data', 'list.json'), SUPPORT['data/list.json']);
  fs.rmSync(path.join(to, 'rules', 'important.md'));
  assert.throws(() => verifyTemplateCopy(from, to, files), /rules\/important\.md.*missing|missing.*rules\/important\.md/);
});

test('a support file that is CODE is refused before anything is written, naming it', (t) => {
  for (const rel of ['helpers.ts', 'lib/util.js', 'x/y.mjs']) {
    const templatesDir = makeTemplates(t, { ...SUPPORT, [rel]: 'export {};' });
    const dataRoot = tmp(t, 'copier-data-');
    assert.throws(
      () => createAutomation({ dataRoot, codeRoot: CODE_ROOT, template: 'demo', name: 'mine', templatesDir }),
      new RegExp(`${rel.replace('.', '\\.')}[\\s\\S]*code`),
    );
    assert.equal(fs.existsSync(resolveAutomationSplitDir(dataRoot, 'mine')), false, `${rel}: no directory left behind`);
  }
});

test('a failure while copying support files leaves no half-made automation behind', (t) => {
  const templatesDir = makeTemplates(t, SUPPORT);
  // A directory where a file must go makes the copy fail midway.
  const dataRoot = tmp(t, 'copier-data-');
  const target = resolveAutomationSplitDir(dataRoot, 'mine');
  const original = fs.copyFileSync;
  let calls = 0;
  fs.copyFileSync = (...args) => {
    calls += 1;
    if (calls === 2) throw new Error('disk full (simulated)');
    return original(...args);
  };
  try {
    assert.throws(() => createAutomation({ dataRoot, codeRoot: CODE_ROOT, template: 'demo', name: 'mine', templatesDir }), /disk full/);
  } finally {
    fs.copyFileSync = original;
  }
  assert.equal(fs.existsSync(target), false);
});

test('the shipped inbox-triage copies with its rules and can read them', (t) => {
  const dataRoot = tmp(t, 'copier-data-');
  const created = createAutomation({ dataRoot, codeRoot: CODE_ROOT, template: 'inbox-triage' });
  const dir = resolveAutomationSplitDir(dataRoot, 'inbox-triage');
  assert.ok(created.files.includes('rules/important.md'));
  assert.equal(
    fs.readFileSync(path.join(dir, 'rules', 'important.md'), 'utf8'),
    fs.readFileSync(path.join(TEMPLATES_DIR, 'inbox-triage', 'rules', 'important.md'), 'utf8'),
  );
});

import { test } from 'node:test';
import assert from 'node:assert';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { planMigration, executeMigration } from '../scripts/migrate-data-root.js';

function makeCodeRoot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-mig-'));
  // data items
  fs.mkdirSync(path.join(dir, 'TASKS'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'TASKS', 't.md'), 'x');
  fs.mkdirSync(path.join(dir, 'MEMORY'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.env'), 'SECRET=1');
  // code items that must NEVER be migrated
  fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'node_modules'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'docs'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'TASKS-EXAMPLES'), { recursive: true });
  fs.mkdirSync(path.join(dir, '.pi'), { recursive: true });
  fs.mkdirSync(path.join(dir, '.claude'), { recursive: true });
  return dir;
}

test('plans moves for existing data items only', () => {
  const codeRoot = makeCodeRoot();
  const target = path.join(os.tmpdir(), 'exsecai-mig-target-' + path.basename(codeRoot));
  const moves = planMigration(codeRoot, target);
  const names = moves.map((m) => m.name);
  assert.ok(names.includes('TASKS'));
  assert.ok(names.includes('MEMORY'));
  assert.ok(names.includes('.env'));
  // AGENTS/CONFIG/etc not created in this fixture -> not listed
  assert.ok(!names.includes('COUNCILS'));
});

test('NEVER lists code dirs', () => {
  const codeRoot = makeCodeRoot();
  const moves = planMigration(codeRoot, path.join(os.tmpdir(), 'mt-' + path.basename(codeRoot)));
  const names = moves.map((m) => m.name);
  for (const forbidden of ['scripts', 'node_modules', 'docs', 'TASKS-EXAMPLES', '.pi', '.claude']) {
    assert.ok(!names.includes(forbidden), `must not migrate code dir: ${forbidden}`);
  }
});

test('refuses a non-empty target (fail fast)', () => {
  const codeRoot = makeCodeRoot();
  const target = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-mig-full-'));
  fs.writeFileSync(path.join(target, 'existing.txt'), 'no');
  assert.throws(() => planMigration(codeRoot, target), /not empty/i);
});

test('executeMigration COPIES (source survives)', () => {
  const codeRoot = makeCodeRoot();
  const target = path.join(os.tmpdir(), 'exsecai-mig-exec-' + path.basename(codeRoot));
  const moves = planMigration(codeRoot, target);
  executeMigration(moves);
  // copied to target
  assert.ok(fs.existsSync(path.join(target, 'TASKS', 't.md')));
  assert.strictEqual(fs.readFileSync(path.join(target, '.env'), 'utf8'), 'SECRET=1');
  // source still present (copy, not move)
  assert.ok(fs.existsSync(path.join(codeRoot, 'TASKS', 't.md')));
  assert.ok(fs.existsSync(path.join(codeRoot, '.env')));
});

import { test } from 'node:test';
import assert from 'node:assert';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { ensureWorkspace } from '../scripts/core/ensure-workspace.js';
import { DEFAULT_SETTINGS } from '../scripts/core/default-settings.js';

function freshDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-ws-'));
}

test('seeds every data dir on a virgin root', () => {
  const dir = freshDir();
  ensureWorkspace(dir);
  const expected = [
    'TASKS', 'TASKS/SELF', 'TASKS/GENERAL', 'TASKS/PROMPTS',
    'MEMORY', 'AGENTS', 'CONFIG',
    'CHAT-SESSIONS', 'LIVE-ASSIST-SESSIONS', 'RALPH', 'DOWNLOADS', 'COUNCILS', 'ROOMS',
    'UPLOADS',
  ];
  for (const d of expected) {
    assert.ok(fs.existsSync(path.join(dir, d)), `missing dir: ${d}`);
  }
});

test('seeds minimum viable config from defaults when absent', () => {
  const dir = freshDir();
  ensureWorkspace(dir);
  const adv = JSON.parse(fs.readFileSync(path.join(dir, 'CONFIG', 'advanced-settings.json'), 'utf8'));
  assert.strictEqual(adv.daily_cost_budget_usd, DEFAULT_SETTINGS.daily_cost_budget_usd);
  assert.strictEqual(adv.max_parallel_threads, DEFAULT_SETTINGS.max_parallel_threads);

  const channels = JSON.parse(fs.readFileSync(path.join(dir, 'CONFIG', 'channels-config.json'), 'utf8'));
  // fresh root must NOT enable any channel or carry secrets
  assert.strictEqual(channels.telegram?.enabled, false);
  assert.ok(!JSON.stringify(channels).includes('bot_token') || channels.telegram.bot_token === undefined);

  const projects = JSON.parse(fs.readFileSync(path.join(dir, 'CONFIG', 'projects-config.json'), 'utf8'));
  assert.ok(projects.GENERAL, 'projects skeleton should include GENERAL');
  assert.ok(projects.SELF, 'projects skeleton should include SELF');
});

test('never overwrites an existing config file', () => {
  const dir = freshDir();
  fs.mkdirSync(path.join(dir, 'CONFIG'), { recursive: true });
  const advPath = path.join(dir, 'CONFIG', 'advanced-settings.json');
  fs.writeFileSync(advPath, JSON.stringify({ __sentinel: 'keep-me' }));
  ensureWorkspace(dir);
  const after = JSON.parse(fs.readFileSync(advPath, 'utf8'));
  assert.deepStrictEqual(after, { __sentinel: 'keep-me' });
});

test('seeds workflow brief templates so the picker is not empty on a fresh root', () => {
  // The dashboard reads DATA_ROOT/WORKFLOWS/.templates; before this it was
  // empty on a data-root-separated install, so the picker showed nothing.
  const dir = freshDir();
  ensureWorkspace(dir);
  const tplDir = path.join(dir, 'WORKFLOWS', '.templates');
  assert.ok(fs.existsSync(tplDir), 'WORKFLOWS/.templates was not created');
  const seeded = fs.readdirSync(tplDir).filter(f => f.endsWith('.md'));
  assert.ok(seeded.length >= 10, `expected the shipped templates, got ${seeded.length}`);
  assert.ok(seeded.includes('small-model-doc-pipeline.md'), 'small-model template not seeded');
  // Content really copied, not an empty stub.
  const one = fs.readFileSync(path.join(tplDir, 'business-plan.md'), 'utf8');
  assert.match(one, /^#\s+Project:/m);
});

test('never overwrites a template the user edited', () => {
  const dir = freshDir();
  const tplDir = path.join(dir, 'WORKFLOWS', '.templates');
  fs.mkdirSync(tplDir, { recursive: true });
  const edited = path.join(tplDir, 'business-plan.md');
  fs.writeFileSync(edited, '# Project: MY EDIT');
  ensureWorkspace(dir);
  assert.strictEqual(fs.readFileSync(edited, 'utf8'), '# Project: MY EDIT');
});

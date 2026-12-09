import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { fileURLToPath } from 'url';
import { pruneInsights, parseInsights } from '../scripts/supervisor/self-evolution.js';
import { DEFAULT_SETTINGS } from '../scripts/core/default-settings.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SUPERVISOR_JS = path.join(__dirname, '..', 'scripts', 'supervisor.js');

function tmpdir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/** Write an insights.md with the given sections into a temp MEMORY dir. */
function seedInsights(sections) {
  const memoryDir = tmpdir('prune-mem-');
  fs.mkdirSync(path.join(memoryDir, 'evolution'), { recursive: true });
  const body = sections
    .map(s => `## ${s.type || 'Pattern'}: ${s.title}\n- ID: ${s.id}\n- Date: ${s.date}\n- Context: test\n- Score: ${s.score}\n- Uses: 0\n\nSome description.\n\n`)
    .join('');
  fs.writeFileSync(path.join(memoryDir, 'evolution', 'insights.md'), body, 'utf8');
  return memoryDir;
}

test('pruneInsights: drops over-age zero-score insights', () => {
  const now = new Date('2026-08-18T00:00:00Z');
  const memoryDir = seedInsights([
    { id: 'ins_old_low', title: 'Old And Worthless', date: '2025-01-01', score: 0 },
    { id: 'ins_old_high', title: 'Old But Valued', date: '2025-01-01', score: 3 },
    { id: 'ins_new_low', title: 'Fresh', date: '2026-08-10', score: 0 },
  ]);

  const res = pruneInsights(memoryDir, { maxInsights: 50, maxAgeDays: 90, now });
  assert.equal(res.removed, 1);
  assert.equal(res.remaining, 2);

  const ids = parseInsights(memoryDir).map(i => i.id);
  assert.deepEqual(ids.sort(), ['ins_new_low', 'ins_old_high']);
});

test('pruneInsights: enforces the max_insights cap, highest score first', () => {
  const now = new Date('2026-08-18T00:00:00Z');
  const sections = [];
  for (let i = 0; i < 10; i++) {
    sections.push({ id: `ins_${i}`, title: `Insight ${i}`, date: '2026-08-01', score: i });
  }
  const memoryDir = seedInsights(sections);

  const res = pruneInsights(memoryDir, { maxInsights: 3, maxAgeDays: 90, now });
  assert.equal(res.removed, 7);
  assert.equal(res.remaining, 3);

  const ids = parseInsights(memoryDir).map(i => i.id).sort();
  assert.deepEqual(ids, ['ins_7', 'ins_8', 'ins_9']);
});

test('prune is OFF by default in DEFAULT_SETTINGS', () => {
  assert.equal(DEFAULT_SETTINGS.self_evolution.prune_enabled, false);
});

test('gate predicate: only an explicit boolean true enables the prune', () => {
  const gate = (seSettings) => seSettings.prune_enabled === true;
  // Absence means off -- existing settings files have no such key.
  assert.equal(gate({}), false);
  assert.equal(gate({ enabled: true, max_insights: 50 }), false);
  // Truthy-but-not-true values stay off.
  assert.equal(gate({ prune_enabled: 'yes' }), false);
  assert.equal(gate({ prune_enabled: 1 }), false);
  assert.equal(gate({ prune_enabled: false }), false);
  // Only the explicit boolean turns it on.
  assert.equal(gate({ prune_enabled: true }), true);
});

test('supervisor.js gates pruneInsights on a strict === true check', () => {
  const src = fs.readFileSync(SUPERVISOR_JS, 'utf8');
  assert.ok(
    /import\s*\{[^}]*\bpruneInsights\b[^}]*\}\s*from\s*'\.\/supervisor\/self-evolution\.js'/.test(src),
    'supervisor.js must import pruneInsights from ./supervisor/self-evolution.js',
  );
  assert.ok(
    /if\s*\(\s*seEnabled\s*&&\s*seSettings\.prune_enabled\s*===\s*true\s*\)/.test(src),
    'the prune call site must be gated on `seEnabled && seSettings.prune_enabled === true`',
  );
  assert.ok(
    /pruneInsights\(\s*MEMORY_DIR\s*,\s*\{[^}]*maxInsights:\s*seSettings\.max_insights[^}]*maxAgeDays:\s*seSettings\.max_insight_age_days[^}]*\}\s*\)/.test(src),
    'pruneInsights must be called with MEMORY_DIR and the self_evolution cap settings',
  );
});

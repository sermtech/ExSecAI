// The two system agent packs in the repo's AGENTS/ (plan step 34): watchdog and weekly-review.
// They must pass the same check as every pack, carry the wake keys and commands the plan names,
// and generate exactly one arming task each.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkPack } from '../scripts/core/agent-pack.js';
import { parseAgentFile } from '../scripts/core/agent-file.js';
import { parseTaskField } from '../scripts/core/parse-task.js';
import { wakeTasksFor } from '../scripts/core/agent-wake.js';
import { DEFAULT_SETTINGS } from '../scripts/core/default-settings.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const AGENTS = path.join(ROOT, 'AGENTS');
const limits = { availableSkills: null, maxBodyChars: DEFAULT_SETTINGS.agent_role_max_chars };
const load = (slug) => parseAgentFile(fs.readFileSync(path.join(AGENTS, slug, 'agent.md'), 'utf8'));

for (const slug of ['watchdog', 'weekly-review']) {
  test(`${slug}: the pack passes the pack check, with no warning`, async () => {
    assert.deepEqual(await checkPack(AGENTS, slug, limits), []);
  });
}

test('watchdog: system kind, wakes daily 08:00, budget 7, runs the three checks and reads the run indexes', () => {
  const { frontmatter: fm, body } = load('watchdog');
  assert.equal(fm.kind, 'system');
  assert.equal(fm.wake_schedule, 'daily 08:00');
  assert.equal(fm.budget_runs_per_week, '7');
  for (const cmd of ['node scripts/agent-check.js', 'node scripts/agent-wake-sync.js --check', 'node scripts/agent-memory-keeper.js --apply']) {
    assert.ok(body.includes(`\`${cmd}\``), cmd);
  }
  assert.match(body, /runs\/INDEX\.md/);
  assert.match(body, /Failed/);
  assert.match(body, /last 24 hours/);
  assert.match(body, /`SILENT`/);
});

test('weekly-review: system kind, wakes weekly sunday 20:00, budget 1, runs the scorecard and answers with REVIEW lines', () => {
  const { frontmatter: fm, body } = load('weekly-review');
  assert.equal(fm.kind, 'system');
  assert.equal(fm.wake_schedule, 'weekly sunday 20:00');
  assert.equal(fm.budget_runs_per_week, '1');
  assert.ok(body.includes('`node scripts/agent-scorecard.js`'));
  assert.match(body, /`REVIEW:`/);
  assert.match(body, /`SILENT`/);
});

test('each system pack generates one schedule task, and never the owner rating question', () => {
  for (const [slug, schedule] of [['watchdog', 'daily 08:00'], ['weekly-review', 'weekly sunday 20:00']]) {
    const tasks = wakeTasksFor(slug, load(slug).frontmatter);
    assert.equal(tasks.length, 1, slug);
    assert.equal(parseTaskField(tasks[0].text, 'Schedule'), schedule);
    assert.doesNotMatch(tasks[0].text, /Rate me 1-5/);
  }
});

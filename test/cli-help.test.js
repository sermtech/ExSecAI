/**
 * The command standard for the scripts other things build on: `--help` prints a usage
 * line on STDOUT, exits 0, and touches nothing -- no data root, no baseline, no network.
 * Each command runs against a data root that does not exist, so one that resolves it
 * before reading its arguments fails here. Helper: scripts/core/cli-help.js.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** The commands named in the root AGENTS.md as things to run or build on. */
export const COMMANDS = [
  'exsecai.js',
  'layer-scan.js',
  'plan-automation.js',
  'check-automation-bodies.js',
  'preview-automation.js',
  'new-automation.js',
  'draft-automation.js',
  'compact-memory-index.js',
  'migrate-data-root.js',
  'migrate-automation-state.js',
  'gen-app-map.mjs',
  'status.js',
  'update-sync-io-baseline.js',
  'backfill-chat-titles.js',
  'agent-check.js',
  'agent-wake-sync.js',
  'agent-scorecard.js',
  'agent-memory-keeper.js',
  'migrate-agent-packs.js',
  'workspace-owner.js',
  'fetch-models.mjs',
  'install-pocket-tts.js',
  'dashboard/terminal-host/agent-session-hook.js',
];

function runHelp(script) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--import', 'tsx/esm', path.join('scripts', script), '--help'], {
      cwd: repoRoot,
      env: { ...process.env, EXSECAI_DATA_DIR: path.join(repoRoot, 'TMP', 'no-such-data-root-for-help') },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

test('every building-block command answers --help with usage on stdout, exit 0, nothing written', async () => {
  const baseline = path.join(repoRoot, 'test/fixtures/sync-io-baseline.json');
  const before = fs.statSync(baseline).mtimeMs;
  const results = await Promise.all(COMMANDS.map(async (c) => ({ c, ...(await runHelp(c)) })));
  const bad = results
    .filter((r) => r.code !== 0 || !/^usage:/i.test(r.stdout))
    .map((r) => `  ${r.c}: exit ${r.code}, stdout ${JSON.stringify(r.stdout.slice(0, 60))}, stderr ${JSON.stringify(r.stderr.slice(0, 120))}`);
  assert.deepEqual(bad, [], `--help must print usage on stdout and exit 0:\n${bad.join('\n')}`);
  assert.equal(fs.statSync(baseline).mtimeMs, before, 'update-sync-io-baseline.js --help rewrote the baseline');
});

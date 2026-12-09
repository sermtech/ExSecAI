import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The Windows rename-retry rule lives in scripts/core/file-ops.js#atomicWrite and is COPIED
 * into the automation engine (scripts/automation/src/run/run-record.ts#atomicWriteJson),
 * which may not import host code (layer rule). The two copies must not drift.
 */
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

function retryRule(source, where) {
  const codes = source.match(/const TRANSIENT_RENAME_CODES[^=]*=\s*new Set\(\[([^\]]*)\]\)/);
  const delays = source.match(/const RENAME_RETRY_DELAYS_MS\s*=\s*\[([^\]]*)\]/);
  assert.ok(codes && delays, `${where}: the retry constants are no longer where this test looks`);
  return {
    codes: codes[1].split(',').map((s) => s.trim().replace(/^'|'$/g, '')).filter(Boolean),
    delays: delays[1].split(',').map((s) => Number(s.trim())),
  };
}

test('the engine retries a refused rename with the same codes and delays as the host', () => {
  const host = retryRule(read('scripts/core/file-ops.js'), 'file-ops.js');
  const engine = retryRule(read('scripts/automation/src/run/run-record.ts'), 'run-record.ts');
  assert.deepEqual(engine, host);
});

test('the engine flushes its temp file before the rename, as the host does', () => {
  // A power loss after an unflushed rename leaves a file of zero bytes (2026-12-02).
  const flushed = /fsyncSync\(fd\);[\s\S]*?renameSync\(tmp, filePath\)/;
  assert.match(read('scripts/core/file-ops.js'), flushed, 'file-ops.js#atomicWrite no longer fsyncs before its rename');
  assert.match(read('scripts/automation/src/run/run-record.ts'), flushed, 'run-record.ts#atomicWriteJson no longer fsyncs before its rename');
});

/**
 * Unit tests for scripts/core/spawn-utils.js
 *
 * Windows ghost-terminal fix: we removed `shell: true` from every Node spawn
 * site. To do that without breaking npm-shim CLIs (pi, tsx) we route them
 * through process.execPath + their JS entry. This file pins that behavior.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { resolveCliCommand, safeSpawn } from '../scripts/core/spawn-utils.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');

describe('resolveCliCommand', () => {
  it('routes pi to process.execPath + dist/cli.js', () => {
    const piEntry = path.join(
      PROJECT_ROOT, 'node_modules', '@mariozechner', 'pi-coding-agent', 'dist', 'cli.js'
    );
    // Skip if pi isn't installed locally (fail-fast guard for clean clones).
    if (!fs.existsSync(piEntry)) {
      assert.fail(`pi cli.js not found at ${piEntry} -- run npm install first`);
    }
    const r = resolveCliCommand('pi', PROJECT_ROOT);
    assert.equal(r.exec, process.execPath);
    assert.deepEqual(r.prefixArgs, [piEntry]);
  });

  it('routes tsx to process.execPath + dist/cli.mjs', () => {
    const tsxEntry = path.join(PROJECT_ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs');
    if (!fs.existsSync(tsxEntry)) {
      assert.fail(`tsx cli.mjs not found at ${tsxEntry} -- run npm install first`);
    }
    const r = resolveCliCommand('tsx', PROJECT_ROOT);
    assert.equal(r.exec, process.execPath);
    assert.deepEqual(r.prefixArgs, [tsxEntry]);
  });

  it('passes system commands through unchanged (relies on Windows PATH + PATHEXT)', () => {
    // git/node/claude are real EXEs in PATH; Node's CreateProcess resolves them.
    const r = resolveCliCommand('git', PROJECT_ROOT);
    assert.equal(r.exec, 'git');
    assert.deepEqual(r.prefixArgs, []);
  });

  it('passes unknown bare names through (caller responsibility)', () => {
    const r = resolveCliCommand('totally-unknown-binary-xyz', PROJECT_ROOT);
    assert.equal(r.exec, 'totally-unknown-binary-xyz');
    assert.deepEqual(r.prefixArgs, []);
  });
});

describe('safeSpawn', () => {
  it('never passes shell:true and always sets windowsHide:true', () => {
    // Intercept child_process.spawn by mocking the resolver to use a no-op.
    // We assert on the options object via a spawn spy.
    const calls = [];
    const fakeSpawn = (exec, args, opts) => {
      calls.push({ exec, args, opts });
      // Return a minimal duck-typed ChildProcess so callers don't crash.
      return { on: () => {}, kill: () => {}, stdout: null, stderr: null, stdin: null, pid: 1 };
    };
    // Inject the spy via the optional _spawn override (test seam).
    safeSpawn('tsx', ['some-script.ts', '--flag'], {
      cwd: PROJECT_ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
      _spawn: fakeSpawn,
    });
    assert.equal(calls.length, 1);
    const { exec, args, opts } = calls[0];
    assert.equal(exec, process.execPath);
    assert.equal(args[0], path.join(PROJECT_ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs'));
    assert.deepEqual(args.slice(1), ['some-script.ts', '--flag']);
    assert.equal(opts.shell, false);
    assert.equal(opts.windowsHide, true);
    // Caller-passed options preserved
    assert.deepEqual(opts.stdio, ['ignore', 'pipe', 'pipe']);
    // _spawn is internal; must not leak into the spawn options
    assert.equal(opts._spawn, undefined);
  });

  it('forwards env when provided', () => {
    const calls = [];
    const fakeSpawn = (exec, args, opts) => {
      calls.push(opts);
      return { on: () => {}, kill: () => {}, stdout: null, stderr: null, stdin: null, pid: 1 };
    };
    safeSpawn('git', ['status'], { env: { FOO: 'bar' }, _spawn: fakeSpawn });
    assert.equal(calls[0].env.FOO, 'bar');
  });

  it('uses explicit projectRoot to resolve npm shims, independent of cwd', () => {
    // Caller wants the child process to run in a sub-directory but wants
    // binary resolution rooted at ExSecAI.
    const calls = [];
    const fakeSpawn = (exec, args, opts) => {
      calls.push({ exec, args, opts });
      return { on: () => {}, kill: () => {}, stdout: null, stderr: null, stdin: null, pid: 1 };
    };
    const subDir = path.join(PROJECT_ROOT, 'RALPH'); // may not exist; resolver only uses it as a hint
    safeSpawn('tsx', ['x.ts'], {
      cwd: subDir,
      projectRoot: PROJECT_ROOT,
      _spawn: fakeSpawn,
    });
    assert.equal(calls[0].exec, process.execPath);
    assert.equal(
      calls[0].args[0],
      path.join(PROJECT_ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs'),
    );
    // projectRoot must NOT leak into the spawn options
    assert.equal(calls[0].opts.projectRoot, undefined);
  });

  it('surfaces ENOENT via the child\'s error event for unknown binaries', async () => {
    // No _spawn injection -- exercise the real child_process.spawn path. With
    // shell:false an unresolvable bare name must emit ENOENT, NOT silently
    // succeed. Pins fail-fast behavior so regressions are loud.
    const child = safeSpawn('totally-unknown-binary-xyz-9f2a', [], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const err = await new Promise((resolve) => {
      child.on('error', resolve);
    });
    assert.ok(err, 'expected an error event');
    assert.equal(/** @type {NodeJS.ErrnoException} */ (err).code, 'ENOENT');
  });
});

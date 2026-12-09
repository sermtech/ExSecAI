/**
 * pi's bash tool has NO default timeout ("optional, no default timeout",
 * pi-coding-agent dist/core/tools/bash.js), and models rarely pass one, so an
 * unbounded `grep -r` over the data root blocked a chat turn for 18+ minutes
 * (2026-10-02). The adapter gives every session that HAS bash a bash with a
 * default timeout. Sessions without bash must not gain one: custom tools are
 * how this override travels, and a read-only session with a shell is a
 * privilege escalation.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import {
  withDefaultBashTimeout, addBashTimeoutOverride, DEFAULT_BASH_TIMEOUT_SECONDS,
  createCodingTools, createReadOnlyTools,
} from '../scripts/core/pi-sdk-adapter.js';

const fakeDef = () => {
  const calls = [];
  return { calls, def: { name: 'bash', description: 'Run bash.', execute: async (id, params) => { calls.push(params); return 'ok'; } } };
};

test('an omitted timeout gets the default, an explicit one is kept', async () => {
  const { calls, def } = fakeDef();
  const bash = withDefaultBashTimeout(def, 300);
  await bash.execute('a', { command: 'ls' });
  await bash.execute('b', { command: 'ls', timeout: 1200 });
  assert.deepEqual(calls, [{ command: 'ls', timeout: 300 }, { command: 'ls', timeout: 1200 }]);
  assert.match(bash.description, /default timeout 300 s/, 'the model must know the default exists to ask for more');
});

test('the default really kills a long command (real bash, real pi tool)', async () => {
  const opts = addBashTimeoutOverride({ cwd: process.cwd(), tools: createCodingTools(process.cwd()) }, 1);
  const bash = opts.customTools.find((t) => t.name === 'bash');
  const t0 = Date.now();
  await assert.rejects(bash.execute('t', { command: 'sleep 20' }, undefined, undefined, undefined), /timeout|timed out/i);
  assert.ok(Date.now() - t0 < 10_000, `took ${Date.now() - t0} ms -- the timeout did not fire`);
});

test('a session whose tools include bash gets the override', () => {
  const opts = addBashTimeoutOverride({ cwd: '.', tools: createCodingTools('.'), customTools: [{ name: 'notify' }] });
  assert.deepEqual(opts.customTools.map((t) => t.name), ['notify', 'bash']);
  assert.equal(DEFAULT_BASH_TIMEOUT_SECONDS, 300);
});

test('a session with no tools list gets it too (pi defaults to read, bash, edit, write)', () => {
  const opts = addBashTimeoutOverride({ cwd: '.' });
  assert.deepEqual(opts.customTools.map((t) => t.name), ['bash']);
});

test('a READ-ONLY session never gains a shell', () => {
  const opts = addBashTimeoutOverride({ cwd: '.', tools: createReadOnlyTools('.') });
  assert.equal(opts.customTools, undefined);
});

test('a caller that supplies its own bash keeps it', () => {
  const mine = { name: 'bash', execute: async () => 'mine' };
  const opts = addBashTimeoutOverride({ cwd: '.', tools: createCodingTools('.'), customTools: [mine] });
  assert.deepEqual(opts.customTools, [mine]);
});

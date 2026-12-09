/**
 * Unit tests for the boot-time auto-start pass. A FAKE runner is injected so no
 * real processes are spawned -- the tests assert that only services flagged
 * `autoStart: true` are started, that an already-running service is not
 * relaunched, and that one failing service does not abort the rest.
 *
 * Run with: node scripts/dashboard/server/lib/auto-start-commands.test.js
 * Zero test dependencies -- matches command-runner.test.js pattern.
 */

import assert from 'node:assert/strict';
import { autoStartCommands } from './auto-start-commands.js';

function test(name, fn) {
  return (async () => {
    try {
      await fn();
      console.log(`ok - ${name}`);
    } catch (err) {
      console.error(`FAIL - ${name}`);
      console.error(err && err.stack ? err.stack : err);
      process.exitCode = 1;
    }
  })();
}

// Fake runner: `running` is the set of ids/ports already up. start() records the
// call and marks the id running; startThrows lists ids whose start() rejects.
function makeFakeRunner({ running = new Set(), startThrows = new Set() } = {}) {
  const calls = [];
  return {
    calls,
    computeStatus: async (cmd) => ({ running: running.has(cmd.id), pid: null, adopted: false }),
    start: async (cmd) => {
      calls.push(cmd.id);
      if (startThrows.has(cmd.id)) throw new Error(`boom ${cmd.id}`);
      running.add(cmd.id);
      return 4242;
    },
  };
}

const logs = () => { const out = []; return { log: (m) => out.push(m), out }; };

await test('starts only services flagged autoStart:true', async () => {
  const runner = makeFakeRunner();
  const commands = [
    { id: 'a', name: 'A', autoStart: true },
    { id: 'b', name: 'B' },                       // no flag
    { id: 'c', name: 'C', autoStart: false },     // explicit off
    { id: 'd', name: 'D', autoStart: true },
  ];
  const results = await autoStartCommands({ commands, runner, log: () => {} });
  assert.deepEqual(runner.calls, ['a', 'd']);
  assert.deepEqual(results.filter(r => r.outcome === 'started').map(r => r.id), ['a', 'd']);
});

await test('does not relaunch a service that is already running', async () => {
  const runner = makeFakeRunner({ running: new Set(['a']) });
  const commands = [{ id: 'a', name: 'A', autoStart: true }];
  const results = await autoStartCommands({ commands, runner, log: () => {} });
  assert.deepEqual(runner.calls, []); // start never called
  assert.equal(results[0].outcome, 'already-running');
});

await test('one failing service does not abort the others (fail-soft)', async () => {
  const runner = makeFakeRunner({ startThrows: new Set(['b']) });
  const { log, out } = logs();
  const commands = [
    { id: 'a', name: 'A', autoStart: true },
    { id: 'b', name: 'B', autoStart: true },  // throws
    { id: 'c', name: 'C', autoStart: true },
  ];
  const results = await autoStartCommands({ commands, runner, log });
  assert.deepEqual(runner.calls, ['a', 'b', 'c']); // all attempted
  assert.equal(results.find(r => r.id === 'b').outcome, 'failed');
  assert.equal(results.find(r => r.id === 'a').outcome, 'started');
  assert.equal(results.find(r => r.id === 'c').outcome, 'started');
  assert.ok(out.some(m => /B/.test(m) && /fail/i.test(m)), 'failure was logged');
});

await test('no flagged services -> no start calls, empty results', async () => {
  const runner = makeFakeRunner();
  const results = await autoStartCommands({
    commands: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B', autoStart: false }],
    runner,
    log: () => {},
  });
  assert.deepEqual(runner.calls, []);
  assert.deepEqual(results, []);
});

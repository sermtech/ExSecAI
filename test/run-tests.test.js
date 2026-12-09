import test from 'node:test';
import assert from 'node:assert/strict';
import { selectTests } from '../scripts/run-tests.js';

const SOURCES = {
  'test/task-service.test.js': "import { x } from '../scripts/core/task-service.js';",
  'test/task-service-extra.test.js': "import svc from '../scripts/core/task-service';",
  'test/other.test.js': "import { y } from '../scripts/core/task-service-helpers.js';",
  'scripts/automation/test/execute.test.ts': "import { run } from '../execute.ts';",
};
const TESTS = Object.keys(SOURCES);
const pick = (changed) => selectTests(changed, TESTS, (t) => SOURCES[t]);

test('a changed source file selects the tests that import it by basename, and only those', () => {
  assert.deepEqual(pick(['scripts/core/task-service.js']).tests,
    ['test/task-service-extra.test.js', 'test/task-service.test.js']);
});

test('a .ts source maps to its importer', () => {
  assert.deepEqual(pick(['scripts/automation/execute.ts']).tests, ['scripts/automation/test/execute.test.ts']);
});

test('a changed test file selects itself', () => {
  assert.deepEqual(pick(['test/other.test.js']).tests, ['test/other.test.js']);
});

test('code nobody imports is reported unmapped; docs and client files never select server tests', () => {
  const r = pick(['scripts/core/lonely.js', 'AGENTS.md', 'scripts/dashboard/client/src/App.tsx']);
  assert.deepEqual(r, { tests: [], unmapped: ['scripts/core/lonely.js'], client: ['scripts/dashboard/client/src/App.tsx'] });
});

/**
 * Home "Today" I/O seams: the google-all batch runner (lib/google-cli.js) and the
 * todos reader/writer over the manager CLI (lib/home-todos.js). The spawn is
 * injected -- no python, no google, no real TODO.md.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { runGoogleBatch, parseBatchOutput } from '../scripts/dashboard/server/lib/google-cli.js';
import { readTodos, writeTodo, composeTodoLine } from '../scripts/dashboard/server/lib/home-todos.js';

/** A fake child_process.spawn: records argv + stdin, answers with stdout/code. */
function fakeSpawn({ stdout = '', stderr = '', code = 0 } = {}) {
  const calls = [];
  const spawnImpl = (cmd, args) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    let stdin = '';
    child.stdin = { end: (s) => { stdin += s || ''; } };
    calls.push({ cmd, args, get stdin() { return stdin; } });
    setImmediate(() => {
      if (stdout) child.stdout.emit('data', Buffer.from(stdout));
      if (stderr) child.stderr.emit('data', Buffer.from(stderr));
      child.emit('close', code);
    });
    return child;
  };
  return { spawnImpl, calls };
}

test('batch: one process, requests as JSON lines on stdin, answers in order', async () => {
  const out = '{"status":"success","data":{"a":1}}\n{"status":"error","error":"boom"}\n';
  const { spawnImpl, calls } = fakeSpawn({ stdout: out });
  const reqs = [{ command: 'store-tasks', args: { account: 'a@x.com' } }, { command: 'store-agenda', args: { account: 'a@x.com' } }];
  const res = await runGoogleBatch('C:/skill', reqs, { spawnImpl });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].cmd, 'uv');
  assert.deepEqual(calls[0].args.slice(-2), ['google_cli.py', 'batch']);
  assert.deepEqual(calls[0].stdin.trim().split('\n').map((l) => JSON.parse(l)), reqs);
  assert.deepEqual(res, [{ status: 'success', data: { a: 1 } }, { status: 'error', error: 'boom' }]);
});

test('batch: a crashed process or a short answer is an error, never a partial success', async () => {
  const crashed = fakeSpawn({ stdout: '{"status":"success","data":{}}\n', stderr: 'Traceback', code: 1 });
  await assert.rejects(runGoogleBatch('C:/skill', [{ command: 'x', args: {} }], { spawnImpl: crashed.spawnImpl }), /exited 1: Traceback/);
  assert.throws(() => parseBatchOutput('{"status":"success","data":{}}\n', 2), /1 answers for 2 requests/);
  assert.throws(() => parseBatchOutput('not json\n', 1), /not JSON/);
});

const LIST = JSON.stringify({ file: 'E:/D/MEMORY/TODO.md', todos: [
  { line: 12, raw: '- [ ] Old one #exsecai | why | 2026-10-01 claude', text: 'Old one', route: 'exsecai', why: 'why', date: '2026-10-01', who: 'claude', gate: null, done: false },
  { line: 13, raw: '- [ ] New one', text: 'New one', route: null, why: null, date: null, who: null, gate: null, done: false },
] });

test('todos: read via the manager CLI, newest (last in file) first, file relative to the data root', async () => {
  const { spawnImpl, calls } = fakeSpawn({ stdout: LIST });
  const t = await readTodos({ cli: 'E:/M/manager.py', memoryDir: 'E:/D/MEMORY', dataRoot: 'E:/D', python: 'python', spawnImpl });
  assert.deepEqual(calls[0].args, ['-X', 'utf8', 'E:/M/manager.py', 'todo', 'list', '--project', 'E:/D/MEMORY', '--json']);
  assert.equal(t.openCount, 2);
  assert.deepEqual(t.items.map((i) => i.line), [13, 12]);
  assert.equal(t.items[0].text, 'New one');
  assert.equal(t.file, 'MEMORY/TODO.md');
  assert.equal('gate' in t.items[0], false, 'only the contract fields');
});

test('todos: no CLI configured is a plain error the panel can show', async () => {
  await assert.rejects(readTodos({ cli: null, memoryDir: 'x', dataRoot: 'x', python: 'python' }), /todo CLI is not set/);
});

test('todos: writes go through the CLI with the raw line as the match', async () => {
  const { spawnImpl, calls } = fakeSpawn({ stdout: 'ok' });
  const base = { cli: 'E:/M/manager.py', memoryDir: 'E:/D/MEMORY', python: 'python', spawnImpl };
  await writeTodo({ ...base, action: 'done', raw: '- [ ] New one' });
  await writeTodo({ ...base, action: 'reopen', raw: '- [x] New one' });
  await writeTodo({ ...base, action: 'edit', raw: '- [ ] New one', text: 'Newer one' });
  await writeTodo({ ...base, action: 'add', line: 'Buy milk | added on Home | 2026-10-28 owner' });
  assert.deepEqual(calls.map((c) => c.args.slice(4)), [
    ['done', 'E:/D/MEMORY', '- [ ] New one'],
    ['reopen', 'E:/D/MEMORY', '- [x] New one'],
    ['edit', 'E:/D/MEMORY', '- [ ] New one', 'Newer one'],
    ['add', 'E:/D/MEMORY', 'Buy milk | added on Home | 2026-10-28 owner'],
  ]);
});

test('todos: a refused write surfaces the CLI message', async () => {
  const { spawnImpl } = fakeSpawn({ stderr: 'error: no open todo matches', code: 1 });
  await assert.rejects(writeTodo({ cli: 'c', memoryDir: 'm', python: 'python', spawnImpl, action: 'done', raw: 'x' }), /no open todo matches/);
});

test('todos: an added line gets the file format unless the owner typed it', () => {
  assert.equal(composeTodoLine('Buy milk', '2026-10-28'), 'Buy milk | added on Home | 2026-10-28 owner');
  assert.equal(composeTodoLine('Call Ana #church | board | 2026-10-28 owner', '2026-10-28'), 'Call Ana #church | board | 2026-10-28 owner');
  assert.throws(() => composeTodoLine('  ', '2026-10-28'), /empty/);
  assert.throws(() => composeTodoLine('a\nb', '2026-10-28'), /one line/);
});

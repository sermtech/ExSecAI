import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import express from 'express';
import workspacesRouter, { isSafeEditorCommand } from '../scripts/dashboard/server/routes/system/workspaces.js';

// Temporary workspace directory (real dir, no git needed for this route).
const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oie-ws-'));
// A file that exists inside the workspace.
const insideFile = path.join(wsDir, 'src', 'main.js');
fs.mkdirSync(path.join(wsDir, 'src'), { recursive: true });
fs.writeFileSync(insideFile, '// test\n');

const wsManager = {
  get: (id) => (id === 'ws-oie-test' ? { id, directory: wsDir } : null),
};

// Spawner recorder - captures calls for assertion.
const spawnCalls = [];
function fakeSpawn(_projectRoot, args) {
  spawnCalls.push(args.slice());
}

const PROJECT_ROOT = wsDir; // not used by the route under test, but required by workspacesRouter signature.
const app = express();
app.use(express.json());
app.use('/api/workspaces', workspacesRouter(wsManager, PROJECT_ROOT, { spawnEditorImpl: fakeSpawn }));

const server = app.listen(0);
const base = () => `http://127.0.0.1:${server.address().port}`;
after(() => server.close());

function post(path, body) {
  return fetch(`${base()}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

// Test 1: missing path -> 400
test('POST open-in-editor missing path returns 400', async () => {
  spawnCalls.length = 0;
  const res = await post('/api/workspaces/ws-oie-test/open-in-editor', {});
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.match(body.error, /path is required/);
  assert.equal(spawnCalls.length, 0, 'spawner not called on invalid input');
});

// Test 2: path traversal -> 400 'outside the workspace'
test('POST open-in-editor with path traversal returns 400', async () => {
  spawnCalls.length = 0;
  const res = await post('/api/workspaces/ws-oie-test/open-in-editor', {
    path: '../outside.txt',
    line: 1,
  });
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.match(body.error, /outside the workspace/);
  assert.equal(spawnCalls.length, 0, 'spawner not called on traversal');
});

// Test 3: absolute path outside workspace -> 400
test('POST open-in-editor with absolute path outside workspace returns 400', async () => {
  spawnCalls.length = 0;
  const outsidePath = path.join(os.tmpdir(), 'secret.txt').replace(/\\/g, '/');
  const res = await post('/api/workspaces/ws-oie-test/open-in-editor', {
    path: outsidePath,
    line: 1,
  });
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.match(body.error, /outside the workspace/);
  assert.equal(spawnCalls.length, 0, 'spawner not called on absolute-outside path');
});

// Test 4: valid relative path + line 42 -> 200, spawner called with ['-g', '<abs>:42']
test('POST open-in-editor valid path + line 42 returns 200 and calls spawner', async () => {
  spawnCalls.length = 0;
  const res = await post('/api/workspaces/ws-oie-test/open-in-editor', {
    path: 'src/main.js',
    line: 42,
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  const expectedAbs = path.resolve(wsDir, 'src/main.js');
  assert.equal(body.opened, `${expectedAbs}:42`);
  assert.equal(spawnCalls.length, 1);
  assert.deepEqual(spawnCalls[0], ['-g', `${expectedAbs}:42`]);
});

// Test 5a: base 'worktree' + threadId -> resolves against <ws>/.worktrees/<threadId>/<path>
test('POST open-in-editor with base worktree resolves against worktree dir', async () => {
  spawnCalls.length = 0;
  const threadId = 'th-abc123-def456';
  const worktreeDir = path.join(wsDir, '.worktrees', threadId);
  fs.mkdirSync(path.join(worktreeDir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(worktreeDir, 'src', 'app.ts'), '// wt\n');

  const res = await post('/api/workspaces/ws-oie-test/open-in-editor', {
    path: 'src/app.ts',
    line: 10,
    base: 'worktree',
    threadId,
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  const expectedAbs = path.resolve(worktreeDir, 'src/app.ts');
  assert.equal(body.opened, `${expectedAbs}:10`);
  assert.deepEqual(spawnCalls[0], ['-g', `${expectedAbs}:10`]);
});

// Test 5b: traversal via threadId like '..' is rejected (invalid threadId format)
test('POST open-in-editor with dotdot threadId returns 400', async () => {
  spawnCalls.length = 0;
  const res = await post('/api/workspaces/ws-oie-test/open-in-editor', {
    path: 'src/app.ts',
    line: 1,
    base: 'worktree',
    threadId: '..', // invalid - must match /^th-[a-z0-9-]{4,64}$/
  });
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.match(body.error, /invalid threadId/i);
  assert.equal(spawnCalls.length, 0, 'spawner not called on invalid threadId');
});

// Test 5c: path that traverses outside the workspace from worktree base returns 400.
// Worktrees live at <ws>/.worktrees/<threadId>/ - going up 3 levels from there
// exits the workspace root itself.
test('POST open-in-editor with worktree base + deep traversal path returns 400', async () => {
  spawnCalls.length = 0;
  const threadId = 'th-abc123-def456';
  const res = await post('/api/workspaces/ws-oie-test/open-in-editor', {
    path: '../../../outside.txt', // up 3 = above workspace root
    line: 1,
    base: 'worktree',
    threadId,
  });
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.match(body.error, /outside the workspace/);
  assert.equal(spawnCalls.length, 0);
});

// Test 6: no line -> arg without :line suffix
test('POST open-in-editor with no line omits line from target', async () => {
  spawnCalls.length = 0;
  const res = await post('/api/workspaces/ws-oie-test/open-in-editor', {
    path: 'src/main.js',
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  const expectedAbs = path.resolve(wsDir, 'src/main.js');
  assert.equal(body.opened, expectedAbs);
  assert.deepEqual(spawnCalls[0], ['-g', expectedAbs]);
});

// --- RCE guard tests ---

// Test 7a: relPath containing a double-quote -> 400 illegal characters, spawner NOT called
test('POST open-in-editor with double-quote in relPath returns 400 illegal characters', async () => {
  spawnCalls.length = 0;
  const res = await post('/api/workspaces/ws-oie-test/open-in-editor', {
    path: 'a"&echo PWNED',
  });
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.match(body.error, /illegal characters/i);
  assert.equal(spawnCalls.length, 0, 'spawner must not be called on metachar input');
});

// Test 7b: relPath containing a pipe -> 400 illegal characters, spawner NOT called
test('POST open-in-editor with pipe in relPath returns 400 illegal characters', async () => {
  spawnCalls.length = 0;
  const res = await post('/api/workspaces/ws-oie-test/open-in-editor', {
    path: 'src/main.js|evil',
  });
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.match(body.error, /illegal characters/i);
  assert.equal(spawnCalls.length, 0, 'spawner must not be called on metachar input');
});

// Test 7c: relPath with & -> 400 illegal characters, spawner NOT called
test('POST open-in-editor with ampersand in relPath returns 400 illegal characters', async () => {
  spawnCalls.length = 0;
  const res = await post('/api/workspaces/ws-oie-test/open-in-editor', {
    path: 'src/main.js&whoami',
  });
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.match(body.error, /illegal characters/i);
  assert.equal(spawnCalls.length, 0, 'spawner must not be called on metachar input');
});

// Test 7d: relPath with < -> 400 illegal characters, spawner NOT called
test('POST open-in-editor with less-than in relPath returns 400 illegal characters', async () => {
  spawnCalls.length = 0;
  const res = await post('/api/workspaces/ws-oie-test/open-in-editor', {
    path: 'src/<main.js',
  });
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.match(body.error, /illegal characters/i);
  assert.equal(spawnCalls.length, 0, 'spawner must not be called on metachar input');
});

// Test 7e: relPath with control char (0x01) -> 400 illegal characters, spawner NOT called
test('POST open-in-editor with control char in relPath returns 400 illegal characters', async () => {
  spawnCalls.length = 0;
  const res = await post('/api/workspaces/ws-oie-test/open-in-editor', {
    path: 'src/\x01main.js',
  });
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.match(body.error, /illegal characters/i);
  assert.equal(spawnCalls.length, 0, 'spawner must not be called on metachar input');
});

// Test 8: valid-shaped path but file does NOT exist on disk -> 400 file not found, spawner NOT called
test('POST open-in-editor with nonexistent file returns 400 file not found', async () => {
  spawnCalls.length = 0;
  const res = await post('/api/workspaces/ws-oie-test/open-in-editor', {
    path: 'src/does-not-exist.js',
  });
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.match(body.error, /file not found/i);
  assert.equal(spawnCalls.length, 0, 'spawner must not be called when file does not exist');
});

// --- isSafeEditorCommand unit tests (Fix 1: editor_command RCE sink guard) ---

// Test 10a: safe bare commands -> true
test('isSafeEditorCommand: bare command names are safe', () => {
  assert.ok(isSafeEditorCommand('code'), '"code" should be safe');
  assert.ok(isSafeEditorCommand('cursor'), '"cursor" should be safe');
  assert.ok(isSafeEditorCommand('vim'), '"vim" should be safe');
});

// Test 10b: plain executable paths (no metachars) -> true
test('isSafeEditorCommand: plain absolute paths are safe', () => {
  assert.ok(isSafeEditorCommand('C:/Apps/code.cmd'), 'plain path should be safe');
  assert.ok(isSafeEditorCommand('/usr/bin/code'), 'unix path should be safe');
});

// Test 10c: shell-chaining metachars -> false
test('isSafeEditorCommand: & shell operator is unsafe', () => {
  assert.ok(!isSafeEditorCommand('code & calc.exe'), '"code & calc.exe" must be unsafe');
});

test('isSafeEditorCommand: pipe is unsafe', () => {
  assert.ok(!isSafeEditorCommand('a|b'), '"a|b" must be unsafe');
});

test('isSafeEditorCommand: caret is unsafe', () => {
  assert.ok(!isSafeEditorCommand('x^y'), '"x^y" must be unsafe');
});

test('isSafeEditorCommand: double-quote is unsafe', () => {
  assert.ok(!isSafeEditorCommand('"q"'), 'quoted string must be unsafe');
});

test('isSafeEditorCommand: less-than is unsafe', () => {
  assert.ok(!isSafeEditorCommand('cmd < file'), '"cmd < file" must be unsafe');
});

test('isSafeEditorCommand: greater-than is unsafe', () => {
  assert.ok(!isSafeEditorCommand('cmd > file'), '"cmd > file" must be unsafe');
});

test('isSafeEditorCommand: percent is unsafe', () => {
  assert.ok(!isSafeEditorCommand('cmd %VAR%'), '"cmd %VAR%" must be unsafe');
});

test('isSafeEditorCommand: non-string is unsafe', () => {
  assert.ok(!isSafeEditorCommand(null), 'null must be unsafe');
  assert.ok(!isSafeEditorCommand(undefined), 'undefined must be unsafe');
  assert.ok(!isSafeEditorCommand(42), 'number must be unsafe');
});

// Test 11: _defaultSpawnEditor refuses to spawn when editor_command contains metachar
// We exercise this by calling the route with a real file but poisoning the settings
// via a temporary settings file. The injected spawnEditorImpl is NOT used for the
// default spawner test; instead we use the actual defaultSpawnEditor path by passing
// no spawnEditorImpl and verifying that exec is NOT called (we intercept child_process).
// Simpler approach: verify the sink via isSafeEditorCommand -> the spawner's internal
// check is the same guard. The integration test for the network write path is in settings.
// (Sink tested via isSafeEditorCommand; network write path tested via settings.js tests.)

// Test 9: worktree base - valid file that actually exists -> 200, spawner called
// (Regression: existence check must use the resolved abs path for worktree, not wsRoot)
test('POST open-in-editor with worktree base + existing file still returns 200', async () => {
  spawnCalls.length = 0;
  const threadId = 'th-abc123-def456';
  // worktreeDir + src/app.ts was already created in Test 5a fixture above
  const res = await post('/api/workspaces/ws-oie-test/open-in-editor', {
    path: 'src/app.ts',
    line: 5,
    base: 'worktree',
    threadId,
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  const worktreeDir = path.join(wsDir, '.worktrees', threadId);
  const expectedAbs = path.resolve(worktreeDir, 'src/app.ts');
  assert.equal(body.opened, `${expectedAbs}:5`);
  assert.equal(spawnCalls.length, 1);
  assert.deepEqual(spawnCalls[0], ['-g', `${expectedAbs}:5`]);
});

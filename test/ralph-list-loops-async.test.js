/**
 * `listLoopsAsync` returns exactly what `listLoops` returns, with no
 * synchronous filesystem call (docs/plans/2026-10-07-read-model.md, phase 6).
 *
 * Live: 159 loops, ~1,000 synchronous reads and ~9 MB per `listLoops`, run by
 * the `ralph-loops` and `ralph-loops-grouped` topics on every watched change --
 * stalls of up to 31 s on 2026-10-07. The enrichment rules are NOT copied: the
 * async path prefetches each loop's files and runs the same enrichment methods
 * against an in-memory source that THROWS for any path it was not given.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RalphLoopService } from '../scripts/dashboard/server/lib/ralph-loop-service.js';

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ralph-async-'));
  const configDir = path.join(root, 'CONFIG');
  const pointers = path.join(configDir, 'ralph-loops');
  fs.mkdirSync(pointers, { recursive: true });
  const put = (p, body) => {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, typeof body === 'string' ? body : JSON.stringify(body));
  };
  const loop = (id, dir, cfg, files = {}) => {
    put(path.join(pointers, `${id}.json`), { id, directory: dir });
    put(path.join(dir, 'ralph-loop.json'), { id, name: id, directory: dir, createdAt: cfg.createdAt, ...cfg });
    for (const [f, body] of Object.entries(files)) put(path.join(dir, f), body);
  };
  const ralph = path.join(root, 'RALPH');
  loop('prd1', path.join(ralph, 'prd1'), { mode: 'prd', createdAt: '2026-10-01T00:00:00Z' }, {
    'prd.md': '# PRD\n\n## US-001: one\n- [x] done\n\n## US-002: two\n- [ ] todo\n',
    'ralph-loop.log': 'start\nIteration 1 of 50\nwork\nIteration 2 of 50\nmore\n',
  });
  loop('goal1', path.join(ralph, 'goal1'), { mode: 'goal', createdAt: '2026-10-02T00:00:00Z' }, {
    'goal-state.json': { iterations: 3, bestScore: 0.7, history: [{ done: false }, { done: true }] },
    STUCK: '',
  });
  loop('evolve1', path.join(ralph, 'evolve1'), { mode: 'evolve', createdAt: '2026-10-03T00:00:00Z' }, {
    'evolve-state.json': { bestScore: 12, iterations: 4, history: [1, 2] },
  });
  loop('gan1', path.join(ralph, 'gan1'), { mode: 'gan', createdAt: '2026-10-04T00:00:00Z' }, {
    'prd.md': '## US-001: x\n- [x] a\n',
    '.last-critique.md': '# Critic Feedback for US-001\nVerdict: failed\nScore: 42/100\n## Summary\nNeeds work\n## Findings\n- [HIGH] `a.js` broken\n',
    'STUCK-CRITIC.md': 'stuck',
  });
  const wfBranch = path.join(root, 'WORKFLOWS', 'wf1', 'branches', 'branch-1a');
  put(path.join(root, 'WORKFLOWS', 'wf1', 'workflow.json'), { name: 'Workflow One', phases: [{ id: 'p1', name: 'Phase 1', branches: [{ id: 'branch-1a', name: 'Branch A' }] }] });
  loop('wfloop', wfBranch, { createdAt: '2026-10-05T00:00:00Z' }); // no mode: defaults to prd, no prd.md
  put(path.join(pointers, 'dangling.json'), { id: 'dangling', directory: path.join(ralph, 'gone') });
  put(path.join(pointers, 'nodir.json'), { id: 'nodir' });
  return { root, configDir };
}

test('listLoopsAsync returns exactly what listLoops returns, every mode and a workflow branch included', async () => {
  const { root, configDir } = fixture();
  const svc = new RalphLoopService(configDir, root);
  const sync = svc.listLoops();
  assert.equal(sync.length, 5, 'fixture: five live loops, two dead pointers');
  assert.ok(sync.find((l) => l.id === 'wfloop').workflowName, 'fixture must exercise the workflow branch');
  assert.deepEqual(await svc.listLoopsAsync(), sync);
});

test('listLoopsAsync makes no synchronous filesystem call', async () => {
  const { root, configDir } = fixture();
  const svc = new RalphLoopService(configDir, root);
  const names = ['readdirSync', 'existsSync', 'readFileSync', 'statSync'];
  const saved = Object.fromEntries(names.map((n) => [n, fs[n]]));
  let result;
  try {
    for (const n of names) fs[n] = () => { throw new Error(`synchronous ${n} while listing loops`); };
    result = await svc.listLoopsAsync();
  } finally {
    for (const n of names) fs[n] = saved[n];
  }
  assert.equal(result.length, 5);
});

// --- the routes (GET / and GET /grouped feed the two topics) ---------------

import express from 'express';
import ralphLoopsRouter from '../scripts/dashboard/server/routes/orchestration/ralph-loops.js';

async function getJson(root, configDir, route) {
  const app = express();
  app.use('/api/ralph-loops', ralphLoopsRouter(configDir, root, {}));
  const server = app.listen(0);
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/ralph-loops${route}`);
    return { status: res.status, body: await res.json() };
  } finally {
    await new Promise((r) => server.close(r));
  }
}

test('GET /grouped groups the workflow branch under its workflow and phase', async () => {
  const { root, configDir } = fixture();
  const wfDir = path.join(root, 'WORKFLOWS', 'wf1');
  fs.writeFileSync(path.join(wfDir, 'workflow-state.json'), JSON.stringify({ status: 'running', phases: { p1: { status: 'active' } } }));
  const { status, body } = await getJson(root, configDir, '/grouped');
  assert.equal(status, 200);
  assert.equal(body.standalone.length, 4);
  assert.equal(body.workflows.length, 1);
  const [wf] = body.workflows;
  assert.deepEqual({ folder: wf.folder, name: wf.name, status: wf.status }, { folder: 'wf1', name: 'Workflow One', status: 'running' });
  assert.deepEqual(wf.phases.map((p) => ({ id: p.id, name: p.name, status: p.status, branches: p.branches.map((b) => b.branchName) })),
    [{ id: 'p1', name: 'Phase 1', status: 'active', branches: ['Branch A'] }]);
});

test('GET / and GET /grouped make no synchronous filesystem call', async () => {
  const { root, configDir } = fixture();
  const app = express();
  app.use('/api/ralph-loops', ralphLoopsRouter(configDir, root, {})); // construction may touch disk
  const server = app.listen(0);
  const names = ['readdirSync', 'existsSync', 'readFileSync', 'statSync'];
  const saved = Object.fromEntries(names.map((n) => [n, fs[n]]));
  try {
    for (const n of names) fs[n] = () => { throw new Error(`synchronous ${n} on a loop listing route`); };
    const base = `http://127.0.0.1:${server.address().port}/api/ralph-loops`;
    const flat = await fetch(`${base}/`);
    const grouped = await fetch(`${base}/grouped`);
    for (const n of names) fs[n] = saved[n];
    assert.equal(flat.status, 200);
    assert.equal(grouped.status, 200);
  } finally {
    for (const n of names) fs[n] = saved[n];
    await new Promise((r) => server.close(r));
  }
});

// --- the grouped topic's watch scope -----------------------------------------
// It watched all of WORKFLOWS/ (6,903 files live, many inside per-branch .git
// repos), so every git operation and every log line a running loop wrote
// recomputed the whole listing.

import { StreamHub } from '../scripts/dashboard/server/lib/stream-hub.js';
import { WORKFLOWS_WATCH_IGNORED } from '../scripts/dashboard/server/routes/orchestration/ralph-loops.js';

const workflowsIgnores = (p) => WORKFLOWS_WATCH_IGNORED.some((re) => re.test(p));

test('the grouped topic ignores .git, node_modules, logs and jsonl under WORKFLOWS/', () => {
  for (const p of [
    'E:/D/WORKFLOWS/wf/branches/b1/.git',
    'E:\\D\\WORKFLOWS\\wf\\branches\\b1\\.git\\index',
    'E:/D/WORKFLOWS/wf/branches/b1/node_modules/x/y.js',
    'E:/D/WORKFLOWS/wf/branches/b1/ralph-loop.log',
    'E:/D/WORKFLOWS/wf/branches/b1/history/iter-3.jsonl',
  ]) assert.ok(workflowsIgnores(p), `should ignore ${p}`);
  for (const p of [
    'E:/D/WORKFLOWS/wf/workflow.json',
    'E:/D/WORKFLOWS/wf/workflow-state.json',
    'E:/D/WORKFLOWS/wf/branches/b1/ralph-loop.json',
    'E:/D/WORKFLOWS/wf/branches/b1/prd.md',
    'E:/D/WORKFLOWS/wf/branches/b1/progress.md',
    'E:/D/WORKFLOWS/wf/branches/b1/.last-critique.md',
    'E:/D/WORKFLOWS/wf/branches/git-notes.md',
  ]) assert.ok(!workflowsIgnores(p), `should keep ${p}`);
});

test('the grouped topic watches through that ignore list', () => {
  const { root, configDir } = fixture();
  const hub = new StreamHub();
  ralphLoopsRouter(configDir, root, { hub });
  assert.equal(hub.optionsFor('ralph-loops-grouped').ignored, WORKFLOWS_WATCH_IGNORED);
});

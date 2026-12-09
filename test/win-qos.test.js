import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TTSService } from '../scripts/dashboard/server/lib/tts-service.js';
import { applyHighQos } from '../scripts/dashboard/server/lib/win-qos.js';

const LIB = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'dashboard', 'server', 'lib');
const WIN_QOS_PY = path.join(LIB, 'win_qos.py');
const isWin = process.platform === 'win32';

function silence(fn) {
  const log = console.log; const err = console.error;
  const lines = [];
  console.log = (...a) => lines.push(['log', a.join(' ')]);
  console.error = (...a) => lines.push(['error', a.join(' ')]);
  return fn(lines).finally(() => { console.log = log; console.error = err; });
}

test('TTSService applies QoS to the child pid on first spawn and on respawn; failure is logged, not thrown', async () => {
  const applied = [];
  let fail = false;
  const svc = new TTSService({ applyQos: async (pid) => { applied.push(pid); if (fail) throw new Error('boom'); return true; } });
  svc._callOnce = () => Promise.resolve({});
  await silence(async (lines) => {
    const first = svc._spawnWorker(0);
    svc._workers = [first];
    try {
      await new Promise((r) => setImmediate(r));
      assert.deepEqual(applied, [first.worker.pid], 'applier called with the first child pid');
      assert.ok(lines.some(([k, m]) => k === 'log' && m === `[TTS] worker ${first.worker.pid} high QoS (power throttling off)`));

      fail = true;
      first.worker.kill('SIGKILL');
      await once(first.worker, 'exit'); // exit handler respawns slot 0
      const second = svc._workers[0];
      assert.notEqual(second, first, 'slot was respawned');
      await new Promise((r) => setImmediate(r));
      assert.deepEqual(applied, [first.worker.pid, second.worker.pid], 'applier called again for the respawned child');
      await new Promise((r) => setTimeout(r, 20));
      assert.ok(lines.some(([k, m]) => k === 'error' && m.includes(`worker ${second.worker.pid} high QoS FAILED`) && m.includes('boom')), 'failure logged loudly');
      svc._shutdown = true;
      second.worker.kill('SIGKILL');
    } finally {
      svc._shutdown = true;
      for (const w of svc._workers) { try { w.worker.kill('SIGKILL'); } catch { /* dead */ } }
    }
  });
});

test('win_qos.py: CLI on a throwaway process sets EXECUTION_SPEED control bit with state clear (read back)', { skip: !isWin }, async () => {
  const child = spawn('python', ['-X', 'utf8', '-c', 'import time; time.sleep(60)'], { stdio: 'ignore', windowsHide: true });
  await once(child, 'spawn');
  try {
    const applied = await applyHighQos(child.pid);
    assert.equal(applied, true);
    const q = await new Promise((resolve, reject) => {
      const p = spawn('python', ['-X', 'utf8', '-c',
        `import sys; sys.path.insert(0, r'${LIB}'); import win_qos; print(win_qos.query_qos(${child.pid}))`], { stdio: ['ignore', 'pipe', 'pipe'] });
      let out = ''; let err = '';
      p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { err += d; });
      p.on('close', (c) => (c === 0 ? resolve(out.trim()) : reject(new Error(err))));
    });
    assert.equal(q, '(1, 0)', 'ControlMask has EXECUTION_SPEED, StateMask clear');
  } finally {
    child.kill('SIGKILL');
  }
});

test('win_qos.py: self call inside a throwaway python reads back as set', { skip: !isWin }, async () => {
  const code = `import sys; sys.path.insert(0, r'${LIB}'); import win_qos; print(win_qos.set_high_qos()); print(win_qos.query_qos())`;
  const out = await new Promise((resolve, reject) => {
    const p = spawn('python', ['-X', 'utf8', '-c', code], { stdio: ['ignore', 'pipe', 'pipe'] });
    let o = ''; let e = '';
    p.stdout.on('data', (d) => { o += d; }); p.stderr.on('data', (d) => { e += d; });
    p.on('close', (c) => (c === 0 ? resolve(o.trim().split(/\r?\n/)) : reject(new Error(e))));
  });
  assert.deepEqual(out, ['True', '(1, 0)']);
});

test('win_qos.py CLI fails loudly with non-zero exit and stderr on a dead pid', { skip: !isWin }, async () => {
  await assert.rejects(applyHighQos(999999), /win_qos: .*OpenProcess/);
});

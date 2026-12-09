/**
 * Live smoke for the file drop / upload / zip work (docs/plans/2026-07-28-...).
 *
 * Spawns the REAL dashboard against a THROWAWAY data root on a spare port and
 * drives the real HTTP routes. It never touches the machine's data root: the
 * repo lost ~662MB of user downloads on 2026-07-27 by writing into a live
 * DATA_ROOT whose retention sweep was running, so this harness seeds its own.
 *
 * Usage:  node test/manual/file-drop-live-smoke.mjs
 * Exits non-zero on the first failed check and prints every check either way.
 */
import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PORT = Number(process.env.SMOKE_PORT || 3987);
const BASE = `http://127.0.0.1:${PORT}/api`;

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-smoke-data-'));
const wsRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-smoke-ws-'));

const results = [];
let failed = 0;

function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  -- ' + detail : ''}`);
}

function form(fields) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) {
    if (Array.isArray(v)) for (const item of v) fd.append(k, item.blob, item.name);
    else fd.append(k, v);
  }
  return fd;
}

const blob = (text) => new Blob([text], { type: 'text/plain' });

async function waitForServer(child, timeoutMs = 60000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const res = await fetch(`${BASE}/status`);
      if (res.ok) return true;
    } catch { /* not up yet */ }
    if (child.exitCode !== null) throw new Error(`server exited early with code ${child.exitCode}`);
    await new Promise(r => setTimeout(r, 500));
  }
  throw new Error('server did not come up within timeout');
}

const child = spawn(process.execPath, [path.join(CODE_ROOT, 'scripts', 'dashboard', 'server', 'index.js')], {
  cwd: CODE_ROOT,
  env: { ...process.env, EXSECAI_DATA_DIR: dataRoot, PORT: String(PORT), NODE_ENV: 'test' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
child.stdout.on('data', d => { serverLog += d.toString(); });
child.stderr.on('data', d => { serverLog += d.toString(); });

function cleanup() {
  try { child.kill(); } catch { /* already gone */ }
  fs.rmSync(dataRoot, { recursive: true, force: true });
  fs.rmSync(wsRoot, { recursive: true, force: true });
}

try {
  await waitForServer(child);
  console.log(`server up on ${PORT}, data root ${dataRoot}\n`);

  // --- B6: main chat drop target. The project route writes relative to
  // DATA_ROOT, and UPLOADS must already be seeded by ensure-workspace.
  check('UPLOADS seeded on a fresh data root', fs.existsSync(path.join(dataRoot, 'UPLOADS')));

  let res = await fetch(`${BASE}/files/upload`, {
    method: 'POST',
    body: form({ path: 'UPLOADS', files: [{ blob: blob('main chat drop'), name: 'note.txt' }] }),
  });
  let body = await res.json();
  check('project upload into UPLOADS returns 201', res.status === 201, `got ${res.status} ${JSON.stringify(body)}`);
  check('the bytes are on disk under UPLOADS',
    fs.existsSync(path.join(dataRoot, 'UPLOADS', 'note.txt'))
    && fs.readFileSync(path.join(dataRoot, 'UPLOADS', 'note.txt'), 'utf8') === 'main chat drop');

  // --- A: workspace upload into a nested folder.
  fs.mkdirSync(path.join(wsRoot, 'data'), { recursive: true });
  res = await fetch(`${BASE}/workspaces`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'smoke-ws', directory: wsRoot }),
  });
  const ws = await res.json();
  check('workspace created', res.ok && !!ws.id, `got ${res.status} ${JSON.stringify(ws)}`);

  res = await fetch(`${BASE}/workspaces/${ws.id}/files/upload`, {
    method: 'POST',
    body: form({ path: 'data', files: [{ blob: blob('sales rows'), name: 'sales.csv' }] }),
  });
  body = await res.json();
  check('workspace upload into a nested folder returns 201', res.status === 201, `got ${res.status} ${JSON.stringify(body)}`);
  check('workspace file landed in the target folder',
    fs.readFileSync(path.join(wsRoot, 'data', 'sales.csv'), 'utf8') === 'sales rows');

  // A3: collision never overwrites.
  res = await fetch(`${BASE}/workspaces/${ws.id}/files/upload`, {
    method: 'POST',
    body: form({ path: 'data', files: [{ blob: blob('second drop'), name: 'sales.csv' }] }),
  });
  await res.json();
  check('collision produced "sales (1).csv"', fs.existsSync(path.join(wsRoot, 'data', 'sales (1).csv')));
  check('the original file was not overwritten',
    fs.readFileSync(path.join(wsRoot, 'data', 'sales.csv'), 'utf8') === 'sales rows');

  // B4: a type the old chat path silently dropped.
  res = await fetch(`${BASE}/workspaces/${ws.id}/files/upload`, {
    method: 'POST',
    body: form({ path: 'data', files: [{ blob: new Blob([Buffer.from([0x50, 0x4b, 3, 4, 0, 0])], { type: 'application/zip' }), name: 'archive.zip' }] }),
  });
  check('a .zip uploads (the old chat path skipped it silently)', res.status === 201, `got ${res.status}`);

  // A2: traversal.
  res = await fetch(`${BASE}/workspaces/${ws.id}/files/upload`, {
    method: 'POST',
    body: form({ path: '../..', files: [{ blob: blob('escape'), name: 'evil.txt' }] }),
  });
  check('traversal in the target dir is refused', res.status === 400, `got ${res.status}`);
  check('nothing was written outside the workspace root',
    !fs.existsSync(path.join(wsRoot, '..', 'evil.txt')));

  // C1: directory zip.
  res = await fetch(`${BASE}/workspaces/${ws.id}/files/download-zip?path=data`);
  const zipBuf = Buffer.from(await res.arrayBuffer());
  check('workspace folder zip streams 200', res.status === 200, `got ${res.status}`);
  check('zip has the local-file-header magic and real bytes',
    zipBuf.length > 100 && zipBuf.readUInt32LE(0) === 0x04034b50, `${zipBuf.length} bytes`);
  check('zip filename header is quoted and sane',
    /^attachment; filename="[^"]+\.zip"$/.test(res.headers.get('content-disposition') || ''),
    res.headers.get('content-disposition') || '(none)');

  res = await fetch(`${BASE}/files/download-zip?path=UPLOADS`);
  check('project folder zip streams 200', res.status === 200, `got ${res.status}`);

  // D: workflow context round trip.
  res = await fetch(`${BASE}/workflows`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'smoke-wf', description: 'file drop smoke' }),
  });
  const wf = await res.json();
  check('workflow created', res.ok && !!(wf.id || wf.workflow?.id), `got ${res.status} ${JSON.stringify(wf).slice(0, 200)}`);
  const wfId = wf.id || wf.workflow?.id;

  if (wfId) {
    res = await fetch(`${BASE}/workflows/${encodeURIComponent(wfId)}/context/upload`, {
      method: 'POST',
      body: form({ files: [{ blob: blob('the brief'), name: 'brief.txt' }] }),
    });
    body = await res.json();
    check('workflow context upload returns 201', res.status === 201, `got ${res.status} ${JSON.stringify(body)}`);

    res = await fetch(`${BASE}/workflows/${encodeURIComponent(wfId)}/context`);
    const list = await res.json();
    check('uploaded context file is listed', Array.isArray(list) && list.some(f => f.name === 'brief.txt'),
      JSON.stringify(list).slice(0, 200));

    res = await fetch(`${BASE}/workflows/${encodeURIComponent(wfId)}/context/download?path=brief.txt`);
    check('context file downloads its bytes', res.status === 200 && (await res.text()) === 'the brief');

    // D1: the traversal hole this task closed.
    res = await fetch(`${BASE}/workflows/${encodeURIComponent(wfId)}/context/upload`, {
      method: 'POST',
      body: form({ files: [{ blob: blob('pwn'), name: '../../../evil.js' }] }),
    });
    check('a traversing context filename is accepted only as a sanitized name', res.status === 201, `got ${res.status}`);
    check('no file escaped the workflow directory',
      !fs.existsSync(path.join(dataRoot, 'evil.js')) && !fs.existsSync(path.join(dataRoot, 'WORKFLOWS', 'evil.js')));

    res = await fetch(`${BASE}/workflows/${encodeURIComponent(wfId)}/context?path=brief.txt`, { method: 'DELETE' });
    check('context file deletes', res.ok, `got ${res.status}`);
  }
} catch (err) {
  check('harness ran to completion', false, err.message);
  console.log('\n--- server log tail ---\n' + serverLog.slice(-2000));
} finally {
  cleanup();
}

console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed === 0 ? 0 : 1);

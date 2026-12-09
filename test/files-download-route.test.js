import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_SCRIPT = path.join(__dirname, '..', 'scripts', 'dashboard', 'server', 'index.js');
const FIXTURE_REL = 'test/fixtures/html/test-file.txt';

describe('Files download route', () => {
  let server;
  let dataRoot;
  const port = 3100;

  before(async () => {
    // The test owns its data root. Inheriting the machine's EXSECAI_DATA_DIR
    // would point the file browser at whatever data root happens to be
    // configured, where this fixture does not exist. Copy (never move) the
    // fixture into a temp root and pin the child to it.
    dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'files-dl-root-'));
    const fixtureTarget = path.join(dataRoot, ...FIXTURE_REL.split('/'));
    fs.mkdirSync(path.dirname(fixtureTarget), { recursive: true });
    fs.copyFileSync(path.join(__dirname, '..', ...FIXTURE_REL.split('/')), fixtureTarget);

    server = spawn('node', [SERVER_SCRIPT], {
      env: { ...process.env, EXSECAI_DATA_DIR: dataRoot, PORT: String(port), HOST: '127.0.0.1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Server startup timeout')), 15000);
      let output = '';
      server.stdout.on('data', (data) => {
        output += data.toString();
        if (output.includes('running at')) {
          clearTimeout(timeout);
          resolve();
        }
      });
      server.stderr.on('data', (data) => {
        output += data.toString();
      });
      server.on('error', (err) => { clearTimeout(timeout); reject(err); });
      server.on('close', (code) => {
        if (code !== null && code !== 0) {
          clearTimeout(timeout);
          reject(new Error(`Server exited with code ${code}: ${output}`));
        }
      });
    });
  });

  after(async () => {
    // Wait for the child to EXIT before deleting its data root: on Windows kill()
    // is asynchronous and the server still holds MEMORY/whatsapp.db until then.
    if (server && server.exitCode === null && server.signalCode === null) {
      const exited = new Promise((resolve) => server.once('exit', resolve));
      server.kill();
      await exited;
    }
    if (dataRoot) fs.rmSync(dataRoot, { recursive: true, force: true });
  });

  it('downloads a text file as attachment with original filename', async () => {
    const filePath = FIXTURE_REL;
    const res = await fetch(`http://127.0.0.1:${port}/api/files/download?path=${encodeURIComponent(filePath)}`);

    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-disposition') || '', /attachment/i);
    assert.match(res.headers.get('content-disposition') || '', /test-file\.txt/);
    const body = await res.text();
    assert.equal(body.trim(), 'This is a test file for download testing.');
  });
});

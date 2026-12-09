import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'child_process';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_SCRIPT = path.join(__dirname, '..', 'scripts', 'dashboard', 'server', 'index.js');

describe('Server smoke tests', () => {
  let server;
  const port = 3099; // Non-standard port to avoid conflicts

  before(async () => {
    server = spawn('node', [SERVER_SCRIPT], {
      env: { ...process.env, PORT: String(port), HOST: '127.0.0.1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    // Wait for server to be ready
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

  after(() => {
    if (server && !server.killed) {
      server.kill();
    }
  });

  it('GET /api/status returns 200', async () => {
    const res = await fetch(`http://127.0.0.1:${port}/api/status`);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.ok(data && typeof data === 'object', 'status returns an object');
  });

  it('GET /api/tasks returns 200 with array', async () => {
    const res = await fetch(`http://127.0.0.1:${port}/api/tasks`);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.ok(Array.isArray(data));
  });

  it('GET /api/agents returns 200', async () => {
    const res = await fetch(`http://127.0.0.1:${port}/api/agents`);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.ok(Array.isArray(data));
  });
});

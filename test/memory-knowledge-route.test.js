/**
 * GET /api/memory/knowledge/:domain -- the Expert Page's Context panel.
 *
 * Three things are pinned here because each one is a way this endpoint could
 * quietly go wrong:
 *
 * 1. The listing returns metadata ONLY. `GET /api/memory` returns the full
 *    CONTENT of every file it lists; the live knowledge tree is far too large
 *    for that shape, so a `content` key appearing in a listing entry is a bug.
 * 2. Reads widen, writes DO NOT. `getAllowedFiles()` is shared by the read
 *    route and the PUT route, so a careless widening makes every knowledge file
 *    web-writable. Both directions are asserted on the SAME file.
 * 3. `knowledge/learnings.md` is an existing allowed file whose URL
 *    (`/api/memory/knowledge/learnings.md`) collides with `/knowledge/:domain`.
 *    It must still read as a file.
 *
 * The router factory is exercised directly with an injected temp memory dir --
 * no server spawn, no DATA_ROOT dependency.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import express from 'express';
import memoryRouter from '../scripts/dashboard/server/routes/content/memory.js';

const memoryDir = fs.mkdtempSync(path.join(os.tmpdir(), 'memory-knowledge-route-'));

// Static allowed files (the shared read/write list).
fs.writeFileSync(path.join(memoryDir, 'core.md'), '# core\n');
fs.mkdirSync(path.join(memoryDir, 'knowledge', 'personal'), { recursive: true });
fs.writeFileSync(path.join(memoryDir, 'knowledge', 'learnings.md'), '# learnings\n');

// One real domain folder: two files, one subdirectory that must not be listed.
const tradingDir = path.join(memoryDir, 'knowledge', 'trading');
fs.mkdirSync(path.join(tradingDir, 'archive'), { recursive: true });
fs.writeFileSync(path.join(tradingDir, 'playbook.md'), '# playbook\nentry rules\n');
fs.writeFileSync(path.join(tradingDir, 'sizing.json'), '{"risk": 1}\n');
fs.writeFileSync(path.join(tradingDir, 'archive', 'old.md'), '# old\n');

const app = express();
app.use(express.json());
app.use('/api/memory', memoryRouter(memoryDir));

const server = app.listen(0);
after(() => {
  server.close();
  fs.rmSync(memoryDir, { recursive: true, force: true });
});

/**
 * Raw http.request, NOT fetch. The WHATWG URL parser that fetch uses decodes
 * `%2e%2e` into a real double-dot segment and then COLLAPSES it, so
 * `/api/memory/knowledge/%2e%2e/core.md` leaves the client as
 * `/api/memory/core.md` and the traversal probe never reaches the server -- it
 * measured the client's normalizer and reported 200. node:http sends the
 * request-target verbatim.
 * @returns {Promise<{status:number, body:any}>}
 */
function req(method, urlPath, body) {
  const payload = body === undefined ? undefined : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const r = http.request(
      {
        host: '127.0.0.1',
        port: server.address().port,
        method,
        path: urlPath,
        headers: payload === undefined
          ? {}
          : { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) },
      },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (c) => { text += c; });
        res.on('end', () => {
          let parsed = null;
          try { parsed = JSON.parse(text); } catch { parsed = text; }
          resolve({ status: res.statusCode, body: parsed });
        });
      }
    );
    r.on('error', reject);
    if (payload !== undefined) r.write(payload);
    r.end();
  });
}

test('lists a real domain with names, sizes and mtimes only', async () => {
  const res = await req('GET', '/api/memory/knowledge/trading');
  assert.equal(res.status, 200);
  const body = res.body;

  assert.equal(body.domain, 'trading');
  assert.equal(body.exists, true);
  assert.equal(body.path, 'knowledge/trading');

  assert.deepEqual(body.files.map((f) => f.name), ['playbook.md', 'sizing.json']);

  const playbook = body.files.find((f) => f.name === 'playbook.md');
  assert.equal(playbook.path, 'knowledge/trading/playbook.md');
  assert.equal(playbook.type, 'markdown');
  assert.equal(playbook.size, fs.statSync(path.join(tradingDir, 'playbook.md')).size);
  assert.ok(!Number.isNaN(Date.parse(playbook.mtime)), 'mtime parses as a date');

  // The whole point of a separate endpoint: no file contents.
  for (const f of body.files) {
    assert.equal('content' in f, false, `entry ${f.name} must not carry content`);
  }
});

test('a subdirectory inside a domain is not listed as a file', async () => {
  const body = (await req('GET', '/api/memory/knowledge/trading')).body;
  assert.equal(body.files.some((f) => f.name === 'archive'), false);
});

test('a missing domain folder is a normal answer: exists false, empty list, status 200', async () => {
  const res = await req('GET', '/api/memory/knowledge/no-such-domain');
  assert.equal(res.status, 200);
  const body = res.body;
  assert.equal(body.exists, false);
  assert.deepEqual(body.files, []);
  assert.equal(body.path, 'knowledge/no-such-domain');
});

test('traversal in :domain is refused', async () => {
  // %2e%2e survives fetch/URL normalization; a literal ".." would be collapsed
  // by the client before the request is sent, so this is the real probe.
  const cases = [
    '/api/memory/knowledge/%2e%2e',
    '/api/memory/knowledge/%2e%2e%2f%2e%2e',
    '/api/memory/knowledge/%2e%2e%2fevolution',
    '/api/memory/knowledge/trading%5c%2e%2e',      // backslash separator
    '/api/memory/knowledge/C%3a%5cWindows',        // absolute windows path
    '/api/memory/knowledge/%2fetc%2fpasswd',       // absolute posix path
    // A bare colon carries no separator and no "..", so a deny-list waves it
    // through. On Windows `name:stream` is NTFS alternate-data-stream syntax and
    // fs reads the STREAM -- verified on this machine 2026-08-19. The rule is an
    // allow-list for exactly this reason.
    '/api/memory/knowledge/health%3aZone.Identifier',
    '/api/memory/knowledge/health%20',             // trailing space (Windows trims it)
    '/api/memory/knowledge/hea%2alth',             // wildcard
  ];
  for (const url of cases) {
    const res = await req('GET', url);
    assert.equal(res.status, 403, `${url} must be refused, got ${res.status}`);
    const body = res.body;
    assert.match(body.error, /domain/i);
  }
});

test('a knowledge file is READABLE through GET /api/memory/:file', async () => {
  const res = await req('GET', '/api/memory/knowledge/trading/playbook.md');
  assert.equal(res.status, 200);
  const body = res.body;
  assert.equal(body.name, 'knowledge/trading/playbook.md');
  assert.equal(body.type, 'markdown');
  assert.equal(body.content, '# playbook\nentry rules\n');
});

test('the SAME knowledge file is REFUSED on write', async () => {
  const before = fs.readFileSync(path.join(tradingDir, 'playbook.md'), 'utf8');
  const res = await req('PUT', '/api/memory/knowledge/trading/playbook.md', { content: 'overwritten' });
  assert.equal(res.status, 403);
  const body = res.body;
  assert.match(body.error, /not allowed/i);
  assert.equal(fs.readFileSync(path.join(tradingDir, 'playbook.md'), 'utf8'), before);
});

test('a knowledge read path containing .. is refused', async () => {
  const res = await req('GET', '/api/memory/knowledge/%2e%2e/core.md');
  assert.equal(res.status, 403);
});

test('a knowledge read may not descend below the domain folder', async () => {
  // archive/old.md is one level deeper than knowledge/<domain>/<file>.
  const res = await req('GET', '/api/memory/knowledge/trading/archive/old.md');
  assert.equal(res.status, 403);
});

test('reading a knowledge DIRECTORY is 404, not a 500 from EISDIR', async () => {
  const res = await req('GET', '/api/memory/knowledge/trading/archive');
  assert.equal(res.status, 404);
});

test('knowledge/learnings.md still reads as a FILE, not as a domain listing', async () => {
  const res = await req('GET', '/api/memory/knowledge/learnings.md');
  assert.equal(res.status, 200);
  const body = res.body;
  assert.equal(body.name, 'knowledge/learnings.md');
  assert.equal(body.content, '# learnings\n');
});

test('GET /api/memory is not bloated with knowledge-domain files', async () => {
  const res = await req('GET', '/api/memory');
  assert.equal(res.status, 200);
  const body = res.body;
  const names = body.map((f) => f.name);
  assert.ok(names.includes('core.md'));
  assert.ok(names.includes('knowledge/learnings.md'));
  assert.equal(names.includes('knowledge/trading/playbook.md'), false);
});

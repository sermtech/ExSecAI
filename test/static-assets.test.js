import { test, after } from 'node:test';
import { once } from 'node:events';
import assert from 'node:assert';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import express from 'express';
import { makeCompression } from '../scripts/dashboard/server/lib/compression.js';
import { makePrecompressedAssets, makePrecompressedVoiceFiles, staticOptions } from '../scripts/dashboard/server/lib/static-assets.js';

/**
 * Hashed /assets/ files go out pre-compressed and immutable, exactly one
 * encoding (compression() must not wrap an already-encoded body); other static
 * files keep express.static's defaults; nothing outside dist/assets is reachable
 * through the pre-compressed path.
 */

const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'static-assets-'));
fs.mkdirSync(path.join(dist, 'assets'));
const JS = 'export const x = "' + 'abc'.repeat(5000) + '";\n';
const INDEX = '<!doctype html><title>secret index</title>' + ' '.repeat(2000);
fs.writeFileSync(path.join(dist, 'assets', 'app-abc123.js'), JS);
fs.writeFileSync(path.join(dist, 'assets', 'app-abc123.js.br'), zlib.brotliCompressSync(JS));
fs.writeFileSync(path.join(dist, 'assets', 'app-abc123.js.gz'), zlib.gzipSync(JS));
fs.writeFileSync(path.join(dist, 'index.html'), INDEX);
fs.writeFileSync(path.join(dist, 'outside.js'), JS);
fs.writeFileSync(path.join(dist, 'outside.js.br'), zlib.brotliCompressSync(JS));
const WASM = Buffer.concat([Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]), Buffer.alloc(6000, 7)]);
const VOICE = { '/ort/rt.wasm': WASM, '/models/kws/pack.data': Buffer.alloc(5000, 3), '/silero_vad_v5.onnx': Buffer.alloc(4000, 9) };
for (const [p, body] of Object.entries(VOICE)) {
  fs.mkdirSync(path.dirname(path.join(dist, p)), { recursive: true });
  fs.writeFileSync(path.join(dist, p), body);
  fs.writeFileSync(path.join(dist, p) + '.br', zlib.brotliCompressSync(body));
}
// A root file NOT on the voice list, with a .br beside it that must never be served.
fs.writeFileSync(path.join(dist, 'other.bin'), Buffer.alloc(3000, 1));
fs.writeFileSync(path.join(dist, 'other.bin.br'), zlib.brotliCompressSync(Buffer.from('WRONG')));

const app = express();
app.use(makeCompression());
app.use((req, res, next) => { res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp'); next(); });
app.use('/assets', makePrecompressedAssets(dist));
app.use(makePrecompressedVoiceFiles(dist));
app.use(express.static(dist, staticOptions(dist)));
// IPv4 only (root AGENTS.md); the port is read once the socket is bound.
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const port = server.address().port;
// Windows can hold a just-written file for a moment (antivirus, indexer): retry the cleanup.
after(() => { server.close(); fs.rmSync(dist, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });

// Raw http so the client never decodes behind our back and the path is not normalised.
function get(rawPath, headers = {}, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: rawPath, method, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end();
  });
}

const IMMUTABLE = 'public, max-age=31536000, immutable';

const encodingCases = [
  { name: 'a br client gets the brotli copy', accept: 'br, gzip', encoding: 'br', decode: zlib.brotliDecompressSync },
  { name: 'a gzip-only client gets the gzip copy', accept: 'gzip', encoding: 'gzip', decode: zlib.gunzipSync },
  { name: 'br with q=0 is refused and gzip is served', accept: 'br;q=0, gzip', encoding: 'gzip', decode: zlib.gunzipSync },
  { name: 'an identity client gets the original bytes', accept: 'identity', encoding: undefined, decode: (b) => b },
];
for (const c of encodingCases) {
  test(c.name, async () => {
    const res = await get('/assets/app-abc123.js', { 'Accept-Encoding': c.accept });
    assert.equal(res.status, 200);
    assert.equal(res.headers['content-encoding'], c.encoding, 'exactly the one expected encoding');
    assert.match(res.headers['content-type'], /javascript/);
    assert.equal(res.headers['cache-control'], IMMUTABLE);
    assert.equal(res.headers['cross-origin-embedder-policy'], 'require-corp');
    assert.equal(c.decode(res.body).toString(), JS);
  });
}

test('a br response varies on Accept-Encoding', async () => {
  const res = await get('/assets/app-abc123.js', { 'Accept-Encoding': 'br' });
  assert.match(res.headers.vary, /Accept-Encoding/i);
});

test('HEAD on a br asset answers headers with no body', async () => {
  const res = await get('/assets/app-abc123.js', { 'Accept-Encoding': 'br' }, 'HEAD');
  assert.equal(res.status, 200);
  assert.equal(res.headers['content-encoding'], 'br');
  assert.equal(res.body.length, 0);
});

test('a Range request is answered 206 from the raw file', async () => {
  const res = await get('/assets/app-abc123.js', { 'Accept-Encoding': 'br', Range: 'bytes=0-9' });
  assert.equal(res.status, 206);
  assert.equal(res.headers['content-encoding'], undefined);
  assert.equal(res.body.toString(), JS.slice(0, 10));
});

test('index.html is not immutable', async () => {
  const res = await get('/index.html', { 'Accept-Encoding': 'identity' });
  assert.equal(res.status, 200);
  assert.doesNotMatch(res.headers['cache-control'], /immutable/);
});

// express.static may legitimately resolve a normalised path inside dist (same as
// GET /outside.js); what must never happen is the /assets/ fast path (immutable
// pre-compressed copy) reaching a file outside dist/assets.
for (const p of ['/assets/..%2foutside.js', '/assets/../outside.js', '/assets/%2e%2e/outside.js', '/assets/..%5coutside.js', '/assets/%00']) {
  test('traversal path ' + p + ' gets no immutable pre-compressed copy from outside assets', async () => {
    const res = await get(p, { 'Accept-Encoding': 'br' });
    assert.doesNotMatch(String(res.headers['cache-control']), /immutable/);
  });
}

for (const [p, body] of Object.entries(VOICE)) {
  test('voice file ' + p + ' goes out pre-compressed with the revalidating cache and its own type', async () => {
    const plain = await get(p, { 'Accept-Encoding': 'identity' });
    const res = await get(p, { 'Accept-Encoding': 'br, gzip' });
    assert.equal(res.status, 200);
    assert.equal(res.headers['content-encoding'], 'br');
    assert.equal(res.headers['content-type'], plain.headers['content-type'], 'same type express.static gives');
    assert.equal(res.headers['cache-control'], 'public, max-age=0');
    assert.match(res.headers.vary, /Accept-Encoding/i);
    assert.deepEqual(zlib.brotliDecompressSync(res.body), body);
    assert.deepEqual(plain.body, body);
  });
}

test('a root file not on the voice list is never served from its .br copy', async () => {
  const res = await get('/other.bin', { 'Accept-Encoding': 'br' });
  assert.equal(res.status, 200);
  const body = res.headers['content-encoding'] === 'br' ? zlib.brotliDecompressSync(res.body) : res.body;
  assert.deepEqual(body, Buffer.alloc(3000, 1));
});

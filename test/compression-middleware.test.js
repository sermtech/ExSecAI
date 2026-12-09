import { test, after } from 'node:test';
import assert from 'node:assert';
import express from 'express';
import { makeCompression } from '../scripts/dashboard/server/lib/compression.js';

/**
 * Compression must shrink ordinary responses WITHOUT touching Server-Sent
 * Events. compression() buffers, so applying it to text/event-stream delays or
 * swallows pushes -- which would break the multiplexed stream that was just
 * introduced to fix page-load queuing. The SSE test below is the one that
 * matters; the gzip test only proves the middleware is on at all.
 */

const app = express();
app.use(makeCompression());

// Compressible and comfortably over the 1KB default threshold.
const BIG = 'x'.repeat(50_000);
app.get('/big.js', (req, res) => {
  res.setHeader('Content-Type', 'application/javascript');
  res.end(BIG);
});
app.get('/api/thing', (req, res) => res.json({ items: Array.from({ length: 2000 }, (_, i) => ({ i, name: 'item ' + i })) }));
app.get('/api/stream', (req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  res.write('event: tasks\ndata: {"first":true}\n\n');
  setTimeout(() => res.write('event: tasks\ndata: {"second":true}\n\n'), 150);
});

const server = app.listen(0);
const base = () => `http://127.0.0.1:${server.address().port}`;
after(() => server.close());

test('a large static asset is compressed', async () => {
  const res = await fetch(`${base()}/big.js`, { headers: { 'Accept-Encoding': 'gzip' } });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-encoding'), 'gzip');
  assert.equal(await res.text(), BIG, 'body must survive the round trip intact');
});

test('a JSON API response is compressed', async () => {
  const res = await fetch(`${base()}/api/thing`, { headers: { 'Accept-Encoding': 'gzip' } });
  assert.equal(res.headers.get('content-encoding'), 'gzip');
  const body = await res.json();
  assert.equal(body.items.length, 2000);
});

test('a client that does not ask for gzip still gets a correct body', async () => {
  const res = await fetch(`${base()}/big.js`, { headers: { 'Accept-Encoding': 'identity' } });
  assert.equal(res.headers.get('content-encoding'), null);
  assert.equal(await res.text(), BIG);
});

test('SSE is NOT compressed, and events arrive as they are written', async () => {
  const res = await fetch(`${base()}/api/stream`, { headers: { 'Accept-Encoding': 'gzip' } });
  assert.equal(res.headers.get('content-encoding'), null,
    'compressing text/event-stream buffers pushes and breaks live streaming');

  // The decisive part: the first event must arrive BEFORE the second is even
  // written. A buffering middleware would hold both until the response ended.
  const reader = res.body.getReader();
  const started = Date.now();
  const first = new TextDecoder().decode((await reader.read()).value);
  const elapsed = Date.now() - started;

  assert.match(first, /event: tasks/);
  assert.match(first, /"first":true/);
  assert.ok(elapsed < 120, `first event took ${elapsed}ms; it should arrive immediately, not be buffered`);
  await reader.cancel();
});

import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import express from 'express';
import voiceRouter from '../scripts/dashboard/server/routes/content/voice.js';
import { createVoiceConfigCache } from '../scripts/dashboard/server/lib/voice-config-cache.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-cache-'));
const cache = createVoiceConfigCache(dir);
const app = express();
app.use(express.json());
app.use('/api/voice', voiceRouter(dir, { voiceConfigCache: cache }));
const server = app.listen(0);
after(() => { server.close(); cache.close(); });

test('after the voice settings route saves, the next get() returns the new value', async () => {
  assert.equal(cache.get().output.enabled, false);
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/voice`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ output: { enabled: true } }),
  });
  assert.equal(res.status, 200);
  assert.equal(cache.get().output.enabled, true);
});

test('a voice.json rewritten by another process is seen once the watch event lands', async () => {
  const other = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-cache-ext-'));
  let reads = 0;
  const c = createVoiceConfigCache(other, {
    read: (d) => { reads++; return JSON.parse(fs.readFileSync(path.join(d, 'voice.json'), 'utf8')); },
  });
  try {
    fs.writeFileSync(path.join(other, 'voice.json'), JSON.stringify({ n: 1 }));
    assert.equal(c.get().n, 1);
    assert.equal(c.get().n, 1);
    assert.equal(reads, 1, 'the second get() is served from memory');
    // The watch event arrives asynchronously: wait for it, bounded.
    fs.writeFileSync(path.join(other, 'voice.json'), JSON.stringify({ n: 2 }));
    const deadline = Date.now() + 5000;
    while (c.get().n !== 2 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.equal(c.get().n, 2);
  } finally {
    c.close();
  }
});

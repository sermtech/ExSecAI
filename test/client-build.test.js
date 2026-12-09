/**
 * The `build` stream topic: which client bundle the server is serving now.
 *
 * A tab keeps running the JavaScript it loaded, across a server restart and a
 * rebuild, and reconnects silently. On 2026-10-15 such a tab sent prompts the
 * restarted server refused ("Prompt names no chat"), and nothing had told it it
 * was out of date. The client compares this id with the one compiled into it.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { readClientBuild, clientBuildDescriptor, BUILD_ID_FILE } from '../scripts/dashboard/server/lib/client-build.js';
import { createSnapshotSource } from '../scripts/dashboard/server/lib/snapshot-sse.js';
import { descriptorOptions } from '../scripts/dashboard/server/lib/stream-hub.js';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function tempDist(content) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'client-build-'));
  if (content !== undefined) fs.writeFileSync(path.join(dir, BUILD_ID_FILE), content);
  return dir;
}

test('readClientBuild returns the id the build wrote', async () => {
  const dist = tempDist(JSON.stringify({ buildId: 'abc-123' }));
  assert.deepEqual(await readClientBuild(dist), { buildId: 'abc-123' });
});

test('readClientBuild refuses a dist with no build id, naming the file', async () => {
  const dist = tempDist();
  await assert.rejects(readClientBuild(dist), (err) => err.message.includes(BUILD_ID_FILE));
});

test('readClientBuild refuses a build id file without a usable id', async () => {
  const dist = tempDist(JSON.stringify({ buildId: '' }));
  await assert.rejects(readClientBuild(dist), /buildId/);
});

test('a rebuild (file deleted, then written with a new id) pushes the new id', async () => {
  const dist = tempDist(JSON.stringify({ buildId: 'old' }));
  const seen = [];
  const source = createSnapshotSource(descriptorOptions(clientBuildDescriptor(dist), undefined), {
    onSnapshot: (p) => seen.push(p.buildId),
    onError: () => {},
  });
  source.start();
  try {
    await wait(300); // the watcher is attached after a lazy import
    // What `vite build` does: empty the out dir, then write the new files.
    fs.unlinkSync(path.join(dist, BUILD_ID_FILE));
    await wait(100);
    fs.writeFileSync(path.join(dist, BUILD_ID_FILE), JSON.stringify({ buildId: 'new' }));
    for (let i = 0; i < 50 && seen.at(-1) !== 'new'; i++) await wait(100);
  } finally {
    source.close();
  }
  assert.equal(seen[0], 'old');
  assert.equal(seen.at(-1), 'new');
});

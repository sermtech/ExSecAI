// scripts/install-pocket-tts.js: the pinned binary is installed only if its
// SHA256 matches the pin. The full download is proved by running the script
// into a temp dir (P7 in docs/plans/2026-10-29-pocket-tts-rust-engine.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { sha256File, assertSha256 } from '../scripts/install-pocket-tts.js';

test('sha256File hashes a file, and assertSha256 refuses a mismatch naming both hashes', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pin-'));
  try {
    const file = path.join(dir, 'asset.zip');
    await fs.writeFile(file, 'not really a zip');
    const expected = crypto.createHash('sha256').update('not really a zip').digest('hex');
    assert.equal(await sha256File(file), expected);
    await assertSha256(file, expected);
    await assert.rejects(assertSha256(file, '0'.repeat(64)), (e) =>
      e.message.includes(expected) && e.message.includes('0'.repeat(64)) && /refus/i.test(e.message));
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('flags without a value are recognised (--skip-weights)', async () => {
  const { parseArgs } = await import('../scripts/install-pocket-tts.js');
  assert.equal(parseArgs(['--skip-weights']).skipWeights, true);
  assert.equal(parseArgs([]).skipWeights, false);
  assert.deepEqual(parseArgs(['--languages=english,portuguese']).languages, ['english', 'portuguese']);
});

// ---- weights: every file the pinned binary may load, fetched into the HF cache
// up front, so starting a pocket server never needs the network (2026-10-30: a
// start whose gated load failed fell back to an UNCACHED ungated model, the
// network was refused, and speech died behind the start breaker).

const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');
const gitOid = (b) => crypto.createHash('sha1').update(Buffer.concat([Buffer.from(`blob ${b.length}\0`), b])).digest('hex');

test('pocketWeightFiles lists gated + ungated model, tokenizer and every voice for a language', async () => {
  const { pocketWeightFiles } = await import('../scripts/install-pocket-tts.js');
  const files = pocketWeightFiles(['english']);
  const has = (repo, p, rev) => files.some((f) => f.repo === repo && f.path === p && f.rev === rev);
  assert.ok(has('kyutai/pocket-tts', 'languages/english/model.safetensors', 'db04f0e653473e5c7333c69686ac92b7460b0c1d'));
  assert.ok(has('kyutai/pocket-tts-without-voice-cloning', 'languages/english/model.safetensors', 'a7056f505a4a8ca72d8b5fb1440071d6f1a35739'));
  assert.ok(has('kyutai/pocket-tts-without-voice-cloning', 'languages/english/tokenizer.json', '00eac05ed3d16bdc3f6b5d598874019c34a89214'));
  assert.ok(has('kyutai/pocket-tts-without-voice-cloning', 'languages/english/embeddings/alba.safetensors', 'a3055dcb533cf2ec90458008a01e7cef550bae2a'));
  assert.equal(files.filter((f) => f.path.includes('/embeddings/')).length, 27);
  assert.throws(() => pocketWeightFiles(['klingon']), /klingon/);
});

/** A fake hub: paths-info answers sizes and hashes, resolve answers bytes. */
function fakeHub(content, { corrupt = false } = {}) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url, auth: init.headers?.Authorization });
    if (url.includes('/paths-info/')) {
      const { paths } = JSON.parse(init.body);
      return new Response(JSON.stringify(paths.map((p) => {
        const b = Buffer.from(content[p]);
        return p.endsWith('.safetensors')
          ? { type: 'file', path: p, size: b.length, oid: 'x', lfs: { oid: sha256(b), size: b.length } }
          : { type: 'file', path: p, size: b.length, oid: gitOid(b) };
      })));
    }
    const p = decodeURIComponent(url.split('/resolve/')[1].split('/').slice(1).join('/'));
    return new Response(corrupt ? `${content[p]}!` : content[p]);
  };
  return { fetchImpl, calls };
}

test('prefetchWeights downloads a missing file, verifies it, and skips present files without the network', async () => {
  const { prefetchWeights } = await import('../scripts/install-pocket-tts.js');
  const cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hfcache-'));
  try {
    const files = [
      { repo: 'kyutai/pocket-tts', rev: 'r1', path: 'languages/english/model.safetensors', gated: true },
      { repo: 'kyutai/tts-voices', rev: 'r2', path: 'alba-mackenna/casual.wav', ref: 'main' },
      { repo: 'kyutai/tts-voices', rev: 'r2', path: 'tok.json' },
    ];
    const hub = fakeHub({ 'languages/english/model.safetensors': 'weights', 'alba-mackenna/casual.wav': 'wav', 'tok.json': '{}' });
    const first = await prefetchWeights({ files, cacheDir, token: 'hf_x', fetchImpl: hub.fetchImpl });
    assert.equal(first.downloaded, 3);
    const snap = path.join(cacheDir, 'models--kyutai--pocket-tts', 'snapshots', 'r1', 'languages', 'english', 'model.safetensors');
    assert.equal(await fs.readFile(snap, 'utf8'), 'weights');
    assert.equal(await fs.readFile(path.join(cacheDir, 'models--kyutai--tts-voices', 'refs', 'main'), 'utf8'), 'r2');
    assert.ok(hub.calls.some((c) => c.auth === 'Bearer hf_x'), 'the gated repo is asked with the token');

    const again = fakeHub({});
    const second = await prefetchWeights({ files, cacheDir, token: 'hf_x', fetchImpl: again.fetchImpl });
    assert.deepEqual([second.downloaded, second.present, again.calls.length], [0, 3, 0]);
  } finally {
    await fs.rm(cacheDir, { recursive: true, force: true });
  }
});

test('prefetchWeights refuses a file whose hash is wrong and leaves nothing in the cache', async () => {
  const { prefetchWeights } = await import('../scripts/install-pocket-tts.js');
  const cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hfcache-'));
  try {
    const files = [{ repo: 'kyutai/x', rev: 'r1', path: 'm.safetensors' }];
    const hub = fakeHub({ 'm.safetensors': 'weights' }, { corrupt: true });
    await assert.rejects(prefetchWeights({ files, cacheDir, token: null, fetchImpl: hub.fetchImpl }), /m\.safetensors/);
    const dir = path.join(cacheDir, 'models--kyutai--x', 'snapshots', 'r1');
    assert.deepEqual(await fs.readdir(dir).catch(() => []), []);
  } finally {
    await fs.rm(cacheDir, { recursive: true, force: true });
  }
});

test('a gated file with no Hugging Face token fails before any download, naming the repo', async () => {
  const { prefetchWeights } = await import('../scripts/install-pocket-tts.js');
  const hub = fakeHub({});
  await assert.rejects(
    prefetchWeights({ files: [{ repo: 'kyutai/pocket-tts', rev: 'r', path: 'a', gated: true }], cacheDir: os.tmpdir(), token: null, fetchImpl: hub.fetchImpl }),
    /token.*kyutai\/pocket-tts|kyutai\/pocket-tts.*token/i);
  assert.equal(hub.calls.length, 0);
});

test('hfHubCacheDir follows HF_HUB_CACHE, then HF_HOME, then the home default', async () => {
  const { hfHubCacheDir } = await import('../scripts/dashboard/server/lib/tts/engines/pocket/hf-cache.js');
  assert.equal(hfHubCacheDir({ HF_HUB_CACHE: 'X:/c', HF_HOME: 'Y:/h' }, 'Z:/u'), 'X:/c');
  assert.equal(hfHubCacheDir({ HF_HOME: 'Y:/h' }, 'Z:/u'), path.join('Y:/h', 'hub'));
  assert.equal(hfHubCacheDir({}, 'Z:/u'), path.join('Z:/u', '.cache', 'huggingface', 'hub'));
});

test('languages default to every model the app can start', async () => {
  const { parseArgs } = await import('../scripts/install-pocket-tts.js');
  const { POCKET_MODEL_IDS } = await import('../scripts/core/tts-engines.js');
  assert.deepEqual(parseArgs([]).languages, [...POCKET_MODEL_IDS]);
});

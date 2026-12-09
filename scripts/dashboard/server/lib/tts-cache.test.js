/**
 * Tests for the LRU TTS audio cache.
 * Run with: node scripts/dashboard/server/lib/tts-cache.test.js
 *
 * Keeps zero test dependencies to match the rest of this codebase (the project
 * has no root-level test runner). Assertions use node:assert.
 */

import assert from 'node:assert/strict';
import { TTSCache } from './tts-cache.js';

function makeChunks(totalBytes) {
  return [
    {
      audio: Buffer.alloc(totalBytes),
      sampleRate: 24000,
      sentenceIndex: 1,
      text: 'hello',
      isFinal: false,
    },
  ];
}

function test(name, fn) {
  try {
    fn();
    console.log(`ok - ${name}`);
  } catch (err) {
    console.error(`FAIL - ${name}`);
    console.error(err && err.stack ? err.stack : err);
    process.exitCode = 1;
  }
}

test('keyFor is deterministic and sensitive to engine/voice/speed', () => {
  const k1 = TTSCache.keyFor('kokoro', 'hello world', 'af_heart', 1);
  const k2 = TTSCache.keyFor('kokoro', 'hello world', 'af_heart', 1);
  const k3 = TTSCache.keyFor('kokoro', 'hello world', 'af_bella', 1);
  const k4 = TTSCache.keyFor('kokoro', 'hello world', 'af_heart', 1.25);
  const k5 = TTSCache.keyFor('kokoro', 'hello world!', 'af_heart', 1);
  // Same text, voice id and speed on another engine is different audio.
  const k6 = TTSCache.keyFor('pocket', 'hello world', 'af_heart', 1);
  assert.equal(k1, k2);
  assert.notEqual(k1, k3);
  assert.notEqual(k1, k4);
  assert.notEqual(k1, k5);
  assert.notEqual(k1, k6);
});

test('miss increments miss counter; hit increments hit counter', () => {
  const cache = new TTSCache({ maxBytes: 1024 });
  assert.equal(cache.get('abc'), null);
  cache.set('abc', makeChunks(16));
  const got = cache.get('abc');
  assert.ok(got);
  assert.equal(got.length, 1);
  const s = cache.stats();
  assert.equal(s.hits, 1);
  assert.equal(s.misses, 1);
  assert.equal(s.count, 1);
});

test('set overwrites existing entry and adjusts total bytes', () => {
  const cache = new TTSCache({ maxBytes: 1024 });
  cache.set('k', makeChunks(200));
  cache.set('k', makeChunks(50));
  const s = cache.stats();
  assert.equal(s.size, 50);
  assert.equal(s.count, 1);
});

test('LRU eviction: oldest entry is dropped when over budget', () => {
  const cache = new TTSCache({ maxBytes: 300 });
  cache.set('a', makeChunks(100));
  cache.set('b', makeChunks(100));
  cache.set('c', makeChunks(100));
  // All three fit exactly. Now push a fourth.
  cache.set('d', makeChunks(100));
  // 'a' is the oldest and should be evicted.
  assert.equal(cache.get('a'), null);
  assert.ok(cache.get('b'));
  assert.ok(cache.get('c'));
  assert.ok(cache.get('d'));
  const s = cache.stats();
  assert.equal(s.count, 3);
  assert.equal(s.size, 300);
});

test('LRU bump on get: recently read entries survive eviction', () => {
  const cache = new TTSCache({ maxBytes: 300 });
  cache.set('a', makeChunks(100));
  cache.set('b', makeChunks(100));
  cache.set('c', makeChunks(100));
  // Touch 'a' so it becomes most recently used; 'b' is now LRU.
  cache.get('a');
  cache.set('d', makeChunks(100));
  assert.ok(cache.get('a'));        // survived thanks to bump
  assert.equal(cache.get('b'), null); // evicted
  assert.ok(cache.get('c'));
  assert.ok(cache.get('d'));
});

test('oversized single entry is accepted (never evicts itself)', () => {
  const cache = new TTSCache({ maxBytes: 100 });
  cache.set('huge', makeChunks(500));
  const got = cache.get('huge');
  assert.ok(got);
  assert.equal(cache.stats().count, 1);
});

test('empty or missing chunks are ignored by set()', () => {
  const cache = new TTSCache({ maxBytes: 100 });
  cache.set('empty', []);
  assert.equal(cache.stats().count, 0);
});

test('get() returns a shallow copy; mutating it does not corrupt the cache', () => {
  const cache = new TTSCache({ maxBytes: 1024 });
  cache.set('k', makeChunks(32));
  const first = cache.get('k');
  assert.ok(first);
  assert.equal(first.length, 1);
  // Caller mutates returned array.
  first.push({ audio: Buffer.alloc(0), sampleRate: 24000, sentenceIndex: 99, text: 'x', isFinal: true });
  first.length = 0;
  // Cache entry must be untouched.
  const second = cache.get('k');
  assert.ok(second);
  assert.equal(second.length, 1);
  assert.equal(second[0].sentenceIndex, 1);
});

test('two consecutive oversized sets: first is evicted by second', () => {
  const cache = new TTSCache({ maxBytes: 100 });
  cache.set('a', makeChunks(500));
  cache.set('b', makeChunks(500));
  assert.equal(cache.get('a'), null);
  const b = cache.get('b');
  assert.ok(b);
  assert.equal(cache.stats().count, 1);
  assert.equal(cache.stats().size, 500);
});

test('re-set of same key at capacity does not double-count bytes', () => {
  const cache = new TTSCache({ maxBytes: 300 });
  cache.set('a', makeChunks(100));
  cache.set('b', makeChunks(100));
  cache.set('c', makeChunks(100));
  // Replace 'b' with a smaller payload while at capacity. Total should drop.
  cache.set('b', makeChunks(40));
  const s = cache.stats();
  assert.equal(s.count, 3);
  assert.equal(s.size, 240);
});

test('get() of a just-evicted key increments misses', () => {
  const cache = new TTSCache({ maxBytes: 200 });
  cache.set('a', makeChunks(100));
  cache.set('b', makeChunks(100));
  cache.set('c', makeChunks(100)); // evicts 'a'
  const before = cache.stats().misses;
  assert.equal(cache.get('a'), null);
  assert.equal(cache.stats().misses, before + 1);
});

test('clear() resets hit and miss counters alongside bytes and entries', () => {
  const cache = new TTSCache({ maxBytes: 1024 });
  cache.set('k', makeChunks(16));
  cache.get('k');    // hit
  cache.get('miss'); // miss
  assert.equal(cache.stats().hits, 1);
  assert.equal(cache.stats().misses, 1);
  cache.clear();
  const s = cache.stats();
  assert.equal(s.hits, 0);
  assert.equal(s.misses, 0);
  assert.equal(s.count, 0);
  assert.equal(s.size, 0);
});

console.log('tts-cache tests complete');

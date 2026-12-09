import { test } from 'node:test';
import assert from 'node:assert';
import { parseGmailSearchOutput, parseStoreRecentOutput, pollEmail, pollStoreSeq } from '../scripts/core/trigger-sources/email.js';

const okEnvelope = JSON.stringify({
  status: 'success',
  data: {
    messages: [
      { id: 'm1', subject: 'Invoice', from: 'boss@work.com', date: 'Tue', snippet: 'see attached' },
      { id: 'm2', subject: 'Re: hi', from: 'jane@client.com', date: 'Wed', snippet: 'thanks' },
    ],
    nextPageToken: null,
  },
});

test('parseGmailSearchOutput: extracts messages from a success envelope', () => {
  const msgs = parseGmailSearchOutput(okEnvelope);
  assert.equal(msgs.length, 2);
  assert.equal(msgs[0].id, 'm1');
  assert.equal(msgs[1].from, 'jane@client.com');
});

test('parseGmailSearchOutput: returns [] for an empty result set', () => {
  const out = JSON.stringify({ status: 'success', data: { messages: [] } });
  assert.deepEqual(parseGmailSearchOutput(out), []);
});

test('parseGmailSearchOutput: throws on an error envelope (fail-fast)', () => {
  const out = JSON.stringify({ status: 'error', error: 'Account not authorized' });
  assert.throws(() => parseGmailSearchOutput(out), /not authorized/i);
});

test('parseGmailSearchOutput: throws on unparseable output', () => {
  assert.throws(() => parseGmailSearchOutput('Traceback: boom'));
});

test('parseGmailSearchOutput: tolerates leading noise lines before the JSON', () => {
  const noisy = '[some-extension] loaded\n' + okEnvelope;
  const msgs = parseGmailSearchOutput(noisy);
  assert.equal(msgs.length, 2);
});

test('pollEmail: passes config to runCli and returns parsed messages', async () => {
  let received = null;
  const runCli = async (args) => { received = args; return okEnvelope; };
  const msgs = await pollEmail(
    { type: 'email', account: 'me@gmail.com', query: 'is:unread', pollMs: 120000 },
    { runCli, maxResults: 25 },
  );
  assert.equal(received.account, 'me@gmail.com');
  assert.equal(received.query, 'is:unread');
  assert.equal(received.maxResults, 25);
  assert.equal(msgs.length, 2);
});

// --- store-mail-recent envelope (the change detector, 2026-10-26) ---

test('parseStoreRecentOutput: returns count and max_seq', () => {
  const out = 'noise\n' + JSON.stringify({ status: 'success', data: { messages: [{ id: 'm', seq: 7 }], max_seq: 9, synced_now: true } });
  assert.deepStrictEqual(parseStoreRecentOutput(out), { count: 1, maxSeq: 9 });
});

test('parseStoreRecentOutput: an error envelope throws, never reads as "nothing arrived"', () => {
  const out = JSON.stringify({ status: 'error', error: 'invalid_grant', browser_fallback: 'x' });
  assert.throws(() => parseStoreRecentOutput(out), /invalid_grant/);
});

test('parseStoreRecentOutput: a success envelope without max_seq throws', () => {
  assert.throws(() => parseStoreRecentOutput(JSON.stringify({ status: 'success', data: { messages: [] } })), /max_seq/);
});

test('pollStoreSeq: asks the store for one message after the given seq', async () => {
  let got;
  const r = await pollStoreSeq({ account: 'a@b.com', query: 'ignored' }, 42, {
    runCli: (args) => { got = args; return JSON.stringify({ status: 'success', data: { messages: [], max_seq: 42 } }); },
  });
  assert.deepStrictEqual(got, ['store-mail-recent', '--account', 'a@b.com', '--after-seq', '42', '--max', '1']);
  assert.deepStrictEqual(r, { count: 0, maxSeq: 42 });
});

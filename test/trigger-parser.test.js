import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  parseTriggerConfig,
  parsePollMs,
  parseDurationMs,
  selectNewEvents,
  triggerInputPath,
  loadTriggerPayload,
} from '../scripts/core/trigger-parser.js';

// --- parsePollMs ---

test('parsePollMs: defaults to 5 minutes when unset', () => {
  assert.equal(parsePollMs(null), 5 * 60 * 1000);
  assert.equal(parsePollMs(undefined), 5 * 60 * 1000);
});

test('parsePollMs: parses seconds/minutes/hours', () => {
  assert.equal(parsePollMs('30s'), 30 * 1000);
  assert.equal(parsePollMs('2m'), 2 * 60 * 1000);
  assert.equal(parsePollMs('45min'), 45 * 60 * 1000);
  assert.equal(parsePollMs('1h'), 60 * 60 * 1000);
});

test('parsePollMs: bare integer is minutes', () => {
  assert.equal(parsePollMs('5'), 5 * 60 * 1000);
});

test('parsePollMs: floors at 30 seconds', () => {
  assert.equal(parsePollMs('1s'), 30 * 1000);
  assert.equal(parsePollMs('5s'), 30 * 1000);
});

test('parsePollMs: throws on unparseable input', () => {
  assert.throws(() => parsePollMs('soon'));
  assert.throws(() => parsePollMs('abc'));
});

// --- parseTriggerConfig ---

test('parseTriggerConfig: returns null when no Trigger field', () => {
  assert.equal(parseTriggerConfig('Status: Pending\nAgent: x\n'), null);
});

test('parseTriggerConfig: parses a complete email trigger', () => {
  const content = [
    'Status: Pending',
    'Agent: email-specialist',
    'Trigger: email',
    'Trigger Account: owner@example.com',
    'Trigger Match: from:(a@x.com OR b@y.com) is:unread',
    'Trigger Poll: 2m',
  ].join('\n');
  const cfg = parseTriggerConfig(content);
  assert.equal(cfg.type, 'email');
  assert.equal(cfg.account, 'owner@example.com');
  assert.equal(cfg.query, 'from:(a@x.com OR b@y.com) is:unread');
  assert.equal(cfg.pollMs, 2 * 60 * 1000);
});

test('parseTriggerConfig: email defaults poll to 5m when omitted', () => {
  const content = 'Trigger: email\nTrigger Account: a@b.com\nTrigger Match: is:unread\n';
  assert.equal(parseTriggerConfig(content).pollMs, 5 * 60 * 1000);
});

test('parseTriggerConfig: email throws when account missing', () => {
  assert.throws(() => parseTriggerConfig('Trigger: email\nTrigger Match: is:unread\n'), /account/i);
});

test('parseTriggerConfig: email throws when match missing', () => {
  assert.throws(() => parseTriggerConfig('Trigger: email\nTrigger Account: a@b.com\n'), /match/i);
});

test('parseTriggerConfig: parses a webhook trigger', () => {
  const content = 'Trigger: webhook\nTrigger Token: s3cr3t-abc123\n';
  const cfg = parseTriggerConfig(content);
  assert.equal(cfg.type, 'webhook');
  assert.equal(cfg.token, 's3cr3t-abc123');
});

test('parseTriggerConfig: webhook throws when token missing', () => {
  assert.throws(() => parseTriggerConfig('Trigger: webhook\n'), /token/i);
});

test('parseTriggerConfig: throws on unknown trigger type', () => {
  assert.throws(() => parseTriggerConfig('Trigger: telepathy\n'), /unknown/i);
});

test('parseTriggerConfig: type is case-insensitive', () => {
  const cfg = parseTriggerConfig('Trigger: EMAIL\nTrigger Account: a@b.com\nTrigger Match: x\n');
  assert.equal(cfg.type, 'email');
});

// --- selectNewEvents (dedup) ---

test('selectNewEvents: all fresh when nothing seen', () => {
  const msgs = [{ id: '1' }, { id: '2' }];
  const { fresh, nextSeen } = selectNewEvents(msgs, []);
  assert.deepEqual(fresh.map(m => m.id), ['1', '2']);
  assert.deepEqual(nextSeen, ['1', '2']);
});

test('selectNewEvents: filters out already-seen ids', () => {
  const msgs = [{ id: '1' }, { id: '2' }, { id: '3' }];
  const { fresh, nextSeen } = selectNewEvents(msgs, ['1', '2']);
  assert.deepEqual(fresh.map(m => m.id), ['3']);
  assert.deepEqual(nextSeen, ['1', '2', '3']);
});

test('selectNewEvents: empty fresh when all seen', () => {
  const { fresh } = selectNewEvents([{ id: '1' }], ['1']);
  assert.equal(fresh.length, 0);
});

test('selectNewEvents: skips messages without an id', () => {
  const { fresh } = selectNewEvents([{ subject: 'no id' }, { id: '5' }], []);
  assert.deepEqual(fresh.map(m => m.id), ['5']);
});

test('selectNewEvents: caps nextSeen to the most recent ids', () => {
  const seen = Array.from({ length: 200 }, (_, i) => `old-${i}`);
  const { nextSeen } = selectNewEvents([{ id: 'new-1' }], seen, 200);
  assert.equal(nextSeen.length, 200);
  assert.equal(nextSeen[nextSeen.length - 1], 'new-1'); // newest kept
  assert.equal(nextSeen[0], 'old-1'); // oldest dropped
});

// --- triggerInputPath + loadTriggerPayload ---

test('triggerInputPath: joins _input/event.json under outputDir', () => {
  const p = triggerInputPath('/tmp/foo_output');
  assert.ok(p.endsWith(path.join('_input', 'event.json')));
  assert.ok(p.includes('foo_output'));
});

test('loadTriggerPayload: returns empty string when no event file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trig-'));
  assert.equal(loadTriggerPayload(dir), '');
});

test('loadTriggerPayload: returns a Trigger Event markdown block when present', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trig-'));
  const evPath = triggerInputPath(dir);
  fs.mkdirSync(path.dirname(evPath), { recursive: true });
  fs.writeFileSync(evPath, JSON.stringify({ type: 'email', messages: [{ id: '1', subject: 'Hi' }] }));
  const out = loadTriggerPayload(dir);
  assert.match(out, /## Trigger Event/);
  assert.match(out, /"subject": "Hi"/);
});

// --- parseDurationMs / Trigger Timeout ---

test('parseDurationMs: parses m/h/d and rejects garbage', () => {
  assert.equal(parseDurationMs('30m'), 30 * 60 * 1000);
  assert.equal(parseDurationMs('2h'), 2 * 60 * 60 * 1000);
  assert.equal(parseDurationMs('2d'), 2 * 24 * 60 * 60 * 1000);
  assert.throws(() => parseDurationMs('soon'));
  assert.throws(() => parseDurationMs(''));
  assert.throws(() => parseDurationMs(null));
});

test('parseTriggerConfig: timeout requires On Timeout (fail-fast)', () => {
  const base = ['Trigger: webhook', 'Trigger Token: sec'];
  assert.throws(() => parseTriggerConfig([...base, 'Trigger Timeout: 2d'].join('\n')), /On Timeout/);
  const cfg = parseTriggerConfig([...base, 'Trigger Timeout: 2d', 'On Timeout: chase-up'].join('\n'));
  assert.equal(cfg.timeoutMs, 2 * 24 * 60 * 60 * 1000);
  assert.equal(cfg.onTimeout, 'chase-up');
});

test('parseTriggerConfig: timeout works on email triggers too', () => {
  const cfg = parseTriggerConfig([
    'Trigger: email', 'Trigger Account: a@b.c', 'Trigger Match: is:unread',
    'Trigger Timeout: 1h', 'On Timeout: chase',
  ].join('\n'));
  assert.equal(cfg.timeoutMs, 60 * 60 * 1000);
  assert.equal(cfg.onTimeout, 'chase');
});

test('parseTriggerConfig: no timeout fields when absent', () => {
  const cfg = parseTriggerConfig(['Trigger: webhook', 'Trigger Token: sec'].join('\n'));
  assert.equal(cfg.timeoutMs, undefined);
  assert.equal(cfg.onTimeout, undefined);
});

// --- queries the store change detector cannot watch (2026-10-26) ---
// A message gets its store seq once, on arrival. A query that can start matching
// an OLD message later changes nothing in the store, so the trigger would never
// look again. docs/plans/2026-10-26-email-trigger-local-store.md

const emailWith = (q) => `Trigger: email\nTrigger Account: a@b.com\nTrigger Match: ${q}\n`;

test('parseTriggerConfig: refuses queries that can match an old message later', () => {
  for (const q of [
    'label:Clients', '-label:done from:a@x.com', 'in:inbox from:a@x.com', 'is:starred',
    'from:a@x.com IS:IMPORTANT', '(is:read OR is:unread)', 'is:snoozed', 'is:muted',
    'has:userlabels', 'has:nouserlabels', 'older_than:2d',
  ]) {
    assert.throws(() => parseTriggerConfig(emailWith(q)), /cannot watch/i, q);
  }
});

test('parseTriggerConfig: accepts every arrival-time query in use', () => {
  for (const q of [
    'from:(owner@example.com) subject:(exsecai-test) newer_than:1d',
    'from:(CHANGE-ME@example.com) is:unread',
    'from:(a@x.com OR b@y.com) is:unread',
    'has:attachment from:a@x.com',
  ]) {
    assert.doesNotThrow(() => parseTriggerConfig(emailWith(q)), q);
  }
});

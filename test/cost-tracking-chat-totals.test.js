/**
 * Per-chat cost totals -- the reader half of the chat cost ledger
 * (core/cost-tracking.js#bankChatTurnCost writes it). The chat panel's
 * detailed nav row needs a per-chat total; the dashboard reads it through the
 * ledger projection (core/ledger-projection.js#chatCostTotals), which folds
 * `chatCostTotalsFrom` over its stats rows instead of re-reading the ledger
 * (until 2026-10-07 every call re-read all 49 MB of it).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { bankChatTurnCost, ledgerPath } from '../scripts/core/cost-tracking.js';
import { createLedgerProjection } from '../scripts/core/ledger-projection.js';

function tmpMemoryDir() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-cost-totals-'));
  return path.join(root, 'MEMORY');
}
const totalsOf = (memoryDir) => createLedgerProjection(ledgerPath(memoryDir)).chatCostTotals();

test('sums banked cost per chat:<workspaceId>/<chatId> task', async () => {
  const memoryDir = tmpMemoryDir();
  await bankChatTurnCost({ memoryDir, workspaceId: 'ws1', chatId: 'c1', harness: 'pi', cost: 0.01 });
  await bankChatTurnCost({ memoryDir, workspaceId: 'ws1', chatId: 'c1', harness: 'pi', cost: 0.02 });
  await bankChatTurnCost({ memoryDir, workspaceId: 'ws1', chatId: 'c2', harness: 'pi', cost: 0.05 });
  await bankChatTurnCost({ memoryDir, workspaceId: 'general', chatId: 'g1', harness: 'claude-code', cost: 0.1 });

  const totals = await totalsOf(memoryDir);
  assert.ok(Math.abs(totals.get('chat:ws1/c1') - 0.03) < 1e-9);
  assert.equal(totals.get('chat:ws1/c2'), 0.05);
  assert.equal(totals.get('chat:general/g1'), 0.1);
  assert.equal(totals.has('chat:ws1/nope'), false, 'a chat with no banked rows is absent, not zero');
});

test('a memory dir with no ledger yet returns an empty map', async () => {
  const memoryDir = tmpMemoryDir(); // never written to
  const totals = await totalsOf(memoryDir);
  assert.equal(totals.size, 0);
});

test('non-chat stats rows (task events) are ignored', async () => {
  const memoryDir = tmpMemoryDir();
  fs.mkdirSync(memoryDir, { recursive: true });
  fs.appendFileSync(ledgerPath(memoryDir), JSON.stringify({ type: 'stats', task: 'some-task', cost: 5 }) + '\n');
  await bankChatTurnCost({ memoryDir, workspaceId: 'ws1', chatId: 'c1', harness: 'pi', cost: 0.01 });
  const totals = await totalsOf(memoryDir);
  assert.equal(totals.has('some-task'), false);
  assert.equal(totals.get('chat:ws1/c1'), 0.01);
});

test('a turn banked after a read is picked up by the next read', async () => {
  const memoryDir = tmpMemoryDir();
  await bankChatTurnCost({ memoryDir, workspaceId: 'ws1', chatId: 'c1', harness: 'pi', cost: 0.01 });
  const projection = createLedgerProjection(ledgerPath(memoryDir));
  assert.equal((await projection.chatCostTotals()).get('chat:ws1/c1'), 0.01);

  await bankChatTurnCost({ memoryDir, workspaceId: 'ws1', chatId: 'c1', harness: 'pi', cost: 0.02 });
  const second = await projection.chatCostTotals();
  assert.ok(Math.abs(second.get('chat:ws1/c1') - 0.03) < 1e-9, 'the new row is picked up, not a stale total');
});

test('malformed lines in the ledger are skipped, not fatal', async () => {
  const memoryDir = tmpMemoryDir();
  fs.mkdirSync(memoryDir, { recursive: true });
  fs.appendFileSync(ledgerPath(memoryDir), 'not json at all\n');
  await bankChatTurnCost({ memoryDir, workspaceId: 'ws1', chatId: 'c1', harness: 'pi', cost: 0.01 });
  const totals = await totalsOf(memoryDir);
  assert.equal(totals.get('chat:ws1/c1'), 0.01);
});

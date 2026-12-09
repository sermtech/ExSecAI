import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { createSubagentListener } from '../scripts/supervisor/subagent.js';
import { auditLog, statsLog, updateDailyCost, ledgerPath } from '../scripts/core/cost-tracking.js';

/**
 * Main-chat subagents failed every tool with `The "path" argument must be of
 * type string. Received undefined`: the chat handed spawnSubagent the RAW
 * cost-tracking functions, which need a memoryDir the subagent's listener never
 * passed, and the resulting throw surfaced as a tool failure. The listener now
 * owns the memoryDir, and a ledger failure aborts the run visibly.
 */

function freshMemoryDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'subagent-ledger-'));
}

function fakeSession() {
  const session = { aborted: 0, abort() { session.aborted++; } };
  return session;
}

describe('subagent listener ledger writes', () => {
  it('writes the audit row for a tool call into <memoryDir>/events.jsonl', () => {
    const memoryDir = freshMemoryDir();
    const session = fakeSession();
    const { onEvent, state } = createSubagentListener({
      session, memoryDir, parentTaskName: 'chat', runId: 'sub-1', maxSteps: 10,
    });

    assert.doesNotThrow(() => onEvent({ type: 'tool_execution_start', toolName: 'bash', args: { command: 'echo hi' } }));

    assert.equal(state.listenerError, null);
    const rows = fs.readFileSync(ledgerPath(memoryDir), 'utf8').trim().split('\n').map(l => JSON.parse(l));
    const audit = rows.find(r => r.type === 'audit');
    assert.ok(audit, 'no audit row was written');
    assert.equal(audit.action, 'bash');
    assert.equal(audit.subagent, true);
    assert.equal(audit.task, 'chat');
  });

  it('records a ledger failure as listenerError and aborts the session instead of throwing', () => {
    const memoryDir = freshMemoryDir();
    // A FILE where the directory should be: appending beneath it must fail.
    const blocker = path.join(memoryDir, 'not-a-dir');
    fs.writeFileSync(blocker, 'x');
    const session = fakeSession();
    const origError = console.error;
    console.error = () => {};
    let result;
    try {
      const { onEvent, state } = createSubagentListener({
        session, memoryDir: blocker, parentTaskName: 'chat', runId: 'sub-2', maxSteps: 10,
      });
      assert.doesNotThrow(() => onEvent({ type: 'tool_execution_start', toolName: 'bash', args: {} }));
      result = state;
    } finally {
      console.error = origError;
    }
    assert.ok(result.listenerError instanceof Error, 'the ledger failure was swallowed');
    assert.equal(session.aborted, 1);
  });

  it('keeps only the FIRST listener error', () => {
    const memoryDir = freshMemoryDir();
    const blocker = path.join(memoryDir, 'not-a-dir');
    fs.writeFileSync(blocker, 'x');
    const session = fakeSession();
    const origError = console.error;
    console.error = () => {};
    let state;
    try {
      const made = createSubagentListener({
        session, memoryDir: blocker, parentTaskName: 'chat', runId: 'sub-3', maxSteps: 10,
      });
      state = made.state;
      made.onEvent({ type: 'tool_execution_start', toolName: 'bash', args: {} });
      const first = state.listenerError;
      made.onEvent({ type: 'tool_execution_start', toolName: 'read', args: {} });
      assert.equal(state.listenerError, first);
    } finally {
      console.error = origError;
    }
  });
});

describe('cost-tracking refuses a missing memoryDir', () => {
  const MSG = /cost-tracking: memoryDir is required/;

  it('auditLog throws', () => {
    assert.throws(() => auditLog('bash', {}, 'chat', true), MSG);
  });

  it('statsLog throws', () => {
    assert.throws(() => statsLog({ cost: 1 }, 'chat'), MSG);
  });

  it('updateDailyCost rejects', async () => {
    await assert.rejects(() => updateDailyCost(1), MSG);
  });

  it('ledgerPath throws on an empty string', () => {
    assert.throws(() => ledgerPath(''), MSG);
  });
});

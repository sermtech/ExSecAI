import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'events';
import { attachStdinErrorGuard } from '../scripts/dashboard/server/lib/stt-service.js';

test('attachStdinErrorGuard swallows an stdin EPIPE and signals broken', () => {
  const stdin = new EventEmitter();
  const proc = { stdin };
  let broken = false;
  attachStdinErrorGuard(proc, () => { broken = true; });
  assert.doesNotThrow(() => stdin.emit('error', new Error('EPIPE')));
  assert.equal(broken, true);
});

test('attachStdinErrorGuard is a no-op without a stdin', () => {
  assert.doesNotThrow(() => attachStdinErrorGuard({}, () => {}));
  assert.doesNotThrow(() => attachStdinErrorGuard(null, () => {}));
});

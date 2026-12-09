import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  isProfilingEnabled,
  formatMemoryMb,
  snapshotProcessMetrics,
  createProfileLogger,
} from '../scripts/core/profiling.js';

describe('profiling helpers', () => {
  it('detects profiling flag from env values', () => {
    assert.equal(isProfilingEnabled({ EXSECAI_PROFILE: '1' }), true);
    assert.equal(isProfilingEnabled({ EXSECAI_PROFILE: 'true' }), true);
    assert.equal(isProfilingEnabled({ EXSECAI_PROFILE: 'yes' }), true);
    assert.equal(isProfilingEnabled({ EXSECAI_PROFILE: '0' }), false);
    assert.equal(isProfilingEnabled({}), false);
  });

  it('formats memory values in MB', () => {
    assert.equal(formatMemoryMb(0), 0);
    assert.equal(formatMemoryMb(1024 * 1024), 1);
    assert.equal(formatMemoryMb(1.49 * 1024 * 1024), 1.5);
  });

  it('creates process metric snapshots', () => {
    const snap = snapshotProcessMetrics();
    assert.equal(typeof snap.pid, 'number');
    assert.equal(typeof snap.memory.rssMb, 'number');
    assert.equal(typeof snap.memory.heapUsedMb, 'number');
    assert.equal(typeof snap.cpu.userMs, 'number');
    assert.equal(typeof snap.cpu.systemMs, 'number');
  });

  it('emits structured logs only when enabled', () => {
    const lines = [];
    const logger = createProfileLogger('TestArea', {
      enabled: true,
      sink: (line) => lines.push(line),
    });

    logger.event('tick', { count: 2 });

    assert.equal(lines.length, 1);
    assert.match(lines[0], /^\[Profile\]\[TestArea\] /);
    assert.match(lines[0], /"event":"tick"/);
    assert.match(lines[0], /"count":2/);
  });

  it('suppresses logs when disabled', () => {
    const lines = [];
    const logger = createProfileLogger('TestArea', {
      enabled: false,
      sink: (line) => lines.push(line),
    });

    logger.event('tick', { count: 2 });
    assert.equal(lines.length, 0);
  });
});

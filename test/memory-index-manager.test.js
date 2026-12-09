import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryIndexManager } from '../scripts/dashboard/server/lib/memory-index-singleton.js';

describe('MemoryIndexManager', () => {
  it('can be instantiated with a project root', () => {
    const mgr = new MemoryIndexManager('/fake/root');
    assert.ok(mgr);
    assert.equal(mgr.projectRoot, '/fake/root');
  });

  it('starts with no index instance', () => {
    const mgr = new MemoryIndexManager('/fake/root');
    assert.equal(mgr.isInitialized, false);
  });

  it('isolates instances from each other', () => {
    const mgr1 = new MemoryIndexManager('/fake/root1');
    const mgr2 = new MemoryIndexManager('/fake/root2');
    assert.notStrictEqual(mgr1, mgr2);
    assert.equal(mgr1.projectRoot, '/fake/root1');
    assert.equal(mgr2.projectRoot, '/fake/root2');
  });
});

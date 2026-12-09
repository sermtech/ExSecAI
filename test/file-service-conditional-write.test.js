import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { FileService, FileError } from '../scripts/dashboard/server/lib/file-service.js';

/**
 * The /files editor auto-saves two seconds after you stop typing. Without a
 * condition on that write, a file an agent touched while you had it open was
 * silently overwritten by your next auto-save -- automatically, with nothing
 * shown and nothing asked. This is the guard that makes such a write fail
 * loudly instead.
 */
describe('FileService conditional write', () => {
  let dir;
  let svc;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'file-cond-'));
    svc = new FileService(dir);
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  const read = () => svc.readFile('note.md');

  it('reports the modified stamp it wrote, so a caller can chain saves', () => {
    const first = svc.writeFile('note.md', 'one');
    assert.ok(first.modified, 'writeFile must return modified');
    const second = svc.writeFile('note.md', 'two', { expectedModified: first.modified });
    assert.ok(second.modified);
    assert.equal(read().content, 'two');
  });

  it('writes when the file has not moved since it was read', () => {
    svc.writeFile('note.md', 'original');
    const loaded = read();
    svc.writeFile('note.md', 'mine', { expectedModified: loaded.modified });
    assert.equal(read().content, 'mine');
  });

  it('REFUSES to overwrite a file that changed since it was read', () => {
    svc.writeFile('note.md', 'original');
    const loaded = read();

    // Something else -- an agent, the supervisor, another tab -- writes.
    const later = new Date(Date.parse(loaded.modified) + 5000);
    fs.writeFileSync(path.join(dir, 'note.md'), 'written by an agent', 'utf8');
    fs.utimesSync(path.join(dir, 'note.md'), later, later);

    assert.throws(
      () => svc.writeFile('note.md', 'mine', { expectedModified: loaded.modified }),
      (err) => err instanceof FileError && err.status === 409,
    );
    assert.equal(read().content, 'written by an agent', 'their work must survive');
  });

  it('hands back the current text with the refusal, so the caller can offer it', () => {
    svc.writeFile('note.md', 'original');
    const loaded = read();
    const later = new Date(Date.parse(loaded.modified) + 5000);
    fs.writeFileSync(path.join(dir, 'note.md'), 'theirs', 'utf8');
    fs.utimesSync(path.join(dir, 'note.md'), later, later);

    try {
      svc.writeFile('note.md', 'mine', { expectedModified: loaded.modified });
      assert.fail('should have refused');
    } catch (err) {
      assert.equal(err.status, 409);
      assert.equal(err.current.content, 'theirs');
      assert.ok(err.current.modified);
    }
  });

  // Without a condition the behaviour must be exactly what it always was, or
  // every other caller of writeFile changes meaning at once.
  it('writes unconditionally when no expectation is given', () => {
    svc.writeFile('note.md', 'original');
    const later = new Date(Date.now() + 60_000);
    fs.utimesSync(path.join(dir, 'note.md'), later, later);
    svc.writeFile('note.md', 'mine');
    assert.equal(read().content, 'mine');
  });

  // A new file cannot have been changed by anyone else.
  it('allows a first write to a path that does not exist yet', () => {
    svc.writeFile('fresh.md', 'hello', { expectedModified: new Date().toISOString() });
    assert.equal(svc.readFile('fresh.md').content, 'hello');
  });
});

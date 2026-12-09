import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { FileService, FileError } from '../scripts/dashboard/server/lib/file-service.js';

describe('FileService', () => {
  let tmpDir;
  let svc;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'file-svc-'));
    svc = new FileService(tmpDir);
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  describe('constructor', () => {
    it('throws if projectRoot is missing', () => {
      assert.throws(() => new FileService(), /projectRoot is required/);
    });

    it('stores resolved projectRoot', () => {
      assert.equal(svc.projectRoot, path.resolve(tmpDir));
    });
  });

  describe('readDir', () => {
    it('returns directory listing', () => {
      fs.writeFileSync(path.join(tmpDir, 'a.txt'), 'hello');
      fs.mkdirSync(path.join(tmpDir, 'subdir'));
      const result = svc.readDir('');
      assert.equal(result.type, 'directory');
      assert.ok(Array.isArray(result.children));
      assert.ok(result.children.length >= 2);
    });

    it('sorts directories before files', () => {
      fs.writeFileSync(path.join(tmpDir, 'zfile.txt'), 'z');
      fs.mkdirSync(path.join(tmpDir, 'adir'));
      const result = svc.readDir('');
      assert.equal(result.children[0].type, 'directory');
      assert.equal(result.children[1].type, 'file');
    });

    it('hides dotfiles by default', () => {
      fs.writeFileSync(path.join(tmpDir, '.hidden'), 'secret');
      fs.writeFileSync(path.join(tmpDir, 'visible.txt'), 'public');
      const result = svc.readDir('');
      const names = result.children.map(c => c.name);
      assert.ok(!names.includes('.hidden'));
      assert.ok(names.includes('visible.txt'));
    });

    it('shows dotfiles when showHidden is true', () => {
      fs.writeFileSync(path.join(tmpDir, '.hidden'), 'secret');
      const result = svc.readDir('', { showHidden: true });
      const names = result.children.map(c => c.name);
      assert.ok(names.includes('.hidden'));
    });

    it('throws FileError 404 for nonexistent path', () => {
      assert.throws(
        () => svc.readDir('nonexistent'),
        (err) => err instanceof FileError && err.status === 404
      );
    });

    it('throws FileError 400 when path is a file', () => {
      fs.writeFileSync(path.join(tmpDir, 'file.txt'), 'data');
      assert.throws(
        () => svc.readDir('file.txt'),
        (err) => err instanceof FileError && err.status === 400
      );
    });
  });

  describe('readFile', () => {
    it('returns text content for text files', () => {
      fs.writeFileSync(path.join(tmpDir, 'hello.txt'), 'world');
      const result = svc.readFile('hello.txt');
      assert.equal(result.content, 'world');
      assert.equal(result.encoding, 'utf8');
      assert.ok(result.size > 0);
    });

    it('throws FileError 404 for nonexistent file', () => {
      assert.throws(
        () => svc.readFile('nope.txt'),
        (err) => err instanceof FileError && err.status === 404
      );
    });

    it('throws FileError 400 when path is a directory', () => {
      fs.mkdirSync(path.join(tmpDir, 'subdir'));
      assert.throws(
        () => svc.readFile('subdir'),
        (err) => err instanceof FileError && err.status === 400
      );
    });
  });

  describe('writeFile', () => {
    it('creates a new file', () => {
      svc.writeFile('new.txt', 'content');
      const written = fs.readFileSync(path.join(tmpDir, 'new.txt'), 'utf8');
      assert.equal(written, 'content');
    });

    it('overwrites existing file', () => {
      fs.writeFileSync(path.join(tmpDir, 'exist.txt'), 'old');
      svc.writeFile('exist.txt', 'new');
      const written = fs.readFileSync(path.join(tmpDir, 'exist.txt'), 'utf8');
      assert.equal(written, 'new');
    });

    it('creates parent directories', () => {
      svc.writeFile('deep/nested/file.txt', 'deep');
      assert.ok(fs.existsSync(path.join(tmpDir, 'deep', 'nested', 'file.txt')));
    });
  });

  describe('createEntry', () => {
    it('creates a file with content', () => {
      svc.createEntry('test.txt', 'file', 'hello');
      assert.equal(fs.readFileSync(path.join(tmpDir, 'test.txt'), 'utf8'), 'hello');
    });

    it('creates a directory', () => {
      svc.createEntry('newdir', 'directory');
      assert.ok(fs.statSync(path.join(tmpDir, 'newdir')).isDirectory());
    });

    it('throws FileError 409 if path already exists', () => {
      fs.writeFileSync(path.join(tmpDir, 'dup.txt'), 'data');
      assert.throws(
        () => svc.createEntry('dup.txt', 'file'),
        (err) => err instanceof FileError && err.status === 409
      );
    });

    it('throws FileError 400 for invalid type', () => {
      assert.throws(
        () => svc.createEntry('x', 'symlink'),
        (err) => err instanceof FileError && err.status === 400
      );
    });
  });

  describe('rename', () => {
    it('renames a file', () => {
      fs.writeFileSync(path.join(tmpDir, 'old.txt'), 'data');
      const result = svc.rename('old.txt', 'new.txt');
      assert.ok(!fs.existsSync(path.join(tmpDir, 'old.txt')));
      assert.ok(fs.existsSync(path.join(tmpDir, 'new.txt')));
      assert.ok(result.newPath);
    });

    it('throws FileError 404 for nonexistent source', () => {
      assert.throws(
        () => svc.rename('nope.txt', 'dest.txt'),
        (err) => err instanceof FileError && err.status === 404
      );
    });

    it('throws FileError 409 if destination exists', () => {
      fs.writeFileSync(path.join(tmpDir, 'a.txt'), 'a');
      fs.writeFileSync(path.join(tmpDir, 'b.txt'), 'b');
      assert.throws(
        () => svc.rename('a.txt', 'b.txt'),
        (err) => err instanceof FileError && err.status === 409
      );
    });
  });

  describe('remove', () => {
    it('removes a file', () => {
      fs.writeFileSync(path.join(tmpDir, 'del.txt'), 'bye');
      svc.remove('del.txt');
      assert.ok(!fs.existsSync(path.join(tmpDir, 'del.txt')));
    });

    it('removes a directory recursively', () => {
      fs.mkdirSync(path.join(tmpDir, 'rmdir', 'sub'), { recursive: true });
      fs.writeFileSync(path.join(tmpDir, 'rmdir', 'sub', 'file.txt'), 'x');
      svc.remove('rmdir');
      assert.ok(!fs.existsSync(path.join(tmpDir, 'rmdir')));
    });

    it('throws FileError 404 for nonexistent path', () => {
      assert.throws(
        () => svc.remove('nope'),
        (err) => err instanceof FileError && err.status === 404
      );
    });

    it('throws FileError 403 when trying to delete project root', () => {
      assert.throws(
        () => svc.remove(''),
        (err) => err instanceof FileError && err.status === 403
      );
    });
  });

  describe('stat', () => {
    it('returns stat info for a file', () => {
      fs.writeFileSync(path.join(tmpDir, 'info.txt'), 'test');
      const result = svc.stat('info.txt');
      assert.equal(result.type, 'file');
      assert.ok(result.size >= 4);
      assert.ok(result.modified);
    });

    it('returns stat info for a directory', () => {
      fs.mkdirSync(path.join(tmpDir, 'statdir'));
      const result = svc.stat('statdir');
      assert.equal(result.type, 'directory');
    });

    it('throws FileError 404 for nonexistent path', () => {
      assert.throws(
        () => svc.stat('nope'),
        (err) => err instanceof FileError && err.status === 404
      );
    });
  });

  describe('path traversal protection', () => {
    it('rejects path traversal attempts', () => {
      assert.throws(
        () => svc.readDir('../../etc'),
        (err) => err instanceof FileError && err.status === 400
      );
    });
  });
});

describe('FileError', () => {
  it('has correct name and status properties', () => {
    const err = new FileError('test error', 404);
    assert.equal(err.name, 'FileError');
    assert.equal(err.status, 404);
    assert.equal(err.message, 'test error');
  });

  it('defaults to status 500', () => {
    const err = new FileError('server error');
    assert.equal(err.status, 500);
  });
});

import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';
import { randomBytes } from 'node:crypto';
import { validateFilePath } from './path-security.js';
import { mimeOf, isEditableKind } from './file-types.js';
import { fileKindAt } from './file-sniff.js';
import { atomicWrite, ensureDir } from '../../../core/file-ops.js';
import { ServiceError } from '../../../core/service-error.js';

const MAX_TEXT_SIZE = 5 * 1024 * 1024; // 5MB for text files
const PREVIEW_BYTES = 8192; // the `lines` partial read samples this much

/**
 * Open Explorer. Array args with no shell, so there is no metacharacter
 * surface. Detached and unref'd because explorer.exe exits 1 even when it
 * succeeds -- waiting on its code would only mislead.
 */
function defaultSpawnReveal(args) {
  const child = spawn('explorer.exe', args, { detached: true, stdio: 'ignore' });
  child.unref();
}

export class FileError extends ServiceError {
  /**
   * The file's current state, attached to a 409 from a conditional write so
   * the caller can offer it without a second round trip.
   * @type {{ content: string, modified: string } | undefined}
   */
  current;
}

/**
 * Reduce an uploaded filename to a safe basename: strips any path components,
 * control chars, and Windows-reserved characters. Returns '' when nothing safe
 * remains (caller rejects with 400).
 * @param {string} name
 * @returns {string}
 */
function sanitizeUploadName(name) {
  if (!name || typeof name !== 'string') return '';
  // Whitelist: letters, digits, space, dot, parens, underscore, dash. Strips
  // path separators, control chars, and reserved characters in one pass.
  const base = path.basename(name).replace(/[^A-Za-z0-9 .()_-]/g, '_').trim();
  if (!base || base === '.' || base === '..') return '';
  return base.slice(0, 200);
}

/**
 * Stat a path that must be an existing regular file: 404 when missing, 400 when
 * a directory.
 * @param {string} absolute
 * @returns {fs.Stats}
 */
export function statFile(absolute) {
  let stat;
  try {
    stat = fs.statSync(absolute);
  } catch (err) {
    if (err.code === 'ENOENT') throw new FileError('File not found', 404);
    throw err;
  }
  if (stat.isDirectory()) throw new FileError('Path is a directory', 400);
  return stat;
}

/**
 * The ONE read contract (docs/plans/2026-10-01-one-file-system.md), for an
 * absolute path the caller has ALREADY contained in its own root:
 *   - text / markdown: `{ path, fileType, encoding, content, size, modified, mime }`
 *     (5 MB cap -> 413);
 *   - every other kind: `{ path, fileType, binary: true, mime, size, modified }`
 *     and no bytes. A binary is never decoded as text: kinds that claim text,
 *     and unknown extensions, are sniffed first (`file-sniff.js`).
 * `lines` > 0 returns only the first N lines of the first 8 KB of a text file
 * (no size cap) with `truncated` and `linesReturned`.
 * @param {string} absolute
 * @param {string} displayPath - the `path` echoed back to the caller
 * @param {{ lines?: number }} [options]
 */
export function describeFileAt(absolute, displayPath, options = {}) {
  const stat = statFile(absolute);
  const fileType = fileKindAt(absolute);
  const base = { path: displayPath, fileType, size: stat.size, modified: stat.mtime.toISOString() };
  if (!isEditableKind(fileType)) {
    return { ...base, binary: true, mime: mimeOf(absolute) };
  }
  const mime = mimeOf(absolute) === 'application/octet-stream' ? 'text/plain' : mimeOf(absolute);
  const lines = Number(options.lines);
  if (lines > 0) {
    const fd = fs.openSync(absolute, 'r');
    const buf = Buffer.alloc(Math.min(PREVIEW_BYTES, stat.size));
    let bytesRead;
    try {
      bytesRead = fs.readSync(fd, buf, 0, buf.length, 0);
    } finally {
      fs.closeSync(fd);
    }
    const allLines = buf.subarray(0, bytesRead).toString('utf8').split('\n');
    const sliced = allLines.slice(0, lines);
    return {
      ...base, encoding: 'utf8', mime, content: sliced.join('\n'),
      truncated: allLines.length > lines || bytesRead < stat.size, linesReturned: sliced.length,
    };
  }
  if (stat.size > MAX_TEXT_SIZE) {
    throw new FileError('File too large (max 5MB for text files)', 413);
  }
  return { ...base, encoding: 'utf8', mime, content: fs.readFileSync(absolute, 'utf8') };
}

/**
 * The ONE write contract, for an absolute path the caller has ALREADY
 * contained in its own root. Every content-write route goes through here.
 *
 * Refuses 415 to write over an existing file whose kind (sniffed) is not
 * text/markdown: an editor that auto-saves would otherwise turn a docx, a
 * zip or a video it showed as garbage into that garbage on disk.
 *
 * With `expectedModified` the write is CONDITIONAL: it refuses with a 409 if
 * the file's mtime no longer matches, which means something else wrote to it
 * since the caller read it (the editor auto-saves two seconds after you stop
 * typing). The refusal carries the current text so the caller can offer it.
 * mtime granularity: two writes inside one filesystem tick are
 * indistinguishable, a far smaller window than the one this closes.
 *
 * @param {string} absolute
 * @param {string} displayPath
 * @param {string} content
 * @param {{ expectedModified?: string }} [options]
 * @returns {{ ok: true, path: string, modified: string }}
 */
export function writeTextFileAt(absolute, displayPath, content, options = {}) {
  if (fs.existsSync(absolute)) {
    statFile(absolute);
    const kind = fileKindAt(absolute);
    if (!isEditableKind(kind)) {
      throw new FileError(`"${displayPath}" is a ${kind} file; only text and markdown can be written`, 415);
    }
    if (options.expectedModified) {
      const actual = fs.statSync(absolute).mtime.toISOString();
      if (actual !== options.expectedModified) {
        const err = new FileError('File changed on disk since it was loaded', 409);
        err.current = { content: fs.readFileSync(absolute, 'utf8'), modified: actual };
        throw err;
      }
    }
  }
  ensureDir(path.dirname(absolute));
  atomicWrite(absolute, content);
  return { ok: true, path: displayPath, modified: fs.statSync(absolute).mtime.toISOString() };
}

/**
 * FileService encapsulates filesystem operations scoped to a project root.
 * All paths are validated against the root to prevent traversal attacks.
 * For multi-tenant, each workspace gets its own FileService instance.
 */
export class FileService {
  /**
   * @param {string} projectRoot - Absolute path to the project root
   */
  constructor(projectRoot, options = {}) {
    if (!projectRoot) throw new Error('projectRoot is required');
    this.projectRoot = path.resolve(projectRoot);
    // Injected by tests. Real spawns open a window on the host, so no automated
    // test may ever use the default.
    this.spawnReveal = options.spawnReveal || defaultSpawnReveal;
  }

  /**
   * Validate and resolve a relative path. Throws FileError on invalid path.
   * @param {string} relativePath
   * @returns {{ normalized: string, absolute: string }}
   */
  _resolvePath(relativePath) {
    try {
      return validateFilePath(this.projectRoot, relativePath);
    } catch (err) {
      throw new FileError(err.message, 400);
    }
  }

  /**
   * Public path resolver for routes that need direct file streaming/download.
   * @param {string} relativePath
   * @returns {{ normalized: string, absolute: string }}
   */
  resolvePath(relativePath) {
    return this._resolvePath(relativePath);
  }

  /**
   * Open this path in Windows Explorer on the host.
   *
   * Reveal lives HERE, and not in a route with its own containment table,
   * because this class already owns the only question that makes it safe:
   * "is this relative path inside the root I was constructed with". Every
   * scope -- DATA_ROOT, a workspace, a Ralph loop, a workflow context --
   * already builds a FileService with the right root, so each one gets reveal
   * for free and none of them can disagree about where their files live.
   *
   * A FILE is selected inside its folder, a DIRECTORY is opened. That is
   * derived from what the path is rather than from a flag, so no caller has to
   * decide and no caller can get it wrong.
   *
   * @param {string} relativePath
   * @returns {{ revealed: string, mode: 'select'|'open' }}
   */
  revealPath(relativePath) {
    const { normalized, absolute } = this._resolvePath(relativePath);
    let stat;
    try {
      stat = fs.statSync(absolute);
    } catch {
      throw new FileError('Path not found', 404);
    }
    const mode = stat.isDirectory() ? 'open' : 'select';
    // `/select,<path>` is one argument with no space after the comma -- that is
    // explorer.exe's syntax, not a typo.
    this.spawnReveal(mode === 'open' ? [absolute] : [`/select,${absolute}`]);
    return { revealed: normalized, mode };
  }

  /**
   * List directory contents (one level deep).
   * @param {string} relativePath - Relative path to directory
   * @param {object} [options]
   * @param {boolean} [options.showHidden=false] - Show dotfiles
   * @returns {{ name: string, path: string, type: string, children: Array }}
   */
  readDir(relativePath, options = {}) {
    const { normalized, absolute } = this._resolvePath(relativePath);

    if (!fs.existsSync(absolute)) {
      throw new FileError('Path not found', 404);
    }

    const stat = fs.statSync(absolute);
    if (!stat.isDirectory()) {
      throw new FileError('Path is not a directory', 400);
    }

    const entries = fs.readdirSync(absolute, { withFileTypes: true });

    const showHidden = options.showHidden || false;
    const filtered = entries.filter(entry => {
      if (!showHidden && entry.name.startsWith('.')) return false;
      if (entry.name === 'node_modules' || entry.name === '.git') return false;
      return true;
    });

    const children = filtered.map(entry => {
      const entryPath = normalized ? normalized + '/' + entry.name : entry.name;
      const fullPath = path.join(absolute, entry.name);
      const isDir = entry.isDirectory();

      const node = {
        name: entry.name,
        path: entryPath.replace(/\\/g, '/'),
        type: isDir ? 'directory' : 'file',
      };

      if (!isDir) {
        try {
          const s = fs.statSync(fullPath);
          node.size = s.size;
          node.modified = s.mtime.toISOString();
        } catch { /* skip stat errors */ }
      }

      return node;
    });

    children.sort((a, b) => {
      if (a.type !== b.type) return a.type === 'directory' ? -1 : 1;
      return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
    });

    return {
      name: normalized ? path.basename(normalized) : path.basename(this.projectRoot),
      path: normalized ? normalized.replace(/\\/g, '/') : '',
      type: 'directory',
      children,
    };
  }

  /**
   * Read a file as the content contract describes it (see `describeFileAt`).
   * @param {string} relativePath
   * @param {{ lines?: number }} [options]
   */
  readFile(relativePath, options = {}) {
    const { normalized, absolute } = this._resolvePath(relativePath);
    return describeFileAt(absolute, normalized.replace(/\\/g, '/'), options);
  }

  /**
   * Write text to a file. Creates parent directories if needed. Refuses (415)
   * to write over an existing file that is not text/markdown, and with
   * `expectedModified` refuses (409) when the file changed since it was read.
   * See `writeTextFileAt`.
   * @param {string} relativePath
   * @param {string} content
   * @param {{ expectedModified?: string }} [options]
   * @returns {{ ok: true, path: string, modified: string }}
   */
  writeFile(relativePath, content, options = {}) {
    const { normalized, absolute } = this._resolvePath(relativePath);
    return writeTextFileAt(absolute, normalized.replace(/\\/g, '/'), content, options);
  }

  /**
   * Create a new file or directory.
   * @param {string} relativePath
   * @param {'file'|'directory'} type
   * @param {string} [content='']
   * @returns {{ ok: true, path: string }}
   */
  createEntry(relativePath, type, content = '') {
    if (!type || !['file', 'directory'].includes(type)) {
      throw new FileError('type must be "file" or "directory"', 400);
    }

    const { normalized, absolute } = this._resolvePath(relativePath);

    if (fs.existsSync(absolute)) {
      throw new FileError('Path already exists', 409);
    }

    if (type === 'directory') {
      ensureDir(absolute);
    } else {
      ensureDir(path.dirname(absolute));
      atomicWrite(absolute, content);
    }

    return { ok: true, path: normalized.replace(/\\/g, '/') };
  }

  /**
   * Rename/move a file or directory.
   * @param {string} oldRelativePath
   * @param {string} newRelativePath
   * @returns {{ ok: true, newPath: string }}
   */
  rename(oldRelativePath, newRelativePath) {
    const oldResolved = this._resolvePath(oldRelativePath);
    const newResolved = this._resolvePath(newRelativePath);

    if (!fs.existsSync(oldResolved.absolute)) {
      throw new FileError('Source path not found', 404);
    }

    if (fs.existsSync(newResolved.absolute)) {
      throw new FileError('Destination already exists', 409);
    }

    ensureDir(path.dirname(newResolved.absolute));
    fs.renameSync(oldResolved.absolute, newResolved.absolute);
    return { ok: true, newPath: newResolved.normalized.replace(/\\/g, '/') };
  }

  /**
   * Delete a file or directory.
   * @param {string} relativePath
   */
  remove(relativePath) {
    const { absolute } = this._resolvePath(relativePath);

    if (absolute === this.projectRoot) {
      throw new FileError('Cannot delete project root', 403);
    }

    if (!fs.existsSync(absolute)) {
      throw new FileError('Path not found', 404);
    }

    const stat = fs.statSync(absolute);
    if (stat.isDirectory()) {
      fs.rmSync(absolute, { recursive: true });
    } else {
      fs.unlinkSync(absolute);
    }

    return { ok: true };
  }

  /**
   * Save an uploaded file (binary-safe) into a target directory, auto-deduping
   * the filename ("name (1).ext") when it already exists. Path-guarded against
   * traversal via the target dir and the sanitized name.
   * @param {string} dirRelative - Target directory (relative; '' = project root)
   * @param {string} originalName - Client-provided filename
   * @param {Buffer} buffer - File contents
   * @returns {{ ok: true, path: string, name: string }}
   */
  writeUpload(dirRelative, originalName, buffer) {
    if (!Buffer.isBuffer(buffer)) throw new FileError('Invalid upload data', 400);
    const { normalized, absolute, finalName } = this._uploadTarget(dirRelative, originalName);
    // Unique temp suffix so concurrent uploads of the same name don't clobber
    // each other's in-flight temp file before the rename.
    const tmp = absolute + '.tmp.' + process.pid + '.' + randomBytes(6).toString('hex');
    fs.writeFileSync(tmp, buffer);
    fs.renameSync(tmp, absolute);
    return { ok: true, path: normalized.split(path.sep).join('/'), name: finalName };
  }

  /**
   * Decide where an upload lands and what it is called: validates the target
   * directory, sanitizes the client-supplied name, dedupes it ("name (1).ext")
   * and ensures the parent exists. Shared by the buffer and staged-file upload
   * paths so there is ONE definition of upload placement -- a second copy is
   * how the two copies start disagreeing about what a safe name is.
   * @param {string} dirRelative
   * @param {string} originalName
   * @returns {{ normalized: string, absolute: string, finalName: string }}
   */
  _uploadTarget(dirRelative, originalName) {
    const dir = dirRelative || '';
    const dirResolved = this._resolvePath(dir);
    if (!fs.existsSync(dirResolved.absolute) || !fs.statSync(dirResolved.absolute).isDirectory()) {
      throw new FileError('Target directory not found', 400);
    }
    const safe = sanitizeUploadName(originalName);
    if (!safe) throw new FileError('Invalid filename', 400);

    const prefix = dir ? dir + '/' : '';
    const dot = safe.lastIndexOf('.');
    const stem = dot > 0 ? safe.slice(0, dot) : safe;
    const ext = dot > 0 ? safe.slice(dot) : '';
    let finalName = safe;
    for (let i = 1; fs.existsSync(this._resolvePath(prefix + finalName).absolute); i++) {
      finalName = `${stem} (${i})${ext}`;
    }

    const { normalized, absolute } = this._resolvePath(prefix + finalName);
    ensureDir(path.dirname(absolute));
    return { normalized, absolute, finalName };
  }

  /**
   * Move an already-staged upload into place. The buffer-based `writeUpload`
   * cannot be used for large files -- buffering 500MB per file in memory is how
   * a few concurrent uploads take the server out -- so big uploads stream to
   * disk first and arrive here as a path.
   *
   * CALLER CONTRACT: `stagedPath` MUST be on the same volume as this service's
   * root. `fs.renameSync` throws EXDEV across volumes on Windows, and
   * `os.tmpdir()` is on C: while a DATA_ROOT is typically not. Stage next to
   * the destination, not in the OS temp dir.
   *
   * @param {string} dirRelative - Target directory (relative; '' = root)
   * @param {string} originalName - Client-provided filename
   * @param {string} stagedPath - Absolute path of the staged file
   * @returns {{ ok: true, path: string, name: string }}
   */
  writeUploadFile(dirRelative, originalName, stagedPath) {
    if (!stagedPath || !fs.existsSync(stagedPath)) throw new FileError('Invalid upload data', 400);
    const { normalized, absolute, finalName } = this._uploadTarget(dirRelative, originalName);
    fs.renameSync(stagedPath, absolute);
    return { ok: true, path: normalized.split(path.sep).join('/'), name: finalName };
  }

  /**
   * Get stat info for a file or directory.
   * @param {string} relativePath
   * @returns {{ type: string, size: number, modified: string }}
   */
  stat(relativePath) {
    const { absolute } = this._resolvePath(relativePath);

    if (!fs.existsSync(absolute)) {
      throw new FileError('Path not found', 404);
    }

    const s = fs.statSync(absolute);
    return {
      type: s.isDirectory() ? 'directory' : 'file',
      size: s.size,
      modified: s.mtime.toISOString(),
    };
  }

  /**
   * Recursively search the project tree for entries whose name contains `query`
   * (case-insensitive). Skips heavy/irrelevant directories, bounds the scan, and
   * caps the result count so a giant tree can never block the event loop.
   * @param {string} query
   * @param {object} [options]
   * @param {boolean} [options.showHidden=false]
   * @param {number} [options.limit=200]
   * @returns {{ query: string, results: Array, truncated: boolean }}
   */
  search(query, options = {}) {
    const q = String(query || '').trim().toLowerCase();
    if (!q) return { query: '', results: [], truncated: false };

    const showHidden = options.showHidden || false;
    const limit = Math.min(Math.max(Number(options.limit) || 200, 1), 500);
    const SKIP = new Set(['node_modules', '.git', '.lancedb', 'dist', '.worktrees', '.cache', '.exsecai']);
    const MAX_SCAN = 30000;
    const MAX_DEPTH = 12;

    const results = [];
    let scanned = 0;
    let truncated = false;

    /** @param {string} absDir @param {string} relDir @param {number} depth */
    const walk = (absDir, relDir, depth) => {
      if (results.length >= limit || depth > MAX_DEPTH) { truncated = truncated || results.length >= limit; return; }
      let entries;
      try { entries = fs.readdirSync(absDir, { withFileTypes: true }); } catch { return; }
      for (const entry of entries) {
        if (results.length >= limit) { truncated = true; return; }
        if (++scanned > MAX_SCAN) { truncated = true; return; }
        const name = entry.name;
        if (!showHidden && name.startsWith('.')) continue;
        if (SKIP.has(name)) continue;
        const rel = (relDir ? relDir + '/' + name : name).replace(/\\/g, '/');
        const abs = path.join(absDir, name);
        const isDir = entry.isDirectory();
        if (name.toLowerCase().includes(q)) {
          const node = { name, path: rel, type: isDir ? 'directory' : 'file' };
          if (!isDir) {
            try { const s = fs.statSync(abs); node.size = s.size; node.modified = s.mtime.toISOString(); } catch { /* skip */ }
          }
          results.push(node);
        }
        if (isDir) walk(abs, rel, depth + 1);
      }
    };
    walk(this.projectRoot, '', 0);

    results.sort((a, b) => {
      if (a.type !== b.type) return a.type === 'directory' ? -1 : 1;
      return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
    });

    return { query: q, results, truncated };
  }
}

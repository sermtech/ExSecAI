import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import express from 'express';
import workspacesRouter from '../scripts/dashboard/server/routes/system/workspaces.js';

// Real temp workspace directory. The parent temp dir is the "outside" we assert
// nothing ever escapes into.
const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'wsupload-outer-'));
const wsDir = path.join(outside, 'workspace');
fs.mkdirSync(path.join(wsDir, 'docs', 'deep'), { recursive: true });

const wsManager = {
  get: (id) => (id === 'ws1' ? { id, directory: wsDir } : null),
};

const app = express();
app.use(express.json());
app.use('/api/workspaces', workspacesRouter(wsManager, wsDir));
const server = app.listen(0);
const base = () => `http://127.0.0.1:${server.address().port}`;
after(() => {
  server.close();
  fs.rmSync(outside, { recursive: true, force: true });
});

/**
 * POST a multipart upload. `dir` goes in the `path` FORM FIELD, exactly like the
 * project route at POST /api/files/upload.
 * @param {string} wsId
 * @param {string|null} dir
 * @param {Array<[string, Buffer]>} entries
 */
function upload(wsId, dir, entries) {
  const fd = new FormData();
  if (dir !== null) fd.append('path', dir);
  for (const [name, bytes] of entries) {
    fd.append('files', new Blob([bytes]), name);
  }
  return fetch(`${base()}/api/workspaces/${wsId}/files/upload`, { method: 'POST', body: fd });
}

test('uploads into a nested workspace directory and writes the exact bytes', async () => {
  const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0x10]);
  const res = await upload('ws1', 'docs/deep', [['logo.png', bytes]]);
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.deepEqual(body.saved.map((s) => s.path), ['docs/deep/logo.png']);
  assert.equal(body.saved[0].name, 'logo.png');
  const onDisk = fs.readFileSync(path.join(wsDir, 'docs', 'deep', 'logo.png'));
  assert.deepEqual([...onDisk], [...bytes]);
});

test('uploads to the workspace root when no path field is sent', async () => {
  const res = await upload('ws1', null, [['root.txt', Buffer.from('at the root')]]);
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.equal(body.saved[0].path, 'root.txt');
  assert.equal(fs.readFileSync(path.join(wsDir, 'root.txt'), 'utf8'), 'at the root');
});

test('a name collision produces "name (1).ext" and never overwrites the original', async () => {
  const first = await upload('ws1', 'docs', [['notes.txt', Buffer.from('original')]]);
  assert.equal(first.status, 201);
  const second = await upload('ws1', 'docs', [['notes.txt', Buffer.from('second')]]);
  assert.equal(second.status, 201);
  const body = await second.json();
  assert.equal(body.saved[0].name, 'notes (1).txt');
  assert.equal(body.saved[0].path, 'docs/notes (1).txt');
  assert.equal(fs.readFileSync(path.join(wsDir, 'docs', 'notes.txt'), 'utf8'), 'original');
  assert.equal(fs.readFileSync(path.join(wsDir, 'docs', 'notes (1).txt'), 'utf8'), 'second');
});

test('a traversal in the path field is refused with 400 and writes nothing outside the root', async () => {
  const res = await upload('ws1', '../escape-dir', [['evil.txt', Buffer.from('nope')]]);
  assert.equal(res.status, 400);
  assert.ok(!fs.existsSync(path.join(outside, 'escape-dir')), 'traversal dir was created');
  assert.ok(!fs.existsSync(path.join(outside, 'evil.txt')), 'file escaped the workspace');
});

test('a traversal in the filename is sanitized to a basename inside the workspace', async () => {
  const res = await upload('ws1', 'docs', [['../../evil.txt', Buffer.from('nope')]]);
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.equal(body.saved[0].path, 'docs/evil.txt');
  assert.ok(!fs.existsSync(path.join(outside, 'evil.txt')), 'file escaped the workspace');
  assert.ok(fs.existsSync(path.join(wsDir, 'docs', 'evil.txt')));
});

test('an unknown workspace id returns 404', async () => {
  const res = await upload('nope', '', [['a.txt', Buffer.from('a')]]);
  assert.equal(res.status, 404);
});

test('no files sent returns 400', async () => {
  const fd = new FormData();
  fd.append('path', 'docs');
  const res = await fetch(`${base()}/api/workspaces/ws1/files/upload`, { method: 'POST', body: fd });
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.match(body.error, /no files/i);
});

// --- download-zip ---

/**
 * List entry names from a zip by walking its central directory.
 * @param {Buffer} buf
 * @returns {string[]}
 */
function listZipEntries(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  assert.notEqual(eocd, -1, 'no end-of-central-directory record found');
  const total = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  const names = [];
  for (let n = 0; n < total; n++) {
    assert.equal(buf.readUInt32LE(off), 0x02014b50, 'bad central directory signature');
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    names.push(buf.toString('utf8', off + 46, off + 46 + nameLen));
    off += 46 + nameLen + extraLen + commentLen;
  }
  return names;
}

test('zips a workspace directory, excluding .git and node_modules', async () => {
  fs.mkdirSync(path.join(wsDir, 'bundle', '.git'), { recursive: true });
  fs.mkdirSync(path.join(wsDir, 'bundle', 'node_modules', 'pkg'), { recursive: true });
  fs.writeFileSync(path.join(wsDir, 'bundle', 'a.txt'), 'alpha');
  fs.writeFileSync(path.join(wsDir, 'bundle', '.git', 'config'), 'vcs');
  fs.writeFileSync(path.join(wsDir, 'bundle', 'node_modules', 'pkg', 'index.js'), 'dep');

  const res = await fetch(`${base()}/api/workspaces/ws1/files/download-zip?path=bundle`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'application/zip');
  assert.equal(res.headers.get('content-disposition'), 'attachment; filename="bundle.zip"');
  const entries = listZipEntries(Buffer.from(await res.arrayBuffer()));
  assert.ok(entries.includes('a.txt'), `missing a.txt in ${entries.join(',')}`);
  assert.ok(!entries.includes('.git/config'), `.git leaked: ${entries.join(',')}`);
  assert.ok(!entries.includes('node_modules/pkg/index.js'), `node_modules leaked: ${entries.join(',')}`);
});

test('zip of a file path (not a directory) returns 400', async () => {
  const res = await fetch(`${base()}/api/workspaces/ws1/files/download-zip?path=root.txt`);
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.equal(body.error, 'Path is not a directory');
});

test('zip of a traversal path is refused', async () => {
  const res = await fetch(`${base()}/api/workspaces/ws1/files/download-zip?path=..%2F`);
  assert.equal(res.status, 400);
});

test('zip on an unknown workspace id returns 404', async () => {
  const res = await fetch(`${base()}/api/workspaces/nope/files/download-zip?path=bundle`);
  assert.equal(res.status, 404);
});

import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import express from 'express';
import filesRouter from '../scripts/dashboard/server/routes/content/files.js';

// The project file browser is rooted at DATA_ROOT in production; here it is
// rooted at a temp dir so the test owns its own tree and never depends on the
// machine's EXSECAI_DATA_DIR.
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fileszip-'));
fs.mkdirSync(path.join(root, 'bundle', 'sub'), { recursive: true });
fs.mkdirSync(path.join(root, 'bundle', '.git'), { recursive: true });
fs.mkdirSync(path.join(root, 'bundle', 'node_modules', 'pkg'), { recursive: true });
fs.writeFileSync(path.join(root, 'bundle', 'a.txt'), 'alpha');
fs.writeFileSync(path.join(root, 'bundle', '.hidden.txt'), 'shh');
fs.writeFileSync(path.join(root, 'bundle', 'sub', 'b.txt'), 'beta');
fs.writeFileSync(path.join(root, 'bundle', '.git', 'config'), 'vcs');
fs.writeFileSync(path.join(root, 'bundle', 'node_modules', 'pkg', 'index.js'), 'dep');
fs.writeFileSync(path.join(root, 'loose.txt'), 'not a directory');

const app = express();
app.use(express.json());
app.use('/api/files', filesRouter(root));
const server = app.listen(0);
const base = () => `http://127.0.0.1:${server.address().port}`;
after(() => {
  server.close();
  fs.rmSync(root, { recursive: true, force: true });
});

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

test('zips a project directory, excluding .git and node_modules', async () => {
  const res = await fetch(`${base()}/api/files/download-zip?path=bundle`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'application/zip');
  assert.equal(res.headers.get('content-disposition'), 'attachment; filename="bundle.zip"');
  const entries = listZipEntries(Buffer.from(await res.arrayBuffer()));
  assert.ok(entries.includes('a.txt'), `missing a.txt in ${entries.join(',')}`);
  assert.ok(entries.includes('sub/b.txt'), `missing sub/b.txt in ${entries.join(',')}`);
  assert.ok(entries.includes('.hidden.txt'), `missing .hidden.txt in ${entries.join(',')}`);
  assert.ok(!entries.includes('.git/config'), `.git leaked: ${entries.join(',')}`);
  assert.ok(!entries.includes('node_modules/pkg/index.js'), `node_modules leaked: ${entries.join(',')}`);
});

test('zip of a file path (not a directory) returns 400', async () => {
  const res = await fetch(`${base()}/api/files/download-zip?path=loose.txt`);
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.equal(body.error, 'Path is not a directory');
});

test('zip of a missing path returns 404', async () => {
  const res = await fetch(`${base()}/api/files/download-zip?path=nope`);
  assert.equal(res.status, 404);
  const body = await res.json();
  assert.equal(body.error, 'Path not found');
});

test('zip of a traversal path is refused', async () => {
  const res = await fetch(`${base()}/api/files/download-zip?path=..%2F`);
  assert.equal(res.status, 400);
});

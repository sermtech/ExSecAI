import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import express from 'express';
import { FileService } from '../scripts/dashboard/server/lib/file-service.js';
import { handleServiceError } from '../scripts/dashboard/server/lib/route-helpers.js';
import { sendDirectoryZip, safeHeaderName } from '../scripts/dashboard/server/lib/zip-download.js';

// Temp tree with the two hard-excluded dirs plus a dotfile (dot:true keeps it).
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zipdl-'));
fs.mkdirSync(path.join(root, 'bundle', 'sub'), { recursive: true });
fs.mkdirSync(path.join(root, 'bundle', '.git'), { recursive: true });
fs.mkdirSync(path.join(root, 'bundle', 'node_modules', 'pkg'), { recursive: true });
fs.writeFileSync(path.join(root, 'bundle', 'a.txt'), 'alpha');
fs.writeFileSync(path.join(root, 'bundle', '.hidden.txt'), 'shh');
fs.writeFileSync(path.join(root, 'bundle', 'sub', 'b.txt'), 'beta');
fs.writeFileSync(path.join(root, 'bundle', '.git', 'config'), 'vcs');
fs.writeFileSync(path.join(root, 'bundle', 'node_modules', 'pkg', 'index.js'), 'dep');
fs.writeFileSync(path.join(root, 'loose.txt'), 'not a directory');

const fileSvc = new FileService(root);

const app = express();
app.get('/zip', (req, res) => {
  try {
    sendDirectoryZip(res, fileSvc, req.query.path || '');
  } catch (err) {
    handleServiceError(res, err);
  }
});

const server = app.listen(0);
const base = () => `http://127.0.0.1:${server.address().port}`;
after(() => {
  server.close();
  fs.rmSync(root, { recursive: true, force: true });
});

/**
 * List entry names from a zip by walking its central directory (no zip64 in
 * these tiny fixtures, so the plain EOCD record is enough).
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

test('streams a zip named after the directory, excluding .git and node_modules', async () => {
  const res = await fetch(`${base()}/zip?path=bundle`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'application/zip');
  assert.equal(res.headers.get('content-disposition'), 'attachment; filename="bundle.zip"');

  const entries = listZipEntries(Buffer.from(await res.arrayBuffer()));
  assert.ok(entries.includes('a.txt'), `missing a.txt in ${entries.join(',')}`);
  assert.ok(entries.includes('sub/b.txt'), `missing sub/b.txt in ${entries.join(',')}`);
  assert.ok(entries.includes('.hidden.txt'), `missing .hidden.txt in ${entries.join(',')}`);
  assert.ok(!entries.includes('.git/config'), `.git content leaked: ${entries.join(',')}`);
  assert.ok(
    !entries.includes('node_modules/pkg/index.js'),
    `node_modules content leaked: ${entries.join(',')}`
  );
});

// Folder names are user-created through the file browser, so the basename
// reaching Content-Disposition is attacker-influenced text: a raw quote ends
// the filename parameter early and the remainder is read as further header
// parameters. NOTE: a quote cannot appear in a real directory name on Windows
// (NTFS forbids it), so that case is exercised at the unit level; the
// integration test below uses a Windows-legal odd name purely to prove the
// sanitizer is actually wired into the header.
test('safeHeaderName strips what would break the filename parameter', () => {
  assert.equal(safeHeaderName('we"ird'), 'weird');
  assert.equal(safeHeaderName('a";attachment;x="b'), 'aattachmentx=b');
  assert.equal(safeHeaderName('back\\slash'), 'backslash');
  assert.equal(safeHeaderName('line\r\nInjected: yes'), 'lineInjected: yes');
  assert.equal(safeHeaderName('ordinary name-1_2'), 'ordinary name-1_2');
});

test('the sanitizer is wired into the streamed header', async () => {
  const odd = 'we;ird name';
  fs.mkdirSync(path.join(root, odd), { recursive: true });
  fs.writeFileSync(path.join(root, odd, 'c.txt'), 'gamma');

  const res = await fetch(`${base()}/zip?path=${encodeURIComponent(odd)}`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-disposition'), 'attachment; filename="weird name.zip"');
});

test('a non-directory path is refused with 400', async () => {
  const res = await fetch(`${base()}/zip?path=loose.txt`);
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.equal(body.error, 'Path is not a directory');
});

test('a missing path lets the FileError propagate as 404', async () => {
  const res = await fetch(`${base()}/zip?path=nope`);
  assert.equal(res.status, 404);
  const body = await res.json();
  assert.equal(body.error, 'Path not found');
});

import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { saveUpload, savePdfUpload } from '../scripts/dashboard/server/lib/pdf-uploads.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'saveup-'));

test('saveUpload writes into the uploads dir with the prefix and a sanitized name', () => {
  const root = tmp();
  const p = saveUpload(root, 'my budget (1).xlsx', Buffer.from('abc'), 'wa-file');
  assert.equal(path.dirname(p), path.join(root, '.dashboard-uploads'));
  assert.match(path.basename(p), /^wa-file-\d+-[a-z0-9]+-my_budget__1_.xlsx$/);
  assert.equal(fs.readFileSync(p, 'utf8'), 'abc');
});

test('saveUpload refuses an empty buffer', () => {
  assert.throws(() => saveUpload(tmp(), 'a.bin', Buffer.alloc(0), 'wa'), /Empty upload/);
});

test('savePdfUpload still checks the PDF header and uses the pdf prefix', () => {
  const root = tmp();
  assert.throws(() => savePdfUpload(root, 'a.pdf', Buffer.from('nope').toString('base64')), /missing %PDF/);
  const p = savePdfUpload(root, 'a.pdf', Buffer.from('%PDF-1.4').toString('base64'));
  assert.match(path.basename(p), /^pdf-\d+-/);
});

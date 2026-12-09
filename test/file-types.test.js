// The ONE file-type table (docs/plans/2026-10-01-one-file-system.md). Pure: no fs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  FILE_KIND_EXTENSIONS, kindOf, mimeOf, isEditableKind, extOf,
} from '../scripts/dashboard/server/lib/file-types.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

test('FILE_KIND_EXTENSIONS has exactly the seven kinds, each a sorted lowercase array with no dots', () => {
  assert.deepEqual(Object.keys(FILE_KIND_EXTENSIONS).sort(),
    ['audio', 'binary', 'image', 'markdown', 'pdf', 'text', 'video']);
  for (const [kind, exts] of Object.entries(FILE_KIND_EXTENSIONS)) {
    assert.ok(Array.isArray(exts), kind);
    assert.deepEqual(exts, [...exts].sort(), `${kind} is sorted`);
    for (const e of exts) assert.match(e, /^[a-z0-9]+$/, `${kind}: ${e}`);
  }
});

test('no extension belongs to two kinds', () => {
  const seen = new Map();
  for (const [kind, exts] of Object.entries(FILE_KIND_EXTENSIONS)) {
    for (const e of exts) {
      assert.ok(!seen.has(e), `${e} is in both ${seen.get(e)} and ${kind}`);
      seen.set(e, kind);
    }
  }
});

test('the contract tables for markdown, image, pdf, video, audio are exact', () => {
  assert.deepEqual(FILE_KIND_EXTENSIONS.markdown, ['markdown', 'md']);
  assert.deepEqual(FILE_KIND_EXTENSIONS.image, ['avif', 'bmp', 'gif', 'ico', 'jpeg', 'jpg', 'png', 'svg', 'webp']);
  assert.deepEqual(FILE_KIND_EXTENSIONS.pdf, ['pdf']);
  assert.deepEqual(FILE_KIND_EXTENSIONS.video, ['m4v', 'mov', 'mp4', 'ogv', 'webm']);
  assert.deepEqual(FILE_KIND_EXTENSIONS.audio, ['aac', 'flac', 'm4a', 'mp3', 'oga', 'ogg', 'opus', 'wav']);
});

test('text = old server TEXT_EXTENSIONS + client CODE_EXTS + jsonl/ini/toml/tsv, minus md and svg', () => {
  const oldServer = ['txt', 'json', 'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'css', 'scss', 'less', 'html', 'htm',
    'xml', 'yaml', 'yml', 'py', 'java', 'c', 'cpp', 'h', 'hpp', 'go', 'rs', 'rb', 'php', 'sh', 'bash', 'bat',
    'ps1', 'cmd', 'sql', 'log', 'env', 'gitignore', 'gitattributes', 'editorconfig', 'prettierrc', 'eslintrc',
    'toml', 'ini', 'cfg', 'conf', 'vue', 'svelte', 'astro', 'lock', 'csv'];
  const clientCode = ['js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'py', 'java', 'c', 'cpp', 'h', 'go', 'rs', 'rb',
    'php', 'css', 'scss', 'html', 'xml', 'yaml', 'yml', 'json', 'sql', 'sh', 'bat', 'ps1', 'vue', 'svelte'];
  const expected = [...new Set([...oldServer, ...clientCode, 'jsonl', 'ini', 'toml', 'tsv'])].sort();
  assert.deepEqual(FILE_KIND_EXTENSIONS.text, expected);
});

test('kindOf: known kinds, case-insensitive, unknown is null', () => {
  assert.equal(kindOf('a/b/Photo.JPG'), 'image');
  assert.equal(kindOf('C:\\x\\notes.md'), 'markdown');
  assert.equal(kindOf('clip.mp4'), 'video');
  assert.equal(kindOf('song.mp3'), 'audio');
  assert.equal(kindOf('doc.pdf'), 'pdf');
  assert.equal(kindOf('x.ts'), 'text');
  assert.equal(kindOf('report.docx'), 'binary');
  assert.equal(kindOf('archive.zip'), 'binary');
  assert.equal(kindOf('IMG_1.HEIC'), 'binary');
  assert.equal(kindOf('data.weird'), null);
  assert.equal(kindOf('Makefile'), null);
  assert.equal(kindOf('.env'), null, 'a leading-dot name has no extension');
});

test('extOf matches the client rule: lowercase, no dot, "" for none or a dotfile', () => {
  assert.equal(extOf('a.B.TXT'), 'txt');
  assert.equal(extOf('dir.d/noext'), '');
  assert.equal(extOf('.gitignore'), '');
  assert.equal(extOf('dir\\.hidden'), '');
});

test('mimeOf: one map, octet-stream default', () => {
  assert.equal(mimeOf('a.jpg'), 'image/jpeg');
  assert.equal(mimeOf('a.svg'), 'image/svg+xml');
  assert.equal(mimeOf('a.pdf'), 'application/pdf');
  assert.equal(mimeOf('a.mp4'), 'video/mp4');
  assert.equal(mimeOf('a.mp3'), 'audio/mpeg');
  assert.equal(mimeOf('a.docx'), 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
  assert.equal(mimeOf('a.unknownext'), 'application/octet-stream');
  assert.equal(mimeOf('noext'), 'application/octet-stream');
});

test('every image/pdf/video/audio extension has a non-default MIME', () => {
  for (const kind of ['image', 'pdf', 'video', 'audio']) {
    for (const e of FILE_KIND_EXTENSIONS[kind]) {
      assert.notEqual(mimeOf(`x.${e}`), 'application/octet-stream', e);
    }
  }
});

test('isEditableKind: only text and markdown', () => {
  assert.equal(isEditableKind('text'), true);
  assert.equal(isEditableKind('markdown'), true);
  for (const k of ['image', 'pdf', 'video', 'audio', 'binary', null]) assert.equal(isEditableKind(k), false, String(k));
});

test('file-types.js is PURE: it imports nothing', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'dashboard', 'server', 'lib', 'file-types.js'), 'utf8');
  assert.doesNotMatch(src, /^\s*import\s/m);
  assert.doesNotMatch(src, /require\(/);
});

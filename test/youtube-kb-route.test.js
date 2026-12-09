import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import youtubeRouter from '../scripts/dashboard/server/routes/content/youtube.js';

/**
 * The only path in this feature that WRITES. It takes a theme off the wire and
 * that theme chooses a directory, so it is where a traversal would land.
 */
let server;
let base;
let root;

before(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'yt-kb-'));
  const kb = path.join(root, 'MEMORY', 'knowledge');
  fs.mkdirSync(path.join(kb, 'trading'), { recursive: true });
  fs.mkdirSync(path.join(kb, 'health'), { recursive: true });
  fs.mkdirSync(path.join(kb, '.hidden'), { recursive: true });

  const app = express();
  app.use(express.json());
  app.use('/api/youtube', youtubeRouter(root, { executor: async () => ({}) }));
  server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}/api/youtube`;
});

after(() => { server?.close(); fs.rmSync(root, { recursive: true, force: true }); });

const post = (body) => fetch(`${base}/kb/save`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

const NOTE = {
  url: 'https://www.youtube.com/watch?v=abcdefghijk',
  videoId: 'abcdefghijk',
  title: 'Market regimes tested',
  author: 'Algovibes',
  summary: '## TLDR\nregimes matter',
  transcript: 'raw transcript text',
};

describe('GET /kb/themes', () => {
  it('lists the folders that exist, sorted', async () => {
    const body = await (await fetch(`${base}/kb/themes`)).json();
    assert.deepEqual(body.themes, ['health', 'trading']);
  });

  it('does not offer hidden directories as filing options', async () => {
    const body = await (await fetch(`${base}/kb/themes`)).json();
    assert.equal(body.themes.includes('.hidden'), false);
  });
});

describe('POST /kb/save', () => {
  it('files the note under the chosen theme, author-first', async () => {
    const res = await post({ ...NOTE, theme: 'trading' });
    assert.equal(res.status, 201);
    const body = await res.json();
    assert.equal(body.name, 'algovibes_market-regimes-tested.md');

    const written = fs.readFileSync(body.path, 'utf8');
    assert.match(written, /source: https:\/\/www\.youtube\.com\/watch\?v=abcdefghijk/);
    // The summary is the part that was being thrown away before.
    assert.ok(written.indexOf('regimes matter') < written.indexOf('raw transcript text'));
    assert.equal(path.basename(path.dirname(body.path)), 'trading');
  });

  // The theme CHOOSES the directory, so it must be whitelisted before it is
  // joined -- the same rule the workspace `?branch=` segment needed.
  it('refuses a traversal and writes nothing outside the knowledge base', async () => {
    const res = await post({ ...NOTE, theme: '../../../escaped' });
    assert.equal(res.status, 400);
    assert.equal(fs.existsSync(path.join(root, 'escaped')), false);
    assert.equal(fs.existsSync(path.join(os.tmpdir(), 'escaped')), false);
  });

  it('refuses a theme that does not exist rather than creating one', async () => {
    const res = await post({ ...NOTE, theme: 'cryptocurrency' });
    assert.equal(res.status, 400);
    assert.equal(fs.existsSync(path.join(root, 'MEMORY', 'knowledge', 'cryptocurrency')), false);
  });

  it('refuses a note with nothing in it', async () => {
    const res = await post({ ...NOTE, theme: 'health', summary: null, transcript: '' });
    assert.equal(res.status, 400);
  });

  it('requires the video it came from', async () => {
    assert.equal((await post({ theme: 'health' })).status, 400);
  });

  // Overwriting a hand-curated note silently is the failure that costs work.
  it('refuses to clobber an existing note unless asked', async () => {
    const first = await post({ ...NOTE, theme: 'health' });
    assert.equal(first.status, 201);
    const again = await post({ ...NOTE, theme: 'health', summary: 'DIFFERENT' });
    assert.equal(again.status, 409);
    assert.doesNotMatch(fs.readFileSync((await first.json()).path, 'utf8'), /DIFFERENT/);
  });

  it('overwrites when explicitly asked', async () => {
    const res = await post({ ...NOTE, theme: 'health', summary: 'REPLACED', overwrite: true });
    assert.equal(res.status, 201);
    assert.match(fs.readFileSync((await res.json()).path, 'utf8'), /REPLACED/);
  });

  // The client must not be able to name the file: a filename that is a path is
  // a write outside the theme folder.
  it('ignores a client-supplied filename and derives its own', async () => {
    const res = await post({
      ...NOTE, theme: 'trading', title: 'ok', filename: '../../pwned.md', name: '../../pwned.md',
    });
    assert.equal(res.status, 201);
    const body = await res.json();
    assert.doesNotMatch(body.name, /[/\\]/);
    assert.equal(fs.existsSync(path.join(root, 'pwned.md')), false);
  });
});

// The ONE content contract (docs/plans/2026-10-01-one-file-system.md) on all
// four content routes: files, workspaces, ralph-loops, workflow output-content.
// Each route keeps its own root; the read/write behaviour must be identical.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import express from 'express';
import filesRouter from '../scripts/dashboard/server/routes/content/files.js';
import workspacesRouter from '../scripts/dashboard/server/routes/system/workspaces.js';
import ralphLoopsRouter from '../scripts/dashboard/server/routes/orchestration/ralph-loops.js';
import workflowsRouter from '../scripts/dashboard/server/routes/orchestration/workflows.js';

const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x02, 0x03]);
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70]), Buffer.alloc(300, 7)]);
const DOCX = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x06, 0x00, 0x08, 0x00, 0x00, 0x00, 0xff, 0x00]);

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'file-content-routes-'));
fs.mkdirSync(path.join(dataRoot, 'CONFIG', 'ralph-loops'), { recursive: true });

// --- fixture roots, one per surface ---
const filesRoot = path.join(dataRoot, 'files-root');
const wsRoot = path.join(dataRoot, 'ws-root');
const ralphRoot = path.join(dataRoot, 'RALPH', 'loop1');
const wfDir = path.join(dataRoot, 'WORKFLOWS', 'demo-wf');
fs.mkdirSync(filesRoot, { recursive: true });
fs.mkdirSync(wsRoot, { recursive: true });
fs.mkdirSync(path.join(wfDir, 'output'), { recursive: true });
fs.writeFileSync(path.join(wfDir, 'workflow.json'),
  JSON.stringify({ id: 'wf_fc', name: 'Demo', version: 1, phases: [] }, null, 2));

let server;
const base = () => `http://127.0.0.1:${server.address().port}`;

before(() => {
  const app = express();
  app.use(express.json());
  app.use('/api/files', filesRouter(filesRoot));
  app.use('/api/workspaces', workspacesRouter({ get: (id) => (id === 'ws1' ? { id, directory: wsRoot } : null) }, wsRoot));
  app.use('/api/ralph-loops', ralphLoopsRouter(path.join(dataRoot, 'CONFIG'), dataRoot, {}));
  app.use('/api/workflows', workflowsRouter(path.join(dataRoot, 'CONFIG'), dataRoot));
  server = app.listen(0);
  // Planted AFTER construction: the ralph router reconciles loops at startup.
  fs.mkdirSync(ralphRoot, { recursive: true });
  const cfg = { id: 'loop1', name: 'L', directory: ralphRoot, agent: 'pi', mode: 'prd', status: 'idle', pid: null };
  fs.writeFileSync(path.join(ralphRoot, 'ralph-loop.json'), JSON.stringify(cfg));
  fs.writeFileSync(path.join(dataRoot, 'CONFIG', 'ralph-loops', 'loop1.json'), JSON.stringify({ id: 'loop1', directory: ralphRoot }));
});
after(() => {
  server?.close();
  fs.rmSync(dataRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
});

const json = (method, url, body) => fetch(base() + url, {
  method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

const SURFACES = [
  {
    name: 'files', dir: filesRoot, prefix: '',
    read: (rel) => `/api/files/content?path=${encodeURIComponent(rel)}`,
    write: (rel, body) => json('POST', '/api/files/content', { path: rel, ...body }),
  },
  {
    name: 'workspaces', dir: wsRoot, prefix: '',
    read: (rel) => `/api/workspaces/ws1/files/content?path=${encodeURIComponent(rel)}`,
    write: (rel, body) => json('PUT', '/api/workspaces/ws1/files/content', { path: rel, ...body }),
  },
  {
    name: 'ralph-loops', dir: ralphRoot, prefix: '',
    read: (rel) => `/api/ralph-loops/loop1/files/content?path=${encodeURIComponent(rel)}`,
    write: (rel, body) => json('POST', '/api/ralph-loops/loop1/files/content', { path: rel, ...body }),
  },
  {
    name: 'workflow output-content', dir: wfDir, prefix: 'output/',
    read: (rel) => `/api/workflows/demo-wf/output-content/${rel.split('/').map(encodeURIComponent).join('/')}`,
    write: (rel, body) => json('PUT', `/api/workflows/demo-wf/output-content/${rel.split('/').map(encodeURIComponent).join('/')}`, body),
  },
];

const withQuery = (url, q) => url + (url.includes('?') ? '&' : '?') + q;

for (const s of SURFACES) {
  describe(`content route: ${s.name}`, () => {
    const put = (name, data) => fs.writeFileSync(path.join(s.dir, s.prefix + name), data);
    const rel = (name) => s.prefix + name;
    before(() => {
      put('a.ts', 'const a = 1;');
      put('p.jpg', JPG);
      put('i.svg', '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
      put('v.mp4', MP4);
      put('d.docx', DOCX);
      put('notes.weird', 'plain words');
      put('page.html', '<script>alert(1)</script>');
    });

    test('a .ts file is JSON text with content', async () => {
      const r = await fetch(base() + s.read(rel('a.ts')));
      assert.equal(r.status, 200);
      const b = await r.json();
      assert.equal(b.fileType, 'text');
      assert.equal(b.content, 'const a = 1;');
    });

    test('an unknown-extension text file is sniffed to text', async () => {
      const b = await (await fetch(base() + s.read(rel('notes.weird')))).json();
      assert.equal(b.fileType, 'text');
      assert.equal(b.content, 'plain words');
    });

    test('a JPG is metadata JSON; ?raw=1 is the identical bytes, typed, nosniff', async () => {
      const meta = await (await fetch(base() + s.read(rel('p.jpg')))).json();
      assert.equal(meta.fileType, 'image');
      assert.equal(meta.binary, true);
      assert.equal(meta.mime, 'image/jpeg');
      assert.equal(meta.content, undefined);
      assert.equal(meta.absolute, undefined, 'no absolute path leaks');
      const raw = await fetch(base() + withQuery(s.read(rel('p.jpg')), 'raw=1'));
      assert.equal(raw.status, 200);
      assert.equal(raw.headers.get('content-type'), 'image/jpeg');
      assert.equal(raw.headers.get('x-content-type-options'), 'nosniff');
      assert.deepEqual(Buffer.from(await raw.arrayBuffer()), JPG);
    });

    test('a DOCX is binary metadata, never decoded', async () => {
      const b = await (await fetch(base() + s.read(rel('d.docx')))).json();
      assert.equal(b.fileType, 'binary');
      assert.equal(b.content, undefined);
    });

    test('raw MP4 answers Range with 206', async () => {
      const r = await fetch(base() + withQuery(s.read(rel('v.mp4')), 'raw=1'), { headers: { Range: 'bytes=0-99' } });
      assert.equal(r.status, 206);
      assert.equal(r.headers.get('content-type'), 'video/mp4');
      assert.deepEqual(Buffer.from(await r.arrayBuffer()), MP4.subarray(0, 100));
    });

    test('raw SVG is sandboxed; raw HTML is text/plain', async () => {
      const svg = await fetch(base() + withQuery(s.read(rel('i.svg')), 'raw=1'));
      assert.equal(svg.headers.get('content-type'), 'image/svg+xml');
      assert.equal(svg.headers.get('content-security-policy'), 'sandbox');
      const html = await fetch(base() + withQuery(s.read(rel('page.html')), 'raw=1'));
      assert.equal(html.headers.get('content-type'), 'text/plain; charset=utf-8');
    });

    test('writing over a DOCX is 415 and the bytes survive', async () => {
      const r = await s.write(rel('d.docx'), { content: 'garbage' });
      assert.equal(r.status, 415);
      assert.deepEqual(fs.readFileSync(path.join(s.dir, rel('d.docx'))), DOCX);
    });

    test('a stale expectedModified is 409 with the current text; a fresh one writes', async () => {
      const stale = await s.write(rel('a.ts'), { content: 'x', expectedModified: '2000-01-01T00:00:00.000Z' });
      assert.equal(stale.status, 409);
      const body = await stale.json();
      assert.equal(body.current.content, 'const a = 1;');
      const ok = await s.write(rel('a.ts'), { content: 'const b = 2;', expectedModified: body.current.modified });
      assert.equal(ok.status, 200);
      assert.equal(fs.readFileSync(path.join(s.dir, rel('a.ts')), 'utf8'), 'const b = 2;');
    });
  });
}

test('workflow output-content still accepts ?meta=1 (now the default, a no-op)', async () => {
  const b = await (await fetch(`${base()}/api/workflows/demo-wf/output-content/output/p.jpg?meta=1`)).json();
  assert.equal(b.fileType, 'image');
  assert.equal(b.binary, true);
});

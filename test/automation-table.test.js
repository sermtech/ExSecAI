/**
 * The `table` capability: CSV tables in `AUTOMATIONS/<name>/data/`.
 *
 * Every test runs against a THROWAWAY data root in the OS temp dir, never the live
 * one, and asserts BYTES on disk, because "the row was returned" and "the file is
 * right" are different claims. The cross-process lock is proved with real child
 * processes; a single process cannot lose an update to itself.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { TABLE_NAME_RE as HOST_TABLE_NAME_RE, resolveAutomationDataDir, resolveAutomationTableFile } from '../scripts/core/automation-paths.js';
import { createAutomationCapabilities } from '../scripts/supervisor/automation-capabilities.js';
import { createPreviewCapabilities } from '../scripts/supervisor/automation-preview.js';
import { createTableStore } from '../scripts/supervisor/automation-table.js';
import { TABLE_NAME_RE as DEFINE_TABLE_NAME_RE, malformedAction } from '../scripts/automation/src/graph/define.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CODE_ROOT = path.join(HERE, '..');
const STORE_URL = pathToFileURL(path.join(CODE_ROOT, 'scripts', 'supervisor', 'automation-table.js')).href;
const AUTOMATION = 'demo';

function seed(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'table-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'AUTOMATIONS', AUTOMATION), { recursive: true });
  return root;
}
const store = (root, options = {}) => createTableStore({ dataRoot: root, automation: AUTOMATION, ...options });
const csvOf = (root, table) => fs.readFileSync(resolveAutomationTableFile(root, AUTOMATION, table), 'utf8');
const shipTable = (root, table, text) => {
  fs.mkdirSync(resolveAutomationDataDir(root, AUTOMATION), { recursive: true });
  fs.writeFileSync(resolveAutomationTableFile(root, AUTOMATION, table), text);
};

test('DRIFT: the table-name rule in define.ts and in core/automation-paths.js is the same', () => {
  assert.equal(DEFINE_TABLE_NAME_RE.source, HOST_TABLE_NAME_RE.source);
});

test('append to a missing table creates data/<name>.csv with the row\'s columns as the header, exact bytes', async (t) => {
  const root = seed(t);
  const row = await store(root).append('clients', { name: 'Ann Lee', email: 'ann@x.org' });
  assert.deepEqual(row, { name: 'Ann Lee', email: 'ann@x.org' });
  assert.equal(csvOf(root, 'clients'), 'name,email\r\nAnn Lee,ann@x.org\r\n');
  assert.deepEqual(fs.readdirSync(resolveAutomationDataDir(root, AUTOMATION)).filter((f) => !f.startsWith('.')), ['clients.csv']);
});

test('append with a column the header lacks adds the column and pads the older rows', async (t) => {
  const root = seed(t);
  shipTable(root, 'clients', 'name,email\r\nAnn,ann@x.org\r\n');
  const row = await store(root).append('clients', { name: 'Bo', phone: '555' });
  assert.deepEqual(row, { name: 'Bo', email: '', phone: '555' });
  assert.equal(csvOf(root, 'clients'), 'name,email,phone\r\nAnn,ann@x.org,\r\nBo,,555\r\n');
});

test('values are written as text: numbers and booleans printed, structures as JSON, nothing as empty, quoting applied', async (t) => {
  const root = seed(t);
  await store(root).append('log', { n: 7, ok: true, gone: null, list: ['a', 'b'], note: 'say "hi", ok\nline2' });
  assert.equal(
    csvOf(root, 'log'),
    'n,ok,gone,list,note\r\n7,true,,"[""a"",""b""]","say ""hi"", ok\nline2"\r\n',
  );
});

test('read returns every row as text; a header-only table is an empty list', async (t) => {
  const root = seed(t);
  shipTable(root, 'clients', 'name,email\r\nAnn,ann@x.org\r\nBo,bo@x.org\r\n');
  shipTable(root, 'empty', 'name\r\n');
  assert.deepEqual(await store(root).read('clients'), [{ name: 'Ann', email: 'ann@x.org' }, { name: 'Bo', email: 'bo@x.org' }]);
  assert.deepEqual(await store(root).read('empty'), []);
});

test('lookup returns the FIRST row that matches exactly, or null; a number matches its text', async (t) => {
  const root = seed(t);
  shipTable(root, 'clients', 'id,email\r\n1,a@x.org\r\n2,b@x.org\r\n2,dup@x.org\r\n');
  const s = store(root);
  assert.deepEqual(await s.lookup('clients', 'email', 'b@x.org'), { id: '2', email: 'b@x.org' });
  assert.deepEqual(await s.lookup('clients', 'id', 2), { id: '2', email: 'b@x.org' }, 'the first of two');
  assert.equal(await s.lookup('clients', 'email', 'B@x.org'), null, 'matching is exact, case included');
  assert.equal(await s.lookup('clients', 'email', 'nobody@x.org'), null);
});

test('upsert creates a row when the key is new, and reports created', async (t) => {
  const root = seed(t);
  const result = await store(root).upsert('clients', 'email', 'ann@x.org', { email: 'ann@x.org', name: 'Ann' });
  assert.deepEqual(result, { row: { email: 'ann@x.org', name: 'Ann' }, created: true });
  assert.equal(csvOf(root, 'clients'), 'email,name\r\nann@x.org,Ann\r\n');
});

test('upsert updates the row in place, changing only the named columns, and reports not created', async (t) => {
  const root = seed(t);
  shipTable(root, 'clients', 'email,name,notes\r\na@x.org,A,keep me\r\nb@x.org,B,also me\r\n');
  const result = await store(root).upsert('clients', 'email', 'b@x.org', { email: 'b@x.org', name: 'Bee' });
  assert.deepEqual(result, { row: { email: 'b@x.org', name: 'Bee', notes: 'also me' }, created: false });
  assert.equal(csvOf(root, 'clients'), 'email,name,notes\r\na@x.org,A,keep me\r\nb@x.org,Bee,also me\r\n');
});

test('upsert adds a new column for an existing row and pads the others', async (t) => {
  const root = seed(t);
  shipTable(root, 'clients', 'email,name\r\na@x.org,A\r\nb@x.org,B\r\n');
  await store(root).upsert('clients', 'email', 'a@x.org', { email: 'a@x.org', phone: '555' });
  assert.equal(csvOf(root, 'clients'), 'email,name,phone\r\na@x.org,A,555\r\nb@x.org,B,\r\n');
});

test('REFUSES: read and lookup of a missing table throw naming the path (a typo is not an empty table)', async (t) => {
  const root = seed(t);
  const s = store(root);
  const file = resolveAutomationTableFile(root, AUTOMATION, 'clientz');
  await assert.rejects(s.read('clientz'), (e) => e.message.includes('table "clientz" does not exist') && e.message.includes(file));
  await assert.rejects(s.lookup('clientz', 'email', 'a@x.org'), /does not exist/);
  assert.equal(fs.existsSync(resolveAutomationDataDir(root, AUTOMATION)), false, 'a failed read must create nothing');
});

test('REFUSES: a table name that is not a lower case slug, on every method', async (t) => {
  const root = seed(t);
  const s = store(root);
  for (const bad of ['../x', '..', 'A', 'a b', '', 'a.csv', 'a/b', 'a\\b', '-a', undefined, 7]) {
    await assert.rejects(s.read(bad), /not a usable table name/, `read ${JSON.stringify(bad)}`);
    await assert.rejects(s.lookup(bad, 'k', 'v'), /not a usable table name/);
    await assert.rejects(s.append(bad, { a: 'b' }), /not a usable table name/);
    await assert.rejects(s.upsert(bad, 'a', 'b', { a: 'b' }), /not a usable table name/);
  }
  assert.equal(fs.existsSync(path.join(root, 'AUTOMATIONS', AUTOMATION, 'data')), false);
});

test('REFUSES: a data/ folder that is a junction out of the data root, for reads and writes, and writes nothing there', async (t) => {
  const root = seed(t);
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'table-outside-'));
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
  fs.writeFileSync(path.join(outside, 'secrets.csv'), 'a\r\nx\r\n');
  fs.symlinkSync(outside, path.join(root, 'AUTOMATIONS', AUTOMATION, 'data'), 'junction');
  const s = store(root);
  await assert.rejects(s.read('secrets'), /resolves outside its root/);
  await assert.rejects(s.append('secrets', { a: 'y' }), /resolves outside its root/);
  assert.equal(fs.readFileSync(path.join(outside, 'secrets.csv'), 'utf8'), 'a\r\nx\r\n');
  assert.deepEqual(fs.readdirSync(outside), ['secrets.csv']);
});

test('REFUSES: an unknown key column, an empty match, and a match that is not text', async (t) => {
  const root = seed(t);
  shipTable(root, 'clients', 'email,name\r\na@x.org,A\r\n,Blank\r\n');
  const s = store(root);
  await assert.rejects(s.lookup('clients', 'mail', 'a@x.org'), /no column "mail" \(columns: email, name\)/);
  await assert.rejects(s.lookup('clients', 'email', ''), /empty/);
  await assert.rejects(s.lookup('clients', 'email', null), /text or a number/);
  await assert.rejects(s.lookup('clients', 'email', { a: 1 }), /text or a number/);
  await assert.rejects(s.upsert('clients', 'email', '', { email: '' }), /empty/);
  await assert.rejects(s.upsert('clients', 'mail', 'a@x.org', { mail: 'a@x.org' }), /no column "mail"/);
});

test('REFUSES: an upsert whose row lacks the key column or disagrees with the match, and an empty or non-object row; the file is untouched', async (t) => {
  const root = seed(t);
  shipTable(root, 'clients', 'email,name\r\na@x.org,A\r\n');
  const before = csvOf(root, 'clients');
  const s = store(root);
  await assert.rejects(s.upsert('clients', 'email', 'b@x.org', { name: 'B' }), /must include the key column "email"/);
  await assert.rejects(s.upsert('clients', 'email', 'b@x.org', { email: 'c@x.org', name: 'B' }), /could never be found again/);
  await assert.rejects(s.append('clients', {}), /at least one column/);
  await assert.rejects(s.append('clients', null), /row object/);
  await assert.rejects(s.append('clients', ['a']), /row object/);
  assert.equal(csvOf(root, 'clients'), before);
});

test('a table that is not valid CSV throws naming the table and the line, and is not rewritten', async (t) => {
  const root = seed(t);
  shipTable(root, 'clients', 'email,name\r\na@x.org\r\n');
  const before = csvOf(root, 'clients');
  const s = store(root);
  await assert.rejects(s.read('clients'), /table "clients".*not a valid CSV.*line 2 has 1 field/);
  await assert.rejects(s.append('clients', { email: 'z' }), /not a valid CSV/);
  assert.equal(csvOf(root, 'clients'), before);
});

test('a write that fails after taking the lock releases it and leaves no temp file', async (t) => {
  const root = seed(t);
  shipTable(root, 'clients', 'email,name\r\na@x.org\r\n');
  await assert.rejects(store(root).append('clients', { email: 'y' }), /not a valid CSV/);
  assert.deepEqual(
    fs.readdirSync(resolveAutomationDataDir(root, AUTOMATION)),
    ['clients.csv'],
    'no lock file and no temp file may remain after a failure',
  );
});

test('many concurrent writes in ONE run to one table lose nothing', async (t) => {
  const root = seed(t);
  const s = store(root);
  await Promise.all(Array.from({ length: 25 }, (_, i) => (i % 2 === 0
    ? s.append('log', { n: String(i) })
    : s.upsert('log', 'n', String(i), { n: String(i) }))));
  const rows = await s.read('log');
  assert.deepEqual(rows.map((r) => Number(r.n)).sort((a, b) => a - b), Array.from({ length: 25 }, (_, i) => i));
});

test('the table is replaced through the atomic writer (temp + rename), with the whole CSV in one call', async (t) => {
  const root = seed(t);
  shipTable(root, 'clients', 'email\r\na@x.org\r\n');
  const writes = [];
  const s = store(root, { writeFile: (file, text) => { writes.push({ file, text }); } });
  await s.append('clients', { email: 'b@x.org' });
  assert.deepEqual(writes, [{ file: resolveAutomationTableFile(root, AUTOMATION, 'clients'), text: 'email\r\na@x.org\r\nb@x.org\r\n' }]);
  assert.equal(csvOf(root, 'clients'), 'email\r\na@x.org\r\n', 'nothing was written except through the injected writer');
});

test('a reader in ANOTHER process never fails while a writer replaces the table (reads take the lock; on Windows a rename over an open file is EPERM)', async (t) => {
  const root = seed(t);
  const big = 'x'.repeat(200);
  const initial = 1500;
  shipTable(root, 'big', `id,pad\r\n${Array.from({ length: initial }, (_, i) => `${i},${big}`).join('\r\n')}\r\n`);
  const stopFile = path.join(root, 'stop');
  const readerScript = path.join(root, 'reader.mjs');
  fs.writeFileSync(readerScript, `
    import fs from 'node:fs';
    import { createTableStore } from ${JSON.stringify(STORE_URL)};
    const s = createTableStore({ dataRoot: process.argv[2], automation: ${JSON.stringify(AUTOMATION)}, lockTimeoutMs: 60000 });
    let reads = 0;
    while (!fs.existsSync(process.argv[3])) {
      try {
        const rows = await s.read('big');
        if (rows.length < ${initial}) { console.error('SHORT TABLE: ' + rows.length); process.exit(3); }
      } catch (err) { console.error('READ FAILED: ' + err.message); process.exit(4); }
      reads += 1;
      // A GAP BETWEEN READS, and it is what makes this test deterministic. The lock is a polling file lock with no
      // queue (core/locks.js polls every 25 ms), so a reader that re-acquires the instant it releases starves the
      // writer: measured on this table, ONE append waited 14 s behind a gapless reader (whole test 1.3 s to 38 s
      // run to run), and under load a wait can pass the 60 s lock timeout. Ten ms lets the writer's poll land in a
      // gap (worst append 0.5 s) while reads still overlap the writer's renames, which is all this test needs.
      await new Promise((r) => setTimeout(r, 10));
    }
    console.log('reads=' + reads);`);
  const reader = spawn(process.execPath, [readerScript, root, stopFile], { stdio: ['ignore', 'pipe', 'inherit'] });
  let out = '';
  reader.stdout.on('data', (d) => { out += d; });
  const exited = new Promise((resolve) => reader.on('exit', resolve));
  await new Promise((r) => setTimeout(r, 300)); // let the reader start looping
  const s = store(root, { lockTimeoutMs: 60000 });
  for (let i = 0; i < 40; i += 1) await s.append('big', { id: `w${i}`, pad: big });
  fs.writeFileSync(stopFile, '');
  assert.equal(await exited, 0, 'the reader failed while a writer was replacing the table');
  assert.match(out, /reads=[1-9]/);
  assert.equal((await store(root).read('big')).length, initial + 40);
});

test('a READ waits for a live writer and fails fast, naming the lock, when it never lets go', async (t) => {
  const root = seed(t);
  shipTable(root, 'clients', 'email\r\na@x.org\r\n');
  fs.writeFileSync(path.join(resolveAutomationDataDir(root, AUTOMATION), '.clients.lock'), `${process.pid}:${Date.now()}`);
  const s = store(root, { lockTimeoutMs: 100 });
  await assert.rejects(s.read('clients'), /could not lock .*\.clients\.lock/);
  await assert.rejects(s.lookup('clients', 'email', 'a@x.org'), /could not lock/);
});

test('writes fired together in one run are applied in the order they were issued, WITHOUT queueing on the lock file', async (t) => {
  const root = seed(t);
  const s = store(root);
  const started = Date.now();
  const pending = Array.from({ length: 25 }, (_, i) => s.append('ordered', { n: String(i) }));
  await Promise.all(pending);
  // The in-run queue means only one call at a time ever reaches the lock file. Without it every waiter polls it (and
  // checks whether the holder, which is this very process, is alive): measured 65 ms with the queue, 9300 ms without.
  assert.ok(Date.now() - started < 3000, `25 concurrent writes took ${Date.now() - started} ms`);
  assert.deepEqual((await s.read('ordered')).map((r) => r.n), Array.from({ length: 25 }, (_, i) => String(i)));
});

test('a lock left behind by a dead process does not wedge the table', async (t) => {
  const root = seed(t);
  fs.mkdirSync(resolveAutomationDataDir(root, AUTOMATION), { recursive: true });
  fs.writeFileSync(path.join(resolveAutomationDataDir(root, AUTOMATION), '.clients.lock'), '2147483000:1');
  await store(root).append('clients', { email: 'a@x.org' });
  assert.equal(csvOf(root, 'clients'), 'email\r\na@x.org\r\n');
});

test('a lock held by a LIVE process makes a write fail fast, naming the lock, and leaves the table alone', async (t) => {
  const root = seed(t);
  shipTable(root, 'clients', 'email\r\na@x.org\r\n');
  fs.writeFileSync(path.join(resolveAutomationDataDir(root, AUTOMATION), '.clients.lock'), `${process.pid}:${Date.now()}`);
  await assert.rejects(store(root, { lockTimeoutMs: 100 }).append('clients', { email: 'b@x.org' }), /could not lock .*\.clients\.lock/);
  assert.equal(csvOf(root, 'clients'), 'email\r\na@x.org\r\n');
});

test('THREE REAL PROCESSES writing one table lose no row (the cross-process lock)', async (t) => {
  const root = seed(t);
  shipTable(root, 'log', 'who,i,k\r\n');
  const worker = path.join(root, 'worker.mjs');
  fs.writeFileSync(worker, `
    import { createTableStore } from ${JSON.stringify(STORE_URL)};
    const [, , dataRoot, who] = process.argv;
    const s = createTableStore({ dataRoot, automation: ${JSON.stringify(AUTOMATION)}, lockTimeoutMs: 60000 });
    for (let i = 0; i < 10; i++) {
      if (i % 2 === 0) await s.append('log', { who, i: String(i) });
      else await s.upsert('log', 'k', who + '-' + i, { k: who + '-' + i, who });
    }`);
  const run = (who) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [worker, root, who], { stdio: ['ignore', 'inherit', 'inherit'] });
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`worker ${who} exited ${code}`))));
  });
  await Promise.all([run('a'), run('b'), run('c')]);
  const rows = await store(root).read('log');
  assert.equal(rows.length, 30, 'every one of 3 x 10 writes must be there');
  const appended = rows.filter((r) => r.i !== undefined && r.i !== '').length;
  assert.equal(appended, 15);
  assert.equal(new Set(rows.filter((r) => r.k).map((r) => r.k)).size, 15);
});

test('PREVIEW: reads are real, writes are computed and captured, nothing is written, locked or created', async (t) => {
  const root = seed(t);
  shipTable(root, 'clients', 'email,name\r\na@x.org,A\r\n');
  const before = csvOf(root, 'clients');
  const captured = [];
  const s = store(root, { capture: (entry) => captured.push(entry) });
  assert.deepEqual(await s.lookup('clients', 'email', 'a@x.org'), { email: 'a@x.org', name: 'A' });
  assert.deepEqual(await s.upsert('clients', 'email', 'b@x.org', { email: 'b@x.org', name: 'B' }), {
    row: { email: 'b@x.org', name: 'B' }, created: true,
  });
  assert.deepEqual(await s.upsert('clients', 'email', 'a@x.org', { email: 'a@x.org', name: 'Aa' }), {
    row: { email: 'a@x.org', name: 'Aa' }, created: false,
  });
  await s.append('newtable', { x: '1' });
  assert.equal(csvOf(root, 'clients'), before, 'the real file is untouched');
  assert.equal(fs.existsSync(resolveAutomationTableFile(root, AUTOMATION, 'newtable')), false);
  assert.deepEqual(fs.readdirSync(resolveAutomationDataDir(root, AUTOMATION)), ['clients.csv'], 'no lock or temp file');
  assert.deepEqual(captured.map((c) => [c.table, c.op, c.tableCreated, c.created]), [['clients', 'upsert', false, true], ['clients', 'upsert', false, false], ['newtable', 'append', true, true]]);
  assert.equal(captured[0].csv, 'email,name\r\na@x.org,A\r\nb@x.org,B\r\n');
  // A missing table still throws in preview: the typo protection is not a live-only rule.
  await assert.rejects(s.read('nope'), /does not exist/);
});

test('PREVIEW capabilities wire the table store: write captured into the journal, read real, undeclared table refused', async (t) => {
  const root = seed(t);
  shipTable(root, 'clients', 'email\r\na@x.org\r\n');
  const { caps, journal } = createPreviewCapabilities({
    codeRoot: CODE_ROOT, account: null, declared: new Set(['table:clients']), automationId: AUTOMATION, dataRoot: root,
  });
  assert.deepEqual(await caps.table.read('clients'), [{ email: 'a@x.org' }]);
  await caps.table.append('clients', { email: 'b@x.org' });
  assert.equal(journal.tableWrites.length, 1);
  assert.equal(journal.tableWrites[0].table, 'clients');
  assert.equal(csvOf(root, 'clients'), 'email\r\na@x.org\r\n');
  await assert.rejects(caps.table.read('other'), /performed "table:other", which it does not declare/);
});

test('HOST capabilities refuse a table the automation did not declare, and each method answers to table:<name>', async (t) => {
  const root = seed(t);
  shipTable(root, 'clients', 'email\r\na@x.org\r\n');
  const caps = createAutomationCapabilities({
    codeRoot: CODE_ROOT, dataRoot: root, configDir: path.join(root, 'CONFIG'), stableDir: path.join(root, 'stable'),
    account: null, declared: new Set(['table:clients']), automationId: AUTOMATION,
  });
  assert.deepEqual(await caps.table.read('clients'), [{ email: 'a@x.org' }]);
  assert.equal(await caps.table.lookup('clients', 'email', 'zz'), null);
  await caps.table.append('clients', { email: 'b@x.org' });
  assert.equal((await caps.table.upsert('clients', 'email', 'b@x.org', { email: 'b@x.org' })).created, false);
  for (const call of [
    () => caps.table.read('secrets'),
    () => caps.table.lookup('secrets', 'a', 'b'),
    () => caps.table.append('secrets', { a: 'b' }),
    () => caps.table.upsert('secrets', 'a', 'b', { a: 'b' }),
  ]) await assert.rejects(call(), /performed "table:secrets", which it does not declare/);
  const none = createAutomationCapabilities({
    codeRoot: CODE_ROOT, dataRoot: root, configDir: path.join(root, 'CONFIG'), stableDir: path.join(root, 'stable'),
    account: null, declared: new Set(), automationId: AUTOMATION,
  });
  await assert.rejects(none.table.read('clients'), /does not declare/);
});

test('a `uses` entry for a table is validated at define time: only a real table name', () => {
  assert.equal(malformedAction('table:clients'), null);
  assert.equal(malformedAction('table:my-list-2'), null);
  for (const bad of ['table:', 'table:Clients', 'table:a b', 'table:../x', 'table:a.csv', 'table']) {
    assert.notEqual(malformedAction(bad), null, bad);
  }
  assert.equal(malformedAction('publish'), null);
  assert.notEqual(malformedAction('publish:x'), null);
});

test('a store without a data root or with a bad automation name refuses at construction', () => {
  assert.throws(() => createTableStore({ automation: AUTOMATION }), /dataRoot/);
  assert.throws(() => createTableStore({ dataRoot: os.tmpdir(), automation: '../x' }), /not a usable automation name/);
});

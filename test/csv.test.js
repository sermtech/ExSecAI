/**
 * scripts/core/csv.js -- the RFC 4180 reader/writer under the `table` capability.
 * Pure: no filesystem, so every case is a string in and a string out.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parseCsv, stringifyCsv } from '../scripts/core/csv.js';

test('parses a header and rows into objects, LF and CRLF alike', () => {
  const lf = parseCsv('name,email\nAnn,ann@x.org\nBo,bo@x.org\n');
  const crlf = parseCsv('name,email\r\nAnn,ann@x.org\r\nBo,bo@x.org\r\n');
  assert.deepEqual(lf.columns, ['name', 'email']);
  assert.deepEqual(lf.rows, [{ name: 'Ann', email: 'ann@x.org' }, { name: 'Bo', email: 'bo@x.org' }]);
  assert.deepEqual(crlf, lf);
});

test('a missing final newline is fine', () => {
  assert.deepEqual(parseCsv('a,b\n1,2').rows, [{ a: '1', b: '2' }]);
});

test('quoted fields keep commas, doubled quotes and embedded newlines (LF and CRLF)', () => {
  const text = 'name,note\r\n"Smith, Ann","said ""hi"""\r\n"Bo","line1\nline2"\r\n"Cy","a\r\nb"\r\n';
  const { rows } = parseCsv(text);
  assert.deepEqual(rows, [
    { name: 'Smith, Ann', note: 'said "hi"' },
    { name: 'Bo', note: 'line1\nline2' },
    { name: 'Cy', note: 'a\r\nb' },
  ]);
});

test('empty fields, at the start, middle and end of a row, are empty strings', () => {
  assert.deepEqual(parseCsv('a,b,c\n,,\n1,,3\n,2,\n').rows, [
    { a: '', b: '', c: '' }, { a: '1', b: '', c: '3' }, { a: '', b: '2', c: '' },
  ]);
});

test('a leading UTF-8 BOM (Excel) is stripped and does not end up in the first column name', () => {
  const { columns } = parseCsv('\uFEFFname,email\nAnn,a@x.org\n');
  assert.deepEqual(columns, ['name', 'email']);
});

test('a header-only file is a valid empty table', () => {
  assert.deepEqual(parseCsv('a,b\n'), { columns: ['a', 'b'], rows: [] });
});

test('blank lines are skipped', () => {
  assert.deepEqual(parseCsv('a\n1\n\n2\n\n').rows, [{ a: '1' }, { a: '2' }]);
});

test('a quoted empty value in a one-column table is a row, not a blank line', () => {
  assert.deepEqual(parseCsv('a\n""\n"x"\n').rows, [{ a: '' }, { a: 'x' }]);
});

test('REFUSES: empty text, no header, duplicate or empty column names', () => {
  assert.throws(() => parseCsv(''), /header/);
  assert.throws(() => parseCsv('\n\n'), /header/);
  assert.throws(() => parseCsv('a,a\n1,2\n'), /duplicate column "a"/);
  assert.throws(() => parseCsv('a,,c\n1,2,3\n'), /empty column name/);
});

test('REFUSES: a row with more or fewer fields than the header, naming the line', () => {
  assert.throws(() => parseCsv('a,b\n1,2\n1,2,3\n'), /line 3 has 3 field\(s\), the header has 2/);
  assert.throws(() => parseCsv('a,b\n1\n'), /line 2 has 1 field\(s\), the header has 2/);
});

test('REFUSES: an unterminated quote and stray text or quotes around a quoted field', () => {
  assert.throws(() => parseCsv('a,b\n"open,2\n'), /unterminated quote/);
  assert.throws(() => parseCsv('a,b\n"x"y,2\n'), /line 2.*after a closing quote/);
  assert.throws(() => parseCsv('a,b\nx"y,2\n'), /line 2.*quote/);
});

test('line numbers in messages count newlines inside quoted fields', () => {
  assert.throws(() => parseCsv('a,b\n"x\ny",2\n1\n'), /line 4 has 1 field/);
});

test('writes CRLF records, quoting only what needs it', () => {
  const text = stringifyCsv(['name', 'note'], [
    { name: 'Ann', note: 'plain' },
    { name: 'Smith, Ann', note: 'said "hi"' },
    { name: 'Bo', note: 'a\nb' },
    { name: 'Cy', note: '' },
  ]);
  assert.equal(text, 'name,note\r\nAnn,plain\r\n"Smith, Ann","said ""hi"""\r\nBo,"a\nb"\r\nCy,\r\n');
});

test('a lone CR inside a value is quoted too, and survives a round trip', () => {
  const text = stringifyCsv(['a', 'b'], [{ a: 'x\ry', b: 'z' }]);
  assert.equal(text, 'a,b\r\n"x\ry",z\r\n');
  assert.deepEqual(parseCsv(text).rows, [{ a: 'x\ry', b: 'z' }]);
});

test('a one-column empty value is written quoted so it survives as a row', () => {
  const text = stringifyCsv(['a'], [{ a: '' }, { a: 'x' }]);
  assert.equal(text, 'a\r\n""\r\nx\r\n');
  assert.deepEqual(parseCsv(text).rows, [{ a: '' }, { a: 'x' }]);
});

test('round trip: hostile values come back byte-identical', () => {
  const columns = ['a', 'b', 'c'];
  const rows = [
    { a: '"', b: ',', c: '\n' },
    { a: '\r\n', b: ' leading and trailing ', c: '""' },
    { a: '', b: '', c: '' },
    { a: 'caf\u00e9', b: '=SUM(A1)', c: 'x,"y",\r\nz' },
  ];
  assert.deepEqual(parseCsv(stringifyCsv(columns, rows)), { columns, rows });
});

test('the writer refuses a value that is not a string, a column the header lacks, and a bad header', () => {
  assert.throws(() => stringifyCsv(['a'], [{ a: 1 }]), /column "a".*string/);
  assert.throws(() => stringifyCsv(['a'], [{ a: 'x', b: 'y' }]), /column "b"/);
  assert.throws(() => stringifyCsv(['a', 'a'], []), /duplicate column/);
  assert.throws(() => stringifyCsv([], []), /header/);
});

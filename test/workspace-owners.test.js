/**
 * core/workspace-owners.js: ownedWorkspaces, ownershipProblem, ownerError and the generated
 * owners block of MEMORY/routing.md (renderOwnersBlock / applyOwnersBlock / writeOwnersBlock).
 * Pure functions plus temp-dir file writes; never the live data root.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  ownedWorkspaces, ownershipProblem, ownerError, renderOwnersBlock, applyOwnersBlock, writeOwnersBlock,
  OWNERS_BEGIN, OWNERS_END,
} from '../scripts/core/workspace-owners.js';

const registry = {
  workspaces: {
    'fw-a': { id: 'fw-a', name: 'CRS201', directory: 'E:/x/psy', owner: 'studies-career', private: true, agent: 'pi' },
    'fw-b': { id: 'fw-b', name: 'CRS102', directory: 'E:/x/fon', owner: 'studies-career', visitors: ['researcher', 'designer'] },
    'fw-c': { id: 'fw-c', name: 'Anita', directory: 'E:/x/anita', owner: null },
    'fw-d': { id: 'fw-d', name: 'Sam', directory: 'E:/x/sam' },
    'fw-e': { id: 'fw-e', name: 'Other', directory: 'E:/x/other', owner: 'researcher' },
  },
};

test('ownedWorkspaces returns only that agent\'s workspaces, sorted by name; unowned belong to nobody', () => {
  assert.deepEqual(ownedWorkspaces(registry, 'studies-career').map((w) => w.id), ['fw-b', 'fw-a']);
  assert.deepEqual(ownedWorkspaces(registry, 'researcher').map((w) => w.id), ['fw-e']);
  assert.deepEqual(ownedWorkspaces(registry, 'nobody'), []);
  assert.deepEqual(ownedWorkspaces({}, 'studies-career'), []);
});

test('ownershipProblem names the bad slug, the missing pack, the bad shape', () => {
  const packs = new Set(['studies-career', 'researcher']);
  assert.equal(ownershipProblem({ owner: 'studies-career', private: false, visitors: ['researcher'] }, packs), null);
  assert.equal(ownershipProblem({ owner: null }, packs), null);
  assert.match(ownershipProblem({ owner: 'ghost' }, packs), /ghost/);
  assert.match(ownershipProblem({ owner: '../x' }, packs), /\.\.\/x/);
  assert.match(ownershipProblem({ owner: 7 }, packs), /owner/);
  assert.match(ownershipProblem({ visitors: ['researcher', 'ghost'] }, packs), /ghost/);
  assert.match(ownershipProblem({ visitors: 'researcher' }, packs), /array/);
  assert.match(ownershipProblem({ private: 'yes' }, packs), /private/);
});

test('ownerError is null for unowned and for an existing pack, a message for a missing one', () => {
  const packs = ['studies-career'];
  assert.equal(ownerError({}, packs), null);
  assert.equal(ownerError({ owner: null }, packs), null);
  assert.equal(ownerError({ owner: 'studies-career' }, packs), null);
  assert.match(ownerError({ owner: 'gone' }, packs), /gone/);
});

test('renderOwnersBlock lists owned projects only, between the markers', () => {
  const block = renderOwnersBlock(registry);
  const lines = block.split('\n');
  assert.equal(lines[0], OWNERS_BEGIN);
  assert.equal(lines.at(-1), OWNERS_END);
  assert.ok(block.includes('- CRS102 | workspace/fw-b | owner studies-career | visitors researcher, designer'));
  assert.ok(block.includes('- CRS201 | workspace/fw-a | owner studies-career | private'));
  assert.ok(!block.includes('Anita') && !block.includes('Sam'), 'unowned projects have no line');
  assert.ok(renderOwnersBlock({ workspaces: {} }).includes('(no project has an owner)'));
});

test('applyOwnersBlock replaces only what is between the markers', () => {
  const before = `# Routing\n\n- Anita | workspace/fw-c | e:/x | hand line\n\n${OWNERS_BEGIN}\nstale\n${OWNERS_END}\n\ntail line\n`;
  const out = applyOwnersBlock(before, registry);
  assert.ok(out.startsWith('# Routing\n\n- Anita | workspace/fw-c | e:/x | hand line\n\n'));
  assert.ok(out.endsWith(`${OWNERS_END}\n\ntail line\n`));
  assert.ok(!out.includes('stale'));
  assert.ok(out.includes('owner studies-career'));
  assert.equal(applyOwnersBlock(out, registry), out, 'idempotent');
});

test('applyOwnersBlock appends the markers when absent, leaving the text above untouched', () => {
  const noNl = '# Routing\n\n- a | workspace/x | y | z';
  const out = applyOwnersBlock(noNl, registry);
  assert.ok(out.startsWith(`${noNl}\n\n${OWNERS_BEGIN}`));
  assert.ok(out.endsWith(`${OWNERS_END}\n`));
  const withNl = applyOwnersBlock('# R\n', registry);
  assert.ok(withNl.startsWith(`# R\n\n${OWNERS_BEGIN}`));
});

test('applyOwnersBlock keeps CRLF', () => {
  const crlf = `# Routing\r\n\r\n- a | workspace/x | y | z\r\n\r\n${OWNERS_BEGIN}\r\nold\r\n${OWNERS_END}\r\nafter\r\n`;
  const out = applyOwnersBlock(crlf, registry);
  assert.ok(!/[^\r]\n/.test(out), 'no bare LF in a CRLF file');
  assert.ok(out.endsWith(`${OWNERS_END}\r\nafter\r\n`));
  const appended = applyOwnersBlock('# R\r\n', registry);
  assert.ok(!/[^\r]\n/.test(appended));
});

test('applyOwnersBlock refuses a file with only one marker', () => {
  assert.throws(() => applyOwnersBlock(`x\n${OWNERS_BEGIN}\ny\n`, registry), /only one/);
});

test('writeOwnersBlock rewrites the file and creates it when absent', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'owners-block-'));
  const file = path.join(dir, 'MEMORY', 'routing.md');
  await writeOwnersBlock(file, registry);
  assert.ok(fs.readFileSync(file, 'utf8').includes('owner studies-career'));
  await writeOwnersBlock(file, { workspaces: {} });
  assert.ok(fs.readFileSync(file, 'utf8').includes('(no project has an owner)'));
});

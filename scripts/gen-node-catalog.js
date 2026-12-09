#!/usr/bin/env node
/**
 * Write the node catalog to `scripts/automation/schema/node-catalog.json`.
 *
 *   node --import tsx/esm scripts/gen-node-catalog.js            write the file
 *   node --import tsx/esm scripts/gen-node-catalog.js --check    exit 1 if it is stale
 *
 * WHY A FILE. The dashboard server must not import the automation subtree's
 * TypeScript at boot (`core/automation-paths.js` says why), so `GET
 * /api/automations/node-catalog` serves this JSON instead of building the registry.
 * `test/node-catalog.test.ts` (run by `npm run test:automation`) fails when the
 * committed file disagrees with `buildNodeCatalog()`; run this after adding a
 * node type, a condition operator, a reference root or a template filter.
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

import { buildNodeCatalog } from './automation/src/nodes/catalog.ts';

export const NODE_CATALOG_FILE = path.join(
  path.dirname(fileURLToPath(import.meta.url)), 'automation', 'schema', 'node-catalog.json',
);

/** The file's exact text for the current registry. */
export function renderNodeCatalog() {
  return `${JSON.stringify(buildNodeCatalog(), null, 2)}\n`;
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  const text = renderNodeCatalog();
  if (process.argv.includes('--check')) {
    const onDisk = fs.existsSync(NODE_CATALOG_FILE) ? fs.readFileSync(NODE_CATALOG_FILE, 'utf8') : null;
    if (onDisk !== text) {
      console.error(`${NODE_CATALOG_FILE} is ${onDisk === null ? 'missing' : 'stale'}; run: node --import tsx/esm scripts/gen-node-catalog.js`);
      process.exit(1);
    }
    console.log('node catalog is current');
  } else {
    fs.writeFileSync(NODE_CATALOG_FILE, text, 'utf8');
    console.log(`wrote ${NODE_CATALOG_FILE}`);
  }
}
